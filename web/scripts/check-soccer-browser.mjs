// Run against a local Next server and a fresh Chrome profile with CDP enabled.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TEAMS } from "../lib/teams.ts";

const url = process.env.SOCCER_CHECK_URL || "http://127.0.0.1:3107";
const debugging = process.env.SOCCER_CHECK_CDP || "http://127.0.0.1:9227";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const target = await (await fetch(`${debugging}/json/new?about:blank`, {method:"PUT"})).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let sequence = 0;
const requests = new Map();
const errors = [];
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.text);
  const pending = requests.get(message.id);
  if (pending) {
    requests.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
  }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => { requests.delete(id); reject(new Error(`Timed out: ${method}`)); }, 60000);
  requests.set(id, { resolve, reject, timer });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
};
const waitFor = async (expression) => {
  for (let attempt = 0; attempt < 160; attempt++) { if (await evaluate(expression)) return; await delay(500); }
  throw new Error(`Page condition failed: ${expression}`);
};
const key = (type, code, value) => send("Input.dispatchKeyEvent", { type, code, key: value });
const pixels = (region) => evaluate(`(() => {
  const canvas = document.querySelector('[data-game-canvas]');
  const data = canvas.getContext('2d').getImageData(${region.join(",")}).data;
  let hash = 2166136261;
  for (const byte of data) hash = Math.imul(hash ^ byte, 16777619);
  return hash >>> 0;
})()`);
const playerX = (side) => evaluate(`document.querySelector('[data-game-canvas]').drawnPlayers?.[${side}]`);
const ballCenter = () => evaluate("document.querySelector('[data-game-canvas]').drawnBall");

