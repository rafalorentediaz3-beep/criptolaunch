import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { MatchEngine } from "./engine.ts";
import { MatchJournal } from "./journal.ts";
import { DISCRIMINATORS, assertEscrowMatches, escrowInstruction } from "../lib/solana/escrow.ts";
import { FLOOR, GOAL_LINE, BALL_RADIUS, WIDTH } from "../lib/soccer.ts";
import { CLUB_ROSTERS, TEAMS } from "../lib/teams.ts";
import { CUSTOM_TEAM_ID, defaultCustomDesign } from "../lib/custom-team.ts";

export function fakeChain() {
  return {
    config: { cluster: "devnet", programId: Keypair.generate().publicKey.toBase58(), referee: Keypair.generate().publicKey.toBase58(), wagersEnabled: true, mainnet: false },
    account: null, starts: 0, payouts: [], failSettlement: false,
    async eligible() { return true; }, async inspect() { return this.account; },
    async start() { this.starts++; if (!this.account || this.account.state !== 1) throw new Error("unfunded"); this.account.state = 2; return "started"; },
    async settle(ticket, outcome, hash) { if (this.failSettlement) throw new Error("RPC offline"); this.payouts.push({ ticket, outcome, hash }); return "confirmed-settlement"; },
  };
}
const address = () => Keypair.generate().publicKey.toBase58();
function setup(t) {
  let now = Date.now();
  const chain = fakeChain(), journal = new MatchJournal(":memory:");
  const engine = new MatchEngine(chain, journal, () => now);
  const host = address(), guest = address();
  const peers = new Map([host, guest].map((wallet) => [wallet, { origin: "https://game.example", send() {} }]));
  for (const [wallet, peer] of peers) engine.attach(wallet, peer);
  t.after(() => journal.close());
  const advance = (seconds) => { for (let i = 0; i < Math.ceil(seconds * 120); i++) { now += 1000 / 120; engine.tick(); } };
  const jumpTo = (time) => { now = time; engine.tick(); };
  return { engine, chain, journal, host, guest, peers, advance, jumpTo };
}
function confirmBoth(engine, room) {
  engine.confirmReady(room.host, room.code);
  engine.confirmReady(room.guest, room.code);
}
function escrow(ticket, state) {
  return { ...ticket, stake: BigInt(ticket.stake), state, startedAt: state === 2 ? Math.floor(Date.now() / 1000) : 0, bump: 255, outcome: 2, resultHash: "0".repeat(64) };
}

test("reserved challenge rooms admit only the invited wallet at the agreed stake", async t => {
  const { engine, host, guest } = setup(t);
  const other = address();
  engine.attach(other, { origin: "https://game.example", send() {} });
  const challenge = { id: "ce7ec3cf-62ac-47b3-8ea9-79acc6dc30a1", opponent: guest };
  const room = await engine.create(host, "10000000", 0, undefined, challenge);
  assert.equal((await engine.create(host, "10000000", 0, undefined, challenge)).code, room.code);
  await assert.rejects(engine.join(other, room.code, 1), /reserved/);
  await engine.join(guest, room.code, 1);
  assert.equal(room.guest, guest);
  assert.equal(room.stake, "10000000");
  assert.deepEqual(room.ready, [false, false]);
});

for (const stake of ["0", "100000"]) {
  for (let team = 0; team < TEAMS.length; team++) {
    test(`${TEAMS[team].name} cannot face itself in a ${stake === "0" ? "free" : "SOL"} room`, async t => {
      const { engine, chain, host, guest } = setup(t);
      const room = await engine.create(host, stake, team);
      await assert.rejects(() => engine.join(guest, room.code, team), /different team/);
      assert.equal(room.phase, "waiting");
      assert.equal(room.guest, null);
      assert.equal(room.ticket, null);
      assert.deepEqual(room.funded, [false, false]);
      assert.equal(engine.activeRoom(guest), undefined);
      assert.equal(chain.starts, 0);
      assert.deepEqual(chain.payouts, []);
      const opponent = (team + 1) % TEAMS.length;
      await engine.join(guest, room.code, opponent);
      assert.equal(room.guest, guest);
      assert.equal(room.phase, "ready");
      confirmBoth(engine, room);
      assert.equal(room.phase, stake === "0" ? "countdown" : "funding");
    });
  }
}

