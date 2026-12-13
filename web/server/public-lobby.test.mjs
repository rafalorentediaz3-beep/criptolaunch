import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Keypair, PublicKey, SystemInstruction, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { publicLobby } from "./public-lobby.ts";
import { activityStats, biggestStakes, previewClosedPlayerRewardDay, stakeLeaderboard } from "./stake-leaderboard.ts";
import { biggestWins, goalLeaderboard, goalsForWallet } from "./goal-leaderboard.ts";
import { PostgresJournal } from "./postgres.ts";
import { PLATFORM_TREASURY } from "../lib/solana/fees.ts";
import { accrueClosedPlayerRewardDays, creditRewardDay, recordTreasuryRewardReceipt, requestRewardClaim, rewardClaimStatus } from "./reward-claims.ts";
import roster from "../lib/online/creator-roster.json" with { type: "json" };
import { accrueInstantPlayerRewards } from "./reward-deposits.ts";
import { prepareRewardTransfer } from "./reward-transfers.ts";
import { publishEuropeRecords, readEuropeRecords, verifyEuropeRecords } from "./europe-records.ts";
import { EuropeJournal } from "./europe-journal.ts";

test("European deposits and goals join the global totals once, even after a sync retry", async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  const journal = new EuropeJournal(":memory:"); t.after(() => journal.close());
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.rooms(code text PRIMARY KEY, data jsonb, updated bigint);
    CREATE TABLE cabezones.runtime(singleton boolean PRIMARY KEY, heartbeat bigint);`);
  const host = Keypair.generate().publicKey.toBase58();
  const guest = Keypair.generate().publicKey.toBase58();
  const now = Date.now();
  const code = "123456ABCDEF";
  const ticket = { host, guest, cluster: "mainnet-beta", stake: "10000000", matchId: "a".repeat(64) };
  await publishEuropeRecords({ connect: async () => ({ query: db.query.bind(db), release: () => {} }) }, [], now);
  assert.equal((await db.query("SELECT COUNT(*)::int AS rooms FROM cabezones.rooms")).rows[0].rooms, 0);
  await db.query("INSERT INTO cabezones.rooms VALUES ('existing-us',$1,$2)", [
    JSON.stringify({ ticket: { ...ticket, matchId: "b".repeat(64) }, funded: [true, false], fundedAt: [now, null], createdAt: now }),
    now,
  ]);
  journal.save(code, { ticket, funded: [true, false], fundedAt: [now, null] });
  journal.save(code, { ticket, funded: [true, true], fundedAt: [now, now] }, {
    round: 1, result: { recordKind: "online-goal-result", host, guest, score: [3, 1], endedAt: now },
  });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
  const sync = async batch => {
    assert.equal(batch.length, 3);
    const body = Buffer.from(JSON.stringify(batch));
    const signature = sign(null, body, privateKey).toString("hex");
    assert.equal(verifyEuropeRecords(body, signature, key), true);
    assert.equal(verifyEuropeRecords(Buffer.concat([body, Buffer.from(" ")]), signature, key), false);
    const records = readEuropeRecords(JSON.parse(body.toString()), now);
    await publishEuropeRecords(db, records, now);
  };
  await assert.rejects(journal.sync(async batch => { await sync(batch); throw Error("Response lost"); }), /Response lost/);
  await journal.sync(sync);
  await journal.sync(() => assert.fail("Already acknowledged"));
  const totals = await activityStats(db, now);
  assert.equal(totals.stakedLamports, "30000000");
  assert.equal(totals.playerRewards.weeklyStakedLamports, "30000000");
  assert.equal(totals.matchFeeLamports, "1200000");
  assert.equal(await goalsForWallet(db, host), "3");
  assert.equal((await db.query("SELECT COUNT(*)::int AS rooms FROM cabezones.rooms WHERE data->>'recordKind' IS NULL")).rows[0].rooms, 1);
});

test("public PostgreSQL lobby exposes only current available hosts and fixed stakes", async (t) => {
  const db = await PGlite.create(); t.after(() => db.close());
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.rooms(code text PRIMARY KEY,data jsonb,updated bigint);
    CREATE TABLE cabezones.peers(address text PRIMARY KEY,origin text,session_hash text);
    CREATE TABLE cabezones.sessions(hash text PRIMARY KEY,address text,origin text,expires bigint);
    CREATE TABLE cabezones.runtime(singleton boolean,heartbeat bigint);`);
  const now = Date.now();
  await db.query("INSERT INTO cabezones.runtime VALUES(true,$1)", [now]);
  for (const [code, phase, connected, expiry, updated, expiresAt] of [
    ["OPEN", "waiting", true, now + 60_000, now], ["FULL", "funding", true, now + 60_000, now],
    ["OFFLINE", "waiting", false, now + 60_000, now], ["EXPIRED", "waiting", true, now - 1, now],
    ["STALE", "waiting", true, now + 60_000, now - 16_000],
    ["ROOM-EXPIRED", "waiting", true, now + 60_000, now, now],
  ]) {
    await db.query("INSERT INTO cabezones.sessions VALUES($1,$1,'https://game.example',$2)", [code, expiry]);
    await db.query("INSERT INTO cabezones.peers VALUES($1,'https://game.example',$1)", [code]);
    await db.query("INSERT INTO cabezones.rooms VALUES($1,$2,$3)", [code, JSON.stringify({ host: code, phase, connected: [connected, false], stake: "123456789", hostTeam: 2, createdAt: now, expiresAt, replay: ["private-match-state"] }), updated]);
  }
  assert.deepEqual(await publicLobby(db, now), [{ code: "OPEN", host: "OPEN", stake: "123456789", team: 2 }]);
  await db.query("UPDATE cabezones.runtime SET heartbeat=$1", [now - 16_000]);
  assert.deepEqual(await publicLobby(db, now), []);
});