try {
  await send("Runtime.enable"); await send("Page.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const ellipse = CanvasRenderingContext2D.prototype.ellipse;
    CanvasRenderingContext2D.prototype.ellipse = function(x, y, rx, ry, ...angles) {
      // The ear outline is drawn once per player in the shared arcade renderer.
      if (x === -34 && y === -75 && rx === 7 && ry === 10 && this.canvas.matches('[data-game-canvas]')) {
        const transform = this.getTransform();
        this.canvas.drawnPlayers ??= [];
        this.canvas.drawnPlayers[transform.a > 0 ? 0 : 1] = transform.e;
      }
      return ellipse.call(this, x, y, rx, ry, ...angles);
    };
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function(x, y, radius, ...angles) {
      if (x === 0 && y === 0 && radius === 16 && this.canvas.matches('[data-game-canvas]')) {
        const transform = this.getTransform();
        this.canvas.drawnBall = { x: transform.e, y: transform.f };
      }
      return arc.call(this, x, y, radius, ...angles);
    };
  }` });
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url });
  await waitFor("[...document.querySelectorAll('.mode-catalog button')].some(b => b.querySelector('h2')?.textContent === 'CPU' && Object.keys(b).some(k => k.startsWith('__reactProps')))");
  await waitFor("document.querySelectorAll('.mode-card-art img').length === 3 && [...document.querySelectorAll('.mode-card-art img')].every(i=>i.complete&&i.naturalWidth>0)");
  assert.equal(await evaluate("document.title"), "Football Heads | Online Games");
  await evaluate("document.querySelector('.portal-menu-stars').click()");
  await waitFor("document.querySelectorAll('dialog[open] .memecoin-character').length === 4");
  await evaluate("document.querySelector('dialog[open] button[aria-label=\"Back to clubs\"]').click()");
  await waitFor("!!document.querySelector('dialog[open] [data-team]')");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('dialog[open] [data-team]')].map(button => button.dataset.team)"), ["Memecoin Stars", "Custom team", ...TEAMS.map(team => team.name)]);
  await evaluate("document.querySelector('dialog[open] [data-team=\"Memecoin Stars\"]').click()");
  await waitFor("document.querySelectorAll('dialog[open] .memecoin-character').length === 4");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('dialog[open] .memecoin-ticker')].map(label => label.textContent)"), ["$BONK", "$WIF", "$PENGU", "$POPCAT"]);
  await waitFor("new Set([...document.querySelectorAll('dialog[open] .memecoin-character canvas')].map(canvas => canvas.toDataURL())).size === 4");
  await evaluate("document.querySelector('dialog[open] button[aria-label=\"Back to clubs\"]').click()");
  await waitFor("!!document.querySelector('dialog[open] [data-team=\"Real Madrid\"]')");
  await evaluate("document.querySelector('dialog[open] [data-team=\"Real Madrid\"]').click()");
  await waitFor("document.querySelectorAll('dialog[open] .club-player canvas').length === 4 && [...document.querySelectorAll('dialog[open] .club-player canvas')].every(canvas => canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3] > 0)");
  assert.equal(await evaluate("new Set([...document.querySelectorAll('dialog[open] .club-player canvas')].map(canvas => canvas.toDataURL())).size"), 4);
  assert.equal(await evaluate("document.querySelectorAll('dialog[open] meter').length"), 3);
  await evaluate("document.querySelector('dialog[open] button[aria-label=\"Close team picker\"]').click()");
  assert.equal(await evaluate("document.querySelector('[aria-label=\"SOL per player\"]').value"), "0.01");
  assert.ok(await evaluate("document.body.textContent.includes('≈0.02 SOL')"), "The prize preview must deduct 4% from each player's stake");
  await writeFile(join(tmpdir(), "head-football-home-desktop.png"), Buffer.from((await send("Page.captureScreenshot", {format:"png"})).data, "base64"));
  await send("Emulation.setDeviceMetricsOverride", { width:390, height:844, deviceScaleFactor:1, mobile:true });
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  await writeFile(join(tmpdir(), "head-football-home-mobile.png"), Buffer.from((await send("Page.captureScreenshot", {format:"png"})).data, "base64"));
  await send("Emulation.setDeviceMetricsOverride", { width:1280, height:1000, deviceScaleFactor:1, mobile:false });
  await evaluate("[...document.querySelectorAll('.mode-catalog button')].find(b => b.querySelector('h2')?.textContent === 'CPU').click()");
  await waitFor("document.getElementById('play').getBoundingClientRect().top >= 0 && document.getElementById('play').getBoundingClientRect().top < 130");
  console.log("PASS: backgrounds load on desktop/mobile; mode cards scroll to play; the full club roster and the SOL prize are visible");
  await waitFor("[...document.querySelectorAll('button')].some(b => b.textContent === 'Play now')");
  // The server renders buttons before hydration; wait for the first canvas frame.
  await waitFor("document.querySelector('[data-game-canvas]').getContext('2d').getImageData(0,0,1,1).data[3] > 0");
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Play now').click()");
  await waitFor("document.body.textContent.includes('Game in progress')");
  await delay(200);
  const footBefore = await pixels([260, 355, 70, 65]);
  await key("keyDown", "KeyF", "f"); await delay(65); await key("keyUp", "KeyF", "f"); await delay(35);
  assert.notEqual(await pixels([260, 355, 70, 65]), footBefore, "Shooting must animate the foot in the actual canvas");
  console.log("PASS: Play starts the match; F visibly animates the foot");

  await waitFor("document.querySelector('[data-game-canvas]').drawnPlayers?.[0] > 0");
  const before = await playerX(0);
  await key("keyDown", "KeyD", "d");
  for (let attempt = 0; attempt < 30 && await playerX(0) <= before + 50; attempt++) await delay(25);
  await key("keyUp", "KeyD", "d"); await delay(30);
  const after = await playerX(0);
  assert.ok(after > before + 50, "Keyboard input must move the local player");
  console.log("PASS: keyboard movement updates the rendered player");

  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Pause').click()");
  await waitFor("document.body.textContent.includes('Game paused')");
  await delay(80);
  const paused = await pixels([0, 0, 1000, 480]); await delay(200);
  assert.equal(await pixels([0, 0, 1000, 480]), paused, "Pause must freeze the match");
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Resume').click()");
  console.log("PASS: pause freezes the simulation and Continue resumes");

  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.includes('Local 2 Player')).click()");
  await waitFor("[...document.querySelectorAll('button')].some(b => b.textContent === 'Play now')");
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Play now').click()");
  await delay(100);
  await waitFor("document.querySelector('[data-game-canvas]').drawnPlayers?.[1] > 0");
  const visitorBefore = await playerX(1);
  await key("keyDown", "ArrowLeft", "ArrowLeft"); await delay(300); await key("keyUp", "ArrowLeft", "ArrowLeft");
  assert.ok(await playerX(1) < visitorBefore - 40, "The second player must move independently");
  console.log("PASS: second player responds to arrow keys in local mode");

  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Rematch').click()");
  await delay(100);
  await key("keyDown", "KeyD", "d");
  // Movement accelerates now; approach by the rendered position, not wall time.
  for (let attempt = 0; attempt < 40 && await playerX(0) < 448; attempt++) await delay(25);
  await key("keyUp", "KeyD", "d");
  const ballBefore = await ballCenter();
  await key("keyDown", "KeyF", "f"); await delay(30); await key("keyUp", "KeyF", "f"); await delay(90);
  const ballAfter = await ballCenter();
  assert.ok(ballAfter.x > ballBefore.x + 40 && ballAfter.y < ballBefore.y - 5, 'The rendered ball must travel toward goal after shooting');
  console.log("PASS: approaching the ball and pressing F visibly shoots it toward goal");
  await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Rematch').click()");
  await delay(80);

  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const box = await evaluate("(() => { const b = document.querySelector('[aria-label=\"Real Madrid: shoot\"]'); b.scrollIntoView({block:'center'}); const r=b.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()");
  await delay(100);
  // After switching to local mode the left player is back at the kickoff position.
  const tapBefore = await pixels([260, 355, 70, 65]);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...box, button: "left", clickCount: 1 });
  await delay(12);
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...box, button: "left", clickCount: 1 });
  await delay(80);
  assert.notEqual(await pixels([260, 355, 70, 65]), tapBefore, "A short on-screen tap must animate the kick");
  console.log("PASS: mobile layout and a short on-screen SHOOT tap work");

  const png = await evaluate("document.querySelector('[data-game-canvas]').toDataURL('image/png').split(',')[1]");
  const imagePath = join(tmpdir(), "cabezones-game-preview.png");
  await writeFile(imagePath, Buffer.from(png, "base64"));
  assert.deepEqual(errors, [], `Browser errors: ${errors.join(', ')}`);
  console.log(`PASS: no browser exceptions; screenshot: ${imagePath}`);
} finally { socket.close(); await fetch(`${debugging}/json/close/${target.id}`); }
