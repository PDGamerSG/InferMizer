'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { configure, tokens } = require('./config');
const { createGateway } = require('./index');
const { mockProvider } = require('./mock');
const { budget, journal, forget } = require('./budget');
const { scorecards } = require('./scorecards');
const { cost, events, start } = require('./upstream');
const { main } = require('./ctl');
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.

const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) };
const env = { TEST_KEY: 'provider-secret-value' };
const tags = { 'x-infermizer-employee': 'User A', 'x-infermizer-team': 'Support', 'x-infermizer-task': 'Triage' };
const good = { cost: 1000, candidateCost: 100, checked: 100, passed: 100, critical: 0 };
const route = { task: 'Triage', current: 'large', candidate: 'small' };

function settings(url, dataDir, changes = {}) {
  return { port: 0, dataDir, timeoutSeconds: 5, providers: { mock: { url, keyEnv: 'TEST_KEY' } },
    models: { large: { provider: 'mock', model: 'big-1', price: { input: 3, output: 15 } }, small: { provider: 'mock', price: { input: 0.2, output: 1 } } },
    ...changes, shadow: { sample: 1, candidates: { large: ['small'] }, storeAnswers: true, ...changes.shadow },
    rollout: { requests: 5, stepSeconds: 0, latencyRatio: 0, split: 'random', ...changes.rollout } };
}

const priced = attachment => ({ large: { provider: 'mock', model: 'big-1', price: { input: 3, output: 15 } }, small: { provider: 'mock', price: { input: 0.2, output: 1, attachment } } });

async function setup(t, reply = () => ({ text: 'Hello' }), changes, options) {
  const provider = await mockProvider(reply);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-gateway-'));
  const open = async () => {
    const gateway = createGateway(configure(settings(provider.url, dataDir, changes), env), secrets, options);
    return { gateway, base: 'http://127.0.0.1:' + await gateway.listen() };
  };
  let current = await open();
  t.after(async () => { await current.gateway.close(); provider.close(); fs.rmSync(dataDir, { recursive: true }); });
  const post = (url, body, headers, token, extra) => fetch(current.base + url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers }, ...extra });
  return { provider, dataDir, get base() { return current.base; }, settled: () => current.gateway.settled(),
    async restart() { await current.gateway.close(); current = await open(); },
    chat: (body = {}, headers = tags, extra) => post('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: 'Hi' }], ...body }, headers, secrets.client, extra),
    async admin(url, body) {
      const response = body ? await post('/api/' + url, body, {}, secrets.admin)
        : await fetch(current.base + '/api/' + url, { headers: { authorization: 'Bearer ' + secrets.admin } });
      return { status: response.status, body: await response.json() };
    },
    pairs: () => fs.existsSync(path.join(dataDir, 'pairs.jsonl')) ? fs.readFileSync(path.join(dataDir, 'pairs.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : [] };
}

test('forward an answer and record one pair', async t => {
  const g = await setup(t, ({ model }) => ({ text: model === 'big-1' ? 'Large answer' : 'Small answer' }));
  const response = await g.chat({ temperature: 0.3 });
  assert.equal(response.headers.get('x-infermizer-model'), 'large');
  assert.equal((await response.json()).choices[0].message.content, 'Large answer');
  await g.settled();
  const [first, copy] = g.provider.seen;
  assert.equal(first.body.model, 'big-1');
  assert.equal(copy.body.temperature, 0.3);
  assert.equal(first.headers.authorization, 'Bearer provider-secret-value');
  const [pair] = g.pairs();
  assert.deepEqual(Object.keys(pair), ['id', 'date', 'employee', 'team', 'task', 'currentModel', 'candidateModel', 'messages', 'current', 'candidate']);
  assert.deepEqual(pair.messages, [{ role: 'user', content: 'Hi' }]);
  assert.deepEqual(Object.keys(pair.current), ['text', 'input', 'output', 'version', 'milliseconds', 'costMicros']);
  assert.equal(pair.current.costMicros, 600);
  assert.equal(pair.candidate.costMicros, 40);
  assert.equal(pair.candidate.text, 'Small answer');
});

test('the user does not wait for the copy', async t => {
  const g = await setup(t, ({ model }) => ({ text: 'x', delay: model === 'small' ? 1000 : 0 }));
  await (await g.chat()).json();
  // Checked by order, not by the clock, so a busy computer cannot fail it.
  assert.equal(g.pairs().length, 0);
  await g.settled();
  assert.equal(g.pairs().length, 1);
});

test('stream an answer unchanged and hide the extra token count event', async t => {
  const g = await setup(t, () => ({ text: 'Ünïcode answer 🙂 in parts' }));
  const text = await (await g.chat({ stream: true })).text();
  assert.equal(g.provider.seen[0].body.stream_options.include_usage, true);
  assert.ok(!text.includes('usage'));
  assert.ok(text.endsWith('data: [DONE]\n\n'));
  await g.settled();
  assert.equal(g.provider.seen[1].body.stream, undefined);
  assert.equal(g.pairs()[0].current.text, 'Ünïcode answer 🙂 in parts');
  assert.equal(g.pairs()[0].current.input, 100);
  const asked = await (await g.chat({ stream: true, stream_options: { include_usage: true } })).text();
  assert.ok(asked.includes('usage'));
});

test('record tool calls and earlier tool messages', async t => {
  const g = await setup(t, () => ({ tools: [{ name: 'find', arguments: '{"id":1}' }] }), { models: priced(0.01) });
  await (await g.chat({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url' }] },
    { role: 'assistant', content: null, tool_calls: [{ function: { name: 'find', arguments: '{}' } }] }] })).json();
  await g.settled();
  const [pair] = g.pairs();
  assert.deepEqual(pair.current.tools, [{ name: 'find', arguments: '{"id":1}' }]);
  assert.deepEqual(pair.messages.map(message => message.content), ['Look\n[image_url]', '[tool call] find({})']);
});

for (const [name, headers, changes, body] of [
  ['the opt-out header', { ...tags, 'x-infermizer-shadow': 'OFF' }],
  ['no labels', {}],
  ['more than one choice', tags, {}, { n: 2 }],
  ['a sample of 0', tags, { shadow: { sample: 0 } }]
]) test('no copy with ' + name, async t => {
  const g = await setup(t, undefined, changes);
  assert.equal((await g.chat(body, headers)).status, 200);
  await g.settled();
  assert.equal(g.provider.seen.length, 1);
});

test('answers are not stored unless the config says so', async t => {
  const g = await setup(t, undefined, { shadow: { storeAnswers: false } });
  await (await g.chat()).json();
  await g.settled();
  assert.deepEqual(g.pairs(), []);
  const { scorecards: cards } = (await g.admin('scorecards')).body;
  assert.equal(cards[0].passed, 1);
  for (const name of fs.readdirSync(g.dataDir)) {
    const text = fs.readFileSync(path.join(g.dataDir, name), 'utf8');
    assert.ok(!text.includes('Hello') && !text.includes(env.TEST_KEY));
  }
});

test('a full queue drops copies', async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const g = await setup(t, async ({ model }) => { if (model === 'small') await held; return { text: 'x' }; }, { shadow: { workers: 1, queue: 1 } });
  for (let i = 0; i < 4; i++) await (await g.chat()).json();
  const { shadow } = (await g.admin('status')).body;
  assert.deepEqual([shadow.running, shadow.waiting, shadow.dropped], [1, 1, 2]);
  release();
  await g.settled();
  assert.equal(g.pairs().length, 2);
});

test('the daily cap stops copies and survives a restart', async t => {
  const g = await setup(t, undefined, { shadow: { dailyCapUsd: 0.0001 } });
  for (let i = 0; i < 3; i++) { await (await g.chat({ max_tokens: 20 })).json(); await g.settled(); }
  const before = (await g.admin('status')).body;
  assert.ok(before.budget.spentMicros <= 100 && before.shadow.overBudget > 0);
  await g.restart();
  assert.equal((await g.admin('status')).body.budget.spentMicros, before.budget.spentMicros);
});

test('budget: reservations count, unknown costs count in full, and a new day starts at 0', t => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-budget-')), 'budget.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  let day = new Date('2026-12-01T23:59:00Z');
  const spend = budget(file, 100, () => day);
  const first = spend.reserve(60);
  assert.equal(spend.reserve(60), null);
  assert.equal(budget(file, 100, () => day).status().spentMicros, 60); // As after a crash.
  spend.settle(first, 10);
  const second = spend.reserve(60);
  spend.settle(second, null);
  assert.equal(spend.status().spentMicros, 70);
  const late = spend.reserve(30);
  day = new Date('2026-12-02T00:01:00Z');
  spend.settle(late, 30);
  assert.equal(spend.status().spentMicros, 0);
  fs.writeFileSync(file, '{');
  assert.throws(() => budget(file, 100), /Damaged file/);
});

