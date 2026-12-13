import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createHmac, createPrivateKey, createPublicKey } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { createMatchChain } from "./chain.ts";
import { startMatchServer } from "./index.ts";
import { EuropeJournal, europeRecordPublisher } from "./europe-journal.ts";

const disk = "/var/data/football-heads";
const seed = Buffer.from(process.env.EUROPE_REFEREE_SEED ?? "", "base64");
if (seed.length !== 32) throw new Error("The European referee seed is missing.");
if (statSync(disk).dev === statSync("/").dev) throw new Error("The European match disk is not mounted.");
if (process.env.SOLANA_CLUSTER !== "mainnet-beta" || process.env.ELIGIBILITY_MODE !== "declaration") {
  throw new Error("The European referee requires Solana Mainnet and wallet eligibility declarations.");
}

const referee = Keypair.fromSeed(seed);
const recordSeed = createHmac("sha256", seed).update("football-heads european record signer v1").digest();
const recordKey = createPrivateKey({
  format: "der", type: "pkcs8",
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), recordSeed]),
});
const recordPublicKey = createPublicKey(recordKey).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
const shareRecords = europeRecordPublisher("https://criptolaunch.vercel.app/api/online/europe-records", recordKey);
const refereeFile = `${disk}/referee-public-key`;
const refereeAddress = referee.publicKey.toBase58();
try {
  writeFileSync(refereeFile, refereeAddress, { flag: "wx" });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
}
if (readFileSync(refereeFile, "utf8") !== refereeAddress) {
  throw new Error("The referee identity does not match the saved European match data.");
}
const env = {
  ...process.env,
  HOST: "0.0.0.0",
  MATCH_DB_PATH: `${disk}/matches.sqlite`,
  REFEREE_KEYPAIR: JSON.stringify([...referee.secretKey]),
  MAINNET_AUTOMATIC_SETTLEMENT_ENABLED: "true",
  PLAY_BALANCE_ENABLED: "false",
};
const chain = await createMatchChain(env);
const openWagers = process.env.EUROPE_OPEN_WAGERS === "true";
if (openWagers) {
  if (!chain.config.wagersEnabled || !chain.config.automaticSettlement) {
    throw new Error("European wagers require a verified Mainnet escrow and an operational settlement payer.");
  }
  await shareRecords([]);
} else chain.config.wagersEnabled = false;

const journal = new EuropeJournal(env.MATCH_DB_PATH);
const app = await startMatchServer({ env, chain, journal, recordPublicKey });
let sync: Promise<void> | undefined;
const timer = setInterval(() => {
  if (sync) return;
  sync = journal.sync(shareRecords).catch(() => {
    console.warn("European match records are still queued; sync will retry.");
  }).finally(() => { sync = undefined; });
}, 3000);
console.log("Europe match server online with persistent match storage.");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    void Promise.resolve(sync).then(() => app.close()).then(() => process.exit());
  });
}
