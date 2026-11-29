'use strict';
// Local stand-ins used by tests and `npm run dev`: an in-memory Postgres (PGlite)
// and a fake Google Sheets service. Nothing here is deployed to Vercel.
const path = require('path');
const db = require('../lib/db');
const sheets = require('../lib/sheets');

async function useMemoryDb() {
  const { PGlite } = require('@electric-sql/pglite');
  const pg = new PGlite();
  db.setClient({
    query: (t, p) => pg.query(t, p),
    tx: (fn) => pg.transaction((t) => fn({ query: (x, p) => t.query(x, p) }))
  });
  return pg;
}

// A small in-memory imitation of the parts of the Sheets API the app uses.
function useFakeSheets() {
  const tabs = {}; // title -> {id, rows: [[...]]}
  let nextId = 1;
  const calls = [];
  const colNum = (s) => s.split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const parse = (range) => {
    const [tab, rest] = decodeURIComponent(range).split('!');
    const m = /^([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/.exec(rest);
    return { tab, c1: colNum(m[1]), r1: m[2] ? Number(m[2]) : 1, c2: m[3] ? colNum(m[3]) : colNum(m[1]), r2: m[4] ? Number(m[4]) : null };
  };
  const requester = async (method, p, body) => {
    calls.push(method + ' ' + decodeURIComponent(p).slice(0, 80));
    const [pathPart, qs] = p.split('?');
    if (pathPart === '' && method === 'GET') {
      return { sheets: Object.keys(tabs).map((t) => ({ properties: { title: t, sheetId: tabs[t].id } })) };
    }
    if (pathPart === ':batchUpdate') {
      (body.requests || []).forEach((r) => {
        if (r.addSheet) { const t = r.addSheet.properties.title; if (tabs[t]) throw new Error('tab exists'); tabs[t] = { id: nextId++, rows: [] }; }
      });
      return {};
    }
    if (pathPart.startsWith('/values/')) {
      let range = pathPart.slice(8);
      let action = '';
      const ci = range.lastIndexOf(':');
      if (/:(append|clear)$/.test(decodeURIComponent(range))) { action = decodeURIComponent(range).split(':').pop(); range = encodeURIComponent(decodeURIComponent(range).replace(/:(append|clear)$/, '')); }
      const r = parse(range);
      const tab = tabs[r.tab];
      if (!tab) { const e = new Error('Unable to parse range: ' + r.tab); e.status = 400; throw e; }
      if (method === 'GET') {
        const col = r.c1 - 1;
        const out = tab.rows.map((row) => (row && row[col] !== undefined && row[col] !== '' ? [row[col]] : []));
        return { values: out };
      }
      if (action === 'clear') {
        const from = r.r1 - 1;
        tab.rows = from === 0 ? [] : tab.rows.slice(0, from);
        return {};
      }
      if (action === 'append') {
        body.values.forEach((v) => tab.rows.push(v.slice()));
        return {};
      }
      if (method === 'PUT') {
        body.values.forEach((v, i) => { tab.rows[r.r1 - 1 + i] = v.slice(); });
        return {};
      }
    }
    throw new Error('Fake sheets: unhandled ' + method + ' ' + p);
  };
  sheets.setRequester(requester);
  return { tabs, calls };
}

// Vercel-style request/response objects for calling handlers directly.
function mockReq(method, body, opts) {
  opts = opts || {};
  return { method, body, query: opts.query || {}, headers: Object.assign({ 'x-forwarded-for': opts.ip || '10.0.0.1' }, opts.token ? { authorization: 'Bearer ' + opts.token } : {}) };
}
function mockRes() {
  const r = { code: 200, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
async function call(handler, method, body, opts) {
  const res = mockRes();
  await handler(mockReq(method, body, opts), res);
  return res;
}

module.exports = { useMemoryDb, useFakeSheets, call, path };
