const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, speed, ago, lines } = require('../src/live');

const base = { status: 'Recommend', checked: 60, passed: 60, bound: 0.94, route: null };

test('a card offers the action that fits the evidence', () => {
  assert.equal(describe(base).action, 'promote');
  assert.equal(describe({ ...base, status: 'Below quality target' }).action, 'force');
  assert.equal(describe({ ...base, status: 'Below quality target', route: { state: 'ramping', note: 'x' } }).action, 'rollback');
  assert.equal(describe({ ...base, route: { state: 'complete' } }).badge, 'Fully switched');
  assert.match(describe({ ...base, checked: 0, passed: 0 }).evidence, /No answers/);
});

test('speed and cost name the direction', () => {
  assert.equal(speed({ change: { median: -120.4 }, costChange: -0.93 }), '120 ms faster and 93% cheaper at the median.');
  assert.equal(speed({ change: { median: 5 }, costChange: 0.5 }), '5 ms slower and 50% dearer at the median.');
  for (const missing of [null, { change: { median: null }, costChange: 1 }]) assert.match(speed(missing), /appear/);
});

test('times and chart lines stay finite', () => {
  assert.deepEqual([5e3, 120e3, 7200e3].map(n => ago(0, n)), ['5 s ago', '2 min ago', '2 h ago']);
  assert.equal(ago(10, 0), '0 s ago');
  for (const trend of [[], [[1, 1, 0.2]], [[1, 0, 0], [2, 1, 0.5]]]) assert.doesNotMatch(JSON.stringify(lines(trend, 300, 90)), /NaN|null/);
});
