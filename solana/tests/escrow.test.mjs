// Run with `anchor test` against a LOCAL validator. Never sends to devnet/mainnet.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { escrowAddress, escrowInstruction, readEscrow, prepareTransaction } from "../../web/lib/solana/escrow.ts";
import { PLATFORM_TREASURY } from "../../web/lib/solana/fees.ts";
import { verifyTransactionOffer } from "../../web/lib/solana/transactions.ts";
import { createMatchChain } from "../../web/server/chain.ts";

const require = createRequire(new URL("../../web/package.json", import.meta.url));
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const rpc = process.env.ANCHOR_PROVIDER_URL || "http://127.0.0.1:8899";
if (!["127.0.0.1", "localhost"].includes(new URL(rpc).hostname)) throw new Error("Escrow tests only accept a local validator.");
const connection = new Connection(rpc, "confirmed");
const treasury = new PublicKey(PLATFORM_TREASURY);
let programId;
before(async () => {
  const idl = JSON.parse(await readFile(new URL("../target/idl/cabezones_escrow.json", import.meta.url), "utf8"));
  programId = idl.address;
  assert.ok(programId && programId !== "Fg6PaFpoGXkYsidMpWxTWqkZq3z4LchGhyhbxxjMGYKx", "Run anchor keys sync and anchor build before testing");
});
async function fundedWallet() {
  const wallet = Keypair.generate();
  const signature = await connection.requestAirdrop(wallet.publicKey, 2_000_000_000);
  const latest = await connection.getLatestBlockhash("confirmed");
  await connection.confirmTransaction({ ...latest, signature }, "confirmed");
  return wallet;
}
async function fixture() {
  const [host, guest, referee, attacker] = await Promise.all(Array.from({ length: 4 }, fundedWallet));
  const now = Math.floor(Date.now() / 1000);
  const ticket = { code: "LOCALTEST000", matchId: randomBytes(32).toString("hex"), host: host.publicKey.toBase58(),
    guest: guest.publicKey.toBase58(), referee: referee.publicKey.toBase58(), programId, cluster: "localnet",
    stake: "100000000", depositDeadline: now + 240, settleDeadline: now + 1700 };
  return { host, guest, referee, attacker, ticket };
}
async function send(instruction, signer) {
  const { transaction, lifetime } = await prepareTransaction(connection, instruction, signer.publicKey.toBase58());
  transaction.sign([signer]);
  const signature = await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: false });
  const result = await connection.confirmTransaction({ ...lifetime, signature }, "confirmed");
  assert.equal(result.value.err, null); return signature;
}
const call = (action, ticket, signer, outcome = 2, hash = "0".repeat(64)) => send(escrowInstruction(action, ticket, signer.publicKey.toBase58(), outcome, hash), signer);
const inspect = (ticket) => readEscrow(connection, ticket, "confirmed");

for (const winner of [0, 1]) test(`each deposit pays 4% and the net pot goes to player ${winner + 1}, exactly once`, async () => {
  const { host, guest, referee, attacker, ticket } = await fixture();
  const commissionBefore = await connection.getBalance(treasury, "confirmed");
  await call("create", ticket, host);
  assert.equal(await connection.getBalance(treasury, "confirmed"), commissionBefore + 4_000_000);
  assert.equal((await inspect(ticket)).state, 0);
  await assert.rejects(() => call("start", ticket, referee));
  const short = escrowInstruction("fund", ticket, ticket.guest); short.data.writeBigUInt64LE(99_999_999n, 8);
  await assert.rejects(() => send(short, guest));
  assert.equal((await inspect(ticket)).state, 0);
  const impostor = escrowInstruction("fund", ticket, ticket.guest); impostor.keys[1].pubkey = attacker.publicKey;
  await assert.rejects(() => send(impostor, attacker));
  await call("fund", ticket, guest);
  assert.equal(await connection.getBalance(treasury, "confirmed"), commissionBefore + 8_000_000);
  await assert.rejects(() => call("fund", ticket, guest));
  assert.equal((await inspect(ticket)).state, 1);
  await call("start", ticket, referee);
  const hash = randomBytes(32).toString("hex");
  const forged = escrowInstruction("settle", ticket, ticket.referee, winner, hash); forged.keys[1].pubkey = attacker.publicKey;
  await assert.rejects(() => send(forged, attacker));
  const redirected = escrowInstruction("settle", ticket, ticket.referee, winner, hash); redirected.keys[2].pubkey = attacker.publicKey;
  await assert.rejects(() => send(redirected, referee));
  const recipient = winner === 0 ? host : guest;
  const balance = await connection.getBalance(recipient.publicKey, "confirmed");
  await call("settle", ticket, referee, winner, hash);
  assert.equal(await connection.getBalance(recipient.publicKey, "confirmed"), balance + 192_000_000);
  assert.equal(await connection.getBalance(treasury, "confirmed"), commissionBefore + 8_000_000);
  const receipt = await inspect(ticket);
  assert.equal(receipt.state, 3); assert.equal(receipt.outcome, winner); assert.equal(receipt.resultHash, hash);
  await assert.rejects(() => call("settle", ticket, referee, winner, hash));
  const beforeClose = await connection.getBalance(host.publicKey, "confirmed");
  await call("close", ticket, host);
  assert.equal(await connection.getAccountInfo(escrowAddress(ticket)), null);
  assert.ok(await connection.getBalance(host.publicKey, "confirmed") > beforeClose);
});

