const find = (id) => document.getElementById(id);
const form = find("launch");
const review = find("review");
const profile = find("profile-dialog");
const walletButton = find("profile-open");
const walletDisconnectPreference = "curve-studio:wallet-disconnected";
let connectedProvider;
let wallet;
let walletBusy = false;
let config;
let file;
let objectUrl;
let prepared;
let busy = false;
let submitted = false;
let claiming = false;
let feeLoad = 0;
const pendingClaims = new Set();

function status(message, error = false) {
  find("status").textContent = message;
  find("status").dataset.error = error;
}

function headerWalletStatus(message) {
  const label = find("header-wallet-status");
  label.textContent = message;
  label.hidden = !message;
}

function updateButtons() {
  find("prepare").disabled = !config || busy || submitted;
  find("connect").disabled = busy || walletBusy || Boolean(wallet);
  walletButton.disabled = walletBusy;
  find("profile-connect").disabled = walletBusy;
  find("profile-disconnect").disabled = walletBusy;
  find("send").disabled = busy;
  find("cancel").disabled = busy;
}

function feeText(lamports) {
  if (lamports == null) return "Unavailable";
  const fee = BigInt(lamports);
  const remainder = (fee % 1000000000n).toString().padStart(9, "0").replace(/0+$/, "");
  return `${fee / 1000000000n}${remainder ? "." + remainder : ""} SOL`;
}

