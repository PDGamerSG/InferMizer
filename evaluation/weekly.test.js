'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { study, states } = require('./weekly');
const { perWeek, watch } = require('../src/watch');
const { policy, decide } = require('../src/engine');

test('the numbers in the weekly message come from this simulation', () => {
  assert.equal(perWeek, 25);
  const fall = states({ from: 0.95, to: 0.85, runs: 500, weeks: 12 }), steady = states({ from: 0.95, runs: 800, weeks: 26 });
  assert.equal(fall.middle, 2);
  assert.ok(steady.back > 0.01 && steady.back < 0.055, steady.back);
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
test('a very good model is left alone, and a real fall is seen early', () => {
  const good = states({ from: 0.97, runs: 500 }), fall = states({ from: 0.95, to: 0.85, runs: 500 });
  assert.ok(good.closer < 0.12 && good.back < 0.01 && good.extra < 1, JSON.stringify(good));
  assert.ok(fall.closer > 0.97 && fall.back > 0.9, JSON.stringify(fall));
});
test('a quiet week, a due week and missed weeks read differently', () => {
  const first = watch({ ...after([]), today: '2026-12-02' });
  assert.deepEqual([first.state, first.title], ['read', 'Read 25 more answers by 2026-12-08']);
  assert.equal(watch({ ...after([['2026-12-03', 25]]), today: '2026-12-04' }).state, 'done');
  assert.match(watch({ ...after([['2026-12-03', 24]]), today: '2026-12-04' }).title, /^Read 1 more answer by/);
  assert.match(watch({ ...after([['2026-12-03', 10]]), today: '2026-12-10' }).text, /The week before had fewer than 25/);
  assert.match(watch({ ...after([]), today: '2027-01-28' }).text, /8 of the 8 weeks before had fewer than 25/);
});
test('a fall says to go back, whatever was read this week', () => {
  const found = watch({ ...after([['2026-12-03', 25, 5], ['2026-12-10', 25, 5], ['2026-12-17', 25, 4], ['2026-12-24', 25, 4]]), today: '2026-12-25' });
  assert.deepEqual([found.state, found.title], ['back', 'Go back to Large']);
  assert.match(found.text, /In the earlier tables since the switch, 10 of 50 answers were bad\. That is too many/);
});
test('a doubt asks for more answers now, says how it ends, and has a limit for one week', () => {
  const at = (weeks, today, more) => watch({ ...after(weeks, more), today });
  const doubt = at([['2026-12-03', 25, 5]], '2026-12-04');
  assert.deepEqual([doubt.state, doubt.title], ['closer', 'Read 25 more answers now']);
  assert.match(doubt.text, /5 of the newest 25 answers were bad\. That can be chance or a fall.*20 good answers in a row end the doubt/);
  assert.equal(at([['2026-12-03', 25, 5], ['2026-12-04', 19, 0]], '2026-12-04').state, 'closer');
  assert.equal(at([['2026-12-03', 25, 5], ['2026-12-04', 20, 0]], '2026-12-04').state, 'done');
  assert.match(at([['2026-12-03', 25, 5], ['2026-12-04', 25, 2], ['2026-12-04', 25, 3], ['2026-12-05', 25, 2], ['2026-12-05', 25, 3]], '2026-12-05').title, /Read on next week/);
  assert.equal(at([['2026-12-03', 25, 9]], '2026-12-04', { base: 60 }).state, 'back');
  // Few bad answers are no doubt, also when all checks together prove less than at the yes. The gateway is stricter then.
  const less = at([['2026-12-03', 25, 2]], '2026-12-04', { base: 45 });
  assert.equal(less.state, 'done');
  assert.match(less.text, /2 of the 25 answers since the switch were bad\. The approval still holds\. The gateway is stricter/);
  assert.doesNotMatch(at([['2026-12-03', 25, 1]], '2026-12-04').text, /gateway/);
  assert.match(at([['2026-12-03', 25, 1]], '2026-12-04').text, /1 of the 25 answers since the switch was bad/);
  // A long good time hides nothing.
  assert.equal(at([...Array.from({ length: 9 }, () => ['2026-12-03', 25, 0]), ['2026-12-10', 25, 8]], '2026-12-11').state, 'back');
});
test('a doubt says why now, how many, and what happens if nobody reads', () => {
  const doubt = watch({ ...after([['2026-12-03', 25, 5]]), today: '2026-12-04' });
  assert.equal(doubt.title, 'Read 25 more answers now');
  assert.match(doubt.text, /Read them this week, not next week\. If it is a fall, people get more bad answers each day/);
  assert.match(doubt.text, /If nobody reads them, the doubt stays, and no more requests may move\. If nobody can read within a week, go back to Large/);
  assert.match(doubt.text, /come in groups, for example after one change in the products.*about one of three half years/);
  assert.equal(doubt.parts.join(' '), doubt.text);
});
test('a doubt that nobody followed up says so after seven days, and never looks fine', () => {
  const at = (today, weeks = [['2026-12-03', 25, 5]], more) => watch({ ...after(weeks), today, ...more });
  assert.equal(at('2026-12-09').title, 'Read 25 more answers now');
  for (const today of ['2026-12-10', '2027-03-01']) {
    const old = at(today);
    assert.deepEqual([old.state, old.stands, old.late, old.title], ['closer', 'closer', true, 'Since 2026-12-03 nobody has read the 25 answers asked for']);
    assert.match(old.text, /5 of the newest 25 answers were bad.*Read 25 new answers today\. If nobody can read now, go back to Large/);
    assert.doesNotMatch(old.text, /still holds|may go on/);
  }
  // The newest answer counts. A date after today is wrong and hides no old request.
  assert.equal(at('2026-12-12', [['2026-12-03', 25, 5], ['2026-12-08', 10, 1]]).title, 'Read 25 more answers now');
  assert.equal(at('2026-12-12', [['2026-12-03', 25, 5], ['2027-02-01', 10, 1]]).title, 'Since 2026-12-03 nobody has read the 25 answers asked for');
  // Old answers in a table from today are no request that somebody forgot.
  const data = after([['2026-12-03', 25, 5]]);
  for (const one of data.answers.filter(one => one.batch > 1)) one.opened = '2026-12-20';
  assert.equal(watch({ ...data, today: '2026-12-20' }).title, 'Read 25 more answers now');
  assert.equal(watch({ ...data, today: '2026-12-27' }).late, true);
  // Without a doubt nothing is late.
  assert.equal(at('2026-12-30', [['2026-12-03', 25, 1]]).late, undefined);
});
test('answers that are still unread keep the week open', () => {
  const at = (left, weeks) => watch({ ...after(weeks), today: '2026-12-04', left });
  assert.equal(at(0, [['2026-12-03', 25]]).title, 'Read for this week');
  const five = at(5, [['2026-12-03', 25]]), one = at(1, [['2026-12-03', 25]]);
  assert.deepEqual([five.state, five.title, one.title], ['read', '5 opened answers are still unread', '1 opened answer is still unread']);
  assert.match(five.text, /Read them too\. If you stop early, a fall shows later/);
  assert.match(one.text, /Read it too/);
  assert.match(at(5, [['2026-12-03', 20]]).text, /5 opened answers are still unread\. Start with them/);
  assert.match(at(5, [['2026-12-03', 25, 5]]).text, /5 opened answers are still unread\. Start with them/);
  assert.equal(at(5, [['2026-12-03', 25, 9]]).state, 'back');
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
// A doubt that nobody followed up is worse than a new one.
const weigh = shown => ({ done: 0, read: 0, closer: shown.late ? 1.5 : 1, cost: 2, back: 2 })[shown.state];
test('A. one more bad answer never gives a milder message', () => {
  const said = weeks => watch({ ...after(weeks), today: '2026-12-25' }), first = ['2026-12-03', 25, 5], second = ['2026-12-10', 25, 1];
  const before = said([first, ['2026-12-10', 24, 0]]), later = said([first, second]);
  assert.deepEqual([weigh(before), later.state], [0, 'closer']);
  // The message says how it ends, and it ends exactly then.
  const more = Number(later.text.match(/(\d+) good answers? in a row/)[1]), end = n => said([first, second, ['2026-12-24', n, 0]]).state;
  assert.deepEqual([end(more - 1), end(more) === 'closer'], ['closer', false]);
});
test('A. the same for any tables, with copies: a good answer turned bad, or a bad one added', () => {
  const { random } = require('./repeats'), next = random(77), int = n => Math.floor(next() * n), seen = {};
  const build = (answers, today, left) => {
    const groups = new Map();
    // As in the checks file: copies of a question count once, with their average.
    for (const one of answers) { if (!groups.has(one.question)) groups.set(one.question, []); groups.get(one.question).push(one); }
    const days = new Map();
    for (const list of groups.values()) { const date = list.at(-1).date, day = days.get(date) ?? { date, checked: 0, passed: 0 }; day.checked++; day.passed += list.every(one => one.kind === 'good') ? 1 : 0; days.set(date, day); }
    const checkDays = [...days.values()].sort((a, b) => a.date < b.date ? -1 : 1), sum = name => checkDays.reduce((n, day) => n + day[name], 0);
    const row = { task: 'T', current: 'Large', candidate: 'Small', cost: 1000000, candidateCost: 100000, requests: 1000, checked: sum('checked'), passed: sum('passed'), critical: 0, checkDays };
    return watch({ item: { ...row, ...decide(row, policy) }, answers, switched: { date: '2026-12-01', batch: 1 }, today, left });
  };
  for (let run = 0; run < 3000; run++) {
    const answers = Array.from({ length: 50 + int(150) }, (_, i) => ({ date: '2026-11-30', batch: 1, kind: next() < 0.03 ? 'rejected' : 'good', question: 'a' + i })), tables = 1 + int(6), risk = [0.02, 0.08, 0.12, 0.3][int(4)];
    for (let t = 0; t < tables; t++) for (let i = 0, n = 1 + int(60); i < n; i++) answers.push({ date: '2026-12-' + String(2 + t * 5).padStart(2, '0'), batch: t + 2, kind: next() < risk ? 'rejected' : 'good', question: next() < 0.15 ? answers[int(answers.length)].question : 't' + t + '-' + i });
    // Today is between the day of the newest table and three weeks later, with or without unread answers.
    const today = new Date(Date.UTC(2026, 11, 2 + (tables - 1) * 5 + int(22))).toISOString().slice(0, 10), left = int(2) * int(20);
    const base = build(answers, today, left), fresh = answers.filter(one => one.batch > 1 && one.kind === 'good');
    const name = base.late ? 'late' : base.state;
    seen[name] = (seen[name] ?? 0) + 1;
    if (left) { seen.unread = (seen.unread ?? 0) + 1; assert.notEqual(base.state, 'done', 'run ' + run); }
    if (fresh.length) {
      const turned = fresh[int(fresh.length)], worse = build(answers.map(one => one === turned ? { ...one, kind: 'rejected' } : one), today, left);
      assert.ok(weigh(worse) >= weigh(base), 'run ' + run + ': ' + base.state + ' became ' + worse.state + '\n' + base.text + '\n' + worse.text);
    }
    const added = build([...answers, { ...answers.at(-1), kind: 'rejected', question: 'new' }], today, left);
    assert.ok(weigh(added) >= weigh(base), 'run ' + run + ', added: ' + base.state + ' became ' + added.state + '\n' + base.text + '\n' + added.text);
  }
  assert.ok(seen.closer > 100 && seen.late > 100 && seen.unread > 1000 && seen.back > 200 && (seen.done ?? 0) + (seen.read ?? 0) > 200, JSON.stringify(seen));
});
test('B. copies of a question do not thin out the bad answers', () => {
  const weeks = [['2026-12-03', 25, 5], ['2026-12-04', 30, 0]];
  assert.equal(watch({ ...after(weeks.slice(0, 1)), today: '2026-12-05' }).state, 'closer');
  const found = watch({ ...after(weeks, { old: [1] }), today: '2026-12-05' });
  assert.equal(found.state, 'closer');
  assert.match(found.text, /5 of the newest 25 answers were bad/);
  // A bad copy is still a bad answer.
  assert.equal(watch({ ...after([['2026-12-03', 25, 3], ['2026-12-04', 3, 3]], { old: [1] }), today: '2026-12-05' }).text.match(/^\d+ of the newest \d+/)?.[0], '4 of the newest 26');
  // One bad answer alone is no doubt.
  assert.notEqual(watch({ ...after([['2026-12-03', 1, 1]]), today: '2026-12-05' }).state, 'closer');
});
test('C. a smaller model that costs more is no reason to go on', () => {
  const data = after([['2026-12-03', 25]]), row = { ...data.item, cost: 40000000, candidateCost: 50000000 };
  const found = watch({ ...data, item: { ...row, ...decide(row, policy) }, today: '2026-12-04' });
  assert.deepEqual([found.state, found.title], ['cost', 'Go back to Large, or correct the costs']);
  assert.match(found.text, /\$50(\.00)? instead of \$40/);
  assert.doesNotMatch(found.text, /few answers|may go on/);
});
test('a way back can be chance, and the message says so with a measured number', () => {
  const fall = after([['2026-12-03', 25, 5], ['2026-12-04', 25, 5]]), found = watch({ ...fall, today: '2026-12-05' });
  assert.equal(found.state, 'back');
  assert.match(found.text, /10 of the newest 50 answers were bad.*in about 3 of 100 half years\. Read a new sample and decide again/);
  assert.match(found.text, /Mistakes that come in groups, for example after one change in the products, make this message wrong more often, in about one of three half years/);
  const row = { ...fall.item, critical: 1 }, serious = watch({ ...fall, item: { ...row, ...decide(row, policy) }, today: '2026-12-05' });
  assert.equal(serious.state, 'back');
  assert.doesNotMatch(serious.text, /chance|groups/);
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
  assert.equal(watch({ ...data, today: '2026-12-02' }).state, 'back');
  assert.match(watch({ ...data, today: '2026-12-02' }).text, /9 of the newest 9 answers were bad/);
});
test('the softer rule for weaker counts notices a fall weeks later, so the gateway keeps the strict one', () => {
  const { compare } = require('./weaker'), fall = compare({ to: 0.88, weeks: 12, runs: 400 }), steady = compare({ to: 0.95, weeks: 4, runs: 400 });
  assert.ok(fall.today.middle <= 2 && fall.pause.middle >= 3, JSON.stringify(fall));
  assert.ok(steady.today.four > 0.4 && steady.pause.four < 0.05, JSON.stringify(steady));
});
test('the softer rule for weaker counts notices a fall weeks later, so the gateway keeps the strict one', () => {
  const { compare } = require('./weaker'), fall = compare({ to: 0.88, weeks: 12, runs: 400 }), steady = compare({ to: 0.95, weeks: 4, runs: 400 });
  assert.ok(fall.today.middle <= 2 && fall.pause.middle >= 3, JSON.stringify(fall));
  assert.ok(steady.today.four > 0.4 && steady.pause.four < 0.05, JSON.stringify(steady));
});
