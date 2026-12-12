// Local deployment controller. The user's signing key stays in their browser wallet.
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash, randomBytes, webcrypto } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { Connection, Keypair, PublicKey, NonceAccount, NONCE_ACCOUNT_LENGTH, SystemProgram } from "@solana/web3.js";
import { build } from "esbuild";
import { deploymentStage, checkDeploymentPackets, deploymentConfirmation, DEPLOYMENT_NONCE_SEED, LOADER, CHUNK_BYTES } from "./deployment-instructions.mjs";
import { MAINNET_ENDPOINTS, verifiedMainnetEndpoints, resilientRpcFetch, deploymentPrice, confirmDeploymentSignature } from "./deployment-network.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../solana");
const plan = JSON.parse(await readFile(resolve(root, "deployment-plan.json"), "utf8"));
const binary = await readFile(resolve(root, plan.binaryPath));
if (binary.length !== plan.binaryBytes || createHash("sha256").update(binary).digest("hex") !== plan.binarySha256
  || plan.upgradeAuthorityPublicKey !== plan.deployerPublicKey || plan.budgetMaximumUSD !== 10) throw new Error("El plan no coincide con el binario y el presupuesto autorizados.");
const port = 3219, origin = `http://localhost:${port}`, token = randomBytes(24).toString("hex");
const rpcEndpoints = await verifiedMainnetEndpoints(MAINNET_ENDPOINTS);
const connection = new Connection(rpcEndpoints[0], { commitment: "confirmed", fetch: resilientRpcFetch(rpcEndpoints), disableRetryOnRateLimit: true });
if (await connection.getGenesisHash() !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") throw new Error("No se pudo verificar mainnet.");
const output = resolve(here, "../.install-tmp/deployment-wallet");
await mkdir(output, { recursive: true });
await build({ entryPoints: [resolve(here, "deployment-wallet-client.mjs")], bundle: true, platform: "browser", format: "iife",
  target: "es2022", outfile: resolve(output, "app.js"), define: { "process.env.NODE_ENV": '"production"' } });
const javascript = await readFile(resolve(output, "app.js"));
const programFile = process.env.CABEZONES_PROGRAM_KEYPAIR || (process.platform === "win32"
  ? "\\\\wsl.localhost\\Ubuntu\\home\\rafa\\cabezones-build\\solana\\target\\deploy\\cabezones_escrow-keypair.json"
  : resolve(homedir(), "cabezones-build/solana/target/deploy/cabezones_escrow-keypair.json"));
const bufferFile = process.platform === "win32"
  ? "\\\\wsl.localhost\\Ubuntu\\home\\rafa\\.config\\solana\\cabezones-browser-deploy-buffer.json"
  : resolve(homedir(), ".config/solana/cabezones-browser-deploy-buffer.json");
let bufferKey = null, active = null;
const jobs = new Map();
let displaySnapshot = null, displaySnapshotAt = 0, displayRefresh = null;
const payer = new PublicKey(plan.deployerPublicKey);
const noncePublicKey = await PublicKey.createWithSeed(payer, DEPLOYMENT_NONCE_SEED, SystemProgram.programId);
const ensureLinux = () => {
  if (process.platform === "win32") execFileSync("wsl.exe", ["-d", "Ubuntu", "-u", "rafa", "--exec", "/usr/bin/true"], { stdio: "ignore" });
};

async function bufferSigner(create = false) {
  if (bufferKey) return bufferKey;
  ensureLinux();
  try { bufferKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(bufferFile, "utf8")))); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (!create) return null;
    if (process.platform === "win32") {
      execFileSync("wsl.exe", ["-d", "Ubuntu", "-u", "rafa", "--exec", "/bin/bash", "-c",
        "umask 077; /home/rafa/.local/share/solana/install/active_release/bin/solana-keygen new --silent --no-bip39-passphrase --outfile /home/rafa/.config/solana/cabezones-browser-deploy-buffer.json"],
      { stdio: ["ignore", "pipe", "pipe"] });
      bufferKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(bufferFile, "utf8"))));
    } else {
      bufferKey = Keypair.generate();
      await writeFile(bufferFile, JSON.stringify([...bufferKey.secretKey]), { mode: 0o600, flag: "wx" });
    }
  }
  return bufferKey;
}