async function api(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(90000) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

async function refresh() {
  const label = find("config-status");
  config = null;
  updateButtons();
  label.textContent = "Reading configuration…";
  find("refresh").disabled = true;
  try {
    const data = await api("/api/config");
    find("key").textContent = data.key;
    if (!data.upload) {
      find("metadata").open = true;
      find("metadata").querySelector("summary").textContent = "Public metadata JSON URL · file uploads require R2 or Pinata";
    } else {
      find("metadata").querySelector("summary").textContent = `Use existing metadata instead of uploading to ${data.storage}`;
    }
    if (data.error) throw new Error(data.error);
    config = data;
    find("pair").textContent = data.pair === "SOL" ? "SOL" : data.quote.slice(0, 6) + "…";
    find("pair").title = data.quote;
    find("pool-fee").textContent = feeText(data.fee);
    label.textContent = "Configuration verified on Mainnet.";
    label.dataset.error = false;
  } catch (error) {
    label.textContent = error.message;
    label.dataset.error = true;
  } finally {
    find("refresh").disabled = false;
    updateButtons();
  }
}

function setWallet(key) {
  wallet = key?.toBase58();
  const label = wallet ? `${wallet.slice(0, 5)}…${wallet.slice(-5)}` : "Connect Wallet";
  find("connect").textContent = label;
  find("header-wallet-label").textContent = label;
  find("header-wallet-icon").hidden = !wallet;
  if (wallet) {
    walletButton.setAttribute("aria-haspopup", "dialog");
    walletButton.setAttribute("aria-label", `Open wallet profile for ${label}`);
  } else {
    walletButton.removeAttribute("aria-haspopup");
    walletButton.removeAttribute("aria-label");
  }
  find("profile-wallet-address").textContent = wallet ?? "Connect Phantom to view your profile";
  find("profile-connect").hidden = Boolean(wallet);
  find("profile-disconnect").hidden = !wallet;
  updateButtons();
  loadFees();
  if (profile.open) loadProfile();
}

function attachWallet(provider) {
  if (connectedProvider === provider) return;
  connectedProvider?.removeListener?.("accountChanged", setWallet);
  connectedProvider?.removeListener?.("disconnect", handleWalletDisconnect);
  connectedProvider = provider;
  provider?.on?.("accountChanged", setWallet);
  provider?.on?.("disconnect", handleWalletDisconnect);
}

function handleWalletDisconnect() {
  try { localStorage.setItem(walletDisconnectPreference, "1"); } catch { /* Storage can be disabled. */ }
  attachWallet(undefined);
  setWallet(null);
}

async function connect({ restore = false, report = message => status(message, true) } = {}) {
  if (wallet || walletBusy) return;
  const provider = [window.phantom?.solana, window.solana].find(candidate => candidate?.isPhantom);
  if (!provider) {
    if (!restore) report("Open the launchpad in a browser with the Phantom extension enabled.");
    return;
  }

  walletBusy = true;
  headerWalletStatus("");
  updateButtons();
  try {
    const account = restore ? await provider.connect({ onlyIfTrusted: true }) : await provider.connect();
    attachWallet(provider);
    setWallet(account.publicKey);
    if (!restore) {
      try { localStorage.removeItem(walletDisconnectPreference); } catch { /* Storage can be disabled. */ }
    }
    status("");
  } catch (error) {
    if (!restore) report(error.message || "Could not connect Phantom.");
  } finally {
    walletBusy = false;
    updateButtons();
  }
}

function chooseImage(next) {
  if (next && (!["image/png", "image/jpeg", "image/webp"].includes(next.type) || next.size > 2 * 1024 * 1024)) {
    status("Choose a PNG, JPEG or WebP of up to 2 MB.", true);
    return;
  }
  file = next;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = file ? URL.createObjectURL(file) : undefined;
  const img = find("preview-image");
  img.hidden = !objectUrl;
  if (objectUrl) img.src = objectUrl;
  else img.removeAttribute("src");
  status("");
}

form.addEventListener("input", () => {
  find("preview-name").textContent = form.elements.name.value.trim() || "Untitled token";
  find("preview-symbol").textContent = form.elements.symbol.value.toUpperCase() || "TICKER";
  find("preview-description").textContent = form.elements.description.value || "Your description will appear here.";
});
find("image").addEventListener("change", (event) => chooseImage(event.target.files[0]));
const upload = find("image").closest("label");
upload.addEventListener("dragover", (event) => event.preventDefault());
upload.addEventListener("drop", (event) => {
  event.preventDefault();
  const next = event.dataTransfer.files[0];
  if (next) chooseImage(next);
});
find("refresh").addEventListener("click", refresh);
find("connect").addEventListener("click", () => connect());
walletButton.addEventListener("click", () => {
  if (!wallet) return connect({ report: headerWalletStatus });
  profile.showModal();
  loadProfile();
});
find("profile-close").addEventListener("click", () => profile.close());
find("profile-connect").addEventListener("click", () => connect({ report: message => {
  const label = find("profile-status");
  label.textContent = message;
  label.dataset.error = "true";
} }));
find("profile-disconnect").addEventListener("click", async () => {
  walletBusy = true;
  updateButtons();
  try {
    await connectedProvider?.disconnect();
  } catch (error) {
    headerWalletStatus(error.message || "Phantom did not confirm the disconnect.");
  } finally {
    if (connectedProvider || wallet) handleWalletDisconnect();
    profile.close();
    walletBusy = false;
    updateButtons();
    walletButton.focus();
  }
});

async function sendWithPhantom(encoded, owner) {
  const provider = connectedProvider;
  if (!provider || wallet !== owner || provider.publicKey?.toBase58() !== owner) {
    throw new Error("The active Phantom account changed. Connect the Dev Wallet and prepare the transaction again.");
  }
  if (typeof provider.signAndSendTransaction !== "function") {
    throw new Error("Transaction signing is unavailable. Open the launchpad in a browser tab with the Phantom extension enabled.");
  }
  const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  const transaction = solanaWeb3.Transaction.from(bytes);
  return provider.signAndSendTransaction(transaction);
}

function readImage(selected) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read the selected image."));
    reader.readAsDataURL(selected);
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!wallet) return connect();
  busy = true;
  updateButtons();
  status("Preparing the pool transaction…");
  try {
    const values = Object.fromEntries(new FormData(form));
    values.symbol = values.symbol.toUpperCase();
    values.uri = values.uri.trim();
    if (!values.uri && !config?.upload) throw new Error("Enter a public metadata JSON URL or configure R2 or Pinata in .env.");
    if (!values.uri && !file) throw new Error("Choose a token image.");
    const creator = wallet;
    const image = !values.uri && file ? await readImage(file) : undefined;
    prepared = { ...await api("/api/prepare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, image, creator }),
    }), creator };
    const mintSource = prepared.mintSource === "default" ? "a fresh default mint keypair" : `keypair ${prepared.mintSource}`;
    find("review-text").textContent = `Create ${values.name.trim()} (${values.symbol}) with ${mintSource}. The Dev Wallet ${creator.slice(0, 6)}…${creator.slice(-6)} pays the pool creation fee (${feeText(prepared.fee)}) plus network costs and account rent.`;
    find("review-mint").textContent = prepared.mint;
    const metadataLink = find("review-metadata");
    metadataLink.href = prepared.metadata.startsWith("ipfs://")
      ? "https://ipfs.io/ipfs/" + prepared.metadata.slice(7) : prepared.metadata;
    status("");
    review.showModal();
  } catch (error) {
    status(error.message, true);
  } finally {
    busy = false;
    updateButtons();
  }
});

