// Run only against a disposable Solana validator loaded with vault-preview.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { test } from "node:test";
import { assertSolanaNetwork } from "../../web/lib/solana/network.ts";
import { prepareTransaction } from "../../web/lib/solana/escrow.ts";
import { readPlayBalance, playBalanceInstruction, verifyPlayStakeOffer } from "../../web/lib/solana/play-balance.ts";
import { createMatchChain } from "../../web/server/chain.ts";
import { PLATFORM_TREASURY, wagerAmounts } from "../../web/lib/solana/fees.ts";

const require = createRequire(new URL("../../web/package.json", import.meta.url));
const { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } = require("@solana/web3.js");
const endpoint = "http://127.0.0.1:18997";
const programId = new PublicKey("8gbAH18mKiaQwghgDNXDXLKadL3ZiYBbF4ianpftQtn3");
const connection = new Connection(endpoint, "confirmed");
const discriminator = name => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

async function fund(address) {
  const block = await connection.getLatestBlockhash();
  const signature = await connection.requestAirdrop(address, 1_000_000_000);
  assert.equal((await connection.confirmTransaction({ ...block, signature }, "finalized")).value.err, null);
}
async function fundedWallet() {
  const wallet = Keypair.generate();
  await fund(wallet.publicKey);
  return wallet;
}

test("only the depositing wallet can withdraw all available SOL, authorize or revoke play and recover the reserve", async () => {
  assertSolanaNetwork("localnet", await connection.getGenesisHash());
  const owner = await fundedWallet();
  const delegate = await fundedWallet();
  const referee = Keypair.generate();
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("play-vault"), owner.publicKey.toBuffer()], programId);
  const instruction = (name, actor, payload = Buffer.alloc(0), signed = true) => new TransactionInstruction({
    programId,
    keys: [
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: actor, isSigner: signed, isWritable: true },
      ...(name === "deposit_play_sol" ? [{ pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] : []),
    ],
    data: Buffer.concat([discriminator(name), payload]),
  });
  async function submit(ix, payer) {
    const { transaction, lifetime } = await prepareTransaction(connection, ix, payer.publicKey.toBase58());
    const fee = (await connection.getFeeForMessage(transaction.message)).value;
    assert.ok(Number.isSafeInteger(fee));
    transaction.sign([payer]);
    const signature = await connection.sendRawTransaction(transaction.serialize());
    assert.equal((await connection.confirmTransaction({ ...lifetime, signature })).value.err, null);
    return fee;
  }

  const deposit = Buffer.alloc(8);
  deposit.writeBigUInt64LE(50_000_000n);
  await submit(instruction("deposit_play_sol", owner.publicKey, deposit), owner);
  const read = () => connection.getAccountInfo(vault);
  assert.equal((await read()).data.readBigUInt64LE(72), 50_000_000n);

  await submit(instruction("authorize_play", owner.publicKey, Buffer.concat([delegate.publicKey.toBuffer(), referee.publicKey.toBuffer()])), owner);
  assert.ok((await read()).data.subarray(40, 72).equals(delegate.publicKey.toBuffer()));
  await assert.rejects(submit(instruction("withdraw_play_sol", delegate.publicKey, deposit), delegate), /simulation/i);
  await assert.rejects(submit(instruction("withdraw_play_sol", owner.publicKey, deposit, false), delegate), /simulation/i);
  const over = Buffer.alloc(8);
  over.writeBigUInt64LE(50_000_001n);
  await assert.rejects(submit(instruction("withdraw_play_sol", owner.publicKey, over), owner), /simulation/i);
  assert.equal((await read()).data.readBigUInt64LE(72), 50_000_000n);
  const before = await connection.getBalance(owner.publicKey);
  const fee = await submit(instruction("withdraw_play_sol", owner.publicKey, deposit), owner);
  assert.equal(await connection.getBalance(owner.publicKey), before + 50_000_000 - fee);
  assert.equal((await read()).data.readBigUInt64LE(72), 0n);
  await assert.rejects(submit(instruction("close_play_vault", owner.publicKey), owner), /simulation/i);
  await submit(instruction("revoke_play", owner.publicKey), owner);
  assert.ok((await read()).data.subarray(40, 72).equals(Buffer.alloc(32)));
  await submit(instruction("close_play_vault", owner.publicKey), owner);
  assert.equal(await read(), null);
});

