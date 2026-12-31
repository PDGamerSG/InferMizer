'use strict';

// Faults that a review of the running gateway found. Each test states what must happen. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]), day = 86400000;
const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) }, place = { task: 'T', current: 'large', candidate: 'small' };
const report = (checked, passed = checked, more = {}) => ({ ...place, cost: 1000, candidateCost: 100, checked, passed, critical: 0, ...more });

async function start(t, { reply = () => ({ text: 'ok' }), sample = 0, options = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-fourth-')), file = name => path.join(dir, name);
  const provider = await mockProvider(request => g.reply(request)), model = (input, output) => ({ provider: 'mock', price: { input, output } });
  let gateway, base, number = 0;
  const g = { reply, file, time: Date.parse('2026-12-01T12:00:00Z'),
    config: { port: 0, dataDir: dir, providers: { mock: { url: provider.url } }, models: { large: model(3, 15), small: model(0.2, 1), tiny: model(0.1, 0.5) },
      shadow: { sample, candidates: { large: ['small'] }, workers: 64 }, rollout: { steps: [1], requests: 5, stepSeconds: 0, latencyRatio: 0, split: 'random', recheck: 0 } },
    async open() { gateway = createGateway(configure(g.config, {}), secrets, { random: () => 0, now: () => g.time, ...options }); base = 'http://127.0.0.1:' + await gateway.listen(); },
    async restart(change = () => {}) { await gateway.close(); await change(); await g.open(); },
    async post(url, body, token = secrets.admin, headers = {}) {
      const response = await fetch(base + url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers } });
      return { status: response.status, model: response.headers.get('x-infermizer-model'), body: await response.json() };
    },
    get: async url => (await fetch(base + '/api/' + url, { headers: { authorization: 'Bearer ' + secrets.admin } })).json(),
    evidence: body => g.post('/api/evidence', body), promote: (more = {}) => g.post('/api/promote', { ...place, ...more }),
    ask: (more = {}) => g.post('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: 'Question ' + word(number++) }], ...more }, secrets.client, { 'x-infermizer-employee': 'A', 'x-infermizer-team': 'S', 'x-infermizer-task': 'T' }),
    async many(n, more) { for (let i = 0; i < n; i++) await g.ask(more); await gateway.settled(); },
    settled: () => gateway.settled(), served: async () => (await g.ask()).model,
    // The state file cannot be written, because a folder has the name of its temporary file.
    blockState: () => fs.mkdirSync(file('routes.json.tmp')), freeState: () => fs.rmSync(file('routes.json.tmp'), { recursive: true, force: true }) };
  t.after(async () => { await gateway.close(); provider.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await g.open();
  return g;
}

// ---- Traffic without current evidence ----

for (const renamed of [false, true]) test('1. a critical failure that reached only the log survives a restart' + (renamed ? ' with another model ID' : ''), async t => {
  const g = await start(t);
  await g.evidence(report(100));
  g.blockState();
  await g.evidence(report(90, 89, { critical: 1 }));
  await g.restart(() => { g.freeState(); if (renamed) g.config.models.small.model = 'small-2'; });
  await g.evidence(report(150));
  assert.equal((await g.promote()).status, 409);
  assert.equal(await g.served(), 'large');
});

for (const [name, change] of [['settings', model => { model.settings = { max_tokens: 1, temperature: 2 }; }], ['a dropped field', model => { model.drop = ['temperature']; }], ['the limit field', model => { model.limitField = 'max_completion_tokens'; }]])
  test('2. evidence does not carry over to a model that is called with other options: ' + name, async t => {
    const g = await start(t);
    assert.equal((await g.promote({ evidence: report(100) })).status, 200);
    assert.equal(await g.served(), 'small');
    await g.restart(() => change(g.config.models.small));
    assert.equal(await g.served(), 'large');
    assert.equal((await g.promote({ evidence: report(100) })).status, 409, 'the same old totals');
  });

test('3. a rollback is remembered when the state file is lost', async t => {
  const g = await start(t, { reply: ({ model }) => model === 'small' ? { status: 500 } : { text: 'ok' } });
  await g.promote({ evidence: report(100) });
  await g.many(6);
  assert.equal((await g.get('rollouts')).rollouts.at(-1).action, 'roll back');
  await g.restart(() => fs.rmSync(g.file('routes.json'), { force: true }));
  await g.evidence(report(100));
  assert.equal((await g.promote()).status, 409);
});

test('4. copied evidence expires when no new check comes', async t => {
  const g = await start(t, { sample: 1 });
  await g.many(60);
  g.time += 20 * day;
  assert.equal((await g.get('status')).decisions[0].status, 'Recommend');
  await g.restart(() => { g.time += 400 * day; });
  assert.equal((await g.promote()).status, 409);
});

test('5. a critical grade inside the program blocks', async t => {
  const g = await start(t, { sample: 1, options: { gradePair: async pair => ({ ...pair, review: pair.messages[0].content === 'Question ' + word(9) ? { decision: 'fail', critical: true } : { decision: 'pass' } }) } });
  await g.many(200);
  assert.match((await g.promote()).body.error?.message ?? 'promoted', /critical/i);
  await g.restart();
  await g.evidence(report(500));
  assert.equal((await g.promote()).status, 409, 'after a restart and good totals');
});

test('6. answers that were being graded when the model changed do not count', async t => {
  let version = 'v1', go;
  const wait = new Promise(resolve => { go = resolve; });
  const g = await start(t, { sample: 1, reply: ({ model }) => ({ text: 'ok', version: model === 'small' ? version : 'L' }), options: { gradePair: async pair => { await wait; return pair; } } });
  for (let i = 0; i < 60; i++) await g.ask();
  await new Promise(resolve => setTimeout(resolve, 150));
  version = 'v2';
  await g.ask();
  await new Promise(resolve => setTimeout(resolve, 150));
  go();
  await g.settled();
  assert.equal((await g.promote()).status, 409);
});

// ---- Good models that stay blocked ----

test('7. answers that both models cut at the limit are no known failures', async t => {
  const g = await start(t, { sample: 1, reply: () => ({ text: 'A', finish: 'length' }) });
  await g.many(60, { max_tokens: 1 });
  const [card] = (await g.get('scorecards')).scorecards;
  assert.deepEqual([card.failed, card.passed, card.unscored], [0, 0, 60]);
  assert.equal((await g.promote()).status, 409, 'and no support for a switch either');
  assert.equal((await g.promote({ evidence: report(1000) })).status, 200);
});

test('8. failures from before a corrected setting do not count for the corrected model', async t => {
  const g = await start(t, { sample: 1, reply: request => request.model === 'small' && !request.reasoning_effort ? { text: 'x', finish: 'length' } : { text: 'ok' } });
  await g.many(60);
  await g.restart(() => { g.config.models.small.settings = { reasoning_effort: 'none' }; });
  await g.many(200);
  const [card] = (await g.get('scorecards')).scorecards;
  assert.deepEqual([card.failed, card.pairs], [0, 200]);
  assert.equal((await g.promote()).status, 200);
});

test('9. a new price does not block a gateway without copies for good', async t => {
  const g = await start(t);
  await g.evidence(report(100));
  await g.restart(() => { g.config.models.small.price = { input: 2, output: 2 }; });
  g.time += day;
  assert.equal((await g.promote({ evidence: report(500, 500, { newest: '2026-12-02', digest: 'a1'.repeat(32) }) })).status, 200, 'newer checks bring their own costs');
});

test('10. good evidence does not end an override', async t => {
  const g = await start(t);
  await g.promote({ override: 'Pilot' });
  await g.evidence(report(20));
  assert.equal(await g.served(), 'small');
  await g.evidence(report(60, 20));
  assert.equal(await g.served(), 'large', 'new bad evidence does');
});

test('11. evidence for a second candidate does not stop a healthy first one', async t => {
  const g = await start(t);
  assert.equal((await g.promote({ evidence: report(45) })).status, 200);
  await g.evidence(report(1, 1, { candidate: 'tiny' }));
  assert.equal(await g.served(), 'small');
});

test('12. a refused report can be sent again after a correction', async t => {
  const g = await start(t, { sample: 1, reply: ({ model }) => ({ text: 'ok', version: model === 'small' ? 'v1' : 'L' }) });
  await g.many(1);
  assert.notEqual((await g.evidence(report(100, 100, { version: 'V1' }))).body.status, 'Recommend');
  assert.equal((await g.evidence(report(100, 100, { version: 'v1' }))).body.status, 'Recommend');
});

test('13. a clock that jumped ahead does not refuse dated reports until that day', async t => {
  const g = await start(t);
  await g.evidence(report(100));
  g.time = Date.parse('2030-01-01T00:00:00Z');
  await g.get('status');
  g.time = Date.parse('2026-12-06T12:00:00Z');
  assert.equal((await g.promote({ evidence: report(150, 150, { newest: '2026-12-06', digest: 'b2'.repeat(32) }) })).status, 200);
});

test('without a log that can be written, no request goes to the candidate', async t => {
  const g = await start(t);
  await g.promote({ evidence: report(100) });
  assert.equal(await g.served(), 'small');
  fs.renameSync(g.file('rollouts.jsonl'), g.file('kept'));
  fs.mkdirSync(g.file('rollouts.jsonl'));
  await g.evidence(report(90, 89, { critical: 1 }));
  assert.equal(await g.served(), 'large');
  fs.rmSync(g.file('rollouts.jsonl'), { recursive: true });
  fs.renameSync(g.file('kept'), g.file('rollouts.jsonl'));
});
