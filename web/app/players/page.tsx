import type { Metadata } from "next";
import { PlayersHub } from "./PlayersHub";

export const metadata: Metadata = { title: "Online players | Football Heads" };

export default async function PlayersPage({ searchParams }: { searchParams: Promise<{ connect?: string }> }) {
  const { connect } = await searchParams;
  return <PlayersHub openWallet={connect === "1"} />;
}
