import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";
import { escrowInstruction, prepareTransaction, readEscrow, type EscrowAccount } from "../lib/solana/escrow.ts";
import type { PlayStakeOffer, ServerConfig, Ticket, TransactionOffer } from "../lib/online/protocol.ts";
import { assertSolanaNetwork } from "../lib/solana/network.ts";
import { MAX_NETWORK_FEE_LAMPORTS, PLATFORM_FEE_BPS, PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { operationInstructions } from "../lib/solana/transactions.ts";
import { rpcConnection } from "../lib/solana/rpc.ts";
import { confirmDeploymentSignature } from "../lib/solana/transport.mjs";
import { encodeBase58 } from "../lib/solana/signature.ts";
import { declarationAccess } from "./eligibility.ts";
import { createPlayBalanceRelay } from "./play-balance.ts";

export interface MatchChain {
  config: ServerConfig;
  inspect(ticket: Ticket): Promise<EscrowAccount | null>;
  start(ticket: Ticket): Promise<string | null>;
  settle(ticket: Ticket, outcome: number, hash: string): Promise<string | null>;
  eligible(address: string, origin: string): Promise<boolean>;
  prepareDeposit?(ticket: Ticket, payer: string, requestId: string): Promise<TransactionOffer>;
  preparePlayStake?(ticket: Ticket, owner: string, requestId: string): Promise<PlayStakeOffer>;
  submitPlayStake?(ticket: Ticket, owner: string, offerId: string, signature: string): Promise<string>;
  prepareSettlement?(ticket: Ticket, payer: string, outcome: number, hash: string, requestId: string): Promise<TransactionOffer>;
  confirmSettlement?(ticket: Ticket, payer: string, outcome: number, hash: string, signature: string): Promise<boolean>;
}

export async function createMatchChain(env: NodeJS.ProcessEnv = process.env): Promise<MatchChain> {
  const declaredAccess = declarationAccess(env);
  const cluster = env.SOLANA_CLUSTER === "mainnet-beta" ? "mainnet-beta" : env.SOLANA_CLUSTER === "localnet" ? "localnet" : "devnet";
  const config: ServerConfig = { cluster, programId: env.SOLANA_ESCROW_PROGRAM_ID || "", referee: "", wagersEnabled: false, mainnet: cluster === "mainnet-beta",
    feeBasisPoints: PLATFORM_FEE_BPS, treasury: PLATFORM_TREASURY, playerPaysNetwork: true,
    eligibilityMode: env.ELIGIBILITY_MODE === "declaration" ? "declaration" : "external" };
  const connection = await rpcConnection(cluster, env.SOLANA_RPC_URL);
  let signer: Keypair | null = null;
  if ((env.REFEREE_KEYPAIR || env.REFEREE_KEYPAIR_FILE) && config.programId) {
    try {
      const secret = env.REFEREE_KEYPAIR
        ? JSON.parse(env.REFEREE_KEYPAIR)
        : JSON.parse(await readFile(env.REFEREE_KEYPAIR_FILE!, "utf8"));
      if (!Array.isArray(secret) || secret.length !== 64 || !secret.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error("Invalid referee key.");
      signer = Keypair.fromSecretKey(Uint8Array.from(secret));
      config.referee = signer.publicKey.toBase58();
      const programId = new PublicKey(config.programId);
      if (["11111111111111111111111111111111", "Fg6PaFpoGXkYsidMpWxTWqkZq3z4LchGhyhbxxjMGYKx"].includes(config.programId)) throw new Error("The program has not been deployed.");
      const [genesis, program] = await Promise.all([connection.getGenesisHash(), connection.getAccountInfo(programId, "finalized")]);
      assertSolanaNetwork(cluster, genesis);
      if (!program?.executable) throw new Error("The program is not deployed.");
      config.wagersEnabled = cluster !== "mainnet-beta" || (env.MAINNET_WAGERS_ENABLED === "true"
        && (env.ELIGIBILITY_MODE === "declaration" || (!!env.ELIGIBILITY_SERVICE_URL?.startsWith("https://") && !!env.ELIGIBILITY_SERVICE_TOKEN)));
    } catch {
      // Never print RPC URLs, keypair contents or provider errors containing secrets.
      console.error("Wagers disabled: check the program, network and referee configuration.");
    }
  }
  let automaticPayer: Keypair | null = null;
  let payerReserve = 0;
  const pendingSettlements = new Map<string, { bytes: Uint8Array; signature: string; lastValidBlockHeight: number }>();
  const automaticKey = cluster === "localnet" ? env.LOCAL_SETTLEMENT_PAYER_KEYPAIR
    : cluster === "mainnet-beta" && env.MAINNET_AUTOMATIC_SETTLEMENT_ENABLED === "true" ? env.AUTOMATIC_SETTLEMENT_PAYER_KEYPAIR : undefined;
  if (automaticKey && config.wagersEnabled) {
    try {
      const bytes: unknown = JSON.parse(automaticKey);
      if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) throw new Error("Invalid settlement fee payer.");
      const feePayer = Keypair.fromSecretKey(Uint8Array.from(bytes));
      if (feePayer.publicKey.toBase58() === config.referee || feePayer.publicKey.toBase58() === config.treasury) throw new Error("Use a dedicated settlement fee payer.");
      payerReserve = await connection.getMinimumBalanceForRentExemption(0, "finalized");
      if (await connection.getBalance(feePayer.publicKey, "finalized") < payerReserve + MAX_NETWORK_FEE_LAMPORTS) throw new Error("The settlement fee payer is unfunded.");
      automaticPayer = feePayer;
      config.automaticSettlement = true;
    } catch {
      console.warn("Automatic settlement is unavailable. Players can still sign their claims.");
    }
  }

  let playBalance: Awaited<ReturnType<typeof createPlayBalanceRelay>> | undefined;
  if (env.PLAY_BALANCE_ENABLED === "true" && automaticPayer && signer) {
    try {
      if (cluster === "mainnet-beta") {
        const loader = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
        const [programData] = PublicKey.findProgramAddressSync([new PublicKey(config.programId).toBuffer()], loader);
        const deployed = await connection.getAccountInfo(programData, "finalized");
        const digest = env.PLAY_BALANCE_PROGRAM_DATA_SHA256;
        if (!digest || !deployed?.owner.equals(loader) || createHash("sha256").update(deployed.data.subarray(45)).digest("hex") !== digest) {
          throw new Error("The play balance contract upgrade could not be verified.");
        }
      }
      playBalance = await createPlayBalanceRelay(connection, automaticPayer, signer, payerReserve);
      config.playBalance = { feePayer: playBalance.feePayer, hostReserveLamports: playBalance.hostReserveLamports };
    } catch { console.warn("Play balance staking is unavailable. Players can deposit directly for a match."); }
  }

  function verifyEscrowConfig(ticket: Ticket): Keypair {
    if (!signer || !config.wagersEnabled) throw new Error("Wagers are not enabled.");
    if (ticket.referee !== signer.publicKey.toBase58() || ticket.programId !== config.programId || ticket.cluster !== config.cluster) throw new Error("Invalid escrow configuration.");
    return signer;
  }
  async function offer(ticket: Ticket, payer: string, action: TransactionOffer["action"], requestId: string, outcome?: number, hash?: string): Promise<TransactionOffer> {
    const referee = verifyEscrowConfig(ticket);
    const instructions = operationInstructions({ action, payer, outcome, resultHash: hash }, ticket);
    const { transaction, lifetime } = await prepareTransaction(connection, instructions, payer);
    if (action !== "create") transaction.sign([referee]);
    const fee = (await connection.getFeeForMessage(transaction.message, "confirmed")).value;
    if (fee === null || fee > MAX_NETWORK_FEE_LAMPORTS) throw new Error("Could not obtain an acceptable network fee. Try again.");
    return { requestId, matchId: ticket.matchId, action, payer, transaction: Buffer.from(transaction.serialize()).toString("base64"),
      ...lifetime, networkFeeLamports: fee, outcome, resultHash: hash };
  }
  return {
    config,
    preparePlayStake: playBalance?.prepare,
    submitPlayStake: playBalance?.submit,
    inspect: (ticket) => readEscrow(connection, ticket),
    async start(ticket) {
      const state = await readEscrow(connection, ticket);
      if (state?.state === 2) return null; // An uncertain prior submission already landed.
      throw new Error("A player must confirm the start with their deposit.");
    },
    async settle(ticket, outcome, hash) {
      const state = await readEscrow(connection, ticket);
      if (state && [3, 4].includes(state.state)) {
        pendingSettlements.delete(ticket.matchId);
        if (state.outcome !== outcome || state.resultHash !== hash) throw new Error("The escrow was already settled with a different result.");
        return null;
      }
      if (state?.state !== 2) throw new Error("The escrow is not available for settlement.");
      if (automaticPayer) {
        const referee = verifyEscrowConfig(ticket);
        const payer = automaticPayer.publicKey.toBase58();
        if ([ticket.host, ticket.guest, ticket.referee].includes(payer)) throw new Error("The settlement fee payer must be a separate account.");
        if (!/^[0-9a-f]{64}$/.test(hash) || Date.now() / 1000 >= ticket.settleDeadline) {
          pendingSettlements.delete(ticket.matchId);
          throw new Error("The match result is invalid or expired.");
        }
        let attempt = pendingSettlements.get(ticket.matchId);
        if (!attempt || await connection.getBlockHeight("finalized") > attempt.lastValidBlockHeight) {
          const instruction = escrowInstruction("settle", ticket, ticket.referee, outcome, hash);
          const { transaction, lifetime } = await prepareTransaction(connection, instruction, payer);
          const fee = (await connection.getFeeForMessage(transaction.message, "confirmed")).value;
          if (fee === null || fee > MAX_NETWORK_FEE_LAMPORTS) throw new Error("Could not obtain an acceptable network fee.");
          if (await connection.getBalance(automaticPayer.publicKey, "confirmed") < payerReserve + fee) throw new Error("Automatic settlement is temporarily unavailable.");
          transaction.sign([automaticPayer, referee]);
          attempt = { bytes: transaction.serialize(), signature: encodeBase58(transaction.signatures[0]), lastValidBlockHeight: lifetime.lastValidBlockHeight };
          pendingSettlements.set(ticket.matchId, attempt);
        }
        try {
          const submitted = await connection.sendRawTransaction(attempt.bytes, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 });
          if (submitted !== attempt.signature) throw new Error("The RPC returned a different settlement signature.");
        } catch {
          // The RPC response can be lost after acceptance. Check the local
          // signature and preserve the bytes for retries until they expire.
        }
        const receipt = await confirmDeploymentSignature(connection, attempt.signature, "finalized", { attempts: 24 });
        if (receipt.value.err) throw new Error("The automatic settlement failed.");
        pendingSettlements.delete(ticket.matchId);
        return attempt.signature;
      }
      throw new Error("The winner must sign the claim and pay its network fee.");
    },
    async prepareDeposit(ticket, payer, requestId) {
      const state = await readEscrow(connection, ticket);
      const now = Date.now() / 1000;
      if (!state && payer === ticket.host && now < ticket.depositDeadline) return offer(ticket, payer, "create", requestId);
      if (state?.state === 0 && payer === ticket.guest && now < ticket.depositDeadline) return offer(ticket, payer, "fund-start", requestId);
      if (state?.state === 1 && [ticket.host, ticket.guest].includes(payer) && now < ticket.settleDeadline - 120) return offer(ticket, payer, "start", requestId);
      throw new Error("That deposit is already confirmed, unavailable or expired.");
    },
    async prepareSettlement(ticket, payer, outcome, hash, requestId) {
      const state = await readEscrow(connection, ticket);
      if (state?.state !== 2 || Date.now() / 1000 >= ticket.settleDeadline) throw new Error("The escrow is not available to claim.");
      return offer(ticket, payer, "settle", requestId, outcome, hash);
    },
    async confirmSettlement(ticket, payer, outcome, hash, signature) {
      const receipt = await connection.getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
      if (!receipt?.meta || receipt.meta.err) return false;
      const expected = new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: receipt.transaction.message.recentBlockhash,
        instructions: operationInstructions({ action: "settle", payer, outcome, resultHash: hash }, ticket) }).compileToV0Message();
      return Buffer.from(expected.serialize()).equals(Buffer.from(receipt.transaction.message.serialize()));
    },
    async eligible(address, origin) {
      if (cluster !== "mainnet-beta") return true;
      if (!config.wagersEnabled) return false;
      if (env.ELIGIBILITY_MODE === "declaration") return declaredAccess(address, origin);
      if (!config.wagersEnabled || !env.ELIGIBILITY_SERVICE_URL || !env.ELIGIBILITY_SERVICE_TOKEN) return false;
      const response = await fetch(env.ELIGIBILITY_SERVICE_URL, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.ELIGIBILITY_SERVICE_TOKEN}` },
        body: JSON.stringify({ address, origin, product: "cabezones-sol-wager" }), signal: AbortSignal.timeout(8000), redirect: "error",
      });
      if (!response.ok) return false;
      const result = await response.json() as { eligible?: boolean; address?: string; expiresAt?: number };
      return result.eligible === true && result.address === address && typeof result.expiresAt === "number" && result.expiresAt > Date.now();
    },
  };
}
