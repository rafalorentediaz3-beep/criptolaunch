import { database } from "../server/postgres.ts";
import { previewClosedPlayerRewardDay } from "../server/stake-leaderboard.ts";

const day = process.argv[2];
if (!day) throw new Error("Provide the closed reward day as YYYY-MM-DD.");

const pool = database();
try {
  const preview = await previewClosedPlayerRewardDay(pool, day);
  console.log(JSON.stringify({ kind: "player-fallback-preview", ...preview }, null, 2));
} finally {
  await pool.end();
}
