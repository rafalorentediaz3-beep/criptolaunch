"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Crown, Shield, Trophy } from "lucide-react";
import { formatSolDisplay } from "@/lib/solana/amounts";
import type { ActivityStats, BiggestStake, StakeLeader } from "@/server/stake-leaderboard";
import { SolanaMark } from "./SolanaMark";

type LiveData = { stakes: BiggestStake[]; activity: ActivityStats };
const REFRESH_MS = 3000;

export function useLiveData() {
  const [data, setData] = useState<LiveData>();
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let timeout: number | undefined;
    let refreshing = false;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden || refreshing || controller.signal.aborted) return;
      window.clearTimeout(timeout);
      refreshing = true;
      try {
        const response = await fetch("/api/online/leaderboard", { signal: controller.signal });
        if (!response.ok) throw new Error("Leaderboard unavailable");
        const result: LiveData = await response.json();
        if (controller.signal.aborted) return;
        setData(result);
        setUnavailable(false);
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      } finally {
        refreshing = false;
        if (!document.hidden && !controller.signal.aborted) timeout = window.setTimeout(refresh, REFRESH_MS);
      }
    }
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, []);
  return { data, unavailable };
}

type RankingRow = { wallet: string; detail?: string; value: ReactNode };

function wagererRows(rows: StakeLeader[]): RankingRow[] {
  return rows.map(({ walletLabel, lamports }) => ({
    wallet: walletLabel, value: <>{formatSolDisplay(lamports)} <span>SOL staked</span></>,
  }));
}

function Ranking({ rows, empty, unavailable, detailed = false }: {
  rows?: RankingRow[];
  empty: string;
  unavailable: boolean;
  detailed?: boolean;
}) {
  if (!rows?.length) return <p role="status" className="stake-board-status">
    {unavailable ? "Leaderboard temporarily unavailable." : rows ? empty : "Loading leaderboard…"}
  </p>;
  return <ol className={detailed ? "dashboard-rank-list" : undefined} role="list">
    {rows.map(({ wallet, detail, value }, index) => {
      const Icon = index === 0 ? Crown : index < 3 ? Trophy : Shield;
      const tier = index === 0 ? "Legend" : index < 3 ? "Champion" : "Elite";
      return <li key={index}>
        <span className="stake-rank" aria-hidden="true">
          {detailed ? "#" : ""}{String(index + 1).padStart(2, "0")}
          {detailed && <Icon size={19} strokeWidth={1.8} />}
        </span>
        <span className="stake-wallet">{wallet}{detail && <small>{detail}</small>}</span>
        <strong>{detailed ? <><span className="dashboard-rank-value">{value}</span><small className="dashboard-rank-tier">{tier}</small></> : value}</strong>
      </li>;
    })}
  </ol>;
}

export function StakeLeaderboard() {
  const { data, unavailable } = useLiveData();
  const wagerers = data?.activity.weeklyWagerers;
  return <section className="stake-leaderboard" aria-labelledby="stake-leaderboard-title">
    <header className="stake-board-header">
      <div className="stake-board-heading">
        <span className="stake-board-network"><SolanaMark /></span>
        <div>
          <h2 id="stake-leaderboard-title">Top Wagerer</h2>
          <span className="stake-board-period">Total SOL staked · This week</span>
        </div>
      </div>
      <div className="stake-board-actions">
        {data && !unavailable && <span className="stake-board-live">Live</span>}
        <a href="/dashboard">Dashboard</a>
      </div>
    </header>
    <Ranking rows={wagerers ? wagererRows(wagerers.slice(0, 3)) : undefined} unavailable={unavailable} empty="No confirmed SOL stakes this week." />
  </section>;
}

const boards = [
  { key: "wagerers", label: "Top Wagerer", period: "Total SOL staked · This week", empty: "No confirmed SOL stakes this week." },
  { key: "stakes", label: "Biggest stakes", period: "Last 30 days", empty: "No confirmed SOL stakes in the last 30 days." },
] as const;

export function LiveDashboard() {
  const { data, unavailable } = useLiveData();
  const [board, selectBoard] = useState<typeof boards[number]>(boards[0]);
  const stats = data?.activity;
  const weekly = stats?.playerRewards;
  const weeklyRows = weekly ? wagererRows(weekly.leaders) : undefined;
  const rows = board.key === "wagerers"
    ? stats?.weeklyWagerers && wagererRows(stats.weeklyWagerers)
    : data?.stakes.map(({ walletLabel, lamports, totalLamports }) => ({
      wallet: walletLabel, detail: `${formatSolDisplay(totalLamports)} SOL total`, value: <>{formatSolDisplay(lamports)} <span>SOL</span></>,
    }));

  return <div className="live-dashboard stake-leaderboard">
    <header className="stake-board-header">
      <div className="stake-board-heading">
        <span className="stake-board-network"><SolanaMark /></span>
        <h1>Football Heads Live</h1>
      </div>
      {data && !unavailable && <span className="stake-board-live">Live</span>}
    </header>
    <dl className="dashboard-metrics">
      <div><dt>Completed online matches</dt><dd>{stats?.completedMatches ?? "—"}</dd></div>
      <div><dt>Players in rooms</dt><dd>{stats?.activePlayers ?? "—"}</dd></div>
      <div><dt>SOL staked · This week</dt><dd>{weekly ? `${formatSolDisplay(weekly.weeklyStakedLamports)} SOL` : "—"}</dd></div>
      <div><dt>Largest stake · Last 30 days</dt><dd>{stats ? `${formatSolDisplay(stats.largestLamports)} SOL` : "—"}</dd></div>
    </dl>
    <section id="weekly-top-two" className="dashboard-ranking" aria-labelledby="weekly-top-two-title">
      <div className="dashboard-ranking-header"><h2 id="weekly-top-two-title">Weekly Top 2 by total SOL staked</h2><span>Resets every Monday</span></div>
      <Ranking rows={weeklyRows} unavailable={unavailable} empty="No confirmed SOL stakes this week." detailed />
    </section>
    <div className="dashboard-tabs" role="group" aria-label="Rankings">
      {boards.map(option => <button key={option.key} type="button"
        aria-pressed={board.key === option.key} onClick={() => selectBoard(option)}>{option.label}</button>)}
    </div>
    <section className="dashboard-ranking" aria-labelledby="dashboard-ranking-title">
      <div className="dashboard-ranking-header"><h2 id="dashboard-ranking-title">{board.label}</h2><span>{board.period}</span></div>
      <Ranking rows={rows} unavailable={unavailable} empty={board.empty} detailed />
      {data && unavailable && <p className="stake-board-status" role="status">Showing the last available ranking.</p>}
    </section>
  </div>;
}