test("online skins keep club restrictions and survive room creation and joining", async (t) => {
  const { engine, journal, host, guest } = setup(t);
  const courtois = CLUB_ROSTERS[0][1];
  const bellingham = CLUB_ROSTERS[0][3];
  const pedri = CLUB_ROSTERS[1][3];
  const room = await engine.create(host, "0", courtois.id);
  assert.equal(engine.lobby()[0].team, 0);
  await assert.rejects(engine.join(guest, room.code, bellingham.id), /different team/);
  await engine.join(guest, room.code, pedri.id);
  assert.deepEqual(room.game.players.map(({ playerName }) => playerName), ["Thibaut Courtois", "Pedri"]);
  const saved = journal.load().find(item => item.code === room.code);
  assert.deepEqual(saved.game.players.map(({ playerName }) => playerName), ["Thibaut Courtois", "Pedri"]);
});

test("custom characters are validated, applied on either side and saved with the match", async t => {
  const { engine, journal, host, guest } = setup(t);
  const design = { ...defaultCustomDesign, name: "Álex Star", headSize: "Super Big Head", jerseyNumber: 0, shoes: "High tops", sunglasses: true };
  await assert.rejects(engine.create(host, "0", CUSTOM_TEAM_ID, { ...design, skin: "url(example)" }), /Invalid character colour/);
  await assert.rejects(engine.create(host, "0", CUSTOM_TEAM_ID, { ...design, name: "<Player>" }), /character name/);
  const room = await engine.create(host, "0", CUSTOM_TEAM_ID, { ...design, speed: 500, x: 900 });
  assert.equal(engine.lobby()[0].team, CUSTOM_TEAM_ID);
  await assert.rejects(engine.join(guest, room.code, CUSTOM_TEAM_ID, design), /different team/);
  await engine.join(guest, room.code, 1);
  assert.deepEqual(room.game.players[0].custom, design);
  assert.equal(room.game.players[0].jerseyNumber, 0);
  assert.equal(room.game.players[0].x, 260);
  assert.equal(room.game.players[0].y, FLOOR);
  assert.deepEqual(journal.load().find(item => item.code === room.code).game.players[0].custom, design);
  const { engine: guestMatch, host: otherHost, guest: otherGuest } = setup(t);
  const otherRoom = await guestMatch.create(otherHost, "0", 0);
  await guestMatch.join(otherGuest, otherRoom.code, CUSTOM_TEAM_ID, design);
  assert.deepEqual(otherRoom.game.players[1].custom, design);
});

