import { Buffer } from "buffer";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type Connection } from "@solana/web3.js";
import type { Ticket, TransactionOffer } from "../online/protocol.ts";
import { ESCROW_ACCOUNT_SIZE, escrowInstruction } from "./escrow.ts";
import { MAX_NETWORK_FEE_LAMPORTS } from "./fees.ts";

const LIGHTHOUSE_PROGRAM_ID = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
// Lighthouse's read-only assertion variants. Memory operations can write and are excluded.
const LIGHTHOUSE_ASSERTION_ACCOUNTS: Readonly<Record<number, number>> = {
  2: 1, 3: 1, 4: 2, 5: 1, 6: 1, 7: 1, 8: 1, 9: 1, 10: 1, 11: 1, 12: 1, 13: 1, 14: 0,
};

export function preservesPlayBalanceOperation(original: VersionedTransaction, signed: VersionedTransaction) {
  const before = original.message;
  const after = signed.message;
  if (before.version !== 0 || after.version !== 0 || before.header.numRequiredSignatures !== 1
    || after.header.numRequiredSignatures !== 1 || original.signatures.some(signature => signature.some(Boolean))
    || before.addressTableLookups.length || after.addressTableLookups.length
    || before.recentBlockhash !== after.recentBlockhash) return false;

  const expected = TransactionMessage.decompile(before);
  const [operation, ...others] = expected.instructions.filter(item => !item.programId.equals(ComputeBudgetProgram.programId));
  if (!operation || others.length) return false;

  const actual = TransactionMessage.decompile(after);
  if (!actual.payerKey.equals(expected.payerKey)) return false;

  const originalAccounts = new Map(before.staticAccountKeys.map((address, index) => [address.toBase58(), index]));
  const referenced = new Set([actual.payerKey.toBase58()]);
  const signedAccounts = new Set<string>();
  for (const [index, address] of after.staticAccountKeys.entries()) {
    const key = address.toBase58();
    const originalIndex = originalAccounts.get(key);
    if (signedAccounts.has(key)) return false;
    signedAccounts.add(key);
    // Account ordering can change, but its privileges must stay the same.
    if (after.isAccountSigner(index) !== (originalIndex !== undefined && before.isAccountSigner(originalIndex))
      || after.isAccountWritable(index) !== (originalIndex !== undefined && before.isAccountWritable(originalIndex))) return false;
  }

  const budget = new Set<number>();
  let operationIncluded = false;
  for (const item of actual.instructions) {
    referenced.add(item.programId.toBase58());
    for (const account of item.keys) referenced.add(account.pubkey.toBase58());
    if (item.programId.equals(ComputeBudgetProgram.programId)) {
      const kind = item.data[0];
      const length = kind === 2 ? 5 : kind === 3 ? 9 : 0;
      if (!length || item.data.length !== length || item.keys.length || budget.has(kind)) return false;
      budget.add(kind);
    } else if (item.programId.equals(LIGHTHOUSE_PROGRAM_ID)) {
      if (item.data.length < 3 || item.keys.length !== LIGHTHOUSE_ASSERTION_ACCOUNTS[item.data[0]]) return false;
    } else {
      if (operationIncluded || !item.programId.equals(operation.programId) || !item.data.equals(operation.data)
        || item.keys.length !== operation.keys.length
        || item.keys.some((account, index) => !account.pubkey.equals(operation.keys[index].pubkey))) return false;
      operationIncluded = true;
    }
  }
  return operationIncluded && signedAccounts.size === referenced.size;
}

