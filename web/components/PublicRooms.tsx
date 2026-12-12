"use client";
import { Shirt, Users } from "lucide-react";
import type { LobbyRoom } from "@/lib/online/protocol";
import { formatSolDisplay } from "@/lib/solana/amounts";
import { wagerAmounts } from "@/lib/solana/fees";
import { clubForLobby } from "@/lib/teams";

export function PublicRooms({ rooms, connected, ownCode, onJoin }: {
  rooms: LobbyRoom[]; connected: boolean; ownCode?: string; onJoin: (room: LobbyRoom) => void;
}) {
  return <section className="public-rooms" aria-label="Public rooms">
    <div className="room-list-heading"><div><h2>Public rooms <span className="room-count">{connected ? rooms.length : "—"}</span></h2><p>{connected ? "Players waiting for an opponent. Updated live." : "Connecting to rooms…"}</p></div><span className="connection-label">{connected ? "Live" : "Reconnecting"}</span></div>
    <div className="room-columns" aria-hidden="true"><span>Player / team</span><span>Stake per player</span><span>Prize</span><span /></div>
    {connected && rooms.length > 0 ? <ul className="room-list">{rooms.map((room) => {
      const team = clubForLobby(room.team);
      return <li key={room.code} className="room-row" data-room-code={room.code}>
        <div className="room-player"><span className="team-shirt" style={{ color: team.color }}><Shirt aria-hidden="true" size={26} fill="currentColor" /></span><div><h3>{team.name}{room.code === ownCode && <span className="own-room">Your room</span>}</h3><p>{room.host.slice(0, 5)}…{room.host.slice(-4)} <span className="room-code">{room.code}</span></p></div></div>
        <div className="room-stake"><span className="mobile-label">Per player</span><strong>{room.stake === "0" ? "Free" : `${formatSolDisplay(room.stake)} SOL`}</strong></div>
        <div className="room-prize"><span className="mobile-label">Prize</span>{room.stake === "0" ? "—" : `${formatSolDisplay(wagerAmounts(room.stake).prize)} SOL`}</div>
        {room.code === ownCode ? <span className="room-waiting">Waiting</span> : room.challenge ? <span className="room-waiting">Challenge</span>
          : <button type="button" className="arena-button room-join" onClick={() => onJoin(room)}>Join</button>}
      </li>;
    })}</ul> : <div className="rooms-empty"><Users size={32} strokeWidth={1.4} aria-hidden="true" /><h3>{connected ? "The pitch is open." : "Looking for players…"}</h3><p>{connected ? "Create a room. Everyone visiting the site will see it here." : "Rooms will appear when the connection is restored."}</p>{connected && <a href="#online-access" className="arena-button secondary empty-create">Create a room</a>}</div>}
    <div className="room-list-note"><span>Everyone sees the same rooms.</span><span>Both players deposit the same amount of SOL.</span><span>Choose a different team from your opponent.</span></div>
  </section>;
}
