import type { Pool } from "pg";
import { declaration, validOnlineDeclaration, type EligibilityDeclaration } from "../lib/online/eligibility.ts";
import { database } from "./postgres.ts";

export async function saveDeclaration(pool: Pool, hash: string, address: string, origin: string, input: unknown, now = Date.now()) {
  const session = await pool.query("SELECT expires FROM cabezones.sessions WHERE hash=$1 AND address=$2 AND origin=$3 AND expires>$4", [hash, address, origin, now]);
  if (!session.rowCount) throw new Error("Your session has expired. Sign in with your wallet again.");
  const value = declaration(input, Number(session.rows[0].expires), now);
  const result = await pool.query("UPDATE cabezones.sessions SET eligibility=$4 WHERE hash=$1 AND address=$2 AND origin=$3 AND expires>$5 RETURNING hash", [hash, address, origin, value ? JSON.stringify(value) : null, now]);
  if (!result.rowCount) throw new Error("Your session has expired. Sign in with your wallet again.");
  return value;
}

export async function currentDeclaration(pool: Pool, hash: string, address: string, origin: string, now = Date.now()): Promise<EligibilityDeclaration | null> {
  const result = await pool.query("SELECT eligibility FROM cabezones.sessions WHERE hash=$1 AND address=$2 AND origin=$3 AND expires>$4", [hash, address, origin, now]);
  const value = result.rows[0]?.eligibility;
  return validOnlineDeclaration(value, now) ? value : null;
}

export async function declarationEligible(pool: Pool, address: string, origin: string, now = Date.now()) {
  const result = await pool.query(`SELECT s.eligibility FROM cabezones.sessions s
    JOIN cabezones.peers p ON p.session_hash=s.hash AND p.address=s.address AND p.origin=s.origin
    WHERE p.address=$1 AND p.origin=$2 AND s.expires>$3`, [address, origin, now]);
  return validOnlineDeclaration(result.rows[0]?.eligibility, now);
}

export function declarationAccess(env: NodeJS.ProcessEnv = process.env) {
  let pool: Pool | null = null;
  return (address: string, origin: string) => declarationEligible(pool ||= database(env), address, origin);
}