for (const [status, expected] of [[400, 400], [429, 429], [401, 502], [500, 500]]) {
  test('provider status ' + status + ' becomes ' + expected, async t => {
    const g = await setup(t, () => ({ status, error: 'key provider-secret-value was rejected' }));
    const response = await g.chat();
    assert.equal(response.status, expected);
    const text = await response.text();
    assert.ok(!text.includes('provider-secret-value'));
    assert.equal(text.includes('was rejected'), [400, 429].includes(status));
    if (status === 429) assert.equal(response.headers.get('retry-after'), '7');
    await g.settled();
    assert.equal(g.provider.seen.length, 1);
  });
}

test('time out a silent provider', async t => {
  const g = await setup(t, () => ({ delay: 1000 }), { timeoutSeconds: 0.05 });
  assert.equal((await g.chat()).status, 504);
});

test('cut the connection when a stream ends early, and record no pair', async t => {
  const g = await setup(t, () => ({ text: 'half an answer', cut: true }));
  await assert.rejects(g.chat({ stream: true }).then(response => response.text()));
  await g.settled();
  assert.equal(g.provider.seen.length, 1);
});

test('a user who leaves is not an error and starts no copy', async t => {
  const g = await setup(t, () => ({ text: 'x', delay: 200 }));
  // Leave only after the provider has the request, however slow this computer is.
  const user = new AbortController(), answer = assert.rejects(g.chat({}, tags, { signal: user.signal }));
  while (!g.provider.seen.length) await new Promise(resolve => setTimeout(resolve, 5));
  user.abort();
  await answer;
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal((await g.admin('status')).body.failed, 0);
  assert.equal(g.provider.seen.length, 1);
});

test('a price list in rupees is converted, and an expired price is unknown', () => {
  const { models } = configure({ providers:{ p:{ url:'https://api.example.com/v2' } },
    models:{ indic:{ provider:'p', price:{ input:10, output:25, cachedInput:0.25, currency:'INR', usdPerUnit:0.01, until:'2026-12-31' }, settings:{ reasoning_effort:null } } } });
  const { price, settings } = models.get('indic');
  assert.equal(cost({ input:1000, output:1000 }, price, '2026-12-31'), 350);
  assert.equal(cost({ input:1000, output:1000 }, price, '2027-01-01'), null);
  assert.deepEqual(settings, { reasoning_effort:null });
  for (const bad of [{ currency:'INR' }, { usdPerUnit:2 }, { currency:'INR', usdPerUnit:0 }, { until:'soon' }]) {
    assert.throws(() => configure({ providers:{ p:{ url:'https://api.example.com' } }, models:{ m:{ provider:'p', price:{ input:1, output:1, ...bad } } } }), /Gateway config/);
  }
});

