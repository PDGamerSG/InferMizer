'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { study, states } = require('./weekly');
const { perWeek, watch } = require('../src/watch');
const { policy, decide } = require('../src/engine');

test('the numbers in the weekly message come from this simulation', () => {
  const find = count => study({ perWeek: count, after: 0.85, length: 4, runs: 1500 }).hold;
  assert.equal(perWeek, 25);
  const enough = find(25), few = find(10);
  assert.ok(enough > 0.87 && enough < 0.94, enough);
  assert.ok(few > 0.11 && few < 0.18, few);
});

let question = 0;
// 100 answers before the switch on 1 December, then one table for each week: [date, answers, bad].
const after = (weeks, { base = 100, version, versions = [], old = [], ...more } = {}) => {
  const answers = Array.from({ length: base }, () => ({ date: '2026-11-30', batch: 1, kind: 'good', question: 'q' + ++question }));
  weeks.forEach(([date, n, bad = 0], i) => { for (let k = 0; k < n; k++) answers.push({ date, batch: i + 2, kind: k < bad ? 'rejected' : 'good', question: old.includes(i) ? answers[0].question : 'q' + ++question }); });
  const days = [...new Set(answers.map(one => one.date))].sort(), checkDays = days.map(date => { const part = answers.filter(one => one.date === date); return { date, checked: part.length, passed: part.filter(one => one.kind === 'good').length }; });
  const checked = answers.length, passed = answers.filter(one => one.kind === 'good').length;
  const row = { task: 'T', current: 'Large', candidate: 'Small', cost: 1000000, candidateCost: 100000, requests: 1000, checked, passed, critical: 0, checkDays, version: versions.at(-1) ?? version };
  return { item: { ...row, ...decide(row, policy) }, answers, switched: { date: '2026-12-01', batch: 1, version }, ...more };
};
test('the loud words are rare for a very good model and come early in a real fall', () => {
  const good = states({ from: 0.97, to: 0.97, runs: 400 }), fall = states({ from: 0.95, to: 0.85, runs: 400 });
  assert.ok(good.closer < 0.1 && good.back < 0.02 && good.less > 0.1, JSON.stringify(good));
  assert.ok(fall.closer > 0.9 && fall.first > 0.97, JSON.stringify(fall));
});
test('a quiet week, a due week and missed weeks read differently', () => {
  const first = watch({ ...after([]), today: '2026-12-02' });
  assert.deepEqual([first.state, first.title], ['read', 'Read 25 more answers by 2026-12-08']);
  assert.equal(watch({ ...after([['2026-12-03', 25]]), today: '2026-12-04' }).state, 'done');
  assert.match(watch({ ...after([['2026-12-03', 24]]), today: '2026-12-04' }).title, /^Read 1 more answer by/);
  assert.match(watch({ ...after([['2026-12-03', 10]]), today: '2026-12-10' }).text, /1 of the 1 week before had fewer than 25/);
  assert.match(watch({ ...after([]), today: '2027-01-28' }).text, /8 of the 8 weeks before had fewer than 25/);
});
test('a fall says to go back, whatever was read this week', () => {
  const found = watch({ ...after([['2026-12-03', 25, 5], ['2026-12-10', 25, 5], ['2026-12-17', 25, 4], ['2026-12-24', 25, 4]]), today: '2026-12-25' });
  assert.deepEqual([found.state, found.title], ['back', 'Go back to Large']);
  assert.match(found.text, /18 of the newest 100/);
});
test('nothing is done when the yes no longer holds, and the bad answers are named', () => {
  const found = watch({ ...after([['2026-12-03', 25, 9]], { base: 60 }), today: '2026-12-04' });
  assert.deepEqual([found.state, found.title], ['closer', 'Look closer']);
  assert.match(found.text, /9 of the newest 25 answers were bad/);
  const less = watch({ ...after([['2026-12-03', 25, 2]], { base: 45 }), today: '2026-12-04' });
  assert.equal(less.state, 'less');
  assert.match(less.text, /2 of the 25 answers since the switch were bad\. Your goal allows 10 of 100, so the switch may go on\. It is less certain.*[0-9]+ more good answers in a row/);
  assert.doesNotMatch(less.title + less.text, /still holds|done/);
  const hidden = watch({ ...after([['2026-12-03', 25, 0], ['2026-12-10', 25, 3], ['2026-12-17', 25, 3]], { base: 400 }), today: '2026-12-18' });
  assert.equal(hidden.state, 'closer', 'also when all checks together still say yes');
  assert.match(watch({ ...after([['2026-12-03', 25, 1]]), today: '2026-12-04' }).text, /1 of the 25 answers since the switch was bad/);
});
test('a yes belongs to one version', () => {
  const found = watch({ ...after([['2026-12-03', 25]], { version: 'v1', versions: ['v2'] }), today: '2026-12-04' });
  assert.equal(found.state, 'back');
  assert.match(found.text, /version v2.*The approval was for version v1/);
});
test('a wrong date hides nothing, and copies of an old question fill no week', () => {
  const early = watch({ ...after([['2026-11-20', 25, 4]]), today: '2026-12-04' });
  assert.match(early.text, /4 of the newest 25 answers were bad/);
  assert.notEqual(early.state, 'done');
  assert.notEqual(watch({ ...after([['2027-03-01', 25]]), today: '2026-12-04' }).state, 'done', 'a future date');
  assert.equal(watch({ ...after([['2026-12-03', 25]], { old: [0] }), today: '2026-12-04' }).title, 'Read 25 more answers by 2026-12-08');
  // Answers from before the switch that carry a later date, for example in another time zone.
  const zone = after([]);
  for (const one of zone.answers) one.date = '2026-12-02';
  assert.equal(watch({ ...zone, today: '2026-12-02' }).title, 'Read 25 more answers by 2026-12-08');
});

