import type { Team } from "./soccer";

import { CUSTOM_TEAM_ID, customTeam, defaultCustomDesign } from "./custom-team.ts";

// Original arcade skins using classic club colours, with the selected forward
// profiles verified against the clubs' public player pages. See docs/PLAYER-SKINS.md.
// Room messages and stored matches use array indexes. Add new clubs at the end.
export const TEAMS: Team[] = [
  { name: "Real Madrid", playerName: "Kylian Mbappé", jerseyNumber: 10, color: "#f5f5f0", accent: "#e5e3df", kit: "plain", trim: "#c6aa64", numberColor: "#23304a", skin: "#b97c57", hair: "#211c1a", hairstyle: "crop" },
  { name: "Barcelona", playerName: "Lamine Yamal", jerseyNumber: 10, color: "#2155a3", accent: "#172b6b", kit: "striped", kitColor: "#b91e40", trim: "#e2bc55", numberColor: "#f4da6b", skin: "#bd885f", hair: "#201a18", hairstyle: "curly" },
  { name: "Manchester United", playerName: "Benjamin Šeško", jerseyNumber: 30, color: "#dc2439", accent: "#20222a", kit: "plain", trim: "#f4f2e9", numberColor: "#fff", skin: "#e8bb99", hair: "#60412c", hairstyle: "quiff" },
  { name: "Liverpool", playerName: "Alexander Isak", jerseyNumber: 9, color: "#ce2438", accent: "#a7192b", kit: "plain", trim: "#f3f2df", numberColor: "#fff", skin: "#875d43", hair: "#1c1817", hairstyle: "swept", beard: true },
  { name: "Paris Saint-Germain", playerName: "Ousmane Dembélé", jerseyNumber: 10, color: "#182b50", accent: "#101f3b", kit: "center", kitColor: "#d2243c", trim: "#eff1ed", numberColor: "#fff", skin: "#805337", hair: "#1b1716", hairstyle: "crop", beard: true },
  { name: "Manchester City", playerName: "Erling Haaland", jerseyNumber: 9, color: "#72b9e4", accent: "#eff2f4", kit: "plain", trim: "#fff", numberColor: "#172c40", skin: "#f0c5a5", hair: "#b58d43", hairstyle: "tied" },
  { name: "Arsenal", playerName: "Bukayo Saka", jerseyNumber: 7, color: "#d51b30", accent: "#e8e8e6", kit: "plain", sleeveColor: "#f5f5ef", trim: "#f5f5ef", numberColor: "#fff", skin: "#86563d", hair: "#231a18", hairstyle: "curly" },
  { name: "Chelsea", playerName: "Cole Palmer", jerseyNumber: 10, color: "#174cb4", accent: "#17387f", kit: "plain", trim: "#f4f3ee", numberColor: "#fff", skin: "#eac0a4", hair: "#553b2c", hairstyle: "crop" },
  { name: "Bayern Munich", playerName: "Harry Kane", jerseyNumber: 9, color: "#ad1728", accent: "#78121b", kit: "plain", trim: "#f5eeed", numberColor: "#fff", skin: "#e8bca2", hair: "#6a4933", hairstyle: "quiff", beard: true },
  { name: "Borussia Dortmund", playerName: "Serhou Guirassy", jerseyNumber: 9, color: "#efcf28", accent: "#252424", kit: "plain", sleeveColor: "#262525", trim: "#262525", numberColor: "#202023", skin: "#754a35", hair: "#201814", hairstyle: "crop", beard: true },
  { name: "Inter Milan", playerName: "Lautaro Martínez", jerseyNumber: 10, color: "#194eaa", accent: "#211f29", kit: "striped", kitColor: "#161821", trim: "#c9ac67", numberColor: "#fff", skin: "#c89673", hair: "#251a17", hairstyle: "quiff", beard: true },
  { name: "AC Milan", playerName: "Andriy Shevchenko", jerseyNumber: 7, color: "#b11f30", accent: "#211f23", kit: "striped", kitColor: "#242124", trim: "#29262a", numberColor: "#fff", skin: "#e4b291", hair: "#684e38", hairstyle: "swept" },
  { name: "Juventus", playerName: "Kenan Yıldız", jerseyNumber: 10, color: "#eeeef1", accent: "#232429", kit: "striped", kitColor: "#28292f", trim: "#f5f5ed", numberColor: "#293047", skin: "#d9a783", hair: "#332620", hairstyle: "swept" },
  { name: "Atlético Madrid", playerName: "Julián Álvarez", jerseyNumber: 19, color: "#f7f6f2", accent: "#202e59", kit: "striped", kitColor: "#cf263b", trim: "#263b68", numberColor: "#202e59", skin: "#d5a17d", hair: "#352822", hairstyle: "quiff" },
  { name: "Benfica", playerName: "Vangelis Pavlidis", jerseyNumber: 14, color: "#cf1c24", accent: "#e6e5df", kit: "plain", trim: "#f7f4eb", numberColor: "#fff", skin: "#d6a185", hair: "#382920", hairstyle: "quiff", beard: true },
];

