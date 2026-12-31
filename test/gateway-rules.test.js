'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { routes, Refused } = require('../gateway/routes');
const { scorecards } = require('../gateway/scorecards');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configure, identity } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');
const { state, apply: replay, readLog } = require('../gateway/log');

const place = { task: 'Triage', current: 'large', candidate: 'small' };
const policy = { minimum: 40, threshold: 0.9, copies: 'one', evidenceDays: 30 };
const settings = { steps: [1], requests: 2, errorRate: 0, latencyRatio: 0, stepSeconds: 0, split: 'random' };
const report = (checked = 100, passed = checked, more = {}) =>
  ({ ...place, checked, passed, cost: 1000, candidateCost: 100, critical: 0, ...more });
const day = 86400000, start = Date.parse('2026-12-01');
const models = () => configure({ providers: { p: { url: 'https://example.org' } },
  models: { tiny: { provider: 'p', price: { input: 1, output: 1 } }, large: { provider: 'p', price: { input: 10, output: 20 } }, small: { provider: 'p', price: { input: 1, output: 2 } } } }).models;

// Reopen only the log and counters. No running object survives the round trip.
function machine() {
  let gate, cards, time = start, version = 'v1', number = 0, full = false;
  const config = models(), log = [], sent = [];
  const targets = (a, b) => [a, b].map(name => identity(config.get(name), name === 'small' ? version : undefined).target).join('\n');
  function restart(edit = () => {}) {
    gate?.retry();
    const disk = { cards: structuredClone(cards?.save() ?? []), journal: structuredClone(log) };
    edit(disk);
    const journal = state();
    for (const entry of disk.journal) replay(journal, entry);
    cards = scorecards(disk.cards, policy, targets, () => {}, (where, totals) => gate.copy(where, totals));
    gate = routes({ journal, cards, settings, policy, targets, now: () => time, random: () => 0,
      currentVersion: (_, value) => !value || value === version,
      log(entry) { if (full) throw new Error('Disk full'); log.push(structuredClone(entry)); } });
    gate.check(config);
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
        case 'newer': { const today = new Date(time).toISOString().slice(0, 10); send(report(150 + ++number % 50, undefined, { newest: today, oldest: today, digest: number.toString(16).padStart(64, '0') })); break; }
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
        case 'settings': config.get('small').settings.temperature = ++number; restart(); break;
        case 'drop': config.get('small').drop = config.get('small').drop.length ? [] : ['temperature']; restart(); break;
        case 'id': config.get('small').upstream += 'x'; restart(); break;
        case 'other': gate.supply(report(1, 1, { candidate: 'tiny' })); break;
        case 'task': gate.supply(report(10, 9, { task: 'Other', critical: 1 })); break;
        case 'grade': gate.compared({ task: place.task, currentModel: 'large', candidateModel: 'small', review: { critical: true } }); break;
        case 'hold': gate.supply(report(200, 200, { hold: 'Recent failures' })); break;
        case 'refused': gate.supply(report(150, 150, { version: 'wrong' })); break;
        case 'correct': gate.supply(report(150, 150, { version })); break;
        case 'full': full = true; break;
        case 'repair': full = false; gate.retry(); break;
        case 'jump': time += 1000 * day; break;
        case 'return': time -= 1000 * day; break;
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
  return { apply, pick, restart, check, config, sent, log, get time() { return time; }, get gate() { return gate; }, get cards() { return cards; },
    status: () => gate.status(place), live: () => Boolean(pick()?.candidate) };
}

// RUNS repeats the search with other seeds: RUNS=500 node --test test/gateway-rules.test.js
const runs = Number(process.env.RUNS ?? 1);
let seed = 0x31beef;
function sequences(extra = '') {
  let value = seed;
  const pick = values => values[((value = (Math.imul(value, 1664525) + 1013904223) >>> 0) / 2 ** 32 * values.length) | 0];
  const events = ('pass fail copies good more newer poor critical again clear promote override stop ok error model price day expire back restart ' + extra).trim().split(' ');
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
function rule(name, run, cases = sequences) {
  test(name, () => {
    for (let i = 0; i < runs; i++) for (const events of (seed = 0x31beef + i, cases())) {
      try { run(events); } catch (error) {
        // Values in an assertion can include a fresh route id on every run.
        const site = err => err.stack.split('\n').find(line => line.includes('gateway-rules.test.js:'));
        const fails = list => {
          try { run(list); return false; } catch (other) { return site(other) === site(error) && other.code === error.code; }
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
  assert.notEqual(send({ newest: '2026-12-02', digest: 'd4'.repeat(32) }), 'Recommend', 'older checks may be in it');
  assert.equal(send({ newest: '2026-12-02', oldest: '2026-12-02', digest: 'd4'.repeat(32) }), 'Recommend');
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
  assert.equal(m.apply('promote'), false, 'nothing says that these are new');
  m.apply('day');
  m.gate.supply(report(150, 150, { newest: '2026-12-02', oldest: '2026-12-02', digest: 'e5'.repeat(32) }));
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
    m.restart(({ journal, cards }) => {
      if (!change) {
        for (const entry of journal) if (entry.item) delete entry.item.prices;
        delete cards[0].prices;
      }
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

const extended = () => [
  ['good', 'promote', 'full', 'grade', 'repair', 'restart'],
  ['good', 'promote', 'other', 'restart', 'hold'], ['override', 'good', 'grade'],
  ['refused', 'correct', 'promote', 'settings', 'again'], ['copies', 'promote', 'jump', 'return'],
  ...sequences('settings drop id other task grade hold refused correct jump return full repair')
];

rule('6. the log rebuilds the decisions and routes and a full disk stops traffic', events => {
  const m = machine();
  const view = () => JSON.parse(JSON.stringify({ decisions: m.gate.decisions(),
    routes: m.gate.list().map(({ note, ...route }) => route) }));
  let full = false;
  for (const event of events) {
    if (event === 'full') full = true;
    if (full && ['restart', 'settings', 'drop', 'id'].includes(event)) continue;
    if (event === 'repair') full = false;
    m.apply(event);
    if (full) { assert.equal(m.live(), false); continue; }
    const before = view();
    m.restart();
    assert.deepEqual(view(), before);
  }
}, extended);

rule('7. traffic has checks of this identity or a reason for this switch', events => {
  const m = machine();
  let pilot = false, times = [];
  for (const event of events) {
    const accepted = m.apply(event);
    if (accepted && event === 'override') pilot = true;
    if (['id', 'settings', 'drop', 'model', 'critical', 'grade'].includes(event) || (event === 'clear' && accepted)) {
      pilot = false;
      times = [];
    }
    if (accepted && ['copies', 'pass', 'fail', 'good', 'more', 'newer', 'correct'].includes(event)) times.push(m.time);
    if (m.live() && !pilot) {
      // The clock can go back behind the newest checks. Older ones may still carry the switch.
      assert.ok(times.some(time => m.time >= time && m.time - time < policy.evidenceDays * day));
      assert.equal(m.status(), 'Recommend');
    }
    if (!m.gate.find(place.task, place.current)) pilot = false;
  }
}, extended);

rule('8. another candidate or task cannot end a healthy switch', events => {
  const m = machine();
  m.gate.promote({ ...place, evidence: report(45) });
  for (const event of events) {
    m.apply(event);
    assert.equal(m.live(), true);
  }
}, () => extended().map(events => events.map((event, i) => ['other', 'task', 'restart', 'ok'][(event.length + i) % 4])));

test('a full disk never makes the choice of a model or the status fail', () => {
  const m = machine();
  for (const event of ['good', 'promote', 'price', 'full', 'price']) m.apply(event);
  assert.equal(m.live(), false);
  assert.equal(m.gate.decisions()[0].status, 'Cost unknown');
  m.apply('repair');
  assert.equal(m.live(), false, 'the new price is still unknown');
});

test('a hold can reject or block, and cannot approve or be lifted by a repeat', () => {
  const m = machine();
  m.apply('refused');
  m.apply('correct');
  assert.equal(m.status(), 'Recommend');
  m.apply('promote');
  m.apply('hold');
  m.restart();
  assert.equal(m.live(), false);
  assert.equal(m.gate.decisions()[0].hold, 'Recent failures');
  assert.notEqual(m.gate.supply(report(200)).status, 'Recommend');
  assert.throws(() => m.gate.supply(report(300, 300, { hold: 'x'.repeat(201) })), /hold/);
  assert.equal(m.gate.supply(report(300, 299, { hold: 'Check', critical: 1 })).status, 'Critical failure');
  assert.deepEqual(m.log.filter(e => e.report).map(e => e.action), ['decline', 'evidence', 'evidence', 'decline', 'critical']);
});

test('a corrupt complete line stops replay and only the incomplete tail is ignored', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-')), file = path.join(dir, 'rollouts.jsonl');
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const line = JSON.stringify({ action: 'resume', format: 1 }) + '\n';
  fs.writeFileSync(file, line + '{"half');
  assert.doesNotThrow(() => readLog(file));
  fs.appendFileSync(file, '\n' + line);
  assert.throws(() => readLog(file), /rollouts.jsonl.*line 2/);
});

// Take the files exactly as a crash left them, before close() flushes the counters.
test('lost, old and temporarily unwritable files cannot grant permission or stop unrelated traffic', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-crash-')), file = name => path.join(dir, name);
  let version = 'first', number = 0, gateway, base;
  const provider = await mockProvider(({ model }) => ({ text: 'ok', version: model === 'tiny' ? version : model }));
  const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) };
  const model = { provider: 'p', price: { input: 1, output: 1 } };
  const config = configure({ port: 0, dataDir: dir, providers: { p: { url: provider.url, keyEnv: 'PROVIDER' } },
    models: { large: model, small: { ...model, settings: { reasoning_effort: 'private setting' } }, tiny: model },
    rollout: { ...settings, recheck: 0 }, shadow: { sample: 1, candidates: { large: ['tiny'] } } }, { PROVIDER: 'private key' });
  t.after(async () => { await gateway?.close(); provider.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  async function open() {
    gateway = createGateway(config, secrets, { now: () => start, random: () => 0 });
    base = 'http://127.0.0.1:' + await gateway.listen();
  }
  const call = async (url, body, task) => {
    const reply = await fetch(base + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { authorization: 'Bearer ' + (task ? secrets.client : secrets.admin), 'content-type': 'application/json',
        ...(task && { 'x-infermizer-task': task, 'x-infermizer-employee': 'A', 'x-infermizer-team': 'S' }) } });
    const result = await reply.json();
    await gateway.settled();
    return task ? reply.headers.get('x-infermizer-model') : result;
  };
  const ask = task => call('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: word(number++) }] }, task);
  const status = () => call('/api/status');
  const snapshot = () => new Map(fs.readdirSync(dir).map(name => [name, fs.readFileSync(file(name))]));
  const restore = files => {
    for (const name of fs.readdirSync(dir)) fs.rmSync(file(name), { recursive: true });
    for (const [name, data] of files) fs.writeFileSync(file(name), data);
  };
  const legacy = JSON.stringify({ evidence: [report(90, 89, { critical: 1, candidate: 'tiny' })] });
  fs.writeFileSync(file('routes.json'), legacy);
  await open();
  assert.equal((await status()).decisions[0].status, 'Critical failure');
  await call('/api/promote', { ...place, evidence: report(100) });
  await ask('Other');
  await gateway.close();
  const old = snapshot();
  version = 'second';
  await open();
  await ask('Other');
  const crash = snapshot(), spent = (await status()).budget.spentMicros;
  await gateway.close();
  const saved = snapshot();
  assert.equal(saved.get('routes.json').toString(), legacy);
  assert.doesNotMatch([...saved.values()].join(''), /private setting|private key/);
  assert.equal(saved.get('rollouts.jsonl').toString().split('"action":"import"').length, 2);
  const files = ['routes.json', 'alerts.json', 'budget.json', 'versions.json', 'scorecards.json', 'costs.json'];
  // Shuffle single faults so each failing case names just one file and one operation.
  let value = 0x31beef;
  const cases = files.flatMap(name => ['lost', 'old'].map(op => ({ op, name }))).concat({ op: 'crash' });
  while (cases.length) {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    const [{ op, name }] = cases.splice(value % cases.length, 1);
    const disk = new Map(op === 'crash' ? crash : saved);
    if (op === 'lost') disk.delete(name);
    if (op === 'old') disk.set(name, old.get(name));
    restore(disk);
    try {
      await open();
      const result = await status();
      assert.equal(result.budget.spentMicros, spent);
      assert.equal(result.decisions.find(row => row.task === place.task && row.candidate === 'tiny').status, 'Critical failure');
      assert.equal(await ask(place.task), 'small');
      assert.equal((await call('/api/evidence', report(900, 900, { candidate: 'tiny', task: 'Other', version: 'first' }))).status.includes('version'), true);
      // The log holds the facts of the last comparisons, so a lost or old card is brought up to date.
      assert.deepEqual((await call('/api/scorecards')).scorecards.map(card => [card.candidate, card.pairs]), [['tiny', 1]]);
      if (name === 'costs.json') assert.equal(result.costs.length, 0);
      await gateway.close();
    } catch (error) { assert.fail('Seed 0x31beef, smallest case ' + JSON.stringify([op, name]) + '\n' + error.stack); }
  }
  restore(saved);
  await open();
  const log = file('rollouts.jsonl');
  fs.renameSync(log, file('kept'));
  fs.mkdirSync(log);
  assert.equal(await ask(place.task), 'large');
  assert.equal((await status()).logWritable, false);
  assert.ok((await call('/api/alerts')).alerts.some(a => a.open && a.kind === 'cannot write'));
  fs.rmdirSync(log);
  fs.renameSync(file('kept'), log);
  assert.equal(await ask(place.task), 'small');
  fs.mkdirSync(file('scorecards.json.tmp'));
  await ask('Other');
  await gateway.close();
  fs.rmdirSync(file('scorecards.json.tmp'));
  await open();
  assert.equal(await ask(place.task), 'small');
  assert.notEqual((await status()).decisions.find(item => item.task === 'Other').status, 'Recommend');
});

test('only counted fingerprints are spent, including when a digest is sent with edited totals', () => {
  const m = machine(), digest = 'ab'.repeat(32);
  m.gate.supply(report(100, 100, { digest }));
  assert.notEqual(m.gate.supply(report(150, 150, { digest })).status, 'Recommend');
  m.restart();
  assert.equal(m.gate.supply(report(150)).status, 'Recommend');
});

test('a repeat cannot extend copied checks, while new checks keep the whole history', () => {
  const m = machine(), add = i => m.cards.add(asked(String(i), 'A', word(i)));
  for (let i = 0; i < 60; i++) add(i);
  for (let i = 0; i < 29; i++) m.apply('day');
  add(60);
  for (let i = 0; i < 29; i++) m.apply('day');
  assert.equal(m.status(), 'Recommend');
  assert.equal(m.cards.list()[0].pairs, 61);
  add(60);
  m.apply('day');
  assert.match(m.status(), /expired/i);
  m.restart();
  assert.equal(m.apply('promote'), false);
});

test('a restored clock uses the last applicable reset and refuses the day of that reset', () => {
  const m = machine();
  for (const event of ['good', 'model', 'more', 'jump']) m.apply(event);
  assert.match(m.status(), /expired/i);
  for (const event of ['return', 'day', 'restart']) m.apply(event);
  assert.match(m.gate.supply(report(200, 200, { newest: '2026-12-01' })).status, /reset/);
  assert.equal(m.gate.supply(report(200, 200, { newest: '2026-12-02' })).status, 'Recommend');
});

test('old good checks with one new one approve nothing after an automatic rollback', () => {
  const back = () => { const m = machine(); assert.equal(m.gate.supply(report(100, 100, { newest: '2026-12-01', oldest: '2026-12-01', digest: 'a1'.repeat(32) })).status, 'Recommend'); m.apply('promote'); m.apply('error'); m.apply('error'); assert.equal(m.live(), false); m.apply('day'); return m; };
  const mixed = { newest: '2026-12-02', digest: 'b2'.repeat(32) };
  for (const more of [{ ...mixed, oldest: '2026-12-01' }, mixed, {}, { digest: 'c3'.repeat(32) }]) {
    const m = back(), found = m.gate.supply(report(101, 101, more));
    assert.match(found.status, /predate the last reset/, JSON.stringify(more));
    assert.equal(found.after, '2026-12-01');
    m.restart();
    assert.equal(m.apply('promote'), false);
    assert.equal(m.live(), false);
  }
  // New checks alone count, and a mixed report with bad news still counts as bad news.
  const m = back();
  assert.equal(m.gate.supply(report(110, 110, { ...mixed, oldest: '2026-12-02' })).status, 'Recommend');
  assert.match(back().gate.supply(report(150, 60, { ...mixed, oldest: '2026-12-01' })).status, /Below quality target/);
  assert.equal(back().gate.supply(report(101, 100, { ...mixed, oldest: '2026-12-01', critical: 1 })).status, 'Critical failure');
  assert.throws(() => back().gate.supply(report(101, 101, { ...mixed, oldest: '2026-12-03' })), /oldest/);
  assert.throws(() => back().gate.supply(report(101, 101, { ...mixed, oldest: 'yesterday' })), /oldest/);
});

test('an older log with a proven failure asks for newer checks too', () => {
  const m = machine();
  m.gate.supply(report(100, 20, { newest: '2026-12-01', digest: 'a1'.repeat(32) }));
  for (const entry of m.log) if (entry.item) delete entry.item.ended;
  m.restart();
  m.apply('day');
  for (const more of [{ newest: '2026-12-02', digest: 'b2'.repeat(32) }, { newest: '2026-12-02', oldest: '2026-12-01', digest: 'c3'.repeat(32) }, {}]) assert.match(m.gate.supply(report(301, 301, more)).status, /predate/, JSON.stringify(more));
  assert.equal(m.gate.supply(report(301, 301, { newest: '2026-12-02', oldest: '2026-12-02', digest: 'd4'.repeat(32) })).status, 'Recommend');
});
test('the status names the day after which checks count, so that a sender need not send old ones', () => {
  const m = machine();
  assert.equal(m.gate.supply(report(100, 20, { newest: '2026-12-01', digest: 'a1'.repeat(32) })).status, 'Below quality target');
  m.apply('day');
  assert.equal(m.gate.decisions()[0].after, '2026-12-01');
});
