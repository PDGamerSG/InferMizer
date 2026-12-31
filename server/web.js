'use strict';

// Web sign-in and pages for the team storage. One process, behind a proxy that ends HTTPS.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { once } = require('node:events');
const { connect } = require('./database');
const { store } = require('./store');
const { names } = require('../src/usage');
const { gatewayResults } = require('./gateway');
const { accounts, people, SignIn } = require('./accounts');
const { limiter, visitor, headers: addressHeaders } = require('../hosted/limiter');

const root = path.join(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const largest = { json: 64 * 1024, csv: 8 * 1024 * 1024 };

class Refused extends Error { constructor(message, status) { super(message); this.status = status; } }

// Only files found here at the start can be requested, so no address can reach anything else.
function pages(places) {
  const files = new Map(), add = (url, file, change = body => body) => files.set(url, { type: types[path.extname(url)], body: change(fs.readFileSync(file)) });
  // Workspace pages get a link to the team page. The workspace itself opens with the team's data.
  const linked = body => Buffer.from(body.toString().replace(/(<nav aria-label="Workspace"[^>]*>)/, '$1\n      <a href="team.html">Team</a>')
    // On this server a member is signed in, so a page may not say that nothing is sent.
    .replace('Everything runs in this page. No data is sent anywhere.', 'What you open or type on this page stays on this device. The server only sees that you loaded the page, and your sign-in.')
    .replace('<script src="src/app.js"></script>', '<script src="workspace-data.js"></script>\n  <script src="src/app.js"></script>'));
  for (const name of fs.readdirSync(root)) if (name.endsWith('.html') && name !== 'index.html') add('/' + name, path.join(root, name), linked);
  for (const folder of ['src', 'assets']) for (const name of fs.readdirSync(path.join(root, folder))) if (types[path.extname(name)]) add('/' + folder + '/' + name, path.join(root, folder, name));
  const told = body => places ? Buffer.from(body.toString().replace(/(<span id="places">)[^<]*/, '$1' + places)) : body;
  for (const name of fs.readdirSync(path.join(__dirname, 'web'))) add('/' + name, path.join(__dirname, 'web', name), name === 'team.html' ? told : undefined);
  // Visitors start in the workspace right away: with sample data, or with the team's data on a member's device.
  files.set('/', files.get('/app.html')).set('/index.html', files.get('/app.html'));
  return files;
}

// Members should know which companies hold their data. Only what the server can see itself is said.
function providers({ RENDER, DATABASE_URL }) {
  let host = '';
  try { host = new URL(DATABASE_URL).hostname; } catch { /* An address in another form names nobody. */ }
  const server = RENDER === 'true' && 'Render runs this server', database = /\.neon\.tech$/.test(host) && 'Neon holds the database';
  const known = [server, database].filter(Boolean);
  return known.length ? known.join(', and ') + '.' + (known.length < 2 ? ' Ask the person who runs this server where the rest is.' : ' Both are outside companies.') : undefined;
}

function siteAddress(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Set INFERMIZER_WEB_ORIGIN to the address of this site, such as https://team.example.com'); }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost')) || url.origin !== value.replace(/\/$/, '')) {
    throw new Error('INFERMIZER_WEB_ORIGIN needs https and no path. Only http://localhost works without https');
  }
  return url.origin;
}

