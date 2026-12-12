import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { goalRecordKey, type GoalRecord } from "./journal-types.ts";

export class MatchJournal {
  readonly db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL)");
  }
  save(code: string, room: unknown, goals?: { round: number; result: GoalRecord }) {
    const updated = Date.now();
    if (goals) {
      this.db.prepare("INSERT INTO rooms(code, data, updated) VALUES (?, ?, ?), (?, ?, ?) ON CONFLICT(code) DO UPDATE SET data=excluded.data, updated=excluded.updated")
        .run(code, JSON.stringify(room), updated, goalRecordKey(code, goals.round), JSON.stringify(goals.result), updated);
    } else {
      this.db.prepare("INSERT INTO rooms(code, data, updated) VALUES (?, ?, ?) ON CONFLICT(code) DO UPDATE SET data=excluded.data, updated=excluded.updated")
        .run(code, JSON.stringify(room), updated);
    }
  }
  load(): unknown[] { return this.db.prepare("SELECT data FROM rooms WHERE json_extract(data, '$.recordKind') IS NULL ORDER BY updated DESC LIMIT 1000").all().map((row) => JSON.parse(row.data as string)); }
  goals(address: string): string {
    const row = this.db.prepare(`SELECT CAST(COALESCE(SUM(CASE
      WHEN json_extract(data,'$.host')=? THEN json_extract(data,'$.score[0]')
      WHEN json_extract(data,'$.guest')=? THEN json_extract(data,'$.score[1]')
      ELSE 0 END),0) AS TEXT) AS goals
      FROM rooms WHERE json_extract(data,'$.recordKind')='online-goal-result'`).get(address, address);
    return String(row?.goals ?? "0");
  }
  async flush() { /* SQLite synchronous=FULL commits each save before returning. */ }
  prune(before: number) { this.db.prepare("DELETE FROM rooms WHERE updated < ? AND json_extract(data, '$.phase') IN ('finished', 'cancelled')").run(before); }
  close() { this.db.close(); }
}
