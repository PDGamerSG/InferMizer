'use strict';

// Sign-in, roles and pages against a real Postgres. Start it with "npm test" in server/.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { Client } = require('pg');
const { missing, start, until, stop } = require('./support');
const { migrate, createTenant, setMember, inviteMember } = require('../migrate');
const { connect } = require('../database');
const { createServer, providers, siteAddress } = require('../web');
const { main: setup, addresses } = require('../setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { header } = require('../../src/usage');

const password = randomBytes(16).toString('hex'), key = randomBytes(32).toString('hex');
const csv = (checked = 100) => header + '\n2026-12-01,p-3f9a62c1d07be845,Support,Reply,Large,Small,100,9.000000,1.000000,' + checked + ',' + checked + ',0';

test('only a safe site address is accepted', () => {
  assert.equal(siteAddress('https://team.example.com/'), 'https://team.example.com');
  for (const bad of ['', 'team.example.com', 'http://team.example.com', 'https://team.example.com/x', 'https://a:b@team.example.com', 'ftp://localhost']) assert.throws(() => siteAddress(bad), /INFERMIZER_WEB_ORIGIN/);
});

test('the setup makes a direct and a pooled address from either one', () => {
  const direct = 'postgresql://owner:s%40cret@ep-cool-sky-12345.ap-southeast-1.aws.neon.tech/neondb';
  for (const given of [direct + '?sslmode=require&channel_binding=require', direct.replace('12345.', '12345-pooler.')]) {
    assert.deepEqual(addresses(given, 'pw'), { admin: direct + '?sslmode=verify-full', app: 'postgresql://infermizer_app:pw@ep-cool-sky-12345-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=verify-full' });
  }
  for (const bad of ['', 'psql postgresql://a:b@c/d', 'https://a:b@c/d', 'postgresql://c/d', 'postgresql://a:b@c', 'postgresql://infermizer_app:b@c/d']) assert.throws(() => addresses(bad, 'pw'), error => !/a:b/.test(error.message));
});

test('team web server', { skip: missing, timeout: 180000 }, async t => {
  let database, app, adminUrl, superUrl, origin, port;
  const query = async (text, values) => { const client = new Client({ connectionString: adminUrl }); await client.connect(); try { return (await client.query(text, values)).rows; } finally { await client.end(); } };

  // One browser: it keeps cookies and sends the site as its origin.
  let browsers = 0;
  function browser() {
    const jar = new Map(), address = '10.0.0.' + ++browsers;
    const call = (method, path, body, { headers = {}, type = 'application/json' } = {}) => new Promise((resolve, reject) => {
      const sent = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      const request = http.request({ port, host: '127.0.0.1', method, path, headers: { host: new URL(origin).host, 'x-forwarded-for': 'invented, ' + address, ...(method === 'POST' && { origin, 'content-type': type }), cookie: [...jar].map(([name, value]) => name + '=' + value).join('; '), ...headers } }, async response => {
        const parts = [];
        for await (const part of response) parts.push(part);
        for (const line of response.headers['set-cookie'] ?? []) { const [, name, value] = /^([^=]+)=([^;]*)/.exec(line); if (value) jar.set(name, value); else jar.delete(name); }
        const text = Buffer.concat(parts).toString();
        resolve({ status: response.statusCode, headers: response.headers, text, body: response.headers['content-type'] === 'application/json' ? JSON.parse(text) : null });
      }).on('error', reject);
      request.end(sent);
    });
    return { jar, get: path => call('GET', '/api/' + path), post: (path, body, options) => call('POST', '/api/' + path, body ?? {}, options), call,
      join(link) { return this.post('join', { link }); } };
  }
  const company = async (name, owner) => { const id = await createTenant(adminUrl, name, owner), page = browser(), { status } = await page.join(await inviteMember(adminUrl, id, owner)); assert.equal(status, 200); return { id, page }; };

  try {
    const pgPort = start('postgres', 5432, '-e', 'POSTGRES_PASSWORD=' + password);
    superUrl = `postgres://postgres:${password}@127.0.0.1:${pgPort}/postgres`;
    adminUrl = superUrl;
    await until(() => query('SELECT 1'));
    await query(`CREATE ROLE platform_owner LOGIN CREATEROLE CREATEDB BYPASSRLS PASSWORD '${password}'`);
    await query('CREATE DATABASE team OWNER platform_owner');
    adminUrl = `postgres://platform_owner:${password}@127.0.0.1:${pgPort}/team`;
    const appUrl = `postgres://infermizer_app:${password}@127.0.0.1:${pgPort}/team`;
    await migrate(adminUrl, appUrl);
    database = await connect(appUrl, { max: 4 });
    origin = 'http://localhost:8795';
    const faults = [];
    app = createServer(database, { origin, key, addressHeader: 'x-forwarded-for', log: text => faults.push(text) });
    port = await app.listen();
    const alpha = await company('Alpha', 'mira');

    await t.test('a private link works once and signs in one device', async () => {
      const { headers } = await browser().join(await inviteMember(adminUrl, (await company('Cookies', 'x')).id, 'x'));
      assert.match(headers['set-cookie'][0], /HttpOnly; SameSite=Strict; Max-Age=31536000$/);
      assert.deepEqual((await alpha.page.get('me')).body, { user: 'mira', role: 'owner', company: 'Alpha' });
      assert.equal((await browser().get('me')).status, 401);
      const link = (await alpha.page.post('members/add', { user: 'dev', role: 'viewer' })).body.link.split('#')[1];
      for (let i = 0; i < 2; i++) assert.deepEqual((await browser().post('invite', { link })).body, { user: 'dev', company: 'Alpha' }, 'looking does not use the link');
      const both = await Promise.all([browser().join(link), browser().join(link)]);
      assert.deepEqual(both.map(result => result.status).sort(), [200, 401]);
      const [tenant, token] = link.split('.'), second = (await company('Second', 'zed')).id;
      for (const bad of [link, tenant + '.' + randomBytes(32).toString('base64url'), second + '.' + token, tenant, '', undefined, null, 5, { toString: 1 }, ['a.b']]) {
        for (const path of ['invite', 'join']) assert.deepEqual((({ status, text }) => [status, text])(await browser().post(path, { link: bad })), [401, '{"error":"This link is not valid any more. Ask an owner for a new one"}'], path + ' ' + JSON.stringify(bad));
      }
      await alpha.page.post('members/remove', { user: 'dev' });
    });

    await t.test('a person can add a device, and a reset signs all of them out', async () => {
      const { page } = await company('Devices', 'boss'), first = browser(), second = browser(), take = result => result.body.link.split('#')[1];
      await first.join(take(await page.post('members/add', { user: 'ana', role: 'viewer' })));
      const link = take(await first.post('devices/add'));
      assert.equal((await query("SELECT expires_at < now() + interval '16 minutes' AS soon FROM invites WHERE user_id = 'ana'"))[0].soon, true);
      assert.equal((await second.join(link)).status, 200);
      assert.deepEqual((await second.get('me')).body, { user: 'ana', role: 'viewer', company: 'Devices' });
      assert.equal((await first.get('me')).status, 200);
      const row = (await page.get('members')).body.find(item => item.user === 'ana');
      assert.deepEqual([row.devices, row.invited], [2, null]);
      assert.equal((await browser().post('devices/add')).status, 401);
      // A reset wins, also against a lost device that asks for one more link at the same moment.
      let made = 0;
      for (let i = 0; i < 30; i++) {
        const asking = first.post('devices/add');
        await new Promise(resolve => setTimeout(resolve, i % 7));
        const next = take(await page.post('members/reset', { user: 'ana' })), answer = await asking;
        if (answer.status === 200) { made++; assert.equal((await browser().join(take(answer))).status, 401, 'round ' + i); }
        for (const device of [first, second]) assert.equal((await device.get('me')).status, 401);
        assert.equal((await first.join(next)).status, 200);
      }
      assert.ok(made > 0, 'the race happened');
    });

    await t.test('each role can do its part and nothing more', async () => {
      const team = { owner: alpha.page };
      for (const role of ['viewer', 'admin']) { team[role] = browser(); await team[role].join((await alpha.page.post('members/add', { user: role, role })).body.link.split('#')[1]); }
      assert.equal((await team.viewer.post('import', csv(), { type: 'text/csv' })).status, 403);
      // One name among codes is enough. The answer does not repeat it, and nothing is saved.
      for (const name of ['Asha Rao', 'p-3f9a62c1d07be84', 'asha@example.com']) {
        const mixed = await team.admin.post('import', csv() + '\n' + csv().split('\n')[1].replace('p-3f9a62c1d07be845', name).replace('2026-12-01', '2026-12-02'), { type: 'text/csv' });
        assert.equal(mixed.status, 400, name);
        assert.doesNotMatch(mixed.body.error, /Asha/);
      }
      assert.deepEqual((await team.viewer.get('usage')).body, []);
      assert.deepEqual((await team.admin.post('import', csv(), { type: 'text/csv' })).body, { rows: 1, changed: 1, skipped: 0, checksKept: 0, repeated: false });
      const [item] = (await team.viewer.get('recommendations')).body.workloads;
      assert.equal(item.status, 'Totals only');
      const decision = { workload: item.id, action: 'move', reason: 'Reviewed' };
      const status = async (method, path, body) => Promise.all(['viewer', 'admin', 'owner'].map(async role => (await team[role][method](path, body)).status));
      assert.deepEqual(await status('post', 'decide', decision), [403, 200, 200]);
      assert.deepEqual(await status('get', 'usage'), [200, 200, 200]);
      assert.deepEqual(await status('get', 'members'), [403, 200, 200]);
      assert.deepEqual(await status('get', 'activity'), [403, 403, 200]);
      for (const [path, body] of [['members/add', { user: 'x', role: 'owner' }], ['members/reset', { user: 'mira' }], ['members/role', { user: 'viewer', role: 'owner' }], ['members/remove', { user: 'mira' }]]) {
        assert.deepEqual([(await team.viewer.post(path, body)).status, (await team.admin.post(path, body)).status], [403, 403], path);
      }
      const seen = (await team.viewer.get('recommendations')).body.workloads[0];
      assert.equal(seen.decision.action, 'move');
      assert.ok(['admin', 'mira'].includes(seen.decision.actor));
      const everything = (await team.owner.get('usage')).text + (await team.owner.get('recommendations')).text + (await team.owner.get('activity')).text;
      assert.doesNotMatch(everything, /Asha/);

      // A new role works at once, without signing in again.
      await alpha.page.post('members/role', { user: 'viewer', role: 'admin' });
      assert.equal((await team.viewer.get('members')).status, 200);
      await alpha.page.post('members/remove', { user: 'viewer' });
      assert.equal((await team.viewer.get('me')).status, 401);
      assert.equal((await alpha.page.get('recommendations')).body.workloads[0].decision.action, 'move');
    });

    await t.test('a team always keeps an owner, also when two act at once', async () => {
      const { page } = await company('Owners', 'one');
      for (const [path, body] of [['members/role', { user: 'one', role: 'viewer' }], ['members/remove', { user: 'one' }]]) assert.match((await page.post(path, body)).body.error, /last owner/);
      assert.match((await page.post('members/reset', { user: 'one' })).body.error, /another owner/);
      const second = browser();
      await second.join((await page.post('members/add', { user: 'two', role: 'owner' })).body.link.split('#')[1]);
      const results = await Promise.all([page.post('members/remove', { user: 'two' }), second.post('members/remove', { user: 'one' })]);
      assert.equal(results.filter(result => result.status === 200).length, 1);
      for (const body of [{ user: '', role: 'viewer' }, { user: ' x', role: 'viewer' }, { user: 'x\ny', role: 'viewer' }, { user: 'x', role: 'root' }, { user: 5, role: 'viewer' }, {}]) {
        const left = results[0].status === 200 ? page : second;
        assert.equal((await left.post('members/add', body)).status, 400, JSON.stringify(body));
      }
    });

    await t.test('companies stay separate, also for people with the same name', async () => {
      const beta = await company('Beta', 'mira');
      assert.deepEqual((await beta.page.get('usage')).body, []);
      const { id: workload } = (await alpha.page.get('recommendations')).body.workloads[0];
      assert.match((await beta.page.post('decide', { workload, action: 'keep' })).body.error, /not found/);
      const [tenant, token] = beta.page.jar.get('session').split('.'), mixed = browser();
      assert.notEqual(tenant, alpha.id);
      mixed.jar.set('session', alpha.id + '.' + token);
      assert.equal((await mixed.get('me')).status, 401);
      // The setup role can read every company, so a reset must still touch only one.
      await inviteMember(adminUrl, beta.id, 'mira');
      assert.equal((await beta.page.get('me')).status, 401);
      assert.equal((await alpha.page.get('me')).status, 200);
    });

    await t.test('a reset, a long pause and time end the access', async () => {
      const person = browser(), link = async path => (await alpha.page.post(path, { user: 'lena', role: 'viewer' })).body.link.split('#')[1];
      const old = await link('members/add'), fresh = await link('members/reset');
      assert.equal((await person.join(old)).status, 401, 'a new link replaces the old one');
      assert.equal((await person.join(fresh)).status, 200);
      await link('members/reset');
      assert.equal((await person.get('me')).status, 401);
      const late = await link('members/reset');
      await query("UPDATE invites SET expires_at = now() - interval '1 second'");
      assert.equal((await person.join(late)).status, 401);
      await person.join(await link('members/reset'));
      await query("UPDATE sessions SET seen_at = now() - interval '89 days' WHERE user_id = 'lena'");
      assert.equal((await person.get('me')).status, 200);
      await query("UPDATE sessions SET seen_at = now() - interval '91 days' WHERE user_id = 'lena'");
      assert.equal((await person.get('me')).status, 401);
      const stored = JSON.stringify([await query('SELECT * FROM invites'), await query('SELECT * FROM sessions')]);
      assert.ok(![late, fresh, alpha.page.jar.get('session')].some(value => stored.includes(value.split('.')[1])));
      const cookie = alpha.page.jar.get('session');
      await alpha.page.post('sign-out');
      alpha.page.jar.set('session', cookie);
      assert.equal((await alpha.page.get('me')).status, 401, 'signing out ends the session on the server');
      await alpha.page.join(await inviteMember(adminUrl, alpha.id, 'mira'));
    });

    await t.test('a reset wins against somebody who uses the old link at the same moment', async () => {
      const { page } = await company('Race', 'boss'), add = async (path, body) => (await page.post(path, body)).body.link.split('#')[1];
      let link = await add('members/add', { user: 'kim', role: 'admin' }), used = 0;
      for (let i = 0; i < 40; i++) {
        const thief = browser(), joining = thief.join(link);
        await new Promise(resolve => setTimeout(resolve, i % 7));
        const { body: { link: next } } = await page.post('members/reset', { user: 'kim' });
        used += (await joining).status === 200;
        assert.equal((await thief.get('me')).status, 401, 'round ' + i);
        link = next.split('#')[1];
      }
      assert.ok(used > 0, 'the race happened');
      const links = await Promise.all([1, 2, 3].map(() => add('members/reset', { user: 'kim' })));
      const results = [];
      for (const item of links) results.push((await browser().post('invite', { link: item })).status);
      assert.equal(results.filter(status => status === 200).length, 1, 'only the newest link works');
    });

    await t.test('links of a removed owner stop working, and a number is not a name', async () => {
      const { page } = await company('Leavers', '1001'), bob = browser(), take = async (from, path, body) => (await from.post(path, body)).body.link.split('#')[1];
      for (const [path, body] of [['members/remove', { user: 1001 }], ['members/role', { user: 1001, role: 'viewer' }], ['members/reset', { user: 1001 }], ['members/remove', { user: ['1001'] }]]) assert.equal((await page.post(path, body)).status, 400, path);
      assert.equal((await page.get('me')).body.role, 'owner');
      for (const [path, body] of [['members/remove', { user: 'bob' }], ['members/role', { user: 'bob', role: 'admin' }], ['members/reset', { user: 'bob' }]]) {
        await bob.join(await take(page, 'members/add', { user: 'bob', role: 'owner' }));
        const spare = await take(bob, 'members/add', { user: 'spare', role: 'owner' });
        assert.equal((await page.post(path, body)).status, 200);
        assert.equal((await browser().join(spare)).status, 401, path);
        for (const user of ['spare', 'bob']) await page.post('members/remove', { user });
      }
    });

    await t.test('a lost database connection fails one request and not the server', async () => {
      const end = async pid => { const client = new Client({ connectionString: superUrl }); await client.connect(); try { await client.query('SELECT pg_terminate_backend($1::int)', [pid]); } finally { await client.end(); } };
      const work = (...queries) => database.withTenant(alpha.id, async client => {
        const { rows: [{ id }] } = await client.query('SELECT pg_backend_pid() AS id');
        const next = queries.map(text => client.query(text));
        await Promise.all([...next, end(id).then(() => new Promise(resolve => setTimeout(resolve, 100)))]);
      });
      await assert.rejects(work('SELECT pg_sleep(5)'));
      await assert.rejects(work()); // Between two queries.
      assert.equal((await alpha.page.get('me')).status, 200);
    });

    await t.test('other sites, wrong forms and floods are refused', async () => {
      const { page } = alpha, body = { user: 'evil', role: 'owner' };
      for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }]) assert.equal((await page.post('members/add', body, { headers })).status, 403);
      assert.equal((await page.call('POST', '/api/members/add', body, { headers: { origin: undefined } }).catch(() => ({ status: 403 }))).status, 403);
      assert.equal((await page.post('members/add', JSON.stringify(body), { type: 'text/plain' })).status, 415);
      assert.equal((await page.call('GET', '/api/me', undefined, { headers: { host: 'evil.example' } })).status, 421);
      assert.equal((await page.call('GET', '/api/members/add')).status, 404);
      for (const text of ['[]', 'null', '{', '"x"']) assert.equal((await page.post('members/add', text)).status, 400);
      assert.equal((await page.post('members/add', { user: 'x'.repeat(70000) })).status, 413);
      assert.equal((await page.post('decide', { workload: 'x', action: 'move' })).status, 400);
      assert.equal((await page.post('decide', { workload: 'x', action: 'DROP' })).status, 400);
      assert.match((await page.post('import', 'nonsense', { type: 'text/csv' })).body.error, /./);
      assert.equal((await page.get('switches?days=0')).status, 400);
      const { headers } = await page.get('me');
      assert.equal(headers['cache-control'], 'no-store');
      const flood = browser();
      let last;
      for (let i = 0; i < 70; i++) last = await flood.join('x');
      assert.equal(last.status, 429);
      assert.equal((await browser().join('x')).status, 401, 'a flood locks out only its own network');
      assert.equal((await page.call('GET', '//')).status, 404);
      assert.deepEqual(faults, []);
    });

    await t.test('pages are public, files of the server are not, and https cookies are locked', async () => {
      const page = browser(), read = path => page.call('GET', path);
      for (const path of ['/', '/team.html', '/join.html', '/app.html', '/team.js', '/workspace-data.js', '/src/engine.js', '/assets/icon.svg', '/healthz']) assert.equal((await read(path)).status, 200, path);
      for (const path of ['/web.js', '/accounts.js', '/package.json', '/migrations/003_accounts.sql', '/..%2fweb.js', '/__proto__', '/server/web.js']) assert.equal((await read(path)).status, 404, path);
      const workspace = await read('/');
      assert.equal(workspace.text, (await read('/app.html')).text, 'visitors start in the workspace');
      assert.match(workspace.text, /href="team\.html">Team<[^]*workspace-data\.js[^]*src\/app\.js/);
      assert.match(workspace.headers['content-security-policy'], /connect-src 'self'/);
      // Each page says what it sends. A page that calls the server may not promise that everything stays on the device.
      const calls = { '/app.html': ["fetch('api/usage', { cache: 'no-store' })"] };
      for (const name of ['app', 'start', 'judge', 'compare', 'pairs', 'setup']) {
        const { text } = await read('/' + name + '.html'), found = [];
        assert.doesNotMatch(text, /No data is sent anywhere/, name);
        assert.match(text, /What you open or type on this page stays on this device\. The server only sees/, name);
        for (const [, script] of text.matchAll(/<script src="([^"]+)"/g)) found.push(...(await read('/' + script)).text.match(/(?:fetch|sendBeacon|XMLHttpRequest|WebSocket|EventSource)\b[^\n;]*?\)/g) ?? []);
        assert.deepEqual(found, calls['/' + name + '.html'] ?? [], name + ' sends something that it does not name');
      }
      const teamPage = (await read('/team.html')).text;
      assert.match(teamPage, /may hold only codes[^]*sends nothing if it finds a name/);
      assert.match(teamPage, /Ask the person who runs this server where it and its database are/);
      const neon = 'postgres://u:secret@ep-x.eu-central-1.aws.neon.tech/db';
      assert.equal(providers({ RENDER: 'true', DATABASE_URL: neon }), 'Render runs this server, and Neon holds the database. Both are outside companies.');
      assert.equal(providers({ DATABASE_URL: 'postgres://u:secret@localhost/db' }), undefined);
      assert.match(providers({ DATABASE_URL: neon }), /^Neon holds the database\. Ask/);
      assert.doesNotMatch(providers({ RENDER: 'true', DATABASE_URL: neon }), /secret|ep-x/);
      const named = createServer(database, { origin: 'http://localhost:1', key, places: providers({ RENDER: 'true', DATABASE_URL: neon }) }), namedPort = await named.listen();
      try { assert.match(await new Promise(resolve => http.get({ port: namedPort, path: '/team.html', headers: { host: 'localhost:1' } }, async response => { let text = ''; for await (const part of response) text += part; resolve(text); })), /<span id="places">Render runs this server, and Neon holds the database\./); } finally { named.close(); }
      assert.match(teamPage, /stored in the database of this server/);
      assert.doesNotMatch((await read('/team.html')).text + (await read('/join.html')).text, /<script>|style=|onclick=/);
      const safe = createServer(database, { origin: 'https://team.example.com', key }), safePort = await safe.listen();
      try {
        const link = (await alpha.page.post('members/add', { user: 'safe', role: 'viewer' })).body.link.split('#')[1], answer = await new Promise(resolve => http.request({ port: safePort, method: 'POST', path: '/api/join', headers: { host: 'team.example.com', origin: 'https://team.example.com', 'content-type': 'application/json' } }, response => { response.resume(); resolve(response); }).end(JSON.stringify({ link })));
        assert.match(answer.headers['set-cookie'][0], /^__Host-session=.*; Secure$/);
        assert.match(answer.headers['strict-transport-security'], /max-age/);
      } finally { safe.close(); }
    });

    await t.test('the guided setup prepares an empty database and shows no secret', async () => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-setup-')), file = path.join(folder, 'team.env'), lines = [], copied = [];
      const client = new Client({ connectionString: superUrl });
      await client.connect();
      await client.query('CREATE DATABASE fresh OWNER platform_owner');
      await client.end();
      const args = ['--company', "Asha's shop", '--owner', 'asha', '--origin', origin, '--out', file], tools = { ask: async () => adminUrl.replace(/team$/, 'fresh'), print: line => lines.push(line), clip: text => { copied.push(text); return true; }, wait: async text => { lines.push(text); } };
      try {
        // A first try that stops after the tables can be repeated.
        await migrate(adminUrl.replace(/team$/, 'fresh'), appUrl.replace(/team$/, 'fresh'));
        await setup(args, tools);
        const [address, pseudonyms, link, cleared] = copied;
        assert.equal(cleared, '');
        assert.equal(fs.statSync(file).mode & 0o777, 0o600);
        const shown = lines.join('\n');
        for (const secret of [address, pseudonyms, link, new URL(address).password, password]) assert.ok(!shown.includes(secret));
        assert.ok(!fs.readFileSync(file, 'utf8').includes(password), 'the owner address is not saved');
        const second = await connect(address), other = createServer(second, { origin, key: pseudonyms }), before = port;
        try {
          port = await other.listen();
          const person = browser();
          assert.equal((await person.join(link.split('#')[1])).status, 200);
          assert.deepEqual((await person.get('me')).body, { user: 'asha', role: 'owner', company: "Asha's shop" });
        } finally { port = before; other.close(); await second.close(); }
        await assert.rejects(setup(args, tools), /exists already/);
        fs.rmSync(file);
        await assert.rejects(setup(args, tools), /set up already/);
      } finally { fs.rmSync(folder, { recursive: true }); }
    });
  } finally {
    app?.close();
    await database?.close();
    stop();
  }
});
