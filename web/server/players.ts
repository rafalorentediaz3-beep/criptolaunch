import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { parseCustomDesign, CUSTOM_TEAM_ID } from "../lib/custom-team.ts";
import { playerById } from "../lib/teams.ts";
import { normalizeUsername, usernameError } from "../lib/profile/name.ts";
import { isPlayerChallengeId, type DirectMessage, type PlayerAvatar, type PlayerCard, type PlayerChallenge, type PlayerDirectory, type PlayerProfile } from "../lib/online/players.ts";
import { MAX_CHAT_BYTES } from "../lib/online/protocol.ts";
import { formatSol, parseSol } from "../lib/solana/amounts.ts";
import { goalsForWallet } from "./goal-leaderboard.ts";
import { playerRank } from "./player-rank.ts";

const ONLINE_MS = 30_000;
const INVITE_MS = 60 * 60_000;
type PlayerRow = { wallet: string; username: string; player: number; custom: PlayerAvatar["custom"]; seen: string };
const playerFields = 'p.wallet, p.username, p.avatar_player AS player, p.avatar_custom AS custom, p.last_seen AS seen';

export class PlayerActionError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

function playerId(wallet: string) {
  return createHash("sha256").update("football-heads-player:").update(wallet).digest("hex");
}

function card(row: PlayerRow, now: number): PlayerCard {
  return { id: playerId(row.wallet), username: row.username, avatar: { player: row.player, custom: row.custom }, online: Number(row.seen) > now - ONLINE_MS };
}

function name(value: unknown) {
  if (typeof value !== "string") throw new PlayerActionError("Choose a username.");
  const error = usernameError(value);
  if (error) throw new PlayerActionError(error);
  return normalizeUsername(value);
}

export async function savePlayerProfile(pool: Pool, wallet: string, value: Record<string, unknown>, now = Date.now()) {
  const username = name(value.username);
  const player = value.player;
  if (typeof player !== "number" || !Number.isInteger(player) || (player !== CUSTOM_TEAM_ID && !playerById.has(player))) {
    throw new PlayerActionError("Choose a Football Heads player.");
  }
  let custom = null;
  try { if (player === CUSTOM_TEAM_ID) custom = parseCustomDesign(value.custom); }
  catch { throw new PlayerActionError("Check your custom character."); }
  try {
    const result = await pool.query<PlayerRow>(`
      INSERT INTO cabezones.player_profiles AS p(wallet, username, avatar_player, avatar_custom, last_seen) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(wallet) DO UPDATE SET avatar_player=excluded.avatar_player,
        avatar_custom=excluded.avatar_custom, last_seen=excluded.last_seen
        WHERE NOT $6::boolean AND p.username=excluded.username RETURNING ${playerFields}
    `, [wallet, username, player, custom === null ? null : JSON.stringify(custom), now, value.onlyIfNew === true]);
    if (!result.rows[0]) throw new PlayerActionError(value.onlyIfNew === true ? "This wallet already has a profile." : "Your username is permanent.", 409);
    return card(result.rows[0], now);
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new PlayerActionError("That username is already taken.", 409);
    throw error;
  }
}

export async function markPlayerOnline(pool: Pool, wallet: string, now = Date.now()) {
  await pool.query("UPDATE cabezones.player_profiles SET last_seen=$2 WHERE wallet=$1 AND last_seen<=$3", [wallet, now, now - 7_000]);
}

export async function playerPresence(pool: Pool, wallet: string, now = Date.now()) {
  await markPlayerOnline(pool, wallet, now);
  const [notifications, me] = await Promise.all([playerInboxCount(pool, wallet, now), profileForWallet(pool, wallet, now)]);
  if (!me) return { notifications, me, rank: playerRank("0", "0") };
  const [goals, stakes] = await Promise.all([
    goalsForWallet(pool, wallet),
    pool.query<{ total: string }>("SELECT COALESCE(SUM(lamports),0)::text AS total FROM cabezones.player_wager_deposits WHERE wallet=$1", [wallet]),
  ]);
  return { notifications, me, rank: playerRank(stakes.rows[0]?.total ?? "0", goals) };
}

async function profileForWallet(pool: Pool, wallet: string, now: number) {
  const { rows: [row] } = await pool.query<PlayerRow>(`SELECT ${playerFields} FROM cabezones.player_profiles p WHERE p.wallet=$1`, [wallet]);
  return row ? card(row, now) : null;
}