async function quote(useDurableNonce = false) {
  const buffer = await bufferSigner();
  const [balance, rentData, rentProgram, lifetime, program, storedBuffer, price, rentNonce, nonceInfo] = await Promise.all([
    connection.getBalance(payer, "finalized"), connection.getMinimumBalanceForRentExemption(binary.length + 45),
    connection.getMinimumBalanceForRentExemption(36), connection.getLatestBlockhash("finalized"),
    connection.getAccountInfo(new PublicKey(plan.programId), "finalized"),
    buffer ? connection.getAccountInfo(buffer.publicKey, "confirmed") : null,
    deploymentPrice(),
    connection.getMinimumBalanceForRentExemption(NONCE_ACCOUNT_LENGTH), connection.getAccountInfoAndContext(noncePublicKey, "confirmed"),
  ]);
  let nonce = null;
  if (nonceInfo.value) {
    if (!nonceInfo.value.owner.equals(SystemProgram.programId) || nonceInfo.value.data.length !== NONCE_ACCOUNT_LENGTH
      || nonceInfo.value.data.readUInt32LE(4) !== 1) throw new Error("La cuenta de firma persistente no tiene el formato autorizado.");
    nonce = NonceAccount.fromAccountData(nonceInfo.value.data);
    if (!nonce.authorizedPubkey.equals(payer)) throw new Error("La cuenta de firma persistente no pertenece a tu wallet.");
  }
  if (storedBuffer && (!storedBuffer.owner.equals(LOADER) || storedBuffer.data.length !== binary.length + 37
    || storedBuffer.data.readUInt32LE(0) !== 1 || new PublicKey(storedBuffer.data.subarray(5, 37)).toBase58() !== plan.deployerPublicKey
    || storedBuffer.data[4] !== 1)) throw new Error("El buffer persistente no pertenece a la autoridad elegida.");
  const maximumFees = (Math.ceil(binary.length / CHUNK_BYTES) + 6) * 10000 * 3;
  const maximumLamports = rentData + rentProgram + maximumFees + (useDurableNonce || nonce ? rentNonce : 0);
  const requiredLamports = (storedBuffer ? 0 : rentData) + rentProgram + maximumFees + (useDurableNonce && !nonce ? rentNonce : 0);
  const maximumUSD = maximumLamports / 1e9 * price;
  return { ...plan, ...lifetime, balanceSOL: balance / 1e9, rentDataLamports: rentData, rentProgramLamports: rentProgram,
    useDurableNonce, rentNonceLamports: rentNonce, noncePublicKey: noncePublicKey.toBase58(), nonceValue: nonce?.nonce || null,
    nonceContextSlot: nonceInfo.context.slot, nonceBalanceLamports: nonceInfo.value?.lamports || 0,
    nonceMaximumUSD: (rentData + rentProgram + maximumFees + rentNonce) / 1e9 * price,
    maximumFeesLamports: maximumFees, requiredLamports, maximumUSD, solUSD: price,
    missingSOL: Math.max(0, requiredLamports - balance) / 1e9,
    budgetAllowed: maximumUSD <= 10, alreadyExecutable: !!program?.executable,
    bufferPublicKey: buffer?.publicKey.toBase58() || null, bufferData: storedBuffer?.data.toString("base64") || null,
    binaryBase64: binary.toString("base64"), token };
}

