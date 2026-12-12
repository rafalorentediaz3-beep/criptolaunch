"use client";

import { useEffect, useState } from "react";
import { useSolanaWallet } from "./SolanaWalletProvider";
import { formatSol, formatSolDisplay } from "@/lib/solana/amounts";
import { REWARD_NETWORK_FEE_ESTIMATE_LAMPORTS } from "@/lib/solana/fees";

type ClaimStatus = { availableLamports: string; heldLamports: string; requestedLamports: string | null; usedToday: boolean };
const endpoint = "/api/online/rewards";

export function useWalletRewardClaim(wallet: string | undefined, visible: boolean) {
  const { signIn, busy } = useSolanaWallet();
  const [snapshot, setSnapshot] = useState<{ wallet: string; status: ClaimStatus }>();
  const [message, setMessage] = useState<{ wallet: string; text: string }>();
  const [submitting, setSubmitting] = useState(false);
  const [unavailableWallet, setUnavailableWallet] = useState<string>();
  const status = snapshot?.wallet === wallet ? snapshot?.status : undefined;
  const checking = visible || Boolean(status?.requestedLamports);

  useEffect(() => {
    if (!wallet || !checking || submitting) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let refreshing = false;
    let lastProgressAt = 0;
    const address = wallet;
    async function refresh() {
      if (refreshing || controller.signal.aborted || document.hidden && !status?.requestedLamports) return;
      window.clearTimeout(timer);
      refreshing = true;
      try {
        const response = await fetch(`${endpoint}?wallet=${encodeURIComponent(address)}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Rewards unavailable");
        const result: ClaimStatus & { enabled: boolean } = await response.json();
        if (controller.signal.aborted) return;
        setUnavailableWallet(result.enabled ? undefined : address);
        setSnapshot(result.enabled ? { wallet: address, status: result } : undefined);
        if (result.requestedLamports && Date.now() - lastProgressAt >= 5000) {
          lastProgressAt = Date.now();
          await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
            signal: controller.signal, body: JSON.stringify({ action: "progress", wallet: address }) });
        }
      } catch {
        if (!controller.signal.aborted) setUnavailableWallet(address);
      }
      finally {
        refreshing = false;
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 2000);
      }
    }
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      controller.abort(); window.clearTimeout(timer); document.removeEventListener("visibilitychange", refresh);
    };
  }, [wallet, checking, submitting, status?.requestedLamports]);

  async function claim(address: string) {
    setSubmitting(true);
    setMessage(undefined);
    const post = async (payload: object) => {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: address, ...payload }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The claim could not be saved.");
      return data;
    };
    try {
      const { challenge, input } = await post({ action: "challenge" });
      const output = await signIn(input);
      const saved = await post({ action: "claim", challenge, signedMessage: Array.from(output.signedMessage),
        signature: Array.from(output.signature), format: output.signedMessageFormat });
      setSnapshot(current => current?.wallet === address ? { wallet: address, status: {
        ...current.status,
        availableLamports: (BigInt(current.status.availableLamports) > BigInt(saved.claim.lamports)
          ? BigInt(current.status.availableLamports) - BigInt(saved.claim.lamports) : 0n).toString(),
        usedToday: true, requestedLamports: saved.claim.lamports,
      } } : current);
    } catch (error) {
      setMessage({ wallet: address, text: error instanceof Error ? error.message : "The claim could not be saved." });
    } finally { setSubmitting(false); }
  }

  return { status, message: message?.wallet === wallet ? message?.text : undefined, busy, submitting,
    unavailable: Boolean(wallet && unavailableWallet === wallet), claim };
}

export function WalletRewardClaim({ wallet, rewards }: { wallet?: string; rewards: ReturnType<typeof useWalletRewardClaim> }) {
  const { status, busy, submitting, message, unavailable, claim } = rewards;
  const activeStatus = wallet ? status : undefined;
  const available = BigInt(activeStatus?.availableLamports ?? 0);
  const fee = BigInt(REWARD_NETWORK_FEE_ESTIMATE_LAMPORTS);
  const canClaim = !!wallet && !!activeStatus && !unavailable && !activeStatus.usedToday && !activeStatus.requestedLamports && available > fee;
  const net = canClaim ? available - fee : 0n;
  const amount = wallet && (unavailable || !activeStatus) ? "— SOL" : `${formatSolDisplay(net)} SOL`;
  return <section className="wallet-claim" aria-label="SOL rewards">
    <div className="wallet-claim-row">
      <button type="button" className="arena-button" disabled={!canClaim || busy || submitting} onClick={() => { if (wallet && canClaim) void claim(wallet); }}>
        {wallet && submitting ? "Submitting…" : "Claim SOL"}
      </button>
      <div className="wallet-claim-amount" role="status">
        <span>Available to withdraw</span>
        <strong title={canClaim ? `${formatSol(net)} SOL after the estimated network fee` : undefined}>{amount}</strong>
      </div>
    </div>
    {wallet && unavailable && <p>Rewards are temporarily unavailable.</p>}
    {canClaim && <p>{formatSol(net)} SOL after the estimated network fee.</p>}
    {available > 0n && available <= fee && <p>Your rewards stay saved until the balance covers the network fee.</p>}
    {activeStatus && activeStatus.heldLamports !== "0" && <p>{formatSol(activeStatus.heldLamports)} SOL saved until player claims reopen.</p>}
    {activeStatus?.requestedLamports ? <p role="status">Claim for {formatSol(activeStatus.requestedLamports)} SOL is pending.</p>
      : activeStatus?.usedToday && <p>Today’s withdrawal is complete. New rewards can be withdrawn tomorrow.</p>}
    {wallet && message && <p role="alert" className="wallet-error">{message}</p>}
  </section>;
}
