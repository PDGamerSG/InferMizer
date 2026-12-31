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