find("cancel").addEventListener("click", () => review.close());
review.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
find("send").addEventListener("click", async () => {
  if (!prepared || busy || submitted) return;
  busy = true;
  updateButtons();
  try {
    const { signature } = await sendWithPhantom(prepared.encoded, prepared.creator);
    await api("/api/submitted", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature, mint: prepared.mint }),
    });
    submitted = true;
    find("mint").textContent = prepared.mint;
    find("explorer").href = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}`;
    find("result").hidden = false;
    status("Submitted. Waiting for Mainnet confirmation…");
    review.close();
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2500));
      const { status: result, height } = await api(`/api/status/${encodeURIComponent(signature)}`).catch(() => ({}));
      if (result?.err) {
        submitted = false;
        throw new Error("The transaction failed on Mainnet. See the explorer for details.");
      }
      if (["confirmed", "finalized"].includes(result?.confirmationStatus)) {
        status(`Token launched. Pool: ${prepared.pool}`);
        return;
      }
      if (!result && height > prepared.expires) break;
    }
    status("Confirmation is still unverified. Check the transaction in the explorer before attempting another launch.", true);
  } catch (error) {
    review.close();
    status(error.message || "Phantom did not return a transaction signature.", true);
  } finally {
    busy = false;
    prepared = undefined;
    updateButtons();
  }
});

function feeStatus(message, error = false) {
  const label = find("fee-status");
  label.textContent = message;
  label.dataset.error = error;
}

function baseAmount(amount, decimals) {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) return `${amount} base units`;
  const digits = amount.padStart(decimals + 1, "0");
  const whole = decimals ? digits.slice(0, -decimals) : digits;
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, "") : "";
  return `${whole}${fraction ? "." + fraction : ""} tokens`;
}

function claimAmounts(share, data) {
  const quote = data.quoteMint === "So11111111111111111111111111111111111111112"
    ? feeText(share.quote) : `${share.quote} quote base units`;
  return `${quote} + ${baseAmount(share.base, data.decimals)}`;
}

async function loadProfile() {
  const owner = wallet;
  const list = find("profile-token-list");
  list.replaceChildren();
  find("profile-status").dataset.error = "false";
  find("profile-wallet-address").textContent = owner ?? "Connect Phantom to view your profile";
  find("profile-connect").hidden = Boolean(owner);
  if (!owner) {
    find("profile-status").textContent = "Connect your wallet to load your tokens.";
    return;
  }
  find("profile-status").textContent = "Loading tokens and claimable fees…";
  try {
    const data = await api(`/api/fees/${owner}`);
    if (wallet !== owner) return;
    const tokens = data.createdPools ?? [];
    if (!tokens.length) {
      find("profile-status").textContent = "This wallet has not created a token with this launchpad yet.";
      return;
    }
    find("profile-status").textContent = `${tokens.length} token${tokens.length === 1 ? "" : "s"} created with this launchpad`;
    for (const token of tokens) {
      const card = document.createElement("article");
      card.className = "profile-token";
      const title = document.createElement("strong");
      title.textContent = `Token ${token.mint.slice(0, 6)}…${token.mint.slice(-6)}`;
      const mint = document.createElement("code");
      mint.textContent = token.mint;
      const poolLink = document.createElement("a");
      poolLink.href = `https://explorer.solana.com/address/${encodeURIComponent(token.address)}`;
      poolLink.target = "_blank";
      poolLink.rel = "noopener noreferrer";
      poolLink.textContent = "View Meteora pool ↗";
      const share = data.pools.find(item => item.address === token.address && item.role === "creator");
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = share && (share.base !== "0" || share.quote !== "0")
        ? `Claim fees · ${claimAmounts(share, data)}` : "No fees available to claim";
      button.disabled = !share || (share.base === "0" && share.quote === "0") || claiming;
      if (share) button.addEventListener("click", () => claimFees(owner, share, button));
      card.append(title, mint, poolLink, button);
      list.append(card);
    }
  } catch (error) {
    if (wallet !== owner) return;
    find("profile-status").textContent = `Could not load this profile. ${error.message}`;
    find("profile-status").dataset.error = "true";
  }
}

