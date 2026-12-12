import { createHash } from "node:crypto";
import { PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { CHUNK_BYTES, LOADER } from "./deployment-instructions.mjs";

const BUFFER_HEADER = 37;
const DATA_HEADER = 45;
const INCREASE_MINIMUM = 10_240;
const u32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const loader = (keys, opcode, ...data) => new TransactionInstruction({ programId: LOADER, keys, data: Buffer.concat([u32(opcode), ...data]) });
export const sha256 = data => createHash("sha256").update(data).digest("hex");

export async function prepareUpgradeQuote(connection, program, authority, binary) {
  const dataAddress = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER)[0];
  const [deployed, state] = await connection.getMultipleAccountsInfo([program, dataAddress], "finalized");
  if (!deployed?.executable || !deployed.owner.equals(LOADER) || deployed.data.readUInt32LE(0) !== 2
    || !deployed.data.subarray(4, 36).equals(dataAddress.toBuffer()) || !state?.owner.equals(LOADER)
    || state.data.length < DATA_HEADER || state.data.readUInt32LE(0) !== 3 || state.data[12] !== 1
    || !state.data.subarray(13, DATA_HEADER).equals(authority.toBuffer())) throw new Error("The program or its upgrade authority does not match.");
  const increase = binary.length + DATA_HEADER - state.data.length;
  const extendBytes = increase > 0 ? Math.max(INCREASE_MINIMUM, increase) : 0;
  const dataBytes = state.data.length + extendBytes;
  const bufferBytes = binary.length + BUFFER_HEADER;
  const [dataRent, bufferRent, writerRent, walletBalance] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(dataBytes), connection.getMinimumBalanceForRentExemption(bufferBytes),
    connection.getMinimumBalanceForRentExemption(0), connection.getBalance(authority, "finalized"),
  ]);
  const extensionRent = extendBytes > 0 ? Math.max(0, dataRent - state.lamports) : 0;
  const writerLamports = writerRent + (Math.ceil(binary.length / CHUNK_BYTES) + 4) * 5000;
  const required = extensionRent + bufferRent + writerLamports + 20_000;
  return { dataAddress, dataBytes, bufferBytes, extendBytes, extensionRent, bufferRent, writerLamports, required, walletBalance,
    sha256: sha256(binary), alreadyUpgraded: state.data.subarray(DATA_HEADER, DATA_HEADER + binary.length).equals(binary)
      && state.data.subarray(DATA_HEADER + binary.length).every(byte => byte === 0) };
}

export function initializeUpgrade(quote, program, authority, buffer, writer) {
  const instructions = [];
  if (quote.extendBytes > 0) instructions.push(loader([meta(quote.dataAddress, true), meta(program, true),
    meta(SystemProgram.programId), meta(authority, true, true)], 6, u32(quote.extendBytes)));
  instructions.push(
    SystemProgram.createAccount({ fromPubkey: authority, newAccountPubkey: buffer, lamports: quote.bufferRent, space: quote.bufferBytes, programId: LOADER }),
    loader([meta(buffer, true), meta(writer)], 0),
  );
  if (!authority.equals(writer)) instructions.push(SystemProgram.transfer({ fromPubkey: authority, toPubkey: writer, lamports: quote.writerLamports }));
  return instructions;
}

export function bufferUpgradeProgress(account, writer, authority, binary) {
  if (!account?.owner.equals(LOADER) || account.data.length !== BUFFER_HEADER + binary.length
    || account.data.readUInt32LE(0) !== 1 || account.data[4] !== 1) throw new Error("The upgrade buffer is invalid.");
  const controller = new PublicKey(account.data.subarray(5, BUFFER_HEADER));
  if (!controller.equals(writer) && !controller.equals(authority)) throw new Error("The upgrade buffer authority changed.");
  return { sealed: controller.equals(authority), bytes: account.data.subarray(BUFFER_HEADER) };
}

export function writeUpgradeChunk(buffer, writer, binary, offset) {
  const bytes = binary.subarray(offset, offset + CHUNK_BYTES);
  const length = Buffer.alloc(8); length.writeBigUInt64LE(BigInt(bytes.length));
  return loader([meta(buffer, true), meta(writer, false, true)], 1, u32(offset), length, bytes);
}

export function sealUpgradeBuffer(buffer, writer, authority) {
  return loader([meta(buffer, true), meta(writer, false, true), meta(authority)], 4);
}

export function activateUpgrade(dataAddress, program, buffer, authority) {
  // The upgrade authority receives the full unused temporary reserve.
  return loader([meta(dataAddress, true), meta(program, true), meta(buffer, true), meta(authority, true),
    meta(SYSVAR_RENT_PUBKEY), meta(SYSVAR_CLOCK_PUBKEY), meta(authority, false, true)], 3);
}
