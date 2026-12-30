'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { routes, Refused } = require('../gateway/routes');
const { scorecards } = require('../gateway/scorecards');
const { configure } = require('../gateway/config');

const place = { task: 'Triage', current: 'large', candidate: 'small' };
const policy = { minimum: 40, threshold: 0.9, copies: 'one', evidenceDays: 30 };
const settings = { steps: [1], requests: 2, errorRate: 0, latencyRatio: 0, stepSeconds: 0, split: 'random' };
const report = (checked = 100, passed = checked, more = {}) =>
  ({ ...place, checked, passed, cost: 1000, candidateCost: 100, critical: 0, ...more });
const day = 86400000, start = Date.parse('2026-12-01');
const targets = () => 'same provider and models';
const models = () => configure({ providers: { p: { url: 'https://example.org' } },
  models: { large: { provider: 'p', price: { input: 10, output: 20 } }, small: { provider: 'p', price: { input: 1, output: 2 } } } }).models;

// Reopen the two state files and the journal as independent JSON values.
function machine() {
  let gate, cards, saved, time = start, version = 'v1', number = 0;
  const config = models(), log = [], sent = [];
  function restart(edit = () => {}) {
    gate?.retry();
    const state = JSON.parse(JSON.stringify({ routes: saved, cards: cards?.save() ?? [] }));
    edit(state);
    cards = scorecards(state.cards, policy, targets);
    gate = routes({ saved: state.routes, cards, settings, policy, targets, now: () => time, random: () => 0,
      currentVersion: (_, value) => !value || value === version,
      log: entry => log.push(structuredClone(entry)), save: value => { saved = structuredClone(value); } });
    gate.check(config, new Map(log.map(entry => [entry.id, entry.action])), structuredClone(log));
  }
  restart();

  const pick = () => gate.pick(place, place.current);
  function check(pass, price = 10) {
    const pair = { task: place.task, currentModel: place.current, candidateModel: place.candidate, employee: 'A',
      date: new Date(time).toISOString().slice(0, 10), id: String(++number), current: { text: 'ok', costMicros: 100 },
      candidate: { text: 'ok', costMicros: price, ...(!pass && { error: 'Failed' }) } };
    cards.add(pair);
    gate.compared(pair);
  }
  function apply(event) {
    const send = value => { sent.push(value); gate.supply(value); };
    try {
      switch (event) {
        case 'pass': case 'fail': check(event === 'pass'); break;
        case 'copies': for (let i = 0; i < 60; i++) check(true); break;
        case 'good': send(report()); break;
        case 'more': send(report(120)); break;
        case 'poor': send(report(80, 20)); break;
        case 'critical': send(report(90, 89, { critical: 1 })); break;
        case 'again': if (sent.length) gate.supply(sent[0]); break;
        case 'clear': gate.clear({ ...place, reason: 'Fixed' }); break;
        case 'promote': gate.promote(place); break;
        case 'override': gate.promote({ ...place, override: 'Pilot' }); break;
        case 'stop': gate.rollback(place); break;
        case 'ok': case 'error': {
          const choice = pick();
          if (choice) gate.record(choice, 'candidate', { ok: event === 'ok', milliseconds: 1 });
          break;
        }
        case 'model': version += 'x'; gate.forget(place.candidate); break;
        case 'price': config.get('small').price.output++; break;
        case 'day': time += day; break;
        case 'expire': time += 31 * day; break;
        case 'back': time -= day; break;
        case 'restart': restart(); break;
        default: throw new Error('Unexpected event ' + event);
      }
      return true;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return false;
    }
  }
  return { apply, pick, restart, check, config, sent, get gate() { return gate; }, get cards() { return cards; },
    status: () => gate.status(place), live: () => Boolean(pick()?.candidate) };
}