test("leaderboard ranks ten wallets by confirmed mainnet stakes and exposes only masked addresses", async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.rooms(code text PRIMARY KEY,data jsonb,updated bigint);
    CREATE TABLE cabezones.runtime(singleton boolean PRIMARY KEY, heartbeat bigint);
  `);
  const now = Date.now();
  let code = 0;
  async function add(host, guest, stake, funded, cluster = "mainnet-beta", createdAt = now, fundedAt) {
    const room = { createdAt, ticket: { host, guest, stake, cluster }, funded, fundedAt };
    await db.query("INSERT INTO cabezones.rooms VALUES($1,$2,$3)", [String(code++), JSON.stringify(room), now]);
  }
  const host = `3Abc${"B".repeat(32)}9xyz`;
  const second = `3Abc${"C".repeat(32)}9xyz`;
  const guest = `5Def${"D".repeat(32)}7pqr`;
  await add(host, guest, "9500000000000000", [true, false]);
  await add(second, host, "55", [true, true]);
  await add(guest, host, "100", [false, false]);
  await add(guest, host, "100", [true, true], "devnet");
  await add(guest, host, "100", [true, true], "mainnet-beta", now - 31 * 86_400_000);
  const cutoff = now - 30 * 86_400_000;
  await add(guest, host, "42", [true, true], "mainnet-beta", cutoff - 1000, [cutoff - 1, cutoff]);
  await db.query("INSERT INTO cabezones.rooms VALUES($1,$2,$3)", ["REMATCH", JSON.stringify({
    createdAt: now, ticket: { host, guest, stake: "12", cluster: "mainnet-beta" }, funded: [true, false],
    pastStakes: [{ createdAt: now, ticket: { host, guest, stake: "13", cluster: "mainnet-beta" }, funded: [true, false] }],
  }), now]);
  for (let index = 0; index < 10; index++) await add(`AuCd${"A".repeat(32)}${String.fromCharCode(65 + index)}ddd`, guest, String(10 + index), [true, false]);
  const leaders = await stakeLeaderboard(db, now);
  assert.deepEqual(leaders.slice(0, 2), [{ walletLabel: "3Abc…9xyz", lamports: "9500000000000122" }, { walletLabel: "3Abc…9xyz", lamports: "55" }]);
  assert.equal(leaders.length, 10);
  assert.equal(leaders.some(({ walletLabel }) => walletLabel === "5Def…7pqr"), false);
  assert.ok(leaders.every(entry => Object.keys(entry).sort().join(",") === "lamports,walletLabel" && /^.{4}….{4}$/.test(entry.walletLabel)));
  assert.deepEqual((await biggestStakes(db, now))[0], {
    walletLabel: "3Abc…9xyz", lamports: "9500000000000000", totalLamports: "9500000000000122",
  });
  assert.equal((await activityStats(db, now)).matchFeeLamports, "380000000000005");
  await add(guest, host, "9600000000000000", [true, false]);
  assert.deepEqual((await biggestStakes(db, now)).slice(0, 2).map(({ walletLabel }) => walletLabel), ["5Def…7pqr", "3Abc…9xyz"]);
});

test("Top Wagerer ranks weekly SOL totals and its first two wallets qualify for the daily pool", async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.rooms(code text PRIMARY KEY, data jsonb, updated bigint);
    CREATE TABLE cabezones.runtime(singleton boolean PRIMARY KEY, heartbeat bigint);
  `);
  const now = Date.parse("2026-10-28T15:00:00Z");
  const wallets = ["AAAA11112222", "BBBB22223333", "CCCC33334444", "DDDD44445555"];
  const deposits = [
    // Sunday in Madrid is outside the ranking week.
    [3, "99999", "2026-10-25T22:59:59Z"],
    [0, "110", "2026-10-25T23:00:00Z"],
    [1, "150", "2026-10-27T22:59:59Z"],
    // The first timestamp on Wednesday in Madrid belongs to today's pool.
    [0, "86", "2026-10-27T23:00:00Z"],
    [2, "69", "2026-10-28T12:00:00Z"],
    [3, "99999", "2026-10-28T13:00:00Z", "devnet"],
    [3, "99999", "2026-10-28T14:00:00Z", "mainnet-beta", false],
  ];
  for (const [index, [wallet, stake, timestamp, cluster = "mainnet-beta", funded = true]] of deposits.entries()) {
    const confirmedAt = Date.parse(timestamp);
    await db.query("INSERT INTO cabezones.rooms VALUES($1,$2,$3)", [String(index), JSON.stringify({
      ticket: { host: wallets[wallet], stake, cluster }, funded: [funded, false], fundedAt: [confirmedAt, null],
    }), confirmedAt]);
  }
  const stats = await activityStats(db, now);
  assert.deepEqual(stats.weeklyWagerers, [
    { walletLabel: "AAAA…2222", lamports: "196" },
    { walletLabel: "BBBB…3333", lamports: "150" },
    { walletLabel: "CCCC…4444", lamports: "69" },
  ]);
  assert.deepEqual(stats.dailyMatchFees, [
    { date: "2026-10-28", lamports: "5" }, { date: "2026-10-27", lamports: "6" },
    { date: "2026-10-26", lamports: "4" }, { date: "2026-10-25", lamports: "3999" },
    { date: "2026-10-24", lamports: "0" }, { date: "2026-10-23", lamports: "0" },
    { date: "2026-10-22", lamports: "0" },
  ]);
  assert.deepEqual(stats.playerRewards, {
    leaders: [{ walletLabel: "AAAA…2222", lamports: "196" }, { walletLabel: "BBBB…3333", lamports: "150" }],
    dailyFeeLamports: "5",
    weeklyStakedLamports: "415",
  });
  await assert.rejects(previewClosedPlayerRewardDay(db, "2026-10-28", now), /has not closed/);
  assert.deepEqual(await previewClosedPlayerRewardDay(db, "2026-10-28", Date.parse("2026-10-28T23:00:00Z")), {
    day: "2026-10-28", poolLamports: "5", recipients: [
      { wallet: wallets[0], lamports: "3", payoutId: `2026-10-28:${wallets[0]}` },
      { wallet: wallets[1], lamports: "2", payoutId: `2026-10-28:${wallets[1]}` },
    ],
  });
  assert.deepEqual(await previewClosedPlayerRewardDay(db, "2026-10-25", now), {
    day: "2026-10-25", poolLamports: "3999", recipients: [],
  });
});

