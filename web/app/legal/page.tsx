import Link from "next/link";
import type { Metadata } from "next";
import { ESCROW_PROGRAM_ID, explorerUrl } from "@/lib/solana/config";
import { PLATFORM_TREASURY } from "@/lib/solana/fees";
export const metadata: Metadata = {title:"Legal information | Football Heads"};
export default function LegalPage() {
  return <article className="legal-page"><h1>Legal information</h1><p>Football Heads is the name of this website. This page explains the information currently available about its operation.</p>
    <section><h2>Operator information</h2><p>The operator’s legal name, registered address and public contact details have not been supplied. No company registration or gambling licence has been supplied or verified for this website.</p></section>
    <section><h2>Age and access</h2><p>Every player must confirm they are 18 or older before creating or joining an online room, including free rooms. This is a self-declaration; it does not verify identity or establish regulatory authorisation.</p></section>
    <section><h2>Payments you can inspect</h2><p>For a SOL match, both players deposit the same amount. A 4% fee is collected from each deposit and is not refunded on cancellation. The match server acts as the trusted referee. Football Heads pays the network fee for automatic payouts. If automatic payment is unavailable, the winner can sign a claim and pay its network fee.</p><div className="legal-payment-links">{ESCROW_PROGRAM_ID && <a href={explorerUrl(ESCROW_PROGRAM_ID,"address")} target="_blank" rel="noopener noreferrer">View escrow program on Solana</a>}<a href={explorerUrl(PLATFORM_TREASURY,"address")} target="_blank" rel="noopener noreferrer">View the 4% fee recipient</a></div></section>
    <section><h2>Play responsibly</h2><p>Only play where permitted by applicable law. Do not wager money needed for essential expenses or treat gambling as income. Free games are available.</p></section>
    <section><h2>Rules and privacy</h2><p>Read the <Link href="/terms">game rules, fees and recovery terms</Link> and the <Link href="/privacy">privacy information</Link> before playing.</p></section>
  </article>;
}
