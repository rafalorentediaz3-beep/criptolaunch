import { randomUUID } from "node:crypto";
import { PublicKey, SystemProgram, type Connection } from "@solana/web3.js";
import type { Pool } from "pg";
import { PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { previewClosedPlayerRewardDay } from "./stake-leaderboard.ts";
import roster from "../lib/online/creator-roster.json" with { type: "json" };

const calendar = new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeZone: "Europe/Madrid" });
const maximumLamports = (1n << 64n) - 1n;
const creatorWallets = new Set(roster.map(entry => entry.wallet));
export const rewardDayAt = (now: number) => calendar.format(now);

export function rewardWallet(value: unknown): string {
  if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) || new PublicKey(value).toBase58() !== value) {
    throw new Error("Invalid Solana wallet.");
  }
  return value;
}

export async function creditRewardDay(pool: Pool, reward: {
  day: string; poolLamports: string; recipients: { wallet: string; lamports: string }[]; creatorWallet?: string;
}, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reward.day) || reward.day >= rewardDayAt(now)) throw new Error("The reward day must be closed.");
  const fee = BigInt(reward.poolLamports);
  const credits = new Map<string, string>();
  let allocated = 0n;
  for (const recipient of reward.recipients) {
    const wallet = rewardWallet(recipient.wallet);
    const amount = BigInt(recipient.lamports);
    if (credits.has(wallet) || wallet === PLATFORM_TREASURY || amount <= 0n) throw new Error("Invalid reward recipient or amount.");
    credits.set(wallet, amount.toString());
    allocated += amount;
  }
  if (fee < 0n || fee > maximumLamports || (credits.size > 0 && allocated !== fee) || credits.size > 2) throw new Error("Invalid daily allocation.");
  if (reward.creatorWallet && (!creatorWallets.has(reward.creatorWallet) || credits.size !== 1 || !credits.has(reward.creatorWallet))) throw new Error("Invalid creator allocation.");
  if (!reward.creatorWallet && credits.size > 0) {
    const amounts = [...credits.values()].map(BigInt);
    if (credits.size === 1 ? fee !== 1n : amounts.some(amount => amount < fee / 2n || amount > (fee + 1n) / 2n)) {
      throw new Error("Player rewards must be split equally.");
    }
  }
  const result = await pool.query<{ inserted: boolean }>(`
    WITH day AS (
      INSERT INTO cabezones.reward_days(reward_day, fee_lamports, creator_wallet) VALUES ($1, $2, $4)
      ON CONFLICT DO NOTHING RETURNING reward_day
    ), credits AS (
      INSERT INTO cabezones.reward_credits(reward_day, wallet, lamports)
      SELECT day.reward_day, item.wallet, item.lamports::numeric
      FROM day CROSS JOIN jsonb_to_recordset($3::jsonb) AS item(wallet text, lamports text)
    ) SELECT EXISTS (SELECT 1 FROM day) AS inserted
  `, [reward.day, fee.toString(), JSON.stringify([...credits].map(([wallet, lamports]) => ({ wallet, lamports }))), reward.creatorWallet ?? null]);
  return result.rows[0].inserted;
}

async function verifiedCreator(pool: Pick<Pool, "query">, now: number, mint: string | undefined) {
  if (!mint) return null;
  const { rows: [state] } = await pool.query<{ eligible_wallet: string | null }>(`
    SELECT eligible_wallet FROM cabezones.reward_kol_status WHERE mint=$1 AND verified_until>$2
  `, [rewardWallet(mint), now]);
  if (!state || state.eligible_wallet && !creatorWallets.has(state.eligible_wallet)) throw new Error("Creator eligibility is unavailable.");
  return state.eligible_wallet;
}

export async function rewardClaimStatus(pool: Pool, wallet: string, now = Date.now(), mint = process.env.REWARDS_TOKEN_MINT) {
  const creator = await verifiedCreator(pool, now, mint);
  const result = await pool.query<{ availableLamports: string; heldLamports: string; requestedLamports: string | null; usedToday: boolean }>(`
    WITH balance AS (
      SELECT credit.lamports, ($3::text IS NULL OR ($1=$3 AND day.creator_wallet=$1)) IS TRUE AS claimable
      FROM cabezones.reward_credits AS credit JOIN cabezones.reward_days AS day USING (reward_day)
      WHERE credit.wallet=$1 AND credit.claim_id IS NULL AND credit.reward_day < $2
      UNION ALL
      SELECT credit.lamports, ($3::text IS NULL OR ($1=$3 AND deposit.creator_wallet=$1)) IS TRUE
      FROM cabezones.reward_deposit_credits AS credit JOIN cabezones.reward_deposits AS deposit USING (deposit_id)
      WHERE credit.wallet=$1 AND credit.claim_id IS NULL
    )
    SELECT COALESCE((SELECT SUM(lamports) FROM balance WHERE claimable), 0)::text AS "availableLamports",
      COALESCE((SELECT SUM(lamports) FROM balance WHERE NOT claimable), 0)::text AS "heldLamports",
      (SELECT lamports::text FROM cabezones.reward_claims WHERE wallet=$1 AND signature IS NULL) AS "requestedLamports",
      EXISTS (SELECT 1 FROM cabezones.reward_claims WHERE wallet=$1 AND (claim_day=$2 OR paid_day=$2)) AS "usedToday"
  `, [wallet, rewardDayAt(now), creator]);
  return result.rows[0];
}

