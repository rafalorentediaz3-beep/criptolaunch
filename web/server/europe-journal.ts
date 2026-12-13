import { sign, type KeyObject } from "node:crypto";
import type { RoomView } from "../lib/online/protocol.ts";
import { EUROPE_RECORD_WINDOW, MAX_EUROPE_RECORDS, europeRecordKey, type EuropeRecord } from "./europe-records.ts";
import type { GoalRecord } from "./journal-types.ts";
import { MatchJournal } from "./journal.ts";

type PersistedRoom = RoomView & { fundedAt?: [number | null, number | null] };

export class EuropeJournal extends MatchJournal {
  constructor(path: string) {
    super(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS europe_outbox (
      id TEXT PRIMARY KEY, payload TEXT NOT NULL, recorded_at INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0
    ); CREATE INDEX IF NOT EXISTS europe_outbox_pending ON europe_outbox(sent, recorded_at);`);
  }

  override save(code: string, value: unknown, goals?: { round: number; result: GoalRecord }) {
    const room = value as PersistedRoom;
    const records: EuropeRecord[] = [];
    if (room.ticket) {
      const { matchId, host, guest, stake } = room.ticket;
      for (const side of [0, 1] as const) {
        const time = room.fundedAt?.[side];
        if (room.funded[side] && time) records.push({ kind: "funding", matchId, side, host, guest, stake, time });
      }
    }
    if (goals) records.push({
      kind: "score", code, round: goals.round, host: goals.result.host, guest: goals.result.guest,
      score: goals.result.score, time: goals.result.endedAt,
    });

    this.db.exec("BEGIN");
    try {
      super.save(code, value, goals);
      if (records.length) {
        const insert = this.db.prepare("INSERT OR IGNORE INTO europe_outbox(id,payload,recorded_at) VALUES(?,?,?)");
        for (const record of records) insert.run(europeRecordKey(record), JSON.stringify(record), record.time);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  override prune(before: number) {
    super.prune(before);
    // Keep unsent rows for diagnosis even after the reward reporting window closes.
    this.db.prepare("DELETE FROM europe_outbox WHERE sent=1 AND recorded_at<?").run(before);
  }

  async sync(send: (records: EuropeRecord[]) => Promise<void>) {
    const rows = this.db.prepare(`SELECT id,payload FROM europe_outbox WHERE sent=0 AND recorded_at>=?
      ORDER BY recorded_at,id LIMIT ?`).all(Date.now() - EUROPE_RECORD_WINDOW, MAX_EUROPE_RECORDS);
    if (!rows.length) return;
    await send(rows.map(row => JSON.parse(String(row.payload))));
    const acknowledge = this.db.prepare("UPDATE europe_outbox SET sent=1 WHERE id=?");
    for (const row of rows) acknowledge.run(row.id);
  }
}

export function europeRecordPublisher(endpoint: string, key: KeyObject) {
  return async (records: EuropeRecord[]) => {
    const payload = JSON.stringify(records);
    const signature = sign(null, Buffer.from(payload), key).toString("hex");
    const response = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { "content-type": "application/json", "x-football-heads-signature": signature }, body: payload });
    if (!response.ok) throw new Error(`European match record sync returned ${response.status}.`);
  };
}
