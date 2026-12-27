// Run with the local web app and a headless Chrome CDP endpoint.
import assert from "node:assert/strict";

const url = process.env.SOCCER_CHECK_URL || "http://127.0.0.1:3107";
const debugging = process.env.SOCCER_CHECK_CDP || "http://127.0.0.1:9227";
const target = await (await fetch(`${debugging}/json/new?about:blank`, { method: "PUT" })).json();
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let sequence = 0;
const requests = new Map();
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  const pending = requests.get(message.id);
  if (pending) { requests.delete(message.id); pending(message); }
};
const send = (method, params = {}) => new Promise(resolve => {
  const id = ++sequence;
  requests.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true });
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.text);
  return reply.result.result.value;
};
const waitFor = async expression => {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await evaluate(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`Page condition failed: ${expression}`);
};

try {
  await send("Page.enable");
  await send("Page.navigate", { url });
  await waitFor("!!document.querySelector('.portal-menu-stars canvas') && Object.keys(document.querySelector('.portal-menu-stars')).some(key => key.startsWith('__reactProps'))");
  assert.equal(await evaluate("document.querySelector('.portal-stars-portrait').getBoundingClientRect().height > 100"), true);
  assert.equal(await evaluate("document.querySelector('.portal-menu-stars canvas').getContext('2d').getImageData(55, 30, 1, 1).data[3] > 0"), true);
  await evaluate("document.querySelector('dialog[open]')?.close(); document.querySelector('.portal-menu-stars').click()");
  await waitFor("!!document.querySelector('.team-roster-dialog[open] [data-team=\"Memecoin Stars\"]')");
  assert.equal(await evaluate("document.querySelector('.team-roster-dialog[open] h2').textContent"), "Choose the character club");
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.team-roster-dialog[open] [data-team]')].slice(0, 2).map(button => button.dataset.team)"), ["Memecoin Stars", "Custom team"]);
  await evaluate("document.querySelector('.team-roster-dialog[open] [data-team=\"Memecoin Stars\"]').click()");
  await waitFor("document.querySelectorAll('.team-roster-dialog[open] .memecoin-character').length === 6");
  assert.equal(await evaluate("document.querySelector('.team-roster-dialog[open] .memecoin-featured .memecoin-award').textContent"), "Coin of the Year");
  assert.equal(await evaluate("document.querySelector('.team-roster-dialog[open] .memecoin-featured .memecoin-ticker').textContent"), "$TripleT");
  assert.equal(await evaluate("[...document.querySelectorAll('.team-roster-dialog[open] .memecoin-character')].some(card => card.querySelector('.memecoin-ticker')?.textContent === '$TRUMP' && card.querySelector('.team-roster-card-name')?.textContent === 'Official Trump')"), true);
  await evaluate("document.querySelector('.team-roster-dialog[open] .memecoin-featured').click()");
  await waitFor("!document.querySelector('.team-roster-dialog[open]')");
  await evaluate("document.querySelector('.portal-menu-primary').click()");
  await waitFor("[...document.querySelectorAll('.team-pick-trigger strong')].some(element => element.textContent === 'Triple T')");
  await evaluate("document.querySelector('.team-pick-trigger:not(.portal-menu-tile)').click()");
  await waitFor("!!document.querySelector('.team-roster-dialog[open] [data-team=\"Memecoin Stars\"]')");
  await evaluate("document.querySelector('.team-roster-dialog[open] [data-team=\"Memecoin Stars\"]').click()");
  await waitFor("document.querySelectorAll('.team-roster-dialog[open] .memecoin-character').length === 6");
  await evaluate("[...document.querySelectorAll('.team-roster-dialog[open] .memecoin-character')].find(card => card.querySelector('.memecoin-ticker')?.textContent === '$TRUMP').click()");
  await waitFor("[...document.querySelectorAll('.team-pick-trigger strong')].some(element => element.textContent === 'Official Trump')");
  console.log("PASS: Triple T tile, general club list, both mascot skins, award and game setup");
} finally {
  socket.close();
  await fetch(`${debugging}/json/close/${target.id}`);
}
