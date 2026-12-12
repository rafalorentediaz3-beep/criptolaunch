import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { wagerAmounts, MAX_NETWORK_FEE_LAMPORTS, PLATFORM_TREASURY } from "./fees.ts";
import { operationInstructions, preservesPlayBalanceOperation, quoteDirectStake, verifyTransactionOffer } from "./transactions.ts";
import { playBalanceInstruction } from "./play-balance.ts";

test("a wallet can adjust a play balance deposit's priority fee without changing the deposit", () => {
  const payer = Keypair.generate();
  const program = Keypair.generate().publicKey.toBase58();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const deposit = lamports => playBalanceInstruction(program, payer.publicKey.toBase58(), { type: "deposit", lamports });
  const build = instructions => new VersionedTransaction(new TransactionMessage({
    payerKey: payer.publicKey, recentBlockhash: blockhash, instructions,
  }).compileToV0Message());
  const price = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2000 });
  const original = build([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }), deposit(14_000_000n)]);
  const updated = build([ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), price, deposit(14_000_000n)]);
  updated.sign([payer]);
  assert.equal(preservesPlayBalanceOperation(original, updated), true);
  assert.equal(preservesPlayBalanceOperation(original, build([price, deposit(15_000_000n)])), false);
  const redirect = deposit(14_000_000n);
  redirect.keys[0].pubkey = Keypair.generate().publicKey;
  assert.equal(preservesPlayBalanceOperation(original, build([price, redirect])), false);
  const transfer = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: redirect.keys[0].pubkey, lamports: 1 });
  assert.equal(preservesPlayBalanceOperation(original, build([price, deposit(14_000_000n), transfer])), false);
  assert.equal(preservesPlayBalanceOperation(original, build([price, price, deposit(14_000_000n)])), false);
});

test("a Phantom Lighthouse balance assertion preserves a signed play balance deposit", () => {
  const payer = Keypair.generate();
  const program = Keypair.generate().publicKey.toBase58();
  const blockhash = Keypair.generate().publicKey.toBase58();
  const deposit = playBalanceInstruction(program, payer.publicKey.toBase58(), { type: "deposit", lamports: 14_000_000n });
  const price = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 });
  const build = instructions => new VersionedTransaction(new TransactionMessage({
    payerKey: payer.publicKey, recentBlockhash: blockhash, instructions,
  }).compileToV0Message());
  const original = build([price, deposit]);
  // AssertAccountInfo with one lamport-balance assertion against the fee payer.
  const data = Buffer.alloc(12);
  data[0] = 5;
  data.writeBigUInt64LE(50_000_000n, 3);
  const programId = new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
  const accounts = [{ pubkey: payer.publicKey, isSigner: false, isWritable: false }];
  const guard = new TransactionInstruction({ programId, keys: accounts, data });
  const guarded = build([price, deposit, guard]);
  guarded.sign([payer]);
  assert.equal(preservesPlayBalanceOperation(original, VersionedTransaction.deserialize(guarded.serialize())), true);

  const write = new TransactionInstruction({ programId, keys: accounts, data: Buffer.from([0, 0, 0]) });
  assert.equal(preservesPlayBalanceOperation(original, build([price, deposit, write])), false);
  const extraWritable = new TransactionInstruction({ programId, data,
    keys: [{ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true }] });
  assert.equal(preservesPlayBalanceOperation(original, build([price, deposit, extraWritable])), false);
  const extraTransfer = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 });
  assert.equal(preservesPlayBalanceOperation(original, build([price, deposit, guard, extraTransfer])), false);
});

test("4% is collected per deposit with exact lamport rounding, including refunds", () => {
  assert.deepEqual(wagerAmounts("100000000"), { grossStake: 100000000n, commission: 4000000n, escrowStake: 96000000n,
    grossPot: 200000000n, totalCommission: 8000000n, prize: 192000000n });
  for (const stake of [0n, 1n, 24n, 25n, 26n, 9007199254740991n]) {
    const quote = wagerAmounts(stake);
    assert.equal(quote.escrowStake + quote.commission, stake);
    assert.equal(quote.prize + quote.totalCommission, stake * 2n);
    assert.equal(quote.commission, stake * 4n / 100n);
  }
  assert.throws(() => wagerAmounts(-1n));
});

