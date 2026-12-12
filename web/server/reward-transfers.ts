import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type Connection } from "@solana/web3.js";
import type { Pool } from "pg";
import { MAX_NETWORK_FEE_LAMPORTS, PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { rpcConnection } from "../lib/solana/rpc.ts";
import { encodeBase58 } from "../lib/solana/signature.ts";
import { pendingRewardClaims, recordTreasuryRewardReceipt } from "./reward-claims.ts";

type Attempt = { signature: string; wire_transaction: string; last_valid_block_height: string; source_wallet: string; net_lamports: string | null };

function payoutWallet(env: NodeJS.ProcessEnv) {
  if (!env.REWARD_PAYOUT_KEYPAIR || !env.REWARD_PAYOUT_WALLET) return null;
  const secret: unknown = JSON.parse(env.REWARD_PAYOUT_KEYPAIR);
  if (!Array.isArray(secret) || secret.length !== 64 || !secret.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
    throw new Error("The reward payout signer is invalid.");
  }
  const payer = Keypair.fromSecretKey(Uint8Array.from(secret));
  if (payer.publicKey.toBase58() !== env.REWARD_PAYOUT_WALLET || env.REWARD_PAYOUT_WALLET === PLATFORM_TREASURY) {
    throw new Error("The reward payout signer does not match the designated reserve.");
  }
  return payer;
}

export async function prepareRewardTransfer(pool: Pool, connection: Pick<Connection, "getBalance" | "getMinimumBalanceForRentExemption" | "getLatestBlockhash" | "getFeeForMessage">,
  payer: Keypair, claim: { id: string; wallet: string; lamports: string }) {
  const source = payer.publicKey.toBase58();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 20261208))", [source]);
    const { rows: [stored] } = await client.query<Attempt>(`
      SELECT signature, wire_transaction, last_valid_block_height, source_wallet, net_lamports::text
      FROM cabezones.reward_transfers WHERE claim_id=$1
    `, [claim.id]);
    if (stored) {
      if (stored.source_wallet !== source) throw new Error("The original reward reserve is unavailable.");
      await client.query("COMMIT");
      return stored;
    }
    const { rows: [pending] } = await client.query<{ wallet: string; lamports: string }>(`
      SELECT wallet, lamports::text FROM cabezones.reward_claims WHERE id=$1 AND signature IS NULL FOR UPDATE
    `, [claim.id]);
    if (!pending || pending.wallet !== claim.wallet || pending.lamports !== claim.lamports || pending.wallet === source) {
      await client.query("COMMIT");
      return null;
    }
    const amount = BigInt(pending.lamports);
    const { rows: [reserved] } = await client.query<{ lamports: string }>(`
      SELECT COALESCE(SUM(claim.lamports),0)::text AS lamports
      FROM cabezones.reward_transfers transfer JOIN cabezones.reward_claims claim ON claim.id=transfer.claim_id
      WHERE transfer.source_wallet=$1 AND claim.signature IS NULL
    `, [source]);
    const [life, balance, rent] = await Promise.all([
      connection.getLatestBlockhash("finalized"), connection.getBalance(payer.publicKey, "finalized"),
      connection.getMinimumBalanceForRentExemption(0, "finalized"),
    ]);
    const recipient = new PublicKey(pending.wallet);
    const messageFor = (lamports: bigint) => new TransactionMessage({ payerKey: payer.publicKey,
      recentBlockhash: life.blockhash, instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports })],
    }).compileToV0Message();
    const fee = (await connection.getFeeForMessage(messageFor(amount), "confirmed")).value;
    if (fee === null || fee > MAX_NETWORK_FEE_LAMPORTS || amount <= BigInt(fee) || !Number.isSafeInteger(balance)
      || BigInt(balance) < amount + BigInt(rent) + BigInt(reserved.lamports)) {
      await client.query("COMMIT");
      return null;
    }
    const net = amount - BigInt(fee);
    const message = messageFor(net);
    if ((await connection.getFeeForMessage(message, "confirmed")).value !== fee) {
      await client.query("COMMIT");
      return null;
    }
    const transaction = new VersionedTransaction(message);
    transaction.sign([payer]);
    const { rows: [created] } = await client.query<Attempt>(`
      INSERT INTO cabezones.reward_transfers(claim_id,signature,wire_transaction,last_valid_block_height,source_wallet,net_lamports)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING signature,wire_transaction,last_valid_block_height,source_wallet,net_lamports::text
    `, [claim.id, encodeBase58(transaction.signatures[0]), Buffer.from(transaction.serialize()).toString("base64"), life.lastValidBlockHeight, source, net.toString()]);
    await client.query("COMMIT");
    return created;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export async function advanceRewardTransfer(pool: Pool, wallet: string, env = process.env) {
  const payer = payoutWallet(env);
  if (!payer) return;
  const { rows: [settings] } = await pool.query<{ instant_from: string | null }>("SELECT instant_from FROM cabezones.reward_settings WHERE singleton");
  const now = Date.now();
  if (!settings?.instant_from || Number(settings.instant_from) > now) return;
  const [claim] = await pendingRewardClaims(pool, now, env.REWARDS_TOKEN_MINT, wallet, Number(settings.instant_from));
  if (!claim) return;
  const connection = await rpcConnection("mainnet-beta", env.REWARD_PAYOUT_RPC_URL);
  const attempt = await prepareRewardTransfer(pool, connection, payer, claim);
  if (!attempt) return;
  const { value: [known] } = await connection.getSignatureStatuses([attempt.signature], { searchTransactionHistory: true });
  if (known?.confirmationStatus === "finalized" && !known.err) {
    await recordTreasuryRewardReceipt(pool, connection, claim.id, attempt.signature);
  } else if (!known && await connection.getBlockHeight("finalized") <= Number(attempt.last_valid_block_height)) {
    // Resend only the original signed transaction. Keep a request reserved if the outcome is uncertain.
    const sent = await connection.sendRawTransaction(Buffer.from(attempt.wire_transaction, "base64"), { maxRetries: 3, preflightCommitment: "confirmed" });
    if (sent !== attempt.signature) throw new Error("The RPC returned an unexpected payout signature.");
  }
}
