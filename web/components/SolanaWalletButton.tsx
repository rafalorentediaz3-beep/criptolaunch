"use client";

import { useEffect, useState } from "react";
import { Wallet as WalletIcon, X, ExternalLink } from "lucide-react";
import type { Wallet } from "@wallet-standard/base";
import { useSolanaWallet } from "./SolanaWalletProvider";
import { formatSol, formatSolDisplay, parseSol } from "@/lib/solana/amounts";
import { explorerUrl, PLAY_BALANCE_ENABLED } from "@/lib/solana/config";
import { DepositRecovery } from "./DepositRecovery";
import { useWalletRewardClaim, WalletRewardClaim } from "./WalletRewardClaim";
import { COMMON_WALLETS, walletName } from "@/lib/solana/wallet-discovery";

export function SolanaWalletButton({ balance, initiallyOpen = false }: { balance?: { text: string; title: string }; initiallyOpen?: boolean } = {}) {
  const { wallets, account, wallet, connect, connectMetaMask, disconnect, error, busy, depositedSol, depositsUnavailable, refreshDeposits,
    playBalance, playBalanceUnavailable, changePlayBalance } = useSolanaWallet();
  const [open, setOpen] = useState(initiallyOpen);
  const [choosing, setChoosing] = useState(false);
  const [funds, setFunds] = useState<"deposit" | "withdraw" | null>(null);
  const [amount, setAmount] = useState("");
  const [fundError, setFundError] = useState("");
  const [receipt, setReceipt] = useState<{ owner: string; signature: string } | null>(null);
  const available = playBalance?.lamports ?? 0n;
  const rewards = useWalletRewardClaim(account?.address, open && !choosing);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  }, [open]);
  function select(selected?: Wallet) {
    void (selected ? connect(selected) : connectMetaMask()).then(() => { setOpen(false); setChoosing(false); }).catch(() => {});
  }
  function selectFunds(kind: "deposit" | "withdraw" | null) {
    setFunds(kind); setAmount(""); setFundError(""); setReceipt(null);
  }
  async function updateFunds(type: "deposit" | "withdraw" | "revoke" | "close") {
    if (!account || busy) return;
    setFundError(""); setReceipt(null);
    try {
      const operation = type === "deposit" || type === "withdraw" ? { type, lamports: parseSol(amount) } as const : { type } as const;
      if (operation.type === "withdraw" && operation.lamports > available) throw new Error("This amount exceeds your available play balance.");
      const signature = await changePlayBalance(operation);
      setReceipt({ owner: account.address, signature }); setAmount("");
    } catch (cause) { setFundError(cause instanceof Error ? cause.message : "Could not update your play balance."); }
  }
  const extras = wallets.filter(item => !COMMON_WALLETS.some(common => walletName(common.name) === walletName(item.name)));
  return <>
    <button type="button" onClick={() => { setChoosing(false); selectFunds(null); setOpen(true); }} disabled={busy}
      className={balance ? "wallet-trigger header-sol-balance" : "wallet-trigger"} aria-haspopup="dialog"
      title={balance?.title} aria-label={balance ? `Open wallet · ${balance.title}` : undefined}>
      <WalletIcon size={17} aria-hidden="true" />
      {balance ? <span className="header-sol-amount">{balance.text}</span>
        : busy ? "Check your wallet…" : account ? `${account.address.slice(0, 4)}…${account.address.slice(-4)}`
          : <span className="wallet-connect-label">Connect <span>wallet</span></span>}
    </button>
    {open && <div className="wallet-overlay" onClick={() => setOpen(false)}>
      <section role="dialog" aria-modal="true" aria-labelledby="wallet-title" className="wallet-dialog" onClick={event => event.stopPropagation()}>
        <div className="wallet-dialog-heading"><h2 id="wallet-title">{account && !choosing ? "Your Solana wallet" : "Choose your wallet"}</h2><button type="button" onClick={() => setOpen(false)} aria-label="Close wallets"><X size={21} /></button></div>
        <p>Football Heads uses SOL on Solana for stakes, prizes and refunds. Confirm deposits and any manual claims in your wallet.</p>
        {account && !choosing ? <div className="wallet-account"><strong>{wallet?.name}</strong><p>{account.address}</p>
          <div className="wallet-balance-row"><div><span>{PLAY_BALANCE_ENABLED ? "Available play balance" : "Deposited in Football Heads"}</span><strong>{PLAY_BALANCE_ENABLED
            ? playBalance !== undefined ? `${formatSolDisplay(available)} SOL` : playBalanceUnavailable ? "Play balance unavailable" : "Checking play balance…"
            : depositedSol !== null ? `${formatSolDisplay(depositedSol)} SOL` : depositsUnavailable ? "Deposits unavailable" : "Checking deposits…"}</strong>
            {PLAY_BALANCE_ENABLED && depositedSol !== null && depositedSol > 0n && <span>{formatSolDisplay(depositedSol)} SOL locked in matches</span>}</div><button type="button" className="text-action" onClick={refreshDeposits}>Refresh</button></div>
          <div className="wallet-funds-actions" role="group" aria-label="SOL in Football Heads">
            <button type="button" className="arena-button" aria-pressed={funds === "deposit"} onClick={() => selectFunds("deposit")}>Deposit SOL</button>
            <button type="button" className="arena-button secondary" aria-pressed={funds === "withdraw"} onClick={() => selectFunds("withdraw")}>Withdraw SOL</button>
          </div>
          {funds && <section className="wallet-funds-panel">
            {PLAY_BALANCE_ENABLED && <form className="wallet-balance-form" onSubmit={event => { event.preventDefault(); void updateFunds(funds); }}>
              <p>{funds === "deposit" ? "Add SOL to your play balance before choosing a match. The first deposit funds a refundable Solana account reserve." : "Withdraw available SOL to this connected wallet. Stakes locked in matches are handled by the match escrow."}</p>
              <label className="arena-field">Amount in SOL<input inputMode="decimal" required value={amount} onChange={event => setAmount(event.target.value.replace(",", "."))} /></label>
              <div className="wallet-funds-actions">
                <button className="arena-button" disabled={busy || playBalance === undefined || funds === "withdraw" && available === 0n}>{busy ? "Check your wallet…" : funds === "deposit" ? "Confirm deposit" : "Confirm withdrawal"}</button>
                {funds === "withdraw" && available > 0n && <button type="button" className="arena-button secondary" disabled={busy} onClick={() => setAmount(formatSol(available))}>Max</button>}
              </div>
              {fundError && <p role="alert" className="wallet-error">{fundError}</p>}
              {receipt?.owner === account.address && <a className="text-action" target="_blank" rel="noopener noreferrer" href={explorerUrl(receipt.signature)}>View confirmed transaction</a>}
            </form>}
            {PLAY_BALANCE_ENABLED && funds === "withdraw" && playBalance && <div className="wallet-vault-actions">
              {playBalance.delegate && <button type="button" className="text-action" disabled={busy} onClick={() => { void updateFunds("revoke"); }}>Revoke play authorization</button>}
              {!playBalance.delegate && available === 0n && <button type="button" className="text-action" disabled={busy} onClick={() => { void updateFunds("close"); }}>Close play balance and recover reserve</button>}
            </div>}
            {!PLAY_BALANCE_ENABLED && <p>{funds === "deposit" ? "Choose a SOL match and confirm your deposit when your opponent joins." : "Check prize payments in your match result or recover eligible deposits below. Payment goes to the wallet that played."}</p>}
            <a className="text-action" href="/?mode=online#play" onClick={event => {
              const target = funds === "withdraw"
                ? document.querySelector(".online-main .result-panel") ?? document.getElementById("online-access")
                : document.querySelector(".online-main .funding-panel") ?? document.getElementById("online-access");
              if (!target) return;
              event.preventDefault(); setOpen(false);
              requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
            }}>{funds === "deposit" ? "Open SOL matches" : "Open online lobby"}</a>
            {funds === "withdraw" && <DepositRecovery key={account.address} initiallyOpen />}
          </section>}
          <WalletRewardClaim wallet={account.address} rewards={rewards} />
          <div><button type="button" className="arena-button" disabled={busy} onClick={() => setChoosing(true)}>Change wallet</button><button type="button" className="arena-button secondary" disabled={busy} onClick={() => { void disconnect().then(() => setOpen(false)).catch(() => {}); }}>Disconnect</button></div></div> : <div className="wallet-options">
          {COMMON_WALLETS.map(common => {
            const detected = wallets.find(item => walletName(item.name) === walletName(common.name));
            const contents = <><span className="wallet-option-icon" style={{backgroundColor:common.color}}>{detected ? <img src={detected.icon} alt="" /> : common.mark}</span><span className="wallet-option-name">{common.name}</span><span className="wallet-option-state">{detected ? "Detected" : common.name === "MetaMask" ? "Connect" : "Get wallet"}</span></>;
            return detected || common.name === "MetaMask" ? <button key={common.name} data-wallet-name={common.name} type="button" disabled={busy} onClick={() => select(detected)}>{contents}</button> : <a key={common.name} data-wallet-name={common.name} href={common.url} target="_blank" rel="noopener noreferrer" aria-label={`Get ${common.name}`}>{contents}<ExternalLink size={13} aria-hidden="true" /></a>;
          })}
          {extras.length > 0 && <p className="wallet-options-label">Other detected wallets</p>}
          {extras.map(item => <button key={item.name} data-wallet-name={item.name} type="button" disabled={busy} onClick={() => select(item)}><span className="wallet-option-icon"><img src={item.icon} alt="" /></span><span className="wallet-option-name">{item.name}</span><span className="wallet-option-state">Detected</span></button>)}
          <p className="wallet-help">Use a Solana account. On mobile, open this website in your wallet’s browser. Other compatible wallets appear automatically.</p>
        </div>}
        {(!account || choosing) && <WalletRewardClaim rewards={rewards} />}
        {error && <p role="alert" className="wallet-error">{error}</p>}
        <p className="wallet-private">Your private keys and recovery phrase stay in your wallet.</p>
      </section>
    </div>}
  </>;
}
