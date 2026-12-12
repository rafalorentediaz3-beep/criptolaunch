import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { getCACertificates } from "node:tls";
import { SUPABASE_CA } from "./supabase-ca.ts";
import type { ServerMessage } from "../lib/online/protocol.ts";
import { goalRecordKey, type GoalRecord, type Journal } from "./journal-types.ts";

export const LOBBY_CHANNEL = "cabezones_lobby";
export const COMMAND_CHANNEL = "cabezones_commands";
export const EVENT_CHANNEL = "cabezones_events";
export const INPUT_CHANNEL = "cabezones_inputs";
export const sessionHash = (token: string) => createHash("sha256").update(token).digest("hex");
export type EventPacket = { peer: string; message?: ServerMessage; kick?: boolean };
export type PeerCommand = { id: string; peer: string; address: string; origin: string; body: { type: string; [key: string]: unknown } };

export function database(env: NodeJS.ProcessEnv = process.env) {
  return connectionPool(env, false);
}
export function sessionDatabase(env: NodeJS.ProcessEnv = process.env) {
  return connectionPool(env, true);
}
function connectionPool(env: NodeJS.ProcessEnv, session: boolean) {
  const connectionString = session ? env.POSTGRES_URL_NON_POOLING || env.POSTGRES_URL : env.POSTGRES_URL || env.POSTGRES_URL_NON_POOLING;
  if (!connectionString) throw new Error("The match database is not configured yet.");
  const url = new URL(connectionString);
  // Supavisor exposes the same database/user on two documented pooler ports.
  // Only LISTEN and the leader lock require a dedicated session (5432).
  // Ordinary SQL uses transaction pooling (6543), including pg_notify at commit.
  if (url.hostname.endsWith(".pooler.supabase.com")) url.port = session ? "5432" : "6543";
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const plainLocal = local && env.NODE_ENV !== "production" && url.searchParams.get("sslmode") === "disable";
  // pg replaces explicit SSL options when these URL parameters are present.
  for (const key of ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) url.searchParams.delete(key);
  const ca = [...getCACertificates("default")];
  if (url.hostname.endsWith(".supabase.com") || url.hostname.endsWith(".supabase.co")) ca.push(SUPABASE_CA);
  if (env.POSTGRES_CA_CERT) ca.push(env.POSTGRES_CA_CERT);
  const pool = new pg.Pool({ connectionString: url.toString(), ssl: plainLocal ? false : { ca, rejectUnauthorized: true }, max: session ? 1 : 2, connectionTimeoutMillis: 8000, idleTimeoutMillis: 5_000 });
  // pg removes failed idle clients itself. An idle socket error must not crash
  // the referee; checked-out listeners and the leader lease handle their errors.
  pool.on("error", () => { console.warn("Match database idle connection closed; reconnecting when needed."); });
  return pool;
}
export async function ensureSchema(pool: pg.Pool) {
  if (process.env.MATCH_DB_PREPROVISIONED === "true") {
    // The hosted referee uses a role without DDL privileges on this existing schema.
    await pool.query(`SELECT code,data,updated FROM cabezones.rooms LIMIT 0;
      SELECT singleton,owner,heartbeat,config FROM cabezones.runtime LIMIT 0;
      SELECT hash,address,origin,expires,eligibility FROM cabezones.sessions LIMIT 0;
      SELECT address,peer,origin,session_hash FROM cabezones.peers LIMIT 0;
      SELECT id,peer,address,origin,body,created,processed FROM cabezones.commands LIMIT 0;`);
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(1852730995, 20261112)");
    await client.query(`CREATE SCHEMA IF NOT EXISTS cabezones;
    REVOKE ALL ON SCHEMA cabezones FROM PUBLIC;
    CREATE TABLE IF NOT EXISTS cabezones.rooms(code text PRIMARY KEY, data jsonb NOT NULL, updated bigint NOT NULL);
    CREATE TABLE IF NOT EXISTS cabezones.runtime(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), owner text NOT NULL, heartbeat bigint NOT NULL, config jsonb);
    ALTER TABLE cabezones.runtime ADD COLUMN IF NOT EXISTS config jsonb;
    CREATE TABLE IF NOT EXISTS cabezones.sessions(hash text PRIMARY KEY, address text NOT NULL, origin text NOT NULL, expires bigint NOT NULL);
    ALTER TABLE cabezones.sessions ADD COLUMN IF NOT EXISTS eligibility jsonb;
    CREATE TABLE IF NOT EXISTS cabezones.peers(address text PRIMARY KEY, peer text NOT NULL, origin text NOT NULL);
    ALTER TABLE cabezones.peers ADD COLUMN IF NOT EXISTS session_hash text;
    CREATE TABLE IF NOT EXISTS cabezones.commands(id bigserial PRIMARY KEY, peer text NOT NULL, address text NOT NULL, origin text NOT NULL, body jsonb NOT NULL, created bigint NOT NULL, processed bigint);
    CREATE INDEX IF NOT EXISTS commands_pending ON cabezones.commands(id) WHERE processed IS NULL;
    REVOKE ALL ON ALL TABLES IN SCHEMA cabezones FROM PUBLIC;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA cabezones FROM PUBLIC;
    ALTER TABLE cabezones.rooms ENABLE ROW LEVEL SECURITY;
    ALTER TABLE cabezones.runtime ENABLE ROW LEVEL SECURITY;
    ALTER TABLE cabezones.sessions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE cabezones.peers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE cabezones.commands ENABLE ROW LEVEL SECURITY;
    DO $$ DECLARE r text; BEGIN
      FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
        IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
          EXECUTE format('REVOKE ALL ON SCHEMA cabezones FROM %I',r);
          EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA cabezones FROM %I',r);
          EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA cabezones FROM %I',r);
        END IF;
      END LOOP;
    END $$;`);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
export async function onlineRuntime(pool: pg.Pool) {
  const result = await pool.query("SELECT owner, heartbeat FROM cabezones.runtime WHERE singleton=true");
  const runtime = result.rows[0] as { owner: string; heartbeat: string } | undefined;
  return runtime && Date.now() - Number(runtime.heartbeat) < 15_000 ? runtime.owner : null;
}
export async function command(pool: pg.Pool, peer: string, address: string, origin: string, body: PeerCommand["body"]) {
  const result = await pool.query("INSERT INTO cabezones.commands(peer,address,origin,body,created) VALUES($1,$2,$3,$4,$5) RETURNING id", [peer, address, origin, JSON.stringify(body), Date.now()]);
  await pool.query("SELECT pg_notify($1,$2)", [COMMAND_CHANNEL, String(result.rows[0].id)]);
}
export async function publish(pool: pg.Pool, channel: string, packet: unknown) {
  const payload = JSON.stringify(packet);
  if (Buffer.byteLength(payload) > 7900) throw new Error("The game update is too large.");
  await pool.query("SELECT pg_notify($1,$2)", [channel, payload]);
}

export class PostgresJournal implements Journal {
  readonly pool: pg.Pool;
  readonly owner: string;
  readonly initial: unknown[];
  private writes = Promise.resolve();
  failure = false;
  constructor(pool: pg.Pool, owner: string, initial: unknown[]) { this.pool = pool; this.owner = owner; this.initial = initial; }
  static async open(pool: pg.Pool, owner = randomUUID()) {
    await pool.query("INSERT INTO cabezones.runtime(singleton,owner,heartbeat) VALUES(true,$1,$2) ON CONFLICT(singleton) DO UPDATE SET owner=excluded.owner,heartbeat=excluded.heartbeat", [owner, Date.now()]);
    await pool.query(`INSERT INTO cabezones.rooms(code,data,updated)
      SELECT 'goals:' || code || ':' || COALESCE(data->>'round','1'),
        jsonb_build_object('recordKind','online-goal-result','host',data->'host','guest',data->'guest',
          'score',data->'game'->'score','endedAt',updated), updated
      FROM cabezones.rooms
      WHERE data->>'reason' IN ('score','golden-goal')
        AND data->>'phase' IN ('finished','settling')
        AND data->>'host' IS NOT NULL AND data->>'guest' IS NOT NULL
        AND jsonb_typeof(data->'initial') = 'object'
        AND jsonb_typeof(data->'game'->'score') = 'array'
      ON CONFLICT(code) DO NOTHING`);
    const rooms = await pool.query("SELECT data FROM cabezones.rooms WHERE data->>'recordKind' IS NULL ORDER BY updated DESC LIMIT 1000");
    return new PostgresJournal(pool, owner, rooms.rows.map((row) => row.data));
  }
  load() { return this.initial; }
  save(code: string, room: unknown, goals?: { round: number; result: GoalRecord }) {
    const records = [{ code, data: room }];
    if (goals) records.push({ code: goalRecordKey(code, goals.round), data: goals.result });
    const snapshot = JSON.stringify(records);
    this.writes = this.writes.then(async () => {
      if (this.failure) return;
      const saved = await this.pool.query(`INSERT INTO cabezones.rooms(code,data,updated)
        SELECT record.code,record.data,$2 FROM jsonb_to_recordset($1::jsonb) AS record(code text, data jsonb)
        WHERE EXISTS(SELECT 1 FROM cabezones.runtime WHERE singleton=true AND owner=$3)
        ON CONFLICT(code) DO UPDATE SET data=excluded.data,updated=excluded.updated
        WHERE EXISTS(SELECT 1 FROM cabezones.runtime WHERE singleton=true AND owner=$3)`, [snapshot, Date.now(), this.owner]);
      if (saved.rowCount !== records.length) this.failure = true; // A replacement leader owns the fence.
    }).catch(() => { this.failure = true; });
  }
  async flush() { await this.writes; if (this.failure) throw new Error("Could not save the result durably."); }
  async prune(before: number) { await this.pool.query("DELETE FROM cabezones.rooms WHERE updated < $1 AND data->>'phase' IN ('finished','cancelled')", [before]); }
  async close() { await this.flush(); }
}
