'use strict';
// PIN login. Roles: admin (coordinator, PIN from ADMIN_PIN), venue (one PIN per
// venue), viewer (read-only PIN). Sessions are signed tokens, valid 14 days.
const crypto = require('crypto');
const db = require('./db');
const { httpError } = require('./http');

const TTL_MS = 14 * 24 * 3600 * 1000;

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) {
    const e = httpError(500, 'SESSION_SECRET is not set. Add 16 or more random characters in the Vercel project settings.');
    e.expose = true;
    throw e;
  }
  return s;
}

function adminPin() {
  const p = process.env.ADMIN_PIN;
  if (!p || p.length < 6) {
    const e = httpError(500, 'ADMIN_PIN is not set. Add a coordinator PIN of 6 or more characters in the Vercel project settings.');
    e.expose = true;
    throw e;
  }
  return p;
}

function mac(body) {
  return crypto.createHmac('sha256', secret()).update(body).digest('base64url');
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + mac(body);
}

function verify(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(mac(parts[0]));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch (_) {
    return null;
  }
}

function hashPin(pin) {
  const salt = crypto.randomBytes(8).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

function checkPin(pin, stored) {
  if (!stored || typeof stored !== 'string' || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const x = crypto.scryptSync(String(pin), salt, 32);
  const y = Buffer.from(hash, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

// Changing ADMIN_PIN or SESSION_SECRET signs the coordinator out everywhere.
function adminTag() {
  return crypto.createHmac('sha256', secret()).update('admin:' + adminPin()).digest('hex').slice(0, 10);
}

function newPv() {
  return crypto.randomBytes(5).toString('hex');
}

async function getPins() {
  return (await db.getConfig('pins')) || {};
}

async function login(who, pin) {
  if (typeof pin !== 'string' || !pin || pin.length > 64) throw httpError(400, 'Enter the PIN');
  if (who === 'admin') {
    if (!safeEqual(pin, adminPin())) return null;
    return { r: 'admin', pv: adminTag(), exp: Date.now() + TTL_MS };
  }
  const pins = await getPins();
  const entry = pins[who];
  if (!entry || !checkPin(pin, entry.h)) return null;
  const sess = { r: who === 'viewer' ? 'viewer' : 'venue', pv: entry.pv, exp: Date.now() + TTL_MS };
  if (sess.r === 'venue') sess.v = who;
  return sess;
}

async function session(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const m = /^Bearer (.+)$/.exec(h);
  const p = m && verify(m[1]);
  if (!p) throw httpError(401, 'Please sign in again');
  if (p.r === 'admin') {
    if (p.pv !== adminTag()) throw httpError(401, 'Please sign in again');
    return { r: 'admin' };
  }
  const pins = await getPins();
  const key = p.r === 'viewer' ? 'viewer' : p.v;
  if (!pins[key] || pins[key].pv !== p.pv) throw httpError(401, 'Your PIN was changed. Please sign in again');
  return p.r === 'viewer' ? { r: 'viewer' } : { r: 'venue', v: p.v };
}

function requireAdmin(s) {
  if (s.r !== 'admin') throw httpError(403, 'Only the coordinator can do this');
}

async function tooManyAttempts(ip) {
  const r = await db.query(
    "SELECT count(*)::int AS n FROM attempts WHERE ip = $1 AND ts > now() - interval '10 minutes'",
    [ip]
  );
  return r.rows[0].n >= 12;
}

async function recordFailure(ip) {
  await db.query('INSERT INTO attempts (ip) VALUES ($1)', [ip]);
  await db.query("DELETE FROM attempts WHERE ts < now() - interval '1 day'");
}

module.exports = {
  sign, verify, hashPin, checkPin, newPv, getPins, login, session, requireAdmin,
  tooManyAttempts, recordFailure
};