type Position = "Goalkeeper" | "Defender" | "Midfielder" | "Forward";
type Skills = readonly [speed: number, jump: number, kickPower: number];
type Profile = readonly [name: string, number: number, position: Position, skin: string, hair: string, hairstyle: Team["hairstyle"], skills: Skills, beard?: boolean];

const featuredSkills: Skills[] = [
  [10, 8, 9], [9, 7, 8], [8, 9, 9], [9, 8, 9], [10, 7, 9],
  [9, 9, 10], [9, 7, 8], [8, 7, 9], [7, 8, 10], [8, 9, 9],
  [8, 9, 9], [9, 8, 10], [9, 7, 8], [9, 8, 9], [8, 9, 9],
];

// The order of the clubs and of each set of additional players defines their
// online IDs. Append new players and clubs without moving existing entries.
const clubProfiles: readonly (readonly Profile[])[] = [
  [ // Real Madrid
    ["Thibaut Courtois", 1, "Goalkeeper", "#eac0a0", "#473023", "quiff", [6, 10, 7], true],
    ["Antonio Rüdiger", 22, "Defender", "#794b36", "#211817", "crop", [8, 9, 8], true],
    ["Jude Bellingham", 5, "Midfielder", "#ad7855", "#261e18", "curly", [9, 8, 9]],
  ],
  [ // Barcelona
    ["Joan García", 1, "Goalkeeper", "#e2ab83", "#34261d", "quiff", [6, 10, 7], true],
    ["Pau Cubarsí", 5, "Defender", "#edc2a3", "#61442b", "swept", [7, 8, 7]],
    ["Pedri", 8, "Midfielder", "#db9d72", "#362417", "swept", [8, 7, 8]],
  ],
  [ // Manchester United
    ["Senne Lammens", 1, "Goalkeeper", "#e7b997", "#63452e", "quiff", [6, 9, 7]],
    ["Lisandro Martínez", 6, "Defender", "#d9a276", "#261a14", "crop", [7, 9, 7], true],
    ["Bruno Fernandes", 8, "Midfielder", "#db9e75", "#2d211b", "quiff", [8, 7, 9], true],
  ],
  [ // Liverpool
    ["Alisson Becker", 1, "Goalkeeper", "#dda278", "#483025", "swept", [6, 10, 8], true],
    ["Virgil van Dijk", 4, "Defender", "#a87152", "#271d18", "tied", [8, 10, 8], true],
    ["Dominik Szoboszlai", 8, "Midfielder", "#ebba99", "#5f412e", "quiff", [8, 7, 10]],
  ],
  [ // Paris Saint-Germain
    ["Matvey Safonov", 39, "Goalkeeper", "#ebbb98", "#744729", "quiff", [6, 9, 7], true],
    ["Achraf Hakimi", 2, "Defender", "#c08b61", "#241a17", "crop", [10, 8, 8], true],
    ["Vitinha", 17, "Midfielder", "#dba27a", "#453124", "swept", [8, 7, 9], true],
  ],
  [ // Manchester City
    ["Gianluigi Donnarumma", 1, "Goalkeeper", "#d9a279", "#37251d", "quiff", [6, 10, 8], true],
    ["Joško Gvardiol", 24, "Defender", "#e3ae89", "#473023", "crop", [8, 9, 8], true],
    ["Phil Foden", 47, "Midfielder", "#e9b799", "#392924", "crop", [9, 7, 9]],
  ],
  [ // Arsenal
    ["David Raya", 1, "Goalkeeper", "#dba177", "#2a1b16", "swept", [6, 9, 8], true],
    ["William Saliba", 2, "Defender", "#916044", "#261c18", "crop", [8, 9, 7], true],
    ["Declan Rice", 41, "Midfielder", "#eac0a5", "#553827", "quiff", [8, 8, 9]],
  ],
  [ // Chelsea
    ["Emiliano Martínez", 1, "Goalkeeper", "#e2a883", "#462e22", "quiff", [6, 10, 8], true],
    ["Reece James", 24, "Defender", "#a16d4c", "#271e19", "curly", [8, 8, 9], true],
    ["Moisés Caicedo", 25, "Midfielder", "#8d5c3f", "#1e1713", "crop", [8, 8, 8]],
  ],
  [ // Bayern Munich
    ["Manuel Neuer", 1, "Goalkeeper", "#e9bc9c", "#896341", "quiff", [6, 10, 8]],
    ["Dayot Upamecano", 2, "Defender", "#7d4d36", "#211813", "crop", [8, 9, 8], true],
    ["Joshua Kimmich", 6, "Midfielder", "#eac0a3", "#8c603d", "swept", [8, 7, 9]],
  ],
  [ // Borussia Dortmund
    ["Gregor Kobel", 1, "Goalkeeper", "#e1af8e", "#6f4a32", "quiff", [6, 10, 7], true],
    ["Nico Schlotterbeck", 4, "Defender", "#e7b393", "#745337", "swept", [8, 9, 8], true],
    ["Felix Nmecha", 8, "Midfielder", "#9d684b", "#2b201a", "curly", [8, 8, 8]],
  ],
  [ // Inter Milan
    ["Josep Martínez", 1, "Goalkeeper", "#dcab87", "#422c21", "swept", [6, 9, 7], true],
    ["Alessandro Bastoni", 95, "Defender", "#e4ae90", "#38271d", "quiff", [8, 9, 8], true],
    ["Nicolò Barella", 23, "Midfielder", "#e0ab86", "#3a271b", "crop", [9, 7, 9], true],
  ],
  [ // AC Milan
    ["Mike Maignan", 16, "Goalkeeper", "#794b35", "#201715", "crop", [6, 10, 8], true],
    ["Fikayo Tomori", 23, "Defender", "#8a5940", "#251a15", "curly", [9, 9, 7]],
    ["Luka Modrić", 14, "Midfielder", "#e4b695", "#8c6844", "swept", [7, 7, 9]],
  ],
  [ // Juventus
    ["Guglielmo Vicario", 25, "Goalkeeper", "#dda280", "#423022", "swept", [6, 9, 7], true],
    ["Bremer", 3, "Defender", "#956346", "#241a15", "crop", [8, 10, 8], true],
    ["Manuel Locatelli", 5, "Midfielder", "#e2ae8d", "#513522", "quiff", [7, 8, 9], true],
  ],
  [ // Atlético Madrid
    ["Jan Oblak", 13, "Goalkeeper", "#e4b396", "#583923", "crop", [6, 10, 7], true],
    ["Cristian Romero", 21, "Defender", "#dba37b", "#36251d", "crop", [8, 9, 8], true],
    ["Pablo Barrios", 8, "Midfielder", "#e3ac85", "#4a3021", "swept", [8, 7, 8]],
  ],
  [ // Benfica
    ["Anatoliy Trubin", 1, "Goalkeeper", "#ecc0a5", "#8b6544", "quiff", [6, 10, 7]],
    ["Tomás Araújo", 44, "Defender", "#e2ad87", "#493123", "swept", [8, 9, 7]],
    ["Fredrik Aursnes", 8, "Midfielder", "#ebbd9d", "#a6794c", "swept", [8, 8, 8], true],
  ],
];