test('refuse unsafe or invalid requests', async t => {
  const g = await setup(t);
  assert.equal((await g.chat({ model: 'other' })).status, 404);
  assert.equal((await g.chat({ messages: [] })).status, 400);
  assert.equal((await g.chat({}, { ...tags, 'x-infermizer-task': '=SUM(A1)' })).status, 400);
  assert.equal((await g.chat({}, { 'x-infermizer-task': 'Only a task' })).status, 400);
  assert.equal((await g.chat({}, { ...tags, 'content-type': 'text/plain' })).status, 415);
  assert.equal((await g.chat({}, { ...tags, authorization: 'Bearer ' + secrets.admin })).status, 401);
  assert.equal((await g.chat({}, { ...tags, origin: 'https://example.com' })).status, 403);
  const large = await g.chat({ messages: [{ role: 'user', content: 'x'.repeat(5 * 1024 * 1024) }] });
  assert.equal(large.status, 413);
  const client = await fetch(g.base + '/api/status', { headers: { authorization: 'Bearer ' + secrets.client } });
  assert.equal(client.status, 401);
  const foreign = await new Promise((resolve, reject) => http.get(g.base + '/api/status',
    { headers: { host: 'example.com', authorization: 'Bearer ' + secrets.admin } }, resolve).on('error', reject));
  foreign.resume();
  assert.equal(foreign.statusCode, 403);
  assert.equal(g.provider.seen.length, 0);
});

test('labels can use any script', async t => {
  const g = await setup(t);
  assert.equal((await g.chat({}, { ...tags, 'x-infermizer-task': encodeURIComponent('ईमेल लिखना') })).status, 200);
  await g.settled();
  assert.equal(g.pairs()[0].task, 'ईमेल लिखना');
});

test('refuse a promotion without evidence, and log the refusal', async t => {
  const g = await setup(t);
  assert.equal((await g.admin('promote', route)).status, 409);
  assert.equal((await g.admin('promote', { ...route, evidence: { ...good, critical: 1, passed: 99 } })).status, 409);
  assert.equal((await g.admin('promote', { ...route, evidence: { ...good, checked: 10 } })).status, 400);
  assert.equal((await g.admin('promote', { ...route, candidate: 'other' })).status, 400);
  assert.equal((await g.admin('promote', { ...route, override: ' ' })).status, 400);
  const { rollouts } = (await g.admin('rollouts')).body;
  assert.deepEqual(rollouts.map(entry => entry.action), ['refuse', 'refuse']);
  assert.match(rollouts[1].reason, /critical failure/);
});

test('ramp a healthy candidate to the last step, then roll back by hand', async t => {
  const g = await setup(t, undefined, undefined, { random: () => 0 });
  assert.equal((await g.admin('promote', { ...route, evidence: good })).body.share, 0.1);
  assert.equal((await g.admin('promote', { ...route, evidence: good })).status, 409);
  const response = await g.chat();
  assert.equal(response.headers.get('x-infermizer-model'), 'small');
  assert.equal((await g.chat({}, { ...tags, 'x-infermizer-task': 'Other' })).headers.get('x-infermizer-model'), 'large');
  for (let i = 0; i < 25; i++) await (await g.chat()).json();
  const [live] = (await g.admin('status')).body.routes;
  assert.deepEqual([live.share, live.state], [1, 'complete']);
  await g.admin('rollback', { task: 'Triage', current: 'large', reason: 'Test over' });
  assert.equal((await g.chat()).headers.get('x-infermizer-model'), 'large');
  const { rollouts } = (await g.admin('rollouts')).body;
  assert.deepEqual(rollouts.map(entry => entry.action), ['promote', 'advance', 'advance', 'advance', 'complete', 'roll back']);
  assert.equal(fs.readFileSync(path.join(g.dataDir, 'rollouts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    .filter(entry => ['promote', 'advance', 'complete', 'roll back'].includes(entry.action)).length, 6);
});

for (const stream of [false, true]) test('fall back and roll back when the candidate fails' + (stream ? ' while streaming' : ''), async t => {
  const g = await setup(t, ({ model }) => model === 'small' ? { status: 500 } : { text: 'Safe' }, undefined, { random: () => 0 });
  await g.admin('promote', { ...route, evidence: good });
  for (let i = 0; i < 6; i++) {
    const response = await g.chat({ stream });
    assert.equal(response.headers.get('x-infermizer-model'), 'large');
    assert.match(await response.text(), /Safe/);
  }
  const { rollouts } = (await g.admin('rollouts')).body;
  assert.equal(rollouts.at(-1).action, 'roll back');
  assert.equal(rollouts.at(-1).by, 'guard');
  assert.deepEqual((await g.admin('status')).body.routes, []);
});

test('an outage of both models, or a bad request, is not blamed on the candidate', async t => {
  let status = 503;
  const g = await setup(t, () => ({ status }), undefined, { random: () => 0 });
  await g.admin('promote', { ...route, evidence: good });
  for (let i = 0; i < 10; i++) assert.equal((await g.chat()).status, 503);
  status = 400;
  for (let i = 0; i < 3; i++) assert.equal((await g.chat()).status, 400);
  const [live] = (await g.admin('status')).body.routes;
  assert.equal(live.live.candidate.requests, 0);
  assert.equal(live.live.current.errors, 10);
});

test('a candidate stream that breaks after it started counts as a failure', async t => {
  const g = await setup(t, ({ model }) => ({ text: 'partial text', cut: model === 'small' }), undefined, { random: () => 0 });
  await g.admin('promote', { ...route, evidence: good });
  await assert.rejects(g.chat({ stream: true }).then(response => response.text()));
  assert.equal((await g.admin('status')).body.routes[0].live.candidate.errors, 1);
});

test('new evidence of a critical failure ends an active route, even with an override', async t => {
  const g = await setup(t);
  await g.admin('promote', { ...route, override: 'Pilot agreed with the team' });
  await new Promise(resolve => setTimeout(resolve, 5));
  await g.admin('evidence', { ...route, ...good, passed: 99, critical: 1 });
  assert.deepEqual((await g.admin('status')).body.routes, []);
});

test('routes survive a restart, but not a changed configuration', async t => {
  const changes = {};
  const g = await setup(t, undefined, changes, { random: () => 0 });
  await g.admin('promote', { ...route, evidence: good });
  await g.restart();
  assert.equal((await g.admin('status')).body.routes[0].candidate, 'small');
  changes.rollout = { steps: [0.2, 1] };
  await g.restart();
  assert.deepEqual((await g.admin('status')).body.routes, []);
  assert.equal((await g.admin('rollouts')).body.rollouts.at(-1).reason, 'The configuration changed');
});

test('a sticky split keeps each person on one model', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 }, rollout: { split: 'sticky', requests: 1000 } });
  await g.admin('promote', { ...route, evidence: good });
  let small = 0;
  for (let i = 0; i < 60; i++) {
    const headers = { ...tags, 'x-infermizer-employee': 'User ' + i };
    const models = await Promise.all([g.chat({}, headers), g.chat({}, headers)]);
    assert.equal(models[0].headers.get('x-infermizer-model'), models[1].headers.get('x-infermizer-model'));
    small += models[0].headers.get('x-infermizer-model') === 'small';
  }
  assert.ok(small < 25);
});

