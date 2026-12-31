'use strict';

// A statement says "the page says no, because …" or "yes". It has no counts. It can stop a switch and never start one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { routes, Refused } = require('../gateway/routes');
const { scorecards } = require('../gateway/scorecards');
const { configure, identity } = require('../gateway/config');
const { state, readLog } = require('../gateway/log');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'say-log-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const { random } = require('../evaluation/repeats');

const place = { task: 'Triage', current: 'large', candidate: 'small' }, day = 86400000;
const policy = { minimum: 40, threshold: 0.9, copies: 'one', evidenceDays: 30 }, settings = { steps: [0.5, 1], requests: 2, errorRate: 0, latencyRatio: 0, stepSeconds: 0, split: 'random' };
const at = n => new Date(Date.parse('2026-12-01T10:00:00.000Z') + n * 60000).toISOString();

// Only the log survives a restart.
function machine() {
  let gate, cards, time = Date.parse(at(600)), full = false, version = 'v1', number = 0;
  const config = configure({ providers: { p: { url: 'https://example.org' } }, models: { tiny: { provider: 'p', price: { input: 1, output: 1 } }, large: { provider: 'p', price: { input: 10, output: 20 } }, small: { provider: 'p', price: { input: 1, output: 2 } } } }).models, log = [], told = [];
  const targets = (a, b) => [a, b].map(name => identity(config.get(name), name === 'small' ? version : undefined).target).join('\n');
  function restart() {
    gate?.retry();
    // As the gateway does it: numbered lines in a file, read by the same reader.
    const file = path.join(folder, 'log.jsonl');
    fs.writeFileSync(file, log.map((entry, i) => JSON.stringify({ n: i + 1, ...entry }) + '\n').join(''));
    const journal = log.length ? readLog(file) : state();
    cards = scorecards(structuredClone(cards?.save() ?? []), policy, targets, () => {}, (where, totals, facts) => gate.copy(where, totals, facts));
    gate = routes({ journal, cards, settings, policy, targets, now: () => time, random: () => 0, currentVersion: () => true, ended: entry => told.push(['traffic back', entry.reason]), checked: () => told.push(['quality']), log(entry) { if (full) throw new Error('Disk full'); log.push(structuredClone(entry)); } });
    gate.check(config);
  }
  restart();
  const refused = work => { try { work(); return ''; } catch (error) { if (!(error instanceof Refused)) throw error; return error.message; } };
  const counts = (more = {}) => { const date = new Date(time).toISOString().slice(0, 10); number++; return gate.supply({ ...place, checked: 200 + number, passed: 200 + number, critical: 0, cost: 1000, candidateCost: 100, newest: date, oldest: date, digest: number.toString(16).padStart(64, '0'), ...more }); };
  // A copy of a request that both models answered. The gateway compares it by itself.
  const copy = pass => { const pair = { task: place.task, currentModel: place.current, candidateModel: place.candidate, employee: 'A', date: new Date(time).toISOString().slice(0, 10), id: 'c' + ++number, current: { text: 'ok', costMicros: 100 }, candidate: { text: 'ok', costMicros: 10, ...(!pass && { error: 'Failed' }) } }; cards.add(pair); gate.compared(pair); };
  const report = (checked, passed, name, more = {}) => gate.supply({ ...more, ...place, checked, passed, critical: 0, cost: 1000, candidateCost: 100, newest: new Date(time).toISOString().slice(0, 10), oldest: new Date(time).toISOString().slice(0, 10), digest: name.toString(16).padStart(64, '0') });
  const other = (checked, passed) => gate.supply({ ...place, candidate: 'tiny', checked, passed, critical: 0, cost: 1000, candidateCost: 100 });
  const work = () => { for (let i = 0; i < 12; i++) { const choice = gate.pick(place, 'large'); if (choice) gate.record(choice, 'candidate', { ok: true, milliseconds: 1 }); } };
  return { told, work, other, copy, report, restart, counts, log, say: more => gate.state({ ...place, writer: 'First decision', says: 'no', reason: 'The usage file and the checks disagree.', made: at(0), ...more }),
    refusedSay(more) { return refused(() => this.say(more)); }, promote: more => refused(() => gate.promote({ ...place, ...more })), clear: more => refused(() => gate.clear({ ...place, reason: 'Checked by hand', ...more })), clearing: more => gate.clear({ ...place, reason: 'Checked by hand', ...more }),
    stop: () => refused(() => gate.rollback(place)), model: () => { version += 'x'; gate.forget('small'); }, price: () => { config.get('small').price.output++; }, wait: n => { time += n * day; }, disk: value => { full = value; if (!value) gate.retry(); },
    fail: () => { for (let i = 0; i < 40; i++) { const choice = gate.pick(place, 'large'); if (choice) gate.record(choice, 'candidate', { ok: false, milliseconds: 1 }); } },
    live: () => Boolean(gate.pick(place, 'large')?.candidate), status: () => gate.status(place), seen: () => gate.decisions().find(item => item.candidate === 'small') };
}
const running = () => { const m = machine(); assert.equal(m.counts().status, 'Recommend'); assert.equal(m.promote(), ''); assert.equal(m.live(), true); return m; };

