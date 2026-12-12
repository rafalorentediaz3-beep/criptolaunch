import type { BallSound, Match } from "./soccer";

type Sounds = Match["ballSounds"];
const kinds: BallSound[] = ["bounce", "hit"];
let context: AudioContext | undefined;
const buffers: Partial<Record<BallSound, AudioBuffer>> = {};

function unlock() {
  if (!window.AudioContext) return;
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => {});
  } catch {
    // Audio can be unavailable in the browser or blocked by its settings.
  }
}

function makeSound(audio: AudioContext, kind: BallSound) {
  const hit = kind === "hit";
  const length = hit ? 0.12 : 0.085;
  const frequency = hit ? 195 : 335;
  const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate);
  const samples = buffer.getChannelData(0);
  let noise = 0;
  for (let i = 0; i < samples.length; i++) {
    const time = i / audio.sampleRate;
    const phase = 2 * Math.PI * frequency * time * (1 - 0.26 * time / length);
    noise = noise * 0.55 + (Math.random() * 2 - 1) * 0.45;
    const attack = Math.min(1, time / 0.0015);
    const tone = (Math.sin(phase) + 0.25 * Math.sin(phase * 2.45)) * Math.exp(-time / (hit ? 0.023 : 0.016));
    const thump = noise * (hit ? 1.15 : 0.35) * Math.exp(-time / 0.012);
    samples[i] = attack * (tone + thump) * (1 - time / length) * 0.48;
  }
  return buffer;
}

export function listenForBallSounds() {
  const onGesture = () => unlock();
  window.addEventListener("pointerup", onGesture, true);
  window.addEventListener("keydown", onGesture, true);
  const lastPlayed: Partial<Record<BallSound, number>> = {};
  return {
    update(previous: Sounds, current: Sounds) {
      const audio = context;
      if (!current || previous === current || audio?.state !== "running" || document.hidden) return;
      const now = audio.currentTime;
      for (const kind of kinds) {
        const contact = current[kind];
        if (!contact || contact.count <= (previous?.[kind]?.count ?? 0) || now - (lastPlayed[kind] ?? -Infinity) < 0.065) continue;
        const source = audio.createBufferSource();
        source.buffer = buffers[kind] ??= makeSound(audio, kind);
        const volume = audio.createGain();
        volume.gain.value = Math.min(0.7, 0.17 + contact.speed / 1500);
        source.connect(volume).connect(audio.destination);
        source.start();
        lastPlayed[kind] = now;
      }
    },
    dispose() {
      window.removeEventListener("pointerup", onGesture, true);
      window.removeEventListener("keydown", onGesture, true);
    },
  };
}