export async function findOnlinePlayers(pool: Pool, search: string, now = Date.now(), limit = 30, excludedWallet?: string): Promise<PlayerCard[]> {
  const { rows } = await pool.query<PlayerRow>(`
    SELECT ${playerFields} FROM cabezones.player_profiles p
    WHERE ($1='' OR strpos(p.username,$1)>0) AND p.last_seen>$2 AND p.wallet IS DISTINCT FROM $4::text
    ORDER BY p.username LIMIT $3
  `, [normalizeUsername(search.slice(0, 40)), now - ONLINE_MS, limit, excludedWallet ?? null]);
  return rows.map(row => card(row, now));
}

async function friendsOf(pool: Pool, wallet: string, now: number, publicOnly = false) {
  const { rows } = await pool.query<PlayerRow & { accepted: boolean; sender: string }>(`
    SELECT ${playerFields}, f.accepted, f.sender FROM cabezones.player_friendships f
    JOIN cabezones.player_profiles p ON p.wallet=CASE WHEN f.first_wallet=$1 THEN f.second_wallet ELSE f.first_wallet END
    WHERE (f.first_wallet=$1 OR f.second_wallet=$1) AND (NOT $2::boolean OR f.accepted)
    ORDER BY p.username LIMIT 200
  `, [wallet, publicOnly]);
  const friends: PlayerCard[] = [], incoming: PlayerCard[] = [], outgoing: PlayerCard[] = [];
  for (const row of rows) (row.accepted ? friends : row.sender === wallet ? outgoing : incoming).push(card(row, now));
  return { friends, incoming, outgoing };
}

async function readProfile(pool: Pool, username: string, now: number): Promise<PlayerProfile | null> {
  const { rows: [row] } = await pool.query<PlayerRow>(`SELECT ${playerFields} FROM cabezones.player_profiles p WHERE p.username=$1`, [username]);
  if (!row) return null;
  const [goals, stakes, group] = await Promise.all([
    goalsForWallet(pool, row.wallet),
    pool.query<{ total: string }>("SELECT COALESCE(SUM(lamports),0)::text AS total FROM cabezones.player_wager_deposits WHERE wallet=$1", [row.wallet]),
    friendsOf(pool, row.wallet, now, true),
  ]);
  const stakedLamports = stakes.rows[0].total;
  return { ...card(row, now), ...playerRank(stakedLamports, goals), goals, stakedLamports, friends: group.friends };
}

async function readChallenges(pool: Pool, wallet: string, now: number): Promise<PlayerChallenge[]> {
  const { rows } = await pool.query<PlayerRow & Omit<PlayerChallenge, "player">>(`
    SELECT ${playerFields}, c.id, (c.challenger=$1) AS outgoing, c.state, c.stake_lamports::text AS stake,
      CASE WHEN r.data->>'phase'='waiting' AND (r.data->>'expiresAt')::bigint>$2 AND NOT COALESCE((r.data->>'closed')::boolean,false)
           THEN r.code ELSE NULL END AS room
    FROM cabezones.player_challenges c
    JOIN cabezones.player_profiles p ON p.wallet=CASE WHEN c.challenger=$1 THEN c.opponent ELSE c.challenger END
    LEFT JOIN LATERAL (SELECT code,data FROM cabezones.rooms WHERE data->>'challengeId'=c.id::text ORDER BY updated DESC LIMIT 1) r ON true
    WHERE ($1 IN (c.challenger,c.opponent)) AND c.expires>$2 AND c.state IN ('pending','accepted')
      AND (r.code IS NULL OR r.data->>'phase'='waiting' AND (r.data->>'expiresAt')::bigint>$2)
    ORDER BY c.expires DESC, c.id LIMIT 30
  `, [wallet, now]);
  return rows.map(({ id, outgoing, state, stake, room, ...row }) => ({ id, outgoing, state, stake, room, player: card(row, now) }));
}

export async function playerDirectory(pool: Pool, { wallet, username, search = "", now = Date.now() }: {
  wallet?: string; username?: string; search?: string; now?: number;
}): Promise<PlayerDirectory> {
  const [players, me, profile] = await Promise.all([
    findOnlinePlayers(pool, search, now),
    wallet ? profileForWallet(pool, wallet, now) : null,
    username ? readProfile(pool, name(username), now) : null,
  ]);
  const [group, challenges, conversations] = wallet && me ? await Promise.all([
    friendsOf(pool, wallet, now), readChallenges(pool, wallet, now), readConversations(pool, wallet, now),
  ]) : [{ friends: [], incoming: [], outgoing: [] }, [], []];
  return { signedIn: !!wallet, me, players, profile, ...group, challenges, conversations };
}

