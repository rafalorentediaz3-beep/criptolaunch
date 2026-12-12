import { LAMPORTS_PER_SOL } from "../lib/solana/amounts.ts";
import { ONLINE_GOALS_PER_RANK, PLAYER_RANKS, SOL_PER_RANK } from "../lib/online/ranks.ts";

const stakeStep = BigInt(SOL_PER_RANK) * LAMPORTS_PER_SOL;
const goalsPerRank = BigInt(ONLINE_GOALS_PER_RANK);

export function playerRank(stakedLamports: string, onlineGoals: string) {
  const stakeSteps = BigInt(stakedLamports) / stakeStep;
  const goalSteps = BigInt(onlineGoals) / goalsPerRank;
  const earned = stakeSteps > goalSteps ? stakeSteps : goalSteps;
  const maxSteps = BigInt(PLAYER_RANKS.length - 1);
  const index = Number(earned > maxSteps ? maxSteps : earned);
  return {
    rank: PLAYER_RANKS[index],
    rankLevel: index + 1,
    goalTarget: index === PLAYER_RANKS.length - 1 ? null : (BigInt(index + 1) * goalsPerRank).toString(),
  };
}
