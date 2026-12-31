'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { configure } = require('./config');
const { createGateway } = require('./index');
const { main } = require('./ctl');
const { mockProvider } = require('./mock');
const { sequence } = require('../src/engine');

const secrets = { admin: 'a'.repeat(32), client: 'c'.repeat(32) };
const route = { task: 'Triage', current: 'large', candidate: 'small' };
const critical = { ...route, cost: 100, candidateCost: 20, checked: 100, passed: 99, critical: 1 };
const webhook = { urlEnv: 'TEST_DESTINATION' };
const settings = url => ({ port: 0, providers: { local: { url, keyEnv: 'TEST_KEY' } },
  models: { large: { provider: 'local', price: { input: 1, output: 1 } }, small: { provider: 'local', price: { input: 1, output: 1 } } },
  rollout: { steps: [1], requests: 1, errorRate: 0, stepSeconds: 0, recheck: 0 } });

async function setup(t, options = {}) {
  const provider = await mockProvider(options.reply ?? (() => ({ text: 'private answer' })));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-'));
  const input = { ...settings(provider.url), dataDir };
  if (options.address) input.alerts = { webhook };
  if (options.until) input.models.small.price.until = options.until;
  let gateway, base, config, time = Date.parse('2026-12-10T12:00Z');
  const replies = [];
  async function close() { await gateway?.close(); gateway = null; }
  async function restart() {
    await close();
    config = configure(input, { TEST_KEY: 'invented-key', TEST_DESTINATION: options.address });
    gateway = createGateway(config, secrets, { now: () => time });
    base = 'http://127.0.0.1:' + await gateway.listen();
  }
  t.after(async () => { await close(); provider.close(); fs.rmSync(dataDir, { recursive: true }); });
  await restart();
  async function call(url, body, token = secrets.admin, headers) {
    const response = await fetch(base + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers } });
    const result = await response.json();
    replies.push(result);
    return { status: response.status, ...result };
  }
  const admin = (name, body) => call('/api/' + name, body);
  return { admin, call, close, restart, input, config, replies, nextDay() { time += 86400000; },
    alerts: async () => (await admin('alerts')).alerts, settled: () => gateway.settled(),
    promote: () => admin('promote', { ...route, override: 'private reason' }),
    chat: () => call('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: 'private question' }], max_tokens: 20 },
      secrets.client, { 'x-infermizer-employee': 'private person', 'x-infermizer-team': 'private team', 'x-infermizer-task': route.task }),
    cli: print => main(['alerts', '--port', new URL(base).port], { env: { INFERMIZER_ADMIN_TOKEN: secrets.admin }, print }) };
}

const outage = ({ model }) => model === 'small' ? { status: 503 } : { text: 'private answer' };

test('A: a guard rollback alerts once across restart, a manual rollback stays silent', async t => {
  const g = await setup(t, { reply: outage });
  assert.equal((await g.call('/api/alerts', null, secrets.client)).status, 401);
  await g.promote();
  await g.admin('rollback', route);
  assert.deepEqual(await g.alerts(), []);
  await g.promote();
  await g.chat();
  const alerts = await g.alerts();
  assert.equal(alerts.length, 1);
  const [a] = alerts;
  assert.deepEqual([a.kind, a.level, a.task, a.current, a.candidate, a.open], ['rolled back', 'act now', 'Triage', 'large', 'small', true]);
  assert.ok(a.id && Date.parse(a.at) && a.text);
  await g.restart();
  assert.deepEqual(await g.alerts(), alerts);
  assert.equal((await g.admin('status')).openAlerts, 1);
  await g.cli(line => assert.match(line, /rolled back.*Triage/));
  await g.promote();
  assert.equal((await g.admin('status')).openAlerts, 0);
  await g.chat();
  assert.equal(new Set((await g.alerts()).map(item => item.id)).size, 2);
});

test('a changed model ends a route and alerts at startup', async t => {
  const g = await setup(t);
  await g.promote();
  g.input.models.small.model = 'replacement';
  await g.restart();
  assert.deepEqual((await g.alerts()).map(a => a.kind), ['rolled back']);
});

async function receiver(t, mode) {
  const posts = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    posts.push({ at: performance.now(), path: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks)) });
    if (mode === 'slow') return;
    if (mode === 'ok') return res.writeHead(204).end();
    res.writeHead(mode === 'redirect' ? 307 : 500, { location: '/elsewhere' }).end(req.url);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = 'http://127.0.0.1:' + server.address().port + '/invented-path?key=invented-query';
  const stop = () => { server.close(); server.closeAllConnections(); };
  if (mode === 'down') stop(); else t.after(stop);
  return { posts, address };
}

