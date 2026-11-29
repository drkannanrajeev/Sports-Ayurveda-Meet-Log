'use strict';
// Nightly safety net (see vercel.json): rewrites the Google Sheet from the
// database so any entry whose live update failed still reaches the sheet.
const { wrap, httpError } = require('../lib/http');
const { loadCfg } = require('../lib/cfg');
const records = require('../lib/records');
const sheets = require('../lib/sheets');

module.exports = wrap(async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const given = (req.headers && req.headers.authorization) || '';
  if (!secret || given !== 'Bearer ' + secret) throw httpError(401, 'Not allowed');
  if (!sheets.configured()) return res.status(200).json({ skipped: 'sheet not connected' });
  const cfg = await loadCfg();
  try {
    await sheets.writeSummary(cfg);
    const counts = await sheets.resyncAll(await records.listAll(), cfg);
    res.status(200).json({ ok: true, counts });
  } catch (e) {
    await sheets.setStatus(false, e.message);
    throw httpError(502, e.message);
  }
});
