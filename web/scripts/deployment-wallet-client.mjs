import { Buffer } from "buffer";
import { PublicKey, VersionedTransaction, SystemProgram } from "@solana/web3.js";
import { getWallets } from "@wallet-standard/app";
import { checkDeploymentPackets, DEPLOYMENT_NONCE_SEED } from "./deployment-instructions.mjs";

globalThis.Buffer = Buffer;
const $ = (id) => document.getElementById(id);
const registry = getWallets();
let status, wallet, account, legacyProvider, available = [], busy = false, serverBusy = false;
let metaMaskClient;
const isMetaMask = (item) => /meta\s*mask/i.test(item.name);
const say = (message, error = false) => { $("status").textContent = message; $("status").className = error ? "error" : ""; };
async function api(path, body) {
  const response = await fetch(path, { method: body ? "POST" : "GET", headers: {
    "X-Deployment-Token": window.DEPLOYMENT_TOKEN, ...(body ? { "Content-Type": "application/json" } : {}),
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || "No se pudo completar la solicitud local.");
  return json;
}
function wallets() {
  const selected = available[Number($("wallets").value)]?.name;
  available = registry.get().filter((item) => item.features["standard:connect"]
    && (item.chains.some((chain) => chain.startsWith("solana:")) || (isMetaMask(item) && item.features["solana:signTransaction"])));
  const detectedMetaMask = available.find(isMetaMask);
  available = [detectedMetaMask || metaMaskClient?.getWallet() || { name: "MetaMask", initializeMetaMask: true }, ...available.filter((item) => !isMetaMask(item))];
  const solflare = window.solflare;
  if (solflare?.connect && !available.some((item) => /solflare/i.test(item.name))) available.push({ name: "Solflare", legacy: solflare });
  const phantom = window.phantom?.solana;
  if (phantom?.connect && !available.some((item) => /phantom/i.test(item.name))) available.push({ name: "Phantom", legacy: phantom });
  $("wallets").replaceChildren(...available.map((item, index) => new Option(item.name, String(index))));
  const selectedIndex = available.findIndex((item) => item.name === selected);
  if (selectedIndex >= 0) $("wallets").value = String(selectedIndex);
}
async function getMetaMaskWallet() {
  // Use one official connection/session for both account discovery and signing.
  // An injected wallet from an older session must not handle a new request.
  if (!metaMaskClient) {
    const { createSolanaClient } = await import("@metamask/connect-solana");
    metaMaskClient = await createSolanaClient({
      dapp: { name: "Cabezones · Publicar contrato Solana", url: window.location.origin },
      api: { supportedNetworks: { mainnet: "https://api.mainnet-beta.solana.com" } },
      skipAutoRegister: true,
    });
  }
  return metaMaskClient.getWallet();
}
function enable() {
  if (status) {
    const persistent = $("durable").checked || !!status.nonceValue;
    const amount = status.rentDataLamports + status.rentProgramLamports + status.maximumFeesLamports + (persistent ? status.rentNonceLamports : 0);
    $("cost").textContent = `Solana mainnet · Máximo previsto: ${(persistent ? status.nonceMaximumUSD : status.maximumUSD).toFixed(2)} USD (${(amount / 1e9).toFixed(8)} SOL).`;
  }
  $("connect").disabled = busy || serverBusy;
  $("metamask").disabled = busy || serverBusy;
  $("wallets").disabled = busy || serverBusy;
  $("durable").disabled = busy || serverBusy;
  $("nonce-close").hidden = !status?.alreadyExecutable || !status?.nonceValue;
  $("nonce-close").disabled = busy || serverBusy || account?.address !== status?.deployerPublicKey;
  $("deploy").disabled = busy || serverBusy || !account || !status || account.address !== status.deployerPublicKey
    || !status.budgetAllowed || status.missingSOL > 0 || status.alreadyExecutable || ($("durable").checked && status.nonceMaximumUSD > 10);
}
async function refresh() {
  const response = await api("/status"); status = response.status;
  $("payer").textContent = status.deployerPublicKey;
  $("treasury").textContent = status.commissionRecipient;
  $("cost").textContent = `Solana mainnet · Máximo previsto: ${status.maximumUSD.toFixed(2)} USD (${((status.rentDataLamports + status.rentProgramLamports + status.maximumFeesLamports) / 1e9).toFixed(8)} SOL).`;
  $("balance").textContent = `Saldo: ${status.balanceSOL.toFixed(8)} SOL.${status.missingSOL > 0 ? ` Faltan aproximadamente ${status.missingSOL.toFixed(6)} SOL para la reserva y las tasas.` : " Hay saldo suficiente."}`;
  $("nonce-details").textContent = `Opcional: reserva recuperable de ${(status.rentNonceLamports / 1e9).toFixed(8)} SOL (aprox. ${(status.rentNonceLamports / 1e9 * status.solUSD).toFixed(2)} USD), bajo el control de tu misma wallet. Máximo total previsto con esta modalidad: ${status.nonceMaximumUSD.toFixed(2)} USD. Tras publicar podrás recuperar esta reserva aquí. La creación inicial sí requiere una aprobación con vigencia breve.`;
  $("nonce-address").textContent = status.noncePublicKey;
  $("deploy").textContent = status.bufferData ? "Continuar despliegue guardado" : "Preparar y firmar despliegue";
  if (!response.job && status.bufferData && !busy) {
    const binary = Buffer.from(status.binaryBase64, "base64"), stored = Buffer.from(status.bufferData, "base64");
    let written = 0;
    for (let offset = 0; offset < binary.length; offset += 800) {
      const bytes = binary.subarray(offset, offset + 800);
      if (stored.subarray(37 + offset, 37 + offset + bytes.length).equals(bytes)) written++;
    }
    say(`Hay ${written} de ${Math.ceil(binary.length / 800)} bloques guardados. Conecta MetaMask y continúa; el almacenamiento ya está pagado.`);
  }
  serverBusy = response.job?.state === "running";
  if (response.job && response.job.state !== "prepared") {
    say(response.job.progress, response.job.state === "error");
    if (response.job.state === "complete") {
      $("explorer").href = `https://explorer.solana.com/address/${status.programId}`; $("explorer").hidden = false;
    }
  }
  if (status.alreadyExecutable && response.job?.state !== "complete") { say("El programa ya figura como ejecutable. Verifica su dirección y autoridad antes de actualizarlo."); $("explorer").href = `https://explorer.solana.com/address/${status.programId}`; $("explorer").hidden = false; }
  enable(); return response;
}
async function connect(preferMetaMask = false) {
  if (busy || serverBusy) return;
  busy = true; enable();
  try {
    if (!status) await refresh();
    wallets(); wallet = available[Number($("wallets").value)]; legacyProvider = null;
    account = null;
    say(preferMetaMask || wallet?.initializeMetaMask || (wallet && isMetaMask(wallet)) ? "Conectando MetaMask en Solana. Revisa tu extensión…" : "Revisa la conexión en tu wallet…");
    if (preferMetaMask || wallet?.initializeMetaMask || (wallet && isMetaMask(wallet))) wallet = await getMetaMaskWallet();
    if (!wallet) throw new Error("No se ha detectado una wallet Solana. Abre tu extensión y actualiza esta página.");
    if (wallet.legacy) {
      legacyProvider = wallet.legacy; await legacyProvider.connect();
      account = { address: legacyProvider.publicKey.toBase58(), publicKey: legacyProvider.publicKey.toBytes() };
    } else {
      const result = await wallet.features["standard:connect"].connect();
      account = result.accounts.find((item) => item.address === status.deployerPublicKey && item.chains.includes("solana:mainnet"));
    }
    if (!account || account.address !== status.deployerPublicKey || new PublicKey(account.publicKey).toBase58() !== status.deployerPublicKey) {
      account = null; throw new Error(`Selecciona la cuenta ${status.deployerPublicKey} en tu wallet.`);
    }
    $("connected").textContent = `${wallet.name} conectada: ${account.address}`;
    wallets();
    say("Wallet conectada. Revisa el saldo y el coste antes de preparar el despliegue.");
  } catch (error) { account = null; $("connected").textContent = ""; say(error.message || "No se pudo conectar la wallet.", true); }
  finally { busy = false; enable(); }
}
$("connect").onclick = () => connect();
$("metamask").onclick = () => connect(true);
$("refresh").onclick = () => { void refresh().catch((error) => say(error.message, true)); wallets(); };
$("durable").onchange = enable;
async function deploy(closeNonce = false) {
  busy = true; enable();
  try {
    if (!account || account.address !== status.deployerPublicKey) throw new Error("Conecta la wallet autorizada.");
    let stalePreparations = 0;
    for (;;) {
      say("Preparando operaciones y comprobando el presupuesto de 10 USD…");
      const requestedVersion = isMetaMask(wallet) ? "legacy" : 0;
      const useDurableNonce = !closeNonce && $("durable").checked;
      const prepared = await api("/prepare", { address: account.address, transactionVersion: requestedVersion, useDurableNonce, closeNonce });
      const deployment = prepared.status;
      if (deployment.deployerPublicKey !== account.address || deployment.upgradeAuthorityPublicKey !== account.address
        || deployment.cluster !== "mainnet-beta" || deployment.maximumUSD > 10 || deployment.transactionVersion !== requestedVersion
        || deployment.useDurableNonce !== useDurableNonce || deployment.closeNonce !== closeNonce) throw new Error("La autoridad, la red, el formato o el presupuesto no coinciden.");
      if (useDurableNonce || closeNonce) {
        const expected = await PublicKey.createWithSeed(new PublicKey(account.address), DEPLOYMENT_NONCE_SEED, SystemProgram.programId);
        if (deployment.noncePublicKey !== expected.toBase58()) throw new Error("La cuenta de firma no coincide con la derivada de tu wallet.");
      }
      const binary = Buffer.from(deployment.binaryBase64, "base64");
      const hash = Buffer.from(await crypto.subtle.digest("SHA-256", binary)).toString("hex");
      if (hash !== deployment.binarySha256 || binary.length !== deployment.binaryBytes) throw new Error("El binario no coincide con la revisión.");
      const buffer = deployment.bufferData ? Buffer.from(deployment.bufferData, "base64") : null;
      const phases = checkDeploymentPackets(deployment, binary, prepared.packets, buffer, true);
      if (prepared.stage !== phases[0].phase) throw new Error("La fase de despliegue no coincide con el estado del contrato.");
      const lifetime = () => api(`/signature-status?id=${encodeURIComponent(prepared.id)}`);
      const validity = await lifetime();
      // Heights from different RPC providers are an estimate. The network's
      // isBlockhashValid result is the authoritative validity check.
      if (!validity.blockhashValid) {
        if (++stalePreparations >= 3) throw new Error("La red no está entregando una solicitud con vigencia suficiente. Actualiza y vuelve a preparar el despliegue.");
        continue;
      }
      stalePreparations = 0;
      const packetHashes = await Promise.all(prepared.packets.map(async (packet) =>
        Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(packet, "base64"))).toString("hex")));
      await api("/signing-start", { id: prepared.id, packetHashes, bridge: isMetaMask(wallet) ? "metamask-connect-solana" : "wallet-standard" });
      const transactions = prepared.packets.map((packet) => VersionedTransaction.deserialize(Buffer.from(packet, "base64")));
      const description = { "nonce-initialize": "Crear la cuenta de firma persistente de tu wallet", "nonce-close": "Recuperar la reserva de firma en tu misma wallet", initialize: "Crear el almacenamiento del programa", write: "Escribir los siguientes datos del contrato", deploy: "Publicar el contrato completo" }[prepared.stage];
      say(`${description}: revisa y firma ${transactions.length} operación(es). ${validity.durableNonce ? "Esta solicitud conserva su vigencia mientras no se utilice la autorización." : "Comprueba la solicitud actual en tu wallet."}`);
      let signed;
      const provider = legacyProvider || (/solflare/i.test(wallet.name) ? window.solflare : /phantom/i.test(wallet.name) ? window.phantom?.solana : null);
      let checking = false, waitingForSignature = true;
      const expiryTimer = setInterval(async () => {
        if (checking || !waitingForSignature) return;
        checking = true;
        try {
          const current = await lifetime();
          if (waitingForSignature && !current.blockhashValid) {
            clearInterval(expiryTimer);
            say("La solicitud ha caducado. Pulsa Cancel en MetaMask y después vuelve a preparar el despliegue aquí.", true);
          }
        } catch { /* Recheck after signing; no payment can bypass preflight. */ }
        finally { checking = false; }
      }, 6000);
      try {
        if (provider?.publicKey?.toBase58() === account.address && provider.signAllTransactions) {
          signed = (await provider.signAllTransactions(transactions)).map((transaction) => Buffer.from(transaction.serialize()).toString("base64"));
        } else {
          const feature = wallet.features?.["solana:signTransaction"];
          if (!feature?.supportedTransactionVersions.includes(requestedVersion)) throw new Error("Esta wallet no admite el formato Solana solicitado. Actualiza tu extensión y activa su cuenta Solana.");
          signed = (await feature.signTransaction(...transactions.map((transaction) => ({ account, chain: "solana:mainnet", transaction: transaction.serialize() }))))
            .map((result) => Buffer.from(result.signedTransaction).toString("base64"));
        }
      } finally { waitingForSignature = false; clearInterval(expiryTimer); }
      checkDeploymentPackets(deployment, binary, signed, buffer, true);
      if (!(await lifetime()).blockhashValid) throw new Error("La firma llegó después de caducar. Vuelve a preparar el despliegue para obtener una solicitud nueva; esta firma no se envía.");
      await api("/submit", { id: prepared.id, packets: signed });
      say("Firmas recibidas. Confirmando esta fase en Solana antes de continuar…");
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const current = await refresh();
        if (current.job?.id !== prepared.id) throw new Error("La preparación cambió. Actualiza el estado antes de continuar.");
        if (current.job.state === "complete") return;
        if (current.job.state === "stage-complete") break;
        if (current.job?.id === prepared.id && current.job.state === "error") throw new Error(current.job.progress);
      }
    }
  } catch (error) { say(error.message || "No se ha completado el despliegue.", true); }
  finally { busy = false; enable(); }
}
$("deploy").onclick = () => deploy();
$("nonce-close").onclick = () => deploy(true);
wallets(); registry.on("register", wallets); registry.on("unregister", wallets);
void refresh().catch((error) => say(error.message, true));
