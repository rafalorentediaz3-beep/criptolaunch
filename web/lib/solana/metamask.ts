import type { Wallet } from "@wallet-standard/base";
import { SOLANA_CLUSTER, SOLANA_RPC_URL } from "./config";

let walletPromise: Promise<Wallet> | null = null;
export function metaMaskWallet(): Promise<Wallet> {
  if (!walletPromise) walletPromise = import("@metamask/connect-solana").then(async ({ createSolanaClient }) => {
    const network = SOLANA_CLUSTER === "mainnet-beta" ? "mainnet" : "devnet";
    const client = await createSolanaClient({
      dapp: { name: "Football Heads", url: window.location.origin },
      api: { supportedNetworks: { [network]: SOLANA_RPC_URL } }, skipAutoRegister: true,
    });
    return client.getWallet();
  }).catch((error) => { walletPromise = null; throw error; });
  return walletPromise;
}
