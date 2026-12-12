import { CUSTOM_TEAM_ID, parseCustomDesign } from "../custom-team";
import { normalizeUsername, usernameError } from "../profile/name";
import { playerById } from "../teams";
import type { PlayerAvatar } from "./players";

type GuestProfile = PlayerAvatar & { username: string };
const key = "football-heads:guest-profile";

export function readGuestProfile(): GuestProfile | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (!stored || typeof stored.username !== "string" || usernameError(stored.username)) return null;
    const { username, player } = stored;
    if (player === CUSTOM_TEAM_ID) return { username, player, custom: parseCustomDesign(stored.custom) };
    if (playerById.has(player)) return { username, player, custom: null };
  } catch { /* Storage can be disabled or cleared. */ }
  return null;
}

export function saveGuestProfile(profile: GuestProfile) {
  const saved = { ...profile, username: normalizeUsername(profile.username) };
  try { window.localStorage.setItem(key, JSON.stringify(saved)); }
  catch { /* The active page can still use the chosen character. */ }
  return saved;
}
