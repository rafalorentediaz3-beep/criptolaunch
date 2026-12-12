// Deploys a fresh RANDOM program only on a loopback validator using airdropped SOL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { deploymentInstructions, deploymentStage, checkDeploymentPackets, deploymentConfirmation, DEPLOYMENT_NONCE_SEED, LOADER } from "../../web/scripts/deployment-instructions.mjs";
const require = createRequire(new URL("../../web/package.json", import.meta.url));
const { Connection, Keypair, PublicKey, SystemProgram, NONCE_ACCOUNT_LENGTH } = require("@solana/web3.js");
const rpc = process.env.DEPLOY_TEST_RPC || "http://127.0.0.1:8899";
if (!["localhost", "127.0.0.1"].includes(new URL(rpc).hostname)) throw new Error("Deployment check only accepts a local validator.");

for (const mode of [0, "legacy", "durable"]) {
test(`staged wallet deployment (${mode}) simulates each phase and preserves authority`, { timeout: 120000 }, async () => {
  const transactionVersion = mode === "durable" ? "legacy" : mode;
  const connection = new Connection(rpc, "confirmed");
  const payer = Keypair.generate(), program = Keypair.generate(), buffer = Keypair.generate();
  let lifetime = await connection.getLatestBlockhash("confirmed");
  const airdrop = await connection.requestAirdrop(payer.publicKey, 2_000_000_000);
  await connection.confirmTransaction({ ...lifetime, signature: airdrop }, "confirmed");
  const binary = await readFile(new URL("../target/compact/cabezones_escrow_compact.so", import.meta.url));
  const [rentDataLamports, rentProgramLamports] = await Promise.all([
    connection.getMinimumBalanceForRentExemption(binary.length + 45), connection.getMinimumBalanceForRentExemption(36),
  ]);
  lifetime = await connection.getLatestBlockhash("confirmed");
  const plan = { deployerPublicKey: payer.publicKey.toBase58(), programId: program.publicKey.toBase58(),
    bufferPublicKey: buffer.publicKey.toBase58(), ...lifetime, rentDataLamports, rentProgramLamports, transactionVersion };
  const phases = deploymentInstructions(plan, binary);
  assert.equal(phases[0].phase, "initialize"); assert.equal(phases.at(-1).phase, "deploy");
  for (const phase of phases) {
    if (phase.phase === "initialize") phase.transaction.sign([buffer]);
    if (phase.phase === "deploy") phase.transaction.sign([program]);
    phase.transaction.sign([payer]);
    assert.equal(phase.transaction.version, transactionVersion);
    assert.ok(phase.transaction.serialize().length <= 1232);
  }
  const packets = phases.map((phase) => Buffer.from(phase.transaction.serialize()).toString("base64"));
  assert.equal(checkDeploymentPackets(plan, binary, packets).length, phases.length);
  assert.throws(() => checkDeploymentPackets({ ...plan, deployerPublicKey: Keypair.generate().publicKey.toBase58() }, binary, packets));
  // Regression: the old all-at-once wallet request includes a Write to a
  // buffer that does not exist yet. Wallet simulation correctly rejects it.
  const premature = await connection.simulateTransaction(phases.find((phase) => phase.phase === "write").transaction,
    { commitment: "confirmed", sigVerify: false });
  assert.notEqual(premature.value.err, null);
  assert.throws(() => checkDeploymentPackets(plan, binary, packets, null, true));
  if (mode === "durable") {
    Object.assign(plan, { useDurableNonce: true,
      noncePublicKey: (await PublicKey.createWithSeed(payer.publicKey, DEPLOYMENT_NONCE_SEED, SystemProgram.programId)).toBase58(),
      rentNonceLamports: await connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH) });
  }
  const send = async (phase) => {
    const signature = await connection.sendRawTransaction(phase.transaction.serialize(), { skipPreflight: false });
    const result = await connection.confirmTransaction(deploymentConfirmation(plan, signature), "confirmed");
    assert.equal(result.value.err, null); return signature;
  };
  let signature, stageCount = 0, written = 0;
  const confirmedOffsets = new Set();
  for (;;) {
    const stored = await connection.getAccountInfo(buffer.publicKey, "confirmed");
    lifetime = await connection.getLatestBlockhash("finalized");
    Object.assign(plan, lifetime);
    if (mode === "durable") {
      const nonce = await connection.getNonceAndContext(new PublicKey(plan.noncePublicKey), "confirmed");
      Object.assign(plan, { nonceValue: nonce.value?.nonce || null, nonceContextSlot: nonce.context.slot });
      if (plan.nonceValue) {
        assert.equal(nonce.value.authorizedPubkey.toBase58(), payer.publicKey.toBase58());
        assert.equal((await connection.isBlockhashValid(plan.nonceValue)).value, false, "durable authorization works outside the recent blockhash cache");
      }
    }
    assert.equal((await connection.isBlockhashValid(lifetime.blockhash, { commitment: "confirmed" })).value, true);
    const stage = deploymentStage(plan, binary, stored?.data);
    stageCount++;
    assert.ok(stage.length <= (transactionVersion === "legacy" ? 1 : 4));
    assert.ok(stage.every((phase) => phase.phase === stage[0].phase));
    for (const phase of stage) {
      if (phase.phase === "initialize") { assert.equal(stageCount, mode === "durable" ? 2 : 1); phase.transaction.sign([buffer]); }
      if (phase.phase === "nonce-initialize") assert.equal(phase.transaction.message.header.numRequiredSignatures, 1, "same wallet creates and controls the nonce without a new signing key");
      if (plan.nonceValue) assert.equal(phase.transaction.message.recentBlockhash, plan.nonceValue);
      if (phase.phase === "deploy") { assert.equal(written, Math.ceil(binary.length / 800)); phase.transaction.sign([program]); }
      if (phase.phase === "write") assert.equal(confirmedOffsets.has(phase.offset), false, "confirmed writes are skipped when resuming");
      // This is the state visible to the wallet BEFORE it asks the payer to
      // sign. Every offered operation must simulate independently now.
      const simulation = await connection.simulateTransaction(phase.transaction, { commitment: "confirmed", sigVerify: false });
      assert.equal(simulation.value.err, null, `${phase.phase}: ${simulation.value.logs?.join("\n")}`);
      phase.transaction.sign([payer]);
    }
    const stagePackets = stage.map((phase) => Buffer.from(phase.transaction.serialize()).toString("base64"));
    assert.equal(checkDeploymentPackets(plan, binary, stagePackets, stored?.data, true).length, stage.length);
    const signatures = await Promise.all(stage.map(send));
    for (const phase of stage.filter((phase) => phase.phase === "write")) { confirmedOffsets.add(phase.offset); written++; }
    if (stage[0].phase === "deploy") { signature = signatures[0]; break; }
    if (mode === "durable") await new Promise((resolve) => setTimeout(resolve, 700));
  }
  assert.equal(stageCount, 2 + (mode === "durable" ? 1 : 0) + Math.ceil(Math.ceil(binary.length / 800) / (transactionVersion === "legacy" ? 1 : 4)));
  await connection.confirmTransaction(deploymentConfirmation(plan, signature), "finalized");
  const deployed = await connection.getAccountInfo(program.publicKey, "finalized");
  assert.equal(deployed.executable, true); assert.equal(deployed.owner.toBase58(), LOADER.toBase58());
  const dataAddress = new PublicKey(deployed.data.subarray(4, 36));
  const data = (await connection.getAccountInfo(dataAddress, "finalized")).data;
  assert.equal(data[12], 1);
  assert.equal(new PublicKey(data.subarray(13, 45)).toBase58(), payer.publicKey.toBase58());
  assert.deepEqual(data.subarray(45, 45 + binary.length), binary);
  if (mode === "durable") {
    const nonceKey = new PublicKey(plan.noncePublicKey);
    const deposit = await connection.getBalance(nonceKey, "confirmed");
    const before = await connection.getBalance(payer.publicKey, "confirmed");
    Object.assign(plan, await connection.getLatestBlockhash("finalized"), { useDurableNonce: false, closeNonce: true, nonceBalanceLamports: deposit });
    const refund = deploymentStage(plan, binary, null)[0];
    assert.equal(refund.phase, "nonce-close");
    refund.transaction.sign([payer]);
    const fee = (await connection.getFeeForMessage(refund.transaction.message, "confirmed")).value;
    const simulation = await connection.simulateTransaction(refund.transaction, { sigVerify: true, commitment: "confirmed" });
    assert.equal(simulation.value.err, null);
    const refundSignature = await send(refund);
    await connection.confirmTransaction(deploymentConfirmation(plan, refundSignature), "finalized");
    assert.equal(await connection.getAccountInfo(nonceKey, "finalized"), null);
    assert.equal(await connection.getBalance(payer.publicKey, "finalized"), before + deposit - fee);
    assert.equal((await connection.getAccountInfo(program.publicKey, "finalized")).executable, true);
  }
});
}
