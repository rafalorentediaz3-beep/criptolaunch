"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import type { StandardConnectFeature, StandardDisconnectFeature, StandardEventsFeature } from "@wallet-standard/features";
import type { SolanaSignInFeature, SolanaSignInInput, SolanaSignInOutput, SolanaSignMessageFeature, SolanaSignTransactionFeature, SolanaSignAndSendTransactionFeature } from "@solana/wallet-standard-features";
import { createSignInMessage } from "@solana/wallet-standard-util";
import { ComputeBudgetProgram, Connection, PublicKey, SystemProgram, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { ESCROW_PROGRAM_ID, PLAY_BALANCE_ENABLED, SOLANA_CHAIN, SOLANA_CLUSTER, SOLANA_RPC_URL } from "@/lib/solana/config";
import { DISCRIMINATORS, prepareTransaction, readWalletEscrows, walletEscrowBalance } from "@/lib/solana/escrow";
import { assertSolanaNetwork } from "@/lib/solana/network";
import type { Ticket, TransactionOffer } from "@/lib/online/protocol";
import { preservesPlayBalanceOperation, verifyTransactionOffer } from "@/lib/solana/transactions";
import { MAX_NETWORK_FEE_LAMPORTS, PLATFORM_TREASURY, TREASURY_RESERVE_OPERATOR, treasuryReserveShortfall } from "@/lib/solana/fees";
import { escrowScanConnection, rpcConnection } from "@/lib/solana/rpc";
import { confirmDeploymentSignature } from "@/lib/solana/transport.mjs";
import { metaMaskWallet } from "@/lib/solana/metamask";
import { discoverSolanaWallets, walletName } from "@/lib/solana/wallet-discovery";
import { encodeBase58 } from "@/lib/solana/signature";
import { playBalanceInstruction, PLAY_BALANCE_OPERATIONS, readPlayBalance } from "@/lib/solana/play-balance";
import { signOutPlayer } from "@/lib/online/players-client";

type Features = Partial<StandardConnectFeature & StandardDisconnectFeature & StandardEventsFeature & SolanaSignInFeature & SolanaSignMessageFeature & SolanaSignTransactionFeature & SolanaSignAndSendTransactionFeature>;
type WalletContext = {
  wallets: readonly Wallet[]; wallet: Wallet | null; account: WalletAccount | null; busy: boolean; error: string;
  depositedSol: bigint | null; depositsUnavailable: boolean; refreshDeposits: () => void;
  playBalance: Awaited<ReturnType<typeof readPlayBalance>> | undefined;
  playBalanceUnavailable: boolean;
  changePlayBalance: (operation: Parameters<typeof playBalanceInstruction>[2]) => Promise<string>;
  restoreTreasuryReserve: (approvedLamports: number) => Promise<string>;
  connect: (wallet: Wallet) => Promise<void>; disconnect: () => Promise<void>;
  connectMetaMask: () => Promise<void>;
  signIn: (input: SolanaSignInInput) => Promise<SolanaSignInOutput>;
  sendInstruction: (instruction: TransactionInstruction) => Promise<string>;
  sendPreparedTransaction: (offer: TransactionOffer, ticket: Ticket, result?: { outcome: number; hash: string }) => Promise<string>;
};
const Context = createContext<WalletContext | null>(null);
const supported = (account: WalletAccount) => account.chains.includes(SOLANA_CHAIN) || (SOLANA_CLUSTER === "localnet" && account.chains.includes("solana:devnet"));
const SELECTED_WALLET_KEY = "cabezones:solana-wallet";

export function hasRememberedSolanaWallet() {
  try { return !!window.localStorage.getItem(SELECTED_WALLET_KEY); }
  catch { return false; }
}

export function SolanaWalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [account, setAccount] = useState<WalletAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const address = account?.address;
  const [depositSnapshot, setDepositSnapshot] = useState<{ address: string; lamports: bigint | null } | null>(null);
  const [playSnapshot, setPlaySnapshot] = useState<{ address: string; value?: Awaited<ReturnType<typeof readPlayBalance>> } | null>(null);
  const [depositRefresh, setDepositRefresh] = useState(0);
  const refreshDeposits = useCallback(() => setDepositRefresh(value => value + 1), []);
  const currentDeposits = address && depositSnapshot?.address === address ? depositSnapshot : null;
  const currentPlay = address && playSnapshot?.address === address ? playSnapshot : null;
  const pending = useRef(false);
  const autoConnectAttempted = useRef(false);
  const selectionVersion = useRef(0);
  useEffect(() => {
    const registry = getWallets();
    const refresh = () => {
      const withPhantom = discoverSolanaWallets(registry.get(), window as unknown as Record<string, unknown>);
      setWallets(withPhantom);
      if (autoConnectAttempted.current || typeof window === "undefined") return;
      let preferred = "";
      try { preferred = window.localStorage.getItem(SELECTED_WALLET_KEY) || ""; } catch { /* Private browsing may disable storage. */ }
      if (!preferred) return;
      const selected = withPhantom.find((item) => item.name === preferred);
      const connectFeature = selected && (selected.features as Features)["standard:connect"];
      if (!selected || !connectFeature) return;
      const approved = selected.accounts.find(supported);
      // MetaMask Connect may open a session request even when passed silent:true.
      if (walletName(selected.name).startsWith("metamask") && !approved) return;
      autoConnectAttempted.current = true;
      const version = selectionVersion.current;
      void (async () => {
        const selectedAccount = approved || (await connectFeature.connect({ silent: true })).accounts.find(supported);
        if (selectionVersion.current !== version) return;
        if (!selectedAccount || new PublicKey(selectedAccount.publicKey).toBase58() !== selectedAccount.address) return;
        setWallet(selected); setAccount(selectedAccount);
      })().catch(() => { /* Silent reconnect must never open a wallet prompt. */ });
    };
    refresh(); const unregister = registry.on("register", refresh); const remove = registry.on("unregister", refresh);
    const timers = [100, 500, 1500, 4000].map(delay => setTimeout(refresh, delay));
    window.addEventListener("focus", refresh);
    return () => { unregister(); remove(); timers.forEach(clearTimeout); window.removeEventListener("focus", refresh); };
  }, []);
  useEffect(() => {
    if (!wallet) return;
    const events = (wallet.features as Features)["standard:events"];
    return events?.on("change", ({ accounts }) => {
      if (accounts) {
        const next = accounts.find((item) => item.address === account?.address && supported(item)) || accounts.find(supported) || null;
        if (next?.address !== account?.address) setDepositSnapshot(null);
        setAccount(next);
      }
    });
  }, [wallet, account?.address]);

  useEffect(() => {
    if (!address || !ESCROW_PROGRAM_ID) return;
    const walletAddress = address;
    let disposed = false;
    let reading = false;
    async function read() {
      if (disposed || reading || document.visibilityState === "hidden") return;
      reading = true;
      try {
        await Promise.allSettled([
          escrowScanConnection(SOLANA_CLUSTER, SOLANA_RPC_URL).then(rpc => readWalletEscrows(rpc, ESCROW_PROGRAM_ID, walletAddress)).then(accounts => {
            if (!disposed) setDepositSnapshot({ address: walletAddress, lamports: walletEscrowBalance(accounts, walletAddress) });
          }).catch(() => { if (!disposed) setDepositSnapshot({ address: walletAddress, lamports: null }); }),
          PLAY_BALANCE_ENABLED && rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL).then(rpc => readPlayBalance(rpc, ESCROW_PROGRAM_ID, walletAddress)).then(value => {
            if (!disposed) setPlaySnapshot({ address: walletAddress, value });
          }).catch(() => { if (!disposed) setPlaySnapshot({ address: walletAddress }); }),
        ]);
      } finally { reading = false; }
    }
    void read();
    const timer = window.setInterval(read, 45_000);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [address, depositRefresh]);

  async function connect(selected: Wallet | null) {
    if (pending.current) return;
    autoConnectAttempted.current = true; selectionVersion.current++;
    pending.current = true; setBusy(true); setError("");
    try {
      if (!selected) selected = wallets.find(item => /meta\s*mask/i.test(item.name)) || await metaMaskWallet();
      const feature = (selected.features as Features)["standard:connect"];
      if (!feature) throw new Error("This wallet does not support Wallet Standard.");
      const result = await feature.connect();
      const selectedAccount = result.accounts.find(supported);
      if (!selectedAccount) throw new Error(`The wallet does not provide an account for ${SOLANA_CLUSTER}.`);
      if (new PublicKey(selectedAccount.publicKey).toBase58() !== selectedAccount.address) throw new Error("The wallet address is invalid.");
      try { window.localStorage.setItem(SELECTED_WALLET_KEY, selected.name); } catch { /* Remembering is optional. */ }
      setDepositSnapshot(null); setWallet(selected); setAccount(selectedAccount); refreshDeposits();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not connect the wallet."); throw cause; }
    finally { pending.current = false; setBusy(false); }
  }
  async function disconnect() {
    if (pending.current) return;
    autoConnectAttempted.current = true; selectionVersion.current++;
    pending.current = true; setBusy(true);
    try {
      await Promise.all([
        (wallet?.features as Features | undefined)?.["standard:disconnect"]?.disconnect(),
        signOutPlayer().catch(() => undefined),
      ]);
    } finally {
      pending.current = false; setBusy(false);
      setDepositSnapshot(null); setAccount(null); setWallet(null); setError("");
      try { window.localStorage.removeItem(SELECTED_WALLET_KEY); } catch { /* Storage is optional. */ }
    }
  }
  async function connectMetaMask() {
    try { await connect(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not connect MetaMask."); throw cause; }
  }
  async function signIn(input: SolanaSignInInput): Promise<SolanaSignInOutput> {
    if (!wallet || !account) throw new Error("Connect your wallet first.");
    if (input.domain !== window.location.host || input.uri !== window.location.origin || input.address !== account.address || input.chainId !== SOLANA_CHAIN) throw new Error("The sign-in request does not match this website, wallet or network.");
    if (!input.nonce || !input.expirationTime || Date.parse(input.expirationTime) <= Date.now()) throw new Error("The sign-in request has expired.");
    if (pending.current) throw new Error("Complete the pending request in your wallet first.");
    pending.current = true; setBusy(true);
    try {
      const features = wallet.features as Features;
      const feature = features["solana:signIn"];
      if (feature) {
        const [output] = await feature.signIn({ ...input, ...(feature.version === "1.1.0" ? { useOffchainMessage: { messageVersion: 1 as const } } : {}) });
        if (!output || output.account.address !== account.address) throw new Error("The wallet changed during sign-in.");
        return output;
      }
      const sign = features["solana:signMessage"];
      if (!sign) throw new Error("Your wallet does not support signing login messages.");
      const message = createSignInMessage({ ...input, domain: input.domain, address: account.address });
      const [output] = await sign.signMessage({ account, message });
      if (!output) throw new Error("No signature was received.");
      return { account, ...output };
    } finally { pending.current = false; setBusy(false); }
  }
  async function sendInstruction(instruction: TransactionInstruction) {
    if (!wallet || !account) throw new Error("Connect your wallet first.");
    if (!ESCROW_PROGRAM_ID || instruction.programId.toBase58() !== ESCROW_PROGRAM_ID) throw new Error("The escrow program is not configured on this website.");
    const allowed = [DISCRIMINATORS.create, DISCRIMINATORS.fund, DISCRIMINATORS.cancel, DISCRIMINATORS.expire, DISCRIMINATORS.close];
    const matches = (prefix: readonly number[]) => prefix.every((byte, i) => instruction.data[i] === byte);
    const isPlayBalance = PLAY_BALANCE_ENABLED && Object.values(PLAY_BALANCE_OPERATIONS).some(matches);
    if (!isPlayBalance && !allowed.some(matches)) throw new Error("Wallet operation not allowed.");
    const features = wallet.features as Features;
    const signFeature = features["solana:signTransaction"];
    const sendFeature = features["solana:signAndSendTransaction"];
    if (!signFeature?.supportedTransactionVersions.includes(0) && (!sendFeature || !sendFeature.supportedTransactionVersions.includes(0))) throw new Error("This wallet does not support the required transactions.");
    if (pending.current) throw new Error("Complete the pending request in your wallet first.");
    pending.current = true; setBusy(true);
    try {
      const connection = await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
      const genesis = await connection.getGenesisHash();
      assertSolanaNetwork(SOLANA_CLUSTER, genesis);
      const instructions = isPlayBalance
        ? [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }), instruction]
        : instruction;
      const { transaction, lifetime } = await prepareTransaction(connection, instructions, account.address);
      const signature = await submitWalletTransaction(features, account, transaction, lifetime, connection, isPlayBalance);
      refreshDeposits();
      return signature;
    } finally { pending.current = false; setBusy(false); }
  }
  async function sendPreparedTransaction(offer: TransactionOffer, ticket: Ticket, result?: { outcome: number; hash: string }) {
    if (!wallet || !account) throw new Error("Connect your wallet first.");
    if (!ESCROW_PROGRAM_ID || ticket.programId !== ESCROW_PROGRAM_ID || ticket.cluster !== SOLANA_CLUSTER) throw new Error("The escrow belongs to another program or network.");
    if (pending.current) throw new Error("Complete the pending request in your wallet first.");
    pending.current = true; setBusy(true);
    try {
      const connection = await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
      assertSolanaNetwork(SOLANA_CLUSTER, await connection.getGenesisHash());
      const transaction = await verifyTransactionOffer(offer, ticket, account.address, result);
      const fee = (await connection.getFeeForMessage(transaction.message, "confirmed")).value;
      if (fee === null || fee > MAX_NETWORK_FEE_LAMPORTS || fee !== offer.networkFeeLamports) throw new Error("The network fee changed or exceeds the limit. Request the operation again.");
      const simulation = await connection.simulateTransaction(transaction, { commitment: "confirmed", sigVerify: false });
      if (simulation.value.err) throw new Error("Deposit or claim simulation failed. No signature was requested.");
      const signature = await submitWalletTransaction(wallet.features as Features, account, transaction, offer, connection, offer.action === "create");
      refreshDeposits();
      return signature;
    } finally { pending.current = false; setBusy(false); }
  }
  async function changePlayBalance(operation: Parameters<typeof playBalanceInstruction>[2]) {
    if (!PLAY_BALANCE_ENABLED || !account || !ESCROW_PROGRAM_ID) throw new Error("Play balance is unavailable.");
    return sendInstruction(playBalanceInstruction(ESCROW_PROGRAM_ID, account.address, operation));
  }
  async function restoreTreasuryReserve(approvedLamports: number) {
    if (!wallet || !account || account.address !== TREASURY_RESERVE_OPERATOR || SOLANA_CLUSTER !== "mainnet-beta") {
      throw new Error("Connect the Football Heads operator wallet to restore the reserve.");
    }
    if (pending.current) throw new Error("Complete the pending request in your wallet first.");
    pending.current = true; setBusy(true);
    try {
      const connection = await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
      assertSolanaNetwork(SOLANA_CLUSTER, await connection.getGenesisHash());
      const lamports = await treasuryReserveShortfall(connection);
      if (lamports === 0 || lamports !== approvedLamports) throw new Error("The fee wallet reserve changed. Refresh its balance before sending.");
      const instruction = SystemProgram.transfer({ fromPubkey: new PublicKey(account.address), toPubkey: new PublicKey(PLATFORM_TREASURY), lamports });
      const instructions = [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 0 }), instruction];
      const { transaction, lifetime } = await prepareTransaction(connection, instructions, account.address);
      const fee = (await connection.getFeeForMessage(transaction.message, "confirmed")).value;
      if (fee === null || fee > MAX_NETWORK_FEE_LAMPORTS) throw new Error("The network fee is unavailable or exceeds the limit.");
      return await submitWalletTransaction(wallet.features as Features, account, transaction, lifetime, connection, true);
    } finally { pending.current = false; setBusy(false); }
  }
  return <Context.Provider value={{ wallets, wallet, account, busy, error, depositedSol: currentDeposits?.lamports ?? null, depositsUnavailable: !ESCROW_PROGRAM_ID || currentDeposits?.lamports === null,
    playBalance: currentPlay?.value, playBalanceUnavailable: !!currentPlay && currentPlay.value === undefined, changePlayBalance, restoreTreasuryReserve,
    refreshDeposits, connect, connectMetaMask, disconnect, signIn, sendInstruction, sendPreparedTransaction }}>{children}</Context.Provider>;
}