test("closed-day rewards carry over and can only be claimed once per wallet each day", async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  await db.exec(await readFile(new URL("../supabase/migrations/0006_reward_claims.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/0007_instant_rewards.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/0008_reward_network_fee.sql", import.meta.url), "utf8"));
  await db.exec("CREATE TABLE cabezones.rooms(code text PRIMARY KEY, data jsonb, updated bigint);");
  const pool = { query: db.query.bind(db), async connect() { return { query: db.query.bind(db), release() {} }; } };
  const wallet = Keypair.generate().publicKey.toBase58();
  const second = Keypair.generate().publicKey.toBase58();
  const outsider = Keypair.generate().publicKey.toBase58();
  const fundedAt = Date.parse("2026-12-07T18:00:00Z");
  await db.query("INSERT INTO cabezones.rooms VALUES('game',$1,$2)", [JSON.stringify({
    ticket: { host: wallet, guest: second, stake: "500", cluster: "mainnet-beta" }, funded: [true, true], fundedAt: [fundedAt, fundedAt],
  }), fundedAt]);
  await accrueClosedPlayerRewardDays(pool, "2026-12-07", Date.parse("2026-12-08T07:00:00Z"));
  const day = Date.parse("2026-12-09T07:00:00Z");
  const allocation = { day: "2026-12-08", poolLamports: "14", recipients: [{ wallet, lamports: "7" }, { wallet: second, lamports: "7" }] };
  assert.equal(await creditRewardDay(pool, allocation, day), true);
  assert.equal(await creditRewardDay(pool, allocation, day), false);
  await assert.rejects(creditRewardDay(pool, { ...allocation, day: "2026-12-09" }, day), /must be closed/);
  assert.equal(await requestRewardClaim(pool, outsider, day), null);
  assert.deepEqual(await rewardClaimStatus(pool, wallet, day), { availableLamports: "27", heldLamports: "0", requestedLamports: null, usedToday: false });

  const mint = Keypair.generate().publicKey.toBase58();
  const creatorWallet = roster[0].wallet;
  assert.equal(await creditRewardDay(pool, { day: "2026-12-06", poolLamports: "8", creatorWallet,
    recipients: [{ wallet: creatorWallet, lamports: "8" }] }, day), true);
  await assert.rejects(requestRewardClaim(pool, wallet, day, mint), /eligibility is unavailable/);
  await db.query("INSERT INTO cabezones.reward_kol_status VALUES ($1,$2,$3)", [mint, creatorWallet, day + 60_000]);
  assert.equal(await requestRewardClaim(pool, wallet, day, mint), null);
  assert.deepEqual(await rewardClaimStatus(pool, wallet, day, mint), {
    availableLamports: "0", heldLamports: "27", requestedLamports: null, usedToday: false,
  });
  assert.equal((await requestRewardClaim(pool, creatorWallet, day, mint)).lamports, "8");
  await db.query("UPDATE cabezones.reward_kol_status SET eligible_wallet=NULL WHERE mint=$1", [mint]);

  const claim = await requestRewardClaim(pool, wallet, day, mint);
  assert.equal(claim.lamports, "27");
  assert.equal(await requestRewardClaim(pool, wallet, day + 1000), null);
  assert.deepEqual(await rewardClaimStatus(pool, wallet, day), { availableLamports: "0", heldLamports: "0", requestedLamports: "27", usedToday: true });

  const nextDay = day + 86_400_000;
  assert.equal(await creditRewardDay(pool, { ...allocation, day: "2026-12-09" }, nextDay), true);
  assert.equal(await requestRewardClaim(pool, wallet, nextDay), null);
  const signature = "5".repeat(88);
  const receipt = amount => ({ getParsedTransaction: async () => ({
    blockTime: nextDay / 1000, meta: { err: null }, transaction: { signatures: [signature], message: {
      accountKeys: [{ pubkey: new PublicKey(PLATFORM_TREASURY), signer: true }], instructions: [{ programId: SystemProgram.programId,
        parsed: { type: "transfer", info: { source: PLATFORM_TREASURY, destination: wallet, lamports: amount } } }],
    } },
  }) });
  await assert.rejects(recordTreasuryRewardReceipt(pool, receipt(26), claim.id, signature), /exact SOL transfer/);
  await recordTreasuryRewardReceipt(pool, receipt(27), claim.id, signature);
  await recordTreasuryRewardReceipt(pool, receipt(27), claim.id, signature);
  assert.equal(await requestRewardClaim(pool, wallet, nextDay), null);
  assert.equal((await requestRewardClaim(pool, wallet, nextDay + 86_400_000)).lamports, "7");
});

