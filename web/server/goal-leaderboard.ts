import type { Pool } from "pg";

export type GoalLeader = { walletLabel: string; goals: string };
export type WinningScore = { walletLabel: string; opponentLabel: string; scored: number; conceded: number };

const goalRows = `
  FROM cabezones.rooms r
  CROSS JOIN LATERAL (VALUES
    (r.data->>'host', (r.data->'score'->>0)::int),
    (r.data->>'guest', (r.data->'score'->>1)::int)
  ) AS player(wallet, goals)
  WHERE r.data->>'recordKind' = 'online-goal-result' AND player.goals > 0
`;

export async function goalLeaderboard(pool: Pool): Promise<GoalLeader[]> {
  const result = await pool.query<GoalLeader>(`
    SELECT LEFT(totals.wallet, 4) || '…' || RIGHT(totals.wallet, 4) AS "walletLabel", totals.goals::text AS goals
    FROM (SELECT player.wallet, SUM(player.goals) AS goals ${goalRows} AND LENGTH(player.wallet) > 8 GROUP BY player.wallet) AS totals
    ORDER BY totals.goals DESC, totals.wallet LIMIT 10
  `);
  return result.rows;
}

export async function goalsForWallet(pool: Pool, address: string): Promise<string> {
  const result = await pool.query<{ goals: string | null }>(`SELECT SUM(player.goals)::text AS goals ${goalRows} AND player.wallet = $1`, [address]);
  return result.rows[0]?.goals ?? "0";
}

export async function biggestWins(pool: Pool, now = Date.now()): Promise<WinningScore[]> {
  const result = await pool.query<WinningScore>(`
    WITH scores AS (
      SELECT data->>'host' AS host, data->>'guest' AS guest,
        (data->'score'->>0)::int AS home, (data->'score'->>1)::int AS away, (data->>'endedAt')::bigint AS ended
      FROM cabezones.rooms
      WHERE data->>'recordKind' = 'online-goal-result' AND updated >= $1 AND (data->>'endedAt')::bigint >= $1
    ), results AS (
      SELECT CASE WHEN home > away THEN host ELSE guest END AS winner,
        CASE WHEN home > away THEN guest ELSE host END AS opponent,
        GREATEST(home, away) AS scored, LEAST(home, away) AS conceded, ended
      FROM scores
      WHERE home <> away AND LENGTH(host) > 8 AND LENGTH(guest) > 8
    )
    SELECT LEFT(winner,4) || '…' || RIGHT(winner,4) AS "walletLabel",
      LEFT(opponent,4) || '…' || RIGHT(opponent,4) AS "opponentLabel", scored, conceded
    FROM results ORDER BY scored - conceded DESC, scored DESC, ended DESC, winner, opponent LIMIT 10
  `, [now - 30 * 86_400_000]);
  return result.rows;
}
