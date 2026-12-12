"use client";

import { useEffect, useState } from "react";
import { formatSol } from "@/lib/solana/amounts";
import styles from "./leaderboard.module.css";

export function RewardPayoutHistory() {
  const [payouts, setPayouts] = useState<{ walletLabel: string; date: string; signature: string; lamports: string }[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/online/rewards", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Unavailable");
      const { payouts: payments } = await response.json();
      if (!controller.signal.aborted) setPayouts(payments || []);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);

  if (!payouts.length) return <p>{failed ? "Payout history is unavailable." : "No payout records yet."}</p>;
  return <ul className={styles.playerRanking}>{payouts.map(({ walletLabel, date, signature, lamports }) => <li key={signature}>
    <strong>{walletLabel}</strong> <span>{formatSol(lamports)} SOL · <time dateTime={date}>{date}</time></span>{" "}
    <a href={`https://explorer.solana.com/tx/${encodeURIComponent(signature)}`} target="_blank" rel="noopener noreferrer">View transaction</a>
  </li>)}</ul>;
}
