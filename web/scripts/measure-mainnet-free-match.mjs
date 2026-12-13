import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { createSignInMessage } from "@solana/wallet-standard-util";
import { Keypair } from "@solana/web3.js";
import WebSocket from "ws";

// Two temporary test identities, a zero-stake room, and no wallet transactions.
assert.ok(process.argv.includes("--production-free-match"), "Pass --production-free-match to create a free test room.");
const region = process.argv.includes("--europe") ? "europe" : "us-east";
const endpoint = region === "europe"
  ? "wss://football-heads-matches-eu.onrender.com/socket"
  : "wss://football-heads-matches.onrender.com/socket";
const origin = "https://criptolaunch.vercel.app";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const clients = [];

async function connect() {
  const wallet = Keypair.generate();
  const address = wallet.publicKey.toBase58();
  const socket = new WebSocket(endpoint, { origin, handshakeTimeout: 8000 });
  clients.push(socket);
  socket.on("error", () => {});
  const send = message => socket.send(JSON.stringify(message));
  function wait(type, predicate = () => true) {
    return new Promise((resolve, reject) => {
      function stop() {
        clearTimeout(timeout);
        socket.off("message", receive);
        socket.off("close", closed);
      }
      function closed() { stop(); reject(new Error("Match socket closed while waiting for " + type)); }
      function receive(raw) {
        const message = JSON.parse(String(raw));
        if (message.type === "error") { stop(); reject(new Error(message.message)); }
        else if (message.type === type && predicate(message)) { stop(); resolve({ message, at: performance.now() }); }
      }
      const timeout = setTimeout(() => { stop(); reject(new Error("Timed out waiting for " + type)); }, 9000);
      socket.on("message", receive);
      socket.once("close", closed);
    });
  }
  async function request(message, type, predicate) {
    const reply = wait(type, predicate);
    send(message);
    return (await reply).message;
  }
  const { message: hello } = await wait("hello");
  assert.equal(hello.config.cluster, "mainnet-beta");
  if (process.argv.includes("--require-wagers")) assert.equal(hello.config.wagersEnabled, true);
  const { input } = await request({ type: "challenge", address }, "challenge");
  const bytes = createSignInMessage(input);
  const key = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), wallet.secretKey.subarray(0, 32)]),
    type: "pkcs8", format: "der",
  });
  await request({ type: "authenticate", address, signedMessage: [...bytes], signature: [...sign(null, bytes, key)] }, "authenticated");
  const { declaration } = await request({ type: "eligibility", adult: true, country: "", version: "2026-11-19-v1" }, "eligibility");
  assert.ok(declaration);
  return { send, wait, request };
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    samples: sorted.length,
    medianMs: Math.round(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: Math.round(sorted[Math.ceil(sorted.length * .95) - 1]),
  };
}

let host, guest, heartbeat, code;
try {
  [host, guest] = await Promise.all([connect(), connect()]);
  heartbeat = setInterval(() => {
    for (const client of [host, guest]) client.send({ type: "ping", sentAt: performance.now() });
  }, 1000);
  const { room } = await host.request({ type: "create", team: 0, stake: "0" }, "room");
  assert.equal(room.stake, "0");
  code = room.code;
  await guest.request({ type: "join", team: 1, code }, "room", message => message.room.code === code);
  const playing = Promise.all([host, guest].map(client => client.wait("room", m => m.room.code === code && m.room.phase === "playing")));
  for (const client of [host, guest]) client.send({ type: "ready", code });
  await playing;

  const own = [], opponent = [];
  const shot = shoot => ({ left: false, right: false, jump: false, shoot });
  for (let sequence = 0; sequence < 40; sequence += 2) {
    const kicking = m => m.room.code === code && m.room.game.players[0].kickTime > 0;
    const sentAt = performance.now();
    const frames = Promise.all([host.wait("room", kicking), guest.wait("room", kicking)]);
    host.send({ type: "input", sequence, controls: shot(true) });
    const [[first, second]] = await Promise.all([frames, pause(95).then(() => {
      host.send({ type: "input", sequence: sequence + 1, controls: shot(false) });
    })]);
    own.push(first.at - sentAt);
    opponent.push(second.at - sentAt);
    await pause(470);
  }
  await host.request({ type: "leave" }, "room", m => m.room.code === code && m.room.phase === "finished");
  code = null;
  console.log(JSON.stringify({ region, stake: 0, localPlayer: summary(own), otherPlayer: summary(opponent) }));
} finally {
  clearInterval(heartbeat);
  if (code && host) {
    try { host.send({ type: "leave" }); await pause(300); } catch { /* The disconnected room also expires. */ }
  }
  for (const socket of clients) socket.close();
}
