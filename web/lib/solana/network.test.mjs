import { test } from "node:test";
import assert from "node:assert/strict";
import { assertSolanaNetwork, SOLANA_GENESIS_HASHES } from "./network.ts";

test("RPC network validation accepts full official genesis hashes and rejects shortened chain IDs", () => {
  for (const [cluster, genesis] of Object.entries(SOLANA_GENESIS_HASHES)) {
    assert.doesNotThrow(() => assertSolanaNetwork(cluster, genesis));
    assert.throws(() => assertSolanaNetwork(cluster, genesis.slice(0, 32)));
    for (const other of Object.values(SOLANA_GENESIS_HASHES).filter((hash) => hash !== genesis)) {
      assert.throws(() => assertSolanaNetwork(cluster, other));
    }
  }
});

test("localnet rejects either public network before a transaction can be signed", () => {
  for (const genesis of Object.values(SOLANA_GENESIS_HASHES)) {
    assert.throws(() => assertSolanaNetwork("localnet", genesis));
  }
  assert.throws(() => assertSolanaNetwork("localnet", ""));
  assert.doesNotThrow(() => assertSolanaNetwork("localnet", "local-validator-genesis"));
});
