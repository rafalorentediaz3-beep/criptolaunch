import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import type { Wallet, WalletAccount } from "@wallet-standard/base";

export const COMMON_WALLETS = [
  { name: "Phantom", url: "https://phantom.com/download", color: "#6953bf", mark: "P" },
  { name: "MetaMask", url: "https://metamask.io/download/", color: "#bf5825", mark: "M" },
  { name: "Solflare", url: "https://www.solflare.com/download", color: "#c46716", mark: "S" },
  { name: "Backpack", url: "https://backpack.app/", color: "#bd3542", mark: "B" },
  { name: "Trust Wallet", url: "https://trustwallet.com/download", color: "#2862ce", mark: "T" },
] as const;
const chains = ["solana:mainnet", "solana:devnet", "solana:testnet", "solana:localnet"] as const;
type InjectedProvider = {
  publicKey?: PublicKey | null;
  connect: (options?: { onlyIfTrusted?: boolean }) => Promise<{publicKey?: PublicKey} | void>;
  disconnect?: () => Promise<void>;
  signMessage: (message: Uint8Array) => Promise<Uint8Array | {signature: Uint8Array}>;
  signTransaction: (transaction: VersionedTransaction) => Promise<VersionedTransaction>;
  on?: (event: string, callback: (key?: PublicKey | null) => void) => void;
};
const adapters = new WeakMap<object, Wallet>();
export const walletName = (name: string) => name.toLowerCase().replace(/[\s_-]/g, "");

export function compatibleSolanaWallet(wallet: Wallet) {
  const features = wallet.features as Record<string, {supportedTransactionVersions?: readonly (number | string)[]} | undefined>;
  return wallet.chains.some(chain => chain.startsWith("solana:")) && !!features["standard:connect"]
    && (!!features["solana:signIn"] || !!features["solana:signMessage"])
    && [features["solana:signTransaction"], features["solana:signAndSendTransaction"]].some(feature => feature?.supportedTransactionVersions?.includes(0));
}

function injectedWallet(name: string, source: unknown): Wallet | null {
  if (!source || typeof source !== "object") return null;
  const provider = source as InjectedProvider;
  if (typeof provider.connect !== "function" || typeof provider.signMessage !== "function" || typeof provider.signTransaction !== "function") return null;
  const cached = adapters.get(provider);
  if (cached) return cached;
  const accounts: WalletAccount[] = [];
  const listeners = new Set<(event: {accounts: WalletAccount[]}) => void>();
  const accountFor = (key: PublicKey): WalletAccount => {
    const publicKey = new PublicKey(key.toBase58());
    return { address: publicKey.toBase58(), publicKey: publicKey.toBytes(), chains, features: ["solana:signMessage", "solana:signTransaction"] };
  };
  const publish = (key: PublicKey | null | undefined = provider.publicKey) => {
    accounts.splice(0, accounts.length, ...(key ? [accountFor(key)] : []));
    for (const listener of listeners) listener({accounts:[...accounts]});
  };
  provider.on?.("accountChanged", key => publish(key));
  provider.on?.("disconnect", () => publish(null));
  const profile = COMMON_WALLETS.find(item => item.name === name)!;
  const icon = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="${profile.color}"/><text x="20" y="27" text-anchor="middle" font-size="24" font-family="sans-serif" fill="white">${profile.mark}</text></svg>`)}` as const;
  const wallet = { version:"1.0.0", name, icon, chains, accounts, features: {
    "standard:connect": {version:"1.0.0",connect:async ({silent=false}: {silent?:boolean}={}) => {
      const result = await provider.connect(silent ? {onlyIfTrusted:true} : undefined);
      const key = result?.publicKey || provider.publicKey;
      if (!key) throw new Error(`${name} did not provide a Solana account.`);
      publish(key); return {accounts:[...accounts]};
    }},
    "standard:disconnect": {version:"1.0.0",disconnect:async () => { await provider.disconnect?.(); publish(null); }},
    "standard:events": {version:"1.0.0",on:(_event:"change", listener:(event:{accounts:WalletAccount[]})=>void) => {listeners.add(listener);return()=>listeners.delete(listener);}},
    "solana:signMessage": {version:"1.0.0",signMessage:async (...inputs:{message:Uint8Array}[])=>Promise.all(inputs.map(async ({message})=>{
      const result = await provider.signMessage(message);
      return {signedMessage:message,signature:result instanceof Uint8Array ? result : result.signature,signatureType:"ed25519"};
    }))},
    "solana:signTransaction": {version:"1.0.0",supportedTransactionVersions:[0],signTransaction:async (...inputs:{transaction:Uint8Array}[])=>Promise.all(inputs.map(async ({transaction})=>{
      const signed = await provider.signTransaction(VersionedTransaction.deserialize(transaction));
      return {signedTransaction:signed.serialize()};
    }))},
  }} as unknown as Wallet;
  adapters.set(provider, wallet); return wallet;
}

export function discoverSolanaWallets(standard: readonly Wallet[], browser: Record<string, unknown>) {
  const phantom = browser.phantom as {solana?:unknown} | undefined;
  const backpack = browser.backpack as {solana?:unknown} | undefined;
  const injected = [injectedWallet("Phantom", phantom?.solana), injectedWallet("Solflare", browser.solflare), injectedWallet("Backpack", backpack?.solana || backpack)].filter((wallet): wallet is Wallet => !!wallet);
  const selected = new Map<string, Wallet>();
  for (const wallet of [...standard.filter(compatibleSolanaWallet), ...injected]) {
    const name = walletName(wallet.name);
    const existing = selected.get(name);
    if (!existing || (!("solana:signTransaction" in existing.features) && "solana:signTransaction" in wallet.features)) selected.set(name, wallet);
  }
  return [...selected.values()];
}
