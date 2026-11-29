'use strict';
const db = require('./db');
const L = require('./lists.json');
const { httpError } = require('./http');

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Placeholders: the coordinator renames, adds or removes venues in Settings.
const PLACEHOLDER_VENUES = 10;

function isoPlus(days) {
  const d = new Date(Date.now() + 5.5 * 3600000 + days * 86400000); // India time
  return d.toISOString().slice(0, 10);
}

function defaults() {
  return {
    name: 'Sports Meet',
    // until the coordinator sets the real days: today and the next six (MEET_START / MEET_END override, used by the tests)
    start: process.env.MEET_START || isoPlus(0),
    end: process.env.MEET_END || isoPlus(6),
    venues: Array.from({ length: PLACEHOLDER_VENUES }, (_, i) => ({ id: 'v' + String(i + 1).padStart(2, '0'), name: 'Venue ' + (i + 1) })),
    participation: {}
  };
}

async function loadCfg() {
  const stored = await db.getConfig('meet');
  const d = defaults();
  if (!stored) return d;
  return {
    name: typeof stored.name === 'string' && stored.name.trim() ? stored.name : d.name,
    start: DATE.test(stored.start || '') ? stored.start : d.start,
    end: DATE.test(stored.end || '') ? stored.end : d.end,
    venues: Array.isArray(stored.venues) && stored.venues.length ? stored.venues : d.venues,
    participation: stored.participation && typeof stored.participation === 'object' ? stored.participation : {}
  };
}

function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000) + 1;
}

function cleanName(v, fallback) {
  // names end up in the Google Sheet: never let one start like a formula
  let s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40);
  s = s.replace(/^[=+\-@\s]+/, '');
  return s || fallback;
}

function idNum(id) {
  const m = /^v(\d+)$/.exec(id);
  return m ? Number(m[1]) : 0;
}

// usedVenues: ids of venues that already have entries (they cannot be removed).
function validateCfg(input, current, usedVenues) {
  if (!input || typeof input !== 'object') throw httpError(400, 'Invalid settings');
  const used = usedVenues || new Set();
  const start = String(input.start || '');
  const end = String(input.end || '');
  if (!DATE.test(start) || !DATE.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
    throw httpError(400, 'Check the first and last day');
  }
  const n = daysBetween(start, end);
  if (n < 1 || n > 60) throw httpError(400, 'The meet must be between 1 and 60 days');

  if (!Array.isArray(input.venues) || input.venues.length < 1 || input.venues.length > 20) {
    throw httpError(400, 'Use between 1 and 20 venues');
  }
  const curIds = new Set(current.venues.map((v) => v.id));
  let top = 0;
  curIds.forEach((id) => { top = Math.max(top, idNum(id)); });
  used.forEach((id) => { top = Math.max(top, idNum(id)); });
  const keep = new Set();
  const venues = input.venues.map((v, i) => {
    let id = v && typeof v.id === 'string' && curIds.has(v.id) && !keep.has(v.id) ? v.id : null;
    if (!id) { top += 1; id = 'v' + String(top).padStart(2, '0'); }
    keep.add(id);
    return { id, name: cleanName(v && v.name, 'Venue ' + (i + 1)) };
  });
  const removed = current.venues.filter((v) => !keep.has(v.id));
  removed.forEach((v) => {
    if (used.has(v.id)) throw httpError(400, v.name + ' already has entries, so it cannot be removed. Rename it instead.');
  });
  const seen = new Set();
  venues.forEach((v) => {
    const k = v.name.toLowerCase();
    if (seen.has(k)) throw httpError(400, 'Two venues have the same name: ' + v.name);
    seen.add(k);
  });
  const name = cleanName(input.name, 'Sports Meet').slice(0, 60);
  const participation = {};
  const src = input.participation && typeof input.participation === 'object' ? input.participation : {};
  L.sports.forEach((s) => {
    const n2 = Number(src[s]);
    if (Number.isInteger(n2) && n2 > 0 && n2 <= 99999) participation[s] = n2;
  });
  return { cfg: { name, start, end, venues, participation }, removed: removed.map((v) => v.id) };
}

module.exports = { loadCfg, validateCfg, defaults, daysBetween };
