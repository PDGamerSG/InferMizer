'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { study } = require('./weekly');
const { perWeek, watch } = require('../src/watch');
const { policy, decide } = require('../src/engine');

test('the numbers in the weekly message come from this simulation', () => {
  const find = count => study({ perWeek: count, after: 0.85, length: 4, runs: 1500 }).hold;
  assert.equal(perWeek, 25);
  const enough = find(25), few = find(10);
  assert.ok(enough > 0.87 && enough < 0.94, enough);
  assert.ok(few > 0.11 && few < 0.18, few);
});

const checks = (weeks, { bad = 0, base = 100 } = {}) => {
  const checkDays = [{ date: '2026-11-30', checked: base, passed: base }, ...weeks.map(([date, n, wrong = bad]) => ({ date, checked: n, passed: n - wrong }))];
  const checked = checkDays.reduce((sum, day) => sum + day.checked, 0), passed = checkDays.reduce((sum, day) => sum + day.passed, 0);
  const row = { task: 'T', current: 'Large', candidate: 'Small', cost: 1000000, candidateCost: 100000, requests: 1000, checked, passed, critical: 0, checkDays };
  return { item: { ...row, ...decide(row, policy) }, dates: checkDays.flatMap(day => Array(day.checked).fill(day.date)), switched: '2026-12-01' };
};
test('a quiet week, a due week and a missed week read differently', () => {
  assert.deepEqual([watch({ ...checks([]), today: '2026-12-02' }).state, watch({ ...checks([]), today: '2026-12-02' }).title], ['read', 'Read 25 more answers by 2026-12-08']);
  assert.equal(watch({ ...checks([['2026-12-03', 25]]), today: '2026-12-04' }).state, 'done');
  assert.match(watch({ ...checks([['2026-12-03', 24]]), today: '2026-12-04' }).title, /^Read 1 more answer by/);
  assert.match(watch({ ...checks([['2026-12-03', 10]]), today: '2026-12-10' }).text, /Last week had fewer than 25/);
});
test('a fall says to go back, whatever was read this week', () => {
  const fall = checks([['2026-12-03', 25, 5], ['2026-12-10', 25, 5], ['2026-12-17', 25, 4], ['2026-12-24', 25, 4]]);
  assert.equal(fall.item.status, 'More samples needed', 'the good answers from before hide the fall in the total');
  const found = watch({ ...fall, today: '2026-12-25' });
  assert.deepEqual([found.state, found.title], ['back', 'Go back to Large']);
  assert.match(found.text, /18 of the newest 100/);
});