async function prepare(address, transactionVersion = 0, useDurableNonce = false, closeNonce = false) {
  if (address !== plan.deployerPublicKey) throw new Error("Conecta la dirección autorizada para pagar el despliegue.");
  if (transactionVersion !== 0 && transactionVersion !== "legacy") throw new Error("Formato de transacción no permitido.");
  if (typeof useDurableNonce !== "boolean") throw new Error("Modalidad de firma no permitida.");
  if (typeof closeNonce !== "boolean" || (closeNonce && useDurableNonce)) throw new Error("Recuperación de reserva no permitida.");
  if (active?.state === "running") throw new Error("El despliegue ya está enviándose. Espera a su resultado.");
  const status = await quote(useDurableNonce);
  status.transactionVersion = transactionVersion;
  status.closeNonce = closeNonce;
  if (closeNonce) {
    if (!status.alreadyExecutable || !status.nonceValue) throw new Error("La reserva solo se recupera después de verificar el contrato publicado.");
    await verifyProgram();
    status.requiredLamports = 5000;
    status.missingSOL = Math.max(0, 5000 - Math.round(status.balanceSOL * 1e9)) / 1e9;
  } else if (status.alreadyExecutable) throw new Error("El programa ya existe. Se debe verificar antes de cualquier actualización.");
  if (!status.budgetAllowed) throw new Error("Se supera el presupuesto de 10 USD; no se prepara ningún pago.");
  if (status.missingSOL > 0) throw new Error(`Saldo insuficiente. Faltan aproximadamente ${status.missingSOL.toFixed(6)} SOL en la wallet seleccionada.`);
  ensureLinux();
  const programKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(programFile, "utf8"))));
  if (programKey.publicKey.toBase58() !== plan.programId) throw new Error("La identidad local del programa no coincide.");
  const buffer = await bufferSigner(true);
  status.bufferPublicKey = buffer.publicKey.toBase58();
  // A confirmed tip can still be unknown to the wallet's simulation node.
  // A finalized blockhash is already rooted across mainnet RPC providers.
  Object.assign(status, await connection.getLatestBlockhash("finalized"));
  const bufferData = status.bufferData ? Buffer.from(status.bufferData, "base64") : null;
  const phases = deploymentStage(status, binary, bufferData);
  for (const phase of phases) {
    if (phase.phase === "initialize") phase.transaction.sign([buffer]);
    if (phase.phase === "deploy") phase.transaction.sign([programKey]);
  }
  const fees = await Promise.all(phases.map((phase) => connection.getFeeForMessage(phase.transaction.message, "confirmed")));
  if (fees.some((fee) => fee.value === null || fee.value > 100000)
    || fees.reduce((sum, fee) => sum + fee.value, 0) > status.maximumFeesLamports) throw new Error("Las tasas superan la previsión autorizada.");
  // Check the same on-chain prerequisites the browser wallet will simulate.
  // Partial signatures are intentional: the payer signs only after this check.
  for (const phase of phases) {
    const simulation = await connection.simulateTransaction(phase.transaction, { commitment: "confirmed", sigVerify: false });
    if (simulation.value.err) throw new Error(`La fase ${phase.phase} no supera la simulación: ${JSON.stringify(simulation.value.err)}. No se solicita ninguna firma.`);
  }
  const id = randomBytes(16).toString("hex");
  const packets = phases.map((phase) => Buffer.from(phase.transaction.serialize()).toString("base64"));
  const job = { id, state: "prepared", status, packets, bufferData, phases, preparedAt: new Date().toISOString(), progress: "Preparado para la firma", completed: 0 };
  jobs.set(id, job); active = job;
  return { id, status, packets, stage: phases[0].phase, operationCount: packets.length };
}

async function displayQuote() {
  if (displaySnapshot && Date.now() - displaySnapshotAt < 10000) return displaySnapshot;
  if (!displayRefresh) displayRefresh = quote().then((value) => {
    displaySnapshot = value; displaySnapshotAt = Date.now(); return value;
  }).finally(() => { displayRefresh = null; });
  return displayRefresh;
}

