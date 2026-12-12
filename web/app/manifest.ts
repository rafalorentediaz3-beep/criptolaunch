import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return { name: "Football Heads", short_name: "Football Heads", description: "Football Heads. Play online, against the CPU or with a friend. Public rooms and equal SOL stakes.", start_url: "/", display: "standalone", lang: "en", background_color: "#f4f7f5", theme_color: "#f4f7f5", icons: [{ src: "/football-mark.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }] };
}