async function loadFees() {
  const id = ++feeLoad;
  const owner = wallet;
  const list = find("fee-list");
  list.replaceChildren();
  if (!owner) return feeStatus("Connect your Dev Wallet to see your trading fees.");
  feeStatus("Reading Meteora pool balances…");
  const address = find("fee-pool").value.trim();
  const query = address ? "?" + new URLSearchParams({ pool: address }) : "";
  try {
    const data = await api(`/api/fees/${owner}${query}`);
    if (id !== feeLoad) return;
    feeStatus(data.pools.length ? "Balances on Mainnet" : "No matching pools or fee shares for this wallet.");
    for (const share of data.pools) {
      const entry = document.createElement("article");
      entry.className = "fee-entry";
      const info = document.createElement("div");
      const amount = document.createElement("strong");
      amount.textContent = `${share.role === "creator" ? "Creator" : "Partner"} · ${claimAmounts(share, data)}`;
      const pool = document.createElement("code");
      pool.textContent = share.address;
      info.append(amount, pool);
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Claim fees";
      button.disabled = claiming || pendingClaims.has(share.address + share.role) || (share.quote === "0" && share.base === "0");
      button.onclick = () => claimFees(owner, share, button);
      entry.append(info, button);
      list.append(entry);
    }
  } catch (error) {
    if (id === feeLoad) feeStatus("Could not list fees. Try entering the DBC pool address. " + error.message, true);
  }
}

async function claimFees(owner, share, button) {
  if (claiming || wallet !== owner) return;
  const key = share.address + share.role;
  claiming = true;
  button.disabled = true;
  feeStatus("Preparing claim for your Dev Wallet…");
  try {
    const preparedClaim = await api("/api/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wallet: owner, pool: share.address, role: share.role }),
    });
    const { signature } = await sendWithPhantom(preparedClaim.encoded, owner);
    pendingClaims.add(key);
    const explorer = find("fee-explorer");
    explorer.href = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}`;
    explorer.hidden = false;
    feeStatus("Claim sent. Waiting for Mainnet confirmation…");
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2500));
      const { status: result } = await api(`/api/status/${encodeURIComponent(signature)}`).catch(() => ({}));
      if (result?.err) {
        pendingClaims.delete(key);
        throw new Error("The claim failed on Mainnet. See the transaction in the explorer.");
      }
      if (["confirmed", "finalized"].includes(result?.confirmationStatus)) {
        pendingClaims.delete(key);
        claiming = false;
        await loadFees();
        if (find("profile-dialog").open) await loadProfile();
        feeStatus("Fees claimed and confirmed on Mainnet.");
        return;
      }
    }
    feeStatus("Confirmation is still unverified. Check the claim in the explorer.", true);
  } catch (error) {
    feeStatus(error.message, true);
  } finally {
    claiming = false;
    button.disabled = pendingClaims.has(key);
  }
}

find("fee-search").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!wallet) return connect();
  loadFees();
});

function restoreWallet() {
  try {
    if (localStorage.getItem(walletDisconnectPreference)) return;
  } catch { /* Phantom can still restore an authorized wallet. */ }
  return connect({ restore: true });
}

refresh();
loadFees();
restoreWallet();
