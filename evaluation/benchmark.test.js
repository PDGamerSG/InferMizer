'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const benchmark = () => require('./benchmark');

test('A — looking after every pair up to 500 stays below 5% at a five-point loss', () => {
  const { simulate, exactParity } = benchmark();
  for (const disagreement of [0.05,0.15,0.45,1]) {
    const gain = (disagreement - 0.05) / 2, loss = gain + 0.05;
    const sample = simulate(gain, loss, 0, 20000, 1).Parity.approval;
    assert.ok(sample > 0 && sample <= 0.05, String(sample));
    const exact = exactParity(gain, loss, 1).approval;
    assert.ok(exact <= 0.05 && Math.abs(exact - sample) < 0.005);
  }
});

test('D — recompute both published comparisons using first approvals', () => {
  const { exactAbsolute } = benchmark();
  const bad = exactAbsolute(0.88), good = exactAbsolute(0.95);
  assert.deepEqual([bad.InferMizer, bad.Wilson].map(r => (100 * r.approval).toFixed(1)), ['0.9','2.8']);
  assert.deepEqual([good.InferMizer.median, good.Wilson.median], [171,99]);
});

test('simulated first crossings agree with exact counts for all six rules', () => {
  const { simulate, exactAbsolute, exactParity } = benchmark();
  const sample = simulate(0.05, 0.05, 0.90, 100000);
  const exact = { ...exactAbsolute(0.95), Parity:exactParity(0.05, 0.05) };
  assert.equal(Object.keys(sample).length, 6);
  for (const [rule, result] of Object.entries(exact)) {
    assert.ok(Math.abs(result.approval - sample[rule].approval) < 0.012, rule);
    assert.ok(Math.abs(result.median - sample[rule].median) < 10, rule);
  }
  assert.equal(exact.Raw40.median, 40);
  assert.equal(exact.Exact200.p90, 200);
  assert.ok(exactAbsolute(0.90).Exact200.approval <= 0.05);
  assert.ok(exactAbsolute(0.88).Raw.approval > exactAbsolute(0.88).Raw40.approval);
});

test('C — the published table is the seeded CLI output, with matching JSON', () => {
  const run = (...args) => execFileSync(process.execPath, [require.resolve('./benchmark'), ...args],
    { encoding:'utf8', timeout:60000 });
  const table = run();
  const doc = readFileSync(require.resolve('../docs/benchmark.md'), 'utf8');
  assert.equal(doc.split('~~~text\n')[1].split('~~~')[0], table);
  const data = JSON.parse(run('--json'));
  assert.equal(data.seed, 20261231);
  assert.equal(data.rows.length, 49);
  assert.ok(table.startsWith(benchmark().table(data)));
  const eight = data.several.at(-1);
  assert.ok(eight.edgePlain > 0.2 && eight.edgeSplit < 0.05);
  assert.equal(data.rows.find(r => r.current === 0.85 && r.candidate === 0.80).truth, 'bad');
  assert.equal(data.rows.find(r => r.current === 0.85 && r.candidate === 0.85).truth, 'good');
  assert.equal(data.rows.find(r => r.current === 0.95 && r.candidate === 0.90).truth, 'bad');
});

test('ten equally common stopping times give exactly 100% approval and the ninth time as P90', () => {
  let failures = 3;
  const result = benchmark().trials(i => {
    if (i === 0) failures++;
    return i < failures ? 0 : 1;
  }, 10, 150);
  assert.deepEqual(result.Raw, { approval:1, median:80, p90:120 });
});
