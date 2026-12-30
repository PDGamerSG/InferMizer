'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const engine = require('../src/engine');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');
const { routes } = require('../gateway/routes');
const { scorecards } = require('../gateway/scorecards');
const { execFileSync } = require('node:child_process');

const place = { task: 'Triage', current: 'large', candidate: 'small' };
const result = (checked, passed = checked) => ({ ...place, cost: 1000, candidateCost: 100, checked, passed, critical: 0 });
const policy = { ...engine.policy, evidenceDays: 30 };
const pair = (candidate = {}, date = '2026-12-01') => ({ task: place.task, employee: 'A', currentModel: place.current, candidateModel: place.candidate,
  date, current: { text: 'Yes', costMicros: 100 }, candidate: { text: 'Yes', costMicros: 10, ...candidate } });
const ok = { ok: true, milliseconds: 1 };

function live(options = {}) {
  const cards = scorecards([], policy), log = [];
  const settings = { steps: [0.1, 1], requests: 2, errorRate: 0.05, latencyRatio: 0, stepSeconds: 0, split: 'random' };
  const gate = routes({ settings, policy, cards, random: () => 0, targets: () => 'same', save() {}, log: entry => log.push(entry), ...options });
  return { gate, cards, log };
}

test('measured failures block a promotion with good supplied evidence', () => {
  const { gate, cards } = live();
  for (let i = 0; i < 100; i++) cards.add(pair({ error: 'Call failed' }));
  assert.throws(() => gate.promote({ ...place, evidence: result(100) }), /below quality target/i);
});

test('new non-critical supplied failures end an override even at the same clock time', () => {
  const { gate, log } = live({ now: () => Date.parse('2026-12-01') });
  gate.promote({ ...place, override: 'Pilot' });
  gate.supply(result(100, 50));
  assert.equal(gate.list().length, 0);
  assert.match(log.at(-1).reason, /below quality target/i);
});

test('more checks but fewer failures start a new batch', () => {
  const { gate } = live();
  gate.supply(result(40, 35));
  assert.equal(gate.supply(result(45)).status, 'More samples needed');
});

test('a late result from the earlier step does not count at the next share', () => {
  const { gate } = live();
  gate.promote({ ...place, evidence: result(100) });
  const first = gate.pick(place, place.current);
  gate.record(first, 'candidate', ok);
  gate.record(first, 'candidate', ok);
  assert.equal(gate.list()[0].share, 1);
  gate.record(first, 'candidate', { ok: false });
  assert.equal(gate.list()[0].live.candidate.requests, 0);
});

test('forget clears both live windows during a step', () => {
  const { gate } = live();
  gate.promote({ ...place, evidence: result(100) });
  const first = gate.pick(place, place.current);
  for (const side of ['current', 'candidate']) gate.record(first, side, ok);
  gate.forget(place.candidate);
  assert.deepEqual(Object.values(gate.list()[0].live).map(side => side.requests), [0, 0]);
});

test('failed calls cannot make an expensive candidate look cheap', () => {
  const cards = scorecards([], policy);
  cards.add(pair({ costMicros: 120 }));
  cards.add(pair({ error: 'Call failed', costMicros: 0 }));
  const [card] = cards.list();
  assert.deepEqual([card.failed, card.priced, card.cost, card.candidateCost], [1, 1, 100, 120]);
});

async function compare(t, reply) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-pairs-')), provider = await mockProvider(reply), pairs = [];
  const model = { provider: 'mock', price: { input: 1, output: 2 } }, client = 'c'.repeat(32);
  const config = configure({ port: 0, dataDir, providers: { mock: { url: provider.url } }, models: { large: model, small: model },
    shadow: { sample: 1, candidates: { large: ['small'] } } }, {});
  const gateway = createGateway(config, { client, admin: 'a'.repeat(32) }, { onPair: item => pairs.push(item) });
  t.after(async () => { await gateway.close(); provider.close(); fs.rmSync(dataDir, { recursive: true }); });
  const url = 'http://127.0.0.1:' + await gateway.listen() + '/v1/chat/completions';
  return { pairs, settled: gateway.settled, async ask(content) {
    const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + client, 'content-type': 'application/json',
      'x-infermizer-employee': 'A', 'x-infermizer-team': 'T', 'x-infermizer-task': place.task },
    body: JSON.stringify({ model: 'large', messages: [{ role: 'user', content }] }) });
    assert.equal(response.status, 200);
    await response.text();
  } };
}

test('cut copies fail even when the text looks like a match', async t => {
  const g = await compare(t, ({ model }) => ({ text: 'Yes', finish: model === 'small' ? 'length' : 'stop' }));
  await g.ask('Question');
  await g.settled();
  assert.match(g.pairs[0].candidate.error, /token limit/);
});

test('a pair waiting for its copy when the current model changes is discarded', async t => {
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  const g = await compare(t, async ({ model, messages }) => {
    const first = messages[0].content === 'First';
    if (model === 'small' && first) { waiting.resolve(); await release.promise; }
    return { text: 'Yes', version: model === 'small' ? 'small' : first ? 'old' : 'new' };
  });
  await g.ask('First');
  await waiting.promise;
  try { await g.ask('Second'); } finally { release.resolve(); }
  await g.settled();
  assert.deepEqual(g.pairs.map(item => item.current.version), ['new']);
});

test('price coverage uses the same 30 days on both sides and quality keeps all 60', () => {
  const cards = scorecards([], policy);
  for (let i = 0; i < 60; i++) {
    const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    for (let j = 0; j < 2; j++) cards.add(pair({}, date));
  }
  const [card] = cards.list();
  assert.deepEqual([card.pairs, card.priced, card.status], [120, 60, 'Recommend']);
  for (let i = 0; i < 20; i++) cards.add(pair({ costMicros: null }, '2026-03-02'));
  assert.equal(cards.list()[0].status, 'Cost unknown');
});

