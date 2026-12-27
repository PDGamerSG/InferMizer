const test = require('node:test');
const assert = require('node:assert/strict');
const { ticks, moneyLabels, periods, roundCounts, curve, outlook } = require('../src/charts');
const { lowerBound } = require('../src/engine');
const { checksNeeded } = require('../src/policy');

const limits = { threshold: 0.9, minimum: 40 };
const item = (passed, checked, more) => ({ passed, checked, critical: 0, cost: 200, candidateCost: 100, ...more });
const series = (count, end = '2026-12-27') => Array.from({ length: count }, (_, i) =>
  ({ date: new Date(Date.parse(end) - (count - 1 - i) * 86400000).toISOString().slice(0, 10), cost: 10, savings: 4 }));

test('an axis always gets two to four round gridlines within its range', () => {
  assert.deepEqual(ticks(100), [25, 50, 75, 100]);
  assert.deepEqual(ticks(87), [20, 40, 60, 80]);
  assert.deepEqual(ticks(0), []);
  for (let max = 1; max < 1e12; max *= 1.07) {
    const lines = ticks(max);
    assert.ok(lines.length >= 2 && lines.length <= 4, max + ' gives ' + lines.length);
    assert.ok(lines.at(-1) <= max * (1 + 1e-9));
  }
});

test('gridline labels stay exact and use one style', () => {
  assert.deepEqual(moneyLabels([50e6, 100e6]), ['$50', '$100']);
  assert.deepEqual(moneyLabels([2.5e6, 5e6]), ['$2.50', '$5.00']);
  assert.deepEqual(moneyLabels([2000, 4000]), ['$0.002', '$0.004']);
  assert.deepEqual(moneyLabels([5e9, 10e9]), ['$5K', '$10K']);
});

test('daily bars keep days without records', () => {
  const { size, bars } = periods([{ date: '2026-12-01', cost: 5, savings: 1 }, { date: '2026-12-04', cost: 7, savings: 0 }]);
  assert.equal(size, 1);
  assert.deepEqual(bars.map(bar => bar.cost), [5, 0, 0, 7]);
  for (const count of [1, 7, 30, 90, 120]) assert.equal(periods(series(count)).bars.length, count);
});

test('long periods become weeks that end on the last day and lose nothing', () => {
  const { size, bars } = periods(series(365));
  assert.equal(size, 7);
  assert.equal(bars.length, 53);
  assert.deepEqual(bars.at(-1), { from: '2026-12-21', to: '2026-12-27', cost: 70, savings: 28 });
  assert.deepEqual([bars[0].from, bars[0].to, bars[0].cost], ['2025-12-28', '2025-12-28', 10]);
  assert.equal(bars.reduce((sum, bar) => sum + bar.cost, 0), 3650);
});

test('check counts span the data with round numbers', () => {
  assert.deepEqual(roundCounts(10, 180), [10, 20, 50, 100, 200]);
  assert.deepEqual(roundCounts(3, 40), [2, 5, 10, 20, 50]);
});

test('the curve follows the engine and includes the marked counts', () => {
  const points = curve(0.95, 10, 1000, [123]);
  assert.equal(points[0].checks, 10);
  assert.equal(points.at(-1).checks, 1000);
  assert.equal(new Set(points.map(point => point.checks)).size, points.length);
  assert.equal(points.find(point => point.checks === 123).bound, lowerBound(0.95 * 123, 123));
  assert.ok(points.every((point, i) => !i || point.bound > points[i - 1].bound));
});

test('each kind of evidence gets its own outcome and sentence', () => {
  assert.equal(outlook(item(236, 240), limits).kind, 'past');
  assert.match(outlook(item(236, 240, { candidateCost: 300 }), limits).caption, /would not cost less/);

  const later = outlook(item(86, 90), limits);
  assert.equal(later.kind, 'later');
  assert.equal(later.total, 90 + checksNeeded({ passed: 86, checked: 90 }, limits));
  assert.match(outlook(item(30, 30), { threshold: 0.8, minimum: 40 }).caption, /10 more checks would reach the minimum of 40/);

  assert.match(outlook(item(81, 120), limits).caption, /no higher than the 90% target/);
  assert.match(outlook(item(9001, 10000), limits).caption, /even 100,000 checks/);
  assert.equal(outlook(item(157, 160, { critical: 1 }), limits).kind, 'critical');
  assert.match(outlook(item(0, 0), limits).caption, /if every answer passed, 40 checks/);
});
