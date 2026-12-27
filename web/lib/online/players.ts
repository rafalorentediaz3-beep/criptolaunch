import { CUSTOM_TEAM_ID, customTeam, type CustomDesign } from "../custom-team.ts";
import { playerById, TEAMS } from "../teams.ts";
import type { Team } from "../soccer.ts";

export type PlayerAvatar = { player: number; custom: CustomDesign | null };
export type PlayerCard = { id: string; username: string; avatar: PlayerAvatar; online: boolean };
export type PlayerProfile = PlayerCard & { rank: string; rankLevel: number; goalTarget: string | null; goals: string; stakedLamports: string; friends: PlayerCard[] };
export type PlayerChallenge = {
  id: string; player: PlayerCard; outgoing: boolean; state: "pending" | "accepted";
  stake: string; room: string | null;
};
export type PlayerDirectory = {
  signedIn: boolean; me: PlayerCard | null; players: PlayerCard[]; profile: PlayerProfile | null;
  incoming: PlayerCard[]; outgoing: PlayerCard[]; friends: PlayerCard[]; challenges: PlayerChallenge[]; conversations: PlayerCard[];
};
export type DirectMessage = {
  id: string; text: string; mine: boolean; sentAt: string;
  challengeState?: "pending" | "accepted" | "declined" | "expired" | null;
  challengeStake?: string | null;
};

export function avatarTeam(avatar: PlayerAvatar): Team {
  return avatar.player === CUSTOM_TEAM_ID && avatar.custom ? customTeam(avatar.custom) : playerById.get(avatar.player)?.skin ?? TEAMS[0];
}

export function isPlayerChallengeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}
