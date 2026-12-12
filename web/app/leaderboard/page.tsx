import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { PLATFORM_FEE_BPS, PLATFORM_TREASURY } from "@/lib/solana/fees";
import { explorerUrl } from "@/lib/solana/config";
import { FeeRewardsOverview } from "./FeeRewardsOverview";
import { RewardPayoutHistory } from "./RewardPayoutHistory";
import roster from "@/lib/online/creator-roster.json";
import styles from "./leaderboard.module.css";

export const metadata: Metadata = {
  title: "Leaderboard | Football Heads",
  description: "See the Football Heads creator roster and how match fees fund SOL rewards.",
};

const rules = [
  { title: "First to reach 1%", copy: "The first KOL on the roster whose registered wallet reaches at least 1% of the total Football Heads token supply earns the creator reward." },
  { title: "One KOL receives 100%", copy: `Only one KOL earns rewards at a time. While their wallet holds at least 1% of the supply, they receive the full ${PLATFORM_FEE_BPS / 100}% fee charged on each SOL match deposit.` },
  { title: "Withdraw SOL to your wallet", copy: "Open your wallet and select Claim SOL to withdraw your available rewards once per day. The Solana network fee is deducted from the withdrawal. Each completed withdrawal has a public transaction link." },
];

export default function LeaderboardPage() {
  return <div className={styles.page}>
    <FeeRewardsOverview />

    <section className={styles.panel} aria-labelledby="distribution-heading">
      <h2 id="distribution-heading">How the first KOL earns fees</h2>
      <div className={styles.rules}>{rules.map(({ title, copy }) => <article key={title}>
        <h3>{title}</h3>
        <p>{copy}</p>
      </article>)}</div>
    </section>

    <section className={styles.panel} aria-labelledby="payouts-heading">
      <div className={styles.sectionHeading}>
        <h2 id="payouts-heading">Payout history</h2>
        <a href={explorerUrl(PLATFORM_TREASURY, "address")} target="_blank" rel="noopener noreferrer">View treasury <ArrowUpRight size={15} aria-hidden="true" /></a>
      </div>
      <RewardPayoutHistory />
      <p>After a payout is confirmed on Solana, Football Heads will contact the recipients to confirm they received their SOL.</p>
    </section>

    <section className={styles.panel} aria-labelledby="roster-heading">
      <div className={styles.sectionHeading}>
        <h2 id="roster-heading">Creator roster <small>{roster.length}</small></h2>
        <a href="https://faucetsolana.fun/#rules" target="_blank" rel="noopener noreferrer">Roster source <ArrowUpRight size={15} aria-hidden="true" /></a>
      </div>
      <p>Eligibility will be based on the registered Solana wallet for each listed creator. A listing does not indicate participation or endorsement.</p>
      <ul className={styles.roster} role="list">{roster.map(({ name, handle }) => <li key={name}>
        <strong>{name}</strong>
        {handle && <a href={`https://x.com/${handle}`} target="_blank" rel="noopener noreferrer">@{handle}</a>}
      </li>)}</ul>
    </section>
  </div>;
}
