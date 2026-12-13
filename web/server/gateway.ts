import { randomUUID } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { PoolClient } from "pg";
import { WalletAuth } from "./auth.ts";
import { COMMAND_CHANNEL, EVENT_CHANNEL, INPUT_CHANNEL, LOBBY_CHANNEL, command, database, sessionDatabase, ensureSchema, onlineRuntime, publish, sessionHash, type EventPacket } from "./postgres.ts";
import { validControls, validPlayStakeOperation, validRoomAction, type ClientMessage, type ServerConfig, type ServerMessage } from "../lib/online/protocol.ts";
import { PLATFORM_FEE_BPS, PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { publicLobby } from "./public-lobby.ts";
import { currentDeclaration, saveDeclaration } from "./eligibility.ts";
import { goalsForWallet } from "./goal-leaderboard.ts";
import { CUSTOM_TEAM_ID, parseCustomDesign } from "../lib/custom-team.ts";
import { isPlayerChallengeId } from "../lib/online/players.ts";
import type { MatchInput } from "./match-transport.ts";

export interface GatewaySocket {
  readonly bufferedAmount?: number;
  send(value: string): unknown;
  close(code?: number, reason?: string): unknown;
  on(event: "message" | "close" | "error", callback: (data?: unknown) => void): unknown;
}
type Client = { id: string; address: string; origin: string; socket: GatewaySocket; seen: number; closed: boolean; owner: string | null; session: string; expires: number; goalResult?: string };
export function allowedOrigin(origin: string, env: NodeJS.ProcessEnv = process.env) {
  const origins = new Set((env.ALLOWED_ORIGINS || env.NEXT_PUBLIC_SITE_URL || "https://criptolaunch.vercel.app").split(",").map((value) => value.trim()));
  for (const name of [env.VERCEL_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) if (name) origins.add(`https://${name}`);
  return origins.has(origin);
}
class Gateway {
  readonly pool = database();
  readonly sessions = sessionDatabase();
  readonly auth = new WalletAuth();
  readonly clients = new Map<string, Client>();
  dead = false;
  private lastPublicLobby = "";
  private lobbyUpdate: Promise<void> | null = null;
  private listener: PoolClient | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  async open() {
    await ensureSchema(this.pool);
    this.listener = await this.sessions.connect();
    this.listener.on("notification", (notification) => {
      if (notification.channel === LOBBY_CHANNEL) { void this.broadcastPublicLobby().catch(() => this.fail()); return; }
      if (notification.channel !== EVENT_CHANNEL || !notification.payload) return;
      try {
        const packet: EventPacket = JSON.parse(notification.payload);
        this.deliver(packet);
      } catch { /* Never process arbitrary channels or unowned peer events. */ }
    });
    this.listener.on("error", () => this.fail());
    this.listener.on("end", () => this.fail());
    await this.listener.query(`LISTEN ${EVENT_CHANNEL}`);
    await this.listener.query(`LISTEN ${LOBBY_CHANNEL}`);
    this.timer = setInterval(() => { void this.refresh(); }, 5000);
    return this;
  }
  fail() {
    if (this.dead) return; this.dead = true;
    if (this.timer) clearInterval(this.timer);
    for (const client of this.clients.values()) client.socket.close(1012, "Reconnecting to the server");
    this.listener?.release(true); void this.sessions.end(); void this.pool.end();
  }
  send(client: Client, message: ServerMessage) { if (!client.closed) { try { client.socket.send(JSON.stringify(message)); } catch { client.closed = true; } } }
  hasPeer(peer: string) { return !this.dead && this.clients.get(peer)?.closed === false; }
  deliver(packet: EventPacket, snapshot = false) {
    const client = this.clients.get(packet.peer);
    if (this.dead || !client || client.closed) return false;
    // Let old frames drain before sending a fresh one to a slow socket.
    if (snapshot && (client.socket.bufferedAmount ?? 0) > 16_384) return true;
    if (packet.kick) client.socket.close(4001, "Signed in on another tab");
    else if (packet.message) {
      this.send(client, packet.message);
      if (packet.message.type === "room") {
        const { resultHash, reason } = packet.message.room;
        if (resultHash && (reason === "score" || reason === "golden-goal") && client.goalResult !== resultHash) {
          client.goalResult = resultHash;
          void this.sendGoalTotal(client);
        }
      }
    }
    return true;
  }
  private async sendGoalTotal(client: Client) {
    try {
      const address = client.address;
      const goals = await goalsForWallet(this.pool, address);
      if (client.address === address && Date.now() < client.expires) this.send(client, { type: "goal_total", goals });
    } catch { /* A leaderboard read does not block online play. */ }
  }
  async config(): Promise<ServerConfig> {
    const result = await this.pool.query("SELECT config FROM cabezones.runtime WHERE singleton=true");
    return result.rows[0]?.config || { cluster: process.env.SOLANA_CLUSTER === "mainnet-beta" ? "mainnet-beta" : "devnet", programId: "", referee: "", wagersEnabled: false, mainnet: false,
      feeBasisPoints: PLATFORM_FEE_BPS, treasury: PLATFORM_TREASURY, playerPaysNetwork: true };
  }
  broadcastPublicLobby() {
    if (!this.lobbyUpdate) this.lobbyUpdate = (async () => {
      const rooms = await publicLobby(this.pool);
      const snapshot = JSON.stringify(rooms);
      if (snapshot === this.lastPublicLobby) return;
      this.lastPublicLobby = snapshot;
      for (const client of this.clients.values()) this.send(client, { type: "lobby", rooms });
    })().finally(() => { this.lobbyUpdate = null; });
    return this.lobbyUpdate;
  }
  async refresh() {
    if (this.dead) return;
    // Retired/empty function instances must release their LISTEN session.
    if (!this.clients.size) { this.fail(); return; }
    try {
      const owner = await onlineRuntime(this.pool);
      for (const client of this.clients.values()) {
        if (client.closed) continue;
        if (client.address && Date.now() >= client.expires) { client.socket.close(4003, "Session expired"); continue; }
        if (Date.now() - client.seen > 15_000) { client.socket.close(4000, "Reconnect session"); continue; }
        if (owner && owner !== client.owner) {
          client.owner = owner; this.send(client, { type: "hello", config: await this.config() });
          if (client.address) await command(this.pool, client.id, client.address, client.origin, { type: "attach" });
        }
      }
      await this.broadcastPublicLobby();
      this.auth.prune();
    } catch { this.fail(); }
  }
  async accept(socket: GatewaySocket, origin: string, localInput?: (packet: MatchInput) => boolean) {
    const client: Client = { id: randomUUID(), address: "", origin, socket, seen: Date.now(), closed: false, owner: null, session: "", expires: 0 };
    this.clients.set(client.id, client);
    let queued = Promise.resolve(), tokens = 120, refill = Date.now(), creates: number[] = [];
    const lastRoomAction = { room_message: 0, propose_stake: 0 };
    async function forwardInput(pool: Gateway["pool"], fields: Pick<MatchInput, "sequence" | "controls"> = {}) {
      const packet: MatchInput = { peer: client.id, address: client.address, ...fields };
      if (!localInput?.(packet)) await publish(pool, INPUT_CHANNEL, packet);
    }
    this.send(client, { type: "hello", config: await this.config() });
    const authorize = async (address: string, token: string, fresh: boolean, existingExpiry?: number) => {
      const expires = fresh ? Date.now() + 3_600_000 : existingExpiry!;
      client.session = sessionHash(token); client.expires = expires;
      if (fresh) {
        await this.pool.query("DELETE FROM cabezones.sessions WHERE expires<=$1", [Date.now()]);
        await this.pool.query("INSERT INTO cabezones.sessions(hash,address,origin,expires) VALUES($1,$2,$3,$4)", [client.session, address, origin, expires]);
      }
      await this.pool.query("INSERT INTO cabezones.peers(address,peer,origin,session_hash) VALUES($1,$2,$3,$4) ON CONFLICT(address) DO UPDATE SET peer=excluded.peer,origin=excluded.origin,session_hash=excluded.session_hash", [address, client.id, origin, client.session]);
      client.address = address; client.owner = await onlineRuntime(this.pool);
      await command(this.pool, client.id, address, origin, { type: "attach" });
      this.send(client, { type: "authenticated", address, token, eligibility: await currentDeclaration(this.pool, client.session, address, origin) });
      void this.sendGoalTotal(client);
    };
    socket.on("message", (raw) => {
      const text = typeof raw === "string" ? raw : raw instanceof ArrayBuffer ? Buffer.from(raw).toString() : ArrayBuffer.isView(raw) ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString() : String(raw);
      tokens = Math.min(120, tokens + (Date.now() - refill) * 0.08); refill = Date.now();
      if (Buffer.byteLength(text) > 16_384 || --tokens < 0) { socket.close(4008, "Too many requests"); return; }
      queued = queued.then(async () => {
        if (client.closed) return;
        client.seen = Date.now();
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid request.");
        const message = value as ClientMessage;
        if (message.type === "challenge" && !client.address && typeof message.address === "string") {
          const config = await this.config();
          this.send(client, { type: "challenge", input: this.auth.challenge(client.id, message.address, origin, config.cluster === "mainnet-beta" ? "solana:mainnet" : `solana:${config.cluster}`) }); return;
        }
        if (message.type === "authenticate" && !client.address && typeof message.address === "string" && Array.isArray(message.signedMessage) && Array.isArray(message.signature)) {
          const token = await this.auth.verify(client.id, origin, message.address, message.signedMessage, message.signature, message.format);
          await authorize(message.address, token, true); return;
        }
        if (message.type === "resume" && !client.address && typeof message.token === "string" && /^[a-f0-9]{64}$/.test(message.token) && typeof message.address === "string") {
          const result = await this.pool.query("SELECT address,expires FROM cabezones.sessions WHERE hash=$1 AND address=$2 AND origin=$3 AND expires>$4", [sessionHash(message.token), message.address, origin, Date.now()]);
          if (!result.rowCount) throw new Error("Sign in again with your wallet.");
          await authorize(message.address, message.token, false, Number(result.rows[0].expires)); return;
        }
        if (message.type === "ping" && typeof message.sentAt === "number") {
          if (client.address && Date.now() >= client.expires) { socket.close(4003, "Session expired"); return; }
          this.send(client, { type: "pong", sentAt: message.sentAt });
          if (client.address) await forwardInput(this.pool);
          return;
        }
        if (!client.address) throw new Error("Sign in with your wallet to play online.");
        if (Date.now() >= client.expires) { socket.close(4003, "Session expired"); return; }
        if (message.type === "eligibility") {
          const declaration = await saveDeclaration(this.pool, client.session, client.address, origin, message);
          this.send(client, { type: "eligibility", declaration }); return;
        }
        if (message.type === "logout") {
          await this.pool.query("DELETE FROM cabezones.sessions WHERE address=$1 AND origin=$2", [client.address, origin]);
          socket.close(1000, "Wallet disconnected"); return;
        }
        if (message.type === "input" && validControls(message.controls) && Number.isSafeInteger(message.sequence)) {
          await forwardInput(this.pool, { sequence: message.sequence, controls: message.controls }); return;
        }
        if ((message.type === "create" || message.type === "join" || message.type === "ready" || message.type === "propose_stake" || message.type === "prepare_deposit" || validPlayStakeOperation(message))
          && !await currentDeclaration(this.pool, client.session, client.address, origin)) throw new Error("Confirm you are 18 or older before creating or joining any online room.");
        if (!await onlineRuntime(this.pool)) throw new Error("The referee is starting. Try again in a few seconds.");
        if (message.type === "create" && typeof message.stake === "string") {
          creates = creates.filter((time) => time > Date.now() - 60_000);
          if (creates.length >= 6) throw new Error("Wait a moment before creating another room.");
          if (message.challengeId !== undefined && !isPlayerChallengeId(message.challengeId)) throw new Error("Invalid challenge.");
          const custom = message.team === CUSTOM_TEAM_ID ? parseCustomDesign(message.custom) : undefined;
          creates.push(Date.now()); await command(this.pool, client.id, client.address, origin, { type: "create", stake: message.stake, team: message.team, custom, challengeId: message.challengeId }); return;
        }
        if (message.type === "join" && typeof message.code === "string" && /^[a-f0-9]{12}$/i.test(message.code)) {
          const custom = message.team === CUSTOM_TEAM_ID ? parseCustomDesign(message.custom) : undefined;
          await command(this.pool, client.id, client.address, origin, { type: "join", code: message.code.toUpperCase(), team: message.team, custom }); return;
        }
        if (message.type === "ready" && typeof message.code === "string" && /^[A-F0-9]{12}$/.test(message.code)) {
          if (message.revision !== undefined && (!Number.isSafeInteger(message.revision) || message.revision < 0)) throw new Error("Invalid stake revision.");
          await command(this.pool, client.id, client.address, origin, { type: "ready", code: message.code, revision: message.revision }); return;
        }
        if (validRoomAction(message)) {
          const now = Date.now();
          if (now - lastRoomAction[message.type] < 1000) throw new Error("Wait a moment before trying again.");
          lastRoomAction[message.type] = now;
          await command(this.pool, client.id, client.address, origin, message.type === "room_message"
            ? { type: message.type, code: message.code, text: message.text }
            : { type: message.type, code: message.code, stake: message.stake, revision: message.revision });
          return;
        }
        if (message.type === "leave" || message.type === "funding") { await command(this.pool, client.id, client.address, origin, { type: message.type }); return; }
        if (validPlayStakeOperation(message)) { await command(this.pool, client.id, client.address, origin, message); return; }
        if (message.type === "settlement_submitted" && /^[a-f0-9]{64}$/.test(message.matchId) && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(message.signature)) {
          await command(this.pool, client.id, client.address, origin, { type: message.type, matchId: message.matchId, signature: message.signature }); return;
        }
        if ((message.type === "prepare_deposit" || message.type === "prepare_settlement") && typeof message.requestId === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(message.requestId)) {
          await command(this.pool, client.id, client.address, origin, { type: message.type, requestId: message.requestId }); return;
        }
        throw new Error("Invalid request.");
      }).catch((error) => this.send(client, { type: "error", message: error instanceof Error && !(error instanceof SyntaxError) ? error.message : "Invalid request." }));
    });
    socket.on("error", () => { /* Close handles ownership cleanup. */ });
    socket.on("close", () => {
      client.closed = true; this.auth.challenges.delete(client.id); this.clients.delete(client.id);
      if (client.address && !this.dead) {
        void this.pool.query("DELETE FROM cabezones.peers WHERE address=$1 AND peer=$2", [client.address, client.id])
          .then(() => command(this.pool, client.id, client.address, origin, { type: "detach" })).catch(() => {});
      }
    });
    this.send(client, { type: "lobby", rooms: await publicLobby(this.pool) });
  }
}
let current: Promise<Gateway> | null = null;
export async function gateway() {
  if (current && (await current).dead) current = null;
  if (!current) {
    const hub = new Gateway();
    current = hub.open().catch((error) => { hub.fail(); current = null; throw error; });
  }
  return current;
}
