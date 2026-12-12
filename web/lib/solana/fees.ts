import { PublicKey, type Connection } from "@solana/web3.js";

export const PLATFORM_FEE_BPS = 400;
export const PLATFORM_TREASURY = "52Ke8gokk8pyBn2irSzTdC7tAtepD8onfw9QLg2KiWyH";
export const TREASURY_RESERVE_OPERATOR = "2p5hSHE2dsU1mURatBWWWjUUAADTFA946qJ1kBXFpHAz";
export const MAX_NETWORK_FEE_LAMPORTS = 100_000;
export const REWARD_NETWORK_FEE_ESTIMATE_LAMPORTS = 5_000;

export async function treasuryReserveShortfall(connection: Connection) {
  const [minimum, current] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(0, "confirmed"),
    connection.getBalance(new PublicKey(PLATFORM_TREASURY), "confirmed"),
  ]);
  if (!Number.isSafeInteger(minimum) || minimum <= 0 || !Number.isSafeInteger(current) || current < 0) {
    throw new Error("Could not verify the Solana reserve for the fee wallet.");
  }
  return Math.max(0, minimum - current);
}

export function splitPlayerRewardPool(lamports: bigint): [bigint, bigint] {
  if (lamports < 0n) throw new Error("Invalid reward pool.");
  const second = lamports / 2n;
  return [lamports - second, second];
}

// Commission is collected on each deposit, including subsequently cancelled bets.
// Round down to whole lamports; never use floating point for money.
export function wagerAmounts(stake: bigint | string) {
  const grossStake = BigInt(stake);
  if (grossStake < 0n) throw new Error("Invalid amount.");
  const commission = grossStake / 25n;
  const escrowStake = grossStake - commission;
  return { grossStake, commission, escrowStake, grossPot: grossStake * 2n,
    totalCommission: commission * 2n, prize: escrowStake * 2n };
}
