import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { createMatchChain } from "./chain.ts";
import { MatchEngine } from "./engine.ts";
import { COMMAND_CHANNEL, INPUT_CHANNEL, EVENT_CHANNEL, LOBBY_CHANNEL, PostgresJournal, database, sessionDatabase, ensureSchema, publish, type EventPacket, type PeerCommand } from "./postgres.ts";
import { validControls, validPlayStakeOperation, validRoomAction } from "../lib/online/protocol.ts";
import { declarationEligible } from "./eligibility.ts";
import { attachMatchWebSockets } from "./match-websocket.ts";
import { createMatchDelivery, type MatchInput } from "./match-transport.ts";
import { accrueClosedPlayerRewardDays } from "./reward-claims.ts";
import { accrueInstantPlayerRewards } from "./reward-deposits.ts";
import { playerRoomReservation } from "./players.ts";

const pool = database();
const sessions = sessionDatabase();
await ensureSchema(pool);
const lease = await sessions.connect();
let stopping = false, draining = false, healthyAt = Date.now();
let localInput: ((packet: MatchInput) => boolean) | undefined;
// Standby is healthy once PostgreSQL is reachable. This lets Vercel complete
// a rolling deployment and stop the old leader before we acquire its lease.
const health = createServer((_request, response) => {
  response.statusCode = !stopping && Date.now() - healthyAt < 15_000 ? 200 : 503;
  response.setHeader("X-Match-Transport", localInput && matchSockets && !stopping ? "direct" : "relay");
  response.end();
});
const matchSockets = process.env.MATCH_GATEWAY_ENABLED === "true"
  ? attachMatchWebSockets(health, packet => localInput?.(packet) ?? false) : undefined;
