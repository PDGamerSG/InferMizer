const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, guard } = require('../src/rollout');
const { analyze } = require('../src/engine');
const { rows } = require('../src/sample');

const good = { requests:100, errors:1, p95:900 };
const base = { step:0, candidate:good, current:{ requests:900, errors:9, p95:1000 }, verdict:'Recommend', drift:'Steady' };
for (const [name, change, action, share] of [
  ['advance a healthy step', {}, 'advance', 0.25],
  ['complete the last step', { step:3 }, 'complete', 1],
  ['hold until the step has enough traffic', { candidate:{ requests:49, errors:0 } }, 'hold', 0.1],
  ['hold with no traffic', { candidate:undefined }, 'hold', 0.1],
  ['do not roll back after one early error', { candidate:{ requests:1, errors:1 } }, 'hold', 0.1],
  ['roll back a clear error rate before the step is full', { candidate:{ requests:30, errors:9 } }, 'roll back', 0],
  ['do not roll back on 19 requests', { candidate:{ requests:19, errors:19 } }, 'hold', 0.1],
  ['hold an unclear error rate', { candidate:{ requests:100, errors:7 } }, 'hold', 0.1],
  ['do not blame the candidate for a shared outage', { candidate:{ requests:100, errors:30 }, current:{ requests:900, errors:300 } }, 'advance', 0.25],
  ['ignore the current error rate on little traffic', { candidate:{ requests:100, errors:30 }, current:{ requests:3, errors:3 } }, 'roll back', 0],
  ['roll back slow responses', { candidate:{ ...good, p95:1600 } }, 'roll back', 0],
  ['go on when nobody can notice the difference', { candidate:{ ...good, p95:6 }, current:{ requests:900, errors:9, p95:2 } }, 'advance', 0.25],
  ['roll back when a fast model becomes slow', { candidate:{ ...good, p95:260 }, current:{ requests:900, errors:9, p95:50 } }, 'roll back', 0],
  ['roll back after a critical failure', { verdict:'Critical failure' }, 'roll back', 0],
  ['roll back when quality fails', { verdict:'Below quality target' }, 'roll back', 0],
  ['hold without enough checks', { verdict:'More samples needed' }, 'hold', 0.1],
  ['a fall within the goal is information', { drift:'Worse' }, 'advance', 0.25],
  ['hold for recent failures', { verdict:'Recent failures' }, 'hold', 0.1]
]) test(name, () => {
  const result = guard({ ...base, ...change });
  assert.equal(result.action, action, result.reason);
  assert.equal(result.share, share);
});
test('a plan scales requests, savings and time with each step', () => {
  const item = { status:'Recommend', requests:3000, cost:30000, candidateCost:3000 };
  const steps = plan(item, 30);
  assert.deepEqual(steps.map(s => s.share), [0.1,0.25,0.5,1]);
  assert.deepEqual(steps.map(s => s.daysNeeded), [5,2,1,1]);
  assert.equal(steps[3].savingPerDay, 900);
  assert.equal(steps[0].requestsPerDay, 10);
});
test('only recommended workloads get a plan', () => {
  for (const item of analyze(rows()).workloads) assert.equal(plan(item, 30).length, item.savings ? 4 : 0);
});
test('reject invalid settings and counts', () => {
  for (const steps of [[], [0.5,0.2], [0,1], [1.1], [0.5,0.5]]) assert.throws(() => guard(base, { steps }));
  assert.throws(() => guard({ ...base, step:4 }));
  assert.throws(() => guard({ ...base, candidate:{ requests:1, errors:2 } }));
  assert.throws(() => guard(base, { latencyRatio:0.5 }));
});
