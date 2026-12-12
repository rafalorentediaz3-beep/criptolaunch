import type { Team } from "./soccer";

export const CUSTOM_TEAM_ID = 99;
export const CUSTOM_TEAM_NAME = "Custom team";
export const customChoices = {
  headSize: ["Small", "Normal", "Large", "Super Big Head"],
  eyes: ["Almond", "Round", "Narrow"],
  nose: ["Classic", "Small", "Broad"],
  eyebrows: ["Arched", "Straight", "Bold"],
  mouth: ["Smile", "Neutral", "Grin"],
  hairstyle: ["crop", "quiff", "curly", "swept", "tied"],
  hairVolume: ["Shaved", "Short", "Regular", "Full"],
  kit: ["plain", "striped", "center"],
  shoes: ["Boots", "Trainers", "High tops"],
  headwear: ["None", "Cap", "Bucket hat", "Beanie", "Santa hat"],
} as const;

export type CustomDesign = {
  [Field in keyof typeof customChoices]: typeof customChoices[Field][number];
} & {
  name: string;
  skin: string;
  hair: string;
  jerseyColor: string;
  jerseyNumber: number;
  shoeColor: string;
  sunglasses: boolean;
  necklace: boolean;
};

export const defaultCustomDesign: CustomDesign = {
  name: "", skin: "#bd885f", hair: "#332620", jerseyColor: "#21704b", jerseyNumber: 10, shoeColor: "#eaf3f8",
  headSize: "Normal", eyes: "Almond", nose: "Classic", eyebrows: "Arched", mouth: "Smile",
  hairstyle: "crop", hairVolume: "Regular", kit: "plain", shoes: "Boots", headwear: "None", sunglasses: false, necklace: false,
};

export function validCharacterName(name: string) {
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'-]{0,23}$/u.test(name.trim());
}

export function parseCustomDesign(value: unknown): CustomDesign {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Choose a custom character first.");
  const design = value as Record<string, unknown>;
  const name = typeof design.name === "string" && design.name.length <= 24 ? design.name.trim() : "";
  if (!validCharacterName(name) || typeof design.jerseyNumber !== "number" || !Number.isInteger(design.jerseyNumber)
    || design.jerseyNumber < 0 || design.jerseyNumber > 99
    || typeof design.sunglasses !== "boolean" || typeof design.necklace !== "boolean") {
    throw new Error("Check the character name, shirt number and accessories.");
  }
  function color(field: "skin" | "hair" | "jerseyColor" | "shoeColor") {
    const item = design[field];
    if (typeof item !== "string" || !/^#[a-f0-9]{6}$/i.test(item)) throw new Error("Invalid character colour.");
    return item;
  }
  function choice<Field extends keyof typeof customChoices>(field: Field): CustomDesign[Field] {
    const item = (customChoices[field] as readonly string[]).find(option => option === design[field]);
    if (item === undefined) throw new Error("Invalid character style.");
    return item as CustomDesign[Field];
  }
  return {
    name, jerseyNumber: design.jerseyNumber, sunglasses: design.sunglasses, necklace: design.necklace,
    skin: color("skin"), hair: color("hair"), jerseyColor: color("jerseyColor"), shoeColor: color("shoeColor"),
    headSize: design.headSize === undefined ? "Normal" : choice("headSize"),
    eyes: choice("eyes"), nose: choice("nose"), eyebrows: choice("eyebrows"), mouth: choice("mouth"),
    hairstyle: choice("hairstyle"), hairVolume: choice("hairVolume"), kit: choice("kit"),
    shoes: choice("shoes"), headwear: choice("headwear"),
  };
}

export function customTeam(design: CustomDesign): Team {
  const color = design.jerseyColor;
  const brightness = (parseInt(color.slice(1, 3), 16) * 299 + parseInt(color.slice(3, 5), 16) * 587 + parseInt(color.slice(5, 7), 16) * 114) / 1000;
  const trim = brightness > 155 ? "#20342c" : "#f2f7f3";
  return {
    name: CUSTOM_TEAM_NAME, playerName: design.name || undefined, custom: design,
    skin: design.skin, hair: design.hair, hairstyle: design.hairstyle,
    color, accent: "#19382c", trim, kitColor: trim, kit: design.kit,
    numberColor: design.kit === "center" ? color : trim, jerseyNumber: design.jerseyNumber,
  };
}
