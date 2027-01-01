import express from "express";
import { access, mkdir, readFile, readdir, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { DynamicBondingCurveClient, deriveDbcPoolAddress } from "@meteora-ag/dynamic-bonding-curve-sdk";
import { r2Enabled, uploadR2Metadata } from "./r2.mjs";

const port = Number(process.env.PORT ?? 4310);
const configKey = new PublicKey("EAgPA2y56jW5wF7nm1tcwXGW8QsfG6Na8Z2JeBPm4aZm");
const wsol = "So11111111111111111111111111111111111111112";
const connection = new Connection(process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com", "confirmed");
const client = new DynamicBondingCurveClient(connection, "confirmed");
const app = express();
const pendingLaunches = new Map();
app.disable("x-powered-by");
app.use((req, res, next) => {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!hosts.includes(req.headers.host) || (req.method === "POST" && !hosts.includes(req.headers.origin?.replace(/^http:\/\//, "")))) {
    return res.status(403).json({ error: "Open the launchpad on localhost." });
  }
  next();
});
app.use(express.json({ limit: "3mb" }));

async function loadConfig() {
  const config = await client.state.getPoolConfig(configKey);
  if (!config) throw new Error("The DBC configuration was not found on the configured RPC.");
  return config;
}

app.get("/api/config", async (_req, res) => {
  const base = { key: configKey.toBase58(), upload: r2Enabled || Boolean(process.env.PINATA_JWT), storage: r2Enabled ? "Cloudflare R2" : process.env.PINATA_JWT ? "Pinata" : null };
  try {
    const config = await loadConfig();
    const quote = config.quoteMint.toBase58();
    res.json({ ...base, quote, pair: quote === wsol ? "SOL" : quote, fee: config.poolCreationFee?.toString() ?? null });
  } catch {
    res.json({ ...base, error: "Could not read the DBC configuration. Refresh or set a Mainnet RPC in .env." });
  }
});

function publicUri(value) {
  const uri = String(value ?? "").trim();
  if (uri.startsWith("ipfs://") && /^ipfs:\/\/[A-Za-z0-9]+(?:\/[^\s]*)?$/.test(uri)) return uri;
  const url = new URL(uri);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Use a public HTTPS or IPFS URL.");
  return uri;
}

async function pin(file) {
  const form = new FormData();
  form.append("network", "public");
  form.append("file", file);
  const response = await fetch("https://uploads.pinata.cloud/v3/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.PINATA_JWT}` },
    body: form,
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Pinata upload failed (HTTP ${response.status}).`);
  const { data } = await response.json();
  if (!data?.cid) throw new Error("Pinata did not return a CID.");
  return `ipfs://${data.cid}`;
}

function decodeImage(image) {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(image ?? "");
  if (!match) throw new Error("Select a PNG, JPEG or WebP image.");
  const [, type, encoded] = match;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > 2 * 1024 * 1024) throw new Error("The image must be 2 MB or smaller.");
  const valid = type === "png" ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    : type === "jpeg" ? bytes.subarray(0, 3).toString("hex") === "ffd8ff"
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!valid) throw new Error("The image does not match the selected file format.");
  return new File([bytes], `token.${type}`, { type: `image/${type}` });
}

const unusedCasDir = fileURLToPath(new URL("./cas-sin-usar/", import.meta.url));
const usedCasDir = fileURLToPath(new URL("./cas-usados/", import.meta.url));
await Promise.all([mkdir(unusedCasDir, { recursive: true }), mkdir(usedCasDir, { recursive: true })]);

async function loadMintKeypair() {
  try {
    const jsonFiles = (await readdir(unusedCasDir, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(".json"))
      .map(entry => entry.name)
      .sort();
    const files = jsonFiles.filter(filename => !filename.toLowerCase().endsWith(".encrypted.json"));
    if (!files.length && jsonFiles.length) {
      throw new Error("Only password-encrypted custom CAs are in cas-sin-usar/. Generate a usable one with npm run custom-ca:generate.");
    }
    if (!files.length) return { keypair: Keypair.generate(), source: "default", filename: null };

    const filename = files[0];
    const secret = JSON.parse(await readFile(join(unusedCasDir, filename), "utf8"));
    if (!Array.isArray(secret) || secret.length !== 64 || secret.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error(`${filename} must contain a Solana 64-byte secret-key array.`);
    }
    return { keypair: Keypair.fromSecretKey(Uint8Array.from(secret)), source: filename, filename };
  } catch (error) {
    if (error.message.endsWith("must contain a Solana 64-byte secret-key array.") || error.message.startsWith("Only password-encrypted")) throw error;
    throw new Error("Could not load the next custom CA from cas-sin-usar/. Check that each .json file is a valid Solana keypair array.");
  }
}

async function moveUsedCas(filename) {
  if (!filename) return;
  const source = join(unusedCasDir, filename);
  const extension = filename.toLowerCase().endsWith(".json") ? filename.slice(-5) : "";
  const stem = extension ? filename.slice(0, -5) : filename;
  let destinationName = filename;
  let suffix = 1;
  while (true) {
    const destination = join(usedCasDir, destinationName);
    try {
      await access(destination);
      destinationName = `${stem}-${suffix++}${extension}`;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await rename(source, destination);
      return;
    }
  }
}

app.post("/api/prepare", async (req, res) => {
  try {
    const { name, symbol, creator, uri, image, description, website, x, telegram } = req.body ?? {};
    const tokenName = String(name ?? "").trim();
    if (!tokenName || Buffer.byteLength(tokenName) > 32) throw new Error("Use a name between 1 and 32 UTF-8 bytes.");
    if (!/^[A-Z0-9]{1,10}$/.test(symbol ?? "")) throw new Error("Use a ticker with 1 to 10 letters or digits.");
    const payer = new PublicKey(creator ?? "");
    const config = await loadConfig();
    let metadata = uri ? publicUri(uri) : "";
    if (!metadata) {
      if (!r2Enabled && !process.env.PINATA_JWT) throw new Error("Configure Cloudflare R2 or Pinata in .env, or supply an existing public metadata JSON URL.");
      const links = {};
      for (const [label, value] of Object.entries({ website, twitter: x, telegram })) {
        if (value) links[label] = publicUri(value);
      }
      const file = decodeImage(image);
      const json = {
        name: tokenName, symbol, description: String(description ?? "").slice(0, 500),
        ...links, ...(links.website && { external_url: links.website }),
        ...(Object.keys(links).length && { extensions: links }),
      };
      if (r2Enabled) {
        metadata = await uploadR2Metadata(file, json);
      } else {
        const imageUri = await pin(file);
        metadata = await pin(new File([JSON.stringify({ ...json, image: imageUri })], "metadata.json", { type: "application/json" }));
      }
    }
    if (Buffer.byteLength(metadata) > 200) throw new Error("The metadata URL must be at most 200 bytes.");
    const { keypair: mint, source: mintSource, filename: mintFilename } = await loadMintKeypair();
    const transaction = await client.creator.createPool({
      name: tokenName, symbol, uri: metadata, payer, poolCreator: payer, config: configKey, baseMint: mint.publicKey,
    });
    const lifetime = await connection.getLatestBlockhash("confirmed");
    transaction.feePayer = payer;
    transaction.recentBlockhash = lifetime.blockhash;
    transaction.partialSign(mint);
    if (mintFilename) pendingLaunches.set(mint.publicKey.toBase58(), mintFilename);
    res.json({
      encoded: transaction.serialize({ requireAllSignatures: false }).toString("base64"),
      mint: mint.publicKey.toBase58(),
      mintSource,
      metadata,
      pool: deriveDbcPoolAddress(config.quoteMint, mint.publicKey, configKey).toBase58(),
      fee: config.poolCreationFee?.toString() ?? null,
      expires: lifetime.lastValidBlockHeight,
    });
  } catch (error) {
    console.error("Could not prepare launch:", error.message);
    res.status(400).json({ error: error.message || "Could not prepare the transaction." });
  }
});

app.get("/api/status/:signature", async (req, res) => {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(req.params.signature)) return res.status(400).json({ error: "Invalid signature." });
  try {
    const { value: [status] } = await connection.getSignatureStatuses([req.params.signature]);
    const pendingKey = `signature:${req.params.signature}`;
    const pending = pendingLaunches.get(pendingKey);
    if (pending && status?.err) pendingLaunches.delete(pendingKey);
    if (pending && ["confirmed", "finalized"].includes(status?.confirmationStatus)) {
      pendingLaunches.delete(pendingKey);
      try {
        await moveUsedCas(pending);
      } catch (error) {
        pendingLaunches.set(pendingKey, pending);
        throw error;
      }
    }
    res.json({ status, height: await connection.getBlockHeight("confirmed") });
  } catch {
    res.status(503).json({ error: "Mainnet confirmation is temporarily unavailable." });
  }
});

app.post("/api/submitted", (req, res) => {
  const { signature, mint } = req.body ?? {};
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature ?? "")) return res.status(400).json({ error: "Invalid signature." });
  try {
    const key = new PublicKey(mint ?? "").toBase58();
    const filename = pendingLaunches.get(key);
    if (filename) {
      pendingLaunches.set(`signature:${signature}`, filename);
      pendingLaunches.delete(key);
    }
    res.json({ ok: true });
  } catch {
    res.status(400).json({ error: "Invalid mint." });
  }
});

function keyMatches(value, key) {
  try {
    return value != null && new PublicKey(value.toString()).equals(key);
  } catch {
    return false;
  }
}

function poolState(row) {
  return row?.account?.poolState ?? row?.account;
}

function claimShares(pool, config, wallet) {
  const shares = [];
  if (keyMatches(pool.creator, wallet)) {
    shares.push({ role: "creator", base: pool.creatorBaseFee, quote: pool.creatorQuoteFee });
  }
  if (keyMatches(config.feeClaimer, wallet)) {
    shares.push({ role: "partner", base: pool.partnerBaseFee, quote: pool.partnerQuoteFee });
  }
  return shares;
}

app.get("/api/fees/:wallet", async (req, res) => {
  try {
    const wallet = new PublicKey(req.params.wallet);
    const config = await loadConfig();
    const createdRows = await client.state.getPoolsByCreator(wallet);
    const createdPools = createdRows
      .filter(row => keyMatches(poolState(row)?.config, configKey))
      .map(row => ({
        account: poolState(row),
        publicKey: row.publicKey,
      }))
      .map(({ publicKey, account }) => ({
        address: publicKey.toBase58(),
        mint: account.baseMint.toBase58(),
        base: account.creatorBaseFee.toString(),
        quote: account.creatorQuoteFee.toString(),
      }));
    const poolAddress = typeof req.query.pool === "string" && req.query.pool.trim();
    let rows;
    if (poolAddress) {
      const publicKey = new PublicKey(poolAddress);
      const account = await client.state.getPool(publicKey);
      if (!keyMatches(account?.config, configKey)) throw new Error("This pool does not use this launchpad configuration.");
      rows = [{ publicKey, account: poolState({ account }) }];
    } else {
      rows = keyMatches(config.feeClaimer, wallet)
        ? await client.state.getPoolsByConfig(configKey)
        : await client.state.getPoolsByCreator(wallet);
    }
    const pools = rows.filter(row => keyMatches(poolState(row)?.config, configKey)).flatMap(row => {
      const { publicKey } = row;
      const account = poolState(row);
      return claimShares(account, config, wallet).map(({ role, base, quote }) => ({
        address: publicKey.toBase58(), mint: account.baseMint.toBase58(), role,
        base: base.toString(), quote: quote.toString(),
      }));
    });
    res.json({
      pools, createdPools, quoteMint: config.quoteMint.toBase58(), decimals: config.tokenDecimal,
      partner: keyMatches(config.feeClaimer, wallet),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || "Could not read the fees." });
  }
});

app.post("/api/claim", async (req, res) => {
  try {
    const wallet = new PublicKey(req.body?.wallet ?? "");
    const pool = new PublicKey(req.body?.pool ?? "");
    const [config, poolResult] = await Promise.all([loadConfig(), client.state.getPool(pool)]);
    const account = poolState({ account: poolResult });
    if (!keyMatches(account?.config, configKey)) throw new Error("This pool does not use this launchpad configuration.");
    const share = claimShares(account, config, wallet).find(({ role }) => role === req.body?.role);
    if (!share) throw new Error("This wallet cannot claim that share.");
    if (share.base.isZero() && share.quote.isZero()) throw new Error("There are no fees to claim for this share.");
    const params = { pool, payer: wallet, maxBaseAmount: share.base, maxQuoteAmount: share.quote };
    const transaction = share.role === "creator"
      ? await client.creator.claimCreatorTradingFee({ ...params, creator: wallet })
      : await client.partner.claimPartnerTradingFee({ ...params, feeClaimer: wallet });
    const lifetime = await connection.getLatestBlockhash("confirmed");
    transaction.feePayer = wallet;
    transaction.recentBlockhash = lifetime.blockhash;
    res.json({
      encoded: transaction.serialize({ requireAllSignatures: false }).toString("base64"),
      expires: lifetime.lastValidBlockHeight,
      base: share.base.toString(), quote: share.quote.toString(),
    });
  } catch (error) {
    res.status(400).json({ error: error.message || "Could not prepare the fee claim." });
  }
});
app.get("/solana-web3.js", (_req, res) => {
  res.sendFile(fileURLToPath(new URL("./node_modules/@solana/web3.js/lib/index.iife.min.js", import.meta.url)));
});
app.use(express.static(fileURLToPath(new URL("./public/", import.meta.url))));
app.use((error, _req, res, _next) => {
  res.status(error.status === 413 ? 413 : 400).json({ error: "The request is invalid or too large." });
});
app.listen(port, "127.0.0.1", () => console.log(`Curve Studio · http://localhost:${port}`));