health.listen(Number(process.env.PORT || 8788), process.env.HOST || "0.0.0.0");
// One PostgreSQL session lock elects one authoritative engine, including during rollouts.
while (!(await lease.query("SELECT pg_try_advisory_lock(1852730995, 20261113) AS acquired")).rows[0].acquired) {
  healthyAt = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
const owner = randomUUID();
const journal = await PostgresJournal.open(pool, owner);
const chain = await createMatchChain();
await pool.query("UPDATE cabezones.runtime SET config=$2,heartbeat=$3 WHERE singleton=true AND owner=$1", [owner, JSON.stringify(chain.config), Date.now()]);
const engine = new MatchEngine(chain, journal);
const peers = new Map<string, { id: string; seen: number; peer: Parameters<MatchEngine["attach"]>[1] }>();
const delivery = createMatchDelivery(
  matchSockets,
  () => journal.flush(),
  packet => publish(pool, EVENT_CHANNEL, packet),
  () => { healthyAt = 0; },
);
const deliver = (peer: string, event: Omit<EventPacket, "peer">, snapshot = false) => {
  // Public listings travel as a shared DB snapshot, never inside the 8KB notify payload.
  if (event.message?.type === "lobby") return;
  delivery.send({ peer, ...event }, snapshot);
};

engine.onLobby = () => {
  delivery.enqueue(async () => { await journal.flush(); await publish(pool, LOBBY_CHANNEL, { changed: true }); });
};

async function drain() {
  if (draining || stopping) return;
  draining = true;
  try {
    const records = await pool.query("SELECT id,peer,address,origin,body FROM cabezones.commands WHERE processed IS NULL ORDER BY id LIMIT 100");
    for (const record of records.rows as PeerCommand[]) {
      const current = (await pool.query("SELECT peer FROM cabezones.peers WHERE address=$1", [record.address])).rows[0]?.peer;
      const existing = peers.get(record.address);
      try {
        if (record.body.type === "detach") {
          if (existing?.id === record.peer) { engine.detach(record.address, existing.peer); peers.delete(record.address); }
        } else if (current === record.peer) {
          if (record.body.type === "attach") {
            if (existing && existing.id !== record.peer) deliver(existing.id, { kick: true });
            const peer: Parameters<MatchEngine["attach"]>[1] = {
              origin: record.origin,
              send: (message, snapshot) => deliver(record.peer, { message }, snapshot),
            };
            peers.set(record.address, { id: record.peer, seen: Date.now(), peer }); engine.attach(record.address, peer);
          } else if (existing?.id === record.peer) {
            existing.seen = Date.now();
            if ((record.body.type === "create" || record.body.type === "join" || record.body.type === "ready" || record.body.type === "propose_stake") && !await declarationEligible(pool, record.address, record.origin)) throw new Error("Confirm you are 18 or older before creating or joining any online room.");
            if (record.body.type === "create" && typeof record.body.stake === "string") {
              const reservation = record.body.challengeId === undefined ? undefined : await playerRoomReservation(pool, record.address, record.body.challengeId);
              if (reservation && reservation.stake !== record.body.stake) throw new Error("The stake must match the accepted challenge.");
              await engine.create(record.address, record.body.stake, Number(record.body.team), record.body.custom, reservation);
            }
            else if (record.body.type === "join" && typeof record.body.code === "string") await engine.join(record.address, record.body.code, Number(record.body.team), record.body.custom);
            else if (record.body.type === "ready" && typeof record.body.code === "string") engine.confirmReady(record.address, record.body.code, typeof record.body.revision === "number" ? record.body.revision : undefined);
            else if (validRoomAction(record.body)) await engine.roomAction(record.address, record.body);
            else if (record.body.type === "leave") engine.leave(record.address);
            else if (record.body.type === "funding") await engine.checkFunding(record.address);
            else if (validPlayStakeOperation(record.body)) {
              const message = record.body;
              if (message.type === "prepare_play_stake") {
                const offer = await engine.preparePlayStake(record.address, message.requestId);
                deliver(record.peer, { message: { type: "play_stake_offer", offer } });
              } else {
                const signature = await engine.submitPlayStake(record.address, message.offerId, message.signature);
                deliver(record.peer, { message: { type: "play_stake_submitted", requestId: message.requestId, signature } });
              }
            }
            else if (record.body.type === "settlement_submitted" && typeof record.body.matchId === "string" && typeof record.body.signature === "string") {
              await engine.recordSettlement(record.address, record.body.matchId, record.body.signature);
            }
            else if ((record.body.type === "prepare_deposit" || record.body.type === "prepare_settlement")
              && typeof record.body.requestId === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(record.body.requestId)) {
              const offer = await engine.prepareWalletOperation(record.address, record.body.type === "prepare_deposit" ? "deposit" : "settlement", record.body.requestId);
              deliver(record.peer, { message: { type: "transaction", offer } });
            }
          }
        }
        await journal.flush();
      } catch (error) {
        deliver(record.peer, { message: { type: "error", message: error instanceof Error ? error.message : "Could not complete the request." } });
      }
      await pool.query("UPDATE cabezones.commands SET processed=$2 WHERE id=$1", [record.id, Date.now()]);
    }
  } catch { healthyAt = 0; }
  finally { draining = false; }
}
function receiveInput(value: MatchInput) {
  if (stopping || journal.failure) return false;
  const peer = peers.get(value.address);
  if (!peer || peer.id !== value.peer) return false;
  peer.seen = Date.now();
  if (typeof value.sequence === "number" && validControls(value.controls)) engine.input(value.address, value.sequence, value.controls);
  return true;
}
lease.on("notification", (notification) => {
  if (stopping) return;
  if (notification.channel === COMMAND_CHANNEL) { void drain(); return; }
  if (notification.channel !== INPUT_CHANNEL || !notification.payload) return;
  try {
    receiveInput(JSON.parse(notification.payload));
  } catch { /* Ignore malformed/unowned internal input packets. */ }
});
lease.on("error", () => { healthyAt = 0; void stop(1); });
lease.on("end", () => { if (!stopping) { healthyAt = 0; void stop(1); } });
await lease.query(`LISTEN ${COMMAND_CHANNEL}`);
await lease.query(`LISTEN ${INPUT_CHANNEL}`);
localInput = receiveInput;
const ticker = setInterval(() => { if (!stopping) { engine.tick(); if (journal.failure) void stop(1); } }, 1000 / 120);
const polling = setInterval(() => { void drain(); }, 500);
const heartbeat = setInterval(() => {
  void pool.query("UPDATE cabezones.runtime SET heartbeat=$2 WHERE singleton=true AND owner=$1", [owner, Date.now()])
    .then((result) => { if (result.rowCount === 1 && !journal.failure) healthyAt = Date.now(); else void stop(1); }).catch(() => { healthyAt = 0; });
  for (const [address, peer] of peers) if (Date.now() - peer.seen > 10_000) {
    engine.detach(address, peer.peer);
    const room = engine.activeRoom(address);
    if (room) room.reconnectUntil[room.host === address ? 0 : 1] = peer.seen + 30_000;
    peers.delete(address);
  }
}, 3000);
const pruning = setInterval(() => {
  void journal.prune(Date.now() - 30 * 86_400_000);
  void pool.query("DELETE FROM cabezones.sessions WHERE expires < $1;", [Date.now()]);
  void pool.query("DELETE FROM cabezones.commands WHERE processed < $1", [Date.now() - 86_400_000]);
}, 60_000);
let creditingRewards: Promise<void> | undefined;
let lastLegacyCreditCheck = 0;
function accrueRewards() {
  if (process.env.MATCH_DB_PREPROVISIONED !== "true" || process.env.REWARDS_TOKEN_MINT || stopping || creditingRewards) return;
  creditingRewards = (async () => {
    const config = await pool.query<{ day: string; instant_from: string | null }>(
      "SELECT to_char(player_start_day, 'YYYY-MM-DD') AS day, instant_from FROM cabezones.reward_settings WHERE singleton");
    const settings = config.rows[0];
    if (!settings) return;
    const instantFrom = settings.instant_from === null ? undefined : Number(settings.instant_from);
    await journal.flush();
    const now = Date.now();
    if (instantFrom !== undefined) await accrueInstantPlayerRewards(pool, instantFrom, now);
    if (now - lastLegacyCreditCheck >= 60_000) {
      await accrueClosedPlayerRewardDays(pool, settings.day, now, instantFrom);
      lastLegacyCreditCheck = now;
    }
  })()
    .catch(() => { console.warn("Player reward credits could not be calculated. The next interval will retry."); })
    .finally(() => { creditingRewards = undefined; });
}
const rewardTicker = setInterval(accrueRewards, 5_000);
accrueRewards();
async function stop(code: number) {
  if (stopping) return; stopping = true;
  matchSockets?.close();
  clearInterval(ticker); clearInterval(polling); clearInterval(heartbeat); clearInterval(pruning);
  clearInterval(rewardTicker);
  try {
    for (const room of engine.rooms.values()) journal.save(room.code, room);
    await journal.flush(); await delivery.drain(); await creditingRewards;
    await lease.query("SELECT pg_advisory_unlock(1852730995, 20261113)");
  } catch { /* A lost lease must never be reacquired by this process. */ }
  lease.release(true); await sessions.end(); await pool.end(); health.close(); process.exit(code);
}
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { void stop(0); });
void drain();
console.log("Online referee active. Match state and sessions are stored in PostgreSQL.");