test("confirmed deposit credits can be withdrawn immediately and the reserve never signs more than is owed", async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  await db.exec(await readFile(new URL("../supabase/migrations/0006_reward_claims.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/0007_instant_rewards.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/0008_reward_network_fee.sql", import.meta.url), "utf8"));
  await db.exec("CREATE TABLE cabezones.rooms(code text PRIMARY KEY, data jsonb, updated bigint);");
  const pool = { query: db.query.bind(db), async connect() { return { query: db.query.bind(db), release() {} }; } };
  const [first, second, third] = [0, 1, 2].map(() => Keypair.generate().publicKey.toBase58());
  const start = Date.parse("2026-12-07T07:00:00Z");
  for (const [rank, wallet, stake] of [[0, first, "1000000"], [1, second, "750000"], [2, third, "1500000"]]) {
    const time = start + rank * 1000;
    const ticket = { host: wallet, matchId: String(rank + 1).repeat(64), stake, cluster: "mainnet-beta" };
    await db.query("INSERT INTO cabezones.rooms VALUES($1,$2,$3)", [String(rank), JSON.stringify({
      ticket, funded: [true, false], fundedAt: [time, null],
    }), time]);
  }
  await accrueInstantPlayerRewards(pool, start, start + 3000);
  await accrueInstantPlayerRewards(pool, start, start + 3000);
  assert.equal((await rewardClaimStatus(pool, first, start + 3000)).availableLamports, "65000");
  assert.equal((await rewardClaimStatus(pool, second, start + 3000)).availableLamports, "35000");
  assert.equal((await rewardClaimStatus(pool, third, start + 3000)).availableLamports, "30000");
  assert.equal(await requestRewardClaim(pool, second, start + 3000, undefined, 35000), null);
  const claim = await requestRewardClaim(pool, first, start + 3000);
  assert.equal(claim.lamports, "65000");
  assert.equal(await requestRewardClaim(pool, first, start + 3500), null);
  const reserve = Keypair.generate();
  let balance = 0;
  const rpc = {
    getBalance: async () => balance,
    getMinimumBalanceForRentExemption: async () => 890880,
    getLatestBlockhash: async () => ({ blockhash: new PublicKey(new Uint8Array(32).fill(3)).toBase58(), lastValidBlockHeight: 140 }),
    getFeeForMessage: async () => ({ value: 5000 }),
  };
  const payout = { ...claim, wallet: first };
  assert.equal(await prepareRewardTransfer(pool, rpc, reserve, payout), null);
  balance = 100_000_000_000;
  assert.equal(await prepareRewardTransfer(pool, rpc, reserve, { ...payout, lamports: "65001" }), null);
  const signed = await prepareRewardTransfer(pool, rpc, reserve, payout);
  assert.deepEqual(await prepareRewardTransfer(pool, rpc, reserve, payout), signed);
  const wire = VersionedTransaction.deserialize(Buffer.from(signed.wire_transaction, "base64"));
  const { instructions } = TransactionMessage.decompile(wire.message);
  assert.equal(instructions.length, 1);
  const transfer = SystemInstruction.decodeTransfer(instructions[0]);
  assert.equal(transfer.toPubkey.toBase58(), first);
  assert.equal(transfer.fromPubkey.toBase58(), reserve.publicKey.toBase58());
  assert.equal(transfer.lamports, 60000n);
  await recordTreasuryRewardReceipt(pool, { getParsedTransaction: async () => ({
    blockTime: (start + 4000) / 1000, meta: { err: null, fee: 5000 },
    transaction: { signatures: [signed.signature], message: {
      accountKeys: [{ pubkey: reserve.publicKey, signer: true }], instructions: [{ programId: SystemProgram.programId,
        parsed: { type: "transfer", info: { source: reserve.publicKey.toBase58(), destination: first, lamports: 60000 } } }],
    } },
  }) }, claim.id, signed.signature);
  assert.equal(await requestRewardClaim(pool, first, start + 86_400_000), null);
});

