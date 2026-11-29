'use strict';
require('./env');
// Local preview: node dev/server.js  ->  http://localhost:3000
// Uses an in-memory database and a fake Google Sheet, so nothing is saved.
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'local-dev-secret-0123456789';
process.env.ADMIN_PIN = process.env.ADMIN_PIN || 'coord-9911';
const http = require('http');
const fs = require('fs');
const path = require('path');
const H = require('./harness');

const routes = {
  '/api/login': require('../api/login'),
  '/api/config': require('../api/config'),
  '/api/records': require('../api/records'),
  '/api/admin': require('../api/admin'),
  '/api/cron': require('../api/cron')
};
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };

async function start(port) {
  await H.useMemoryDb();
  const fake = H.useFakeSheets();
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const handler = routes[u.pathname];
    if (handler) {
      let raw = '';
      for await (const c of req) raw += c;
      req.body = raw ? JSON.parse(raw) : undefined;
      req.query = Object.fromEntries(u.searchParams);
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (b) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return res; };
      return handler(req, res);
    }
    let f = u.pathname === '/' ? '/index.html' : u.pathname;
    const file = path.join(__dirname, '..', 'public', f);
    if (!file.startsWith(path.join(__dirname, '..', 'public')) || !fs.existsSync(file)) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(port, r));
  return { server, fake };
}

if (require.main === module) {
  start(Number(process.env.PORT) || 3000).then(() => console.log('Preview at http://localhost:' + (process.env.PORT || 3000) + '  (coordinator PIN: ' + process.env.ADMIN_PIN + ')'));
}
module.exports = { start };