test("room admission prevents self-play, double seats and concurrent guest joins", async (t) => {
  const { engine, host, guest } = setup(t);
  const room = await engine.create(host, "0", 0);
  await assert.rejects(() => engine.join(host, room.code, 1));
  const other = address(); engine.attach(other, { origin: "https://game.example", send() {} });
  const results = await Promise.allSettled([engine.join(guest, room.code, 1), engine.join(other, room.code, 2)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  await assert.rejects(() => engine.create(host, "0", 0));
});

test("all waiting rooms remain public beyond the former hundred-room limit", async (t) => {
  const { engine } = setup(t);
  for (let i = 0; i < 105; i++) {
    const wallet = address(); engine.attach(wallet, { origin: "https://game.example", send() {} });
    await engine.create(wallet, "0", 0);
  }
  assert.equal(engine.lobby().length, 105);
});

test("both players must confirm the same room before a SOL ticket is issued", async t => {
  const { engine, host, guest } = setup(t);
  const room = await engine.create(host, "100000", 0);
  await engine.join(guest, room.code, 1);
  engine.confirmReady(guest, "CCCCCCCCCCCC");
  engine.confirmReady(host, room.code);
  engine.confirmReady(host, room.code);
  assert.deepEqual(room.ready, [true, false]);
  assert.equal(room.phase, "ready");
  assert.equal(room.ticket, null);
  engine.confirmReady(guest, room.code);
  assert.equal(room.phase, "funding");
  assert.ok(room.ticket);
});

test("the room expires one hour after creation, even with an opponent ready", async t => {
  const { engine, host, guest, jumpTo } = setup(t);
  const room = await engine.create(host, "0", 0);
  assert.equal(room.expiresAt - engine.now(), 3_600_000);
  jumpTo(room.expiresAt - 1000);
  assert.equal(engine.lobby()[0]?.code, room.code);
  await engine.join(guest, room.code, 1);
  engine.confirmReady(host, room.code);
  jumpTo(room.expiresAt);
  engine.confirmReady(guest, room.code);
  assert.equal(room.phase, "cancelled");
  assert.equal(room.reason, "room-expired");
  assert.equal(engine.activeRoom(guest), undefined);
});

test("claims from a client never start a wager without both finalized deposits", async (t) => {
  const { engine, chain, host, guest } = setup(t);
  const room = await engine.create(host, "123456789", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room);
  await engine.checkFunding(host);
  assert.equal(room.phase, "funding"); assert.equal(chain.starts, 0);
  chain.account = escrow(room.ticket, 0); await engine.checkFunding(guest);
  assert.deepEqual(room.funded, [true, false]); assert.equal(chain.starts, 0);
  chain.account = escrow(room.ticket, 1); await engine.checkFunding(host);
  assert.equal(chain.starts, 1); assert.equal(room.phase, "countdown");
  assert.equal(chain.account.stake * 2n, 246913578n);
});

test("confirmed stakes remain recorded when a funding room is refunded", async t => {
  const { engine, chain, journal, host, guest } = setup(t);
  const room = await engine.create(host, "123456789", 0);
  await engine.join(guest, room.code, 1);
  confirmBoth(engine, room);
  chain.account = escrow(room.ticket, 0);
  await engine.checkFunding(host);
  const fundedAt = [...room.fundedAt];
  chain.account = escrow(room.ticket, 4);
  await engine.checkFunding(host);
  assert.equal(room.phase, "cancelled");
  assert.deepEqual(room.funded, [true, false]);
  const saved = journal.load().find(item => item.code === room.code);
  assert.deepEqual(saved.funded, [true, false]);
  assert.deepEqual(saved.fundedAt, fundedAt);
});

test("a rematch keeps the room and prior bets, and both players must accept the current terms", async t => {
  const { engine, chain, journal, host, guest, peers, advance } = setup(t);
  const room = await engine.create(host, "10000000", 0);
  await engine.join(guest, room.code, 1);
  const code = room.code, expiresAt = room.expiresAt;
  confirmBoth(engine, room);
  const firstTicket = room.ticket;
  let latest;
  const capture = message => { if (message.type === "room") latest = message.room; };
  peers.get(guest).send = capture;
  chain.account = escrow(firstTicket, 1);
  await engine.checkFunding(host);
  advance(3.1);
  engine.finish(room, 0, "score");
  const firstEndedAt = latest.endedAt;
  assert.equal(firstEndedAt, Math.trunc(engine.now()));
  assert.equal(latest.roomNetLamports, undefined);
  await assert.rejects(engine.roomAction(guest, { type: "propose_stake", code, stake: "20000000", revision: 0 }), /game or stake changed/);
  await engine.settle(room);
  assert.deepEqual(latest.roomNetLamports, ["9200000", "-10000000"]);
  await engine.roomAction(host, { type: "room_message", code, text: "Double it?" });
  await engine.roomAction(guest, { type: "propose_stake", code, stake: "20000000", revision: 0 });
  assert.equal(room.code, code);
  assert.equal(room.expiresAt, expiresAt);
  assert.equal(room.round, 2);
  assert.equal(room.phase, "ready");
  assert.equal(room.ticket, null);
  assert.deepEqual(room.funded, [false, false]);
  assert.equal(room.chat[0].text, "Double it?");
  assert.equal(room.pastStakes[0].ticket.matchId, firstTicket.matchId);
  const archived = journal.load().find(item => item.code === code).pastStakes[0];
  assert.equal(archived.ticket.stake, "10000000");
  assert.equal(archived.winner, 0);
  assert.equal(latest.endedAt, undefined);
  engine.confirmReady(host, code, 1);
  await engine.roomAction(guest, { type: "propose_stake", code, stake: "30000000", revision: 1 });
  assert.deepEqual(room.ready, [false, false]);
  assert.throws(() => engine.confirmReady(host, code, 1), /stake changed/);
  engine.confirmReady(host, code, 2);
  assert.equal(room.ticket, null);
  engine.confirmReady(guest, code, 2);
  assert.equal(room.ticket.stake, "30000000");
  assert.notEqual(room.ticket.matchId, firstTicket.matchId);
  assert.equal(room.pastStakes.length, 1);
  chain.account = escrow(room.ticket, 1);
  await engine.checkFunding(host);
  advance(3.1);
  engine.finish(room, 1, "score");
  assert.ok(latest.endedAt > firstEndedAt);
  await engine.settle(room);
  assert.deepEqual(latest.roomNetLamports, ["-20800000", "17600000"]);
  const restored = new MatchEngine(chain, journal, engine.now);
  restored.attach(guest, { ...peers.get(guest), send: capture });
  assert.deepEqual(latest.roomNetLamports, ["-20800000", "17600000"]);
  assert.equal(latest.endedAt, room.endedAt);
});

test("online draws enter golden goal and the next goal wins", async (t) => {
  const { engine, host, guest, advance } = setup(t);
  const room = await engine.create(host, "0", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room); advance(3.1);
  assert.equal(room.phase, "playing");
  assert.equal(room.initial.seconds, 90);
  room.game.seconds = 0.001; advance(0.02);
  assert.equal(room.overtime, true); assert.equal(room.phase, "playing");
  room.game.ball.x = WIDTH - GOAL_LINE + BALL_RADIUS - 2;
  room.game.ball.y = FLOOR - BALL_RADIUS; room.game.ball.vx = 500;
  advance(0.02);
  assert.equal(room.phase, "finished"); assert.equal(room.winner, 0); assert.equal(room.reason, "golden-goal");
  assert.equal(engine.journal.goals(host), "1");
});

test("a last-second equalizer resets the kickoff and the guest can win a SOL golden goal", async t => {
  const { engine, chain, host, guest, advance } = setup(t);
  const room = await engine.create(host, "100000000", 0);
  await engine.join(guest, room.code, 1);
  confirmBoth(engine, room);
  chain.account = escrow(room.ticket, 1);
  await engine.checkFunding(host);
  advance(3.1);
  Object.assign(room.game, { phase: "goal", scorer: 0, goalDelay: 1, seconds: 0.001, score: [1, 1] });
  room.game.ball.x = WIDTH - BALL_RADIUS;

  advance(0.01);
  assert.equal(room.overtime, true);
  assert.equal(room.game.ball.x, WIDTH / 2);
  assert.deepEqual(room.game.score, [1, 1]);
  assert.equal(room.winner, null);
  Object.assign(room.game.ball, { x: GOAL_LINE - BALL_RADIUS + 2, y: FLOOR - BALL_RADIUS, vx: -500 });
  advance(0.02);
  assert.equal(room.reason, "golden-goal");
  assert.equal(room.winner, 1);
  assert.deepEqual(room.game.score, [1, 2]);
  await engine.settle(room);
  assert.equal(room.phase, "finished");
  assert.deepEqual(chain.payouts.map(payout => [payout.ticket.guest, payout.outcome]), [[guest, 1]]);
});

test("a disconnected player gets 30 seconds to reconnect before forfeiting", async (t) => {
  const { engine, host, guest, peers, advance } = setup(t);
  const room = await engine.create(host, "0", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room); advance(3.1);
  engine.detach(guest, peers.get(guest)); advance(20);
  assert.equal(room.phase, "playing");
  engine.attach(guest, peers.get(guest)); advance(12); assert.equal(room.phase, "playing");
  engine.detach(guest, peers.get(guest)); advance(30.1);
  assert.equal(room.phase, "finished"); assert.equal(room.winner, 0); assert.equal(room.reason, "disconnect");
});

test("losing both players cancels rather than awarding the pot arbitrarily", async (t) => {
  const { engine, host, guest, peers, advance } = setup(t);
  const room = await engine.create(host, "0", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room); advance(3.1);
  engine.detach(host, peers.get(host)); engine.detach(guest, peers.get(guest)); advance(30.1);
  assert.equal(room.phase, "cancelled"); assert.equal(room.winner, null);
});

test("a payout stays pending during an RPC failure and preserves its result across restart", async (t) => {
  const { engine, chain, journal, host, guest, advance } = setup(t);
  const room = await engine.create(host, "100000000", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room);
  chain.account = escrow(room.ticket, 1); await engine.checkFunding(host); advance(3.1);
  chain.failSettlement = true;
  engine.leave(guest); await engine.settle(room);
  assert.equal(room.phase, "settling"); assert.equal(chain.payouts.length, 0);
  const restored = new MatchEngine(chain, journal);
  const saved = restored.rooms.get(room.code);
  assert.equal(saved.resultHash, room.resultHash); assert.equal(saved.winner, 0);
  chain.failSettlement = false; await restored.settle(saved);
  assert.equal(saved.phase, "finished"); assert.equal(chain.payouts[0].outcome, 0);
  assert.equal(chain.payouts[0].ticket.stake, "100000000");
});

test("a finalized refund during settlement cancels the room instead of claiming a payout", async (t) => {
  const { engine, chain, host, guest, advance } = setup(t);
  const room = await engine.create(host, "100000000", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room);
  chain.account = escrow(room.ticket, 1); await engine.checkFunding(host); advance(3.1);
  engine.leave(guest); chain.failSettlement = true; chain.account = escrow(room.ticket, 4);
  await engine.settle(room);
  assert.equal(room.phase, "cancelled"); assert.equal(room.winner, null); assert.equal(chain.payouts.length, 0);
});

test("stale control packets cannot overwrite newer input or impersonate an opponent", async (t) => {
  const { engine, host, guest, advance } = setup(t);
  const room = await engine.create(host, "0", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room); advance(3.1);
  const right = { left: false, right: true, jump: false, shoot: false };
  engine.input(host, 2, right); engine.input(host, 1, { ...right, right: false, left: true });
  assert.deepEqual(room.inputs[0], right); assert.equal(room.inputs[1].right, false);
  advance(0.4); assert.equal(room.inputs[0].right, false);
});

test("the client rejects mismatched stake and payout identities before signing", () => {
  const ticket = { code: "ABCDEF123456", matchId: "01".repeat(32), host: address(), guest: address(), referee: address(), programId: address(), cluster: "devnet", stake: "100", depositDeadline: 1000, settleDeadline: 2000 };
  const account = escrow(ticket, 0);
  assert.doesNotThrow(() => assertEscrowMatches(account, ticket));
  assert.throws(() => assertEscrowMatches({ ...account, stake: 101n }, ticket));
  assert.throws(() => assertEscrowMatches({ ...account, guest: address() }, ticket));
  assert.throws(() => escrowInstruction("create", ticket, ticket.guest));
  assert.throws(() => escrowInstruction("fund", ticket, ticket.host));
  assert.throws(() => escrowInstruction("settle", ticket, ticket.host, 0));
  for (const [action, name] of Object.entries({ create: "create_match", fund: "fund_match", start: "start_match", settle: "settle_match", cancel: "cancel_match", expire: "expire_match", close: "close_receipt" })) {
    assert.deepEqual(DISCRIMINATORS[action], [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)]);
  }
});

test("only the winner can request a claim and a fabricated receipt never finishes the wager", async (t) => {
  const { engine, chain, host, guest } = setup(t);
  const room = await engine.create(host, "100000000", 0); await engine.join(guest, room.code, 1); confirmBoth(engine, room);
  chain.account = escrow(room.ticket, 1); await engine.checkFunding(host);
  chain.failSettlement = true;
  engine.finish(room, 0, "score");
  const requests = [];
  chain.prepareSettlement = async (ticket, payer, outcome, hash, requestId) => {
    requests.push({ payer, outcome, hash }); return { requestId, matchId: ticket.matchId };
  };
  // An expired/revoked declaration blocks new wagers, never an earned payout.
  chain.eligible = async () => false;
  await assert.rejects(() => engine.prepareWalletOperation(host, "deposit", "expired"));
  await assert.rejects(() => engine.prepareWalletOperation(guest, "settlement", "loser"));
  assert.equal(requests.length, 0);
  const offer = await engine.prepareWalletOperation(host, "settlement", "winner");
  assert.equal(offer.matchId, room.ticket.matchId);
  assert.deepEqual(requests[0], { payer: host, outcome: 0, hash: room.resultHash });
  chain.confirmSettlement = async () => false;
  await assert.rejects(() => engine.recordSettlement(host, room.ticket.matchId, "invented"));
  assert.equal(room.phase, "settling"); assert.equal(room.settlementSignature, null);
  chain.confirmSettlement = async (_ticket, payer, outcome, hash) => payer === host && outcome === 0 && hash === room.resultHash;
  await engine.recordSettlement(host, room.ticket.matchId, "verified-ledger-receipt");
  assert.equal(room.phase, "finished"); assert.equal(room.settlementSignature, "verified-ledger-receipt");
});
