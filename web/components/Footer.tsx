import Link from "next/link";
import { SOLANA_CLUSTER } from "@/lib/solana/config";
import { XAccountButton } from "./XAccountButton";
export function Footer() {
  return <footer className="site-footer"><div><span>Football Heads · Online rooms 18+</span><nav aria-label="Footer navigation"><Link href="/privacy">Privacy</Link><Link href="/legal">Legal information</Link><Link href="/terms">Rules & terms</Link><Link href="/contact">Contact</Link><XAccountButton /></nav><span>{SOLANA_CLUSTER === "mainnet-beta" ? "Solana mainnet" : "Solana test network"}</span></div></footer>;
}
