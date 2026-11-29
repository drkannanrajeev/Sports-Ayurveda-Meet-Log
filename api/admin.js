'use strict';
// Coordinator-only actions: settings, PINs, Google Sheet setup and repair.
const crypto = require('crypto');
const { wrap, httpError, readBody } = require('../lib/http');
const auth = require('../lib/auth');
const db = require('../lib/db');
const { loadCfg, validateCfg } = require('../lib/cfg');
const records = require('../lib/records');
const sheets = require('../lib/sheets');

function needSheet() {
  if (!sheets.configured()) {
    throw httpError(400, 'The Google Sheet is not connected yet. Add GOOGLE_SHEET_ID and GOOGLE_SERVICE_ACCOUNT_JSON in Vercel, redeploy, then try again.');
  }
}

async function fullSync(cfg) {
  await sheets.setup(cfg);
  return sheets.resyncAll(await records.listAll(), cfg);
}

function sheetError(e) {
  return httpError(502, 'Google Sheets said: ' + e.message);
}

module.exports = wrap(async (req, res) => {
  if (req.method !== 'POST') throw httpError(405, 'Method not allowed');
  const s = await auth.session(req);
  auth.requireAdmin(s);
  const body = readBody(req);
  const cfg = await loadCfg();

  switch (body.action) {
    case 'config-save': {
      const usedRows = await db.query('SELECT DISTINCT venue FROM records');
      const { cfg: next, removed } = validateCfg(body.cfg, cfg, new Set(usedRows.rows.map((r) => r.venue)));
      await db.setConfig('meet', next);
      if (removed.length) {
        const pins = await auth.getPins();
        removed.forEach((id) => { delete pins[id]; });
        await db.setConfig('pins', pins);
      }
      let sheet = 'off';
      if (sheets.configured() && body.deferSheet) sheet = 'pending';
      else if (sheets.configured()) {
        try { await fullSync(next); sheet = 'ok'; } catch (e) { await sheets.setStatus(false, e.message); sheet = 'failed'; }
      }
      return res.status(200).json({ cfg: next, sheet });
    }

    case 'pins-generate': {
      const ids = cfg.venues.map((v) => v.id).concat(['viewer']);
      const targets = Array.isArray(body.targets) ? body.targets.filter((t) => ids.includes(t)) : [];
      if (!targets.length) throw httpError(400, 'Choose which PINs to create');
      const pins = await auth.getPins();
      const issued = {};
      const used = new Set();
      targets.forEach((t) => {
        let p;
        do { p = String(crypto.randomInt(100000, 1000000)); } while (used.has(p));
        used.add(p);
        issued[t] = p;
        pins[t] = { h: auth.hashPin(p), pv: auth.newPv() };
      });
      await db.setConfig('pins', pins);
      return res.status(200).json({ pins: issued });
    }

    case 'sheet-setup': {
      needSheet();
      try {
        const counts = await fullSync(cfg);
        return res.status(200).json({ ok: true, counts });
      } catch (e) { await sheets.setStatus(false, e.message); throw sheetError(e); }
    }

    case 'sheet-resync': {
      needSheet();
      try {
        await sheets.writeSummary(cfg);
        const counts = await sheets.resyncAll(await records.listAll(), cfg);
        return res.status(200).json({ ok: true, counts });
      } catch (e) { await sheets.setStatus(false, e.message); throw sheetError(e); }
    }

    default:
      throw httpError(400, 'Unknown action');
  }
});
