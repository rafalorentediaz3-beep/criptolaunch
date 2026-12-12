import { Flag, Trophy } from "lucide-react";
import type { RoomView } from "@/lib/online/protocol";
import { formatSol } from "@/lib/solana/amounts";
import { explorerUrl } from "@/lib/solana/config";
import { wagerAmounts } from "@/lib/solana/fees";
import { SolanaMark } from "./SolanaMark";

const matchTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});

function signedSol(amount: bigint) {
  if (amount < 0n) return `−${formatSol(-amount)} SOL`;
  return `${amount ? "+" : ""}${formatSol(amount)} SOL`;
}

export function MatchResultReceipt({ room, side }: { room: RoomView; side: 0 | 1 }) {
  const won = room.winner === side;
  const { grossStake, prize } = wagerAmounts(room.ticket?.stake ?? room.stake);
  const free = grossStake === 0n;
  const payout = won ? prize : 0n;
  const multiple = free ? 0n : (payout * 100n + grossStake / 2n) / grossStake;
  const pending = room.phase === "settling";
  const roomNet = free ? "0" : room.roomNetLamports?.[side];
  const Icon = won ? Trophy : Flag;
  const endedAt = room.endedAt === undefined ? null : new Date(room.endedAt);
  const [home, away] = room.game.score;

  return <div className="match-win-receipt">
    <header className="match-win-header">
      <span className="match-win-trophy"><Icon size={22} aria-hidden="true" /></span>
      <div>
        <h2>{won ? "You won!" : "Your opponent won"}</h2>
        <p>Game {room.round ?? 1} <span aria-hidden="true">·</span> {home}–{away}</p>
      </div>
      {endedAt && <time dateTime={endedAt.toISOString()}>{matchTime.format(endedAt)}</time>}
    </header>
    <dl className="match-win-stats">
      <div className="match-win-prize">
        <dt>{free || !won ? "Your prize" : pending ? "Prize pending" : "Prize paid"}</dt>
        <dd><SolanaMark /><span>{formatSol(payout)} SOL</span></dd>
      </div>
      <div>
        <dt>Payout vs. your stake</dt>
        <dd>{(Number(multiple) / 100).toFixed(2)}×</dd>
      </div>
      {!pending && <div>
        <dt>{won || free ? "Match profit" : "Match loss"}</dt>
        <dd>{signedSol(payout - grossStake)}</dd>
      </div>}
      {!pending && roomNet !== undefined && <div>
        <dt>Room net total</dt>
        <dd>{signedSol(BigInt(roomNet))}</dd>
      </div>}
    </dl>
    <footer className="match-win-footer">
      <span>{free ? "Free match." : pending ? "Payout after the platform fee." : "Net totals include settled wagers and exclude network fees."}</span>
      {!pending && won && room.settlementSignature && <a href={explorerUrl(room.settlementSignature)} target="_blank" rel="noopener noreferrer">View payment on Solana</a>}
    </footer>
  </div>;
}
