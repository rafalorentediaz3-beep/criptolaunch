import { COMMUNITY_X_URL } from "@/lib/community";

export function XAccountButton({ label = "X" }: { label?: string }) {
  const content = <><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M18.9 2H22l-6.8 7.8L23.2 22h-6.3L12 14.6 5.5 22H2.3l7.2-8.3L1.8 2h6.5l4.5 6.8L18.9 2Zm-1.1 18h1.7L7.3 4H5.5l12.3 16Z" /></svg><span className={label === "X" ? "sr-only" : undefined}>{label}</span></>;
  return <a className="community-x-button" href={COMMUNITY_X_URL} target="_blank" rel="noopener noreferrer" aria-label="Football Heads on X">{content}</a>;
}