test("standalone deposits fund a mixed match and a second match without owner signatures on balance stakes", async () => {
  assertSolanaNetwork("localnet", await connection.getGenesisHash());
  const treasury = new PublicKey(PLATFORM_TREASURY);
  if (!await connection.getAccountInfo(treasury)) await fund(treasury);
  const [first, second, sponsor] = await Promise.all([fundedWallet(), fundedWallet(), fundedWallet()]);
  const referee = Keypair.generate();
  const browserKeys = await Promise.all([0, 1].map(() => crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])));
  const delegates = await Promise.all(browserKeys.map(async ({publicKey}) => new PublicKey(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey))).toBase58()));
  const chain = await createMatchChain({ SOLANA_CLUSTER: "localnet", SOLANA_RPC_URL: endpoint, SOLANA_ESCROW_PROGRAM_ID: programId.toBase58(),
    REFEREE_KEYPAIR: JSON.stringify([...referee.secretKey]), LOCAL_SETTLEMENT_PAYER_KEYPAIR: JSON.stringify([...sponsor.secretKey]), PLAY_BALANCE_ENABLED: "true" });
  assert.ok(chain.config.playBalance);
  const stake = 10_000_000n;
  const openingBalance = 100_000_000n;
  const amounts = wagerAmounts(stake);
  const address = pair => pair.publicKey.toBase58();
  const balance = pair => readPlayBalance(connection, programId.toBase58(), address(pair));
  function ix(pair, operation) { return playBalanceInstruction(programId.toBase58(), address(pair), operation); }
  async function submitOwner(pair, operation) {
    const {transaction, lifetime} = await prepareTransaction(connection, ix(pair, operation), address(pair));
    transaction.sign([pair]);
    const signature = await connection.sendRawTransaction(transaction.serialize());
    assert.equal((await connection.confirmTransaction({...lifetime, signature}, "finalized")).value.err, null);
  }
  const treasuryBefore = await connection.getBalance(treasury, "finalized");
  for (const [index, player] of [first, second].entries()) {
    await submitOwner(player, {type: "deposit", lamports: openingBalance});
    await submitOwner(player, {type: "authorize", delegate: delegates[index], referee: address(referee)});
    assert.equal((await balance(player)).lamports, openingBalance);
  }
  assert.equal(await connection.getBalance(treasury, "finalized"), treasuryBefore);

  async function fromPlayBalance(ticket, player, index) {
    const offer = await chain.preparePlayStake(ticket, address(player), `test-${index}`);
    const message = verifyPlayStakeOffer(offer, ticket, address(player), delegates[index], address(sponsor));
    const wrongSig = Buffer.alloc(64).toString("base64");
    await assert.rejects(chain.submitPlayStake(ticket, address(player), offer.requestId, wrongSig), /browser signature/);
    const signed = Buffer.from(await crypto.subtle.sign("Ed25519", browserKeys[index].privateKey, message.serialize())).toString("base64");
    const payerBefore = await connection.getBalance(sponsor.publicKey, "finalized");
    const signature = await chain.submitPlayStake(ticket, address(player), offer.requestId, signed);
    assert.equal(await chain.submitPlayStake(ticket, address(player), offer.requestId, signed), signature);
    assert.equal((await connection.confirmTransaction({signature, blockhash: offer.blockhash, lastValidBlockHeight: offer.lastValidBlockHeight}, "finalized")).value.err, null);
    assert.equal(await connection.getBalance(sponsor.publicKey, "finalized"), payerBefore);
    const receipt = await connection.getTransaction(signature, {commitment: "finalized", maxSupportedTransactionVersion: 0});
    assert.ok(!receipt.transaction.message.staticAccountKeys.slice(0, receipt.transaction.message.header.numRequiredSignatures).some(key => key.equals(player.publicKey)));
    return BigInt(offer.networkFeeLamports);
  }

  const now = Math.floor(Date.now() / 1000);
  const ticket = { code:"MIXED", matchId:"a5".repeat(32), host:address(first), guest:address(second), referee:address(referee),
    stake:stake.toString(), depositDeadline: now + 90, settleDeadline:now + 420, programId:programId.toBase58(), cluster:"localnet" };
  const hostFee = await fromPlayBalance(ticket, first, 0);
  const rent = BigInt(chain.config.playBalance.hostReserveLamports);
  assert.equal((await balance(first)).lamports, openingBalance - stake - hostFee - rent);
  const directOffer = await chain.prepareDeposit(ticket, address(second), "direct-once");
  const {VersionedTransaction} = require("@solana/web3.js");
  const direct = VersionedTransaction.deserialize(Buffer.from(directOffer.transaction, "base64"));
  direct.sign([second]);
  const directSig = await connection.sendRawTransaction(direct.serialize());
  assert.equal((await connection.confirmTransaction({signature:directSig,blockhash:directOffer.blockhash,lastValidBlockHeight:directOffer.lastValidBlockHeight}, "finalized")).value.err, null);
  assert.equal((await balance(second)).lamports, openingBalance);
  const winnerBefore = await connection.getBalance(second.publicKey, "finalized");
  assert.ok(await chain.settle(ticket, 1, "04".repeat(32)));
  assert.equal(await connection.getBalance(second.publicKey, "finalized"), winnerBefore + Number(amounts.prize));
  assert.equal(await chain.settle(ticket, 1, "04".repeat(32)), null);

  const next = {...ticket, code: "BALANCE", matchId: "a6".repeat(32)};
  await fromPlayBalance(next, first, 0);
  const guestFee = await fromPlayBalance(next, second, 1);
  assert.equal((await balance(second)).lamports, openingBalance - stake - guestFee);
  assert.equal(await connection.getBalance(treasury, "finalized"), treasuryBefore + 4 * Number(amounts.commission));
  assert.equal((await chain.inspect(next)).state, 2);
  const playWinnerBefore = await connection.getBalance(first.publicKey, "finalized");
  assert.ok(await chain.settle(next, 0, "09".repeat(32)));
  assert.equal(await connection.getBalance(first.publicKey, "finalized"), playWinnerBefore + Number(amounts.prize));
  await submitOwner(second, {type: "revoke"});
  const remainder = (await balance(second)).lamports;
  await submitOwner(second, {type:"withdraw", lamports:remainder});
  assert.equal((await balance(second)).lamports, 0n);
});
