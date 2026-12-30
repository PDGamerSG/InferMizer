'use strict';

// Public web server: the static pages, plus a live demo of the gateway with invented data.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { createDemo } = require('./demo');
const { limiter, visitor, headers } = require('./limiter');

const root = path.join(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

// Only files found here at the start can be requested, so no address can reach anything else.
function pages() {
  const files = new Map();
  for (const folder of ['.', 'src', 'assets']) {
    for (const name of fs.readdirSync(path.join(root, folder))) {
      const type = types[path.extname(name)];
      if (!type || (folder === '.' && !name.endsWith('.html'))) continue;
      files.set('/' + path.posix.join(folder, name), { type, body: fs.readFileSync(path.join(root, folder, name)) });
    }
  }
  files.set('/', files.get('/index.html'));
  return files;
}

// The security headers are written once, in vercel.json.
function securityHeaders() {
  const rules = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8')).headers
    .map(({ source, headers }) => ({ pattern: new RegExp('^' + source + '$'), headers }));
  return url => Object.fromEntries(rules.filter(rule => rule.pattern.test(url)).flatMap(rule => rule.headers.map(({ key, value }) => [key.toLowerCase(), value])));
}

async function createServer({ origins = [], demo, addressHeader, now } = {}) {
  if (addressHeader && !headers.includes(addressHeader)) throw new Error('ADDRESS_HEADER must be one of ' + headers.join(', '));
  demo ??= await createDemo({ log: message => console.error(message) });
  const files = pages(), secure = securityHeaders();
  // All visitors of a site that forwards to this one arrive from few addresses. So each address may
  // send for many people, and the first forwarded address, which can be invented, gets a lower limit.
  const pair = (most, address, person) => { const shared = limiter(most, address, now), own = limiter(Infinity, person, now); return req => own(req.headers['x-forwarded-for']?.split(',')[0].trim() || visitor(req)) && shared(visitor(req, addressHeader)); };
  const reads = pair(6000, 1500, 120), writes = pair(300, 100, 30);
  const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(value)); };

  async function api(req, res, url) {
    if (req.method === 'GET' && ['/api/live/state', '/api/live/pairs'].includes(url)) {
      if (!reads(req)) return json(res, 429, { error: 'Too many requests. Wait a minute.' });
      if (url === '/api/live/state') return json(res, 200, await demo.state());
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'attachment; filename="sample-pairs.jsonl"' });
      return res.end(demo.pairs().map(pair => JSON.stringify(pair)).join('\n'));
    }
    if (req.method !== 'POST' || url !== '/api/live/act') return json(res, 404, { error: 'Not found' });
    const { origin } = req.headers;
    if (origin && !origins.includes(origin) && origin !== 'https://' + req.headers.host && origin !== 'http://' + req.headers.host) return json(res, 403, { error: 'Open the live page to use this' });
    if (!writes(req)) return json(res, 429, { error: 'Too many actions. Wait a minute.' });
    let text = '';
    for await (const chunk of req) { text += chunk; if (text.length > 1000) return json(res, 413, { error: 'Too large' }); }
    let body;
    try { body = JSON.parse(text); } catch { /* Reported below. */ }
    if (!body || typeof body !== 'object') return json(res, 400, { error: 'Expected JSON' });
    const result = await demo.act(body);
    json(res, result.ok ? 200 : 409, result);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = req.url.split('?')[0];
      if (url === '/healthz') return json(res, 200, { ok: true });
      if (url.startsWith('/api/')) return await api(req, res, url);
      const file = ['GET', 'HEAD'].includes(req.method) && files.get(url);
      if (!file) { res.writeHead(404, { 'content-type': 'text/plain', ...secure(url) }); return res.end('Not found'); }
      res.writeHead(200, { 'content-type': file.type, 'content-length': file.body.length, 'cache-control': url.endsWith('.woff2') ? 'public, max-age=86400' : 'no-cache', ...secure(url) });
      res.end(req.method === 'HEAD' ? undefined : file.body);
    } catch (error) {
      console.error(error.message);
      if (!res.headersSent) json(res, 500, { error: 'Server error' }); else res.destroy();
    }
  });
  server.requestTimeout = 15000;
  return { demo, server, async listen(port = 0, host = '127.0.0.1') { server.listen(port, host); await once(server, 'listening'); return server.address().port; },
    async close() { server.close(); server.closeAllConnections(); await demo.close(); } };
}

if (require.main === module) {
  (async () => {
    const app = await createServer({ origins: (process.env.PUBLIC_ORIGINS || '').split(',').filter(Boolean), addressHeader: process.env.ADDRESS_HEADER });
    console.log('Listening on port ' + await app.listen(Number(process.env.PORT) || 8790, process.env.HOST || '127.0.0.1'));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close());
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { createServer, limiter };