for (const mode of ['slow', '500', 'redirect', 'down']) test('B: chat, rollback and close do not wait for a webhook that is ' + mode, async t => {
  const { address, posts } = await receiver(t, mode);
  const g = await setup(t, { address, reply: outage, until: '2026-12-09' });
  await g.promote();
  if (mode !== 'down') {
    for (let i = 0; i < 100 && !posts.length; i++) await wait(10);
    assert.ok(posts.length);
  }
  const start = performance.now();
  for (let i = 0; i < 2; i++) assert.equal((await g.chat()).choices[0].message.content, 'private answer');
  assert.deepEqual((await g.admin('status')).routes, []);
  assert.ok(performance.now() - start < 900, 'chat finished before even the first retry');
  await wait(40);
  const end = performance.now();
  await g.close();
  assert.ok(performance.now() - end < 500, 'shutdown cancelled outstanding delivery');
  assert.ok(posts.every(post => !post.path.startsWith('/elsewhere')));
});

test('C: a failed webhook never reveals its address and receives only alert fields', async t => {
  const lines = [];
  for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, (...args) => lines.push(args.join(' ')));
  const { address, posts } = await receiver(t, '500');
  const g = await setup(t, { address, reply: outage });
  await g.promote();
  await g.chat();
  for (let i = 0; i < 100 && !posts.length; i++) await wait(10);
  const [a] = await g.alerts();
  assert.equal(posts[0].method, 'POST');
  assert.deepEqual(posts[0].body, a);
  assert.doesNotMatch(JSON.stringify(a), /private|invented-key|invented-path|invented-query/);
  for (const name of ['rollouts', 'status', 'scorecards']) await g.admin(name);
  await g.cli(line => lines.push(line));
  await g.close();
  const files = fs.readdirSync(g.input.dataDir).map(name => fs.readFileSync(path.join(g.input.dataDir, name), 'utf8'));
  assert.ok(!/invented-path|invented-query/.test(JSON.stringify([files, lines, g.replies, g.config])));
});

test('D: with 200 checks the warning is rare at 97% and usual before rollback at 85%', t => {
  const { falling } = require('./alerts');
  let seed = 123456;
  const random = () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
  const runs = 10000, stops = new Map();
  for (const rate of [0.97, 0.85]) {
    let warned = 0;
    for (let run = 0; run < runs; run++) {
      let failed = 0, seen = false;
      for (let pairs = 1; pairs <= 200; pairs++) {
        if (random() > rate) failed++;
        // Cache the guard's decision, which depends only on these two counts.
        const key = pairs * 1000 + failed;
        if (!stops.has(key)) stops.set(key, pairs >= 20 && sequence(pairs - failed, pairs).high < 0.9);
        if (stops.get(key)) break;
        if (falling({ pairs, failed }, 0.9)) seen = true;
      }
      if (seen) warned++;
    }
    t.diagnostic(rate + ' pass rate, ' + warned + ' of ' + runs + ' runs warned');
    assert.ok(rate === 0.97 ? warned < runs / 100 : warned > runs / 2);
  }
});

test('E: an expired price alerts once, a new date resolves it, seven days includes today plus seven', async t => {
  const g = await setup(t, { until: '2026-12-09' });
  const first = await g.alerts();
  assert.deepEqual(first.map(a => [a.model, a.kind, a.open]), [['small', 'price ends', true]]);
  await g.restart();
  assert.deepEqual(await g.alerts(), first);
  g.input.models.small.price.until = '2026-12-18';
  await g.restart();
  assert.equal((await g.admin('status')).openAlerts, 0);
  assert.equal((await g.alerts())[0].open, false);
  g.nextDay();
  assert.equal((await g.admin('status')).openAlerts, 1);
  assert.equal((await g.alerts()).length, 2);
});

test('F: reject unknown alert settings, invalid variable names and unsafe addresses at startup', () => {
  const input = settings('http://localhost');
  const load = (alerts, address) => configure({ ...input, alerts }, { TEST_KEY: 'stub', TEST_DESTINATION: address });
  for (const alerts of [{ typo: 1 }, { webhook: { ...webhook, retry: 1 } }, { webhook: { url: 'private' } }]) {
    assert.throws(() => load(alerts), /unknown setting/);
  }
  for (const value of [null, [], { webhook: null }, { webhook: {} }, { webhook: { urlEnv: 'bad name' } }]) assert.throws(() => load(value));
  for (const address of [undefined, 'private', 'http://outside.invalid/private', 'ftp://localhost/private', 'https://u:private@host/']) {
    assert.throws(() => load({ webhook }, address), error => !error.message.includes('private'));
  }
  assert.ok(load({ webhook }, 'https://example.invalid/path?key=value'));
  assert.throws(() => configure({ ...input, alerts: { webhook: { urlEnv: 'TEST_KEY' } } },
    { TEST_KEY: 'http://localhost/private' }), /different/);
});

