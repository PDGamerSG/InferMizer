const test = require('node:test');
const assert = require('node:assert/strict');
const { detect, detectAll, difference, interval } = require('../src/drift');
const { analyze } = require('../src/engine');
const { rows: sample } = require('../src/sample');

const day = (n, checked, passed, critical = 0) => ({ date:'2026-12-' + String(n).padStart(2,'0'),
  employee:'Ana', team:'Sales', task:'Email', current:'Big', candidate:'Small', requests:100,
  cost:500, candidateCost:100, checked, passed, critical });
const days = (start, count, checked, passed) => Array.from({ length:count }, (_, i) => day(start + i, checked, passed));

test('the interval matches a known value and stays within 0 and 1', () => {
  assert.ok(Math.abs(interval(99,100).low - 0.9455125) < 1e-6);
  assert.ok(Math.abs(interval(20,20).high - 1) < 1e-12);
  assert.equal(interval(0,20).low, 0);
});
test('the difference matches a published Newcombe example', () => {
  const { change, low, high } = difference({ passed:56, checked:70 }, { passed:48, checked:80 });
  assert.ok(Math.abs(change - 0.2) < 1e-9);
  assert.ok(Math.abs(low - 0.0524) < 1e-3);
  assert.ok(Math.abs(high - 0.3339) < 1e-3);
});
test('report a recent drop that the overall rate hides', () => {
  const list = [...days(1, 20, 20, 20), ...days(21, 5, 10, 7)];
  const result = detect(list);
  assert.equal(result.status, 'Worse');
  assert.equal(result.recent.from, '2026-12-21');
  assert.equal(result.before.checked, 60);
  const [item] = analyze(list).workloads;
  assert.deepEqual([item.status, item.savings], ['Recent failures', 0], 'one decision for the page and every file');
});
test('report improvement and steady quality', () => {
  assert.equal(detect([...days(1, 5, 10, 6), ...days(6, 5, 10, 10)]).status, 'Better');
  assert.equal(detect(days(1, 10, 10, 9)).status, 'Steady');
});
test('one failure is not called a change', () => {
  assert.equal(detect([...days(1, 5, 10, 10), day(6, 50, 49)]).status, 'Steady');
});
test('small samples give no result', () => {
  assert.equal(detect(days(1, 3, 10, 5)).status, 'Too few checks');
  assert.equal(detect(days(1, 5, 0, 0)).status, 'Too few checks');
  assert.equal(detect([]).status, 'Too few checks');
});
test('input order does not matter and a date is never split', () => {
  const list = [...days(1, 5, 10, 10), ...days(6, 5, 10, 5)];
  assert.deepEqual(detect([...list].reverse()), detect(list));
  const result = detect([day(1,30,30), day(2,15,15), day(2,15,15), day(2,15,15)]);
  assert.equal(result.recent.checked, 45);
  assert.equal(result.before.to, '2026-12-01');
});
test('keys match the engine and people do not share evidence', () => {
  const list = sample(), found = detectAll(list);
  for (const item of analyze(list).workloads) assert.ok(found.has(item.key));
  assert.equal(found.size, analyze(list).workloads.length);
});
