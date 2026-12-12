import type { SolanaCluster } from "./config.ts";

// Full getGenesisHash results from the public RPCs. CAIP chain identifiers use
// shortened hashes and must not be compared with this RPC response.
export const SOLANA_GENESIS_HASHES = {
  "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
} as const;

export function assertSolanaNetwork(cluster: SolanaCluster, genesis: string): void {
  const matches = cluster === "localnet"
    ? !!genesis && !Object.values(SOLANA_GENESIS_HASHES).some((hash) => hash === genesis)
    : genesis === SOLANA_GENESIS_HASHES[cluster];
  if (!matches) throw new Error("The RPC network does not match the selected network.");
}
