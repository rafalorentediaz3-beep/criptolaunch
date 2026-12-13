import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { once } from "node:events";
import { Keypair } from "@solana/web3.js";
import { createSignInMessage } from "@solana/wallet-standard-util";
import { WebSocket } from "ws";
import { startMatchServer } from "./index.ts";
import { MatchJournal } from "./journal.ts";
import { createMatchDelivery } from "./match-transport.ts";
import { fakeChain } from "./engine.test.mjs";
import { DECLARATION_VERSION } from "../lib/online/eligibility.ts";

const origin = "http://127.0.0.1:3107";
test("local frames bypass PostgreSQL but cannot overtake a pending room transition", async () => {
  const calls = [];
  let release;
  const saved = new Promise(resolve => { release = resolve; });
  const local = {
    hasPeer: peer => ["a", "b"].includes(peer),
    deliver(packet, snapshot) {
      if (!this.hasPeer(packet.peer)) return false;
      calls.push([packet.peer, snapshot ? "frame" : "event"]);
      return true;
    },
  };
  const delivery = createMatchDelivery(local, () => saved,
    async packet => { calls.push([packet.peer, "relay"]); },
    () => { calls.push(["failure"]); });

  delivery.send({ peer: "a" });
  delivery.send({ peer: "a" }, true);
  delivery.send({ peer: "b" }, true);
  delivery.send({ peer: "remote" }, true);
  assert.deepEqual(calls, [["b", "frame"]]);
  release();
  await delivery.drain();
  delivery.send({ peer: "a" }, true);
  assert.deepEqual(calls, [["b", "frame"], ["a", "event"], ["remote", "relay"], ["a", "frame"]]);
});

