"use client";
import Link from "next/link";
import { useId, useRef, type MouseEvent } from "react";
import { UserRound, X } from "lucide-react";
import { SolanaWalletButton } from "./SolanaWalletButton";
import { SolanaMark } from "./SolanaMark";
import { useSolanaWallet } from "./SolanaWalletProvider";
import { formatSolDisplay } from "@/lib/solana/amounts";
import { usePlayerPresence } from "./PlayerNavigation";
import { TeamPortrait } from "./TeamPicker";
import { RecentChats } from "./RecentChats";
import { avatarTeam } from "@/lib/online/players";
import { playerLink } from "@/lib/online/players-client";
import { PLAY_BALANCE_ENABLED } from "@/lib/solana/config";
import { ONLINE_GOALS_PER_RANK, PLAYER_RANKS, SOL_PER_RANK } from "@/lib/online/ranks";

function HeaderRankMark({ level, label }: { level: number; label: string }) {
  return <span className="header-rank-mark" role="img" aria-label={`${label} rank`}>
    <img src={`/images/ranks/${String(level).padStart(2, "0")}.svg`} alt="" />
  </span>;
}
function RankGuideButton({ level, label }: { level: number; label: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  return <>
    <button type="button" className="header-rank-button" aria-label={`Your rank is ${label}. View rank requirements.`}
      aria-haspopup="dialog" aria-controls={titleId} onClick={() => dialog.current?.showModal()}>
      <span className="header-rank-label">Rank</span>
      <HeaderRankMark level={level} label={label} />
    </button>
    <dialog ref={dialog} className="rank-guide-dialog" aria-labelledby={titleId}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <header className="rank-guide-header">
        <div><p>PLAYER PROGRESSION</p><h2 id={titleId}>Ranks &amp; requirements</h2>
          <span>Reach each rank with either its total SOL wagered threshold or its online-goal threshold.</span></div>
        <button type="button" className="rank-guide-close" aria-label="Close rank requirements" onClick={() => dialog.current?.close()}><X size={20} /></button>
      </header>
      <div className="rank-guide-table-wrap">
        <table className="rank-guide-table">
          <caption>Requirements are cumulative for the current wallet. Only goals scored in online matches count.</caption>
          <thead><tr><th scope="col">Rank</th><th scope="col">Total SOL wagered</th><th scope="col">Online goals</th></tr></thead>
          <tbody>{PLAYER_RANKS.map((rank, index) => {
            const current = rank === label;
            return <tr key={rank} aria-current={current ? "true" : undefined}>
              <th scope="row"><span className="rank-guide-rank"><HeaderRankMark level={index + 1} label={rank} /><strong>{rank}</strong>{current && <small>Current</small>}</span></th>
              <td>{index === 0 ? "Starting rank" : `${index * SOL_PER_RANK} SOL`}</td>
              <td>{index === 0 ? "0" : `${index * ONLINE_GOALS_PER_RANK}`}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </dialog>
  </>;
}

function restartHome(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (window.location.pathname !== "/" || window.location.search) return;

  // A link to the same page can just remove the fragment. Reload the game instead.
  event.preventDefault();
  if (window.location.hash) window.history.replaceState(window.history.state, "", "/");
  window.history.scrollRestoration = "manual";
  window.location.reload();
}

export function Header() {
  const { account, depositedSol, depositsUnavailable, playBalance, playBalanceUnavailable } = useSolanaWallet();
  const presence = usePlayerPresence();
  const profile = presence?.me;
  const amount = PLAY_BALANCE_ENABLED
    ? playBalance === undefined ? "" : formatSolDisplay(playBalance?.lamports ?? 0n)
    : depositedSol === null ? "" : formatSolDisplay(depositedSol);
  const balanceLabel = PLAY_BALANCE_ENABLED ? "Available play balance" : "Football Heads match deposits";
  const walletBalance = amount ? `${amount} SOL · ${balanceLabel}` : account ?
    ((PLAY_BALANCE_ENABLED ? playBalanceUnavailable : depositsUnavailable) ? `${balanceLabel} unavailable` : `Loading ${balanceLabel.toLowerCase()}`) : "Solana (SOL)";
  return <><header className="site-header">
    <div className="site-header-inner">
      <a href="/" className="site-brand" aria-label="Football Heads home" onClick={restartHome}>
        <span className="brand-mark football-brand-mark">
          <img className="brand-ball" src="/header-football.svg" width={26} height={26} alt="" />
        </span>
        Football Heads<span className="brand-period">.</span>
      </a>
      <div className="header-wallet">
        <RankGuideButton level={presence?.rank?.rankLevel ?? 1} label={presence?.rank?.rank ?? "Silver I"} />
        <span className="header-solana"><SolanaMark />Solana</span>
        {!account && <span className="header-sol-balance">SOL</span>}
        <SolanaWalletButton balance={account ? { text: amount ? `${amount} SOL` : "Wallet", title: walletBalance } : undefined} />
        {account && <Link href={profile ? playerLink(profile.username) : "/players"} className="header-player-profile"
          aria-label={profile ? `Your player profile @${profile.username}` : "Your player profile"}
          title={profile ? `@${profile.username}` : "Your player profile"}>
          {profile ? <TeamPortrait team={avatarTeam(profile.avatar)} /> : <UserRound size={19} aria-hidden="true" />}
        </Link>}
      </div>
    </div>
  </header>{account && profile && <RecentChats key={account.address} wallet={account.address} />}</>;
}
