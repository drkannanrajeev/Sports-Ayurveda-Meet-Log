'use strict';
// Thin Postgres layer. Works with Neon, Supabase, Vercel Postgres or any
// standard connection string in DATABASE_URL. Tables are created on first use.

let pool = null;
let override = null; // tests replace the client
let schemaReady = null;

const SCHEMA = [
  `CREATE SEQUENCE IF NOT EXISTS rec_rev`,
  `CREATE TABLE IF NOT EXISTS records (
     id text PRIMARY KEY,
     type text NOT NULL,
     date text NOT NULL,
     venue text NOT NULL,
     status text NOT NULL DEFAULT 'active',
     doc jsonb NOT NULL,
     rev bigint NOT NULL DEFAULT nextval('rec_rev'),
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS records_rev_idx ON records (rev)`,
  `CREATE TABLE IF NOT EXISTS config (
     key text PRIMARY KEY,
     value jsonb NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS attempts (
     ip text NOT NULL,
     ts timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS attempts_ip_idx ON attempts (ip, ts)`
];

function setClient(c) {
  override = c;
  schemaReady = null;
}

function getPool() {
  if (!pool) {
    const raw = process.env.DATABASE_URL;
    if (!raw) {
      const e = new Error('DATABASE_URL is not set. Add it in the Vercel project settings.');
      e.expose = true;
      throw e;
    }
    const { Pool } = require('pg');
    const u = new URL(raw);
    const local = /^(localhost|127\.|\[::1\])/.test(u.hostname);
    u.searchParams.delete('sslmode');
    pool = new Pool({
      connectionString: u.toString(),
      max: 1,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 8000,
      ssl: local ? false : { rejectUnauthorized: false }
    });
    pool.on('error', () => { pool = null; });
  }
  return pool;
}

async function query(text, params) {
  if (override) return override.query(text, params);
  return getPool().query(text, params);
}

async function tx(fn) {
  if (override) return override.tx(fn);
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally {
    c.release();
  }
}

function ready() {
  if (!schemaReady) {
    schemaReady = (async () => {
      for (const stmt of SCHEMA) {
        try {
          await query(stmt);
        } catch (e) {
          // two cold starts creating the same object at once: retry once
          await new Promise((r) => setTimeout(r, 250));
          await query(stmt);
        }
      }
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

async function getConfig(key) {
  const r = await query('SELECT value FROM config WHERE key = $1', [key]);
  return r.rows[0] ? r.rows[0].value : null;
}

async function setConfig(key, value) {
  await query(
    `INSERT INTO config (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)]
  );
}

module.exports = { query, tx, ready, setClient, getConfig, setConfig, SCHEMA };