function receive(socket, type, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off("message", handler); reject(new Error(`Missing message: ${type}`)); }, 5000);
    const handler = (data) => { const message = JSON.parse(data.toString()); if (message.type === type && predicate(message)) { clearTimeout(timer); socket.off("message", handler); resolve(message); } };
    socket.on("message", handler);
  });
}
async function connect(url, wallet, token, confirmAdult = true) {
  const socket = new WebSocket(url, { origin });
  await once(socket, "open");
  const address = wallet.publicKey.toBase58();
  const authenticated = receive(socket, "authenticated");
  if (token) socket.send(JSON.stringify({ type: "resume", address, token }));
  else {
    const challenge = receive(socket, "challenge"); socket.send(JSON.stringify({ type: "challenge", address }));
    const { input } = await challenge;
    const bytes = createSignInMessage(input);
    const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(wallet.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
    socket.send(JSON.stringify({ type: "authenticate", address, signedMessage: [...bytes], signature: [...sign(null, bytes, key)] }));
  }
  const session = await authenticated;
  if (confirmAdult && !session.eligibility) {
    const saved = receive(socket,"eligibility");
    socket.send(JSON.stringify({type:"eligibility",adult:true,country:"",version:DECLARATION_VERSION}));
    session.eligibility = (await saved).declaration;
  }
  return { socket, ...session };
}

test("all online rooms require an adult declaration, including free creation and joining; resume retains it and withdrawal blocks new entry", async t => {
  const app = await startMatchServer({env:{PORT:"0",HOST:"127.0.0.1",ALLOWED_ORIGINS:origin},chain:fakeChain(),journal:new MatchJournal(":memory:")});
  const url = `ws://127.0.0.1:${app.server.address().port}`;
  const sockets=[]; t.after(async()=>{sockets.forEach(socket=>socket.terminate());await app.close();});
  const host=await connect(url,Keypair.generate());sockets.push(host.socket);
  const waiting=receive(host.socket,"room");host.socket.send(JSON.stringify({type:"create",stake:"0",team:0}));
  const code=(await waiting).room.code;
  const key=Keypair.generate(), guest=await connect(url,key,undefined,false);sockets.push(guest.socket);
  for(const request of [{type:"create",stake:"0",team:1},{type:"join",code,team:1},{type:"create",stake:"10000000",team:1}]) {
    const denied=receive(guest.socket,"error");guest.socket.send(JSON.stringify(request));
    assert.match((await denied).message,/18 or older/);
  }
  assert.equal(app.engine.rooms.size,1);assert.equal(app.engine.rooms.get(code).guest,null);
  const saved=receive(guest.socket,"eligibility");guest.socket.send(JSON.stringify({type:"eligibility",adult:true,country:"",version:DECLARATION_VERSION}));
  assert.equal((await saved).declaration.adult,true);
  guest.socket.close();await once(guest.socket,"close");
  const resumed=await connect(url,key,guest.token,false);sockets.push(resumed.socket);assert.equal(resumed.eligibility.adult,true);
  const joined=receive(resumed.socket,"room");resumed.socket.send(JSON.stringify({type:"join",code,team:1}));assert.equal((await joined).room.guest,key.publicKey.toBase58());
  const revoked=receive(resumed.socket,"eligibility");resumed.socket.send(JSON.stringify({type:"eligibility",adult:false,country:"",version:DECLARATION_VERSION}));assert.equal((await revoked).declaration,null);
  const denied=receive(resumed.socket,"error");resumed.socket.send(JSON.stringify({type:"create",stake:"0",team:1}));assert.match((await denied).message,/18 or older/);
});

test("standalone SOL rooms use declarations bound to the active wallet session", async t => {
  const chain = fakeChain();
  chain.config.eligibilityMode = "declaration";
  chain.eligible = () => { throw new Error("The declaration must come from the local session."); };
  const app = await startMatchServer({ env: { PORT: "0", HOST: "127.0.0.1", ALLOWED_ORIGINS: origin }, chain, journal: new MatchJournal(":memory:") });
  const sockets = [];
  t.after(async () => { sockets.forEach(socket => socket.terminate()); await app.close(); });
  const url = `ws://127.0.0.1:${app.server.address().port}`;
  const host = await connect(url, Keypair.generate()); sockets.push(host.socket);
  const guest = await connect(url, Keypair.generate()); sockets.push(guest.socket);
  assert.equal(await app.engine.chain.eligible(host.address, "http://127.0.0.1:3000"), false);

  const waiting = receive(host.socket, "room");
  host.socket.send(JSON.stringify({ type: "create", team: 0, stake: "10000000" }));
  const { room } = await waiting;
  const joined = receive(guest.socket, "room", message => message.room.phase === "ready");
  guest.socket.send(JSON.stringify({ type: "join", code: room.code, team: 1 }));
  assert.equal((await joined).room.guest, guest.address);

  const revoked = receive(guest.socket, "eligibility");
  guest.socket.send(JSON.stringify({ type: "eligibility", adult: false, country: "", version: DECLARATION_VERSION }));
  assert.equal((await revoked).declaration, null);
  assert.equal(await app.engine.chain.eligible(guest.address, origin), false);
});

test("two authenticated sockets share one authoritative match and can reconnect", async (t) => {
  const app = await startMatchServer({ env: { PORT: "0", HOST: "127.0.0.1", ALLOWED_ORIGINS: origin }, journal: new MatchJournal(":memory:") });
  const sockets = [];
  t.after(async () => { for (const socket of sockets) socket.terminate(); await app.close(); });
  const url = `ws://127.0.0.1:${app.server.address().port}`;
  const a = Keypair.generate(), b = Keypair.generate();
  const first = await connect(url, a), second = await connect(url, b); sockets.push(first.socket, second.socket);
  const waiting = receive(first.socket, "room"); first.socket.send(JSON.stringify({ type: "create", stake: "0", team: 0 }));
  const code = (await waiting).room.code;
  const sameTeamDenied = receive(second.socket, "error");
  second.socket.send(JSON.stringify({ type: "join", code, team: 0 }));
  assert.match((await sameTeamDenied).message, /different team/);
  assert.equal(app.engine.rooms.get(code).phase, "waiting");
  assert.equal(app.engine.rooms.get(code).guest, null);
  const joined = receive(second.socket, "room"); second.socket.send(JSON.stringify({ type: "join", code, team: 1 }));
  const joinedMessage = await joined;
  assert.equal(joinedMessage.side, 1); assert.equal(joinedMessage.room.phase, "ready");
  const hostReady = receive(first.socket, "room");
  first.socket.send(JSON.stringify({ type: "ready", code }));
  assert.deepEqual((await hostReady).room.ready, [true, false]);
  const countdown = receive(second.socket, "room", message => message.room.phase === "countdown");
  second.socket.send(JSON.stringify({ type: "ready", code }));
  assert.equal((await countdown).room.phase, "countdown");
  const rejected = receive(second.socket, "error"); second.socket.send(JSON.stringify({ type: "result", winner: 1, score: [0, 999] }));
  await rejected; assert.deepEqual(app.engine.rooms.get(code).game.score, [0, 0]);
  first.socket.close(); await once(first.socket, "close");
  const resumed = await connect(url, a, first.token); sockets.push(resumed.socket);
  assert.equal(resumed.address, a.publicKey.toBase58());
  assert.equal(app.engine.rooms.get(code).connected[0], true);
  const unsupported = receive(resumed.socket, "error");
  resumed.socket.send(JSON.stringify({ type: "create", stake: "1", team: 0 })); await unsupported;
});

test("room chat stays between the two players and survives a reconnect", async t => {
  const app = await startMatchServer({ env: { PORT: "0", HOST: "127.0.0.1", ALLOWED_ORIGINS: origin }, journal: new MatchJournal(":memory:") });
  const sockets = [];
  t.after(async () => { for (const socket of sockets) socket.terminate(); await app.close(); });
  const url = `ws://127.0.0.1:${app.server.address().port}`;
  const host = await connect(url, Keypair.generate()); sockets.push(host.socket);
  const guestWallet = Keypair.generate();
  const guest = await connect(url, guestWallet); sockets.push(guest.socket);
  const outsider = await connect(url, Keypair.generate()); sockets.push(outsider.socket);
  const waiting = receive(host.socket, "room");
  host.socket.send(JSON.stringify({ type: "create", stake: "0", team: 0 }));
  const { code } = (await waiting).room;
  const ready = receive(guest.socket, "room", message => message.room.phase === "ready");
  guest.socket.send(JSON.stringify({ type: "join", code, team: 1 }));
  await ready;
  const seenByOutsider = [];
  outsider.socket.on("message", raw => { if (JSON.parse(raw).type === "room_chat") seenByOutsider.push(raw); });
  const denied = receive(outsider.socket, "error");
  outsider.socket.send(JSON.stringify({ type: "room_message", code, text: "Can I enter?" }));
  assert.match((await denied).message, /no longer open/);
  const delivered = receive(guest.socket, "room_chat");
  host.socket.send(JSON.stringify({ type: "room_message", code, text: "Two games? <b>Free first.</b>", side: 1 }));
  const chat = await delivered;
  assert.equal(chat.messages[0].side, 0);
  assert.equal(chat.messages[0].text, "Two games? <b>Free first.</b>");
  guest.socket.close(); await once(guest.socket, "close");
  const resumed = new WebSocket(url, { origin }); sockets.push(resumed);
  await once(resumed, "open");
  const history = receive(resumed, "room_chat");
  resumed.send(JSON.stringify({ type: "resume", address: guest.address, token: guest.token }));
  assert.deepEqual(await history, chat);
  assert.deepEqual(seenByOutsider, []);
});

test("untrusted origins and unsigned room creation are rejected", async (t) => {
  const app = await startMatchServer({ env: { PORT: "0", HOST: "127.0.0.1", ALLOWED_ORIGINS: origin }, journal: new MatchJournal(":memory:") });
  const url = `ws://127.0.0.1:${app.server.address().port}`;
  const attacker = new WebSocket(url, { origin: "https://other.example" });
  attacker.on("error", () => {});
  const denied = await new Promise((resolve) => attacker.on("unexpected-response", (_, response) => { resolve(response.statusCode); response.resume(); attacker.terminate(); }));
  assert.equal(denied, 403);
  const unsigned = new WebSocket(url, { origin });
  t.after(async () => { unsigned.terminate(); attacker.terminate(); await app.close(); });
  await once(unsigned, "open"); const error = receive(unsigned, "error");
  unsigned.send(JSON.stringify({ type: "create", stake: "0", team: 0 })); await error;
  assert.equal(app.engine.rooms.size, 0);
});

test("visitors without a wallet receive live public rooms and cannot alter the equal wager", async (t) => {
  const app = await startMatchServer({ env: { PORT: "0", HOST: "127.0.0.1", ALLOWED_ORIGINS: origin }, chain: fakeChain(), journal: new MatchJournal(":memory:") });
  const url = `ws://127.0.0.1:${app.server.address().port}`;
  const observer = new WebSocket(url, { origin }), sockets = [observer];
  t.after(async () => { for (const socket of sockets) socket.terminate(); await app.close(); });
  const initial = receive(observer, "lobby"); await once(observer, "open");
  assert.deepEqual((await initial).rooms, []);
  const pong = receive(observer, "pong"); observer.send(JSON.stringify({ type: "ping", sentAt: 123 }));
  assert.equal((await pong).sentAt, 123);
  const denied = receive(observer, "error"); observer.send(JSON.stringify({ type: "create", stake: "123456789", team: 0 })); await denied;
  assert.equal(app.engine.rooms.size, 0);
  const host = await connect(url, Keypair.generate()); sockets.push(host.socket);
  const visible = receive(observer, "lobby", message => message.rooms.length === 1); host.socket.send(JSON.stringify({ type: "create", stake: "123456789", team: 0 }));
  const listing = (await visible).rooms[0];
  assert.equal(listing.stake, "123456789");
  assert.deepEqual(Object.keys(listing).sort(), ["code", "host", "stake", "team"]);
  const guest = await connect(url, Keypair.generate()); sockets.push(guest.socket);
  const removed = receive(observer, "lobby", message => message.rooms.length === 0), joined = receive(guest.socket, "room");
  guest.socket.send(JSON.stringify({ type: "join", code: listing.code, team: 1, stake: "1" }));
  const { room } = await joined;
  assert.equal(room.stake, "123456789"); assert.equal(room.ticket, null);
  const funding = receive(guest.socket, "room", message => message.room.phase === "funding");
  host.socket.send(JSON.stringify({ type: "ready", code: listing.code }));
  guest.socket.send(JSON.stringify({ type: "ready", code: listing.code }));
  assert.equal((await funding).room.ticket.stake, "123456789");
  assert.deepEqual((await removed).rooms, []);
});
