import { performance } from "node:perf_hooks";
import WebSocket from "ws";

const endpoint = process.env.MAINNET_MATCH_SERVER_URL || "wss://football-heads-matches.onrender.com/socket";
const origin = "https://criptolaunch.vercel.app";
const sampleCount = 20;
const intervalMs = 1000;
const startedAt = performance.now();
const pending = new Map();
const samples = [];
const socket = new WebSocket(endpoint, { headers: { Origin: origin } });
let verifiedMainnet = false;
let helloMs = null;
let finished = false;
let timeout;

function finish(error) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  if (error) {
    console.error(JSON.stringify({ error, transactionSent: false }));
    socket.terminate();
    process.exitCode = 1;
    return;
  }
  samples.sort((a, b) => a - b);
  const percentile = (fraction) => samples[Math.min(samples.length - 1, Math.floor((samples.length - 1) * fraction))];
  console.log(JSON.stringify({
    network: "mainnet-beta",
    server: endpoint,
    helloMs: Number(helloMs.toFixed(1)),
    samples: samples.length,
    minMs: Number(samples[0].toFixed(1)),
    medianMs: Number(percentile(0.5).toFixed(1)),
    p95Ms: Number(percentile(0.95).toFixed(1)),
    maxMs: Number(samples.at(-1).toFixed(1)),
    transactionSent: false,
  }, null, 2));
  socket.close();
}

timeout = setTimeout(() => finish("Timed out waiting for the production match server."), 90_000);
socket.on("error", (error) => finish(`WebSocket error: ${error.message}`));
socket.on("message", (data) => {
  let message;
  try { message = JSON.parse(data.toString()); } catch { return; }
  if (message.type === "hello") {
    if (message.config?.cluster !== "mainnet-beta" || message.config?.mainnet !== true) {
      finish("The server did not identify itself as mainnet-beta; no measurements were taken.");
      return;
    }
    if (verifiedMainnet) return;
    verifiedMainnet = true;
    helloMs = performance.now() - startedAt;
    let sent = 0;
    const sendPing = () => {
      if (finished || sent >= sampleCount) return;
      const sentAt = performance.now();
      pending.set(sentAt, sentAt);
      socket.send(JSON.stringify({ type: "ping", sentAt }));
      sent++;
      if (sent < sampleCount) setTimeout(sendPing, intervalMs);
    };
    sendPing();
    return;
  }
  if (message.type === "pong" && verifiedMainnet && pending.has(message.sentAt)) {
    samples.push(performance.now() - message.sentAt);
    pending.delete(message.sentAt);
    if (samples.length === sampleCount) finish();
  }
});