// RUNS repeats the search with other seeds: RUNS=500 node --test test/gateway-rules.test.js
const runs = Number(process.env.RUNS ?? 1);
let seed = 0x31beef;
function sequences() {
  let value = seed;
  const pick = values => values[((value = (Math.imul(value, 1664525) + 1013904223) >>> 0) / 2 ** 32 * values.length) | 0];
  const events = 'pass fail copies good more poor critical again clear promote override stop ok error model price day expire back restart'.split(' ');
  // Start near useful boundaries too. A uniformly random sequence rarely reaches a live switch.
  const starts = [[], ['good', 'promote'], ['critical', 'override'], ['copies', 'promote'], ['good', 'expire'],
    ['good', 'promote', 'error', 'error'], ['good', 'poor'], ['critical', 'restart'], ['good', 'promote', 'stop']];
  return starts.flatMap(prefix => Array.from({ length: 5 }, () => [...prefix, ...Array.from({ length: 8 }, () => pick(events))]));
}

// Find a shortest failing subsequence, in event order. Only run the search on a failure.
function smallest(events, fails, n = 0, prefix = [], at = 0) {
  if (!n) return fails(prefix) ? prefix : undefined;
  for (let i = at; i <= events.length - n; i++) {
    const found = smallest(events, fails, n - 1, [...prefix, events[i]], i + 1);
    if (found) return found;
  }
}
function rule(name, run) {
  test(name, () => {
    for (let i = 0; i < runs; i++) for (const events of (seed = 0x31beef + i, sequences())) {
      try { run(events); } catch (error) {
        const fails = list => {
          try { run(list); return false; } catch (other) { return other.message === error.message; }
        };
        let found;
        for (let n = 0; !found && n <= events.length; n++) found = smallest(events, fails, n);
        assert.fail('Seed ' + seed + ', smallest case ' + JSON.stringify(found) + '\n' + error.stack);
      }
    }
  });
}

rule('1. only a reason can lift a critical block', events => {
  const m = machine();
  let blocked = false, pilot = false;
  for (const event of events) {
    const accepted = m.apply(event);
    if (event === 'critical' || (event === 'again' && m.sent[0]?.critical)) { blocked = true; pilot = false; }
    if (event === 'clear' && accepted) blocked = false;
    if (event === 'override' && accepted) pilot = true;
    if (['model', 'stop'].includes(event)) pilot = false;
    if (blocked) {
      assert.equal(m.status(), 'Critical failure');
      if (!pilot) assert.equal(m.live(), false);
      if (event === 'promote') assert.equal(accepted, false);
    }
  }
});

rule('2. changing a pass to a failure cannot earn approval', events => {
  for (const supplied of [false, true]) {
    const good = machine(), bad = machine();
    for (const event of events) { good.apply(event); bad.apply(event); }
    if (supplied) {
      good.gate.supply(report(61));
      bad.gate.supply(report(61, 60));
    } else { good.check(true); bad.check(false); }
    if (good.status() !== 'Recommend') assert.notEqual(bad.status(), 'Recommend');
  }
});

rule('3. a second copy of a report never helps', events => {
  const m = machine();
  for (const event of events) {
    m.apply(event);
    if (!m.sent.length) continue;
    const before = m.status();
    m.apply('again');
    if (before !== 'Recommend') assert.notEqual(m.status(), 'Recommend');
  }
});

rule('4. a restart cannot grant permission or restore traffic', events => {
  const m = machine();
  for (const event of events) {
    m.apply(event);
    const status = m.status(), live = m.live();
    m.restart();
    if (status === 'Critical failure') assert.equal(m.status(), status);
    if (status !== 'Recommend') assert.notEqual(m.status(), 'Recommend');
    if (!live) assert.equal(m.live(), false);
  }
});

