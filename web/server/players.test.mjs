import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { Keypair } from "@solana/web3.js";
import { createSignInMessage } from "@solana/wallet-standard-util";
import { beginPlayerSignIn, completePlayerSignIn, endPlayerSession, PLAYER_SESSION_MS, playerSession } from "./player-auth.ts";
import { changeFriendship, countUnreadPlayerMessages, findOnlinePlayers, playerDirectory, playerPresence, playerRoomReservation, readPlayerMessages, respondToChallenge,
  savePlayerProfile, sendPlayerChallenge, sendPlayerMessage } from "./players.ts";
import { CUSTOM_TEAM_ID, defaultCustomDesign } from "../lib/custom-team.ts";
import { playerRank } from "./player-rank.ts";

test("players advance every two SOL or ten online goals up to Global Elite", () => {
  for (const [stake, goals, rank, rankLevel, goalTarget] of [
    ["0", "0", "Silver I", 1, "10"], ["1999999999", "9", "Silver I", 1, "10"],
    ["2000000000", "0", "Silver II", 2, "20"], ["0", "10", "Silver II", 2, "20"],
    ["3999999999", "19", "Silver II", 2, "20"], ["4000000000", "0", "Silver III", 3, "30"],
    ["0", "20", "Silver III", 3, "30"], ["6000000000", "0", "Silver IV", 4, "40"],
    ["8000000000", "0", "Silver V", 5, "50"], ["10000000000", "0", "Silver Elite Master", 6, "60"],
    ["12000000000", "0", "Gold Nova I", 7, "70"], ["0", "100", "Master Guardian I", 11, "110"],
    ["0", "130", "Distinguished Master Guardian", 14, "140"],
    ["33999999999", "169", "Supreme Master First Class", 17, "170"],
    ["34000000000", "0", "Global Elite", 18, null], ["0", "170", "Global Elite", 18, null],
    ["9000000000000000", "999999", "Global Elite", 18, null],
  ]) assert.deepEqual(playerRank(stake, goals), { rank, rankLevel, goalTarget });
});

