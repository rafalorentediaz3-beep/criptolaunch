"use client";

import Image from "next/image";
import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatSolDisplay, parseSol } from "@/lib/solana/amounts";
import { wagerAmounts } from "@/lib/solana/fees";
import styles from "./ReplayShowcase.module.css";

const stake = "1.00";
const prize = formatSolDisplay(wagerAmounts(parseSol(stake)).prize);

function ReplayPlayer({ defender = false }: { defender?: boolean }) {
  const sprite = defender ? "defender" : "attacker";
  return (
    <div className={`${styles[sprite]} ${styles.animated}`}>
      <span className={`${styles.supportLeg} ${styles.animated}`} />
      <span className={`${styles.kickingLeg} ${styles.animated}`} />
      <Image className={styles.playerBody} src={`/images/football/replay-${sprite}.webp`} alt="" width={defender ? 334 : 305} height={384} loading="eager" unoptimized />
    </div>
  );
}

export function ReplayShowcase({ decorative = false }: { decorative?: boolean } = {}) {
  const frame = useRef<HTMLElement>(null);
  const [choice, setChoice] = useState<"auto" | "play" | "pause">("auto");
  const [reducedMotion, setReducedMotion] = useState(false);
  const [visible, setVisible] = useState(true);
  const playing = choice === "play" || (choice === "auto" && !reducedMotion);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncPreference = () => setReducedMotion(preference.matches);
    syncPreference();
    preference.addEventListener("change", syncPreference);
    return () => preference.removeEventListener("change", syncPreference);
  }, []);

  useEffect(() => {
    if (!frame.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);

  return (
    <aside ref={frame} className={styles.frame} aria-label={decorative ? undefined : "Football Heads demo replay"} aria-hidden={decorative || undefined} data-motion={choice} data-visible={visible} data-decorative={decorative ? "" : undefined}>
      <div className={styles.field} aria-hidden="true">
        <div className={`${styles.stadium} ${styles.animated}`} />
        <span className={`${styles.goal} ${styles.goalLeft}`} />
        <span className={`${styles.goal} ${styles.goalRight}`} />
        <div className={`${styles.runnerTrack} ${styles.attackerTrack} ${styles.animated}`}>
          <ReplayPlayer />
        </div>
        <div className={`${styles.runnerTrack} ${styles.defenderTrack} ${styles.animated}`}>
          <ReplayPlayer defender />
        </div>
        <div className={`${styles.runnerTrack} ${styles.ballTrack} ${styles.animated}`}>
          <Image className={`${styles.ball} ${styles.animated}`} src="/images/football/replay-ball.webp" alt="" width={112} height={111} loading="eager" unoptimized />
        </div>
        <div className={`${styles.goalGlow} ${styles.animated}`} />
        <span className={`${styles.moveCall} ${styles.clearance} ${styles.animated}`}>Acrobatic clearance</span>
        <span className={`${styles.moveCall} ${styles.volley} ${styles.animated}`}>First-time volley</span>
        <div className={`${styles.goalCall} ${styles.animated}`}>GOAL!</div>
      </div>

      <div className={styles.top}>
        <span className={styles.demo}>Demo replay</span>
        <div className={styles.score} aria-hidden="true">
          <span className={styles.teamWhite}>WHT</span>
          <span className={styles.scoreNumber}>
            <span className={`${styles.before} ${styles.animated}`}>1</span>
            <span className={`${styles.after} ${styles.animated}`}>2</span>
          </span>
          <span>–</span>
          <span>1</span>
          <span className={styles.teamClaret}>CLT</span>
        </div>
        {!decorative && <button type="button" className={styles.toggle} onClick={() => setChoice(playing ? "pause" : "play")} aria-label={playing ? "Pause demo" : "Play demo"}>
          {playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
        </button>}
      </div>

      <div className={`${styles.prize} ${styles.animated}`} aria-hidden="true">
        <span>Demo prize</span>
        <strong>+{prize} SOL</strong>
      </div>
      <span className={styles.caption}>Example match · {stake} SOL per player</span>
      <span className="sr-only">The winner’s example prize is {prize} SOL.</span>
    </aside>
  );
}
