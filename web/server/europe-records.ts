import { createPublicKey, randomUUID, verify } from "node:crypto";
import type { Pool } from "pg";
import { MAX_STAKE_LAMPORTS } from "../lib/solana/amounts.ts";

type FundingRecord = {
  kind: "funding"; matchId: string; side: 0 | 1; host: string; guest: string; stake: string; time: number;
};
type ScoreRecord = {
  kind: "score"; code: string; round: number; host: string; guest: string; score: [number, number]; time: number;
};
export type EuropeRecord = FundingRecord | ScoreRecord;

const publicKeyPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const publicKeyHeader = Buffer.from("302a300506032b6570032100", "hex");
export const MAX_EUROPE_RECORDS = 32;
export const EUROPE_RECORD_WINDOW = 30 * 86_400_000;

export function verifyEuropeRecords(body: Uint8Array, signature: string, publicKey: string) {
  if (!/^[a-f0-9]{64}$/.test(publicKey) || !/^[a-f0-9]{128}$/.test(signature)) return false;
  const key = createPublicKey({ format: "der", type: "spki", key: Buffer.concat([publicKeyHeader, Buffer.from(publicKey, "hex")]) });
  return verify(null, body, key, Buffer.from(signature, "hex"));
}

export function europeRecordKey(record: EuropeRecord) {
  return record.kind === "funding" ? `eu-funding:${record.matchId}:${record.side}` : `goals:eu:${record.code}:${record.round}`;
}

export function readEuropeRecords(value: unknown, now = Date.now()): EuropeRecord[] {
  if (!Array.isArray(value) || value.length > MAX_EUROPE_RECORDS) throw new Error("Invalid European match records.");
  return value.map(record => {
    if (!record || typeof record.host !== "string" || typeof record.guest !== "string"
      || !publicKeyPattern.test(record.host) || !publicKeyPattern.test(record.guest) || record.host === record.guest
      || !Number.isSafeInteger(record.time) || record.time < now - EUROPE_RECORD_WINDOW || record.time > now + 60_000) {
      throw new Error("Invalid European match record.");
    }
    const { host, guest, time } = record;
    if (record.kind === "funding" && typeof record.matchId === "string" && /^[a-f0-9]{64}$/.test(record.matchId)
      && (record.side === 0 || record.side === 1) && typeof record.stake === "string" && /^[1-9]\d{0,15}$/.test(record.stake)
      && BigInt(record.stake) <= MAX_STAKE_LAMPORTS) {
      return { kind: "funding", matchId: record.matchId, side: record.side, host, guest, stake: record.stake, time };
    }
    if (record.kind === "score" && typeof record.code === "string" && /^[A-F0-9]{12}$/.test(record.code)
      && Number.isSafeInteger(record.round) && record.round > 0 && Array.isArray(record.score) && record.score.length === 2
      && record.score.every((score: unknown) => typeof score === "number" && Number.isSafeInteger(score) && score >= 0 && score <= 100)) {
      return { kind: "score", code: record.code, round: record.round, host, guest, score: [record.score[0], record.score[1]], time };
    }
    throw new Error("Invalid European match record.");
  });
}

export async function publishEuropeRecords(pool: Pool, records: EuropeRecord[], now = Date.now()) {
  if (!records.length) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO cabezones.rooms(code,data,updated)
        VALUES($1,$2,$3) ON CONFLICT(code) DO NOTHING`, [
        `eu-probe:${randomUUID()}`, JSON.stringify({ recordKind: "europe-probe" }), now,
      ]);
      await client.query("ROLLBACK");
    } catch (error) {
      client.release(true);
      throw error;
    }
    client.release();
    return;
  }
  const rows = records.map(record => ({
    code: europeRecordKey(record),
    data: record.kind === "score"
      ? { recordKind: "online-goal-result", host: record.host, guest: record.guest, score: record.score, endedAt: record.time }
      : {
        recordKind: "europe-funding",
        ticket: { cluster: "mainnet-beta", matchId: record.matchId, host: record.host, guest: record.guest, stake: record.stake },
        funded: [record.side === 0, record.side === 1],
        fundedAt: record.side === 0 ? [record.time, null] : [null, record.time],
        createdAt: record.time,
      },
  }));
  // The key is stable across retries and rematches. These are reporting rows, not rooms the US engine can load.
  await pool.query(`INSERT INTO cabezones.rooms(code,data,updated)
    SELECT code,data,$2 FROM jsonb_to_recordset($1::jsonb) AS record(code text,data jsonb)
    ON CONFLICT(code) DO NOTHING`, [JSON.stringify(rows), now]);
}
