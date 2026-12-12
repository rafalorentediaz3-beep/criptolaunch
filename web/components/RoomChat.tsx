"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_CHAT_BYTES, type RoomChatMessage } from "@/lib/online/protocol";

export function RoomChat({ messages, side, onSend }: {
  messages?: RoomChatMessage[];
  side: 0 | 1;
  onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const text = draft.trim();
  const tooLong = new TextEncoder().encode(text).length > MAX_CHAT_BYTES;
  useEffect(() => {
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages]);
  return <section className="room-chat" aria-label="Room chat">
    <h2>Room chat</h2>
    <div ref={log} role="log" aria-label="Messages" className="room-chat-log">
      {messages?.length ? messages.map(message => <p key={message.id} data-own={message.side === side}>
        <strong>{message.side === side ? "You" : "Opponent"}</strong> {message.text}
      </p>) : <p>Agree on a stake or how many games you want to play.</p>}
    </div>
    <form className="room-chat-form" onSubmit={event => {
      event.preventDefault();
      if (!text || tooLong) return;
      onSend(text); setDraft("");
    }}>
      <input aria-label="Room message" placeholder="Write a message" maxLength={MAX_CHAT_BYTES} value={draft} onChange={event => setDraft(event.target.value)} />
      <button className="arena-button" type="submit" disabled={!text || tooLong}>Send</button>
    </form>
    {tooLong && <p role="status" className="entry-hint">Shorten your message to send it.</p>}
  </section>;
}
