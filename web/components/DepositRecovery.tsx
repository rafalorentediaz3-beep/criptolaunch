"use client";

import { useEffect, useState } from "react";
import { escrowScanConnection, rpcConnection } from "@/lib/solana/rpc";
import { useSolanaWallet } from "./SolanaWalletProvider";
import { ESCROW_PROGRAM_ID, SOLANA_CLUSTER, SOLANA_RPC_URL, explorerUrl } from "@/lib/solana/config";
import { escrowInstruction, readEscrow, readWalletEscrows, type EscrowAccount } from "@/lib/solana/escrow";
import { formatSolDisplay } from "@/lib/solana/amounts";
import { wagerAmounts } from "@/lib/solana/fees";
import type { Ticket } from "@/lib/online/protocol";

const storageKey = "cabezones-deposit-tickets-v1";
export function rememberTicket(ticket: Ticket) {
  if (ticket.programId !== ESCROW_PROGRAM_ID || ticket.cluster !== SOLANA_CLUSTER) return;
  try {
    const previous: Ticket[] = JSON.parse(localStorage.getItem(storageKey) || "[]");
    localStorage.setItem(storageKey, JSON.stringify([ticket, ...previous.filter((item) => item.matchId !== ticket.matchId)].slice(0, 50)));
  } catch { /* On-chain discovery remains available when storage is blocked. */ }
}

export function DepositRecovery({ ticket, onChange, initiallyOpen }: { ticket?: Ticket | null; onChange?: () => void; initiallyOpen?: boolean }) {
  const { account, sendInstruction, busy } = useSolanaWallet();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [states, setStates] = useState<Record<string, EscrowAccount | null>>({});
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [signature, setSignature] = useState("");
  useEffect(() => {
    if (ticket) rememberTicket(ticket);
    try {
      const saved: Ticket[] = JSON.parse(localStorage.getItem(storageKey) || "[]");
      setTickets(saved.filter((item) => item.programId === ESCROW_PROGRAM_ID && item.cluster === SOLANA_CLUSTER
        && (item.host === account?.address || item.guest === account?.address) && /^\d+$/.test(item.stake)).slice(0, 20));
    } catch { setTickets([]); }
  }, [ticket?.matchId, account?.address]);

  async function inspect(discover = false) {
    if (!account || !ESCROW_PROGRAM_ID) return;
    setLoading(true); setNotice("");
    try {
      const connection = await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
      let items = tickets;
      let scanFailed = false;
      if (discover) {
        try {
          const scan = await escrowScanConnection(SOLANA_CLUSTER, SOLANA_RPC_URL);
          const discovered = (await readWalletEscrows(scan, ESCROW_PROGRAM_ID, account.address)).filter(item => item.state <= 2 || item.host === account.address);
          items = [...tickets];
          for (const item of discovered) {
            const found: Ticket = { ...item, code: item.matchId.slice(0, 12).toUpperCase(), stake: item.stake.toString(), programId: ESCROW_PROGRAM_ID, cluster: SOLANA_CLUSTER };
            if (!items.some((existing) => existing.matchId === found.matchId)) items.push(found);
            rememberTicket(found);
          }
          setTickets(items.slice(0, 20));
        } catch { scanFailed = true; }
      }
      const checked = await Promise.all(items.slice(0, 20).map(async (item) => [item.matchId, await readEscrow(connection, item)] as const));
      setStates(Object.fromEntries(checked));
      if (scanFailed) setNotice("Solana could not search your full deposit history. The results only cover rooms saved in this browser.");
      else if (!checked.some(([, state]) => state)) setNotice("There are no pending deposits on this network.");
    } catch { setNotice("Could not query Solana. You can try again without making a transfer."); }
    finally { setLoading(false); }
  }
  async function recover(item: Ticket, state: EscrowAccount) {
    if (!account) return;
    setNotice(""); setSignature("");
    try {
      if (item.programId !== ESCROW_PROGRAM_ID || item.cluster !== SOLANA_CLUSTER || ![item.host, item.guest].includes(account.address)) throw new Error("The escrow does not belong to this wallet.");
      const current = await readEscrow(await rpcConnection(SOLANA_CLUSTER, SOLANA_RPC_URL), item);
      if (!current || current.state !== state.state) throw new Error("The escrow changed; check it again.");
      const now = Date.now() / 1000;
      const action = [3, 4].includes(current.state) && item.host === account.address ? "close"
        : current.state === 0 && item.host === account.address ? "cancel"
        : now >= (current.state === 0 ? item.depositDeadline : item.settleDeadline) ? "expire" : null;
      if (!action) throw new Error("The refund deadline has not been reached yet.");
      const tx = await sendInstruction(escrowInstruction(action, item, account.address));
      setSignature(tx); setNotice(action === "close" ? "Account reserve recovered." : "Refund confirmed on Solana.");
      try { onChange?.(); } catch { /* Recovery works independently of the game server. */ }
      await inspect();
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "Could not complete the refund."); }
  }
  if (!account || !ESCROW_PROGRAM_ID) return null;
  return <details open={initiallyOpen} className="deposit-recovery rounded-2xl border border-white/10 bg-black/15 p-4">
    <summary className="cursor-pointer text-sm font-bold text-slate-200">My deposits and refunds</summary>
    <p className="mt-3 text-xs leading-5 text-slate-400">You can recover expired deposits directly from Solana even when the match server is offline. The host can also recover the account reserve after the game is settled.</p>
    <p className="mt-2 text-xs leading-5 text-slate-400">Only the net deposit is refunded. The 4% platform fee collected on deposit is not refunded. The wallet requesting a refund or closing an account pays its network fee.</p>
    <button type="button" onClick={() => { void inspect(true); }} disabled={loading || busy} className="mt-3 rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{loading ? "Checking Solana…" : "Find my wallet's deposits"}</button>
    <div className="mt-3 space-y-2">{tickets.map((item) => {
      const state = states[item.matchId];
      if (!state) return null;
      const terminal = [3, 4].includes(state.state);
      const canAct = terminal ? item.host === account.address : state.state === 0 && item.host === account.address
        || Date.now() / 1000 >= (state.state === 0 ? item.depositDeadline : item.settleDeadline);
      return <div key={item.matchId} className="rounded-xl bg-white/5 p-3 text-xs leading-5 text-slate-300">
        <p className="font-bold text-white">Room {item.code} · {formatSolDisplay(item.stake)}  SOL per player</p>
        <p>Net deposit per player: {formatSolDisplay(wagerAmounts(item.stake).escrowStake)} SOL.</p>
        <p>{terminal ? "Game settled. The stakes have already left the escrow." : `Recoverable after: ${new Date((state.state === 0 ? item.depositDeadline : item.settleDeadline) * 1000).toLocaleString("en-GB")}.`}</p>
        {canAct && <button type="button" disabled={busy} onClick={() => { void recover(item, state); }} className="mt-2 rounded-lg bg-lime-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-50">{terminal ? "Recover reserve" : state.state === 0 && item.host === account.address ? "Cancel and recover stake" : "Recover expired stakes"}</button>}
      </div>;
    })}</div>
    {notice && <p role="status" className="mt-3 text-xs leading-5 text-slate-300">{notice}</p>}
    {signature && <a href={explorerUrl(signature)} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-xs text-lime-200 underline">View transaction</a>}
  </details>;
}