async function otherPlayer(pool: Pool, wallet: string, username: unknown) {
  const target = name(username);
  const { rows: [row] } = await pool.query<{ wallet: string; registered: boolean }>(`
    SELECT wallet, EXISTS(SELECT 1 FROM cabezones.player_profiles WHERE wallet=$1) AS registered
    FROM cabezones.player_profiles WHERE username=$2 AND wallet<>$1
  `, [wallet, target]);
  if (!row?.registered) throw new PlayerActionError("Choose another registered player.", 404);
  return row.wallet;
}

export async function changeFriendship(pool: Pool, wallet: string, username: unknown, action: "friend" | "acceptFriend" | "removeFriend") {
  const other = await otherPlayer(pool, wallet, username);
  const pair = 'first_wallet=LEAST($1::text COLLATE "C",$2::text COLLATE "C") AND second_wallet=GREATEST($1::text COLLATE "C",$2::text COLLATE "C")';
  if (action === "friend") {
    await pool.query(`INSERT INTO cabezones.player_friendships(first_wallet,second_wallet,sender)
      VALUES(LEAST($1::text COLLATE "C",$2::text COLLATE "C"),GREATEST($1::text COLLATE "C",$2::text COLLATE "C"),$1)
      ON CONFLICT DO NOTHING`, [wallet, other]);
  } else if (action === "acceptFriend") {
    const result = await pool.query(`UPDATE cabezones.player_friendships SET accepted=true WHERE ${pair} AND sender=$2`, [wallet, other]);
    if (!result.rowCount) throw new PlayerActionError("That request is no longer available.", 409);
  } else {
    await pool.query(`DELETE FROM cabezones.player_friendships WHERE ${pair}`, [wallet, other]);
  }
}

export async function sendPlayerChallenge(pool: Pool, wallet: string, username: unknown, amount: unknown, now = Date.now()) {
  const other = await otherPlayer(pool, wallet, username);
  let lamports: bigint;
  try { lamports = typeof amount === "string" && amount.length <= 25 ? parseSol(amount) : 0n; }
  catch { throw new PlayerActionError("Enter a valid SOL amount."); }
  if (lamports <= 0n) throw new PlayerActionError("Enter a stake greater than 0 SOL.");
  // An invitation's ID identifies its automatic message as well. The message remains after the offer is replaced.
  const result = await pool.query(`WITH invitation AS (
    INSERT INTO cabezones.player_challenges AS c(id,challenger,opponent,stake_lamports,state,expires)
    VALUES($1,$2,$3,$4,'pending',$5) ON CONFLICT(challenger,opponent) DO UPDATE
    SET id=excluded.id, stake_lamports=excluded.stake_lamports, state='pending', expires=excluded.expires
    WHERE c.expires<=$6 OR c.state='declined' OR EXISTS (
      SELECT 1 FROM cabezones.rooms r WHERE r.data->>'challengeId'=c.id::text
        AND (r.data->>'phase'!='waiting' OR COALESCE((r.data->>'closed')::boolean,false)
             OR (r.data->>'expiresAt')::bigint<=$6)
    ) RETURNING id,challenger,opponent
  )
  INSERT INTO cabezones.player_messages(id,sender,recipient,body,sent_at)
  SELECT id,challenger,opponent,$7,$6 FROM invitation`, [
    randomUUID(), wallet, other, lamports.toString(), now + INVITE_MS, now,
    `Match challenge · ${formatSol(lamports)} SOL per player. Do you accept?`,
  ]);
  if (!result.rowCount) throw new PlayerActionError("A challenge is already open with this player.", 409);
}

export async function respondToChallenge(pool: Pool, wallet: string, id: unknown, accept: boolean, now = Date.now()) {
  if (!isPlayerChallengeId(id)) throw new PlayerActionError("Invalid challenge.");
  const result = await pool.query("UPDATE cabezones.player_challenges SET state=$3 WHERE id=$1 AND opponent=$2 AND state='pending' AND expires>$4",
    [id, wallet, accept ? "accepted" : "declined", now]);
  if (!result.rowCount) throw new PlayerActionError("This challenge is no longer available.", 409);
}

export async function playerRoomReservation(pool: Pool, wallet: string, id: unknown, now = Date.now()) {
  if (!isPlayerChallengeId(id)) throw new Error("Invalid challenge.");
  const { rows: [result] } = await pool.query<{ opponent: string; stake: string }>(`
    SELECT opponent, stake_lamports::text AS stake FROM cabezones.player_challenges
    WHERE id=$1 AND challenger=$2 AND state='accepted' AND expires>$3
  `, [id, wallet, now]);
  if (!result) throw new Error("This challenge is unavailable. Check your Players page.");
  return { id, ...result };
}

