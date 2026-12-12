import type { Pool } from "pg";
import { PLATFORM_FEE_BPS, splitPlayerRewardPool } from "../lib/solana/fees.ts";

export type StakeLeader = { walletLabel: string; lamports: string };
export type BiggestStake = StakeLeader & { totalLamports: string };
export type DailyMatchFee = { date: string; lamports: string };
export type PlayerRewards = { leaders: StakeLeader[]; dailyFeeLamports: string; weeklyStakedLamports: string };
export type ActivityStats = {
  completedMatches: string; activePlayers: string; stakedLamports: string; largestLamports: string;
  matchFeeLamports: string; dailyMatchFees: DailyMatchFee[]; weeklyWagerers: StakeLeader[]; playerRewards: PlayerRewards;
};

export const fundedStakes = `
    SELECT player.wallet, (round.data->'ticket'->>'stake')::numeric AS stake, funding.time AS funded_at,
           (round.data->'ticket'->>'matchId') || ':' || player.side AS deposit_id, player.funded_at::bigint AS confirmed_at
    FROM cabezones.rooms r
    CROSS JOIN LATERAL (
      SELECT r.data
      UNION ALL
      SELECT previous.data FROM jsonb_array_elements(COALESCE(r.data->'pastStakes', '[]'::jsonb)) AS previous(data)
    ) AS round(data)
    CROSS JOIN LATERAL (VALUES
      (round.data->'ticket'->>'host', round.data->'funded'->>0, round.data->'fundedAt'->>0, 0),
      (round.data->'ticket'->>'guest', round.data->'funded'->>1, round.data->'fundedAt'->>1, 1)
    ) AS player(wallet, funded, funded_at, side)
    CROSS JOIN LATERAL (VALUES (COALESCE(player.funded_at, round.data->>'createdAt')::bigint)) AS funding(time)
    WHERE r.updated >= $1 AND funding.time >= $1
      AND round.data->'ticket'->>'cluster' = 'mainnet-beta'
      AND (round.data->'ticket'->>'stake')::numeric > 0
      AND player.funded = 'true' AND LENGTH(player.wallet) > 8
`;

export async function stakeLeaderboard(pool: Pool, now = Date.now()): Promise<StakeLeader[]> {
  const result = await pool.query<StakeLeader>(`
    WITH funded AS (${fundedStakes})
    SELECT LEFT(wallet,4) || '…' || RIGHT(wallet,4) AS "walletLabel", SUM(stake)::text AS lamports
    FROM funded GROUP BY wallet ORDER BY SUM(stake) DESC, wallet LIMIT 10
  `, [now - 30 * 86_400_000]);
  return result.rows;
}

export async function biggestStakes(pool: Pool, now = Date.now()): Promise<BiggestStake[]> {
  const result = await pool.query<BiggestStake>(`
    WITH funded AS (${fundedStakes})
    SELECT LEFT(wallet,4) || '…' || RIGHT(wallet,4) AS "walletLabel", MAX(stake)::text AS lamports, SUM(stake)::text AS "totalLamports"
    FROM funded GROUP BY wallet ORDER BY MAX(stake) DESC, SUM(stake) DESC, wallet LIMIT 10
  `, [now - 30 * 86_400_000]);
  return result.rows;
}

// A read-only preview. Use the week containing the reward day, including on Sunday night.
export async function previewClosedPlayerRewardDay(pool: Pool, day: string, now = Date.now(), cutoff = Number.MAX_SAFE_INTEGER) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Use a calendar date in YYYY-MM-DD format.");
  const result = await pool.query<{ fees: string; leaders: string[] }>(`
    WITH funded AS (${fundedStakes}), bounds AS (
      SELECT EXTRACT(EPOCH FROM (date_trunc('week', $2::date::timestamp) AT TIME ZONE 'Europe/Madrid')) * 1000 AS week_start,
             EXTRACT(EPOCH FROM ($2::date::timestamp AT TIME ZONE 'Europe/Madrid')) * 1000 AS day_start,
             LEAST(EXTRACT(EPOCH FROM (($2::date + 1)::timestamp AT TIME ZONE 'Europe/Madrid')) * 1000, $5::bigint) AS day_end
    ), leaders AS (
      SELECT wallet, SUM(stake) AS total, MAX(funded_at) AS reached_at
      FROM funded, bounds WHERE funded_at >= week_start AND funded_at < day_end
      GROUP BY wallet ORDER BY total DESC, reached_at, wallet LIMIT 2
    )
    SELECT (SELECT COALESCE(SUM(floor(stake * $4 / 10000)), 0)::text
            FROM funded WHERE funded_at >= day_start AND funded_at < day_end) AS fees,
           ARRAY(SELECT wallet FROM leaders ORDER BY total DESC, reached_at, wallet) AS leaders
    FROM bounds WHERE day_end <= $3::bigint AND day_start < day_end
  `, [Date.parse(`${day}T00:00:00Z`) - 7 * 86_400_000, day, now, PLATFORM_FEE_BPS, cutoff]);
  const totals = result.rows[0];
  if (!totals) throw new Error("The requested reward day has not closed.");
  const poolLamports = BigInt(totals.fees);
  const share = totals.leaders.length === 2 ? splitPlayerRewardPool(poolLamports) : [];
  const recipients = totals.leaders.flatMap((wallet, rank) => share[rank] > 0n ? [{
    wallet, lamports: share[rank].toString(), payoutId: `${day}:${wallet}`,
  }] : []);
  return { day, poolLamports: totals.fees, recipients };
}

