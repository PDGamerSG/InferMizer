const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { estimate, curve } = require('../src/landing-math');
const engine = require('../src/engine');
const policy = require('../src/policy');
const rollout = require('../src/rollout');
const sample = require('../src/sample');
const scene = require('../src/scene');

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
  assert.equal(policy.evidence(find('Refund replies')).stage, 'Ready');
  assert.equal(policy.evidence(find('Code documentation')).stage, 'Promising');
  assert.equal(policy.evidence(find('Complex debugging')).status, 'Below quality target');
  assert.equal(policy.evidence(find('Policy questions')).status, 'Critical failure');
});

test('the limits written on the page match the code', () => {
  const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
  assert.ok(html.includes('At least ' + engine.policy.minimum + ' checked answers'));
  assert.ok(html.includes('lower bound of ' + engine.policy.threshold * 100 + '% or more'));
  assert.deepEqual(scene.shares, [...rollout.defaults.steps]);
  assert.ok(html.includes('Move ' + scene.shares.map(share => share * 100 + '%').slice(0, 1) + ' of requests first, then 25%, 50% and all of them'));
});

test('the scene shows what the engine decides', () => {
  const at = checks => engine.verdict({ checked: checks, passed: scene.passed / scene.checked * checks, critical: 0, cost: 2, candidateCost: 1 });
  assert.equal(at(scene.readyFrom), 'Recommend');
  assert.notEqual(at(scene.readyFrom - 1), 'Recommend');
  assert.equal(scene.bound, engine.lowerBound(scene.passed, scene.checked));
  assert.equal(scene.failures.length, scene.checked - scene.passed);
});

test('every dot of the scene has a place in every state, and the sample is complete', () => {
  for (const state of [0, 1, 2, 3, 4]) {
    const dots = Array.from({ length: scene.total }, (_, i) => scene.place(i, state, 600, 400));
    for (const { x, y, size } of dots) assert.ok([x, y, size].every(Number.isFinite) && x >= 0 && x <= 600 && y >= 0 && y <= 400);
    if (state !== 2) continue;
    assert.equal(dots.filter(dot => dot.tone === 'saved').length, scene.passed);
    assert.equal(dots.filter(dot => dot.tone === 'stop').length, scene.checked - scene.passed);
    assert.equal(new Set(dots.map(({ x, y }) => x.toFixed(2) + ' ' + y.toFixed(2))).size, scene.total);
  }
});

test('the comparison of rules shows the numbers of the benchmark', () => {
  const { exactAbsolute } = require('../evaluation/benchmark');
  const html = readFileSync(join(__dirname, '../index.html'), 'utf8'), css = readFileSync(join(__dirname, '../src/landing.css'), 'utf8');
  const shown = [...html.matchAll(/<dd><i><\/i><b>([\d.]+)%<\/b>/g)].map(match => match[1]);
  const bad = exactAbsolute(0.88), good = exactAbsolute(0.95), rules = ['Raw', 'Wilson', 'InferMizer'];
  assert.deepEqual(shown, rules.map(rule => (bad[rule].approval * 100).toFixed(1)));
  const widths = [...css.matchAll(/\.odds div:nth-child\(\d\) i \{ width: ([\d.]+)%/g)].map(match => Number(match[1]));
  widths.forEach((width, i) => assert.ok(Math.abs(width - shown[i] * 0.8) < 0.01));
  assert.ok(html.includes(`the median is ${good.InferMizer.median} checks instead of ${good.Wilson.median}`));
});
