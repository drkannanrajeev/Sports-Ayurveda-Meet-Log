'use strict';
// Validation, saving and the audit trail. All checks run on the server, so a
// modified or outdated phone page cannot write bad data.
const db = require('./db');
const L = require('./lists.json');
const { httpError } = require('./http');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AUDIT_KEYS = ['date', 'venue', 'recorder', 'sport', 'age', 'sex', 'enc', 'onset', 'cat', 'region', 'mgmt',
  'outcome', 'referral', 'serious', 'code', 'who', 'district', 'moreCats', 'moreRegions', 'ageYears', 'name', 'phone', 'refWhy', 'notes', 'preventive', 'preCond', 'postCond', 'sessions', 'issues', 'status'];

const bad = (m) => httpError(400, m);

// A daily summary is one per venue, day and sport: its id is built from all three.
function sportSlug(sport) {
  return String(sport).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
const oneOf = (v, list, label) => {
  if (!list.includes(v)) throw bad('Invalid ' + label);
  return v;
};
const subset = (arr, list, label, min) => {
  if (!Array.isArray(arr)) throw bad('Invalid ' + label);
  const out = Array.from(new Set(arr));
  if (out.length < min || out.some((x) => !list.includes(x))) throw bad('Invalid ' + label);
  return out;
};
const count = (v, label) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isInteger(n) || n < 0 || n > 9999) throw bad('Enter a whole number from 0 to 9999 for ' + label);
  return n;
};
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);