test('a no stops a running switch at once and says why', () => {
  const m = running(), reply = m.say();
  assert.equal(reply.status, 'Stopped by a statement');
  assert.equal(m.live(), false);
  assert.match(m.promote(), /stopped by a statement.*First decision: The usage file and the checks disagree/i);
  assert.match(m.log.at(-2).reason ?? m.log.at(-1).reason, /disagree/);
  assert.deepEqual([m.seen().statement.writer, m.seen().statement.reason], ['First decision', 'The usage file and the checks disagree.']);
});
test('a newer yes of the same writer lifts it, keeps the counts and starts nothing', () => {
  const m = running();
  m.say();
  assert.equal(m.say({ says: 'yes', reason: undefined, made: at(1) }).status, 'Recommend');
  assert.equal(m.live(), false);
  assert.equal(m.promote(), '');
  const n = machine();
  assert.notEqual(n.say({ says: 'yes', reason: undefined }).status, 'Recommend');
  assert.match(n.promote(), /Not enough evidence/);
});
test('the export time decides, not the order of sending, and in a tie the no wins', () => {
  const list = [{ made: at(0) }, { says: 'yes', reason: undefined, made: at(1) }, { made: at(2), reason: 'Second.' }, { says: 'yes', reason: undefined, made: at(2) }];
  for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [2, 3, 0, 1], [1, 3, 2, 0]]) {
    const m = machine();
    m.counts();
    for (const i of order) m.say(list[i]);
    assert.equal(m.status(), 'Stopped by a statement', order.join());
    assert.equal(m.seen().statement.reason, 'Second.');
  }
  const m = machine();
  m.counts();
  m.say({ says: 'yes', reason: undefined, made: at(5) });
  assert.equal(m.say({ made: at(4) }).older, true);
  assert.equal(m.status(), 'Recommend');
});
test('each kind of writer has its own statement', () => {
  const m = machine();
  m.counts();
  m.say();
  m.say({ writer: 'judge', says: 'yes', reason: undefined, made: at(9) });
  assert.equal(m.status(), 'Stopped by a statement');
  m.say({ writer: 'judge', made: at(10), reason: 'One language fails.' });
  m.say({ says: 'yes', reason: undefined, made: at(11) });
  assert.equal(m.status(), 'Stopped by a statement');
  assert.match(m.refusedSay({ writer: 'somebody' }), /writer/);
});
test('restart, rollback, expiry, new counts, a new price and a new version change nothing', () => {
  for (const change of [m => m.restart(), m => m.wait(400), m => m.model(), m => { m.price(); m.restart(); }, m => m.counts(), m => m.counts({ checked: 300, passed: 100 }), m => { m.wait(1); m.counts(); }]) {
    const m = machine();
    m.counts();
    m.say();
    change(m);
    assert.equal(m.status(), 'Stopped by a statement', String(change));
    m.wait(1);
    m.counts();
    assert.match(m.promote(), /statement/);
  }
});
test('a serious mistake needs a person, and a person can lift every no', () => {
  const m = running();
  m.say({ serious: true, reason: 'A wrong amount was sent.' });
  assert.equal(m.status(), 'Critical failure');
  m.say({ says: 'yes', reason: undefined, made: at(3) });
  assert.equal(m.status(), 'Critical failure');
  m.restart();
  assert.equal(m.clear(), '');
  assert.notEqual(m.status(), 'Critical failure');
  const n = machine();
  n.counts();
  n.say();
  assert.match(n.clear(), /First decision: The usage file.*Name the writer/, 'a person must say which no');
  assert.deepEqual(n.clearing({ writer: 'First decision' }).lifted, ['First decision: The usage file and the checks disagree.']);
  assert.equal(n.status(), 'Recommend', 'the counts were never touched');
});
test('a wrong clock, wrong fields and a full disk', () => {
  const m = running();
  assert.match(m.refusedSay({ says: 'yes', reason: undefined, made: at(5000) }), /future/);
  assert.match(m.refusedSay({ reason: ' ' }), /reason/);
  assert.match(m.refusedSay({ says: 'perhaps' }), /yes or no/);
  assert.match(m.refusedSay({ made: 'today' }), /made/);
  assert.equal(m.live(), true);
  // A no from a computer whose clock is ahead counts now, and a later yes can still lift it.
  m.say({ made: at(5000) });
  assert.equal(m.live(), false);
  m.wait(1);
  assert.equal(m.say({ says: 'yes', reason: undefined, made: at(1000) }).status, 'Recommend');
  const n = running();
  n.disk(true);
  assert.equal(n.say().saved, false);
  assert.equal(n.live(), false);
  n.disk(false);
  n.restart();
  assert.equal(n.status(), 'Stopped by a statement');
});
test('another spelling of the task is the same task, and an override covers only what was known', () => {
  const m = machine();
  m.counts();
  m.say({ task: 'triage' });
  assert.equal(m.status(), 'Stopped by a statement');
  assert.equal(m.promote({ override: 'We know the reason' }), '');
  assert.equal(m.live(), true);
  m.say({ made: at(1), reason: 'New.' });
  assert.equal(m.live(), false);
});
test('for any order of events, nothing runs while the newest statement of a writer says no', () => {
  const next = random(41), int = n => Math.floor(next() * n);
  let stopped = 0, free = 0;
  for (let run = 0; run < 1500; run++) {
    const m = machine(), latest = {};
    let minute = 0;
    for (let i = 0; i < 12; i++) {
      const event = int(9);
      if (event < 4) {
        const writer = ['First decision', 'judge'][int(2)], says = int(2) ? 'no' : 'yes', made = int(5) ? ++minute : int(minute + 1);
        m.say({ writer, says, reason: says === 'no' ? 'Invented.' : undefined, made: at(made) });
        const old = latest[writer];
        if (!old || made > old.made || made === old.made && says === 'no') latest[writer] = { made, says };
      } else [() => m.counts(), () => m.promote(), () => m.restart(), () => m.fail(), () => m.wait(1)][event - 4]();
      const no = Object.values(latest).some(one => one.says === 'no');
      if (i === 11) { const before = JSON.stringify([m.status(), m.live(), m.seen()?.statement]); m.restart(); assert.equal(JSON.stringify([m.status(), m.live(), m.seen()?.statement]), before, 'run ' + run + ' after a restart'); }
      if (no) { assert.equal(m.live(), false, 'run ' + run); assert.notEqual(m.promote(), '', 'run ' + run); assert.equal(m.status(), 'Stopped by a statement', 'run ' + run); stopped++; } else { assert.notEqual(m.status(), 'Stopped by a statement', 'run ' + run); free++; }
    }
  }
  assert.ok(stopped > 2000 && free > 2000);
});
test('clearing a serious mistake names what it lifts and leaves every other no', () => {
  const m = running();
  m.say({ serious: true, reason: 'A wrong amount was sent.' });
  m.say({ writer: 'judge', reason: 'One language fails.' });
  const { lifted, still } = m.clearing();
  assert.deepEqual([lifted, still], [['Critical failure', 'First decision: A wrong amount was sent.'], ['judge: One language fails.']]);
  assert.equal(m.status(), 'Stopped by a statement');
  m.restart();
  assert.equal(m.status(), 'Stopped by a statement');
  assert.deepEqual(m.clearing({ writer: 'judge' }).still, []);
  assert.notEqual(m.status(), 'Stopped by a statement');
  assert.match(m.clear({ writer: 'judge' }), /Nothing/);
});
test('a no that nobody lifted counts, also if it was exported before the lifted one', () => {
  const m = machine();
  m.counts();
  m.say({ made: at(5), reason: 'Second.' });
  m.clear({ writer: 'First decision' });
  assert.equal(m.say({ made: at(5), reason: 'Second.' }).older, true);
  assert.equal(m.status(), 'Recommend');
  m.restart();
  assert.equal(m.say({ made: at(5), reason: 'Second.' }).older, true);
  assert.equal(m.say({ made: at(2), reason: 'First.' }).older, undefined);
  assert.equal(m.status(), 'Stopped by a statement');
});
test('a serious no blocks also at the time of a plain one', () => {
  for (const order of [[false, true], [true, false]]) {
    const m = running();
    for (const serious of order) m.say({ serious, reason: serious ? 'A wrong amount.' : 'Totals disagree.' });
    assert.equal(m.status(), 'Critical failure');
    m.restart();
    assert.equal(m.status(), 'Critical failure');
  }
});
test('nothing is written that the reader does not know', () => {
  const { check } = require('../gateway/log');
  assert.throws(() => check({ action: 'invented' }), /unknown/i);
  assert.throws(() => check({ format: 1, action: 'clear', task: 'a', current: 'b', candidate: 'c' }), /./);
  assert.throws(() => check({ format: 1, action: 'statement', task: 'a', current: 'b', candidate: 'c' }), /./);
});
test('while a no stands, bad news about the answers is still worked through', () => {
  // The numbers of a review that found both cases.
  const copies = m => { for (let i = 0; i < 44; i++) m.copy(i >= 15); for (let i = 0; i < 8; i++) m.copy(true); }, less = m => m.report(200, 150, 7);
  for (const [name, bad] of [['failed copies', copies], ['the same report with fewer good ones', less]]) {
    const with_ = machine(), without = machine();
    for (const m of [with_, without]) m.report(200, 200, 7);
    with_.say();
    for (const m of [with_, without]) bad(m);
    with_.say({ says: 'yes', reason: undefined, made: at(1) });
    assert.notEqual(without.promote(), '', name);
    assert.notEqual(with_.promote(), '', name);
    assert.equal(with_.status(), without.status(), name);
  }
});
test('statements only add a stop: whatever a gateway with them allows, one without them allows too', () => {
  const next = random(Number(process.env.SEED ?? 97)), int = n => Math.floor(next() * n);
  let both = 0, stopped = 0;
  for (let run = 0; run < Number(process.env.RUNS ?? 1) * 1500; run++) {
    const with_ = machine(), without = machine(), all = [with_, without];
    let minute = 0, again = false;
    for (let i = 0; i < 14; i++) {
      const event = int(16), amount = 45 + int(250), good = amount - int(3) * int(20), name = 1 + int(6);
      if (event < 3) { const says = int(2) ? 'no' : 'yes', made = at(int(5) ? ++minute : int(minute + 1)); with_.say({ writer: ['First decision', 'judge'][int(2)], says, reason: says === 'no' ? 'Invented.' : undefined, made }); }
      else if (event < 5) for (const m of all) m.report(amount, Math.max(0, good), name);
      else if (event < 7) { const bad = int(12), more = 10 + int(40); for (const m of all) for (let k = 0; k < more; k++) m.copy(k >= bad); }
      // A second start of the stopped switch is a new one. Its bar can then differ from the switch that ran on.
      else if (event < 10) { const ran = without.live(), mine = with_.promote(), theirs = without.promote(); again ||= ran && mine === '' && theirs !== ''; }
      else if (event === 10) for (const m of all) { m.restart(); m.restart(); }
      else if (event === 11) for (const m of all) m.wait(1);
      else if (event === 12) for (const m of all) m.report(amount, amount, name, { hold: 'Read on' });
      else if (event === 13) for (const m of all) m.other(20 + int(40), int(20));
      else if (event === 14) { const mine = with_.promote({ override: 'We know' }), theirs = without.promote({ override: 'We know' }); if (mine !== theirs) break; } // A person decided something else in each.
      // Failed calls can only happen where the switch runs. So they come only if it runs in both.
      else if (with_.live() && without.live()) for (const m of all) m.fail();
      if (with_.status() === 'Recommend') { assert.equal(without.status(), 'Recommend', 'run ' + run + ' step ' + i); both++; } else if (without.status() === 'Recommend') stopped++;
      // The other direction: a statement takes nothing away for good. Evidence and bar stay the same, also after restarts.
      const [mine, theirs] = all.map(m => { const { statement, status, reason, hold, ...rest } = m.seen() ?? {}; return rest.checked ? JSON.stringify(rest) : ''; });
      if (!again) assert.equal(mine, theirs, 'run ' + run + ' step ' + i + ' evidence');
      if (with_.live()) assert.ok(without.live() || without.status() === 'Recommend', 'run ' + run + ' step ' + i);
    }
  }
  assert.ok(both > 500 && stopped > 500, both + ' ' + stopped);
});
test('a serious no that a person lifted stays lifted, also after a newer yes of its writer', () => {
  for (const later of [{ says: 'yes', reason: undefined, made: at(3) }, { made: at(3), reason: 'Plain.' }]) {
    const m = machine(), serious = { serious: true, reason: 'A wrong amount.', made: at(1) };
    m.say(serious);
    m.say(later);
    const { still } = m.clearing();
    assert.equal(still.length, later.says === 'yes' ? 0 : 1, 'the plain no stays');
    if (still.length) m.clearing({ writer: 'First decision' });
    m.wait(1);
    m.counts();
    m.counts();
    assert.equal(m.promote({ override: 'We know' }), '');
    assert.equal(m.say(serious).older, true);
    assert.equal(m.live(), true);
    m.restart();
    assert.equal(m.say(serious).older, true);
    assert.equal(m.live(), true);
    // Another serious no is news.
    m.say({ ...serious, reason: 'Another amount.' });
    assert.equal(m.status(), 'Critical failure');
  }
  // Sent again under an override that covers it, a known serious no changes nothing either.
  const n = machine();
  n.say({ serious: true, reason: 'A wrong amount.' });
  assert.equal(n.promote({ override: 'We know' }), '');
  n.say({ serious: true, reason: 'A wrong amount.' });
  assert.equal(n.live(), true);
});
test('a no that a yes takes back costs a good model nothing', () => {
  // Restarts delete no good copies.
  const m = machine();
  for (let i = 0; i < 60; i++) m.copy(true);
  assert.equal(m.promote(), '');
  m.say();
  m.say({ says: 'yes', reason: undefined, made: at(1) });
  const before = JSON.stringify(m.seen());
  for (let i = 0; i < 3; i++) m.restart();
  assert.equal(JSON.stringify(m.seen()), before);
  assert.equal(m.promote(), '');
  // The bar that the switch had passed stays, also when another candidate is tried in between.
  const n = machine();
  n.report(44, 44, 1);
  assert.equal(n.promote(), '');
  n.say();
  n.other(40, 10);
  n.say({ says: 'yes', reason: undefined, made: at(1) });
  assert.equal(n.status(), 'Recommend');
  assert.equal(n.promote(), '');
});
test('a switch that never carried traffic does not say that traffic went back', () => {
  for (const [name, bad] of [['a bad report', m => m.report(200, 100, 9)], ['an expiry', m => m.wait(40)]]) {
    const m = machine();
    m.report(200, 200, 1);
    m.say();
    assert.match(m.promote(), /statement/);
    bad(m);
    m.status();
    m.seen();
    assert.deepEqual(m.told, [], name);
    for (const entry of m.log.filter(entry => entry.action === 'roll back')) { assert.equal(entry.from, 0, name); assert.match(entry.reason, /^It was not running\. /, name); }
  }
  // A running switch that a no stops tells it once, and not again when its evidence ends later.
  const n = running();
  n.say();
  assert.equal(n.told.length, 1);
  n.report(200, 100, 9);
  n.seen();
  assert.equal(n.told.length, 1);
});
test('copies that fail after a finished switch was stopped raise no alert about its quality', () => {
  const m = running();
  m.work();
  m.told.length = 0;
  for (let i = 0; i < 130; i++) m.copy(i % 9 !== 0);
  const before = m.told.filter(([kind]) => kind === 'quality').length;
  assert.ok(before > 0, 'a finished switch that runs is watched');
  const n = running();
  n.work();
  n.say();
  n.told.length = 0;
  for (let i = 0; i < 130; i++) n.copy(i % 9 !== 0);
  assert.deepEqual(n.told, []);
});
