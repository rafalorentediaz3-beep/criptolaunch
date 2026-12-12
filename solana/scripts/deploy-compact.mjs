// Read-only by default. --execute spends SOL after checking the owner's USD 10 limit.
import { readFile, writeFile, mkdir, chmod } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../web/package.json", import.meta.url));
const { PublicKey, TransactionMessage, SystemProgram } = require("@solana/web3.js");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const plan = JSON.parse(await readFile(resolve(root, "deployment-plan.json"), "utf8"));
const binaryPath = resolve(root, plan.binaryPath);
const binary = await readFile(binaryPath);
if (binary.length !== plan.binaryBytes || createHash("sha256").update(binary).digest("hex") !== plan.binarySha256) throw new Error("El binario no coincide con el plan revisado.");
const rpc = "https://api.mainnet-beta.solana.com";
async function call(method, params = []) {
  const response = await fetch(rpc, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000) });
  const json = await response.json();
  if (!response.ok || json.error) throw new Error(`No se pudo comprobar ${method}; no se despliega.`);
  return json.result;
}
if (await call("getGenesisHash") !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("RPC distinto de mainnet.");
const keyDirectory = resolve(homedir(), ".config/solana");
const payerPath = process.env.CABEZONES_DEPLOYER_KEYPAIR
  || (plan.deploymentSigner === "external-wallet" ? null : resolve(keyDirectory, "mainnet-deployer.json"));
const programPath = process.env.CABEZONES_PROGRAM_KEYPAIR || resolve(homedir(), "cabezones-build/solana/target/deploy/cabezones_escrow-keypair.json");
const cli = (executable, args) => execFileSync(executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1048576 }).trim();
if ((payerPath && cli("solana-keygen", ["pubkey", payerPath]) !== plan.deployerPublicKey)
  || cli("solana-keygen", ["pubkey", programPath]) !== plan.programId) throw new Error("Las claves locales no coinciden con las direcciones aprobadas.");

const [rentData, rentProgram, balance, currentProgram, lifetime] = await Promise.all([
  call("getMinimumBalanceForRentExemption", [binary.length + 45]),
  call("getMinimumBalanceForRentExemption", [36]),
  call("getBalance", [plan.deployerPublicKey, { commitment: "finalized" }]),
  call("getAccountInfo", [plan.programId, { encoding: "base64", commitment: "finalized" }]),
  call("getLatestBlockhash", [{ commitment: "finalized" }]),
]);
const quoteResponse = await fetch("https://api.coinbase.com/v2/prices/SOL-USD/spot", { signal: AbortSignal.timeout(15000) });
const quote = await quoteResponse.json();
const price = Number(quote.data?.amount);
if (!quoteResponse.ok || quote.data?.base !== "SOL" || quote.data?.currency !== "USD" || !Number.isFinite(price) || price <= 0) throw new Error("No hay cotización fiable para comprobar el presupuesto.");
const feeMessage = new TransactionMessage({ payerKey: new PublicKey(plan.deployerPublicKey), recentBlockhash: lifetime.value.blockhash,
  instructions: [SystemProgram.createAccount({ fromPubkey: new PublicKey(plan.deployerPublicKey), newAccountPubkey: new PublicKey(plan.programId),
    lamports: 0, space: 0, programId: SystemProgram.programId })] }).compileToV0Message();
const fee = (await call("getFeeForMessage", [Buffer.from(feeMessage.serialize()).toString("base64"), { commitment: "finalized" }])).value;
if (!Number.isSafeInteger(fee) || fee <= 0 || fee > 100000) throw new Error("Tasa de red inválida o por encima del límite.");
// Conservative allowance: two-signature fee for every 800-byte write, setup,
// finalization and up to three blockhash attempts. Priority fee is explicitly zero.
const maximumFees = (Math.ceil(binary.length / 800) + 6) * fee * 3;
const estimatedMaximumLamports = rentData + rentProgram + maximumFees;
const estimatedMaximumUSD = estimatedMaximumLamports / 1e9 * price;
const report = { programId: plan.programId, deployerPublicKey: plan.deployerPublicKey, binaryBytes: binary.length,
  rentSOL: (rentData + rentProgram) / 1e9, maximumEstimatedFeesSOL: maximumFees / 1e9,
  estimatedMaximumSOL: estimatedMaximumLamports / 1e9, solUSD: price,
  estimatedMaximumUSD, budgetMaximumUSD: 10, balanceSOL: balance.value / 1e9,
  executable: !!currentProgram.value?.executable, signingMode: plan.deploymentSigner,
  localPayerSignerAvailable: !!payerPath, executionRequested: process.argv.includes("--execute") };
