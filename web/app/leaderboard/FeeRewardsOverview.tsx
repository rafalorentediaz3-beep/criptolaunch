"use client";

import Link from "next/link";
import { useLiveData } from "@/components/StakeLeaderboard";
import { SolanaMark } from "@/components/SolanaMark";
import { formatSol, formatSolDisplay } from "@/lib/solana/amounts";
import { PLATFORM_FEE_BPS } from "@/lib/solana/fees";
import styles from "./leaderboard.module.css";

const feeDate = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function FeeRewardsOverview() {
  const { data, unavailable } = useLiveData();
  const stats = unavailable ? undefined : data?.activity;
  const rewards = stats?.playerRewards;
  const feePool = rewards ? BigInt(rewards.dailyFeeLamports) : 0n;
  const feePercentage = PLATFORM_FEE_BPS / 100;

  return <>
    <header className={styles.summary}>
      <div className={styles.summaryTop}>
        <h1>Leaderboard</h1>
      </div>
      <p>The full {feePercentage}% fee from each SOL match deposit will fund rewards. The first eligible KOL has priority for the entire fee pool.</p>
      <dl className={styles.metrics}>
        <div><dt>Match deposit fee</dt><dd>{feePercentage}%</dd></div>
        <div><dt>Today’s match fees</dt><dd>{rewards ? `${formatSol(feePool)} SOL` : unavailable ? "Unavailable" : "—"}</dd></div>
        <div><dt>Match fees recorded · Last 30 days</dt><dd>{stats ? `${formatSol(stats.matchFeeLamports)} SOL` : unavailable ? "Unavailable" : "—"}</dd></div>
        <div><dt>Payout currency</dt><dd><SolanaMark /> SOL</dd></div>
      </dl>
    </header>

    <section className={styles.panel} aria-labelledby="daily-fees-heading">
      <div className={styles.sectionHeading}>
        <h2 id="daily-fees-heading">Daily match fees</h2>
        <span>Last 7 days</span>
      </div>
      {stats?.dailyMatchFees ? <table className={styles.dailyFees}>
        <thead><tr><th scope="col">Date</th><th scope="col">Fees recorded</th></tr></thead>
        <tbody>{stats.dailyMatchFees.map(({ date, lamports }) => <tr key={date}>
          <th scope="row"><time dateTime={date}>{feeDate.format(new Date(`${date}T00:00:00Z`))}</time></th>
          <td>{formatSol(lamports)} SOL</td>
        </tr>)}</tbody>
      </table> : <p role="status">{unavailable ? "Daily fees unavailable." : "Loading daily fees…"}</p>}
    </section>

    <section className={styles.panel} aria-labelledby="player-rewards-heading">
      <div className={styles.sectionHeading}>
        <h2 id="player-rewards-heading">Player rewards</h2>
        <Link href="/dashboard#weekly-top-two">Weekly Top 2 on Dashboard</Link>
      </div>
      <p>The Weekly Top 2 ranks wallets by <strong>total SOL staked across all confirmed match wagers that week</strong>.</p>
      <p>If no listed creator qualifies when a wager is confirmed, the two players leading at that point split its match fee 50/50.</p>
      <p>Rewards are credited as wagers are confirmed. Unclaimed SOL carries over. Eligible recipients can withdraw their available balance directly to their wallet once per day.</p>
      <p>Player claims open when there is no eligible KOL. Any SOL players have already earned stays saved while a KOL is eligible.</p>
      <p>The ranking resets every Monday.</p>
      {rewards?.leaders.length ? <ol className={styles.playerRanking}>
        {rewards.leaders.map(({ walletLabel, lamports }, index) => <li key={`${walletLabel}-${index}`}>
          <strong>{walletLabel}</strong> <span>{formatSolDisplay(lamports)} SOL staked this week</span>
        </li>)}
      </ol> : <p>{unavailable ? "Weekly ranking unavailable." : rewards ? "No confirmed SOL stakes this week." : "Loading weekly stakes…"}</p>}
    </section>
  </>;
}