test('a model that its vendor stops gives one alert, which another model resolves', async t => {
  const g = await setup(t);
  const kinds = async () => (await g.admin('alerts')).alerts.map(a => [a.model, a.kind, a.open]);
  assert.deepEqual(await kinds(), []);
  g.input.models.small.model = 'gpt-4.1-mini'; // Ends on 14 January 2027, 35 days after the test's clock.
  await g.restart();
  await g.restart();
  assert.deepEqual(await kinds(), [['small', 'model ends', true]]);
  assert.match((await g.admin('alerts')).alerts[0].text, /^small \(2027-01-14\)/);
  g.input.models.small.model = 'gpt-6-luna';
  await g.restart();
  assert.deepEqual(await kinds(), [['small', 'model ends', false]]);
});
test('critical evidence stays open through good evidence until cleared, including refused promotions', async t => {
  const g = await setup(t);
  await g.admin('promote', { ...route, evidence: critical });
  await g.admin('evidence', critical);
  await g.admin('evidence', { ...critical, critical: 0, passed: 100 });
  await g.restart();
  assert.deepEqual((await g.alerts()).map(a => [a.kind, a.open]), [['critical failure', true]]);
  await g.admin('clear', { ...route, reason: 'private explanation' });
  assert.equal((await g.admin('status')).openAlerts, 0);
  await g.admin('evidence', critical);
  assert.equal((await g.alerts()).length, 2);
});

test('zero saving needs 20 answers on both sides and an active route', async t => {
  const g = await setup(t);
  for (let i = 0; i < 20; i++) await g.chat();
  await g.promote();
  for (let i = 0; i < 19; i++) await g.chat();
  assert.deepEqual(await g.alerts(), []);
  await g.chat();
  await g.restart();
  assert.deepEqual((await g.alerts()).map(a => a.kind), ['no saving']);
  await g.admin('rollback', route);
  assert.equal((await g.admin('status')).openAlerts, 0);
});

test('a complete switch warns on known failures, keeps the warning on restart and closes it on recovery', async t => {
  let fail = false;
  const g = await setup(t, { reply: ({ model }) => ({ text: fail && model === 'small' ? 'broken' : '{"ok":true}' }) });
  g.input.rollout.recheck = 1;
  await g.restart();
  await g.promote();
  await g.chat();
  for (let i = 1; i <= 100; i++) { fail = i % 10 === 0; await g.chat(); await g.settled(); }
  const first = await g.alerts();
  assert.deepEqual(first.map(a => a.kind), ['quality falling']);
  await g.restart();
  assert.deepEqual(await g.alerts(), first);
  fail = false;
  for (let i = 0; i < 15; i++) { await g.chat(); await g.settled(); }
  assert.equal((await g.admin('status')).openAlerts, 0);
});

test('a spent copy budget alerts once per UTC day and resets overnight', async t => {
  const g = await setup(t);
  g.input.shadow = { sample: 1, candidates: { large: ['small'] }, dailyCapUsd: 0.00012 };
  g.input.models.small.price = { input: 0, output: 6 };
  await g.restart();
  await g.chat();
  await g.settled();
  await g.chat();
  await g.restart();
  assert.deepEqual((await g.alerts()).map(a => a.kind), ['budget used']);
  g.nextDay();
  assert.equal((await g.admin('status')).openAlerts, 0);
  await g.chat();
  await g.settled();
  assert.equal((await g.alerts()).length, 2);
});

test('write failures alert once, even on the alert file itself, and clear on a successful retry', async t => {
  const g = await setup(t);
  const block = name => path.join(g.input.dataDir, name + '.json.tmp');
  fs.mkdirSync(block('alerts'));
  const log = path.join(g.input.dataDir, 'rollouts.jsonl');
  fs.mkdirSync(log);
  for (let i = 0; i < 2; i++) assert.equal((await g.promote()).status, 500);
  assert.deepEqual((await g.alerts()).map(a => a.kind), ['cannot write']);
  fs.rmdirSync(block('alerts'));
  fs.rmdirSync(log);
  await g.promote();
  await g.restart();
  assert.equal((await g.admin('status')).openAlerts, 0);
  fs.mkdirSync(block('alerts'));
  await g.admin('evidence', critical);
  assert.equal((await g.alerts()).filter(a => a.kind === 'cannot write' && a.open).length, 1);
  fs.rmdirSync(block('alerts'));
  await g.restart();
  assert.equal((await g.alerts()).filter(a => a.kind === 'cannot write' && a.open).length, 0);
});

