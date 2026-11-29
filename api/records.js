'use strict';
const { wrap, httpError, readBody } = require('../lib/http');
const auth = require('../lib/auth');
const { loadCfg } = require('../lib/cfg');
const records = require('../lib/records');
const sheets = require('../lib/sheets');

module.exports = wrap(async (req, res) => {
  const s = await auth.session(req);

  if (req.method === 'GET') {
    const since = Math.max(0, Number((req.query && req.query.since) || 0) || 0);
    const out = await records.listSince(since);
    out.recs = records.forRole(out.recs, s);
    return res.status(200).json(out);
  }

  if (req.method === 'POST') {
    const cfg = await loadCfg();
    const out = await records.saveRecord(s, readBody(req), cfg);
    // The entry is already stored. The sheet update must not fail the save.
    out.sheet = await sheets.syncOne(out.rec, cfg);
    return res.status(200).json(out);
  }

  throw httpError(405, 'Method not allowed');
});