async function signatureStatus(job) {
  if (job.lastValidity && (!job.lastValidity.blockhashValid || Date.now() - job.lastValidityAt < 6000)) return job.lastValidity;
  if (job.status.useDurableNonce && job.status.nonceValue) {
    const nonce = await connection.getNonce(noncePublicKey, "confirmed");
    job.lastValidityAt = Date.now();
    return job.lastValidity = { id: job.id, stage: job.phases[0].phase, state: job.state, preparedAt: job.preparedAt,
      durableNonce: true, blockhashValid: nonce?.nonce === job.status.nonceValue && nonce.authorizedPubkey.equals(payer), remainingBlocks: null };
  }
  const validity = await connection.isBlockhashValid(job.status.blockhash, { commitment: "confirmed" });
  job.lastValidityAt = Date.now();
  return job.lastValidity = { id: job.id, stage: job.phases[0].phase, state: job.state, preparedAt: job.preparedAt,
    blockhashValid: validity.value, remainingBlocks: null };
}

async function verifyProgram() {
  const account = await connection.getAccountInfo(new PublicKey(plan.programId), "finalized");
  if (!account?.executable || !account.owner.equals(LOADER) || account.data.length !== 36 || account.data.readUInt32LE(0) !== 2) throw new Error("No se ha confirmado el programa ejecutable.");
  const dataAddress = new PublicKey(account.data.subarray(4, 36));
  const data = await connection.getAccountInfo(dataAddress, "finalized");
  if (!data?.owner.equals(LOADER) || data.data.length < 45 + binary.length || data.data.readUInt32LE(0) !== 3 || data.data[12] !== 1
    || new PublicKey(data.data.subarray(13, 45)).toBase58() !== plan.deployerPublicKey
    || !data.data.subarray(45, 45 + binary.length).equals(binary)) throw new Error("El binario o su autoridad no coinciden con el plan.");
  return dataAddress.toBase58();
}

async function run(job, packets) {
  try {
    job.state = "running"; job.progress = "Comprobando firmas y presupuesto";
    const phases = checkDeploymentPackets(job.status, binary, packets, job.bufferData, true);
    for (const phase of phases) {
      for (let i = 0; i < phase.transaction.message.header.numRequiredSignatures; i++) {
        const key = await webcrypto.subtle.importKey("raw", phase.transaction.message.staticAccountKeys[i].toBytes(), { name: "Ed25519" }, false, ["verify"]);
        if (!await webcrypto.subtle.verify("Ed25519", key, phase.transaction.signatures[i], phase.transaction.message.serialize())) throw new Error("Falta una firma válida; no se envía el despliegue.");
      }
    }
    const fresh = await quote(job.status.useDurableNonce);
    if (!fresh.budgetAllowed) throw new Error("El coste supera ahora los 10 USD; no se envían transacciones.");
    const valid = job.status.useDurableNonce && job.status.nonceValue
      ? fresh.nonceValue === job.status.nonceValue
      : await connection.isBlockhashValid(job.status.blockhash, { commitment: "confirmed" }).then((result) => result.value);
    if (!valid) throw new Error("La firma ya no está vigente. Prepara de nuevo; no se ha iniciado este envío.");
    const send = async (phase) => {
      const signature = await connection.sendRawTransaction(phase.transaction.serialize(), { skipPreflight: false, maxRetries: 3, preflightCommitment: "confirmed" });
      const result = await confirmDeploymentSignature(connection, signature, "confirmed");
      if (result.value.err) throw new Error("Una operación no se ha confirmado. El buffer permite continuar sin repetir los datos ya escritos.");
      job.completed++; return signature;
    };
    if (phases[0].phase === "nonce-initialize") {
      job.progress = "Preparando las firmas sin caducidad por tiempo";
      await send(phases[0]);
      job.state = "stage-complete"; job.progress = "Cuenta de firma preparada bajo el control de tu wallet";
      return;
    }
    if (phases[0].phase === "nonce-close") {
      await verifyProgram();
      job.progress = "Devolviendo la reserva de firma a tu wallet";
      const signature = await send(phases[0]);
      const final = await confirmDeploymentSignature(connection, signature, "finalized");
      if (final.value.err) throw new Error("La devolución no se ha confirmado.");
      displaySnapshot = null;
      job.state = "complete"; job.progress = "Reserva de firma recuperada. El contrato sigue publicado y verificado.";
      return;
    }
    const initialize = phases.find((phase) => phase.phase === "initialize");
    if (initialize) { job.progress = "Creando almacenamiento del programa"; await send(initialize); }
    const writes = phases.filter((phase) => phase.phase === "write");
    if (writes.length) {
      job.progress = `Escribiendo contrato: bloque ${1 + Math.floor(writes[0].offset / CHUNK_BYTES)} de ${Math.ceil(binary.length / CHUNK_BYTES)}`;
      // Wait for every in-flight write before allowing a resumed preparation.
      const results = await Promise.allSettled(writes.map(send));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    }
    const deploy = phases.find((phase) => phase.phase === "deploy");
    if (!deploy) {
      job.state = "stage-complete";
      job.progress = "Fase confirmada. Preparando las siguientes operaciones con el estado actualizado de Solana.";
      return;
    }
    job.progress = "Publicando el contrato";
    job.signature = await send(deploy);
    job.progress = "Esperando confirmación final de Solana";
    const final = await confirmDeploymentSignature(connection, job.signature, "finalized");
    if (final.value.err) throw new Error("El despliegue no ha alcanzado la confirmación final.");
    const programDataAddress = await verifyProgram();
    const receipt = { status: "deployed-verified", programId: plan.programId, deployerPublicKey: plan.deployerPublicKey,
      upgradeAuthorityPublicKey: plan.deployerPublicKey, programDataAddress, binarySha256: plan.binarySha256,
      deploymentSignature: job.signature, verifiedAt: new Date().toISOString() };
    await writeFile(resolve(root, "deployment-receipt.json"), `${JSON.stringify(receipt, null, 2)}\n`);
    job.state = "complete"; job.progress = "Contrato publicado y verificado"; job.receipt = receipt;
  } catch (error) { job.state = "error"; job.progress = error instanceof Error ? error.message : "No se ha completado el despliegue."; }
}

