const test = require('node:test');
const assert = require('node:assert/strict');
const { checksNeeded, evidence, compare, sweep, check } = require('../src/policy');
const { lowerBound, analyze } = require('../src/engine');

const row = { date:'2026-12-27', employee:'Ana', team:'Sales', task:'Email', current:'Big',
  candidate:'Small', requests:200, cost:500, candidateCost:100, checked:100, passed:99, critical:0 };

test('checks needed is the smallest sufficient total at the measured rate', () => {
  for (const [passed, checked] of [[95,100],[19,20],[46,50],[10,10],[93,100]]) {
    const total = checked + checksNeeded({ passed, checked });
    const rate = passed / checked;
    assert.ok(lowerBound(rate*total, total) >= 0.9);
    assert.ok(total === 40 || lowerBound(rate*(total-1), total-1) < 0.9);
  }
});
test('checks needed respects the minimum sample', () => {
  assert.equal(checksNeeded({ passed:39, checked:39 }), 1);
  assert.equal(checksNeeded({ passed:39, checked:39 }, { minimum:100 }), 61);
});
test('no estimate when the measured rate cannot clear the target', () => {
  assert.equal(checksNeeded({ passed:90, checked:100 }), null);
  assert.equal(checksNeeded({ passed:0, checked:0 }), null);
  assert.equal(checksNeeded({ passed:99, checked:100 }), 0);
});
for (const [name, change, stage] of [
  ['ready', {}, 'Ready'],
  ['promising with a good rate and thin evidence', { passed:95 }, 'Promising'],
  ['promising below the minimum sample', { checked:20, passed:20 }, 'Promising'],
  ['not ready with a low rate', { passed:80 }, 'Not ready'],
  ['not ready with a low rate and a small sample', { checked:10, passed:5 }, 'Not ready'],
  ['not ready after a critical failure', { passed:95, critical:1 }, 'Not ready'],
  ['not ready without savings', { passed:95, candidateCost:500 }, 'Not ready'],
  ['not tested', { checked:0, passed:0 }, 'Not tested']
]) test('stage: ' + name, () => assert.equal(evidence({ ...row, ...change }).stage, stage));

const rows = require('./checked')([row, { ...row, employee:'Bea', passed:95 }]);
test('a trial policy reports which recommendations it adds and removes', () => {
  const looser = compare(rows, { threshold:0.85 });
  assert.equal(looser.savingsChange, 400);
  assert.deepEqual(looser.added.map(x => x.employee), ['Bea']);
  const stricter = compare(rows, { threshold:0.97 });
  assert.deepEqual(stricter.removed.map(x => x.employee), ['Ana']);
  assert.equal(stricter.after.savings, 0);
});
test('a trial policy cannot recommend past a critical failure', () => {
  const list = [{ ...row, critical:1 }];
  assert.equal(compare(list, { threshold:0.01, minimum:1 }).after.savings, 0);
});
test('savings never rise as the target gets stricter', () => {
  const points = sweep(rows, [0.8,0.85,0.9,0.95,0.99]);
  points.reduce((a, b) => { assert.ok(b.savings <= a.savings); return b; });
  assert.equal(points[2].savings, analyze(rows).savings);
});
test('reject invalid policies', () => {
  for (const bad of [{ minimum:0 }, { minimum:1.5 }, { threshold:1 }, { threshold:NaN }]) assert.throws(() => check(bad));
});
