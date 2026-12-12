"use client";

import type { ReactNode } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { SolanaWalletProvider } from "@/components/SolanaWalletProvider";
import { PlayerPresenceProvider } from "@/components/PlayerNavigation";

const LegacyProviders = dynamic(() => import("@/components/LegacyProviders").then((module) => module.LegacyProviders));

export function Providers({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const legacy = !["/", "/terms", "/privacy", "/legal", "/players"].includes(pathname) && !pathname.startsWith("/players/");
  return <SolanaWalletProvider><PlayerPresenceProvider>
    {legacy ? <LegacyProviders>{children}</LegacyProviders> : children}
  </PlayerPresenceProvider></SolanaWalletProvider>;
}