function fixture(action = "fund-start", outcome = 1) {
  const host = Keypair.generate(), guest = Keypair.generate(), referee = Keypair.generate();
  const ticket = { code: "TEST", matchId: randomBytes(32).toString("hex"), host: host.publicKey.toBase58(),
    guest: guest.publicKey.toBase58(), referee: referee.publicKey.toBase58(), programId: Keypair.generate().publicKey.toBase58(),
    cluster: "localnet", stake: "100000000", depositDeadline: 1900000000, settleDeadline: 1900001600 };
  const payer = action === "create" ? ticket.host : ticket.guest;
  const offer = { requestId: "test", matchId: ticket.matchId, action, payer,
    blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100, networkFeeLamports: 10000,
    outcome, resultHash: randomBytes(32).toString("hex"), transaction: "" };
  const encode = (instructions = operationInstructions(offer, ticket), sign = true) => {
    const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: offer.blockhash, instructions }).compileToV0Message());
    if (action !== "create" && sign) transaction.sign([referee]);
    return Buffer.from(transaction.serialize()).toString("base64");
  };
  offer.transaction = encode();
  return { ticket, offer, encode, host, guest, referee };
}

test("direct wallet funding quotes the stake, applicable reserve and network fee", async () => {
  const { ticket, offer } = fixture("create");
  const rpc = {
    getLatestBlockhash: async () => ({ blockhash: offer.blockhash }),
    getBalance: async () => 5_937_197,
    getMinimumBalanceForRentExemption: async size => {
      assert.equal(size, 203);
      return 1_681_480;
    },
    getFeeForMessage: async message => ({ value: message.header.numRequiredSignatures * 5_000 }),
  };
  assert.deepEqual(await quoteDirectStake(rpc, ticket, ticket.host, "create"), {
    balance: 5_937_197n, required: 101_686_480n,
  });
  assert.equal((await quoteDirectStake(rpc, ticket, ticket.guest, "fund-start")).required, 100_010_000n);
  assert.equal((await quoteDirectStake(rpc, ticket, ticket.host, "start")).required, 10_000n);
});

test("a server co-signs deposit/start while the player remains the fee payer", async () => {
  const { ticket, offer } = fixture();
  const transaction = await verifyTransactionOffer(offer, ticket, ticket.guest);
  assert.equal(transaction.message.staticAccountKeys[0].toBase58(), ticket.guest);
  assert.equal(transaction.message.header.numRequiredSignatures, 2);
  assert.equal(transaction.message.compiledInstructions.length, 2);
  assert.ok(transaction.message.staticAccountKeys.some((key) => key.toBase58() === PLATFORM_TREASURY));
});

test("the winner's co-signed claim binds the exact match result", async () => {
  const { ticket, offer } = fixture("settle");
  await verifyTransactionOffer(offer, ticket, ticket.guest, { outcome: 1, hash: offer.resultHash });
  await assert.rejects(() => verifyTransactionOffer(offer, ticket, ticket.host, { outcome: 1, hash: offer.resultHash }));
  await assert.rejects(() => verifyTransactionOffer(offer, ticket, ticket.guest, { outcome: 0, hash: offer.resultHash }));
  await assert.rejects(() => verifyTransactionOffer(offer, ticket, ticket.guest, { outcome: 1, hash: "0".repeat(64) }));
});

test("unsigned referee offers, extra transfers and redirected commission are rejected before wallet signing", async () => {
  const { ticket, offer, encode, host } = fixture();
  await assert.rejects(() => verifyTransactionOffer({ ...offer, transaction: encode(undefined, false) }, ticket, ticket.guest));
  const extra = [...operationInstructions(offer, ticket), SystemProgram.transfer({ fromPubkey: new PublicKey(ticket.guest), toPubkey: host.publicKey, lamports: 1 })];
  await assert.rejects(() => verifyTransactionOffer({ ...offer, transaction: encode(extra) }, ticket, ticket.guest));
  const redirected = operationInstructions(offer, ticket);
  redirected[0].keys[3].pubkey = host.publicKey;
  await assert.rejects(() => verifyTransactionOffer({ ...offer, transaction: encode(redirected) }, ticket, ticket.guest));
});

test("the wallet rejects a stale match, altered deposit, missing result and excessive network fee", async () => {
  const { ticket, offer, encode } = fixture();
  await assert.rejects(() => verifyTransactionOffer({ ...offer, matchId: "0".repeat(64) }, ticket, ticket.guest));
  await assert.rejects(() => verifyTransactionOffer({ ...offer, networkFeeLamports: MAX_NETWORK_FEE_LAMPORTS + 1 }, ticket, ticket.guest));
  const altered = operationInstructions(offer, ticket);
  altered[0].data.writeBigUInt64LE(1n, 8);
  await assert.rejects(() => verifyTransactionOffer({ ...offer, transaction: encode(altered) }, ticket, ticket.guest));
  const claim = fixture("settle");
  await assert.rejects(() => verifyTransactionOffer(claim.offer, claim.ticket, claim.ticket.guest));
});
