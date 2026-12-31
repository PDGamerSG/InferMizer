'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { repeats, team } = require('./repeats');

test('asking again cannot buy an approval with the average, but it can with the newest answer', () => {
  const { approved } = repeats({ days: 100, rate: 0.899, runs: 200 });
  assert.ok(approved.average < 0.05 && approved.newest > 0.08, JSON.stringify(approved));
});
test('the average keeps the rate of a good model, and the worst answer does not', () => {
  const { seen } = repeats({ questions: 200, days: 5, rate: 0.95, runs: 60 });
  assert.ok(Math.abs(seen.average - 0.95) < 0.01 && seen.worst < 0.8, JSON.stringify(seen));
});

test('the limit holds for one person, not for a whole team', () => {
  const { person, anyone } = team({ runs: 300 });
  assert.ok(person < 0.05, person);
  assert.ok(anyone > 0.15 && anyone < 0.27, anyone);
});
