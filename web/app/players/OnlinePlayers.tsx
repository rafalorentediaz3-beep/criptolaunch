"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TeamPortrait } from "@/components/TeamPicker";
import { useSolanaWallet } from "@/components/SolanaWalletProvider";
import { avatarTeam, type PlayerCard } from "@/lib/online/players";
import { PLAYERS_API, playerLink, playersRequest } from "@/lib/online/players-client";
import styles from "./players.module.css";

export function OnlinePlayers() {
  const { account } = useSolanaWallet();
  const wallet = account?.address;
  const [players, setPlayers] = useState<PlayerCard[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ online: "1", ...(wallet && { wallet }) });
    let timer: number;
    async function refresh() {
      try {
        const { players } = await playersRequest<{ players: PlayerCard[] }>(`${PLAYERS_API}?${query}`, { signal: controller.signal });
        if (!controller.signal.aborted) setPlayers(players.slice(0, 4));
      } catch {
        if (!controller.signal.aborted) setPlayers([]);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [wallet]);

  if (!players.length) return null;
  return <section className={styles.onlineStrip} aria-labelledby="homepage-online-players">
    <header>
      <h2 className={styles.online} id="homepage-online-players">Players online</h2>
      <Link href="/players">View all</Link>
    </header>
    <ul className={styles.onlineGrid}>
      {players.map(player => <li key={player.username}>
        <Link className={styles.playerName} href={playerLink(player.username)}>
          <TeamPortrait team={avatarTeam(player.avatar)} /><strong>@{player.username}</strong>
        </Link>
        <Link className="arena-button secondary" href={`${playerLink(player.username)}?challenge=1`} aria-label={`Challenge @${player.username}`}>Challenge</Link>
      </li>)}
    </ul>
  </section>;
}