test('scorecards: unreviewed text never supports a switch, and failures block it', () => {
  const add = (cards, texts) => { for (const [current, candidate, error] of texts) cards.add({ task: 'T', currentModel: 'a', candidateModel: 'b', date: '2026-12-01',
    current: { text: current, costMicros: 10 }, candidate: { text: candidate, costMicros: 1, ...(error && { error }) } }); };
  const status = texts => {
    const cards = scorecards([], { minimum: 40, threshold: 0.9 });
    add(cards, texts);
    return cards.get('T', 'a', 'b').status;
  };
  const same = Array(60).fill(['yes', 'yes']);
  assert.equal(status(same), 'Recommend');
  assert.equal(status(same.slice(0, 20)), 'More samples needed');
  assert.equal(status([...same, ...Array(20).fill(['billing', 'access'])]), 'Needs review');
  assert.equal(status([...same, ...Array(20).fill(['yes', '', 'Status 500'])]), 'Below quality target');
});

test('split events across chunks and keep every byte', async () => {
  const text = 'data: {"a":"é"}\r\n\r\n: ping\n\ndata: x\n\ntail';
  const bytes = Buffer.from(text);
  for (const size of [1, 3, 7]) {
    const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size));
    const frames = [];
    for await (const frame of events(chunks)) frames.push(frame);
    assert.equal(frames.join(''), text);
    assert.equal(frames.length, 4);
  }
});

test('price cached input separately, and leave unknown counts unknown', () => {
  assert.equal(cost({ input: 100, output: 10, cached: 50 }, { input: 2, output: 4, cachedInput: 1 }), 190);
  assert.equal(cost({ input: null, output: 10 }, { input: 2, output: 4 }), null);
});

test('config: reject unsafe or misspelled settings, and never print a key', () => {
  const base = settings('http://127.0.0.1:1', 'x');
  assert.ok(!JSON.stringify([...configure(base, env).providers.values()]).includes(env.TEST_KEY));
  for (const change of [
    { shadow: { storeAnswer: true } }, { shadow: { sample: 2 } }, { shadow: { candidates: { large: ['large'] } } }, { rollout: { steps: [0.5, 0.1] } },
    { providers: { mock: { url: 'http://example.com' } } }, { providers: { mock: { url: 'http://127.0.0.1:1', key: 'secret' } } }, { extra: 1 }
  ]) assert.throws(() => configure({ ...base, ...change }, env), /Gateway config/);
  assert.throws(() => configure(base, {}), /TEST_KEY/);
  assert.throws(() => tokens({ INFERMIZER_GATEWAY_TOKEN: secrets.client, INFERMIZER_ADMIN_TOKEN: secrets.client }));
});

const failures = { ...good, passed: 99, critical: 1 };
const always = { random: () => 0 };
const active = async g => (await g.admin('status')).body.routes[0];
const lastEntry = async g => (await g.admin('rollouts')).body.rollouts.at(-1);
const block = (g, name) => { fs.mkdirSync(path.join(g.dataDir, name)); return () => fs.rmdirSync(path.join(g.dataDir, name)); };

test('a promotion that cannot be saved is not live', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } }, always);
  const free = block(g, 'rollouts.jsonl');
  assert.equal((await g.admin('promote', { ...route, override: 'Pilot' })).status, 500);
  assert.equal((await g.chat()).headers.get('x-infermizer-model'), 'large');
  free();
  assert.equal((await g.admin('promote', { ...route, override: 'Pilot' })).status, 200);
});

test('a rollback survives a restart with a stale route file', async t => {
  const g = await setup(t, ({ model }) => model === 'small' ? { status: 500 } : { text: 'x' }, { shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  const stale = JSON.stringify({ routes: [await active(g)] });
  for (let i = 0; i < 8; i++) await (await g.chat()).text();
  assert.equal(await active(g), undefined);
  assert.equal((await lastEntry(g)).action, 'roll back');
  fs.writeFileSync(path.join(g.dataDir, 'routes.json'), stale);
  await g.restart();
  assert.equal(await active(g), undefined);
  assert.equal(fs.readFileSync(path.join(g.dataDir, 'routes.json'), 'utf8'), stale);
});

test('a log entry that cannot be written is shown, and written later', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, override: 'Pilot' });
  const log = path.join(g.dataDir, 'rollouts.jsonl');
  fs.renameSync(log, log + '.saved');
  fs.mkdirSync(log);
  assert.equal((await g.admin('rollback', { task: 'Triage', current: 'large' })).status, 200);
  assert.equal((await lastEntry(g)).action, 'roll back');
  fs.rmdirSync(log);
  fs.renameSync(log + '.saved', log);
  await g.restart();
  assert.equal((await lastEntry(g)).action, 'roll back');
});

