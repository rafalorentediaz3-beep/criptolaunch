export type GoalRecord = {
  recordKind: "online-goal-result";
  host: string;
  guest: string;
  score: [number, number];
  endedAt: number;
};

export const goalRecordKey = (code: string, round: number) => `goals:${code}:${round}`;

export interface Journal {
  save(code: string, room: unknown, goals?: { round: number; result: GoalRecord }): void;
  load(): unknown[];
  flush(): Promise<void>;
  prune(before: number): void | Promise<void>;
  close(): void | Promise<void>;
}
