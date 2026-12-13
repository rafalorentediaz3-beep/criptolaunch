export type SolanaCluster = "devnet" | "mainnet-beta" | "localnet";
export const SOLANA_CLUSTER: SolanaCluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta"
  ? "mainnet-beta" : process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "localnet" ? "localnet" : "devnet";
export const SOLANA_CHAIN = SOLANA_CLUSTER === "mainnet-beta" ? "solana:mainnet" : SOLANA_CLUSTER === "localnet" ? "solana:localnet" : "solana:devnet";
export const ESCROW_PROGRAM_ID = process.env.NEXT_PUBLIC_SOLANA_ESCROW_PROGRAM_ID || "";
export const PLAY_BALANCE_ENABLED = process.env.NEXT_PUBLIC_SOLANA_PLAY_BALANCE_ENABLED === "true";
export const SOLANA_RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL || (SOLANA_CLUSTER === "mainnet-beta"
  ? "https://api.mainnet-beta.solana.com" : SOLANA_CLUSTER === "localnet" ? "http://127.0.0.1:8899" : "https://api.devnet.solana.com");

export type MatchRegion = "us" | "eu";
const europeMatchServer = process.env.NEXT_PUBLIC_MATCH_SERVER_EU_URL;
export const EUROPE_MATCH_AVAILABLE = SOLANA_CLUSTER === "mainnet-beta" && !!europeMatchServer;

export function matchRegion(search: string): MatchRegion {
  const query = new URLSearchParams(search);
  return EUROPE_MATCH_AVAILABLE && query.get("region") === "eu" && !query.has("challenge") ? "eu" : "us";
}

export function matchServerUrl(region: MatchRegion = "us"): string {
  const configured = region === "eu" ? europeMatchServer : process.env.NEXT_PUBLIC_MATCH_SERVER_URL;
  if (region === "eu" && !configured) return "";
  if (configured) {
    const url = new URL(configured);
    if (url.protocol !== "wss:" && !(url.protocol === "ws:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
      throw new Error("El servidor de partidas debe usar WSS.");
    }
    return url.toString();
  }
  if (typeof window === "undefined") return "";
  return ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? "ws://127.0.0.1:8787" : `wss://${window.location.host}/api/online/socket`;
}

export function explorerUrl(value: string, kind: "tx" | "address" = "tx") {
  const query = SOLANA_CLUSTER === "mainnet-beta" ? "" : SOLANA_CLUSTER === "localnet"
    ? "?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899" : "?cluster=devnet";
  return `https://explorer.solana.com/${kind}/${encodeURIComponent(value)}${query}`;
}