test("player accounts, private chat, invitations and durable online stats", async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  const pool = { query: db.query.bind(db), async connect() { return { query: db.query.bind(db), release() {} }; } };
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.rooms(code text PRIMARY KEY, data jsonb, updated bigint);
    CREATE ROLE football_heads_referee;
    GRANT USAGE ON SCHEMA cabezones TO football_heads_referee;
    GRANT SELECT, INSERT, UPDATE, DELETE ON cabezones.rooms TO football_heads_referee;`);
  const keypair = Keypair.generate();
  const alice = keypair.publicKey.toBase58();
  const bob = Keypair.generate().publicKey.toBase58();
  const charlie = Keypair.generate().publicKey.toBase58();
  const now = Date.now(), origin = "https://game.example";
  const room = {
    ticket: { host: alice, guest: bob, cluster: "mainnet-beta", stake: "10000000", matchId: "a".repeat(64) },
    funded: [true, false],
  };
  await db.query("INSERT INTO cabezones.rooms VALUES('game',$1,$2)", [JSON.stringify(room), now]);
  await db.exec(await readFile(new URL("../supabase/migrations/0009_football_heads_players.sql", import.meta.url), "utf8"));
  await db.exec("SET ROLE football_heads_referee");

  const input = await beginPlayerSignIn(pool, alice, origin, "solana:mainnet", now);
  const message = createSignInMessage(input);
  const secret = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(keypair.secretKey.subarray(0, 32))]),
    type: "pkcs8", format: "der",
  });
  const signed = { nonce: input.nonce, signedMessage: [...message], signature: [...sign(null, message, secret)] };
  const session = await completePlayerSignIn(pool, alice, origin, signed, now);
  assert.equal(await playerSession(pool, session, alice, origin, now), alice);
  assert.equal(await playerSession(pool, session, alice, origin, now + 2 * 86_400_000), alice);
  assert.equal(await playerSession(pool, session, alice, origin, now + PLAYER_SESSION_MS), undefined);
  assert.equal(await playerSession(pool, session, bob, origin, now), undefined);
  assert.equal(await playerSession(pool, session, alice, "https://another.example", now), undefined);
  await assert.rejects(completePlayerSignIn(pool, alice, origin, signed, now), /expired/);

  const aliceProfile = await savePlayerProfile(pool, alice, { username: "Alice", player: 0 }, now);
  await assert.rejects(savePlayerProfile(pool, alice, { username: "alice_alt", player: 1, onlyIfNew: true }, now), /already has a profile/);
  await assert.rejects(savePlayerProfile(pool, alice, { username: "alice_alt", player: 1 }, now), /username is permanent/);
  const updatedSkin = { ...defaultCustomDesign, name: "Rookie", headwear: "Santa hat" };
  await savePlayerProfile(pool, alice, { username: "alice", player: CUSTOM_TEAM_ID, custom: updatedSkin }, now);
  const resumedWallet = await playerSession(pool, session, alice, origin, now + 2 * 86_400_000);
  const resumed = await playerDirectory(pool, { wallet: resumedWallet, now: now + 2 * 86_400_000 });
  assert.equal(resumed.me.username, "alice");
  assert.deepEqual(resumed.me.avatar.custom, updatedSkin);
  await endPlayerSession(pool, session, origin);
  assert.equal(await playerSession(pool, session, alice, origin, now), undefined);
  await assert.rejects(savePlayerProfile(pool, bob, { username: "ALICE", player: 1 }, now), /already taken/);
  await assert.rejects(savePlayerProfile(pool, bob, { username: "bob", player: -1 }, now), /Choose a Football Heads player/);
  const bobProfile = await savePlayerProfile(pool, bob, { username: "bob", player: CUSTOM_TEAM_ID, custom: { ...defaultCustomDesign, name: "Bob" } }, now);
  await savePlayerProfile(pool, charlie, { username: "charlie", player: 0 }, now - 60_000);
  assert.deepEqual((await findOnlinePlayers(pool, "", now, 8, alice)).map(player => player.username), ["bob"]);
  assert.deepEqual((await playerDirectory(pool, { now })).players.map(player => player.username), ["alice", "bob"]);
  const presence = await playerPresence(pool, bob, now + 35_000);
  assert.deepEqual(presence.me, bobProfile);
  assert.deepEqual((await findOnlinePlayers(pool, "", now + 35_000)).map(player => player.username), ["bob"]);

  await changeFriendship(pool, alice, "bob", "friend");
  await assert.rejects(changeFriendship(pool, alice, "bob", "acceptFriend"), /no longer available/);
  const pending = await playerDirectory(pool, { wallet: bob, now });
  assert.equal(pending.incoming[0].username, "alice");
  await changeFriendship(pool, bob, "alice", "acceptFriend");
  await sendPlayerMessage(pool, alice, "bob", bobProfile.id, "0.01 SOL?", now);
  await sendPlayerMessage(pool, bob, "alice", aliceProfile.id, "Yes", now + 1);
  assert.deepEqual((await readPlayerMessages(pool, alice, "bob", bobProfile.id)).map(({ text, mine }) => ({ text, mine })),
    [{ text: "0.01 SOL?", mine: true }, { text: "Yes", mine: false }]);
  assert.deepEqual(await readPlayerMessages(pool, charlie, "bob", bobProfile.id), []);
  await assert.rejects(sendPlayerMessage(pool, alice, "charlie", bobProfile.id, "Wrong recipient", now + 2), /profile again/);
  const directory = await playerDirectory(pool, { wallet: bob, now });
  assert.equal(directory.conversations[0].username, "alice");

  await sendPlayerChallenge(pool, alice, "bob", "0.01", now);
  assert.deepEqual(await countUnreadPlayerMessages(pool, bob, now - 1, now), { count: 2, invitations: 1 });
  assert.deepEqual(await countUnreadPlayerMessages(pool, alice, now - 1, now), { count: 0, invitations: 0 });
  assert.deepEqual(await countUnreadPlayerMessages(pool, alice, now, now + 1), { count: 1, invitations: 0 });
  assert.deepEqual(await countUnreadPlayerMessages(pool, bob, now, now + 1), { count: 0, invitations: 0 });
  const invite = (await playerDirectory(pool, { wallet: bob, now })).challenges[0];
  assert.equal(invite.stake, "10000000");
  const alert = (await readPlayerMessages(pool, bob, "alice", aliceProfile.id)).find(message => message.id === invite.id);
  assert.equal(alert.mine, false);
  assert.equal(alert.challengeState, "pending");
  assert.match(alert.text, /0\.01 SOL per player/);
  await assert.rejects(respondToChallenge(pool, charlie, invite.id, true, now), /no longer available/);
  await respondToChallenge(pool, bob, invite.id, true, now);
  assert.equal((await readPlayerMessages(pool, alice, "bob", bobProfile.id)).find(message => message.id === invite.id).challengeState, "accepted");
  await assert.rejects(playerRoomReservation(pool, bob, invite.id, now), /unavailable/);
  assert.deepEqual(await playerRoomReservation(pool, alice, invite.id, now), { id: invite.id, opponent: bob, stake: "10000000" });
  await sendPlayerChallenge(pool, alice, "charlie", "0.02", now + 5);
  const charlieDirectory = await playerDirectory(pool, { wallet: charlie, now: now + 5 });
  assert.equal(charlieDirectory.conversations[0].username, "alice");
  const declined = charlieDirectory.challenges[0];
  await assert.rejects(sendPlayerChallenge(pool, alice, "charlie", "0.02", now + 6), /already open/);
  await respondToChallenge(pool, charlie, declined.id, false, now + 6);
  const declinedHistory = await readPlayerMessages(pool, charlie, "alice", aliceProfile.id);
  assert.equal(declinedHistory.length, 1);
  assert.equal(declinedHistory[0].challengeState, "declined");

  await db.query("UPDATE cabezones.rooms SET data=$1 WHERE code='game'", [JSON.stringify({ ...room, funded: [true, true] })]);
  await db.query("UPDATE cabezones.rooms SET data=data || '{\"replica\":true}'::jsonb WHERE code='game'");
  await db.query("DELETE FROM cabezones.rooms WHERE code='game'");
  await db.query("INSERT INTO cabezones.rooms VALUES('goal',$1,$2)", [
    JSON.stringify({ recordKind: "online-goal-result", host: alice, guest: bob, score: [3, 1] }), now,
  ]);
  await db.query("INSERT INTO cabezones.rooms VALUES('practice',$1,$2)", [
    JSON.stringify({ recordKind: "local-goal-result", host: alice, guest: bob, score: [20, 1] }), now,
  ]);
  const publicView = await playerDirectory(pool, { username: "alice", now });
  assert.equal(publicView.profile.rank, "Silver I");
  assert.equal(publicView.profile.goalTarget, "10");
  assert.equal(publicView.profile.goals, "3");
  assert.equal(publicView.profile.stakedLamports, "10000000");
  assert.equal(publicView.profile.friends[0].username, "bob");
  await db.query("INSERT INTO cabezones.rooms VALUES('next-online-match',$1,$2)", [
    JSON.stringify({ recordKind: "online-goal-result", host: alice, guest: bob, score: [7, 0] }), now + 1,
  ]);
  const promoted = (await playerDirectory(pool, { username: "alice", now })).profile;
  assert.equal(promoted.stakedLamports, "10000000");
  assert.equal(promoted.goals, "10");
  assert.equal(promoted.rank, "Silver II");
  assert.deepEqual(publicView.conversations, []);
  assert.equal((await playerDirectory(pool, { username: "bob", now })).profile.stakedLamports, "10000000");
});
