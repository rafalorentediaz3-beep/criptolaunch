export const BALL_COLORS = [
  { name: "Classic", color: "#f8f6ee", panels: "#182431", description: "The only souvenir from a cup final nobody remembers winning." },
  { name: "Gold", color: "#e7b747", panels: "#744814", description: "The groundskeeper keeps it locked in the empty trophy cabinet." },
  { name: "Sky Blue", color: "#70c3fc", panels: "#174361", description: "It holds the last blue of the sky before the floodlights take over." },
  { name: "Crimson", color: "#f07676", panels: "#681e2c", description: "Found in the net the morning after a derby that was never played." },
  { name: "Mint", color: "#81dfa9", panels: "#235747", description: "It rolled out of the morning fog without a footprint behind it." },
  { name: "Violet", color: "#bc9ff4", panels: "#493372", description: "Its violet seams catch the light long after the floodlights go out." },
] as const;

export const DEFAULT_BALL_COLOR = BALL_COLORS[0].color;
export const BALL_COLOR_STORAGE_KEY = "football-heads:ball-color";

export function validBallColor(value: unknown): value is string {
  return typeof value === "string" && /^#[a-f0-9]{6}$/i.test(value);
}