test('a half-written line is removed before the next entry', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } });
  await g.admin('promote', { ...route, override: 'First' });
  const log = path.join(g.dataDir, 'rollouts.jsonl');
  await g.admin('rollback', { task: 'Triage', current: 'large' });
  fs.appendFileSync(log, '{"at":"2026');
  await g.restart();
  await g.admin('promote', { ...route, override: 'Second' });
  await g.restart();
  assert.deepEqual((await g.admin('rollouts')).body.rollouts.map(entry => entry.action), ['promote', 'roll back', 'promote']);
  assert.ok(await active(g));
  const file = path.join(g.dataDir, 'cut.jsonl');
  fs.writeFileSync(file, '{"a":1}\n' + 'x'.repeat(200000));
  journal(file)({ a: 2 });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n{"a":2}\n');
});

// A provider that sends `parts` on a stream, with `pings` comments before them.
async function streaming(t, handler) {
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    handler(res, JSON.parse(Buffer.concat(parts)));
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return 'http://127.0.0.1:' + server.address().port;
}
const delta = (content, finish = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finish }] }) + '\n\n';
const ping = res => { const timer = setInterval(() => res.write(': ping\n\n'), 20); res.on('close', () => clearInterval(timer)); };

test('comments that keep a connection open do not extend the time limit', async t => {
  let first = false;
  const url = await streaming(t, (res, body) => {
    if (body.model !== 'small') return res.end(delta('Safe', 'stop') + 'data: [DONE]\n\n');
    if (first) res.write(delta('Half'));
    ping(res);
  });
  const g = await setup(t, undefined, { timeoutSeconds: 0.2, providers: { mock: { url } }, shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  const response = await g.chat({ stream: true }, tags, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.headers.get('x-infermizer-model'), 'large');
  await response.text();
  assert.equal((await active(g)).live.candidate.errors, 1);
  first = true;
  await assert.rejects(g.chat({ stream: true }, tags, { signal: AbortSignal.timeout(3000) }).then(reply => reply.text()), error => error.name !== 'TimeoutError');
  assert.equal((await active(g)).live.candidate.errors, 2);
});

test('users who give up on a slow candidate count against it', async t => {
  const g = await setup(t, ({ model }) => ({ text: 'x', delay: model === 'small' ? 600 : 0 }), { shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  await Promise.all(Array.from({ length: 6 }, () => g.chat({}, tags, { signal: AbortSignal.timeout(150) }).catch(() => {})));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await lastEntry(g)).action, 'roll back');
  assert.equal((await g.admin('status')).body.failed, 0);
});

test('stopping the gateway is not blamed on the candidate', async t => {
  const g = await setup(t, ({ model }) => ({ text: 'x', delay: model === 'small' ? 600 : 0 }), { shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  const open = Array.from({ length: 8 }, () => g.chat().catch(() => {}));
  await new Promise(resolve => setTimeout(resolve, 100));
  await g.restart();
  await Promise.all(open);
  assert.ok(await active(g));
});

test('a candidate that becomes slow at 100% is compared with the last measured speed', async t => {
  // Wide gaps between the delays, so that a busy computer cannot change the order.
  let delay = 0, share = 1;
  const g = await setup(t, ({ model }) => ({ text: 'x', delay: model === 'small' ? delay : 200 }),
    { shadow: { sample: 0 }, rollout: { steps: [0.5, 1], latencyRatio: 1.5 } }, { random: () => share });
  await g.admin('promote', { ...route, evidence: good });
  for (let i = 0; i < 6; i++) await (await g.chat()).text();
  share = 0;
  for (let i = 0; i < 12; i++) await (await g.chat()).text();
  assert.equal((await active(g)).state, 'complete');
  delay = 2000;
  await Promise.all(Array.from({ length: 12 }, () => g.chat().then(response => response.text())));
  assert.match((await lastEntry(g)).reason, /Slow responses/);
  // Slow is not wrong. The checks stay, but only a person starts again, at the first step.
  delay = 0;
  for (let i = 0; i < 5; i++) await (await g.chat()).text();
  const { body: status } = await g.admin('status');
  assert.deepEqual(status.routes, []);
  assert.match(status.lastBack.reason, /Slow responses/);
  assert.equal(status.decisions[0].status, 'Recommend');
  assert.equal((await g.admin('promote', route)).body.share, 0.5);
});

test('results do not carry over to another model behind the same name', async t => {
  const changes = { models: priced(0) };
  const g = await setup(t, undefined, changes, always);
  await g.chat({ messages: [{ role: 'user', content: 'Before' }] }, tags);
  await g.settled();
  await g.admin('evidence', { ...route, ...good });
  assert.equal((await g.admin('promote', route)).status, 200);
  await g.restart();
  assert.ok(await active(g), 'nothing changed');
  changes.models.small.model = 'never-tested';
  await g.restart();
  assert.equal(await active(g), undefined);
  assert.equal((await lastEntry(g)).reason, 'A model name now points to another model');
  assert.deepEqual((await g.admin('scorecards')).body.scorecards, []);
  assert.equal((await g.admin('promote', route)).status, 409);
});

test('one question asked many times is one check', async t => {
  const g = await setup(t);
  for (let i = 0; i < 45; i++) await (await g.chat({ temperature: i / 100, messages: [{ role: 'user', content: i % 2 ? 'Reply OK' : ' reply  ok' }] })).text();
  await g.settled();
  const [card] = (await g.admin('scorecards')).body.scorecards;
  assert.deepEqual([card.pairs, card.repeated], [2, 43]);
  assert.equal((await g.admin('promote', route)).status, 409);
  await g.restart();
  await (await g.chat({ messages: [{ role: 'user', content: 'Reply OK' }] })).text();
  await g.settled();
  assert.equal((await g.admin('scorecards')).body.scorecards[0].pairs, 2);
});

test('evidence expires', async t => {
  let time = Date.parse('2026-12-01T00:00:00Z');
  const g = await setup(t, undefined, { shadow: { sample: 0 } }, { now: () => time });
  await g.admin('evidence', { ...route, ...good });
  time += 31 * 86400000;
  assert.equal((await g.admin('promote', route)).status, 409);
  await g.admin('evidence', { ...route, ...good });
  assert.equal((await g.admin('promote', route)).status, 409, 'the same checks are still expired');
  await g.admin('evidence', { ...route, ...good, checked: 101, passed: 101 });
  assert.equal((await g.admin('promote', route)).status, 200);
});

test('only an operator can clear a critical failure', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } });
  await g.admin('evidence', { ...route, ...failures });
  assert.equal((await g.admin('evidence', { ...route, ...good })).body.status, 'Critical failure');
  assert.equal((await g.admin('promote', route)).status, 409);
  await g.restart();
  assert.equal((await g.admin('promote', route)).status, 409);
  assert.equal((await g.admin('clear', route)).status, 400);
  assert.equal((await g.admin('clear', { ...route, reason: 'Prompt fixed' })).body.status, 'More samples needed');
  assert.equal((await g.admin('clear', { ...route, reason: 'Again' })).status, 404);
  assert.equal((await g.admin('promote', { ...route, evidence: good })).status, 409, 'clear also retired the good checks');
  assert.equal((await g.admin('promote', { ...route, evidence: { ...good, checked: 101, passed: 101 } })).status, 200);
});