const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Publicar contrato Solana</title>
<style>body{margin:0;background:#10131d;color:#eef2ff;font:16px/1.55 system-ui}main{max-width:850px;margin:40px auto;padding:24px}h1{font-size:32px}section{padding:22px;border:1px solid #34394a;border-radius:18px;margin:18px 0;background:#171c29}code{overflow-wrap:anywhere;color:#b7ef78}button,select{font:inherit;padding:12px 16px;border-radius:10px;border:1px solid #646e82;background:#252c3d;color:white;margin:6px 8px 6px 0}button.primary{background:#b7ef78;color:#162014;font-weight:700}button:disabled{opacity:.4}small,.muted{color:#b7c1d3}p{margin:10px 0}.error{color:#ffbcad}a{color:#b7ef78}</style>
<main><h1>Publicar el contrato de Cabezones</h1><p>Un único despliegue para todas las partidas. Tu wallet conserva su clave y autoriza el pago.</p>
<section><strong>Wallet que paga y controla el contrato</strong><p><code id="payer"></code></p><p>Destino del 4%: <code id="treasury"></code></p><p id="cost">Consultando Solana…</p><p id="balance"></p><p class="muted">Límite: 10 USD. El alquiler queda reservado en el programa; las tasas de red se gastan. El saldo permanece en tu wallet hasta que firmes.</p><button id="refresh">Actualizar saldo y coste</button></section>
<section><strong>Firma desde tu wallet Solana</strong><p><button class="primary" id="metamask">Conectar MetaMask</button></p><p><select id="wallets" aria-label="Wallet Solana"></select><button id="connect">Conectar wallet seleccionada</button></p><p id="connected"></p><p class="muted">En MetaMask, selecciona tu cuenta Solana. Recibirás una operación por solicitud. Los datos confirmados se conservan si interrumpes el proceso. La solicitud actual de MetaMask debe mostrar localhost como origen.</p><p><label><input id="durable" type="checkbox"> Firmas sin caducidad por tiempo</label></p><p id="nonce-details" class="muted"></p><p class="muted">Cuenta de firma controlada por tu wallet: <code id="nonce-address"></code></p><button class="primary" id="deploy" disabled>Preparar y firmar despliegue</button><button id="nonce-close" hidden disabled>Recuperar reserva de firma</button></section>
<section><strong>Estado</strong><p id="status">Consultando los datos ya confirmados en Solana…</p><a id="explorer" hidden target="_blank" rel="noopener noreferrer">Ver contrato en Solana</a></section></main><script>window.DEPLOYMENT_TOKEN=${JSON.stringify(token)}</script><script src="/app.js"></script></html>`;

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store"); response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY"); response.setHeader("Referrer-Policy", "no-referrer");
  try {
    if (request.headers.host !== `localhost:${port}`) throw new Error("Origen de despliegue no autorizado. Abre http://localhost:3219 para iniciar la conexión nueva.");
    if (request.method === "GET" && request.url === "/") { response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(html); return; }
    if (request.method === "GET" && request.url === "/app.js") { response.setHeader("Content-Type", "application/javascript"); response.end(javascript); return; }
    if (request.headers["x-deployment-token"] !== token || (request.headers.origin && request.headers.origin !== origin)) throw new Error("Sesión local inválida.");
    response.setHeader("Content-Type", "application/json");
    if (request.method === "GET" && request.url === "/status") { response.end(JSON.stringify({ status: await displayQuote(), job: active && { id: active.id, state: active.state, stage: active.phases[0].phase, format: active.status.transactionVersion, preparedAt: active.preparedAt, signingStartedAt: active.signingStartedAt, bridge: active.bridge, progress: active.progress, completed: active.completed, receipt: active.receipt } })); return; }
    if (request.method === "GET" && request.url?.startsWith("/signature-status?")) {
      const id = new URL(request.url, origin).searchParams.get("id");
      const job = jobs.get(id);
      if (!job || job !== active) throw new Error("La solicitud de firma ya no es la vigente. Cancélala y vuelve a preparar el despliegue.");
      response.end(JSON.stringify(await signatureStatus(job))); return;
    }
    if (request.method !== "POST" || request.headers.origin !== origin || !request.headers["content-type"]?.startsWith("application/json")) throw new Error("Solicitud inválida.");
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > 128000) throw new Error("Solicitud demasiado grande."); chunks.push(chunk); }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    if (request.url === "/signing-start") {
      const job = jobs.get(body.id);
      if (!job || job !== active || job.state !== "prepared") throw new Error("Esta solicitud de firma ya no es la vigente.");
      const expectedHashes = job.packets.map((packet) => createHash("sha256").update(Buffer.from(packet, "base64")).digest("hex"));
      if (!Array.isArray(body.packetHashes) || JSON.stringify(body.packetHashes) !== JSON.stringify(expectedHashes)
        || !["metamask-connect-solana", "wallet-standard"].includes(body.bridge)) throw new Error("La solicitud que recibe la wallet no coincide con la preparada.");
      job.signingStartedAt = new Date().toISOString(); job.bridge = body.bridge;
      response.end(JSON.stringify({ id: job.id, verified: true })); return;
    }
    if (request.url === "/prepare") { response.end(JSON.stringify(await prepare(body.address, body.transactionVersion, body.useDurableNonce, body.closeNonce))); return; }
    if (request.url === "/submit") {
      const job = jobs.get(body.id);
      if (!job || job !== active || job.state !== "prepared") throw new Error("La preparación no es la vigente o ya se envió.");
      checkDeploymentPackets(job.status, binary, body.packets, job.bufferData, true);
      job.state = "running"; void run(job, body.packets);
      response.end(JSON.stringify({ id: job.id, state: job.state })); return;
    }
    throw new Error("Ruta no disponible.");
  } catch (error) { response.statusCode = 400; response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ error: error instanceof Error ? error.message : "No se pudo preparar la operación." })); }
});
server.listen(port, "127.0.0.1", () => console.log(`Firma local de despliegue disponible en ${origin}; wallet ${plan.deployerPublicKey}. Cada envío requiere su firma.`));
