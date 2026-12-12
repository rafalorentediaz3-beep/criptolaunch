import { Buffer } from "buffer";
import { Connection, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import type { Ticket } from "../online/protocol";
import { PLATFORM_TREASURY, wagerAmounts } from "./fees.ts";

export const ESCROW_ACCOUNT_SIZE = 203;
export const DISCRIMINATORS = {
  create: [107, 2, 184, 145, 70, 142, 17, 165], fund: [114, 40, 57, 162, 161, 146, 87, 223],
  start: [100, 246, 223, 181, 176, 101, 255, 19], settle: [71, 124, 117, 96, 191, 217, 116, 24],
  cancel: [142, 136, 247, 45, 92, 112, 180, 83], expire: [147, 238, 215, 217, 165, 172, 145, 23],
  close: [126, 254, 244, 203, 124, 164, 134, 89], account: [41, 253, 245, 149, 7, 243, 203, 139],
} as const;
export type EscrowAccount = {
  matchId: string; host: string; guest: string; referee: string; stake: bigint;
  depositDeadline: number; settleDeadline: number; startedAt: number;
  state: number; bump: number; outcome: number; resultHash: string;
};
const key = (pubkey: string, isSigner = false, isWritable = true) => ({ pubkey: new PublicKey(pubkey), isSigner, isWritable });
const u64 = (value: bigint) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(value); return bytes; };
const i64 = (value: number) => { const bytes = Buffer.alloc(8); bytes.writeBigInt64LE(BigInt(value)); return bytes; };

export function escrowAddress(ticket: Pick<Ticket, "host" | "matchId" | "programId">): PublicKey {
  if (!/^[a-f0-9]{64}$/.test(ticket.matchId)) throw new Error("Invalid match ID.");
  return PublicKey.findProgramAddressSync([
    Buffer.from("match"), new PublicKey(ticket.host).toBuffer(), Buffer.from(ticket.matchId, "hex"),
  ], new PublicKey(ticket.programId))[0];
}

export function decodeEscrow(data: Uint8Array): EscrowAccount {
  const bytes = Buffer.from(data);
  if (bytes.length !== ESCROW_ACCOUNT_SIZE || !bytes.subarray(0, 8).equals(Buffer.from(DISCRIMINATORS.account))) {
    throw new Error("This account is not a Football Heads escrow.");
  }
  return {
    matchId: bytes.subarray(8, 40).toString("hex"), host: new PublicKey(bytes.subarray(40, 72)).toBase58(),
    guest: new PublicKey(bytes.subarray(72, 104)).toBase58(), referee: new PublicKey(bytes.subarray(104, 136)).toBase58(),
    stake: bytes.readBigUInt64LE(136), depositDeadline: Number(bytes.readBigInt64LE(144)),
    settleDeadline: Number(bytes.readBigInt64LE(152)), startedAt: Number(bytes.readBigInt64LE(160)),
    state: bytes[168], bump: bytes[169], outcome: bytes[170], resultHash: bytes.subarray(171, 203).toString("hex"),
  };
}

export function assertEscrowMatches(account: EscrowAccount, ticket: Ticket) {
  if (account.matchId !== ticket.matchId || account.host !== ticket.host || account.guest !== ticket.guest
    || account.referee !== ticket.referee || account.stake !== BigInt(ticket.stake)
    || account.depositDeadline !== ticket.depositDeadline || account.settleDeadline !== ticket.settleDeadline
    || account.state > 4 || (account.state === 2 && account.startedAt <= 0)) {
    throw new Error("The escrow does not match this game's players, amount or terms.");
  }
}

export async function readEscrow(connection: Connection, ticket: Ticket, commitment: "confirmed" | "finalized" = "finalized") {
  const info = await connection.getAccountInfo(escrowAddress(ticket), commitment);
  if (!info || info.owner.equals(SystemProgram.programId) && !info.executable && info.data.length === 0) return null;
  if (!info.owner.equals(new PublicKey(ticket.programId)) || info.executable) throw new Error("Invalid escrow owner.");
  const account = decodeEscrow(info.data);
  assertEscrowMatches(account, ticket);
  const netStake = wagerAmounts(account.stake).escrowStake;
  const deposited = account.state === 0 ? netStake : account.state <= 2 ? netStake * 2n : 0n;
  if (!Number.isSafeInteger(info.lamports) || BigInt(info.lamports) < deposited) throw new Error("Invalid escrow balance.");
  return account;
}