function createServer(database, { origin, key, addressHeader, places, log = console.error }) {
  if (addressHeader && !addressHeaders.includes(addressHeader)) throw new Error('INFERMIZER_ADDRESS_HEADER must be one of ' + addressHeaders.join(', '));
  origin = siteAddress(origin);
  const site = new URL(origin), secure = site.protocol === 'https:', files = pages(places), login = accounts(database);
  // No total for everybody: one visitor could use it up and lock all others out.
  const every = limiter(Infinity, 600), entry = limiter(Infinity, 60);
  const cookieName = (secure ? '__Host-' : '') + 'session';
  const headers = {
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin', ...(secure && { 'strict-transport-security': 'max-age=31536000' })
  };
  const cookie = (value, seconds = 365 * 86400) => cookieName + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (secure ? '; Secure' : '');
  const readCookie = req => (req.headers.cookie ?? '').split(/; */).find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);

  function send(req, res, status, value, extra = {}) {
    let body = Buffer.from(JSON.stringify(value));
    const zipped = body.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    if (zipped) body = zlib.gzipSync(body);
    res.writeHead(status, { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': body.length, ...(zipped && { 'content-encoding': 'gzip' }), ...extra });
    res.end(body);
  }
  async function read(req, kind) {
    const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (type !== (kind === 'csv' ? 'text/csv' : 'application/json')) throw new Refused('Unexpected content type', 415);
    const parts = [];
    let size = 0;
    for await (const part of req) { size += part.length; if (size > largest[kind]) throw new Refused('Too large', 413); parts.push(part); }
    const text = Buffer.concat(parts).toString();
    if (kind === 'csv') return text;
    try { const value = JSON.parse(text); if (value && typeof value === 'object' && !Array.isArray(value)) return value; } catch { /* Reported below. */ }
    throw new Refused('Expected a JSON object', 400);
  }

  // Without a session.
  const open = {
    'POST /api/invite': async req => ({ value: await login.invited((await read(req, 'json')).link) }),
    'POST /api/join': async req => ({ value: {}, set: cookie(await login.join((await read(req, 'json')).link)) }),
    'POST /api/sign-out': async req => { await login.signOut(readCookie(req)); return { value: {}, set: cookie('', 0) }; }
  };
  const link = value => ({ link: origin + '/join.html#' + value });
  const days = url => { const value = url.searchParams.get('days'); if (value === null) return undefined; if (!/^[1-9]\d{0,3}$/.test(value)) throw new Refused('Give a whole number of days', 400); return Number(value); };
  // With a session. The store checks the role of the person for each of these.
  const signedIn = {
    'GET /api/me': ({ me }) => ({ user: me.user, role: me.role, company: me.company }),
    'GET /api/usage': ({ team }) => team.records(),
    'GET /api/recommendations': async ({ team, url }) => { const { workloads, cost, savings, start, end } = await team.recommendations({ days: days(url) }); return { cost, savings, start, end, workloads: workloads.map(({ key: _, ...item }) => item) }; },
    'GET /api/switches': ({ results, url }) => results.switches(days(url)),
    'GET /api/savings': ({ results, url }) => results.savings(days(url)),
    'GET /api/members': ({ members }) => members.list(),
    'GET /api/activity': ({ members }) => members.activity(),
    'POST /api/import': async ({ team, req }) => {
      // The page checks this before it sends anything. Other senders are refused here, and nothing is saved.
      const text = await read(req, 'csv');
      if (names(text)) throw new Refused('This file holds names of people. It was not saved. Replace the names by codes first', 400);
      return team.importCSV(text);
    },
    'POST /api/decide': async ({ team, req }) => { const { workload, action, reason } = await read(req, 'json'); if (!['keep', 'test', 'move', 'roll back'].includes(action)) throw new Refused('Choose keep, test, move or roll back', 400); return team.decide(String(workload), action, { reason: reason === undefined ? undefined : String(reason).slice(0, 500) }); },
    'POST /api/members/add': async ({ members, req }) => { const { user, role } = await read(req, 'json'); return link(await members.add(user, role)); },
    'POST /api/members/reset': async ({ members, req }) => link(await members.renew((await read(req, 'json')).user)),
    'POST /api/devices/add': async ({ me, req }) => link(await login.addDevice(me, readCookie(req))),
    'POST /api/members/role': async ({ members, req }) => { const { user, role } = await read(req, 'json'); await members.setRole(user, role); return {}; },
    'POST /api/members/remove': async ({ members, req }) => { await members.remove((await read(req, 'json')).user); return {}; }
  };

  async function api(req, res, url) {
    const address = visitor(req, addressHeader), route = req.method + ' ' + url.pathname;
    // Browsers name the sending page in every POST. Only this site may change anything.
    if (req.method !== 'GET' && req.headers.origin !== origin) throw new Refused('Open this site to do that', 403);
    if (!every(address) || (Object.hasOwn(open, route) && !entry(address))) throw new Refused('Too many requests. Wait a minute', 429);
    if (Object.hasOwn(open, route)) { const { value, set } = await open[route](req); return send(req, res, 200, value, set ? { 'set-cookie': set } : {}); }
    if (!Object.hasOwn(signedIn, route)) throw new Refused('Not found', 404);
    const me = await login.session(readCookie(req));
    if (!me) throw new Refused('Open your private link first', 401);
    const team = store(database, { tenant: me.tenant, actor: me.user, key });
    send(req, res, 200, await signedIn[route]({ me, team, req, url, results: gatewayResults(team), members: people(team, me.user) }));
  }

  const server = http.createServer(async (req, res) => {
    try {
      // A page on another name that points to this server gets nothing.
      if (req.url === '/healthz') return send(req, res, 200, { ok: true });
      if (req.headers.host !== site.host) throw new Refused('Unknown address', 421);
      if (!URL.canParse(req.url, origin)) throw new Refused('Not found', 404);
      const url = new URL(req.url, origin);
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      const file = ['GET', 'HEAD'].includes(req.method) && files.get(url.pathname);
      if (!file) throw new Refused('Not found', 404);
      res.writeHead(200, { ...headers, 'content-type': file.type, 'content-length': file.body.length, 'cache-control': url.pathname.endsWith('.woff2') ? 'public, max-age=86400' : 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : file.body);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      // Our own messages are plain errors. Any other error is a fault, and its text can repeat stored values.
      const own = error.constructor === Error && !error.code;
      const status = error.status ?? (error instanceof SignIn ? 401 : own ? /may not do that/.test(error.message) ? 403 : 400 : error.code === '23514' ? 400 : 500);
      if (status === 500) log('Error ' + (error.code ?? error.name));
      send(req, res, status, { error: status === 500 ? 'The server could not do that' : error.code === '23514' ? 'A value is not allowed' : error.message }, status === 413 ? { connection: 'close' } : {});
    }
  });
  server.requestTimeout = 60000;
  return { server, async listen(port = 0, host = '127.0.0.1') { server.listen(port, host); await once(server, 'listening'); return server.address().port; }, close() { server.close(); server.closeAllConnections(); } };
}

if (require.main === module) (async () => {
  const { DATABASE_URL: address, INFERMIZER_PSEUDONYM_KEY: key, INFERMIZER_WEB_ORIGIN: origin, INFERMIZER_ADDRESS_HEADER: addressHeader, PORT: port, HOST: host } = process.env;
  if (!address || !key || key.length < 32) throw new Error('Set DATABASE_URL and an INFERMIZER_PSEUDONYM_KEY of at least 32 characters');
  siteAddress(origin ?? '');
  const database = await connect(address, { max: 10 }), app = createServer(database, { origin, key, addressHeader, places: providers(process.env) });
  console.log('Listening on port ' + await app.listen(Number(port) || 8795, host || '127.0.0.1') + ' for ' + origin);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close(); database.close(); });
})().catch(error => { console.error(error.severity ? 'Database error ' + error.code : error.message || error.code); process.exitCode = 1; });

module.exports = { createServer, siteAddress, providers };
