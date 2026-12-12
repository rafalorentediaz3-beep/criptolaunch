import { database } from "@/server/postgres";
import { activityStats, biggestStakes, stakeLeaderboard } from "@/server/stake-leaderboard";
import { biggestWins, goalLeaderboard } from "@/server/goal-leaderboard";

export const runtime = "nodejs";
export const preferredRegion = "iad1";
export const dynamic = "force-dynamic";

let pool: ReturnType<typeof database> | undefined;

export async function GET() {
  try {
    const databasePool = pool ??= database();
    const now = Date.now();
    const [players, goals, stakes, wins, activity] = await Promise.all([
      stakeLeaderboard(databasePool, now), goalLeaderboard(databasePool), biggestStakes(databasePool, now), biggestWins(databasePool, now), activityStats(databasePool, now),
    ]);
    return Response.json({ players, goals, stakes, wins, activity }, { headers: {
      "Cache-Control": "public, max-age=0, must-revalidate",
      "Vercel-CDN-Cache-Control": "public, s-maxage=2, must-revalidate",
    } });
  } catch {
    return Response.json({ error: "Leaderboard unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