test("online result records persist once per round and retain monthly winning margins", async t => {
  const db = await PGlite.create(); t.after(() => db.close());
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.rooms(code text PRIMARY KEY, data jsonb NOT NULL, updated bigint NOT NULL);
    CREATE TABLE cabezones.runtime(singleton boolean PRIMARY KEY, owner text NOT NULL, heartbeat bigint NOT NULL);
  `);
  const pool = { async query(sql, args) {
    const result = await db.query(sql, args);
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
  } };
  const now = Date.now();
  const host = `3Abc${"B".repeat(32)}9xyz`, guest = `5Def${"D".repeat(32)}7pqr`;
  const old = { host, guest, phase: "finished", reason: "score", initial: {}, game: { score: [12, 0] } };
  await db.query("INSERT INTO cabezones.rooms VALUES($1,$2,$3)", ["OLD", JSON.stringify(old), now - 31 * 86_400_000]);
  const journal = await PostgresJournal.open(pool, "test-referee");
  const result = { recordKind: "online-goal-result", host, guest, score: [1, 4], endedAt: now };
  const room = { host, guest, phase: "finished", reason: "score", initial: {}, game: { score: [1, 4] } };
  journal.save("ROOM", room, { round: 1, result });
  journal.save("ROOM", room, { round: 1, result });
  journal.save("ROOM", { ...room, phase: "ready", reason: null, connected: [true, true], round: 2 });
  await journal.flush();
  await journal.prune(now - 30 * 86_400_000);
  const restarted = await PostgresJournal.open(pool, "test-referee-2");
  assert.equal(restarted.load().length, 1);
  assert.equal(await goalsForWallet(pool, host), "13");
  assert.deepEqual(await goalLeaderboard(pool), [
    { walletLabel: "3Abc…9xyz", goals: "13" }, { walletLabel: "5Def…7pqr", goals: "4" },
  ]);
  assert.deepEqual(await biggestWins(pool, now), [
    { walletLabel: "5Def…7pqr", opponentLabel: "3Abc…9xyz", scored: 4, conceded: 1 },
  ]);
  const { dailyMatchFees, ...stats } = await activityStats(pool, now);
  assert.equal(dailyMatchFees.length, 7);
  assert.ok(dailyMatchFees.every(({ lamports }) => lamports === "0"));
  assert.deepEqual(stats, {
    completedMatches: "2", activePlayers: "2", stakedLamports: "0", largestLamports: "0", matchFeeLamports: "0",
    weeklyWagerers: [],
    playerRewards: { leaders: [], dailyFeeLamports: "0", weeklyStakedLamports: "0" },
  });
  restarted.save("ROOM", { ...room, round: 2, game: { score: [0, 10] } }, {
    round: 2, result: { ...result, score: [0, 10], endedAt: now + 1 },
  });
  await restarted.flush();
  assert.deepEqual(await goalLeaderboard(pool), [
    { walletLabel: "5Def…7pqr", goals: "14" }, { walletLabel: "3Abc…9xyz", goals: "13" },
  ]);
});
