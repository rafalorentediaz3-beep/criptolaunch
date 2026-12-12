import { Buffer } from "buffer";
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY,
  TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

export const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const CHUNK_BYTES = 800;
export const DEPLOYMENT_NONCE_SEED = "cabezones-8gb-deploy-v1";
const key = (pubkey, isSigner = false, isWritable = false) => ({ pubkey: new PublicKey(pubkey), isSigner, isWritable });
const integer = (value, bytes) => { const data = Buffer.alloc(bytes); bytes === 4 ? data.writeUInt32LE(value) : data.writeBigUInt64LE(BigInt(value)); return data; };

// Mirrors solana-loader-v3-interface 6.1.1: InitializeBuffer=0, Write=1,
// DeployWithMaxDataLen=2. Vector/usize lengths use bincode's u64 encoding.
export function deploymentInstructions(plan, binary, bufferAccount = null) {
  const payer = new PublicKey(plan.deployerPublicKey), program = new PublicKey(plan.programId), buffer = new PublicKey(plan.bufferPublicKey);
  const programData = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER)[0];
  const phases = [];
  if (plan.closeNonce) return compilePhases(plan, [{ phase: "nonce-close", instructions: [SystemProgram.nonceWithdraw({
    noncePubkey: new PublicKey(plan.noncePublicKey), authorizedPubkey: payer, toPubkey: payer, lamports: plan.nonceBalanceLamports,
  })] }]);
  if (plan.useDurableNonce && !plan.nonceValue) {
    phases.push({ phase: "nonce-initialize", instructions: SystemProgram.createNonceAccount({
      fromPubkey: payer, basePubkey: payer, seed: DEPLOYMENT_NONCE_SEED,
      noncePubkey: new PublicKey(plan.noncePublicKey), authorizedPubkey: payer, lamports: plan.rentNonceLamports,
    }).instructions });
    return compilePhases(plan, phases);
  }
  if (!bufferAccount) phases.push({ phase: "initialize", instructions: [
    SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: buffer, lamports: plan.rentDataLamports,
      space: 37 + binary.length, programId: LOADER }),
    new TransactionInstruction({ programId: LOADER, keys: [key(buffer, false, true), key(payer)], data: integer(0, 4) }),
  ] });
  for (let offset = 0; offset < binary.length; offset += CHUNK_BYTES) {
    const bytes = binary.subarray(offset, offset + CHUNK_BYTES);
    if (bufferAccount && Buffer.from(bufferAccount).subarray(37 + offset, 37 + offset + bytes.length).equals(Buffer.from(bytes))) continue;
    phases.push({ phase: "write", offset, instructions: [new TransactionInstruction({ programId: LOADER,
      keys: [key(buffer, false, true), key(payer, true)],
      data: Buffer.concat([integer(1, 4), integer(offset, 4), integer(bytes.length, 8), Buffer.from(bytes)]) })] });
  }
  phases.push({ phase: "deploy", instructions: [
    SystemProgram.createAccount({ fromPubkey: payer, newAccountPubkey: program, lamports: plan.rentProgramLamports, space: 36, programId: LOADER }),
    new TransactionInstruction({ programId: LOADER, keys: [key(payer, true, true), key(programData, false, true),
      key(program, false, true), key(buffer, false, true), key(SYSVAR_RENT_PUBKEY), key(SYSVAR_CLOCK_PUBKEY),
      key(SystemProgram.programId), key(payer, true)], data: Buffer.concat([integer(2, 4), integer(binary.length, 8)]) }),
  ] });
  return compilePhases(plan, phases);
}

function compilePhases(plan, phases) {
  const payer = new PublicKey(plan.deployerPublicKey);
  return phases.map((phase) => {
    const durable = plan.useDurableNonce && plan.nonceValue;
    const instructions = durable ? [SystemProgram.nonceAdvance({ noncePubkey: new PublicKey(plan.noncePublicKey), authorizedPubkey: payer }), ...phase.instructions] : phase.instructions;
    const message = new TransactionMessage({ payerKey: payer, recentBlockhash: durable || plan.blockhash, instructions });
    return { ...phase, transaction: new VersionedTransaction(plan.transactionVersion === "legacy"
      ? message.compileToLegacyMessage() : message.compileToV0Message()) };
  });
}

// Wallets simulate against the current chain. Never ask them to sign writes
// before the buffer exists, or a deploy before the complete binary is stored.
export function deploymentStage(plan, binary, bufferAccount = null) {
  const phases = deploymentInstructions(plan, binary, bufferAccount);
  const next = phases[0].phase;
  // MetaMask signs variadic inputs one by one, rather than approving a batch.
  // Give each approval its own lifetime instead of expiring later requests.
  const batchSize = plan.transactionVersion === "legacy" || plan.useDurableNonce ? 1 : 4;
  return phases.filter((phase) => phase.phase === next).slice(0, next === "write" ? batchSize : 1);
}

export function deploymentConfirmation(plan, signature) {
  return plan.useDurableNonce && plan.nonceValue
    ? { signature, nonceAccountPubkey: new PublicKey(plan.noncePublicKey), nonceValue: plan.nonceValue, minContextSlot: plan.nonceContextSlot }
    : { signature, blockhash: plan.blockhash, lastValidBlockHeight: plan.lastValidBlockHeight };
}

export function checkDeploymentPackets(plan, binary, packets, bufferAccount, stageOnly = false) {
  const expected = stageOnly ? deploymentStage(plan, binary, bufferAccount) : deploymentInstructions(plan, binary, bufferAccount);
  if (!Array.isArray(packets) || packets.length !== expected.length) throw new Error("Número de operaciones inesperado.");
  return expected.map((phase, i) => {
    const transaction = VersionedTransaction.deserialize(Buffer.from(packets[i], "base64"));
    if (!Buffer.from(transaction.message.serialize()).equals(Buffer.from(phase.transaction.message.serialize()))) throw new Error("El despliegue contiene instrucciones o destinatarios inesperados.");
    if (transaction.serialize().length > 1232) throw new Error("La operación supera el tamaño permitido.");
    return { ...phase, transaction };
  });
}
