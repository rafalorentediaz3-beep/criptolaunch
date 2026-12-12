import { test } from "node:test";
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { database, sessionDatabase } from "./postgres.ts";
import { SUPABASE_CA } from "./supabase-ca.ts";

test("query pools cap concurrency and release idle clients without unhandled errors", async () => {
  const pool = database({ POSTGRES_URL: "postgres://user:password@db.example.com/postgres", NODE_ENV: "production" });
  try {
    assert.equal(pool.options.max, 2);
    assert.ok(pool.options.idleTimeoutMillis <= 5000);
    assert.ok(pool.listenerCount("error") > 0, "Idle client errors must not become unhandled referee crashes");
  } finally { await pool.end(); }
});

test("Supabase queries use transaction pooling while LISTEN and leader locks keep a single session", async () => {
  const env = {POSTGRES_URL_NON_POOLING:"postgres://user:password@aws-0-us-east-1.pooler.supabase.com:5432/postgres", NODE_ENV:"production"};
  const queries = database(env), sessions = sessionDatabase(env);
  try {
    assert.equal(new URL(queries.options.connectionString).port, "6543");
    assert.equal(new URL(sessions.options.connectionString).port, "5432");
    assert.equal(sessions.options.max, 1);
    assert.equal(queries.options.ssl.rejectUnauthorized, true);
    assert.equal(sessions.options.ssl.rejectUnauthorized, true);
  } finally { await queries.end(); await sessions.end(); }
});

test("query and session URLs retain their explicitly configured database hosts", async () => {
  const env = {POSTGRES_URL:"postgres://user:password@transaction.example.com:6543/postgres", POSTGRES_URL_NON_POOLING:"postgres://user:password@session.example.com:5432/postgres"};
  const queries = database(env), sessions = sessionDatabase(env);
  try {
    assert.equal(new URL(queries.options.connectionString).hostname, "transaction.example.com");
    assert.equal(new URL(sessions.options.connectionString).hostname, "session.example.com");
  } finally { await queries.end(); await sessions.end(); }
});

test("remote database TLS cannot be weakened by URL options", async () => {
  const pool = database({ POSTGRES_URL: "postgres://user:password@db.example.supabase.co/postgres?sslmode=no-verify&sslrootcert=ignored&uselibpqcompat=true", NODE_ENV: "production" });
  try {
    assert.equal(pool.options.ssl.rejectUnauthorized, true);
    assert.ok(pool.options.ssl.ca.includes(SUPABASE_CA));
    assert.equal(new URL(pool.options.connectionString).searchParams.has("sslmode"), false);
    const cert = new X509Certificate(SUPABASE_CA);
    assert.match(cert.subject, /Supabase Root 2021 CA/);
    assert.ok(Date.parse(cert.validTo) > Date.now());
  } finally { await pool.end(); }
});

test("plaintext is allowed only for explicitly configured local development", async () => {
  for (const [host, mode, plain] of [["localhost", "development", true], ["localhost", "production", false], ["db.example.com", "development", false]]) {
    const pool = database({ POSTGRES_URL: `postgres://user:password@${host}/postgres?sslmode=disable`, NODE_ENV: mode });
    try { assert.equal(pool.options.ssl === false, plain); } finally { await pool.end(); }
  }
});
