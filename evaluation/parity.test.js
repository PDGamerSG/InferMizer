'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { demo } = require('./score');
const parity = () => require('../src/parity');

test('B — no evidence, all worse and very large counts give finite answers', () => {
  const { assess } = parity();
  assert.deepEqual(assess([]), { checked:0, delta:0.05, logWealth:0, low:-1, approved:false });
  const worse = assess(Array(500).fill(-1));
  assert.equal(worse.low, -1);
  assert.ok(worse.logWealth < 0 && !worse.approved);
  for (const gains of [0, 500000000, 1000000000]) {
    const result = assess({ bothPass:0, bothFail:0, gains, regressions:1000000000 - gains });
    assert.ok(Number.isFinite(result.logWealth));
    assert.ok(result.low >= -1 && result.low <= 1);
    assert.equal(result.approved, gains >= 500000000);
  }
});

test('B — ties first clear the margin at 224, 88 and 43 pairs', () => {
  for (const [delta, n] of [[0.02,224],[0.05,88],[0.10,43]]) {
    const ties = Array(n).fill(0);
    const { approved, low } = parity().assess(ties, delta);
    assert.ok(approved && low > -delta && low < 0);
    ties.pop();
    assert.equal(parity().assess(ties, delta).approved, false);
    assert.ok(parity().assess(ties, delta).low < -delta);
  }
});

test('counts and ordered pairs agree in a plain script and Node, including the inverted limit', () => {
  const code = readFileSync(require.resolve('../src/parity'), 'utf8');
  const browser = runInNewContext(code + '\nInferParity');
  const counts = { gains:6, regressions:2, bothFail:20, bothPass:52 };
  const order = [...Array(6).fill(1), ...Array(72).fill(0), -1, -1];
  const result = parity().assess(counts);
  assert.deepEqual(parity().assess(order.reverse()), result);
  assert.deepEqual({ ...browser.assess(order) }, result);
  const wealth = mu => [0.05,0.15,0.30,0.50,0.75,0.95].reduce((sum, b) =>
    sum + order.reduce((w, y) => w * (1 + b * (y - mu) / (1 + mu)), 1), 0) / 6;
  assert.ok(Math.abs(wealth(result.low) - 20) < 1e-9);
  assert.ok(Math.abs(Math.log(wealth(-0.05)) - result.logWealth) < 1e-12);
  for (const invalid of [[2], [null], {}, { ...counts, gains:-1 }, { ...counts, regressions:0.5 }]) {
    assert.throws(() => parity().assess(invalid));
  }
  for (const delta of [-1, 1, NaN]) assert.throws(() => parity().assess(order, delta));
});

test('report pools days within a workload and leaves daily counts and CSV bytes alone', () => {
  const example = JSON.parse(demo().next().value);
  const lines = Array.from({ length:100 }, (_, i) => JSON.stringify({
    ...example, id:String(i), candidate_result:example.expected, date:i < 50 ? '2026-12-01' : '2026-12-02'
  }));
  for (const change of [{ employee:'Other' }, { task:'Other' }, { current:'Other' },
    { candidate:'Other', date:'2026-12-03' }]) {
    lines.push(JSON.stringify({ ...example, ...change, id:String(lines.length) }));
  }
  const run = args => spawnSync(process.execPath, [require.resolve('./score'), ...args],
    { input:lines.join('\n'), encoding:'utf8' });
  const rows = JSON.parse(run(['--report']).stdout);
  assert.deepEqual(rows.map(r => r.checked), [50,50,1,1,1,1]);
  assert.deepEqual(rows.map(r => r.parity.checked), [100,100,1,1,1,1]);
  assert.deepEqual(rows.map(r => r.parity.approved), [true,true,false,false,false,false]);
  assert.equal(createHash('sha256').update(run(['--demo']).stdout).digest('hex'),
    '347adb28e6b7f7944af4c2a7d4e1b6534aefc7161eec6e5448527d6738051e4f');
});
