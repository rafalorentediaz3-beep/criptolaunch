"use client";

import { useId, useState } from "react";
import { formatSol } from "@/lib/solana/amounts";

export function RoomStakeProposal({ stake, rematch, enabled, onPropose }: {
  stake: string;
  rematch?: boolean;
  enabled: boolean;
  onPropose: (stake: string) => void;
}) {
  const inputId = useId();
  const [value, setValue] = useState(() => formatSol(stake));
  return <form className="room-stake-proposal" onSubmit={event => {
    event.preventDefault();
    if (enabled && event.currentTarget.reportValidity()) onPropose(value);
  }}>
    <label htmlFor={inputId}>{rematch ? "SOL per player for the rematch" : "Propose SOL per player"}</label>
    <div>
      <input id={inputId} inputMode="decimal" value={value} pattern="(0|[1-9][0-9]*)(\.[0-9]{1,9})?" required
        onChange={event => setValue(event.target.value.replace(",", "."))} />
      <button className="arena-button secondary" type="submit" disabled={!enabled}>{rematch ? "Propose rematch" : "Propose stake"}</button>
    </div>
    <p className="entry-hint">Enter 0 for a free game. Both players must accept the new stake.</p>
  </form>;
}
