"use client";

import { useEffect, useRef, useState } from "react";
import { ControlCluster, drawSoccer } from "./BigHeadSoccer";
import { listenForBallSounds } from "@/lib/ball-audio";
import { WIDTH, HEIGHT, idleControls, displayedTeamName, stepPlayerMotion, type Controls, type Match } from "@/lib/soccer";
import type { RoomView } from "@/lib/online/protocol";

// Match the prediction horizon to half the measured RTT. A 160 ms cap left
// high-latency players waiting on remote snapshots before their movement caught up.
const MAX_PREDICTION_MS = 300;
const MIN_PRESS_MS = 34;
const controlKeys = ["KeyA", "KeyD", "KeyW", "KeyF", "ArrowLeft", "ArrowRight", "ArrowUp", "Space"];
const sameControls = (a: Controls, b: Controls) => a.left === b.left && a.right === b.right && a.jump === b.jump && a.shoot === b.shoot;

export function OnlinePitch({ room, side, connected, onInput, ballColor, ping, readGameSnapshot }: {
  room: RoomView; side: 0 | 1; connected: boolean; onInput: (controls: Controls) => void; ballColor?: string;
  ping: number | null; readGameSnapshot: (room: RoomView) => { game: Match; received: number } | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [updatesPerSecond, setUpdatesPerSecond] = useState<number | null>(null);
  const state = useRef({ room, side, connected, onInput, ballColor, ping, readGameSnapshot });
  state.current = { room, side, connected, onInput, ballColor, ping, readGameSnapshot };
  const touchInput = useRef<(key: string, pressed: boolean) => void>(() => {});
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    const audio = listenForBallSounds();
    const keys = new Set<string>();
    const pressedUntil = new Map<string, number>();
    let controls = idleControls();
    const history: { at: number; controls: Controls }[] = [{ at: 0, controls }];
    let lastSent = -Infinity;
    const playing = () => state.current.connected && state.current.room.phase === "playing";
    function syncInput(now: number, force = false) {
      const held = (...codes: string[]) => codes.some(key => keys.has(key) || (pressedUntil.get(key) ?? 0) > now);
      const next = playing()
        ? { left: held("KeyA", "ArrowLeft"), right: held("KeyD", "ArrowRight"), jump: held("KeyW", "ArrowUp"), shoot: held("KeyF", "Space") }
        : idleControls();
      const changed = !sameControls(next, controls);
      if (changed) {
        controls = next;
        history.push({ at: now, controls });
        while (history.length > 1 && history[1].at <= now - MAX_PREDICTION_MS) history.shift();
      }
      if (force || playing() && (changed || now - lastSent >= 80)) {
        state.current.onInput(controls);
        lastSent = now;
      }
    }
    function input(key: string, pressed: boolean) {
      const now = performance.now();
      if (pressed) {
        if (!playing() || keys.has(key)) return;
        keys.add(key);
        pressedUntil.set(key, now + MIN_PRESS_MS);
      } else keys.delete(key);
      syncInput(now);
    }
    const clear = () => { keys.clear(); pressedUntil.clear(); syncInput(performance.now(), true); };
    touchInput.current = input;
    const down = (event: KeyboardEvent) => {
      if (!playing() || !controlKeys.includes(event.code)
        || event.target instanceof Element && event.target.closest("dialog[open], input, select, textarea")) return;
      event.preventDefault();
      if (!event.repeat) input(event.code, true);
    };
    const up = (event: KeyboardEvent) => input(event.code, false);
    window.addEventListener("keydown", down); window.addEventListener("keyup", up); window.addEventListener("blur", clear);
    let target = state.current.room.game;
    let from = target, display = target;
    let received = performance.now(), predictionFrom = received, duration = 50;
    let round = state.current.room.round, code = state.current.room.code;
    let correctionX = 0, correctionY = 0, lastFrame = received;
    let metricAt = received, snapshotCount = 0;

    function predict(game: Match, slot: 0 | 1, start: number, now: number) {
      const player = { ...game.players[slot] };
      let index = 0;
      while (index + 1 < history.length && history[index + 1].at <= start) index++;
      for (let time = start; time < now;) {
        const end = Math.min(now, time + 1000 / 240, history[index + 1]?.at ?? Infinity);
        stepPlayerMotion(player, history[index].controls, (end - time) / 1000);
        time = end;
        if (history[index + 1]?.at === time) index++;
      }
      return player;
    }

    let frame = 0;
    const render = () => {
      const now = performance.now();
      syncInput(now);
      if (ctx) {
        const { room, side, ballColor, ping, readGameSnapshot } = state.current;
        const snapshot = readGameSnapshot(room);
        const game = snapshot?.game ?? room.game;
        const canPredict = playing() && game.phase === "playing";
        const nextSnapshot = target !== game;
        if (nextSnapshot) snapshotCount++;
        const reset = nextSnapshot && (code !== room.code || round !== room.round || target.phase !== game.phase);
        const snapshotTime = (at: number) => Math.min(now, Math.max(at, now - MAX_PREDICTION_MS));
        const previousPrediction = canPredict && nextSnapshot && !reset
          ? predict(target, side, snapshotTime(predictionFrom), now) : null;
        if (nextSnapshot) {
          const arrival = snapshot?.received ?? now;
          if (playing() && code === room.code && round === room.round && now - arrival < 250) {
            audio.update(target.ballSounds, game.ballSounds);
          }
          duration = Math.max(20, Math.min(80, arrival - received));
          from = reset ? game : display;
          target = game;
          received = arrival;
          predictionFrom = reset ? arrival : arrival - Math.min(MAX_PREDICTION_MS, (ping ?? 50) / 2 + 20);
          round = room.round;
          code = room.code;
        }
        const alpha = Math.max(0, Math.min(1, (now - received) / duration));
        const mix = (a: number, b: number) => a + (b - a) * alpha;
        display = { ...target,
          ball: { ...target.ball, x: mix(from.ball.x, target.ball.x), y: mix(from.ball.y, target.ball.y), spin: mix(from.ball.spin, target.ball.spin) },
          players: target.players.map((player, i) => ({ ...player, x: mix(from.players[i].x, player.x), y: mix(from.players[i].y, player.y) })) as Match["players"],
        };
        if (canPredict) {
          const local = predict(target, side, snapshotTime(predictionFrom), now);
          if (previousPrediction) {
            correctionX += previousPrediction.x - local.x;
            correctionY += previousPrediction.y - local.y;
          }
          const decay = Math.exp(-(now - lastFrame) / 45);
          correctionX = reset ? 0 : Math.max(-35, Math.min(35, correctionX * decay));
          correctionY = reset ? 0 : Math.max(-24, Math.min(24, correctionY * decay));
          display.players[side] = { ...local, x: local.x + correctionX, y: local.y + correctionY };
        } else { correctionX = 0; correctionY = 0; }
        drawSoccer(ctx, display, "local", room.overtime, ballColor);
      }
      if (now - metricAt >= 1000) {
        setUpdatesPerSecond(Math.round(snapshotCount * 1000 / (now - metricAt)));
        snapshotCount = 0;
        metricAt = now;
      }
      lastFrame = now;
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => { cancelAnimationFrame(frame); audio.dispose(); window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); window.removeEventListener("blur", clear); clear(); };
  }, []);
  const player = room.game.players[side];
  return <div className="space-y-3">
    <div className="relative overflow-hidden rounded-2xl">
      <canvas data-game-canvas ref={canvas} width={WIDTH} height={HEIGHT} className="block h-auto w-full" aria-label="Online football match" />
      {(room.phase === "countdown" || !connected) && <div className="absolute inset-0 flex items-center justify-center bg-slate-950/60 text-center">
        <p className="rounded-2xl bg-[#111e2b] px-7 py-5 text-2xl font-black text-white">{!connected ? "Reconnecting…" : room.countdown || "Kick off!"}</p>
      </div>}
    </div>
    {room.phase === "playing" && <p className="text-center text-xs text-slate-400">Ping: {ping === null ? "midiendo…" : `${Math.round(ping)} ms`} · Actualizaciones: {updatesPerSecond ?? "…"}/s</p>}
    <ControlCluster title={`You · ${displayedTeamName(player)}`} color={player.color} keys={["KeyA", "KeyD", "KeyW", "KeyF"]} disabled={!connected || room.phase !== "playing"} onInput={(key, pressed) => touchInput.current(key, pressed)} />
    <p className="text-center text-xs text-slate-400">A/D or arrow keys to move · W or ↑ to jump · F or space to shoot.</p>
  </div>;
}