test('a critical failure ends an override even when the clock stands still or moves back', async t => {
  let time = Date.parse('2026-12-01T00:00:00Z');
  const g = await setup(t, undefined, { shadow: { sample: 0 } }, { now: () => time });
  await g.admin('evidence', { ...route, ...failures });
  await g.admin('promote', { ...route, override: 'Known and accepted' });
  assert.ok(await active(g));
  time -= 1000;
  await g.admin('evidence', { ...route, ...failures });
  assert.equal(await active(g), undefined);
});

test('a wrong key for the candidate is a setup problem and not a quality result', async t => {
  let status = 401;
  const g = await setup(t, ({ model }) => model === 'small' && status !== 200 ? { status } : { text: 'x' });
  for (status of [401, 403, 404]) { await (await g.chat()).text(); await g.settled(); }
  const { shadow, budget: spend } = (await g.admin('status')).body;
  assert.deepEqual([shadow.setupErrors, shadow.problem, shadow.completed, spend.spentMicros, spend.reservedMicros], [3, 'small: Status 404', 0, 0, 0]);
  assert.deepEqual((await g.admin('scorecards')).body.scorecards, []);
  status = 200;
  await (await g.chat()).text();
  await g.settled();
  assert.equal((await g.admin('scorecards')).body.scorecards[0].passed, 1);
});

test('both token limits and attachments are reserved before a copy', async t => {
  const image = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }];
  const g = await setup(t, undefined, { shadow: { dailyCapUsd: 0.001 } });
  await (await g.chat({ max_completion_tokens: 1, max_tokens: 50000 })).text();
  await (await g.chat({ messages: image, max_tokens: 5 })).text();
  await g.settled();
  const { shadow } = (await g.admin('status')).body;
  assert.deepEqual([shadow.overBudget, shadow.unpriced, g.provider.seen.length], [1, 1, 2]);
  const costly = await setup(t, undefined, { models: priced(0.01), shadow: { dailyCapUsd: 0.001 } });
  await (await costly.chat({ messages: image, max_tokens: 5 })).text();
  await costly.settled();
  assert.equal((await costly.admin('status')).body.shadow.overBudget, 1);
});

test('a clock that moves back does not start a second budget', t => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-budget-')), 'budget.json');
  t.after(() => fs.rmSync(path.dirname(file), { recursive: true }));
  let day = new Date('2026-12-02T00:00:01Z');
  const spend = budget(file, 100, () => day);
  spend.settle(spend.reserve(80), 80);
  day = new Date('2026-12-01T23:59:59Z');
  assert.equal(spend.reserve(80), null);
  day = new Date('2026-12-02T00:00:02Z');
  assert.equal(spend.reserve(80), null);
});