export async function activityStats(pool: Pool, now = Date.now()): Promise<ActivityStats> {
  const result = await pool.query<Omit<ActivityStats, "playerRewards"> & Pick<PlayerRewards, "weeklyStakedLamports">>(`
    WITH funded AS (${fundedStakes}), calendar AS (
      SELECT to_timestamp($4::bigint::double precision / 1000) AT TIME ZONE 'Europe/Madrid' AS local_now
    ), periods AS (
      SELECT EXTRACT(EPOCH FROM (date_trunc('week', local_now) AT TIME ZONE 'Europe/Madrid')) * 1000 AS week_start,
             local_now::date AS today
      FROM calendar
    ), daily_fees AS (
      SELECT (to_timestamp(funded_at::double precision / 1000) AT TIME ZONE 'Europe/Madrid')::date AS day,
             SUM(floor(stake * $3 / 10000)) AS lamports
      FROM funded, periods
      WHERE funded_at BETWEEN EXTRACT(EPOCH FROM ((today - 6)::timestamp AT TIME ZONE 'Europe/Madrid')) * 1000 AND $4::bigint
      GROUP BY 1
    ), weekly_leaders AS (
      SELECT wallet, SUM(stake) AS total, MAX(funded_at) AS reached_at
      FROM funded, periods WHERE funded_at BETWEEN week_start AND $4::bigint
      GROUP BY wallet ORDER BY total DESC, reached_at, wallet LIMIT 10
    ), active AS (
      SELECT COUNT(DISTINCT player.wallet) AS players
      FROM cabezones.rooms r
      CROSS JOIN LATERAL (VALUES
        (r.data->>'host', r.data->'connected'->>0),
        (r.data->>'guest', r.data->'connected'->>1)
      ) AS player(wallet, connected)
      WHERE player.connected = 'true' AND r.updated > $2
        AND r.data->>'phase' IN ('waiting','ready','funding','countdown','playing','settling')
        AND EXISTS (SELECT 1 FROM cabezones.runtime WHERE singleton = true AND heartbeat > $2)
    )
    SELECT
      (SELECT COUNT(*) FROM cabezones.rooms WHERE data->>'recordKind' = 'online-goal-result')::text AS "completedMatches",
      (SELECT players FROM active)::text AS "activePlayers",
      COALESCE(SUM(stake), 0)::text AS "stakedLamports",
      COALESCE(MAX(stake), 0)::text AS "largestLamports",
      COALESCE(SUM(floor(stake * $3 / 10000)), 0)::text AS "matchFeeLamports",
      COALESCE((SELECT json_agg(json_build_object(
        'walletLabel', LEFT(wallet, 4) || '…' || RIGHT(wallet, 4), 'lamports', total::text
      ) ORDER BY total DESC, reached_at, wallet) FROM weekly_leaders), '[]'::json) AS "weeklyWagerers",
      COALESCE(SUM(stake) FILTER (
        WHERE funded_at BETWEEN (SELECT week_start FROM periods) AND $4::bigint
      ), 0)::text AS "weeklyStakedLamports",
      (SELECT json_agg(json_build_object(
        'date', to_char(today - days.ago, 'YYYY-MM-DD'), 'lamports', COALESCE(daily_fees.lamports, 0)::text
      ) ORDER BY days.ago) FROM periods CROSS JOIN generate_series(0, 6) AS days(ago)
      LEFT JOIN daily_fees ON daily_fees.day = today - days.ago) AS "dailyMatchFees"
    FROM funded
  `, [now - 30 * 86_400_000, now - 15_000, PLATFORM_FEE_BPS, now]);
  const { weeklyStakedLamports, ...stats } = result.rows[0];
  return { ...stats, playerRewards: { leaders: stats.weeklyWagerers.slice(0, 2), dailyFeeLamports: stats.dailyMatchFees[0].lamports, weeklyStakedLamports } };
}
