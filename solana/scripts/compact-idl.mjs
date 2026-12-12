import { readFile, writeFile } from "node:fs/promises";
import { PLATFORM_TREASURY } from "../../web/lib/solana/fees.ts";

// Anchor generates the shared layout; the compact program adds the fixed fee recipient.
const path = new URL("../target/idl/cabezones_escrow.json", import.meta.url);
const idl = JSON.parse(await readFile(path, "utf8"));
idl.metadata.version = "0.2.0";
idl.metadata.description = "Compact SOL escrow: 4% per deposit, non-refundable commission, player-paid transactions";
for (const instruction of idl.instructions) {
  if (!["create_match", "fund_match"].includes(instruction.name)) continue;
  if (!instruction.accounts.some((account) => account.name === "treasury")) {
    instruction.accounts.push({ name: "treasury", writable: true, address: PLATFORM_TREASURY });
  }
}
delete idl.errors; // The compact program returns standard Solana ProgramError values.
await writeFile(path, `${JSON.stringify(idl, null, 2)}\n`);