test('a request that only the candidate refuses is answered and does not count', async t => {
  let status;
  const g = await setup(t, ({ model }) => model === 'small' ? { status } : { text: 'Safe' }, { shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  for (status of [400, 413, 422, 400, 413, 422]) assert.equal((await g.chat()).headers.get('x-infermizer-model'), 'large');
  const live = await active(g);
  assert.deepEqual([live.live.candidate.requests, live.share], [0, 0.1]);
});

for (const stream of [false, true]) test('an empty answer is an error' + (stream ? ' on a stream' : ''), async t => {
  let large = 'Answer';
  const g = await setup(t, ({ model }) => ({ text: model === 'small' ? '' : large }), { shadow: { sample: 0 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  if (!stream) {
    large = '';
    for (let i = 0; i < 6; i++) assert.equal((await g.chat()).status, 200);
    assert.equal((await active(g)).live.candidate.requests, 0, 'both models have nothing to say');
    large = 'Answer';
  }
  for (let i = 0; i < 6; i++) {
    const text = await (await g.chat({ stream })).text();
    if (!stream) assert.match(text, /Answer/);
  }
  assert.equal((await lastEntry(g)).action, 'roll back');
});

test('an empty copy counts as a failed call', async t => {
  const g = await setup(t, ({ model }) => ({ text: model === 'small' ? '' : 'Answer' }));
  await (await g.chat()).text();
  await g.settled();
  assert.equal(g.pairs()[0].candidate.error, 'Empty answer');
  assert.equal((await g.admin('scorecards')).body.scorecards[0].failed, 1);
});

test('a very long stream passes through but is not collected to its end', async t => {
  const url = await streaming(t, async res => {
    for (let i = 0; i < 30; i++) if (!res.write(delta('x'.repeat(200000)))) await new Promise(resolve => res.once('drain', resolve));
    res.end(delta('', 'stop') + 'data: [DONE]\n\n');
  });
  const model = configure(settings(url, 'x'), env).models.get('large');
  const reply = await start(model, { stream: true }, { signal: new AbortController().signal, timeout: 5000 });
  let size = 0;
  for await (const piece of reply.output()) size += piece.length;
  assert.ok(size > 6e6);
  assert.ok(reply.result().text.length < 1.5e6);
});

test('after a complete switch, bad answers cause a rollback', async t => {
  let bad = false;
  const g = await setup(t, ({ model }) => ({ text: bad && model === 'small' ? 'I am not sure' : '{"queue":"billing"}' }),
    { shadow: { sample: 0 }, rollout: { recheck: 1 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  for (let i = 0; i < 24; i++) await (await g.chat()).text();
  await g.settled();
  assert.equal((await active(g)).state, 'complete');
  const { checks } = await active(g);
  assert.ok(checks.pairs > 0 && checks.failed === 0);
  const [pair] = g.pairs();
  assert.deepEqual([pair.currentModel, pair.candidateModel, pair.current.costMicros, pair.candidate.costMicros], ['large', 'small', 600, 40]);
  const before = g.provider.seen.length;
  await (await g.chat({}, { ...tags, 'x-infermizer-shadow': 'off' })).text();
  await g.settled();
  assert.equal(g.provider.seen.length, before + 1);
  bad = true;
  for (let i = 0; i < 40 && await active(g); i++) { await (await g.chat()).text(); await g.settled(); }
  assert.match((await lastEntry(g)).reason, /Answers got worse after the switch|below quality target/);
});

test('a failure of the old model after the switch says nothing about the new one', async t => {
  let down = false;
  const g = await setup(t, ({ model }) => down && model === 'big-1' ? { status: 500 } : { text: 'x' }, { shadow: { sample: 0 }, rollout: { recheck: 1 } }, always);
  await g.admin('promote', { ...route, evidence: good });
  for (let i = 0; i < 24; i++) await (await g.chat()).text();
  await g.settled();
  const { pairs } = (await active(g)).checks;
  assert.ok(pairs > 0);
  down = true;
  for (let i = 0; i < 30; i++) await (await g.chat()).text();
  await g.settled();
  assert.equal((await active(g)).checks.pairs, pairs);
});

test('the status shows what a switch really saved', async t => {
  let share = 1;
  const g = await setup(t, undefined, { shadow: { sample: 0 }, rollout: { recheck: 0 } }, { random: () => share });
  await g.admin('promote', { ...route, evidence: good });
  for (let i = 0; i < 20; i++) await (await g.chat({ stream: i % 2 === 0 })).text();
  share = 0;
  await (await g.chat()).text();
  const find = async () => (await g.admin('status')).body.costs.find(row => row.served === 'small');
  assert.equal((await find()).savingMicros, null, 'too few answers');
  for (let i = 0; i < 19; i++) await (await g.chat({ stream: i % 2 === 0 })).text();
  assert.deepEqual(await find(), { task: 'Triage', asked: 'large', served: 'small', requests: 20, priced: 20, costMicros: 800, savingMicros: 20 * 560 });
  await g.restart();
  assert.equal((await find()).savingMicros, 11200);
});

test('a broken-off call of the smaller model lowers the measured saving, a refused one is free', () => {
  const { costs } = require('./costs');
  const ledger = costs([], () => 'same'), where = { task: 'Triage', asked: 'large', served: 'small', date: '2026-12-10' };
  ledger.lost(where); // Nothing is known yet, so nothing can be estimated.
  assert.deepEqual(ledger.list(), []);
  for (let i = 0; i < 20; i++) { ledger.add({ ...where, costMicros: 90 }); ledger.add({ ...where, served: 'large', costMicros: 100 }); }
  const saving = () => ledger.saving({ task: 'Triage', current: 'large', candidate: 'small' });
  assert.equal(saving(), 200);
  for (let i = 0; i < 3; i++) ledger.lost(where);
  assert.ok(saving() < 0, 'three paid failures in 23 calls make the cheaper model dearer');
});
test('three candidates for one task each need stronger evidence', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } });
  const evidence = { cost: 1000, candidateCost: 100, checked: 60, passed: 59, critical: 0 }, item = { task: 'Triage', current: 'large', candidate: 'small' };
  assert.equal((await g.admin('evidence', { ...item, ...evidence, checked: 40, passed: 40 })).body.status, 'Recommend');
  assert.equal((await g.admin('evidence', { ...item, ...evidence, checked: 40, passed: 40, compared: 5 })).body.status, 'More samples needed');
  assert.equal((await g.admin('promote', item)).status, 409);
  assert.equal((await g.admin('evidence', { ...item, ...evidence, compared: 0 })).status, 400);
});
test('another model behind the same name starts the evidence again and raises one alert', async t => {
  let version = 'small-2026-10', n = 0;
  const g = await setup(t, ({ model }) => ({ text: 'Same', version: model === 'big-1' ? 'big-1' : version }), { shadow: { sample: 1 }, rollout: { recheck: 0 } });
  const ask = async times => { for (let i = 0; i < times; i++) { await (await g.chat({ messages: [{ role: 'user', content: 'Question ' + word(n++) }] })).text(); await g.settled(); } };
  const card = async () => (await g.admin('scorecards')).body.scorecards[0];
  const alerts = async () => (await g.admin('alerts')).body.alerts.filter(a => a.kind === 'model changed');
  await ask(45);
  assert.deepEqual([(await card()).pairs, (await card()).status], [45, 'Recommend']);
  await g.admin('evidence', { ...route, ...good });
  await g.restart();
  await ask(1);
  assert.deepEqual([(await card()).pairs, (await alerts()).length], [46, 0], 'a restart is no change');
  version = 'small-2026-12';
  await ask(3);
  assert.deepEqual([(await card()).pairs, (await card()).status], [3, 'More samples needed']);
  const [alert, ...more] = await alerts();
  assert.equal(more.length, 0);
  assert.match(alert.text, /^small \(small-2026-10 to small-2026-12\)/);
  assert.equal(alert.level, 'act now');
  assert.equal((await g.admin('promote', route)).status, 409, 'reviewed evidence about the old model does not count either');
  await ask(42);
  assert.equal((await g.admin('promote', route)).status, 409, 'the next version needs stronger evidence');
  await ask(55);
  assert.equal((await g.admin('promote', route)).status, 200);
});
test('an answer from before the change does not look like a change back', () => {
  const { versions } = require('./versions');
  const models = new Map([['small', { target: 'u small' }]]), log = [];
  const seen = versions([{ name: 'small', target: 'u small', version: 'a' }, { name: 'gone', target: 'x', version: 'b' }], models, (...change) => log.push(change));
  seen.note('small', undefined);
  seen.note('small', 'b');
  assert.deepEqual([seen.current('small', 'a'), seen.current('small', 'b'), seen.current('small', undefined)], [false, true, true]);
  assert.deepEqual(log, [['small', 'a', 'b']]);
  assert.deepEqual(versions([{ name: 'small', target: 'other', version: 'a' }], models, () => {}).save(), [], 'another address starts new');
});
test('evidence that replaces earlier evidence is another chance and must be stronger', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } });
  const send = async (checked, passed) => (await g.admin('evidence', { ...route, cost: 1000, candidateCost: 100, checked, passed, critical: 0 })).body.status;
  assert.equal(await send(50, 45), 'More samples needed');
  assert.equal(await send(120, 114), 'More samples needed');
  assert.equal(await send(300, 293), 'Recommend', 'more checks on top of the earlier ones are no new start');
  const h = await setup(t, undefined, { shadow: { sample: 0 } }), other = async (checked, passed) => (await h.admin('evidence', { ...route, cost: 1000, candidateCost: 100, checked, passed, critical: 0 })).body.status;
  assert.equal(await other(50, 45), 'More samples needed');
  assert.equal(await other(45, 45), 'More samples needed', 'a fresh lucky batch would have passed as a first one');
  assert.equal(await other(100, 100), 'Recommend');
});
test('copies stop for a candidate that already failed, so the daily cap serves the others', async t => {
  let n = 0;
  const g = await setup(t, ({ model }) => ({ text: model !== 'big-1' ? 'no' : '{"a":1}' }), { shadow: { sample: 1 } }, { random: () => 0.5 });
  const ask = async times => { for (let i = 0; i < times; i++) { await (await g.chat({ messages: [{ role: 'user', content: 'Question ' + word(n++) }] })).text(); await g.settled(); } };
  await ask(60);
  const { shadow } = (await g.admin('status')).body, [card] = (await g.admin('scorecards')).body.scorecards;
  assert.equal(card.status, 'Below quality target');
  assert.ok(card.pairs >= 5 && card.pairs < 50 && shadow.spared === 60 - card.pairs, card.pairs + ' pairs, ' + shadow.spared + ' spared');
});
test('list the configured models', async t => {
  const g = await setup(t);
  const list = token => fetch(g.base + '/v1/models', { headers: { authorization: 'Bearer ' + token } });
  assert.deepEqual((await (await list(secrets.client)).json()).data.map(model => model.id), ['large', 'small']);
  assert.equal((await list(secrets.admin)).status, 401);
});

