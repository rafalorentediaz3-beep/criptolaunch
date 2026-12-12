import { Connection } from "@solana/web3.js";
import type { SolanaCluster } from "./config.ts";
import { MAINNET_ENDPOINTS, resilientRpcFetch, verifiedMainnetEndpoints } from "./transport.mjs";

const connections = new Map<string, Promise<Connection>>();

export function escrowScanConnection(cluster: SolanaCluster, configured?: string) {
  // Prefer a configured indexed RPC, then the official mainnet RPC over non-indexed public fallbacks.
  const endpoint = !configured || MAINNET_ENDPOINTS.includes(configured) ? MAINNET_ENDPOINTS[1] : configured;
  return rpcConnection(cluster, cluster === "mainnet-beta" ? endpoint : configured);
}

export function rpcConnection(cluster: SolanaCluster, configured?: string): Promise<Connection> {
  const endpoint = configured || (cluster === "mainnet-beta" ? MAINNET_ENDPOINTS[0] : cluster === "localnet" ? "http://127.0.0.1:8899" : "https://api.devnet.solana.com");
  const key = `${cluster}:${endpoint}`;
  let pending = connections.get(key);
  if (!pending) {
    pending = (async () => {
      if (cluster !== "mainnet-beta") return new Connection(endpoint, "finalized");
      const endpoints = await verifiedMainnetEndpoints([...new Set([endpoint, ...MAINNET_ENDPOINTS])]);
      return new Connection(endpoints[0], { commitment: "finalized", disableRetryOnRateLimit: true, fetch: resilientRpcFetch(endpoints) });
    })().catch((error) => { connections.delete(key); throw error; });
    connections.set(key, pending);
  }
  return pending;
}
