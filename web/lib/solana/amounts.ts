export const LAMPORTS_PER_SOL = 1_000_000_000n;
// Keep RPC JSON numbers exact, including the two-player pot.
export const MAX_STAKE_LAMPORTS = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 2));

export function parseSol(value: string): bigint {
  if (!/^(0|[1-9]\d*)(\.\d{1,9})?$/.test(value)) throw new Error("Enter a SOL amount with up to 9 decimal places.");
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole) * LAMPORTS_PER_SOL + BigInt(fraction.padEnd(9, "0"));
  if (amount > MAX_STAKE_LAMPORTS) throw new Error("The amount exceeds this transaction's technical limit.");
  return amount;
}

export function formatSol(lamports: bigint | string): string {
  const value = BigInt(lamports);
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return `${value / LAMPORTS_PER_SOL}${fraction ? `.${fraction}` : ""}`;
}

export function formatSolDisplay(lamports: bigint | string): string {
  const value = BigInt(lamports);
  const unit = LAMPORTS_PER_SOL / 100n;
  if (value > 0n && value < unit) return "<0.01";
  const rounded = (value + unit / 2n) / unit;
  const text = `${rounded / 100n}.${(rounded % 100n).toString().padStart(2, "0")}`;
  return value % unit === 0n ? text : `≈${text}`;
}
