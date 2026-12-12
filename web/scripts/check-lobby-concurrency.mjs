// Anonymous public sockets only. Never signs messages or submits transactions.
import assert from "node:assert/strict";
import { WebSocket } from "ws";

const origin = "https://criptolaunch.vercel.app";
const sockets = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let unexpectedCloses = 0;
let heartbeat;
try {
  heartbeat = setInterval(() => {
    for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type:"ping",sentAt:Date.now()}));
  }, 4000);
  await Promise.all(Array.from({length: 6}, () => new Promise((resolve, reject) => {
    const socket = new WebSocket("wss://criptolaunch.vercel.app/api/online/socket", {origin});
    sockets.push(socket);
    const timer = setTimeout(() => reject(new Error("Public lobby connection timed out")), 20000);
    socket.on("error", reject);
    socket.on("close", () => { unexpectedCloses++; });
    socket.on("message", raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "lobby") { clearTimeout(timer); resolve(); }
    });
  })));
  for (let sample = 0; sample < 10; sample++) {
    const response = await fetch(`${origin}/api/online/health`);
    const health = await response.json();
    assert.equal(response.status, 200, `Health sample ${sample}: ${JSON.stringify(health)}`);
    assert.equal(health.online, true);
    assert.equal(health.wagers, true);
    assert.equal(unexpectedCloses, 0, "Public sockets must remain connected");
    await delay(3000);
  }
  console.log("PASS: six simultaneous anonymous visitors keep their lobby connections; ten health samples remain online with wagers enabled; no signatures or transfers");
} finally {
  clearInterval(heartbeat);
  for (const socket of sockets) socket.terminate();
}
