// READ ONLY: no wallet loading, signing, airdrops or transaction submission.
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { rpcConnection } from "../lib/solana/rpc.ts";
import { decodeEscrow, ESCROW_ACCOUNT_SIZE } from "../lib/solana/escrow.ts";
import { PLATFORM_TREASURY } from "../lib/solana/fees.ts";

const receipt = JSON.parse(await readFile(new URL("../../solana/deployment-receipt.json", import.meta.url), "utf8"));
const binaryPath = receipt.binaryPath ?? "target/compact/cabezones_escrow_compact.so";
assert.match(binaryPath, /^target\/(?:compact|vault-preview)\/cabezones_escrow_compact\.so$/);
const binary = await readFile(new URL(`../../solana/${binaryPath}`, import.meta.url));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
assert.equal(hash(binary), receipt.binarySha256);
const connection = await rpcConnection("mainnet-beta");
assert.equal(await connection.getGenesisHash(), "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
const [program, data] = await connection.getMultipleAccountsInfo([new PublicKey(receipt.programId), new PublicKey(receipt.programDataAddress)], "finalized");
const loader = "BPFLoaderUpgradeab1e11111111111111111111111";
assert.ok(program?.executable);
assert.equal(program.owner.toBase58(), loader);
assert.equal(program.data.readUInt32LE(0), 2);
assert.equal(new PublicKey(program.data.subarray(4, 36)).toBase58(), receipt.programDataAddress);
assert.equal(data?.owner.toBase58(), loader);
assert.equal(data.data.readUInt32LE(0), 3);
assert.equal(data.data[12], 1);
assert.equal(new PublicKey(data.data.subarray(13, 45)).toBase58(), receipt.upgradeAuthorityPublicKey);
assert.equal(hash(data.data.subarray(45, 45 + binary.length)), hash(binary));
assert.ok(data.data.subarray(45 + binary.length).every(byte => byte === 0));
const healthResponse = await fetch("https://criptolaunch.vercel.app/api/online/health");
const health = await healthResponse.json();
assert.equal(healthResponse.status, 200); assert.equal(health.online, true); assert.equal(health.wagers, true);
assert.equal(health.cluster, "mainnet-beta"); assert.equal(health.programId, receipt.programId);
const result = { verifiedAt: new Date().toISOString(), network:"mainnet-beta", programId:receipt.programId,
  programDataAddress:receipt.programDataAddress, binarySha256:hash(binary), binaryBytes:binary.length,
  deployedBinaryMatchesLocal:true, upgradeAuthority:receipt.upgradeAuthorityPublicKey, treasury:PLATFORM_TREASURY,
  escrowRentLamports:await connection.getMinimumBalanceForRentExemption(ESCROW_ACCOUNT_SIZE), productionHealth:health,
  mainnetTransactionsSubmitted:0 };
try {
  const accounts = await connection.getProgramAccounts(new PublicKey(receipt.programId), {commitment:"finalized",filters:[{dataSize:ESCROW_ACCOUNT_SIZE}]});
  const states = accounts.map(({account})=>decodeEscrow(account.data));
  result.existingEscrows = {total:states.length,waiting:states.filter(s=>s.state===0).length,funded:states.filter(s=>s.state===1).length,
    playing:states.filter(s=>s.state===2).length,paid:states.filter(s=>s.state===3).length,refunded:states.filter(s=>s.state===4).length};
} catch { result.existingEscrows = {available:false}; }
await mkdir(new URL("../.install-tmp/",import.meta.url),{recursive:true});
await writeFile(new URL("../.install-tmp/payout-mainnet-check.json",import.meta.url),JSON.stringify(result,null,2)+"\n");
console.log(JSON.stringify(result,null,2));