export async function accrueClosedPlayerRewardDays(pool: Pool, startingDay: string, now = Date.now(), instantFrom?: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startingDay)) throw new Error("Invalid rewards start date.");
  const processingDay = rewardDayAt(now - 120_000);
  const result = await pool.query<{ day: string }>(`
    WITH first_day AS (
      SELECT GREATEST($1::date, COALESCE(MAX(reward_day) + 1, $1::date)) AS day
      FROM cabezones.reward_days
    )
    SELECT to_char(dates.day, 'YYYY-MM-DD') AS day
      FROM first_day CROSS JOIN LATERAL generate_series(first_day.day::timestamp,
        LEAST($2::date - 1, COALESCE($3::date, $2::date - 1))::timestamp, interval '1 day') AS dates(day)
    ORDER BY dates.day
  `, [startingDay, processingDay, instantFrom === undefined ? null : rewardDayAt(instantFrom - 1)]);
  const first = result.rows[0]?.day;
  // The match journal retains 30 days. A stale week needs audited backfill before crediting.
  if (first && Date.parse(`${first}T00:00:00Z`) < now - 22 * 86_400_000) throw new Error("Daily reward history needs reconciliation.");
  for (const { day } of result.rows) await creditRewardDay(pool, await previewClosedPlayerRewardDay(pool, day, now, instantFrom), now);
}

export async function requestRewardClaim(pool: Pool, wallet: string, now = Date.now(), mint = process.env.REWARDS_TOKEN_MINT, minimumFee = 0) {
  const day = rewardDayAt(now);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 20261207))", [wallet]);
    const creator = await verifiedCreator(client, now, mint);
    const existing = await client.query(`SELECT id FROM cabezones.reward_claims
      WHERE wallet=$1 AND (claim_day=$2 OR paid_day=$2 OR signature IS NULL)`, [wallet, day]);
    if (existing.rowCount) {
      await client.query("COMMIT");
      return null;
    }
    const id = randomUUID();
    const created = await client.query<{ lamports: string }>(`
      WITH available AS MATERIALIZED (
        SELECT credit.reward_day, credit.lamports
        FROM cabezones.reward_credits AS credit JOIN cabezones.reward_days AS day USING (reward_day)
        WHERE credit.wallet=$1 AND credit.claim_id IS NULL AND credit.reward_day < $2
          AND ($5::text IS NULL OR ($1=$5 AND day.creator_wallet=$1)) FOR UPDATE OF credit
      ), instant_available AS MATERIALIZED (
        SELECT credit.deposit_id, credit.lamports
        FROM cabezones.reward_deposit_credits AS credit JOIN cabezones.reward_deposits AS deposit USING (deposit_id)
        WHERE credit.wallet=$1 AND credit.claim_id IS NULL AND ($5::text IS NULL OR ($1=$5 AND deposit.creator_wallet=$1))
        FOR UPDATE OF credit
      ), claim AS (
        INSERT INTO cabezones.reward_claims(id, wallet, claim_day, requested_at, lamports)
        SELECT $3, $1, $2, $4, SUM(lamports)
        FROM (SELECT lamports FROM available UNION ALL SELECT lamports FROM instant_available) AS balance
        HAVING SUM(lamports) > $6
        RETURNING id, lamports
      ), reserved AS (
        UPDATE cabezones.reward_credits AS credit SET claim_id=claim.id FROM claim, available
        WHERE credit.wallet=$1 AND credit.reward_day=available.reward_day
      ), instant_reserved AS (
        UPDATE cabezones.reward_deposit_credits AS credit SET claim_id=claim.id FROM claim, instant_available
        WHERE credit.wallet=$1 AND credit.deposit_id=instant_available.deposit_id
      ) SELECT lamports::text FROM claim
    `, [wallet, day, id, now, creator, minimumFee]);
    await client.query("COMMIT");
    return created.rows[0] ? { id, lamports: created.rows[0].lamports } : null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function pendingRewardClaims(pool: Pool, now = Date.now(), mint = process.env.REWARDS_TOKEN_MINT, wallet?: string, requestedSince = 0) {
  const creator = await verifiedCreator(pool, now, mint);
  return (await pool.query<{ id: string; wallet: string; lamports: string }>(`
    SELECT claim.id, claim.wallet, claim.lamports::text FROM cabezones.reward_claims AS claim
    WHERE signature IS NULL AND requested_at >= $3 AND ($2::text IS NULL OR claim.wallet=$2)
      AND ($1::text IS NULL OR (claim.wallet=$1 AND NOT EXISTS (
      SELECT 1 FROM cabezones.reward_credits AS credit JOIN cabezones.reward_days AS day USING (reward_day)
      WHERE credit.claim_id=claim.id AND day.creator_wallet IS DISTINCT FROM $1
      UNION ALL
      SELECT 1 FROM cabezones.reward_deposit_credits AS credit JOIN cabezones.reward_deposits AS deposit USING (deposit_id)
      WHERE credit.claim_id=claim.id AND deposit.creator_wallet IS DISTINCT FROM $1
    ))) ORDER BY requested_at, claim.id
  `, [creator, wallet ?? null, requestedSince])).rows;
}