console.log(JSON.stringify(report, null, 2));
if (currentProgram.value) throw new Error("El ID ya existe en mainnet. Verificar el despliegue existente; no se actualiza automáticamente.");
if (estimatedMaximumUSD > 10 || plan.budgetMaximumUSD !== 10) throw new Error("Se supera el máximo de 10 USD; no se gasta SOL.");
if (!process.argv.includes("--execute")) process.exit(0);
if (!payerPath) throw new Error("La wallet seleccionada necesita su firma externa. No se usa ni se cobra la wallet local anterior.");
if (balance.value < estimatedMaximumLamports) throw new Error("Saldo insuficiente para el límite calculado; no se envían transacciones.");

await mkdir(keyDirectory, { recursive: true, mode: 0o700 });
const bufferPath = resolve(keyDirectory, "cabezones-mainnet-buffer.json");
try { await readFile(bufferPath); } catch (error) {
  if (error.code !== "ENOENT") throw error;
  cli("solana-keygen", ["new", "--silent", "--no-bip39-passphrase", "--outfile", bufferPath]);
}
await chmod(bufferPath, 0o600);
let deployment;
try {
  deployment = JSON.parse(cli("solana", ["program", "deploy", binaryPath, "--url", rpc, "--keypair", payerPath,
    "--fee-payer", payerPath, "--upgrade-authority", payerPath, "--program-id", programPath,
    "--buffer", bufferPath, "--max-len", String(binary.length), "--with-compute-unit-price", "0",
    "--max-sign-attempts", "3", "--use-rpc", "--commitment", "finalized", "--output", "json"]));
} catch (error) {
  // Keep diagnostic output private. Persistent buffer avoids printing a recovery seed.
  await writeFile(resolve(keyDirectory, "cabezones-deploy-last-error.log"), String(error.stderr || "CLI failure"), { mode: 0o600 });
  throw new Error("El CLI no completó el despliegue. Se conserva el buffer para revisar o recuperar; no se reintenta automáticamente.");
}
const program = (await call("getAccountInfo", [plan.programId, { encoding: "base64", commitment: "finalized" }])).value;
if (!program?.executable || program.owner !== "BPFLoaderUpgradeab1e11111111111111111111111") throw new Error("No se ha verificado el programa desplegado.");
const programBytes = Buffer.from(program.data[0], "base64");
if (programBytes.length !== 36 || programBytes.readUInt32LE(0) !== 2) throw new Error("Cuenta Program inesperada.");
const programDataAddress = new PublicKey(programBytes.subarray(4, 36)).toBase58();
const programData = (await call("getAccountInfo", [programDataAddress, { encoding: "base64", commitment: "finalized" }])).value;
const stored = Buffer.from(programData?.data?.[0] || "", "base64");
if (programData?.owner !== program.owner || stored.length < 45 + binary.length || stored.readUInt32LE(0) !== 3 || stored[12] !== 1
  || new PublicKey(stored.subarray(13, 45)).toBase58() !== plan.deployerPublicKey
  || !stored.subarray(45, 45 + binary.length).equals(binary)) throw new Error("El binario o la autoridad desplegados no coinciden con el plan.");
const after = await call("getBalance", [plan.deployerPublicKey, { commitment: "finalized" }]);
const receipt = { ...report, status: "deployed-verified", programDataAddress, spentLamports: balance.value - after.value,
  remainingSOL: after.value / 1e9, deploymentSignature: deployment.signature || null, verifiedAt: new Date().toISOString() };
await writeFile(resolve(root, "deployment-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(JSON.stringify(receipt, null, 2));
