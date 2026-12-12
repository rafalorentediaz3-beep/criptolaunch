import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { createSignInMessage } from "@solana/wallet-standard-util";
import { createSignInMessageText } from "@solana/wallet-standard-util";
import { getOffchainMessageEncoder } from "@solana/offchain-messages";
import { WalletAuth } from "./auth.ts";
import { parseSol, formatSol } from "../lib/solana/amounts.ts";

export function signChallenge(input, wallet) {
  const message = createSignInMessage(input);
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(wallet.secretKey.subarray(0, 32))]), type: "pkcs8", format: "der" });
  return { signedMessage: [...message], signature: [...sign(null, message, key)] };
}

test("SOL amounts stay exact down to one lamport", () => {
  assert.equal(parseSol("0.000000001"), 1n);
  assert.equal(parseSol("1.234567891"), 1234567891n);
  assert.equal(formatSol(parseSol("100.000000001") * 2n), "200.000000002");
  for (const invalid of ["-1", "1e3", "NaN", "1.0000000001", " 1", "01", "1.", "999999999999999"]) assert.throws(() => parseSol(invalid));
});

test("wallet access requires a valid, single-use signature for the exact domain", async () => {
  const auth = new WalletAuth();
  const wallet = Keypair.generate();
  const address = wallet.publicKey.toBase58();
  const origin = "https://game.example";
  const input = auth.challenge("socket-1", address, origin, "solana:devnet");
  const output = signChallenge(input, wallet);
  const token = await auth.verify("socket-1", origin, address, output.signedMessage, output.signature);
  assert.equal(auth.resume(token, address, origin), address);
  await assert.rejects(() => auth.verify("socket-1", origin, address, output.signedMessage, output.signature));
  assert.throws(() => auth.resume(token, address, "https://other.example"));
  assert.throws(() => auth.resume(token, Keypair.generate().publicKey.toBase58(), origin));
  auth.revoke(address, origin);
  assert.throws(() => auth.resume(token, address, origin));
});

test("expired, cross-connection and forged wallet challenges are rejected", async () => {
  let now = Date.now();
  const auth = new WalletAuth(() => now);
  const wallet = Keypair.generate(), attacker = Keypair.generate();
  const address = wallet.publicKey.toBase58(), origin = "https://game.example";
  const input = auth.challenge("victim", address, origin, "solana:devnet");
  const forged = signChallenge(input, attacker);
  await assert.rejects(() => auth.verify("victim", origin, address, forged.signedMessage, forged.signature));
  const fresh = auth.challenge("victim", address, origin, "solana:devnet");
  const output = signChallenge(fresh, wallet);
  await assert.rejects(() => auth.verify("other-socket", origin, address, output.signedMessage, output.signature));
  now += 120_001;
  await assert.rejects(() => auth.verify("victim", origin, address, output.signedMessage, output.signature));
});

test("off-chain SIWS signatures verify their exact text and required signer", async () => {
  const auth = new WalletAuth(), wallet = Keypair.generate();
  const address = wallet.publicKey.toBase58(), origin = "https://game.example";
  const input = auth.challenge("hardware", address, origin, "solana:devnet");
  const message = getOffchainMessageEncoder().encode({ version: 1, requiredSignatories: [{ address }], content: createSignInMessageText(input) });
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(wallet.secretKey.subarray(0, 32))]), type: "pkcs8", format: "der" });
  const token = await auth.verify("hardware", origin, address, [...message], [...sign(null, message, key)], { kind: "offchainMessage", messageVersion: 1 });
  assert.equal(auth.resume(token, address, origin), address);
  const next = auth.challenge("hardware", address, origin, "solana:devnet");
  const substituted = getOffchainMessageEncoder().encode({ version: 1, requiredSignatories: [{ address }], content: `${createSignInMessageText(next)}\nAnother permission` });
  await assert.rejects(() => auth.verify("hardware", origin, address, [...substituted], [...sign(null, substituted, key)], { kind: "offchainMessage", messageVersion: 1 }));
});