export async function rewardPayoutHistory(pool: Pool) {
  return (await pool.query<{ walletLabel: string; date: string; signature: string; lamports: string }>(`
    SELECT LEFT(claim.wallet,4) || '…' || RIGHT(claim.wallet,4) AS "walletLabel",
           to_char(claim.paid_day, 'YYYY-MM-DD') AS date, claim.signature,
           COALESCE(transfer.net_lamports, claim.lamports)::text AS lamports
    FROM cabezones.reward_claims AS claim LEFT JOIN cabezones.reward_transfers AS transfer ON transfer.claim_id=claim.id
    WHERE claim.signature IS NOT NULL ORDER BY claim.paid_day DESC, claim.requested_at DESC, claim.id LIMIT 12
  `)).rows;
}

export async function recordTreasuryRewardReceipt(pool: Pool, connection: Pick<Connection, "getParsedTransaction">, id: string, signature: string) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) throw new Error("Invalid Solana transaction signature.");
  const { rows: [claim] } = await pool.query<{ wallet: string; lamports: string; requested_at: string; signature: string | null;
    source_wallet: string | null; transfer_signature: string | null; net_lamports: string | null }>(`
    SELECT claim.wallet, claim.lamports::text, claim.requested_at, claim.signature, transfer.source_wallet,
           transfer.signature AS transfer_signature, transfer.net_lamports::text
    FROM cabezones.reward_claims AS claim LEFT JOIN cabezones.reward_transfers AS transfer ON transfer.claim_id=claim.id
    WHERE claim.id=$1
  `, [id]);
  if (!claim || (claim.signature && claim.signature !== signature) || (claim.transfer_signature && claim.transfer_signature !== signature)) {
    throw new Error("This reward request cannot accept that transaction.");
  }
  if (claim.signature === signature) return;
  const source = claim.source_wallet ?? PLATFORM_TREASURY;
  const receipt = await connection.getParsedTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
  if (!receipt?.meta || receipt.meta.err || receipt.blockTime == null
    || receipt.blockTime < Math.floor(Number(claim.requested_at) / 1000)
    || receipt.transaction.signatures[0] !== signature
    || !receipt.transaction.message.accountKeys.some(({ pubkey, signer }) => signer && pubkey.toBase58() === source)) {
    throw new Error("No matching finalized treasury payment.");
  }
  const transfers = receipt.transaction.message.instructions.filter(instruction =>
    instruction.programId.equals(SystemProgram.programId) && "parsed" in instruction && instruction.parsed.type === "transfer");
  const transfer = transfers[0];
  const info = transfer && "parsed" in transfer ? transfer.parsed.info : undefined;
  if (transfers.length !== 1 || info?.source !== source || info.destination !== claim.wallet
    || !Number.isSafeInteger(info.lamports) || BigInt(info.lamports) !== BigInt(claim.net_lamports ?? claim.lamports)
    || claim.net_lamports !== null && (!Number.isSafeInteger(receipt.meta.fee) || BigInt(info.lamports) + BigInt(receipt.meta.fee) !== BigInt(claim.lamports))) {
    throw new Error("The payment must contain the exact SOL transfer from the treasury to the claimant.");
  }
  const result = await pool.query(`UPDATE cabezones.reward_claims SET signature=$2, paid_day=$3
    WHERE id=$1 AND (signature IS NULL OR signature=$2)`, [id, signature, rewardDayAt(receipt.blockTime * 1000)]);
  if (result.rowCount !== 1) throw new Error("The reward request changed while verifying the transaction.");
}
