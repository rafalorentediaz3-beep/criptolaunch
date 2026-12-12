import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction, type Connection } from "@solana/web3.js";
import type { PlayStakeOffer, Ticket } from "../online/protocol.ts";
import { DISCRIMINATORS, escrowInstruction } from "./escrow.ts";
import { MAX_NETWORK_FEE_LAMPORTS } from "./fees.ts";

const ACCOUNT = [93, 161, 156, 214, 233, 132, 140, 12];
const CREATE = [178, 97, 166, 174, 102, 168, 151, 163];
const FUND = [146, 217, 199, 26, 160, 235, 66, 162];
export const PLAY_BALANCE_OPERATIONS = {
  deposit: [186, 8, 114, 190, 105, 180, 185, 30], withdraw: [40, 143, 156, 140, 220, 153, 211, 217],
  authorize: [252, 202, 109, 37, 151, 121, 105, 185], revoke: [156, 69, 219, 67, 123, 163, 124, 236],
  close: [210, 105, 241, 215, 255, 41, 180, 97],
} as const;
const SYSTEM = { pubkey: SystemProgram.programId, isSigner: false, isWritable: false };
const account = (address: string, isSigner: boolean, isWritable: boolean) => ({ pubkey: new PublicKey(address), isSigner, isWritable });
const u64 = (amount: bigint) => { const buffer = Buffer.alloc(8); buffer.writeBigUInt64LE(amount); return buffer; };

export const playBalanceAddress = (program: PublicKey, owner: string) => PublicKey.findProgramAddressSync(
  [Buffer.from("play-vault"), new PublicKey(owner).toBuffer()], program,
);

export async function readPlayBalance(connection: Connection, programId: string, owner: string, commitment: "confirmed" | "finalized" = "finalized") {
  const program = new PublicKey(programId);
  const [address, bump] = playBalanceAddress(program, owner);
  const value = await connection.getAccountInfo(address, commitment);
  if (!value || value.owner.equals(SystemProgram.programId) && !value.executable && value.data.length === 0) return null;
  const bytes = Buffer.from(value.data);
  if (!value.owner.equals(program) || value.executable || bytes.length !== 113 || bytes[80] !== bump
    || !bytes.subarray(0, 8).equals(Buffer.from(ACCOUNT)) || !bytes.subarray(8, 40).equals(new PublicKey(owner).toBuffer())) {
    throw new Error("Invalid Football Heads balance account.");
  }
  const lamports = bytes.readBigUInt64LE(72);
  if (!Number.isSafeInteger(value.lamports) || BigInt(value.lamports) < lamports) throw new Error("Invalid Football Heads balance.");
  const delegate = bytes.subarray(40, 72);
  const referee = bytes.subarray(81, 113);
  return { lamports, delegate: delegate.some(Boolean) ? new PublicKey(delegate).toBase58() : null,
    referee: referee.some(Boolean) ? new PublicKey(referee).toBase58() : null };
}

type Operation = { type: "deposit" | "withdraw"; lamports: bigint } | { type: "authorize"; delegate: string; referee: string }
  | { type: "revoke" | "close" };
export function playBalanceInstruction(programId: string, owner: string, operation: Operation) {
  const programIdKey = new PublicKey(programId);
  const keys = [{ pubkey: playBalanceAddress(programIdKey, owner)[0], isWritable: true, isSigner: false }, account(owner, true, true)];
  if (operation.type === "deposit") keys.push(SYSTEM);
  let args = Buffer.alloc(0);
  if (operation.type === "deposit" || operation.type === "withdraw") {
    if (operation.lamports <= 0n) throw new Error("Enter an amount greater than zero.");
    args = u64(operation.lamports);
  } else if (operation.type === "authorize") {
    args = Buffer.concat([new PublicKey(operation.delegate).toBuffer(), new PublicKey(operation.referee).toBuffer()]);
  }
  return new TransactionInstruction({ programId: programIdKey, keys, data: Buffer.concat([Buffer.from(PLAY_BALANCE_OPERATIONS[operation.type]), args]) });
}

export function playStakeInstructions(ticket: Ticket, owner: string, delegate: string, feePayer: string, networkFeeLamports: number) {
  if (!Number.isSafeInteger(networkFeeLamports) || networkFeeLamports < 0 || networkFeeLamports > MAX_NETWORK_FEE_LAMPORTS
    || new Set([ticket.host, ticket.guest, ticket.referee, feePayer, delegate]).size !== 5) throw new Error("Unexpected play balance terms.");
  const host = owner === ticket.host;
  const legacy = escrowInstruction(host ? "create" : "fund", ticket, owner);
  const keys = [...legacy.keys];
  keys[1] = { ...keys[1], isSigner: false };
  keys.push({ pubkey: playBalanceAddress(legacy.programId, owner)[0], isWritable: true, isSigner: false },
    account(delegate, true, false), account(feePayer, true, true), account(ticket.referee, true, false));
  const stake = new TransactionInstruction({ programId: legacy.programId, keys,
    data: Buffer.concat([Buffer.from(host ? CREATE : FUND), legacy.data.subarray(DISCRIMINATORS.create.length), u64(BigInt(networkFeeLamports))]) });
  return host ? [stake] : [stake, escrowInstruction("start", ticket, ticket.referee)];
}

export function playStakeMessage(ticket: Ticket, owner: string, delegate: string, feePayer: string, blockhash: string, networkFee: number) {
  return new TransactionMessage({ payerKey: new PublicKey(feePayer), recentBlockhash: blockhash,
    instructions: playStakeInstructions(ticket, owner, delegate, feePayer, networkFee) }).compileToV0Message();
}

export function verifyPlayStakeOffer(offer: PlayStakeOffer, ticket: Ticket, owner: string, delegate: string, feePayer: string) {
  if (offer.matchId !== ticket.matchId || offer.owner !== owner || offer.delegate !== delegate || offer.feePayer !== feePayer
    || !Number.isSafeInteger(offer.lastValidBlockHeight) || typeof offer.transaction !== "string" || offer.transaction.length > 2000) {
    throw new Error("Invalid play balance offer.");
  }
  const transaction = VersionedTransaction.deserialize(Buffer.from(offer.transaction, "base64"));
  const expected = playStakeMessage(ticket, owner, delegate, feePayer, offer.blockhash, offer.networkFeeLamports);
  if (!Buffer.from(expected.serialize()).equals(Buffer.from(transaction.message.serialize()))) throw new Error("The stake does not match your game.");
  return expected;
}
