"use client";

import { ArrowRight, Check, X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { BALL_COLORS, validBallColor } from "@/lib/ball-colors";
import { drawBall } from "./BigHeadSoccer";
import styles from "./BallPicker.module.css";

function BallPreview({ color }: { color: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(3, 0, 0, 3, 0, 0);
    ctx.clearRect(0, 0, 40, 40);
    drawBall(ctx, { x: 20, y: 20, spin: .2 }, color, false);
  }, [color]);
  return <canvas className={styles.ball} ref={canvas} width={120} height={120} aria-hidden="true" />;
}

const customBall = {
  name: "Custom color",
  description: "Mix a shade to match your kit.",
};
const ballDetails = (color: string) => BALL_COLORS.find(ball => ball.color === color) ?? customBall;

export function BallPicker({ color, onChange, menuTile = false }: { color: string; onChange: (color: string) => void; menuTile?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const selected = ballDetails(color);

  return <>
    <button type="button" className={`team-pick-trigger ${styles.trigger} ball-picker-trigger${menuTile ? " portal-menu-tile portal-menu-picker portal-menu-picker-ball" : ""}`}
      aria-label={`Match ball: ${selected.name}. Change ball`} aria-haspopup="dialog"
      onClick={() => dialog.current?.showModal()}>
      <span className={`${styles.thumbnail} ball-picker-icon`}><BallPreview color={color} /></span>
      {menuTile ? <>
        <strong>Match ball</strong>
        <span>Only you see your ball color.</span>
        <b>Choose your ball <span aria-hidden="true">→</span></b>
      </> : <>
        <span className="team-pick-copy"><span className="team-pick-label">Choose your ball</span><strong>{selected.name}</strong></span>
        <ArrowRight className="team-pick-arrow" size={17} aria-hidden="true" />
      </>}
    </button>
    <dialog className={`team-roster-dialog ${styles.dialog}`} ref={dialog} aria-labelledby={id}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <header className="team-roster-header">
        <h2 id={id}>Ball collection</h2>
        <button type="button" className="team-roster-close" aria-label="Close ball collection" onClick={() => dialog.current?.close()}><X size={21} /></button>
      </header>
      <div className={styles.collection}>
        <section className={styles.preview} aria-label="Ball preview">
          <div className={styles.display}><BallPreview color={color} /></div>
          <strong>{selected.name}</strong>
          <p>{selected.description}</p>
          <small>Only you see this ball color.</small>
          <button type="button" className="arena-button" onClick={() => dialog.current?.close()}>Done</button>
        </section>
        <div className={styles.choices}>
          <ul aria-label="Available balls">
            {BALL_COLORS.map((ball, index) => <li key={ball.color}><button type="button" aria-label={ball.name}
              aria-describedby={`${id}-ball-${index}`} aria-pressed={color === ball.color}
              onClick={() => onChange(ball.color)}>
              <span className={styles.choiceBall}><BallPreview color={ball.color} /></span>
              <span className={styles.choiceCopy}>
                <strong>{ball.name}</strong>
                <span id={`${id}-ball-${index}`}>{ball.description}</span>
              </span>
              {color === ball.color && <Check size={16} aria-hidden="true" />}
            </button></li>)}
          </ul>
          <label>Custom color<input type="color" value={color} onChange={event => {
            if (validBallColor(event.target.value)) onChange(event.target.value.toLowerCase());
          }} /></label>
        </div>
      </div>
    </dialog>
  </>;
}
