import type { Pool } from "pg";
import { PLATFORM_FEE_BPS, PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { rewardWallet } from "./reward-claims.ts";
import { fundedStakes } from "./stake-leaderboard.ts";

export async function accrueInstantPlayerRewards(pool: Pool, start: number, now = Date.now()) {
  if (!Number.isSafeInteger(start) || start > now) return;
  const { rows } = await pool.query<{ depositId: string; confirmedAt: string; fees: string; leaders: string[] }>(`
    WITH funded AS (${fundedStakes}), due AS (
      SELECT DISTINCT ON (funded.deposit_id) funded.deposit_id, funded.confirmed_at, funded.stake
      FROM funded LEFT JOIN cabezones.reward_deposits recorded ON recorded.deposit_id=funded.deposit_id
      WHERE recorded.deposit_id IS NULL AND funded.confirmed_at BETWEEN $2 AND $3
        AND funded.deposit_id ~ '^[0-9a-f]{64}:[01]$' AND floor(funded.stake * $4 / 10000) > 0
      ORDER BY funded.deposit_id, funded.confirmed_at
    ), batch AS (
      SELECT * FROM due ORDER BY confirmed_at, deposit_id LIMIT 100
    )
    SELECT deposit.deposit_id AS "depositId", deposit.confirmed_at AS "confirmedAt",
      floor(deposit.stake * $4 / 10000)::text AS fees,
      ARRAY(SELECT stake.wallet FROM funded stake
        WHERE (stake.funded_at, COALESCE(stake.deposit_id,'')) <= (deposit.confirmed_at, deposit.deposit_id)
          AND stake.funded_at >= EXTRACT(EPOCH FROM (date_trunc('week',
            to_timestamp(deposit.confirmed_at::double precision / 1000) AT TIME ZONE 'Europe/Madrid'
          ) AT TIME ZONE 'Europe/Madrid')) * 1000 AND stake.wallet <> $5
        GROUP BY stake.wallet ORDER BY SUM(stake.stake) DESC, MAX(stake.funded_at), stake.wallet LIMIT 2) AS leaders
    FROM batch deposit ORDER BY deposit.confirmed_at, deposit.deposit_id
  `, [Math.max(start - 7 * 86_400_000, now - 30 * 86_400_000), start, now, PLATFORM_FEE_BPS, PLATFORM_TREASURY]);

  for (const { depositId, confirmedAt, fees, leaders } of rows) {
    const [first, second] = leaders.length === 2 ? leaders.map(rewardWallet) : [null, null];
    await pool.query(`
      WITH deposit AS (
        INSERT INTO cabezones.reward_deposits(deposit_id, confirmed_at, fee_lamports) VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING RETURNING deposit_id, confirmed_at, fee_lamports
      ), payable AS (
        SELECT deposit_id, fee_lamports FROM deposit WHERE $4::text IS NOT NULL
        UNION ALL
        -- With only one ranked wallet, keep the fees reserved until this week's Top 2 is complete.
        SELECT pending.deposit_id, pending.fee_lamports FROM cabezones.reward_deposits pending JOIN deposit
          ON pending.confirmed_at <= deposit.confirmed_at AND pending.deposit_id <> deposit.deposit_id
        WHERE $4::text IS NOT NULL AND pending.creator_wallet IS NULL
          AND pending.confirmed_at >= EXTRACT(EPOCH FROM (date_trunc('week',
            to_timestamp(deposit.confirmed_at::double precision / 1000) AT TIME ZONE 'Europe/Madrid'
          ) AT TIME ZONE 'Europe/Madrid')) * 1000
          AND NOT EXISTS (SELECT 1 FROM cabezones.reward_deposit_credits credit WHERE credit.deposit_id=pending.deposit_id)
      ) INSERT INTO cabezones.reward_deposit_credits(deposit_id, wallet, lamports)
        SELECT deposit_id, split.wallet, split.lamports FROM payable CROSS JOIN LATERAL (VALUES
          ($4::text, fee_lamports - floor(fee_lamports / 2)), ($5::text, floor(fee_lamports / 2))
        ) AS split(wallet, lamports) WHERE split.lamports > 0 ON CONFLICT DO NOTHING
    `, [depositId, confirmedAt, fees, first, second]);
  }
}
