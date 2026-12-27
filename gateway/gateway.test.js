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
const { budget } = require('./budget');
const { scorecards } = require('./scorecards');
const { cost, events } = require('./upstream');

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
  assert.deepEqual(Object.keys(pair.current), ['text', 'input', 'output', 'milliseconds', 'costMicros']);
  assert.equal(pair.current.costMicros, 600);
  assert.equal(pair.candidate.costMicros, 40);
  assert.equal(pair.candidate.text, 'Small answer');
});

test('the user does not wait for the copy', async t => {
  const g = await setup(t, ({ model }) => ({ text: 'x', delay: model === 'small' ? 400 : 0 }));
  const began = performance.now();
  await (await g.chat()).json();
  assert.ok(performance.now() - began < 300);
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
  const g = await setup(t, () => ({ tools: [{ name: 'find', arguments: '{"id":1}' }] }));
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
    assert.equal((await response.text()).includes('provider-secret-value'), [400, 429].includes(status));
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
  await assert.rejects(g.chat({}, tags, { signal: AbortSignal.timeout(50) }));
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
  assert.equal(fs.readFileSync(path.join(g.dataDir, 'rollouts.jsonl'), 'utf8').trim().split('\n').length, 6);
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
