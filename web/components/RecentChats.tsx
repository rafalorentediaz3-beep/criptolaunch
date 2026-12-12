"use client";

import Link from "next/link";
import { MessageSquare, Swords, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { avatarTeam, type PlayerCard } from "@/lib/online/players";
import { PLAYERS_API, playerLink, playersRequest } from "@/lib/online/players-client";
import { TeamPortrait } from "./TeamPicker";
import styles from "./RecentChats.module.css";

type Notices = { messages: number; challenges: number };
const noNotices: Notices = { messages: 0, challenges: 0 };
const badgeCount = (count: number) => count > 99 ? "99+" : count;

function playNotices(context: AudioContext, { messages, challenges }: Notices) {
  const notes = [...(messages ? [660] : []), ...(challenges ? [740, 990] : [])];
  const now = context.currentTime;
  notes.forEach((frequency, index) => {
    const start = now + index * 0.13;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.12, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.15);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.16);
  });
}

export function RecentChats({ wallet }: { wallet: string }) {
  const [open, setOpen] = useState(false);
  const [contacts, setContacts] = useState<PlayerCard[]>();
  const [error, setError] = useState(false);
  const [unread, setUnread] = useState<Notices>(noNotices);
  const audio = useRef<AudioContext | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    function unlock() {
      try {
        const context = audio.current ??= new AudioContext();
        if (context.state === "suspended") void context.resume().catch(() => {});
      } catch { /* The visual notice also works without audio. */ }
    }

    window.addEventListener("pointerup", unlock, true);
    window.addEventListener("keydown", unlock, true);
    return () => {
      window.removeEventListener("pointerup", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      const context = audio.current;
      audio.current = null;
      if (context) void context.close().catch(() => {});
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let cursor: number | undefined;
    async function refreshUnread() {
      try {
        const query = new URLSearchParams({ wallet, unread: "1" });
        if (cursor !== undefined) query.set("since", String(cursor));
        const result = await playersRequest<{ count: number; invitations: number; cursor: number }>(`${PLAYERS_API}?${query}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        cursor = result.cursor;
        if (result.count > 0) {
          const incoming = { messages: result.count - result.invitations, challenges: result.invitations };
          setUnread(current => ({ messages: current.messages + incoming.messages, challenges: current.challenges + incoming.challenges }));
          if (audio.current?.state === "running") playNotices(audio.current, incoming);
        }
      } catch { /* Retry on the next polling interval. */ }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(refreshUnread, 4000); }
    }
    void refreshUnread();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [wallet]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ wallet, conversations: "1" });
    let timer: number;
    async function refresh() {
      try {
        const { conversations } = await playersRequest<{ conversations: PlayerCard[] }>(`${PLAYERS_API}?${query}`, { signal: controller.signal });
        if (!controller.signal.aborted) { setContacts(conversations); setError(false); }
      } catch {
        if (!controller.signal.aborted) { setContacts(undefined); setError(true); }
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000);
      }
    }
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape" && (panel.current?.contains(document.activeElement) || document.activeElement === toggle.current)) {
        setOpen(false);
        toggle.current?.focus();
      }
    }
    void refresh();
    document.addEventListener("keydown", dismiss);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("keydown", dismiss);
    };
  }, [open, wallet]);

  return <div className={styles.dock}>
    <button ref={toggle} type="button" className={`arena-button ${styles.toggle}`} aria-expanded={open} aria-controls={id} onClick={() => {
      if (!open) setUnread(noNotices);
      setOpen(!open);
    }}>
      <span className={styles.label}><MessageSquare size={17} aria-hidden="true" />Recent chats</span>
      <span className={styles.notices} aria-live="polite" aria-atomic="true">
        {unread.messages > 0 && <span className={styles.unread}>{badgeCount(unread.messages)} {unread.messages === 1 ? "new message" : "new messages"}</span>}
        {unread.challenges > 0 && <span className={styles.unread}><Swords size={13} aria-hidden="true" />{badgeCount(unread.challenges)} {unread.challenges === 1 ? "match challenge" : "match challenges"}</span>}
      </span>
    </button>
    <div ref={panel} id={id} hidden={!open} className={styles.panel}>
      <header><h2>Recent chats</h2><button type="button" aria-label="Close recent chats" onClick={() => { setOpen(false); toggle.current?.focus(); }}><X size={18} /></button></header>
      {contacts?.length ? <ul>
        {contacts.map(player => <li key={player.id}>
          <Link href={`${playerLink(player.username)}?chat=1`} onClick={() => setOpen(false)}>
            <TeamPortrait team={avatarTeam(player.avatar)} /><strong>@{player.username}</strong>
          </Link>
        </li>)}
      </ul> : <p>{error ? "Could not load recent chats." : contacts ? "No conversations yet." : "Loading chats…"}</p>}
      <Link className={styles.players} href="/players" onClick={() => setOpen(false)}>Find online players</Link>
    </div>
  </div>;
}