export async function readConversations(pool: Pool, wallet: string, now = Date.now()) {
  const { rows } = await pool.query<PlayerRow>(`
    WITH contacts AS (
      SELECT recipient AS wallet, sent_at FROM cabezones.player_messages WHERE sender=$1
      UNION ALL SELECT sender AS wallet, sent_at FROM cabezones.player_messages WHERE recipient=$1
    ), recent AS (SELECT wallet,MAX(sent_at) AS latest FROM contacts GROUP BY wallet ORDER BY latest DESC LIMIT 25)
    SELECT ${playerFields} FROM recent JOIN cabezones.player_profiles p USING(wallet) ORDER BY recent.latest DESC, p.username
  `, [wallet]);
  return rows.map(row => card(row, now));
}

export async function countUnreadPlayerMessages(pool: Pool, wallet: string, since: number, until: number) {
  const { rows: [row] } = await pool.query<{ count: string; invitations: string }>(`
    SELECT count(*)::text AS count,
      count(*) FILTER (WHERE c.id IS NOT NULL)::text AS invitations
    FROM cabezones.player_messages m
    LEFT JOIN cabezones.player_challenges c ON c.id=m.id AND c.challenger=m.sender AND c.opponent=m.recipient
    WHERE m.recipient=$1 AND m.sent_at > $2 AND m.sent_at <= $3
  `, [wallet, since, until]);
  return { count: Number(row?.count ?? 0), invitations: Number(row?.invitations ?? 0) };
}

async function messageRecipient(pool: Pool, wallet: string, username: unknown, recipientId: unknown) {
  const other = await otherPlayer(pool, wallet, username);
  if (playerId(other) !== recipientId) throw new PlayerActionError("Open the player's profile again to continue this chat.", 409);
  return other;
}

export async function readPlayerMessages(pool: Pool, wallet: string, username: unknown, recipientId: unknown): Promise<DirectMessage[]> {
  const other = await messageRecipient(pool, wallet, username, recipientId);
  const { rows } = await pool.query<DirectMessage>(`
    SELECT m.id,m.body AS text,(m.sender=$1) AS mine,m.sent_at::text AS "sentAt",
      CASE WHEN c.state='pending' AND c.expires<=$3 THEN 'expired' ELSE c.state END AS "challengeState",
      c.stake_lamports::text AS "challengeStake"
    FROM (
      SELECT * FROM cabezones.player_messages WHERE (sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1)
      ORDER BY sent_at DESC,id DESC LIMIT 50
    ) AS m LEFT JOIN cabezones.player_challenges c ON c.id=m.id AND c.challenger=m.sender AND c.opponent=m.recipient
    ORDER BY m.sent_at,m.id
  `, [wallet, other, Date.now()]);
  return rows;
}

export async function sendPlayerMessage(pool: Pool, wallet: string, username: unknown, recipientId: unknown, value: unknown, now = Date.now()) {
  const other = await messageRecipient(pool, wallet, username, recipientId);
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || Buffer.byteLength(text) > MAX_CHAT_BYTES || /[\u0000-\u001f\u007f]/.test(text)) {
    throw new PlayerActionError(`Enter a message up to ${MAX_CHAT_BYTES} bytes.`);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 20261209))", [wallet]);
    const result = await client.query(`INSERT INTO cabezones.player_messages(id,sender,recipient,body,sent_at)
      SELECT $1,$2,$3,$4,$5 WHERE (SELECT COUNT(*) FROM cabezones.player_messages WHERE sender=$2 AND sent_at>$6)<6`,
    [randomUUID(), wallet, other, text, now, now - 12_000]);
    if (!result.rowCount) throw new PlayerActionError("Wait a moment before sending another message.", 429);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function playerInboxCount(pool: Pool, wallet: string, now = Date.now()) {
  const { rows: [result] } = await pool.query<{ count: number }>(`
    SELECT ((SELECT COUNT(*) FROM cabezones.player_friendships
          WHERE $1 IN (first_wallet,second_wallet) AND sender<>$1 AND NOT accepted)
      + (SELECT COUNT(*) FROM cabezones.player_challenges WHERE opponent=$1 AND state='pending' AND expires>$2))::int AS count
  `, [wallet, now]);
  return result.count;
}
