import { test } from "node:test";
import assert from "node:assert/strict";
import { MAINNET_GENESIS, verifiedMainnetEndpoints, resilientRpcFetch, deploymentPrice, confirmDeploymentSignature } from "./deployment-network.mjs";
const noWait = async () => {};

test("only verified mainnet connections can be selected", async () => {
  const fetcher = async (url) => Response.json({ result: url.endsWith("mainnet") ? MAINNET_GENESIS : "wrong-network" });
  assert.deepEqual(await verifiedMainnetEndpoints(["https://test/mainnet", "https://test/other"], fetcher), ["https://test/mainnet"]);
  await assert.rejects(verifiedMainnetEndpoints(["https://test/other"], fetcher));
});

test("a lost transaction response retries the identical signed payload on a verified backup", async () => {
  const calls = [], body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "sendTransaction", params: ["same-signed-packet"] });
  const fetcher = async (url, init) => {
    calls.push({ url, body: init.body });
    if (calls.length === 1) throw new TypeError("fetch failed");
    return Response.json({ result: "same-signature" });
  };
  const rpc = resilientRpcFetch(["https://test/primary", "https://test/backup"], { fetcher, delay: noWait });
  assert.equal((await (await rpc("ignored", { method: "POST", body })).json()).result, "same-signature");
  assert.deepEqual(calls, [{ url: "https://test/primary", body }, { url: "https://test/backup", body }]);
  await rpc("ignored", { method: "POST", body });
  assert.equal(calls[2].url, "https://test/backup");
});

test("RPC throttling retries, while instruction errors are returned unchanged", async () => {
  let count = 0;
  const rpc = resilientRpcFetch(["https://test/mainnet"], { delay: noWait, fetcher: async () => {
    if (++count === 1) return new Response("rate limited", { status: 429 });
    return Response.json({ error: { code: -32002, message: "InstructionError" } });
  } });
  assert.equal((await (await rpc("ignored")).json()).error.code, -32002);
  assert.equal(count, 2);
});

test("RPC throttling inside HTTP 200 also moves to the backup", async () => {
  const calls = [];
  const rpc = resilientRpcFetch(["https://test/limited", "https://test/healthy"], { delay: noWait, fetcher: async (url) => {
    calls.push(url);
    return url.endsWith("limited") ? Response.json({ error: { code: 429, message: "Too many requests" } }) : Response.json({ result: true });
  } });
  assert.equal((await (await rpc("ignored")).json()).result, true);
  assert.deepEqual(calls, ["https://test/limited", "https://test/healthy"]);
});

test("escrow lookups retry on an RPC that supports indexed scans", async () => {
  for (const status of [200, 403]) {
    const calls = [];
    const body = JSON.stringify({ method: "getProgramAccounts" });
    const rpc = resilientRpcFetch(["https://test/unindexed", "https://test/indexed"], { delay: noWait, fetcher: async url => {
      calls.push(url);
      return url.endsWith("/unindexed")
        ? Response.json({ error: { code: -32602, message: "Indexed requests require a personal token." } }, { status })
        : Response.json({ result: [] });
    } });
    assert.deepEqual((await (await rpc("ignored", { body })).json()).result, []);
    assert.deepEqual(calls, ["https://test/unindexed", "https://test/indexed"]);
  }
});

test("price lookup recovers from a transient failure and rejects unavailable pricing", async () => {
  let count = 0;
  assert.equal(await deploymentPrice(async () => {
    if (++count === 1) throw new TypeError("fetch failed");
    return Response.json({ data: { base: "SOL", currency: "USD", amount: "75" } });
  }, noWait), 75);
  await assert.rejects(deploymentPrice(async () => { throw new Error("offline"); }, noWait), /10 USD/);
});

test("publication is only complete after the exact signature reaches finalized", async () => {
  const states = [null, { err: null, confirmationStatus: "processed" }, { err: null, confirmationStatus: "confirmed" }, { err: null, confirmationStatus: "finalized" }];
  let count = 0;
  const connection = { getSignatureStatuses: async (signatures) => {
    assert.deepEqual(signatures, ["publication-signature"]);
    return { context: { slot: 100 }, value: [states[count++]] };
  } };
  assert.equal((await confirmDeploymentSignature(connection, "publication-signature", "finalized", { delay: noWait })).value.err, null);
  assert.equal(count, 4);
  const failed = { getSignatureStatuses: async () => ({ context: { slot: 100 }, value: [{ err: { InstructionError: [0, "InvalidArgument"] } }] }) };
  assert.notEqual((await confirmDeploymentSignature(failed, "failed-signature", "finalized", { delay: noWait })).value.err, null);
});
