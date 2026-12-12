import type { SolanaSignInInput } from "@solana/wallet-standard-features";
import type { Controls, Match } from "../soccer";
import type { SolanaCluster } from "../solana/config";
import type { EligibilityDeclaration } from "./eligibility";
import type { CustomDesign } from "../custom-team";

export type RoomPhase = "waiting" | "ready" | "funding" | "countdown" | "playing" | "settling" | "finished" | "cancelled";
export const MAX_CHAT_BYTES = 280;
export const ROOM_CHAT_LIMIT = 10;
export type RoomChatMessage = { id: string; side: 0 | 1; text: string; sentAt: number };
export type RoomAction =
  | { type: "room_message"; code: string; text: string }
  | { type: "propose_stake"; code: string; revision: number; stake: string };
export type Ticket = {
  code: string; matchId: string; host: string; guest: string; referee: string;
  stake: string; depositDeadline: number; settleDeadline: number; programId: string; cluster: SolanaCluster;
};
export type RoomView = {
  code: string; phase: RoomPhase; host: string; guest: string | null;
  stake: string; funded: [boolean, boolean]; connected: [boolean, boolean];
  ready: [boolean, boolean]; expiresAt: number;
  ticket: Ticket | null; countdown: number; overtime: boolean;
  reconnectUntil: [number | null, number | null]; winner: 0 | 1 | null;
  reason: string | null; settlementSignature: string | null; resultHash: string | null; game: Match;
  settlementError?: boolean;
  endedAt?: number;
  roomNetLamports?: [string, string];
  round?: number;
  termsRevision?: number;
  rematchOpen?: boolean;
  chatOpen?: boolean;
};
export type LobbyRoom = { code: string; host: string; stake: string; team: number; challenge?: true };
export type ServerConfig = { cluster: SolanaCluster; programId: string; referee: string; wagersEnabled: boolean; mainnet: boolean;
  feeBasisPoints: number; treasury: string; playerPaysNetwork: boolean; eligibilityMode?: "declaration" | "external"; automaticSettlement?: boolean;
  playBalance?: { feePayer: string; hostReserveLamports: number } };
export type PlayStakeOffer = {
  requestId: string; matchId: string; owner: string; delegate: string; feePayer: string;
  transaction: string; blockhash: string; lastValidBlockHeight: number; networkFeeLamports: number;
};
export type TransactionOffer = {
  requestId: string; matchId: string; action: "create" | "fund-start" | "start" | "settle";
  payer: string; transaction: string; blockhash: string; lastValidBlockHeight: number;
  networkFeeLamports: number; outcome?: number; resultHash?: string;
};
export type ServerMessage =
  | { type: "hello"; config: ServerConfig }
  | { type: "challenge"; input: SolanaSignInInput }
  | { type: "authenticated"; address: string; token: string; eligibility?: EligibilityDeclaration | null }
  | { type: "eligibility"; declaration: EligibilityDeclaration | null }
  | { type: "lobby"; rooms: LobbyRoom[] }
  | { type: "room"; room: RoomView; side: 0 | 1 }
  | { type: "room_chat"; code: string; messages: RoomChatMessage[] }
  | { type: "goal_total"; goals: string }
  | { type: "left" }
  | { type: "transaction"; offer: TransactionOffer }
  | { type: "play_stake_offer"; offer: PlayStakeOffer }
  | { type: "play_stake_submitted"; requestId: string; signature: string }
  | { type: "pong"; sentAt: number }
  | { type: "error"; message: string };
export type ClientMessage =
  | { type: "challenge"; address: string }
  | { type: "authenticate"; address: string; signedMessage: number[]; signature: number[]; format?: { kind: "offchainMessage"; messageVersion: 1 } }
  | { type: "resume"; address: string; token: string }
  | { type: "eligibility"; adult: boolean; country: string; version: string }
  | { type: "create"; stake: string; team: number; custom?: CustomDesign; challengeId?: string }
  | { type: "join"; code: string; team: number; custom?: CustomDesign }
  | { type: "ready"; code: string; revision?: number }
  | RoomAction
  | { type: "input"; sequence: number; controls: Controls }
  | { type: "leave" }
  | { type: "logout" }
  | { type: "funding" }
  | { type: "prepare_deposit" | "prepare_settlement"; requestId: string }
  | { type: "prepare_play_stake"; requestId: string }
  | { type: "submit_play_stake"; requestId: string; offerId: string; signature: string }
  | { type: "settlement_submitted"; matchId: string; signature: string }
  | { type: "ping"; sentAt: number };

export function validControls(value: unknown): value is Controls {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return Object.keys(record).length === 4 && ["left", "right", "jump", "shoot"].every((key) => typeof record[key] === "boolean");
}

export function validRoomAction(value: { type: string; [key: string]: unknown }): value is RoomAction {
  if (typeof value.code !== "string" || !/^[A-F0-9]{12}$/.test(value.code)) return false;
  if (value.type === "room_message") {
    return typeof value.text === "string" && !!value.text.trim() && !/[\u0000-\u001f\u007f]/.test(value.text)
      && new TextEncoder().encode(value.text).length <= MAX_CHAT_BYTES;
  }
  return value.type === "propose_stake" && typeof value.stake === "string" && /^\d{1,16}$/.test(value.stake)
    && typeof value.revision === "number" && Number.isSafeInteger(value.revision) && value.revision >= 0;
}

export function validPlayStakeOperation(value: {type: string; requestId?: unknown; offerId?: unknown; signature?: unknown}): value is Extract<ClientMessage, {type: "prepare_play_stake" | "submit_play_stake"}> {
  if (value.type !== "prepare_play_stake" && value.type !== "submit_play_stake") return false;
  const id = (input: unknown) => typeof input === "string" && /^[a-zA-Z0-9-]{1,64}$/.test(input);
  return id(value.requestId) && (value.type === "prepare_play_stake" || id(value.offerId)
    && typeof value.signature === "string" && /^[A-Za-z0-9+/]{86}==$/.test(value.signature));
}
