import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import Script from "next/script";
import "./globals.css";
import { Providers } from "./providers";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { SearchProvider } from "@/components/SearchContext";
import { SITE_URL } from "@/lib/config";

export const metadata: Metadata = {
  // Absolute base for OG/Twitter image URLs (per-token cards live under
  // /token/[address]/opengraph-image). Override via NEXT_PUBLIC_SITE_URL.
  metadataBase: new URL(SITE_URL),
  title: "Football Heads | Online Games",
  description: "Football Heads with public rooms. Play online, against the CPU or with a friend, for equal SOL stakes or for free.",
};

export const viewport: Viewport = {
  themeColor: "#f4f7f5",
  colorScheme: "light",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  // GA4 id is read from env (kept out of the public source) and inlined into the
  // client at build. Prod-only so localhost / dev traffic never hits analytics.
  const gaId = process.env.NEXT_PUBLIC_GA_ID;
  return (
    <html lang="en">
      <body>
        {process.env.NODE_ENV === "production" && gaId && (
          <>
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
              strategy="afterInteractive"
            />
            <Script id="ga-init" strategy="afterInteractive">
              {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaId}');`}
            </Script>
          </>
        )}
        <Providers>
          <SearchProvider>
            <div className="flex min-h-screen flex-col">
              <Header />
              <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-6">
                {children}
              </main>
              <Footer />
            </div>
          </SearchProvider>
        </Providers>
      </body>
    </html>
  );
}
