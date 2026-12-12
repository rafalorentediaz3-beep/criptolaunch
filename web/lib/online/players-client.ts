export const PLAYERS_API = "/api/online/players";
export const PLAYER_PROFILE_UPDATED = "football-heads:profile-updated";

export async function signOutPlayer() {
  await playersRequest(PLAYERS_API, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "signOut" }), keepalive: true });
}

export async function playersRequest<Result>(url: string, init?: RequestInit): Promise<Result> {
  const response = await fetch(url, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Players is temporarily unavailable.");
  return body;
}

export function playerAction<Result>(wallet: string, data: object, signal?: AbortSignal) {
  return playersRequest<Result>(PLAYERS_API, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet, ...data }), signal });
}

export const playerLink = (username: string) => `/players/${encodeURIComponent(username)}`;
export const challengeLobbyLink = (id: string, stake: string, guest = false) =>
  `/?${new URLSearchParams({ challenge: id, stake, ...(guest && { guest: "1" }) })}#play`;
