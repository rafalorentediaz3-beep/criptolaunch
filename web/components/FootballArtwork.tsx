import Image from "next/image";

export function FootballArtwork({ mode }: { mode: "online" | "solo" | "local" }) {
  return <Image src={`/images/football/${mode}.webp`} width={1200} height={675} sizes="(max-width: 600px) 120px, (max-width: 1000px) 33vw, 420px" alt="" className="football-artwork" priority={mode === "online"} />;
}
