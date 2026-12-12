import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { DECLARATION_VERSION, declaration, validOnlineDeclaration } from "../lib/online/eligibility.ts";
import { saveDeclaration, currentDeclaration, declarationEligible } from "./eligibility.ts";

const now = 1_800_000_000_000, expires = now + 3_600_000;
const origin = "https://game.example";
const input = { adult: true, version: DECLARATION_VERSION };

test("declaration requires explicit age confirmation and accepts an omitted or empty country", () => {
  for (const payload of [input, { ...input, country: "" }, { ...input, country: "ES" }]) {
    const confirmed = declaration(payload, expires, now);
    assert.equal(validOnlineDeclaration(confirmed, now), true);
    assert.equal(validOnlineDeclaration(confirmed, expires), false);
  }
  for (const invalid of [{ ...input, adult: "true" }, { ...input, adult: 1 }, { ...input, country: "ZZ" }, { ...input, version: "old" }]) {
    assert.throws(() => declaration(invalid, expires, now));
  }
  assert.equal(declaration({ adult: false }, expires, now), null);
  assert.throws(() => declaration(input, now, now));
});

test("PostgreSQL binds declarations to the authenticated wallet, origin and current session", async (t) => {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(`CREATE SCHEMA cabezones;
    CREATE TABLE cabezones.sessions(hash text PRIMARY KEY,address text NOT NULL,origin text NOT NULL,expires bigint NOT NULL,eligibility jsonb);
    CREATE TABLE cabezones.peers(address text PRIMARY KEY,peer text NOT NULL,origin text NOT NULL,session_hash text);`);
  const pool = { query: async (sql, params) => {
    const result = await db.query(sql, params);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  } };
  await pool.query("INSERT INTO cabezones.sessions(hash,address,origin,expires) VALUES($1,$2,$3,$4),($5,$2,$3,$4)", ["first", "wallet", origin, expires, "second"]);
  await pool.query("INSERT INTO cabezones.peers VALUES($1,$2,$3,$4)", ["wallet", "peer", origin, "first"]);
  assert.equal(await declarationEligible(pool, "wallet", origin, now), false);
  const saved = await saveDeclaration(pool, "first", "wallet", origin, { ...input, expiresAt: expires * 100, declaredAt: 0 }, now);
  assert.equal(saved.expiresAt, expires);
  assert.equal(saved.declaredAt, now);
  assert.deepEqual(await currentDeclaration(pool, "first", "wallet", origin, now), saved);
  assert.equal(await declarationEligible(pool, "wallet", origin, now), true);
  for (const [hash, wallet, site] of [["missing", "wallet", origin], ["first", "other", origin], ["first", "wallet", "https://other.example"]]) {
    await assert.rejects(() => saveDeclaration(pool, hash, wallet, site, input, now));
    assert.equal(await currentDeclaration(pool, hash, wallet, site, now), null);
    assert.equal(await declarationEligible(pool, wallet, site, now), wallet === "wallet" && site === origin);
  }
  await pool.query("UPDATE cabezones.peers SET session_hash=$1 WHERE address=$2", ["second", "wallet"]);
  assert.equal(await declarationEligible(pool, "wallet", origin, now), false);
  await saveDeclaration(pool, "second", "wallet", origin, { ...input, country: "CN" }, now);
  assert.equal(await declarationEligible(pool, "wallet", origin, now), true);
  await saveDeclaration(pool, "second", "wallet", origin, { adult: false }, now);
  assert.equal(await declarationEligible(pool, "wallet", origin, now), false);
  await saveDeclaration(pool, "second", "wallet", origin, input, now);
  assert.equal(await currentDeclaration(pool, "second", "wallet", origin, expires), null);
  assert.equal(await declarationEligible(pool, "wallet", origin, expires), false);
  await assert.rejects(() => saveDeclaration(pool, "second", "wallet", origin, input, expires));
  await pool.query("DELETE FROM cabezones.sessions WHERE hash=$1", ["second"]);
  assert.equal(await declarationEligible(pool, "wallet", origin, now), false);
});
