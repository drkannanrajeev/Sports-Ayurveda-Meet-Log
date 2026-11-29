'use strict';
const db = require('./db');

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function readBody(req) {
  let b = req.body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch (_) { b = null; }
  }
  if (!b || typeof b !== 'object') throw httpError(400, 'Invalid request');
  return b;
}

function clientIp(req) {
  const h = req.headers || {};
  const f = h['x-forwarded-for'] || h['x-real-ip'] || '';
  return String(f).split(',')[0].trim() || 'unknown';
}

function wrap(fn) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await db.ready();
      await fn(req, res);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(e);
      const msg = status >= 500 && !e.expose
        ? 'Server error. Check the database settings and the function logs in Vercel.'
        : e.message;
      res.status(status).json({ error: msg });
    }
  };
}

module.exports = { wrap, httpError, readBody, clientIp };