test('control the gateway from the command line', async t => {
  const g = await setup(t, undefined, { shadow: { sample: 0 } });
  const file = path.join(g.dataDir, 'evidence.json'), names = ['--task', 'Triage', '--current', 'large', '--candidate', 'small'];
  const run = async (...args) => {
    let text = '';
    await main([...args, '--port', new URL(g.base).port], { env: { INFERMIZER_ADMIN_TOKEN: secrets.admin }, print: line => { text += line + '\n'; } });
    return text;
  };
  await assert.rejects(run('promote', ...names), /Not enough evidence/);
  fs.writeFileSync(file, JSON.stringify({ ...route, ...failures }));
  assert.match(await run('evidence', '--file', file), /Critical failure/);
  assert.match(await run('clear', ...names, '--reason', 'Prompt fixed'), /More samples needed/);
  fs.writeFileSync(file, JSON.stringify(good));
  assert.match(await run('evidence', '--file', file, ...names), /Recommend/);
  assert.match(await run('promote', ...names), /Started at 10%/);
  assert.match(await run('status'), /Triage: 10% on small instead of large, ramping/);
  assert.match(await run('rollback', ...names.slice(0, 4), '--reason', 'Test over'), /Rolled back/);
  assert.match(await run('log'), /roll back 0% {2}Triage {2}Test over/);
  assert.equal(JSON.parse(await run('status', '--json')).routes.length, 0);
  await assert.rejects(run('erase'), /Unknown command/);
  await assert.rejects(main(['status'], { env: {} }), /INFERMIZER_ADMIN_TOKEN/);
});

test('stored pairs are removed after their retention time', async t => {
  let time = Date.parse('2026-12-01T12:00:00Z');
  const g = await setup(t, undefined, { shadow: { retentionDays: 2 } }, { now: () => time });
  for (let day = 0; day < 4; day++, time += 86400000) { await (await g.chat()).text(); await g.settled(); }
  time -= 86400000;
  await g.restart();
  assert.deepEqual(g.pairs().map(pair => pair.date), ['2026-12-02', '2026-12-03', '2026-12-04']);
  await (await g.chat()).text();
  await g.settled();
  assert.equal(g.pairs().length, 4);
  const file = path.join(g.dataDir, 'big.jsonl'), row = date => JSON.stringify({ date, text: 'x'.repeat(700000) }) + '\n';
  fs.writeFileSync(file, row('2026-12-01') + 'damaged\n' + row('2026-12-02') + row('2026-12-03') + row('2026-12-04'));
  assert.equal(forget(file, '2026-12-03'), true);
  assert.equal(fs.readFileSync(file, 'utf8'), row('2026-12-03') + row('2026-12-04'));
  assert.equal(forget(file, '2026-12-03'), false);
  assert.equal(forget(file, '2027-01-01'), true);
  assert.equal(fs.statSync(file).size, 0);
});
