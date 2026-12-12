import type { Pool } from "pg";
import type { SolanaSignInInput, SolanaSignInOutput } from "@solana/wallet-standard-features";
import { WalletAuth } from "./auth.ts";
import { sessionHash } from "./postgres.ts";
import { PlayerActionError } from "./players.ts";

export const PLAYER_COOKIE = "football_heads_players";
export const PLAYER_SESSION_MS = 30 * 24 * 60 * 60_000;
const statement = "Sign in to your Football Heads player profile. This signature does not transfer SOL or authorize wagers.";

export async function beginPlayerSignIn(pool: Pool, wallet: string, origin: string, chain: string, now = Date.now()) {
  let input: SolanaSignInInput;
  try { input = new WalletAuth(() => now).challenge("players", wallet, origin, chain, statement); }
  catch { throw new PlayerActionError("Connect a valid Solana wallet."); }
  await pool.query(`WITH expired AS (DELETE FROM cabezones.player_auth_challenges WHERE expires<=$4 AND (wallet,origin)<>($1,$2))
    INSERT INTO cabezones.player_auth_challenges(wallet,origin,input,expires) VALUES($1,$2,$3,$5)
    ON CONFLICT(wallet,origin) DO UPDATE SET input=excluded.input,expires=excluded.expires`,
  [wallet, origin, JSON.stringify(input), now, Date.parse(input.expirationTime!)]);
  return input;
}

export async function completePlayerSignIn(pool: Pool, wallet: string, origin: string, body: Record<string, unknown>, now = Date.now()) {
  if (typeof body.nonce !== "string" || !/^[a-f0-9]{48}$/.test(body.nonce)
    || !Array.isArray(body.signedMessage) || !Array.isArray(body.signature)) throw new PlayerActionError("Invalid sign-in request.");
  const { rows: [challenge] } = await pool.query<{ input: SolanaSignInInput; expires: string }>(`
    DELETE FROM cabezones.player_auth_challenges WHERE wallet=$1 AND origin=$2 AND expires>$3 AND input->>'nonce'=$4 RETURNING input,expires
  `, [wallet, origin, now, body.nonce]);
  if (!challenge) throw new PlayerActionError("The sign-in request expired. Please try again.", 401);
  const auth = new WalletAuth(() => now);
  auth.challenges.set("players", { input: challenge.input, expires: Number(challenge.expires), address: wallet });
  let token: string;
  try { token = await auth.verify("players", origin, wallet, body.signedMessage, body.signature, body.format as SolanaSignInOutput["signedMessageFormat"]); }
  catch { throw new PlayerActionError("The signature does not match your wallet.", 401); }
  await pool.query(`WITH expired AS (DELETE FROM cabezones.player_sessions WHERE expires<=$4)
    INSERT INTO cabezones.player_sessions(hash,wallet,origin,expires) VALUES($1,$2,$3,$5)`,
  [sessionHash(token), wallet, origin, now, now + PLAYER_SESSION_MS]);
  return token;
}

export async function playerSession(pool: Pool, token: string | undefined, wallet: string | undefined, origin: string, now = Date.now()) {
  if (!token || !/^[a-f0-9]{64}$/.test(token) || !wallet) return undefined;
  const result = await pool.query("SELECT wallet FROM cabezones.player_sessions WHERE hash=$1 AND wallet=$2 AND origin=$3 AND expires>$4",
    [sessionHash(token), wallet, origin, now]);
  return result.rowCount ? wallet : undefined;
}

export async function endPlayerSession(pool: Pool, token: string | undefined, origin: string) {
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return;
  await pool.query("DELETE FROM cabezones.player_sessions WHERE hash=$1 AND origin=$2", [sessionHash(token), origin]);
}
