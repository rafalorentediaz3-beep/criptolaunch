import { createHmac, timingSafeEqual } from "node:crypto";
import type { SolanaSignInInput } from "@solana/wallet-standard-features";
import { WalletAuth } from "@/server/auth";
import { database } from "@/server/postgres";
import { requestRewardClaim, rewardClaimStatus, rewardDayAt, rewardPayoutHistory, rewardWallet } from "@/server/reward-claims";
import { allowedOrigin } from "@/server/gateway";
import { advanceRewardTransfer } from "@/server/reward-transfers";
import { REWARD_NETWORK_FEE_ESTIMATE_LAMPORTS } from "@/lib/solana/fees";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const statement = "Request a Football Heads reward payout to this wallet. This signature does not spend your SOL.";
const headers = { "Cache-Control": "no-store" };
let pool: ReturnType<typeof database> | undefined;

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });
function authorizationKey() {
  const key = process.env.REWARD_CLAIM_CHALLENGE_SECRET;
  return process.env.REWARD_CLAIMS_ENABLED === "true" && key && key.length >= 32 ? key : null;
}
const proofFor = (key: string, message: string) => createHmac("sha256", key).update(message).digest();

export async function GET(request: Request) {
  if (!authorizationKey()) return reply({ enabled: false });
  const requestedWallet = new URL(request.url).searchParams.get("wallet");
  let wallet: string | null;
  try { wallet = requestedWallet === null ? null : rewardWallet(requestedWallet); }
  catch { return reply({ error: "Invalid wallet." }, 400); }
  try {
    const rewardsPool = pool ??= database();
    return wallet === null ? reply({ enabled: true, payouts: await rewardPayoutHistory(rewardsPool) })
      : reply({ enabled: true, ...await rewardClaimStatus(rewardsPool, wallet) });
  } catch { return reply({ error: "Rewards are unavailable." }, 503); }
}

export async function POST(request: Request) {
  const key = authorizationKey();
  if (!key) return reply({ error: "Rewards are unavailable." }, 503);
  const origin = request.headers.get("origin") || "";
  if (!allowedOrigin(origin) || origin !== new URL(request.url).origin) return reply({ error: "Invalid origin." }, 403);
  const raw = await request.text();
  if (raw.length > 20_000) return reply({ error: "Request too large." }, 413);
  const auth = new WalletAuth();
  let wallet: string;
  try {
    const body = JSON.parse(raw);
    wallet = rewardWallet(body.wallet);
    if (body.action === "progress") {
      await advanceRewardTransfer(pool ??= database(), wallet).catch(() => undefined);
      return reply({ received: true });
    }
    if (body.action === "challenge") {
      const current = await rewardClaimStatus(pool ??= database(), wallet);
      if (current.usedToday || current.requestedLamports || BigInt(current.availableLamports) <= BigInt(REWARD_NETWORK_FEE_ESTIMATE_LAMPORTS)) {
        return reply({ error: "There is no reward available to claim today." }, 409);
      }
      const input = auth.challenge("request", wallet, origin, "solana:mainnet", statement);
      const encoded = Buffer.from(JSON.stringify(input)).toString("base64url");
      return reply({ input, challenge: `${encoded}.${proofFor(key, encoded).toString("hex")}` });
    }
    if (body.action !== "claim" || !Array.isArray(body.signedMessage) || !Array.isArray(body.signature)) throw new Error("Invalid action.");
    const match = typeof body.challenge === "string" && /^([\w-]{1,2048})\.([0-9a-f]{64})$/.exec(body.challenge);
    if (!match || !timingSafeEqual(proofFor(key, match[1]), Buffer.from(match[2], "hex"))) throw new Error("Invalid challenge.");
    const input: SolanaSignInInput = JSON.parse(Buffer.from(match[1], "base64url").toString("utf8"));
    const issued = Date.parse(input.issuedAt || "");
    const expires = Date.parse(input.expirationTime || "");
    if (!Number.isFinite(expires) || expires <= Date.now() || rewardDayAt(issued) !== rewardDayAt(Date.now())
      || input.address !== wallet || input.uri !== origin || input.statement !== statement) throw new Error("Expired challenge.");
    auth.challenges.set("request", { input, expires, address: wallet });
    await auth.verify("request", origin, wallet, body.signedMessage, body.signature, body.format);
  } catch { return reply({ error: "The wallet request could not be verified." }, 400); }

  try {
    const claim = await requestRewardClaim(pool ??= database(), wallet, Date.now(), process.env.REWARDS_TOKEN_MINT, REWARD_NETWORK_FEE_ESTIMATE_LAMPORTS);
    if (!claim) return reply({ error: "There is no reward available to claim today." }, 409);
    await advanceRewardTransfer(pool, wallet).catch(() => undefined);
    return reply({ claim }, 201);
  } catch { return reply({ error: "The reward request could not be saved." }, 503); }
}
