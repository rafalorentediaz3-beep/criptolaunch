import { database } from "../server/postgres.ts";
import { pendingRewardClaims, recordTreasuryRewardReceipt } from "../server/reward-claims.ts";
import { formatSol } from "../lib/solana/amounts.ts";
import { PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { rpcConnection } from "../lib/solana/rpc.ts";

const [action, claimId, signature] = process.argv.slice(2);
if (action !== "list" && (action !== "record" || !claimId || !signature)) {
  throw new Error("Use list or record <claim-id> <finalized-signature>.");
}

const pool = database();
try {
  if (action === "list") {
    const claims = await pendingRewardClaims(pool);
    console.log(JSON.stringify({ treasury: PLATFORM_TREASURY,
      pending: claims.map(claim => ({ ...claim, sol: formatSol(claim.lamports) })) }, null, 2));
  } else {
    await recordTreasuryRewardReceipt(pool, await rpcConnection("mainnet-beta", process.env.SOLANA_RPC_URL), claimId, signature);
    console.log("Finalized treasury payment recorded.");
  }
} finally {
  await pool.end();
}
