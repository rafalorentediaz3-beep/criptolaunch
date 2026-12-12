"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { playerAction, PLAYER_PROFILE_UPDATED } from "@/lib/online/players-client";
import type { PlayerCard } from "@/lib/online/players";
import { useSolanaWallet } from "./SolanaWalletProvider";

type Presence = { notifications: number; me: PlayerCard | null; rank?: { rank: string; rankLevel: number } };
const PlayerPresenceContext = createContext<Presence | undefined>(undefined);

export function PlayerPresenceProvider({ children }: { children: ReactNode }) {
  const { account } = useSolanaWallet();
  const wallet = account?.address;
  const [presence, setPresence] = useState<{ wallet: string; data: Presence }>();
  useEffect(() => {
    if (!wallet) return;
    const address = wallet;
    const controller = new AbortController();
    let timer: number | undefined;
    let pending = false;
    async function update() {
      if (document.hidden || pending || controller.signal.aborted) return;
      window.clearTimeout(timer);
      pending = true;
      try {
        const data = await playerAction<Presence>(address, { action: "presence" }, controller.signal);
        if (!controller.signal.aborted) setPresence({ wallet: address, data });
      } catch { if (!controller.signal.aborted) setPresence(undefined); }
      finally {
        pending = false;
        if (!controller.signal.aborted) timer = window.setTimeout(update, 10_000);
      }
    }
    document.addEventListener("visibilitychange", update);
    window.addEventListener(PLAYER_PROFILE_UPDATED, update);
    void update();
    return () => {
      controller.abort(); window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener(PLAYER_PROFILE_UPDATED, update);
    };
  }, [wallet]);
  return <PlayerPresenceContext.Provider value={presence?.wallet === wallet ? presence?.data : undefined}>{children}</PlayerPresenceContext.Provider>;
}

export const usePlayerPresence = () => useContext(PlayerPresenceContext);

