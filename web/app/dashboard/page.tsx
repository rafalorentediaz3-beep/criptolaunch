import type { Metadata } from "next";
import { LiveDashboard } from "@/components/StakeLeaderboard";

export const metadata: Metadata = { title: "Live Dashboard | Football Heads" };

export default function DashboardPage() {
  return <LiveDashboard />;
}
