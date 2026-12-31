const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/engine');
const { rows } = require('../src/sample');
const { plan, eligible, measuredFailure, toMicros } = require('../src/planner');

const row = { date: '2026-12-27', employee: 'Ana', team: 'Sales', task: 'Email', current: 'Big', candidate: 'Small',
  requests: 200, cost: 1000, candidateCost: 200, checked: 100, passed: 99, critical: 0 };
const list = [row, { ...row, employee: 'Bea', cost: 2000, candidateCost: 500, passed: 100 },
  { ...row, employee: 'Cam', task: 'Routing', cost: 4000, candidateCost: 100, critical: 1, passed: 98 }];
const analysis = analyze(require('./checked')(list));
const key = name => analysis.workloads.find(item => item.employee === name).key;

test('a full rollout without extra costs matches the dashboard', () => {
  for (const options of [{}, { days: 7 }, { employee: 'Rahul' }, { limits: { minimum: 200, threshold: 0.95 } }]) {
    const result = analyze(rows(), options), full = plan(result);
    assert.equal(full.before, result.cost);
    assert.equal(full.net, result.savings);
    assert.equal(full.projected, result.projected);
  }
});
test('only the selected workloads move', () => {
  const result = plan(analysis, { selected: [key('Ana')] });
  assert.deepEqual(result.parts, { current: 6000, candidate: 200, retry: 0, overhead: 0 });
  assert.equal(result.net, 800);
  assert.equal(plan(analysis, { selected: [] }).net, 0);
});
test('ineligible and unknown selections earn nothing', () => {
  const result = plan(analysis, { selected: [key('Cam'), 'missing'] });
  assert.equal(result.net, 0);
  assert.equal(result.projected, 7000);
  assert.equal(result.items.length, 0);
});
test('a stricter policy removes a selected workload', () => {
  const strict = analyze(require('./checked')(list), { limits: { minimum: 40, threshold: 0.95 } });
  assert.deepEqual(eligible(strict).map(item => item.employee), ['Bea']);
  assert.equal(plan(strict, { selected: [key('Ana'), key('Bea')] }).net, 1500);
});
test('partial rollout keeps the rest on the current model', () => {
  const result = plan(analysis, { selected: [key('Ana')], rollout: 0.25 });
  assert.deepEqual(result.parts, { current: 6750, candidate: 50, retry: 0, overhead: 0 });
  assert.equal(result.net, 200);
});
test('a retry pays for both calls', () => {
  const result = plan(analysis, { selected: [key('Ana')], rollout: 0.5, retries: 0.1 });
  // 500 moves: the smaller model still costs 100, and 10% of the original 500 is paid again.
  assert.deepEqual(result.parts, { current: 6500, candidate: 100, retry: 50, overhead: 0 });
  assert.equal(result.net, 350);
  assert.equal(plan(analysis, { selected: [key('Ana')], retries: 1 }).net, -200);
});
test('overhead can make the plan cost more than today', () => {
  const result = plan(analysis, { selected: [key('Ana')], overhead: 900 });
  assert.equal(result.net, -100);
  assert.equal(result.projected, 7100);
  assert.ok(result.breakEven < 0);
  assert.equal(plan(analysis, { selected: [], overhead: 900 }).net, -900);
});
test('net savings are zero at the break-even retry rate', () => {
  const options = { selected: [key('Ana')], overhead: 300 };
  const { breakEven } = plan(analysis, options);
  assert.equal(breakEven, 0.5);
  assert.equal(plan(analysis, { ...options, retries: breakEven }).net, 0);
  assert.equal(plan(analysis, { rollout: 0 }).breakEven, null);
});
test('parts and workloads reconcile in whole micros', () => {
  const result = analyze(rows());
  for (const rollout of [0, 0.05, 0.35, 1]) for (const retries of [0, 0.035, 0.995]) {
    const { before, projected, net, parts, items } = plan(result, { rollout, retries, overhead: 1234567 });
    assert.equal(Object.values(parts).reduce((a, b) => a + b, 0), projected);
    assert.equal(items.reduce((total, item) => total + item.net, 0) - 1234567, net);
    assert.equal(before - projected, net);
    assert.ok(Object.values(parts).every(value => Number.isSafeInteger(value) && value >= 0));
  }
});
test('measured failures are weighted by spend', () => {
  assert.ok(Math.abs(measuredFailure(analysis, [key('Ana'), key('Bea')]) - 0.01 / 3) < 1e-12);
  assert.equal(measuredFailure(analysis, [key('Cam')]), null);
});
test('overhead text converts to micros or is rejected', () => {
  assert.equal(toMicros('12.34'), 12340000);
  assert.equal(toMicros(''), 0);
  for (const text of ['-1', 'abc', 'Infinity', '1e12']) assert.equal(toMicros(text), null);
});
test('reject assumptions outside their range', () => {
  for (const options of [{ rollout: 1.1 }, { rollout: NaN }, { retries: -0.1 }, { overhead: -1 }, { overhead: 0.5 }])
    assert.throws(() => plan(analysis, options), RangeError);
});
test('the importer accepts the built-in sample data', () => {
  const { header, parse } = require('../src/usage'), cell = value => /[",]/.test(value) ? '"' + value + '"' : value, usd = micros => (micros / 1e6).toFixed(6);
  const list = rows(), text = [header, ...list.map(r => [r.date, r.employee, r.team, r.task, r.current, r.candidate, r.requests, usd(r.cost), usd(r.candidateCost), r.checked, r.passed, r.critical].map(cell).join(','))].join('\n');
  // The importer marks daily totals, because they never approve a switch.
  assert.deepEqual(parse(text), list.map(row => ({ ...row, totalsOnly: true })));
  const records = require('../src/checks').file(list.records);
  assert.deepEqual(analyze(require('../src/usage').addChecks(parse(text), records).rows), analyze(list));
});
