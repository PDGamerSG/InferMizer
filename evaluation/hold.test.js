'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { steady, falls, breaks, edge } = require('./hold');

const pick = (result, start) => result[Object.keys(result).find(name => name.startsWith(start))];

test('the rule in use holds a good model often, and more often with many checks a day', () => {
  const [few, many] = [20, 100].map(perDay => pick(steady(0.95, perDay, { runs: 150 }), 'A').looks);
  assert.ok(few > 0.08 && few < 0.25, few);
  assert.ok(many > 0.35 && many < 0.65, many);
});
test('a count against the goal rarely holds a good model and notices a fall soon', () => {
  assert.ok(pick(steady(0.95, 20, { runs: 150 }), 'D1').looks < 0.03);
  const found = falls(0.95, 0.85, 20, { runs: 150 });
  assert.ok(pick(found, 'D1').median <= 100 && pick(found, 'C3').median >= 100);
});
test('proof against the goal keeps its 5% over all looks', () => {
  assert.ok(pick(edge(0.9, 1000, { runs: 150 }), 'C3') <= 0.05);
});
test('worse evidence never lifts a hold that only counts the newest checks', () => {
  const found = breaks({ cases: 4000 });
  for (const start of ['C1', 'C2', 'D1', 'D2']) { const { holds, ...ways } = pick(found, start); assert.ok(holds > 10); assert.deepEqual(Object.values(ways), [0, 0, 0], start); }
});