export function operationInstructions(offer: Pick<TransactionOffer, "action" | "payer" | "outcome" | "resultHash">, ticket: Ticket) {
  const { action, payer } = offer;
  if (![ticket.host, ticket.guest].includes(payer)) throw new Error("This wallet is not a participant in the escrow.");
  if (action === "create" && payer === ticket.host) return [escrowInstruction("create", ticket, payer)];
  if (action === "fund-start" && payer === ticket.guest) return [escrowInstruction("fund", ticket, payer), escrowInstruction("start", ticket, ticket.referee)];
  if (action === "start") return [escrowInstruction("start", ticket, ticket.referee)];
  if (action === "settle" && [0, 1, 2].includes(offer.outcome ?? -1)
    && (offer.outcome === 2 || payer === (offer.outcome === 0 ? ticket.host : ticket.guest))) {
    return [escrowInstruction("settle", ticket, ticket.referee, offer.outcome, offer.resultHash)];
  }
  throw new Error("The operation or fee payer does not match this game.");
}

export async function quoteDirectStake(connection: Connection, ticket: Ticket, payer: string, action: "create" | "fund-start" | "start") {
  const payerKey = new PublicKey(payer);
  const [lifetime, balance, reserve] = await Promise.all([
    connection.getLatestBlockhash("confirmed"),
    connection.getBalance(payerKey, "confirmed"),
    action === "create" ? connection.getMinimumBalanceForRentExemption(ESCROW_ACCOUNT_SIZE, "confirmed") : 0,
  ]);
  const message = new TransactionMessage({
    payerKey, recentBlockhash: lifetime.blockhash, instructions: operationInstructions({ action, payer }, ticket),
  }).compileToV0Message();
  const fee = (await connection.getFeeForMessage(message, "confirmed")).value;
  if (fee === null || !Number.isSafeInteger(fee) || fee < 0 || fee > MAX_NETWORK_FEE_LAMPORTS
    || !Number.isSafeInteger(balance) || balance < 0 || !Number.isSafeInteger(reserve) || reserve < 0) {
    throw new Error("Could not verify the wallet balance and deposit fee. Try again before signing.");
  }
  const stake = action === "start" ? 0n : BigInt(ticket.stake);
  return { balance: BigInt(balance), required: stake + BigInt(reserve) + BigInt(fee) };
}

// Rebuild every instruction locally. Server proposals cannot add transfers,
// change the payer, use lookup tables, select another program or alter the prize.
export async function verifyTransactionOffer(offer: TransactionOffer, ticket: Ticket, payer: string,
  result?: { outcome: number; hash: string }) {
  if (offer.matchId !== ticket.matchId || offer.payer !== payer || !Number.isSafeInteger(offer.lastValidBlockHeight)
    || !Number.isSafeInteger(offer.networkFeeLamports) || offer.networkFeeLamports < 0
    || offer.networkFeeLamports > MAX_NETWORK_FEE_LAMPORTS
    || typeof offer.transaction !== "string" || offer.transaction.length > 2000) throw new Error("Invalid transaction offer.");
  if (offer.action === "settle" && (!result || offer.outcome !== result.outcome || offer.resultHash !== result.hash)) {
    throw new Error("El cobro no coincide con el resultado del partido.");
  }
  const transaction = VersionedTransaction.deserialize(Buffer.from(offer.transaction, "base64"));
  const expected = new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: offer.blockhash,
    instructions: operationInstructions(offer, ticket) }).compileToV0Message();
  if (!Buffer.from(transaction.message.serialize()).equals(Buffer.from(expected.serialize()))) {
    throw new Error("The transaction contains unexpected terms or operations.");
  }
  if (offer.action !== "create") {
    const refereeIndex = transaction.message.staticAccountKeys.findIndex((key) => key.toBase58() === ticket.referee);
    if (refereeIndex < 0 || refereeIndex >= transaction.message.header.numRequiredSignatures) throw new Error("The referee's signature is missing.");
    const key = await crypto.subtle.importKey("raw", Uint8Array.from(new PublicKey(ticket.referee).toBytes()), { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("Ed25519", key, Uint8Array.from(transaction.signatures[refereeIndex]),
      Uint8Array.from(transaction.message.serialize()));
    if (!valid) throw new Error("The referee's signature is invalid.");
  }
  return transaction;
}