// How bad a message is. A cost or another version also sends the requests back.
const weight = { done: 0, read: 0, less: 0, closer: 1, cost: 2, back: 2 };
test('A. one more bad answer never gives a milder message', () => {
  const said = weeks => watch({ ...after(weeks), today: '2026-12-25' });
  const before = said([['2026-12-03', 25, 8], ['2026-12-10', 25, 0], ['2026-12-17', 24, 0]]), later = said([['2026-12-03', 25, 8], ['2026-12-10', 25, 0], ['2026-12-17', 25, 1]]);
  assert.deepEqual([before.state, later.state], ['closer', 'closer']);
  // The message says how it ends, and it ends exactly then.
  const more = Number(later.text.match(/after (\d+) more good answers? in a row/)[1]), end = n => said([['2026-12-03', 25, 8], ['2026-12-10', 25, 0], ['2026-12-17', 25, 1], ['2026-12-24', n, 0]]).state;
  assert.deepEqual([end(more - 1), end(more) === 'closer'], ['closer', false]);
});
test('A. the same for any tables, with copies: a good answer turned bad, or a bad one added', () => {
  const { random } = require('./repeats'), next = random(77), int = n => Math.floor(next() * n), seen = {};
  const build = answers => {
    const groups = new Map();
    // As in the checks file: copies of a question count once, with their average.
    for (const one of answers) { if (!groups.has(one.question)) groups.set(one.question, []); groups.get(one.question).push(one); }
    const days = new Map();
    for (const list of groups.values()) { const date = list.at(-1).date, day = days.get(date) ?? { date, checked: 0, passed: 0 }; day.checked++; day.passed += list.every(one => one.kind === 'good') ? 1 : 0; days.set(date, day); }
    const checkDays = [...days.values()].sort((a, b) => a.date < b.date ? -1 : 1), sum = name => checkDays.reduce((n, day) => n + day[name], 0);
    const row = { task: 'T', current: 'Large', candidate: 'Small', cost: 1000000, candidateCost: 100000, requests: 1000, checked: sum('checked'), passed: sum('passed'), critical: 0, checkDays };
    return watch({ item: { ...row, ...decide(row, policy) }, answers, switched: { date: '2026-12-01', batch: 1 }, today: '2027-01-30' });
  };
  for (let run = 0; run < 3000; run++) {
    const answers = Array.from({ length: 50 + int(150) }, (_, i) => ({ date: '2026-11-30', batch: 1, kind: next() < 0.03 ? 'rejected' : 'good', question: 'a' + i })), tables = 1 + int(6), risk = [0.02, 0.08, 0.12, 0.3][int(4)];
    for (let t = 0; t < tables; t++) for (let i = 0, n = 1 + int(60); i < n; i++) answers.push({ date: '2026-12-' + String(2 + t * 5).padStart(2, '0'), batch: t + 2, kind: next() < risk ? 'rejected' : 'good', question: next() < 0.15 ? answers[int(answers.length)].question : 't' + t + '-' + i });
    const base = build(answers), fresh = answers.filter(one => one.batch > 1 && one.kind === 'good');
    seen[base.state] = (seen[base.state] ?? 0) + 1;
    if (fresh.length) {
      const turned = fresh[int(fresh.length)], worse = build(answers.map(one => one === turned ? { ...one, kind: 'rejected' } : one));
      assert.ok(weight[worse.state] >= weight[base.state], 'run ' + run + ': ' + base.state + ' became ' + worse.state + '\n' + base.text + '\n' + worse.text);
    }
    const added = build([...answers, { ...answers.at(-1), kind: 'rejected', question: 'new' }]);
    assert.ok(weight[added.state] >= weight[base.state], 'run ' + run + ', added: ' + base.state + ' became ' + added.state + '\n' + base.text + '\n' + added.text);
  }
  assert.ok(seen.closer > 200 && seen.back > 200 && (seen.done ?? 0) + (seen.read ?? 0) + (seen.less ?? 0) > 200, JSON.stringify(seen));
});
test('B. copies of a question do not thin out the bad answers', () => {
  const weeks = [['2026-12-03', 25, 5], ['2026-12-04', 30, 0]];
  assert.equal(watch({ ...after(weeks.slice(0, 1)), today: '2026-12-05' }).state, 'closer');
  const found = watch({ ...after(weeks, { old: [1] }), today: '2026-12-05' });
  assert.equal(found.state, 'closer');
  assert.match(found.text, /5 of the newest 25 answers were bad/);
  // A bad copy is still a bad answer.
  assert.equal(watch({ ...after([['2026-12-03', 25, 2], ['2026-12-04', 3, 3]], { old: [1] }), today: '2026-12-05' }).text.match(/^\d+ of the newest \d+/)?.[0], '3 of the newest 26');
});
test('C. a smaller model that costs more is no reason to go on', () => {
  const data = after([['2026-12-03', 25]]), row = { ...data.item, cost: 40000000, candidateCost: 50000000 };
  const found = watch({ ...data, item: { ...row, ...decide(row, policy) }, today: '2026-12-04' });
  assert.deepEqual([found.state, found.title], ['cost', 'Go back to Large, or correct the costs']);
  assert.match(found.text, /\$50(\.00)? instead of \$40/);
  assert.doesNotMatch(found.text, /few answers|may go on/);
});
test('a way back can be chance, and the message says so with a measured number', () => {
  const { back } = states({ from: 0.95, weeks: 26, runs: 600 });
  assert.ok(back > 0.12 && back < 0.22, back);
  const fall = after([['2026-12-03', 25, 3], ['2026-12-10', 25, 3], ['2026-12-17', 25, 3], ['2026-12-24', 25, 3]]);
  assert.match(watch({ ...fall, today: '2026-12-25' }).text, /by chance in about one of six half years\. Read a new sample and decide again/);
  const row = { ...fall.item, critical: 1 }, serious = watch({ ...fall, item: { ...row, ...decide(row, policy) }, today: '2026-12-25' });
  assert.equal(serious.state, 'back');
  assert.doesNotMatch(serious.text, /chance|verdict/);
});
test('a cost never leaves a mark, and bad quality behind a wrong cost is still a way back', () => {
  const data = after([['2026-12-03', 25, 2]], { base: 60 }), at = (candidateCost, more = {}) => { const row = { ...data.item, cost: 40000000, candidateCost, ...more }; return watch({ ...data, item: { ...row, ...decide(row, policy) }, today: '2026-12-04' }).state; };
  assert.equal(at(39500000), 'cost', 'typed wrong: the retries would use up the saving');
  assert.notEqual(at(5000000), 'back');
  assert.equal(at(39500000, { passed: 40 }), 'back');
});
test('answers from the old table that were read after the switch are news too', () => {
  const data = after([], { base: 60 });
  for (let i = 0; i < 9; i++) data.answers.push({ date: '2026-11-30', batch: 1, late: true, kind: 'rejected', question: 'late' + i });
  assert.equal(watch({ ...data, today: '2026-12-02' }).state, 'closer');
  assert.match(watch({ ...data, today: '2026-12-02' }).text, /9 of the newest 9 answers were bad/);
});
test('the word chance appears only near the limit, and a clear fall says that it is none', () => {
  const said = (checked, bad) => { const data = after([['2026-12-03', checked, bad]], { base: 300 }), row = data.item; return watch({ ...data, item: { ...row, hold: { checked, bad, allowed: Math.floor(checked / 10) } }, today: '2026-12-04' }); };
  // A steady 95% model reaches 13 of 100 in about 1.5 of 1,000 looks, and 14 of 100 in 0.5.
  for (const [checked, bad] of [[100, 11], [100, 13]]) { const { state, text } = said(checked, bad); assert.equal(state, 'back'); assert.match(text, /safe step, not a verdict/); assert.doesNotMatch(text, /hardly chance/); }
  for (const [checked, bad] of [[100, 14], [25, 13], [25, 25], [60, 60], [400, 60]]) { const { state, text } = said(checked, bad); assert.equal(state, 'back'); assert.doesNotMatch(text, /verdict|by chance/); assert.match(text, /This is hardly chance/, checked + '/' + bad); }
});
test('the softer rule for weaker counts notices a fall weeks later, so the gateway keeps the strict one', () => {
  const { compare } = require('./weaker'), fall = compare({ to: 0.88, weeks: 12, runs: 400 }), steady = compare({ to: 0.95, weeks: 4, runs: 400 });
  assert.ok(fall.today.middle <= 2 && fall.pause.middle >= 3, JSON.stringify(fall));
  assert.ok(steady.today.four > 0.4 && steady.pause.four < 0.05, JSON.stringify(steady));
});
