export const DECLARATION_VERSION = "2026-11-19-v1";
export type EligibilityDeclaration = { adult: true; country: string; version: string; declaredAt: number; expiresAt: number };

const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const excluded = new Set(["EU", "UN", "ZZ"]);
export const COUNTRIES = Array.from({ length: 26 * 26 }, (_, index) =>
  String.fromCharCode(65 + Math.floor(index / 26), 65 + index % 26))
  .flatMap((code) => { const name = names.of(code); return name && !excluded.has(code) ? [{ code, name }] : []; })
  .sort((a, b) => a.name.localeCompare(b.name, "en"));
const countries = new Set(COUNTRIES.map((country) => country.code));

export function declaration(value: unknown, expiresAt: number, now = Date.now()): EligibilityDeclaration | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid declaration.");
  const input = value as Record<string, unknown>;
  if (input.adult === false) return null;
  if (input.adult !== true) throw new Error("Confirm you are 18 or older before wagering.");
  const country = input.country ?? "";
  if (typeof country !== "string" || (country !== "" && !countries.has(country))) throw new Error("Invalid country.");
  if (input.version !== DECLARATION_VERSION || !Number.isFinite(expiresAt) || expiresAt <= now) throw new Error("Your session has expired. Sign in with your wallet again.");
  return { adult: true, country, version: DECLARATION_VERSION, declaredAt: now, expiresAt };
}

export function validOnlineDeclaration(value: unknown, now = Date.now()): value is EligibilityDeclaration {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return item.adult === true && item.version === DECLARATION_VERSION && typeof item.country === "string" && (item.country === "" || countries.has(item.country))
    && typeof item.declaredAt === "number" && item.declaredAt <= now && typeof item.expiresAt === "number" && item.expiresAt > now;
}
