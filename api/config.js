'use strict';
const { wrap, httpError } = require('../lib/http');
const auth = require('../lib/auth');
const db = require('../lib/db');
const { loadCfg } = require('../lib/cfg');
const sheets = require('../lib/sheets');
const lists = require('../lib/lists.json');

module.exports = wrap(async (req, res) => {
  if (req.method !== 'GET') throw httpError(405, 'Method not allowed');
  const s = await auth.session(req);
  const cfg = await loadCfg();
  const out = { role: s.r, venue: s.v || null, cfg, lists };
  if (s.r === 'admin') {
    const pins = await auth.getPins();
    const set = {};
    cfg.venues.forEach((v) => { set[v.id] = !!pins[v.id]; });
    set.viewer = !!pins.viewer;
    out.pinsSet = set;
    out.sheet = {
      configured: sheets.configured(),
      mode: sheets.mode(),
      url: sheets.sheetUrl(),
      serviceEmail: sheets.serviceEmail(),
      status: await db.getConfig('sheet')
    };
  }
  res.status(200).json(out);
});