export async function readWalletEscrows(connection: Connection, programId: string, address: string) {
  const program = new PublicKey(programId);
  const accounts = await Promise.all([40, 72].map(offset => connection.getProgramAccounts(program, {
    commitment: "finalized", filters: [{ dataSize: ESCROW_ACCOUNT_SIZE }, { memcmp: { offset, bytes: address } }],
  })));
  const matches = new Map<string, EscrowAccount>();
  for (const { pubkey, account: info } of accounts.flat()) {
    const match = decodeEscrow(info.data);
    if (!info.owner.equals(program) || info.executable || !pubkey.equals(escrowAddress({ ...match, programId }))
      || (address !== match.host && address !== match.guest) || match.state > 4 || match.stake <= 0n) {
      throw new Error("Invalid deposit account.");
    }
    const net = wagerAmounts(match.stake).escrowStake;
    const escrowed = match.state === 0 ? net : match.state <= 2 ? 2n * net : 0n;
    if (!Number.isSafeInteger(info.lamports) || BigInt(info.lamports) < escrowed) throw new Error("Invalid deposit balance.");
    matches.set(match.matchId, match);
  }
  return [...matches.values()];
}

export function walletEscrowBalance(accounts: EscrowAccount[], address: string): bigint {
  return accounts.reduce((total, item) => {
    const funded = item.state <= 2 && (item.host === address || item.guest === address && item.state >= 1);
    return funded ? total + wagerAmounts(item.stake).escrowStake : total;
  }, 0n);
}

export function escrowInstruction(action: keyof Omit<typeof DISCRIMINATORS, "account">, ticket: Ticket, actor: string, outcome = 2, resultHash = "0".repeat(64)) {
  const escrow = { pubkey: escrowAddress(ticket), isSigner: false, isWritable: true };
  const system = { pubkey: SystemProgram.programId, isSigner: false, isWritable: false };
  let keys = [escrow];
  let args = Buffer.alloc(0);
  if (action === "create") {
    if (actor !== ticket.host) throw new Error("Only the host can create the escrow.");
    keys = [escrow, key(actor, true), system, key(PLATFORM_TREASURY)];
    args = Buffer.concat([Buffer.from(ticket.matchId, "hex"), new PublicKey(ticket.guest).toBuffer(),
      new PublicKey(ticket.referee).toBuffer(), u64(BigInt(ticket.stake)), i64(ticket.depositDeadline), i64(ticket.settleDeadline)]);
  } else if (action === "fund") {
    if (actor !== ticket.guest) throw new Error("Only the opponent can match the stake.");
    keys = [escrow, key(actor, true), system, key(PLATFORM_TREASURY)]; args = u64(BigInt(ticket.stake));
  } else if (action === "start") {
    if (actor !== ticket.referee) throw new Error("Invalid referee.");
    keys = [escrow, key(actor, true, false)];
  } else if (action === "settle") {
    if (actor !== ticket.referee || ![0, 1, 2].includes(outcome) || !/^[a-f0-9]{64}$/.test(resultHash)) throw new Error("Invalid result.");
    keys = [escrow, key(actor, true, false), key(ticket.host), key(ticket.guest)];
    args = Buffer.concat([Buffer.from([outcome]), Buffer.from(resultHash, "hex")]);
  } else if (action === "expire") {
    keys = [escrow, key(ticket.host), key(ticket.guest)];
  } else {
    if (actor !== ticket.host) throw new Error("Only the host can perform this operation.");
    keys = [escrow, key(actor, true)];
  }
  return new TransactionInstruction({ programId: new PublicKey(ticket.programId), keys, data: Buffer.concat([Buffer.from(DISCRIMINATORS[action]), args]) });
}

export async function prepareTransaction(connection: Connection, instruction: TransactionInstruction | TransactionInstruction[], payer: string) {
  const lifetime = await connection.getLatestBlockhash("finalized");
  const transaction = new VersionedTransaction(new TransactionMessage({
    payerKey: new PublicKey(payer), recentBlockhash: lifetime.blockhash, instructions: Array.isArray(instruction) ? instruction : [instruction],
  }).compileToV0Message());
  const simulation = await connection.simulateTransaction(transaction, { commitment: "confirmed", sigVerify: false });
  if (simulation.value.err) throw new Error("Wager simulation failed. No signature was requested.");
  return { transaction, lifetime };
}