test('a price missing on either side or in an old daily record cannot support a switch', () => {
  const cards = scorecards([], policy);
  for (let i = 0; i < 60; i++) {
    const item = pair();
    if (i % 2) delete item.current.costMicros;
    else delete item.candidate.costMicros;
    cards.add(item);
  }
  const [card] = cards.list();
  assert.deepEqual([card.priced, card.cost, card.candidateCost, card.status], [0, 0, 0, 'Cost unknown']);
  const saved = cards.save();
  Object.assign(saved[0].days['2026-12-01'], { cost: 100, candidateCost: 10 });
  delete saved[0].days['2026-12-01'].priced;
  assert.equal(scorecards(saved, policy).list()[0].status, 'Cost unknown');
});

test('forgotten totals stay out after restart, even after another submission', () => {
  let saved;
  const { gate } = live({ save: state => { saved = structuredClone(state); } });
  gate.supply(result(100));
  gate.forget('small');
  const next = live({ saved }).gate;
  next.supply(result(10));
  assert.match(next.supply({ ...result(100), cost: 2000 }).status, /model changed/i);
  assert.throws(() => next.promote(place), /Not enough evidence/);
  assert.equal(next.supply(result(101)).status, 'Recommend');
});

test('old saved evidence with a zero timestamp still needs a new batch', () => {
  const { gate } = live({ saved: { evidence: [{ ...result(100), targets: 'same', at: 0 }] } });
  assert.match(gate.supply(result(100)).status, /model changed/i);
  assert.equal(gate.supply(result(45)).status, 'More samples needed');
});

test('automatic checks still need stronger evidence after a restart', () => {
  const cards = scorecards([], policy);
  cards.add(pair());
  cards.forget('large');
  const next = scorecards(structuredClone(cards.save()), policy);
  for (let i = 0; i < 45; i++) next.add(pair());
  assert.equal(next.list()[0].status, 'More samples needed');
});

test('the log restores a block and a later clear, even if the state is stale', () => {
  const entries = [], models = new Map([['large', {}], ['small', {}]]);
  let saved;
  function open(state) {
    const { gate } = live({ saved: state, save: value => { saved = structuredClone(value); }, log: item => entries.push(item) });
    gate.check(models, new Map(), entries);
    return gate;
  }
  const first = open();
  first.supply({ ...result(100, 80), critical: 2 });
  const stale = saved;
  const recovered = open();
  assert.throws(() => recovered.promote({ ...place, evidence: result(100) }), /critical failure/i);
  assert.throws(() => recovered.clear({ ...place, reason: ' ' }), /reason/);
  recovered.clear({ ...place, reason: 'Fixed the template' });
  for (const state of [undefined, stale]) {
    const next = open(state);
    assert.equal(next.blocked(place), false);
    assert.equal(next.supply(result(45)).status, 'More samples needed');
  }
});

test('a block in an older state file gets a log record before the state is lost', () => {
  const { gate, log } = live({ saved: { evidence: [{ ...result(100, 99), critical: 1, targets: 'old address', blocked: 3, sequence: 3 }] } });
  gate.check(new Map(), new Map());
  const recovered = live().gate;
  recovered.check(new Map(), new Map(), log);
  assert.throws(() => recovered.promote({ ...place, evidence: result(100) }), /critical failure/i);
});

test('an override does not hide a bad batch behind past successes', () => {
  const { gate, cards, log } = live();
  for (let i = 0; i < 1000; i++) cards.add(pair());
  gate.promote({ ...place, override: 'Pilot' });
  for (let i = 0; i < 40; i++) {
    const bad = pair({ error: 'Call failed' });
    cards.add(bad);
    assert.equal(cards.list()[0].missed, false);
    gate.compared(bad);
  }
  assert.equal(gate.list().length, 0);
  assert.match(log.at(-1).reason, /below quality target/i);
  assert.throws(() => gate.promote(place), /Not enough evidence/);
});

test('an override covers the measured failures already known to the operator', () => {
  const { gate, cards } = live();
  for (let i = 0; i < 100; i++) cards.add(pair({ error: 'Call failed' }));
  gate.promote({ ...place, override: 'Pilot' });
  gate.record(gate.pick(place, place.current), 'candidate', ok);
  assert.equal(gate.list().length, 1);
});

test('copies without a grade do not make a graded candidate look expensive', () => {
  const { gate, cards } = live();
  for (let i = 0; i < 60; i++) cards.add(pair({ text: 'Other words for the same ' + i }));
  assert.equal(cards.list()[0].unscored, 60);
  assert.equal(gate.supply(result(100)).status, 'Recommend');
  // The measured price counts, also for the answers that must be repeated.
  const dear = live();
  for (let i = 0; i < 60; i++) dear.cards.add(pair({ text: 'Other words for the same ' + i, costMicros: 98 }));
  assert.equal(dear.gate.supply(result(100, 97)).status, 'No savings');
});

test('the demo tells the story that the guide promises', () => {
  const text = execFileSync(process.execPath, [path.join(__dirname, '../gateway/demo.js')], { encoding: 'utf8' });
  assert.match(text, /Ticket routing: 60 of 60 pairs passed\. Recommend\./);
  assert.match(text, /Not enough evidence for a switch/);
  assert.match(text, /Accepted at 10%/);
  assert.match(text, /Automatic roll back/);
  assert.match(text, /complete +100%/);
});
