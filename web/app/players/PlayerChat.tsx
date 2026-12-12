"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { DirectMessage } from "@/lib/online/players";
import { PLAYERS_API, PLAYER_PROFILE_UPDATED, challengeLobbyLink, playerAction, playersRequest } from "@/lib/online/players-client";
import { MAX_CHAT_BYTES } from "@/lib/online/protocol";
import { formatSol } from "@/lib/solana/amounts";
import styles from "./players.module.css";

export function PlayerChat({ wallet, username, recipientId }: { wallet: string; username: string; recipientId: string }) {
  const router = useRouter();
  const [messages, setMessages] = useState<DirectMessage[]>();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [responding, setResponding] = useState<string>();
  const [revision, setRevision] = useState(0);
  const chat = useRef<HTMLDivElement>(null);
  const pendingSent = useRef(new Set<string>());
  const last = messages?.at(-1)?.id;

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const query = new URLSearchParams({ wallet, chat: username, recipientId });
    async function refresh() {
      try {
        const { messages } = await playersRequest<{ messages: DirectMessage[] }>(`${PLAYERS_API}?${query}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const accepted = messages.find(message => message.mine && message.challengeState === "accepted"
          && message.challengeStake && pendingSent.current.has(message.id));
        if (accepted?.challengeStake) router.push(challengeLobbyLink(accepted.id, formatSol(accepted.challengeStake)));
        pendingSent.current = new Set(messages.filter(message => message.mine && message.challengeState === "pending").map(message => message.id));
        setMessages(messages);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load messages.");
      } finally { if (!controller.signal.aborted) timer = window.setTimeout(refresh, 3000); }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [wallet, username, recipientId, revision, router]);

  useEffect(() => { chat.current?.scrollTo(0, chat.current.scrollHeight); }, [last]);

  async function send() {
    if (!text.trim() || sending) return;
    setSending(true); setError("");
    try { await playerAction(wallet, { action: "message", username, recipientId, text }); setText(""); setRevision(value => value + 1); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not send this message."); }
    finally { setSending(false); }
  }

  async function respond(message: DirectMessage, accept: boolean) {
    if (responding) return;
    setResponding(message.id);
    setError("");
    try {
      await playerAction(wallet, { action: accept ? "acceptChallenge" : "declineChallenge", id: message.id });
      if (accept && message.challengeStake) router.push(challengeLobbyLink(message.id, formatSol(message.challengeStake), true));
      setRevision(value => value + 1);
      window.dispatchEvent(new Event(PLAYER_PROFILE_UPDATED));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not answer the challenge.");
    } finally { setResponding(undefined); }
  }

  return <section className={styles.chat} aria-label={`Private chat with ${username}`}>
    <h3>Private chat with @{username}</h3>
    <div className={styles.messages} role="log" aria-label="Messages" ref={chat}>
      {!messages?.length && <p>{messages ? "Start a conversation." : "Loading messages…"}</p>}
      {messages?.map(message => <div key={message.id} className={message.mine ? styles.mine : styles.theirs}>
        <p>{message.text}</p>
        {message.challengeState === "pending" && (message.mine ? <small>Waiting for a reply</small> :
          <div className={styles.chatChallengeActions}>
            <button type="button" className="arena-button" disabled={!!responding} onClick={() => void respond(message, true)}>Accept</button>
            <button type="button" className="arena-button secondary" disabled={!!responding} onClick={() => void respond(message, false)}>Decline</button>
          </div>)}
        {message.challengeState === "accepted" && <small>Accepted. Continue from Challenges.</small>}
        {message.challengeState === "declined" && <small>Declined</small>}
        {message.challengeState === "expired" && <small>Expired</small>}
        <small>{new Date(Number(message.sentAt)).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</small>
      </div>)}
    </div>
    <form className={styles.inlineForm} onSubmit={event => { event.preventDefault(); void send(); }}>
      <input aria-label="Message" placeholder="Write a message" maxLength={MAX_CHAT_BYTES} value={text} onChange={event => setText(event.target.value)} />
      <button type="submit" className="arena-button" disabled={sending || !text.trim()}>Send</button>
    </form>
    {error && <p role="alert" className={styles.error}>{error}</p>}
  </section>;
}
