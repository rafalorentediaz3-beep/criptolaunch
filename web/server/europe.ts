import { readFileSync, statSync, writeFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { createMatchChain } from "./chain.ts";
import { startMatchServer } from "./index.ts";

const disk = "/var/data/football-heads";
const seed = Buffer.from(process.env.EUROPE_REFEREE_SEED ?? "", "base64");
if (seed.length !== 32) throw new Error("The European referee seed is missing.");
if (statSync(disk).dev === statSync("/").dev) throw new Error("The European match disk is not mounted.");
if (process.env.SOLANA_CLUSTER !== "mainnet-beta" || process.env.ELIGIBILITY_MODE !== "declaration") {
  throw new Error("The European referee requires Solana Mainnet and wallet eligibility declarations.");
}

const referee = Keypair.fromSeed(seed);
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
  MAINNET_AUTOMATIC_SETTLEMENT_ENABLED: "false",
  PLAY_BALANCE_ENABLED: "false",
};
const chain = await createMatchChain(env);
if (!chain.config.wagersEnabled) throw new Error("The European referee could not verify the Mainnet escrow program.");

const app = await startMatchServer({ env, chain });
console.log("Europe match server online with persistent match storage.");
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void app.close().then(() => process.exit()); });
}
