import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { normalizeUsername, usernameError } from "@/lib/profile/name";
import { PlayersHub } from "../PlayersHub";

export const metadata: Metadata = { title: "Player profile | Football Heads" };

export default async function PublicPlayerPage({ params, searchParams }: {
  params: Promise<{ username: string }>; searchParams: Promise<{ chat?: string; challenge?: string }>;
}) {
  const [{ username }, query] = await Promise.all([params, searchParams]);
  if (usernameError(username)) notFound();
  const panel = query.chat === "1" ? "chat" : query.challenge === "1" ? "challenge" : undefined;
  return <PlayersHub key={`${username}:${panel ?? ""}`} username={normalizeUsername(username)} initialPanel={panel} />;
}
