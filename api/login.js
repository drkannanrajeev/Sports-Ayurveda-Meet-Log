'use strict';
const { wrap, httpError, readBody, clientIp } = require('../lib/http');
const auth = require('../lib/auth');
const { loadCfg } = require('../lib/cfg');

module.exports = wrap(async (req, res) => {
  const cfg = await loadCfg();

  if (req.method === 'GET') {
    // The sign-in screen needs the venue names before anyone is signed in.
    return res.status(200).json({ venues: cfg.venues, start: cfg.start, end: cfg.end });
  }
  if (req.method !== 'POST') throw httpError(405, 'Method not allowed');

  const body = readBody(req);
  const who = String(body.who || '');
  const valid = who === 'admin' || who === 'viewer' || cfg.venues.some((v) => v.id === who);
  if (!valid) throw httpError(400, 'Choose where you are signing in');

  const ip = clientIp(req);
  if (await auth.tooManyAttempts(ip)) {
    throw httpError(429, 'Too many wrong PINs. Wait 10 minutes and try again.');
  }
  const sess = await auth.login(who, String(body.pin || '').trim());
  if (!sess) {
    await auth.recordFailure(ip);
    throw httpError(401, 'That PIN is not right');
  }
  const out = { token: auth.sign(sess), role: sess.r, venue: sess.v || null };
  res.status(200).json(out);
});