rule('5. traffic requires evidence or a valid override', events => {
  const m = machine();
  let pilot = false, known = false;
  for (const event of events) {
    const accepted = m.apply(event);
    if (event === 'override' && accepted) pilot = true;
    // The reason for an override covers a bad report that was already known, also when it is sent again.
    if (['model', 'critical'].includes(event) || (event === 'poor' && !known) || (accepted && ['clear', 'stop', 'promote'].includes(event))) pilot = false;
    if (event === 'poor') known = true;
    const live = m.live();
    // A price change only pauses a pilot. It ends when the switch does.
    if (!m.gate.find(place.task, place.current)) pilot = false;
    if (live && !pilot) assert.equal(m.status(), 'Recommend');
    if (['model', 'critical'].includes(event)) assert.equal(live, false);
  }
});

test('an old critical failure blocks again when a model change ends the override', () => {
  for (const events of [['critical', 'override', 'price', 'model', 'more', 'copies'], ['critical', 'override', 'model', 'copies']]) {
    const m = machine();
    for (const event of events) m.apply(event);
    assert.equal(m.status(), 'Critical failure');
    assert.equal(m.live(), false);
  }
});

test('dates, versions and digests describe checks rather than deliveries', () => {
  const m = machine(), digest = 'a1'.repeat(32);
  const send = (n, more) => m.gate.supply(report(n, n, more)).status;
  assert.match(send(110, { newest: '2026-10-31' }), /expired/i);
  assert.match(send(111, { newest: '2026-12-02' }), /future/i);
  assert.match(send(112, { version: 'other' }), /version/i);
  assert.throws(() => send(113, { newest: '2026-02-30' }), /date/);
  assert.throws(() => send(113, { digest: 'not a hash' }), /digest/);
  assert.equal(send(120, { newest: '2026-11-02', version: 'v1', digest }), 'Recommend');
  m.apply('day');
  assert.match(m.status(), /expired/i);
  m.restart();
  assert.notEqual(send(121, { digest: digest.toUpperCase() }), 'Recommend');
  assert.notEqual(send(120), 'Recommend');
  assert.notEqual(send(122, { newest: '2026-11-30' }), 'Recommend');
  m.apply('day');
  assert.equal(send(123, { newest: '2026-12-03', digest: 'bc'.repeat(32) }), 'Recommend');
  m.apply('model');
  assert.match(send(124, { version: 'v1' }), /version/i);
});

test('equal counts of new checks count again when a digest and a date prove it', () => {
  const m = machine(), send = more => m.gate.supply(report(100, 100, more)).status;
  assert.equal(send({ newest: '2026-12-01', digest: 'a1'.repeat(32) }), 'Recommend');
  m.apply('promote');
  m.apply('error');
  m.apply('error');
  assert.equal(m.live(), false);
  assert.notEqual(send({ newest: '2026-12-01', digest: 'b2'.repeat(32) }), 'Recommend', 'from before the rollback');
  m.apply('day');
  assert.notEqual(send({ digest: 'c3'.repeat(32) }), 'Recommend', 'no date');
  assert.notEqual(send({ newest: '2026-12-02', digest: 'a1'.repeat(32) }), 'Recommend', 'an old digest');
  assert.equal(send({ newest: '2026-12-02', digest: 'd4'.repeat(32) }), 'Recommend');
});

test('neither delivery nor a new price can extend the age of totals', () => {
  const m = machine();
  m.apply('good');
  m.apply('day');
  m.gate.supply(report(100, 100, { candidateCost: 1 }));
  m.restart();
  for (let i = 0; i < 29; i++) m.apply('day');
  assert.match(m.status(), /expired/i);
  m.apply('back');
  m.apply('again');
  assert.equal(m.apply('promote'), false);
});

test('automatic rollback retires both sources even with a late scorecard write', () => {
  const m = machine();
  for (const event of ['copies', 'good', 'more', 'promote']) m.apply(event);
  const old = structuredClone(m.cards.save()), stamp = m.gate.stamp();
  m.apply('error');
  m.apply('error');
  assert.equal(m.live(), false);
  assert.equal(m.gate.accepts({ task: place.task, currentModel: 'large', candidateModel: 'small' }, stamp), false);
  m.restart(state => { state.cards = old; });
  for (const n of [100, 120, 60]) {
    m.gate.supply(report(n));
    assert.equal(m.apply('promote'), false);
  }
  m.gate.supply(report(150));
  assert.ok(m.apply('promote'));
  assert.ok(m.apply('stop'));
  assert.ok(m.apply('promote'));
});