async function submitWalletTransaction(features: Features, account: WalletAccount, transaction: VersionedTransaction,
  lifetime: { blockhash: string; lastValidBlockHeight: number }, connection: Connection, allowPlayBalanceFeeAdjustment = false) {
  const signFeature = features["solana:signTransaction"];
  const sendFeature = features["solana:signAndSendTransaction"];
  let signature: string;
  if (signFeature?.supportedTransactionVersions.includes(0)) {
    const originalMessage = transaction.message.serialize();
    const [output] = await signFeature.signTransaction({ account, chain: SOLANA_CHAIN, transaction: transaction.serialize(), options: { preflightCommitment: "confirmed" } });
    if (!output) throw new Error("No signed transaction was received.");
    const signed = VersionedTransaction.deserialize(output.signedTransaction);
    if (signed.message.serialize().toString() !== originalMessage.toString()) {
      if (!allowPlayBalanceFeeAdjustment || !preservesPlayBalanceOperation(transaction, signed)) {
        throw new Error("The wallet changed the transaction. It was not sent by Football Heads.");
      }
      const fee = (await connection.getFeeForMessage(signed.message, "confirmed")).value;
      if (fee === null || fee > MAX_NETWORK_FEE_LAMPORTS) throw new Error("The wallet's network fee exceeds the limit or the transaction expired. Request a new transaction.");
      const simulation = await connection.simulateTransaction(signed, { commitment: "confirmed", sigVerify: true });
      if (simulation.value.err) throw new Error("The signed play balance transaction did not pass Solana's checks. It was not sent. Refresh your balance and try again.");
    }
    for (let i = 1; i < transaction.signatures.length; i++) {
      if (transaction.signatures[i].some((byte) => byte !== 0) && signed.signatures[i]?.toString() !== transaction.signatures[i].toString()) throw new Error("The wallet did not preserve the referee's signature.");
    }
    if (!signed.signatures[0]?.some(Boolean)) throw new Error("The wallet did not sign the transaction.");
    signature = encodeBase58(signed.signatures[0]);
    let sent: string | undefined;
    try { sent = await connection.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed", skipPreflight: false, maxRetries: 3 }); }
    catch { /* The RPC can accept the signed bytes before its response is lost. Check that signature below. */ }
    if (sent && sent !== signature) throw new Error("Solana returned an unexpected transaction signature.");
  } else if (sendFeature?.supportedTransactionVersions.includes(0)) {
    const [output] = await sendFeature.signAndSendTransaction({ account, chain: SOLANA_CHAIN, transaction: transaction.serialize(), options: { commitment: "confirmed", skipPreflight: false } });
    if (!output) throw new Error("No transaction was received.");
    signature = encodeBase58(output.signature);
  } else throw new Error("This wallet does not support the required transactions.");
  let confirmation;
  try { confirmation = await confirmDeploymentSignature(connection, signature, "finalized"); }
  catch { throw new Error(`Confirmation is pending. Check transaction ${signature} on Solana before trying again.`); }
  if (confirmation.value.err) throw new Error("The transaction was not confirmed successfully.");
  return signature;
}

export function useSolanaWallet() {
  const context = useContext(Context);
  if (!context) throw new Error("SolanaWalletProvider is unavailable.");
  return context;
}


