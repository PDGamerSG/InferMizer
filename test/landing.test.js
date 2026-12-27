const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { estimate, curve } = require('../src/landing-math');
const engine = require('../src/engine');
const policy = require('../src/policy');
const rollout = require('../src/rollout');
const sample = require('../src/sample');

test('estimates a monthly saving in micros', () => {
  assert.deepEqual(estimate({ requests: 1000, current: 10, smaller: 4, share: 0.5 }), { cost: 10e6, saving: 3e6, kept: 7e6 });
  assert.equal(estimate({ requests: 1000, current: 10, smaller: 4, share: 0 }).saving, 0);
  assert.equal(estimate({ requests: 1000, current: 4, smaller: 10, share: 1 }).saving, 0, 'a dearer model saves nothing');
  assert.equal(estimate({ requests: 0, current: 4, smaller: 1, share: 1 }).cost, 0);
});

test('rejects numbers that cannot be a cost, count or share', () => {
  const valid = { requests: 1, current: 1, smaller: 1, share: 1 };
  for (const wrong of [{ requests: NaN }, { current: -1 }, { smaller: Infinity }, { share: 1.1 }]) assert.equal(estimate({ ...valid, ...wrong }), null);
});

test('the curve uses the engine and rises with more checks', () => {
  const points = curve(1, 50);
  assert.equal(points.length, 50);
  assert.equal(points[19].bound, engine.lowerBound(20, 20));
  assert.ok(points.every((p, i) => !i || p.bound > points[i - 1].bound));
});

test('the sample tasks on the page still end in four different ways', () => {
  const { workloads } = engine.analyze(sample.rows());
  const find = task => workloads.find(item => item.task === task);
  assert.equal(policy.evidence(find('Customer FAQs')).stage, 'Ready');
  assert.equal(policy.evidence(find('Code documentation')).stage, 'Promising');
  assert.equal(policy.evidence(find('Complex debugging')).status, 'Below quality target');
  assert.equal(policy.evidence(find('Policy questions')).status, 'Critical failure');
});

test('the limits written on the page match the code', () => {
  const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.includes('At least ' + engine.policy.minimum + ' checked answers'));
  assert.ok(html.includes('lower bound of ' + engine.policy.threshold * 100 + '% or more'));
  const shares = [...html.matchAll(/<\/svg>(\d+)%/g)].map(match => match[1] / 100);
  assert.deepEqual(shares, [...rollout.defaults.steps]);
});