export const CLUB_ROSTERS = TEAMS.map((club, clubIndex) => [
  { id: clubIndex, clubIndex, skin: club, position: "Forward" as Position, skills: featuredSkills[clubIndex] },
  ...clubProfiles[clubIndex].map(([playerName, jerseyNumber, position, skin, hair, hairstyle, skills, beard = false], slot) => ({
    id: 100 + clubIndex * 10 + slot,
    clubIndex, position, skills,
    skin: {
      ...club, playerName, jerseyNumber, skin, hair, hairstyle, beard,
      ...(position === "Goalkeeper" && { color: "#238465", accent: "#193c36", trim: "#b1edcf", numberColor: "#fff", kit: "plain" as const, sleeveColor: undefined }),
    },
  })),
]);

export const MEMECOIN_STARS_NAME = "Memecoin Stars";
export const MEMECOIN_STARS = ([
  { id: 501, name: "Bonk", ticker: "BONK", mascot: "shiba", skin: "#ed9f43", color: "#bc4527" },
  { id: 502, name: "Dogwifhat", ticker: "WIF", mascot: "pink-hat", skin: "#bf865d", color: "#a53b74" },
  { id: 503, name: "Pudgy Penguin", ticker: "PENGU", mascot: "penguin", skin: "#273554", color: "#266e99" },
  { id: 504, name: "Popcat", ticker: "POPCAT", mascot: "popcat", skin: "#e5af70", color: "#546a36" },
  { id: 505, name: "Triple T", ticker: "TripleT", mascot: "triple-t", skin: "#ad671f", color: "#111313" },
  { id: 506, name: "Official Trump", ticker: "TRUMP", mascot: "trump", skin: "#f39b45", color: "#202a49" },
] as const).map(({ id, name, ticker, mascot, skin, color }) => ({
  id, clubIndex: id, ticker,
  skin: { name, playerName: name, mascot, skin, color, accent: "#23273c", trim: "#fff5d5",
    hair: "#23273c", hairstyle: "crop", kit: "plain",
    ...(mascot === "triple-t" && { jerseyNumber: 69, sleeveColor: "#f5f5f3", numberColor: "#fff" }),
    ...(mascot === "trump" && { trim: "#f8f6e8", sleeveColor: "#202a49" }),
  } satisfies Team,
}));

const playable = [...CLUB_ROSTERS.flat(), ...MEMECOIN_STARS];
export const playerById = new Map(playable.map(player => [player.id, player]));
export const playerId = (skin: Team) => skin.custom ? CUSTOM_TEAM_ID : playable.find(player => player.skin === skin)?.id ?? 0;
export const clubForPlayer = (id: number) => id === CUSTOM_TEAM_ID ? CUSTOM_TEAM_ID : playerById.get(id)?.clubIndex;
const customClub = customTeam(defaultCustomDesign);
export const clubForLobby = (id: number): Team => id === CUSTOM_TEAM_ID ? customClub : playerById.get(id)?.skin ?? TEAMS[0];