function normalize(rec, cfg) {
  if (!rec || typeof rec !== 'object') throw bad('Missing entry');
  const type = oneOf(rec.type, ['clinical', 'daily'], 'record type');
  const date = String(rec.date || '');
  // Any real calendar date is accepted: events are not tied to one fixed window.
  if (!DATE.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date || date < '2000-01-01' || date > '2099-12-31') {
    throw bad('Enter a valid date');
  }
  const venue = String(rec.venue || '');
  if (!cfg.venues.some((v) => v.id === venue)) throw bad('Unknown venue');
  const recorder = text(rec.recorder, 40);
  if (recorder.length < 2) throw bad('Enter the recorder name');
  const id = String(rec.id || '');
  const out = { id, type, date, venue, recorder };

  if (type === 'daily') {
    const dsport = oneOf(rec.sport, L.sports, 'sport');
    if (id !== 'daily_' + date + '_' + venue + '_' + sportSlug(dsport)) throw bad('Invalid summary id');
    out.sport = dsport;
    out.preventive = count(rec.preventive, 'preventive care');
    out.preCond = count(rec.preCond == null || rec.preCond === '' ? 0 : rec.preCond, 'pre-event conditioning');
    out.postCond = count(rec.postCond == null || rec.postCond === '' ? 0 : rec.postCond, 'post-event conditioning');
    out.sessions = count(rec.sessions, 'group sessions');
    out.mgmt = subset(rec.mgmt || [], L.mgmt, 'interventions', 0);
    out.issues = subset(rec.issues || [], L.issues, 'issues', 0);
    out.notes = text(rec.notes, 500);
    return out;
  }

  if (!/^c_[a-z0-9]{6,40}$/.test(id)) throw bad('Invalid entry id');
  out.sport = oneOf(rec.sport, L.sports, 'sport');
  out.age = oneOf(rec.age, L.age, 'age category');
  out.sex = oneOf({ Boys: 'Male', Girls: 'Female' }[rec.sex] || rec.sex, L.sex, 'sex');
  out.enc = oneOf(rec.enc, L.enc, 'encounter type');
  const conditioning = /^(Pre|Post)-event conditioning$/.test(out.enc);
  if (conditioning) {
    // A conditioning session for one athlete: no injury fields.
    out.onset = ''; out.cat = ''; out.region = ''; out.outcome = ''; out.referral = 'None';
    out.mgmt = subset(rec.mgmt || [], L.mgmt, 'management', 0);
    out.serious = false; out.flagAuto = false;
  } else {
    out.onset = oneOf(rec.onset, L.onset, 'onset');
    out.cat = oneOf(rec.cat, L.cat, 'complaint');
    out.region = oneOf(rec.region, L.region, 'body region');
    out.mgmt = subset(rec.mgmt, L.mgmt, 'management', 1);
    out.outcome = oneOf(rec.outcome, L.outcome, 'outcome');
    out.referral = oneOf(rec.referral, L.referral, 'referral');
    const extra = (list, allowed, what, not) => {
      const v = subset(list || [], allowed, what, 0).filter((x) => x !== not);
      if (new Set(v).size !== v.length) throw bad('Repeated ' + what);
      if (v.length > 3) throw bad('At most 3 additional ' + what);
      return v;
    };
    out.moreCats = extra(rec.moreCats, L.cat, 'complaints', out.cat);
    out.moreRegions = extra(rec.moreRegions, L.region, 'body regions', out.region);
    const auto = L.flagged.includes(out.cat) || out.moreCats.some((c) => L.flagged.includes(c));
    out.serious = auto || rec.serious === true;
    out.flagAuto = auto;
    if (out.serious && out.referral === 'None') throw bad('A serious injury needs a referral');
  }
  const code = text(rec.code, 14).toUpperCase();
  if (code && !/^[A-Z0-9._-]+$/.test(code)) throw bad('The athlete code can only use letters, numbers, dot, dash and underscore');
  out.code = code;
  out.who = rec.who ? oneOf(rec.who, L.who, 'beneficiary type') : 'Athlete';
  out.district = oneOf(rec.district, L.district, 'district');
  if (rec.ageYears === '' || rec.ageYears == null) out.ageYears = null;
  else {
    const ay = Number(rec.ageYears);
    if (!Number.isInteger(ay) || ay < 4 || ay > 99) throw bad('Age in years must be a whole number from 4 to 99');
    out.ageYears = ay;
  }
  const digits = String(rec.phone == null ? '' : rec.phone).replace(/[\s()+-]/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  if (digits && !/^[6-9]\d{9}$/.test(digits)) throw bad('Phone number must be a 10-digit mobile number (or left empty)');
  out.phone = digits;
  out.name = text(rec.name, 60);
  out.refWhy = out.referral === 'None' ? '' : text(rec.refWhy, 120);
  out.notes = text(rec.notes, 500);
  return out;
}

function diff(a, b) {
  const ch = {};
  AUDIT_KEYS.forEach((k) => {
    const x = JSON.stringify(a[k] === undefined ? null : a[k]);
    const y = JSON.stringify(b[k] === undefined ? null : b[k]);
    if (x !== y) ch[k] = [a[k] === undefined ? null : a[k], b[k] === undefined ? null : b[k]];
  });
  return ch;
}

function actor(sess) {
  return sess.r === 'admin' ? 'coordinator' : 'venue:' + sess.v;
}

async function write(c, doc) {
  const r = await c.query(
    `INSERT INTO records (id, type, date, venue, status, doc)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       type = EXCLUDED.type, date = EXCLUDED.date, venue = EXCLUDED.venue,
       status = EXCLUDED.status, doc = EXCLUDED.doc,
       rev = nextval('rec_rev'), updated_at = now()
     RETURNING rev::float8 AS rev`,
    [doc.id, doc.type, doc.date, doc.venue, doc.status, JSON.stringify(doc)]
  );
  return r.rows[0].rev;
}

function canTouch(sess, venue) {
  return sess.r === 'admin' || (sess.r === 'venue' && sess.v === venue);
}

async function saveRecord(sess, body, cfg) {
  if (sess.r === 'viewer') throw httpError(403, 'This sign-in is view-only');
  const action = body.action || 'save';
  const now = new Date().toISOString();
  const by = actor(sess);

  if (action === 'save') {
    const f = normalize(body.rec, cfg);
    if (!canTouch(sess, f.venue)) throw httpError(403, 'You can only record for your own venue');
    return db.tx(async (c) => {
      const cur = (await c.query('SELECT doc FROM records WHERE id = $1 FOR UPDATE', [f.id])).rows[0];
      const old = cur && cur.doc;
      let doc;
      if (!old) {
        doc = Object.assign({}, f, {
          status: 'active', createdAt: now, createdBy: by, updatedAt: now,
          audit: [{ t: now, who: f.recorder, by, act: 'create' }]
        });
      } else {
        if (old.type !== f.type) throw bad('Entry id is already used');
        if (!canTouch(sess, old.venue)) throw httpError(403, 'You can only change entries from your own venue');
        const next = Object.assign({}, old, f, { status: 'active' });
        delete next.voidReason;
        const ch = diff(old, next);
        const act = old.status === 'voided' ? 'restore' : 'edit';
        if (!Object.keys(ch).length) {
          // same data again: a retried upload. Nothing to change.
          const rev = (await c.query('SELECT rev::float8 AS rev FROM records WHERE id = $1', [f.id])).rows[0].rev;
          return { rec: Object.assign({}, old, { rev }), changed: false };
        }
        next.updatedAt = now;
        next.updatedBy = by;
        next.audit = (old.audit || []).concat([{ t: now, who: f.recorder, by, act, ch }]);
        doc = next;
      }
      const rev = await write(c, doc);
      return { rec: Object.assign({}, doc, { rev }), changed: true };
    });
  }

  if (action === 'void' || action === 'restore') {
    const id = String(body.id || '');
    const who = text(body.who, 40) || by;
    const reason = action === 'void' ? oneOf(body.reason, L.voidWhy, 'reason') : null;
    return db.tx(async (c) => {
      const cur = (await c.query('SELECT doc FROM records WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!cur) throw httpError(404, 'Entry not found');
      const old = cur.doc;
      if (!canTouch(sess, old.venue)) throw httpError(403, 'You can only change entries from your own venue');
      const wantStatus = action === 'void' ? 'voided' : 'active';
      if (old.status === wantStatus) {
        const rev = (await c.query('SELECT rev::float8 AS rev FROM records WHERE id = $1', [id])).rows[0].rev;
        return { rec: Object.assign({}, old, { rev }), changed: false };
      }
      const doc = Object.assign({}, old, { status: wantStatus, updatedAt: now, updatedBy: by });
      const entry = { t: now, who, by, act: action };
      if (action === 'void') { doc.voidReason = reason; entry.reason = reason; } else { delete doc.voidReason; entry.ch = { status: ['voided', 'active'] }; }
      doc.audit = (old.audit || []).concat([entry]);
      const rev = await write(c, doc);
      return { rec: Object.assign({}, doc, { rev }), changed: true };
    });
  }

  throw bad('Unknown action');
}

function forRole(recs, sess) {
  if (!sess || sess.r !== 'viewer') return recs;
  return recs.map((d) => { const x = Object.assign({}, d); delete x.phone; delete x.name; return x; });
}

async function listSince(since) {
  const r = await db.query(
    'SELECT doc, rev::float8 AS rev FROM records WHERE rev > $1 ORDER BY rev LIMIT 20000',
    [since]
  );
  return { recs: r.rows.map((x) => Object.assign({}, x.doc, { rev: x.rev })) };
}

async function listAll() {
  const r = await db.query('SELECT doc, rev::float8 AS rev FROM records ORDER BY date, rev');
  return r.rows.map((x) => Object.assign({}, x.doc, { rev: x.rev }));
}

module.exports = { forRole, saveRecord, listSince, listAll, normalize, diff, sportSlug, AUDIT_KEYS };