test('successful delivery sends one POST across a restart and sends again after a new incident', async t => {
  const { address, posts } = await receiver(t, 'ok');
  const g = await setup(t, { address, reply: outage });
  for (let i = 1; i <= 2; i++) {
    await g.promote();
    await g.chat();
    for (let j = 0; j < 100 && posts.length < i; j++) await wait(10);
    await g.restart();
    await wait(30);
    assert.equal(posts.length, i);
  }
  assert.notEqual(posts[0].body.id, posts[1].body.id);
});

test('a 500 gets two retries with growing waits, then the next alert can go out', async t => {
  const { address, posts } = await receiver(t, '500');
  const g = await setup(t, { address, until: '2026-12-09' });
  await g.admin('evidence', critical);
  for (let i = 0; i < 120 && posts.length < 4; i++) await wait(50);
  assert.deepEqual(posts.map(p => p.body.kind), ['price ends', 'price ends', 'price ends', 'critical failure']);
  assert.equal(new Set(posts.slice(0, 3).map(p => p.body.id)).size, 1);
  assert.ok(posts[1].at - posts[0].at >= 950 && posts[2].at - posts[1].at >= 2950);
});

test('the gateway keeps 200 resolved alerts without losing an older open cause', async t => {
  const g = await setup(t, { until: '2026-12-09' });
  const [price] = await g.alerts();
  for (let i = 0; i < 202; i++) {
    await g.admin('evidence', critical);
    await g.admin('clear', { ...route, reason: 'fixed' });
  }
  await g.restart();
  const alerts = await g.alerts();
  assert.deepEqual(alerts.filter(a => a.open), [price]);
  assert.equal(alerts.length, 201);
});

test('a failed budget write alerts, then a new copy can save its reservation', async t => {
  const g = await setup(t);
  g.input.shadow = { sample: 1, candidates: { large: ['small'] } };
  await g.restart();
  const block = path.join(g.input.dataDir, 'budget.json.tmp');
  fs.mkdirSync(block);
  await g.chat();
  await g.settled();
  assert.deepEqual((await g.alerts()).map(a => a.kind), ['cannot write']);
  fs.rmdirSync(block);
  await g.chat();
  await g.settled();
  const status = await g.admin('status');
  assert.equal(status.openAlerts, 0);
  assert.equal(status.budget.reservedMicros, 0);
  assert.equal(status.shadow.completed, 1);
});

test('a hung webhook gets a ten second deadline and close cancels it', async t => {
  const { address, posts } = await receiver(t, 'slow');
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const g = await setup(t, { address, until: '2026-12-09' });
  for (let i = 0; i < 100 && !posts.length; i++) await wait(10);
  assert.equal(posts.length, 1);
  assert.ok(timeout.mock.calls.some(call => call.arguments[0] === 10000));
  await g.close();
});

test('a burst cannot queue more than 100 notifications and all open alerts stay local', async t => {
  const { address, posts } = await receiver(t, 'ok');
  const g = await setup(t, { address });
  for (let i = 0; i < 105; i++) {
    g.input.models['offer-' + i] = { provider: 'local', price: { input: 1, output: 2, until: '2026-12-09' } };
  }
  await g.restart();
  assert.equal((await g.admin('status')).openAlerts, 105);
  for (let i = 0; i < 300 && posts.length < 100; i++) await wait(10);
  await wait(50);
  assert.equal(posts.length, 100);
});

test('restart rebuilds messages and refuses nested data in stored labels', async t => {
  const g = await setup(t, { until: '2026-12-09' });
  await g.promote();
  const [price] = await g.alerts();
  await g.close();
  function edit(name, change) {
    const file = path.join(g.input.dataDir, name + '.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    change(saved);
    fs.writeFileSync(file, JSON.stringify(saved));
  }
  edit('alerts', saved => Object.assign(saved.alerts[0], { text: 'private text', employee: 'private person' }));
  fs.writeFileSync(path.join(g.input.dataDir, 'routes.json'), JSON.stringify({ routes: [{ task: { prompt: 'private prompt' } }] }));
  g.input.models.small.model = 'replacement';
  await g.restart();
  const alerts = await g.alerts();
  assert.deepEqual(alerts.find(a => a.kind === 'price ends'), price);
  assert.doesNotMatch(JSON.stringify(alerts), /private/);
});
