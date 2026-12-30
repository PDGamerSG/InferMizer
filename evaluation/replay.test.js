'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

function fixture(t) {
  const dir = mkdtempSync(join(__dirname, 'fixture-'));
  t.after(() => rmSync(dir, { recursive:true }));
  return (content, name = 'input.jsonl') => {
    const file = join(dir, name);
    writeFileSync(file, content);
    return file;
  };
}
const run = (...args) => spawnSync(process.execPath, [require.resolve('./replay'), ...args], { encoding:'utf8' });
const record = (question, model, score, cost_usd) => JSON.stringify({ task:'Route', question, model, score, cost_usd });

test('E — replay labels cheaper switches, skips equal costs and credits only good approvals', t => {
  const lines = [];
  for (let i = 0; i < 200; i++) {
    lines.push(record(i, 'Current', 1, 0.02), record(i, 'Good', 0.8, 0.01), record(i, 'Bad', 0, 0.01));
  }
  const file = fixture(t)(lines.join('\n'));
  const result = run(file, '--cut', '0.8');
  assert.equal(result.status, 0, result.stderr);
  const { pairs } = JSON.parse(result.stdout);
  assert.deepEqual(pairs.map(p => [p.current,p.candidate]), [['Current','Good'],['Current','Bad']]);
  for (const pair of pairs) {
    assert.equal(pair.rules.length, 6);
    for (const row of pair.rules) {
      assert.equal(row.truth, pair.candidate.toLowerCase());
      assert.equal(row.badApproval, 0);
      assert.equal(row.missedGood, 0);
      assert.equal(row.savingUSD, pair.candidate === 'Good' ? 2 : 0);
      assert.ok(row.median >= 40 && row.median <= row.p90 && row.p90 <= 200);
    }
  }
});

test('replay distinguishes parity from a fixed target, uses all questions and repeats orders', t => {
  const lines = [];
  for (let i = 0; i < 600; i++) {
    lines.push(record(i, 'Base', i < 510 ? 1 : 0, 2), record(i, 'Trial', i < 510 ? 1 : 0, 1));
  }
  const file = fixture(t)(lines.join('\n'));
  const output = run(file).stdout;
  assert.equal(run(file).stdout, output);
  const [pair] = JSON.parse(output).pairs;
  const raw = pair.rules.find(r => r.rule === 'Raw40'), parity = pair.rules.find(r => r.rule === 'Parity');
  assert.equal(raw.truth, 'bad');
  assert.ok(raw.badApproval > 0 && raw.badApproval < 1);
  assert.equal(raw.savingUSD, 0);
  assert.equal(parity.truth, 'good');
  assert.equal(parity.median, 88);
  assert.equal(parity.savingUSD, 600);
});

test('E — damaged and unknown lines fail by number without their text', t => {
  const write = fixture(t);
  for (const bad of ['{"private":', '{"private":1}', record('private','M',1.1,2),
    record('private','M',0.1,-1),record('private','M',0.9,1)]) {
    const result = run(write(record('private','M',1,2) + '\n' + bad));
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Line 2/);
    assert.doesNotMatch(result.stderr, /private/);
  }
  const missing = run(write([record(1,'A',1,2),record(2,'B',1,1)].join('\n')));
  assert.match(missing.stderr, /question/i);
});

test('converter streams the documented records array and drops prompts and answers', t => {
  const write = fixture(t);
  const root = join(write(''), '..', 'bench', 'math', 'test', 'Small');
  mkdirSync(root, { recursive:true });
  const data = { cost:5, records:[
    { index:1, origin_query:'private', prediction:'}] , "records" [', score:1, cost:0.02 },
    { index:2, raw_output:'x'.repeat(90000), score:0.7, cost:0 }
  ] };
  const file = join(root, '123.json');
  writeFileSync(file, JSON.stringify(data, null, 2));
  const result = run('--convert', file);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').map(line => JSON.parse(line)), [
    { task:'math/test', question:1, model:'Small', score:1, cost_usd:0.02 },
    { task:'math/test', question:2, model:'Small', score:0.7, cost_usd:0 }
  ]);
  for (const broken of [{ rows:data.records }, { records:[{ ...data.records[0], cost:undefined }] }]) {
    writeFileSync(file, JSON.stringify(broken));
    const invalid = run('--convert', file);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /format|record/i);
    assert.doesNotMatch(invalid.stderr, /private/);
  }
});

test('a loss on exactly 5% of questions is bad, and short files cannot pass a fixed look', t => {
  const lines = [];
  for (let i = 0; i < 100; i++) {
    lines.push(record(i,'A',1,2), record(i,'B',i < 95 ? 1 : 0,1));
  }
  const result = run(fixture(t)(lines.join('\n')));
  const { rules } = JSON.parse(result.stdout).pairs[0];
  const fixed = rules.find(r => r.rule === 'Exact200');
  assert.equal(fixed.missedGood, 1);
  assert.equal(fixed.median, 100);
  assert.equal(rules.find(r => r.rule === 'Parity').truth, 'bad');
});