test('a stale critical report still blocks, even without a working clock', () => {
  const m = machine();
  m.gate.supply(report(90, 87, { critical: 1, newest: '2024-01-01', version: 'old' }));
  assert.throws(() => m.gate.promote({ ...place, override: ' ' }), /reason/);
  assert.throws(() => m.gate.clear({ ...place, reason: '' }), /reason/);
  m.apply('override');
  assert.ok(m.live());
  m.apply('back');
  m.apply('critical');
  assert.equal(m.live(), false);
  m.restart();
  assert.equal(m.status(), 'Critical failure');
});

test('price changes keep quality, reset coverage and cannot be hidden with supplied costs', () => {
  for (const model of ['large', 'small']) for (const change of [
    { input: 3 }, { output: 9 }, { cachedInput: 0 }, { attachment: 0.01 },
    { currency: 'INR', usdPerUnit: 0.01 }, { until: '2026-12-31' }, null
  ]) {
    const m = machine();
    m.apply('copies');
    m.apply('good');
    m.apply('promote');
    if (change) Object.assign(m.config.get(model).price, change);
    m.restart(({ routes, cards }) => {
      if (!change) { delete routes.evidence[0].prices; delete cards[0].prices; }
    });
    assert.equal(m.live(), false);
    m.apply('more');
    assert.equal(m.status(), 'Cost unknown');
    const [card] = m.cards.list();
    assert.deepEqual([card.passed, card.priced, card.cost, card.candidateCost], [60, 0, 0, 0]);
    for (let i = 0; i < 39; i++) m.check(true);
    m.restart();
    assert.equal(m.status(), 'Cost unknown');
    m.check(true);
    assert.equal(m.status(), 'Recommend');
    assert.equal(m.cards.list()[0].passed, 100);
  }
});

test('the last price day counts and the next request after it stays on the current model', () => {
  const m = machine();
  m.config.get('large').price.until = '2026-12-01';
  m.apply('good');
  m.apply('promote');
  assert.ok(m.live());
  m.apply('day');
  assert.equal(m.live(), false);
  assert.match(m.status(), /price expired/i);
});

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);
const asked = (id, employee, content, fail) => ({ task: place.task, currentModel: place.current, candidateModel: place.candidate, employee, id, date: '2026-12-01',
  messages: [{ role: 'user', content }], current: { text: 'ok', costMicros: 100 }, candidate: { text: 'ok', costMicros: 10, ...(fail && { error: 'Failed' }) } });

test('near copies do not hide a person for whom the candidate fails', () => {
  const m = machine();
  for (let i = 0; i < 1000; i++) m.cards.add(asked('a' + i, 'A', 'Question ' + word(i)));
  assert.equal(m.status(), 'Recommend');
  for (let i = 0; i < 50; i++) m.cards.add(asked('b' + i, 'B', 'Where is order ' + i + '?', true));
  assert.equal(m.cards.list()[0].pairs, 1001, 'copies are one check for the task');
  assert.equal(m.status(), 'Below quality target');
});

test('a new version of the model can answer the same questions again', () => {
  const m = machine(), ask = () => { for (let i = 0; i < 100; i++) m.cards.add(asked('q' + i, 'A', 'Question ' + word(i))); };
  ask();
  assert.equal(m.status(), 'Recommend');
  ask();
  assert.equal(m.cards.list()[0].pairs, 100, 'the same questions to the same version add nothing');
  m.apply('model');
  assert.notEqual(m.status(), 'Recommend');
  ask();
  assert.equal(m.status(), 'Recommend');
});
