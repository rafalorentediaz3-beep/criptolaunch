import type { Metadata } from "next";
export const metadata: Metadata = { title: "Privacy | Football Heads", alternates: { canonical: "/privacy" } };
const sections = [
  ["Wallet and sign-in", "The app uses your public address and a login signature to identify you. It does not request private keys, recovery phrases or general access to your funds. A temporary reconnect session is stored in this browser tab."],
  ["Games and deposits", "The server stores players' public addresses, controls, results and escrow references to simulate games, reconnect players and verify payouts. Settled room records are retained for up to 30 days. Score summaries of completed online games are retained to calculate lifetime goal totals. The public rankings display shortened wallet addresses. Solana records are public and cannot be deleted through this app. Local escrow recovery data stays in your browser until you delete it."],
  ["Room chat", "The server keeps up to 10 recent messages with the room so both players can read them when they reconnect. The public room list does not include these messages."],
  ["Player profiles and messages", "When you create a player profile, your username, avatar, online status, friends, online goals and total confirmed match stakes are public. The server stores private messages and shows the latest 50 messages in each conversation to its two signed-in participants. Your browser can remember your profile session for up to 30 days. Disconnecting your wallet ends the profile session."],
  ["Wager declaration", "We store your confirmation that you are 18 or older and its timestamp for access to all online rooms. We do not request identity documents or a birth date. The declaration expires with the session after one hour. You can withdraw it by unchecking the box. Expired sessions are deleted when new sessions are opened and by scheduled server cleanup."],
  ["Service providers", "The website, match server, RPC providers and your wallet process the connections needed to provide this service. Their operators may record technical data, including your IP address. Google Analytics is loaded only if the operator enables it in production."],
  ["Your session", "You can disconnect your wallet in the header and delete local site data through your browser. Disconnecting during an online game does not pause it: the reconnect deadlines described in the rules still apply."],
];
export default function PrivacyPage() {
  return <div className="mx-auto max-w-3xl space-y-6 py-4 text-base leading-7 text-slate-600"><h1 className="text-3xl font-black text-slate-900">Privacy</h1>{sections.map(([title,text]) => <section key={title}><h2 className="text-lg font-bold text-slate-900">{title}</h2><p className="mt-2">{text}</p></section>)}</div>;
}