test("cancelling before the guest deposits refunds only the host", async () => {
  const { host, guest, ticket } = await fixture();
  await call("create", ticket, host);
  const before = await connection.getBalance(host.publicKey, "confirmed");
  await call("cancel", ticket, host);
  assert.ok(await connection.getBalance(host.publicKey, "confirmed") > before + 95_000_000);
  assert.equal((await inspect(ticket)).state, 4);
  await assert.rejects(() => call("fund", ticket, guest));
  await assert.rejects(() => call("cancel", ticket, host));
});

test("a server cancellation refunds both original equal stakes", async () => {
  const { host, guest, referee, ticket } = await fixture();
  await call("create", ticket, host); await call("fund", ticket, guest); await call("start", ticket, referee);
  const balances = await Promise.all([host, guest].map((wallet) => connection.getBalance(wallet.publicKey, "confirmed")));
  await call("settle", ticket, referee, 2, randomBytes(32).toString("hex"));
  assert.equal(await connection.getBalance(host.publicKey, "confirmed"), balances[0] + 96_000_000);
  assert.equal(await connection.getBalance(guest.publicKey, "confirmed"), balances[1] + 96_000_000);
  assert.equal((await inspect(ticket)).state, 4);
});

test("any fee payer can recover an expired unmatched deposit without the referee", async () => {
  const { host, attacker, ticket } = await fixture();
  ticket.depositDeadline = Math.floor(Date.now() / 1000) + 4;
  await call("create", ticket, host);
  await assert.rejects(() => call("expire", ticket, attacker));
  for (let attempts = 0; attempts < 40; attempts++) {
    const timestamp = await connection.getBlockTime(await connection.getSlot("confirmed"));
    if (timestamp >= ticket.depositDeadline) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const before = await connection.getBalance(host.publicKey, "confirmed");
  await call("expire", ticket, attacker);
  assert.equal(await connection.getBalance(host.publicKey, "confirmed"), before + 96_000_000);
  assert.equal((await inspect(ticket)).state, 4);
});

test("invalid participants, stakes and deadlines cannot open or debit an escrow", async () => {
  const { host, guest, referee, ticket } = await fixture();
  const balance = await connection.getBalance(host.publicKey, "confirmed");
  const variants = [
    { guest: ticket.host }, { referee: ticket.host }, { referee: ticket.guest },
    { guest: "11111111111111111111111111111111" },
    { referee: "11111111111111111111111111111111" },
    { stake: "0" }, { stake: "9223372036854775808" },
    { depositDeadline: Math.floor(Date.now() / 1000) - 1 },
    { settleDeadline: ticket.depositDeadline + 1 },
    { settleDeadline: Math.floor(Date.now() / 1000) + 2000 },
  ];
  for (const variant of variants) {
    const invalid = { ...ticket, ...variant, matchId: randomBytes(32).toString("hex") };
    await assert.rejects(() => call("create", invalid, host));
    assert.equal(await connection.getAccountInfo(escrowAddress(invalid)), null);
  }
  assert.equal(await connection.getBalance(host.publicKey, "confirmed"), balance);
});

test("malformed instructions, false system programs and readonly escrows leave balances unchanged", async () => {
  const { host, guest, attacker, ticket } = await fixture();
  const wrongSystem = escrowInstruction("create", ticket, ticket.host);
  wrongSystem.keys[2].pubkey = attacker.publicKey;
  await assert.rejects(() => send(wrongSystem, host));
  const truncated = escrowInstruction("create", ticket, ticket.host);
  truncated.data = truncated.data.subarray(0, 30);
  await assert.rejects(() => send(truncated, host));
  await call("create", ticket, host);
  await assert.rejects(() => call("close", ticket, host));
  const readonly = escrowInstruction("fund", ticket, ticket.guest);
  readonly.keys[0].isWritable = false;
  await assert.rejects(() => send(readonly, guest));
  const unknown = escrowInstruction("fund", ticket, ticket.guest);
  unknown.data = Buffer.alloc(8, 255);
  await assert.rejects(() => send(unknown, guest));
  assert.equal((await inspect(ticket)).state, 0);
  await call("fund", ticket, guest);
  assert.equal((await inspect(ticket)).state, 1);
});

test("a third-party fee payer cannot replace guest, referee or host signatures", async () => {
  const { host, guest, referee, attacker, ticket } = await fixture();
  await call("create", ticket, host);
  const unsigned = (action, actor) => {
    const instruction = escrowInstruction(action, ticket, actor);
    instruction.keys[1].isSigner = false;
    return instruction;
  };
  await assert.rejects(() => send(unsigned("fund", ticket.guest), attacker));
  assert.equal((await inspect(ticket)).state, 0);
  await call("fund", ticket, guest);
  await assert.rejects(() => send(unsigned("start", ticket.referee), attacker));
  assert.equal((await inspect(ticket)).state, 1);
  await call("start", ticket, referee);
  await assert.rejects(() => send(unsigned("settle", ticket.referee), attacker));
  assert.equal((await inspect(ticket)).state, 2);
  await call("settle", ticket, referee, 2);
  await assert.rejects(() => send(unsigned("close", ticket.host), attacker));
  assert.equal((await inspect(ticket)).state, 4);
  await call("close", ticket, host);
});

test("the 4% recipient cannot be redirected and cancellations do not refund the commission", async () => {
  const { host, guest, attacker, ticket } = await fixture();
  const before = await connection.getBalance(treasury, "confirmed");
  const redirectedCreate = escrowInstruction("create", ticket, ticket.host);
  redirectedCreate.keys[3].pubkey = attacker.publicKey;
  await assert.rejects(() => send(redirectedCreate, host));
  await call("create", ticket, host);
  const redirectedFund = escrowInstruction("fund", ticket, ticket.guest);
  redirectedFund.keys[3].pubkey = attacker.publicKey;
  await assert.rejects(() => send(redirectedFund, guest));
  assert.equal((await inspect(ticket)).state, 0);
  await call("cancel", ticket, host);
  assert.equal(await connection.getBalance(treasury, "confirmed"), before + 4_000_000);
});

test("players pay all network transactions while an unfunded referee only co-signs", async () => {
  const { host, guest, ticket } = await fixture();
  const referee = Keypair.generate();
  ticket.referee = referee.publicKey.toBase58();
  const chain = await createMatchChain({ SOLANA_CLUSTER: "localnet", SOLANA_RPC_URL: rpc, SOLANA_ESCROW_PROGRAM_ID: programId,
    REFEREE_KEYPAIR: JSON.stringify([...referee.secretKey]) });
  assert.equal(chain.config.wagersEnabled, true);
  async function execute(offer, payer, result) {
    const transaction = await verifyTransactionOffer(offer, ticket, payer.publicKey.toBase58(), result);
    transaction.sign([payer]);
    const signature = await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: false });
    assert.equal((await connection.confirmTransaction({ blockhash: offer.blockhash, lastValidBlockHeight: offer.lastValidBlockHeight, signature }, "finalized")).value.err, null);
    return signature;
  }
  await execute(await chain.prepareDeposit(ticket, ticket.host, "host"), host);
  const deposit = await chain.prepareDeposit(ticket, ticket.guest, "guest");
  assert.equal(deposit.action, "fund-start");
  await execute(deposit, guest);
  assert.equal((await inspect(ticket)).state, 2);
  assert.equal(await chain.start(ticket), null);
  const hash = randomBytes(32).toString("hex");
  const claim = await chain.prepareSettlement(ticket, ticket.host, 0, hash, "claim");
  const fee = claim.networkFeeLamports;
  const balance = await connection.getBalance(host.publicKey, "confirmed");
  const signature = await execute(claim, host, { outcome: 0, hash });
  assert.equal(await connection.getBalance(host.publicKey, "confirmed"), balance + 192_000_000 - fee);
  assert.equal(await connection.getBalance(referee.publicKey, "confirmed"), 0);
  assert.equal(await chain.confirmSettlement(ticket, ticket.host, 0, hash, signature), true);
  assert.equal(await chain.confirmSettlement(ticket, ticket.host, 0, "f".repeat(64), signature), false);
  assert.equal(await chain.settle(ticket, 0, hash), null);
});
