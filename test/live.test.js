const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, speed, ago, lines, payback, testing, tryPolicy, preview } = require('../src/live');
const { date, frames } = require('../src/live-recorded');
const engine = require('../src/engine');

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

test('the test pays for itself after enough switched requests', () => {
  assert.deepEqual(payback({ checked: 100, cost: 1000, candidateCost: 200 }), { perThousand: 8000, tested: 200, requests: 25 });
  for (const none of [{ checked: 0, cost: 0, candidateCost: 0 }, { checked: 5, cost: 10, candidateCost: 10 }]) assert.equal(payback(none), null);
});

test('a task that is not ready never promises a saving', () => {
  const item = { checked: 100, cost: 1000, candidateCost: 200 };
  assert.match(testing({ ...item, status: 'Recommend' }), /25 switched requests would earn it back/);
  assert.doesNotMatch(testing({ ...item, status: 'Below quality target' }), /earn/);
});

test('another policy uses the same rule as the gateway', () => {
  const tasks = [{ task: 'A', checked: 100, passed: 100, cost: 2, candidateCost: 1 }, { task: 'B', checked: 100, passed: 90, cost: 2, candidateCost: 1 }];
  assert.deepEqual(tryPolicy(tasks, engine.policy), { rows: [{ task: 'A', now: 'Recommend', then: 'Recommend' }, { task: 'B', now: 'More samples needed', then: 'More samples needed' }], changed: 0, ready: 1 });
  assert.deepEqual(tryPolicy(tasks, { minimum: 40, threshold: 0.75 }).rows[1].then, 'Recommend');
  assert.equal(tryPolicy(tasks, { minimum: 200, threshold: 0.75 }).ready, 0);
});

test('the dialog before a switch names an override', () => {
  assert.match(preview({ ...base, cost: 2, candidateCost: 1 }, 'force')[0][1], /override/);
  assert.doesNotMatch(preview({ ...base, cost: 2, candidateCost: 1 }, 'promote')[0][1], /override/);
});

test('the recorded run agrees with the current rule and tells the whole story', () => {
  assert.match(date, /^\d{4}-\d\d-\d\d$/);
  const tickets = frames.map(({ state }) => state.tasks.find(item => item.task === 'Ticket routing'));
  assert.deepEqual(tickets.map(item => item.route?.share ?? 0), [0, 0, 0.1, 1, 1, 0]);
  assert.equal(frames[1].state.log[0].action, 'refuse');
  assert.deepEqual([frames[5].state.log[0].action, frames[5].state.log[0].by, frames[5].state.failed], ['roll back', 'guard', 0]);
  // After a change to the rule, record again with: node hosted/record.js
  for (const { state } of frames) for (const item of state.tasks) {
    assert.equal(item.status, engine.verdict({ ...item, critical: 0 }));
    assert.ok(Math.abs(item.bound - engine.lowerBound(item.passed, item.checked, item.penalty)) < 1e-3);
  }
});
