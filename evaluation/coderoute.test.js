'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { read, run, choose, score } = require('./coderoute');
const { random } = require('./benchmark');

// Invented rows: "good" is accepted 99% of the time, "poor" 80% and is the cheapest, "ref" always.
function folder(t, change = row => row, count = 600) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coderoute-')), rand = random(5);
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.mkdirSync(path.join(dir, 'data'));
  const lines = Array.from({ length: count }, (_, i) => JSON.stringify(change({ sample_id: 'x' + i, prompt: 'private text', category: i % 3 ? 'Fix' : 'Explain',
    acceptability: { ref: 1, good: Number(rand() < 0.99), poor: Number(rand() < 0.8) }, generation_cost: { ref: 0.05, good: 0.01, poor: 0.002 } }, i)));
  fs.writeFileSync(path.join(dir, 'data', 'benchmark-00000.jsonl'), lines.slice(0, 300).join('\n'));
  fs.writeFileSync(path.join(dir, 'data', 'benchmark-00001.jsonl'), lines.slice(300).join('\n') + '\n');
  return dir;
}

test('finds the good candidate, and shows what the simple choices cost', async t => {
  const data = await read(folder(t));
  assert.equal(data.rows.length, 600);
  assert.equal(data.models[data.reference], 'ref');
  assert.ok(!JSON.stringify(data).includes('private'));
  const result = run(data, { runs: 30 }), of = rule => result.results.find(item => item.target === 0.9 && item.rule === rule);
  assert.deepEqual([of('Keep the reference').saving, of('Keep the reference').failed], [0, 0]);
  assert.ok(Math.abs(of('Always cheapest').saving - 0.96) < 1e-9);
  assert.ok(of('Always cheapest').failed > 0.15 && of('Always cheapest').anyBad === 1);
  assert.ok(of('InferMizer').saving > 0.7 && of('InferMizer').bad === 0);
  assert.ok(of('InferMizer').savingAfterRedo < of('InferMizer').saving);
});
test('keeps the reference when the evidence is thin or nothing is good enough', async t => {
  const rare = await read(folder(t, (row, i) => ({ ...row, category: i < 30 ? 'Rare' : 'Fix' })));
  const candidates = [0, 1], pick = choose(rare.rows, ['Fix', 'Rare'], candidates, rare.reference, 0.9);
  assert.equal(pick.InferMizer.get('Rare'), rare.reference);
  assert.equal(rare.models[pick.InferMizer.get('Fix')], 'good');
  const bad = await read(folder(t, row => ({ ...row, acceptability: { ...row.acceptability, good: row.acceptability.poor } })));
  assert.ok([...choose(bad.rows, ['Fix', 'Explain'], candidates, bad.reference, 0.9).InferMizer.values()].every(m => m === bad.reference));
});
test('a choice is scored only on the rows it is given', () => {
  const rows = [{ category: 'a', pass: [0, 1], cost: [1, 4] }, { category: 'a', pass: [1, 1], cost: [1, 4] }];
  assert.deepEqual(score(new Map([['a', 0]]), rows, new Map([['a', [0.5, 1]]]), 1, 0.9),
    { saving: 0.75, savingAfterRedo: 0.25, failed: 0.5, moved: 1, switches: 1, bad: 1 });
});
test('refuses unknown files without repeating their text', async t => {
  await assert.rejects(read(folder(t, (row, i) => i === 4 ? { prompt: 'secret' } : row)), error => /line 5 has an unknown form/.test(error.message) && !error.message.includes('secret'));
  await assert.rejects(read(folder(t, row => ({ ...row, acceptability: { ...row.acceptability, ref: 0 } }))), /reference/);
});
