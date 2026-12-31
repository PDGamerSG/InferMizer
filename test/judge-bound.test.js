const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const checks = require('../src/checks');
const engine = require('../src/engine');
const judge = require('../src/judge');

function sample(count, later = false) {
  const pair = require('../src/judge-sample').pairs()[0];
  const pairs = Array.from({ length: 100 }, (_, i) => ({ ...pair, id: 'answer' + i, messages: [] }));
  if (later) pairs[0].tested = [{ candidate: 'First', since: '2026-12-01' }];
  const labels = pairs.slice(0, count).map(p => ({ id: p.id, choice: 'same', hash: judge.answerHash(p) }));
  const records = checks.parse(judge.checksFile(pairs, labels));
  return { pairs, labels, records, decision: checks.decide(records)[0] };
}

test('39 perfect labels still fall short after repeated looks', () => {
  const { decision } = sample(39);
  assert.equal(decision.status, 'Judge not checked');
  assert.equal(decision.judgeProof.low, engine.sequence(39, 39).low);
  assert.equal(judge.supportedRate(decision.judgeProof.low), '89.9%');
  assert.equal(sample(40).decision.status, 'Recommend');
});

test('a later candidate needs more labels and uses the penalty for each new goal', () => {
  const { decision, records } = sample(40, true);
  assert.equal(decision.status, 'Judge not checked');
  assert.equal(records.filter(r => r.sure).length, 40);
  assert.equal(decision.judgeProof.low, engine.sequence(40, 40, 0.05 / decision.penalty).low);
  assert.equal(sample(67, true).decision.status, 'Judge not checked');
  assert.equal(sample(68, true).decision.status, 'Recommend');
  const limits = { ...engine.policy, threshold: 0.85 };
  const changed = engine.decide(decision, limits);
  assert.notEqual(changed.penalty, decision.penalty);
  assert.equal(changed.judgeProof.low, engine.sequence(40, 40, 0.05 / changed.penalty).low);
  assert.deepEqual(changed.judgeProof, checks.decide(records, limits)[0].judgeProof);
});

test('a sweep can reuse a rate but must check the goal and the number of candidates again', () => {
  const { decision } = sample(40);
  const stricter = engine.decide(decision, { ...engine.policy, threshold: 0.91 });
  assert.equal(stricter.judgeProof.low, decision.judgeProof.low);
  assert.equal(stricter.judgeProof.proven, false);
  const compared = engine.decide({ ...decision, planned: 2 });
  assert.equal(compared.judgeProof.low, engine.sequence(40, 40, 0.025).low);
  assert.equal(compared.status, 'Judge not checked');
  assert.equal(engine.decide(decision).status, 'Recommend');
});

test('unconfirmed labels cannot prove the judge in support or in the decision', () => {
  const { pairs, labels } = sample(40);
  const legacy = labels.map(({ id, choice }) => ({ id, choice }));
  const [support] = judge.support(pairs, legacy);
  assert.equal(support.low, judge.assess(pairs, legacy).decisions[0].judgeProof.low);
  assert.equal(support.proven, false);
});

test('support, the saved grades command and the decision agree for a later candidate', t => {
  const { pairs, labels, decision } = sample(40, true);
  const folder = fs.mkdtempSync(path.join(__dirname, 'judge-bound-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  function save(name, rows) {
    const file = path.join(folder, name);
    fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    return file;
  }
  const output = execFileSync(process.execPath, [path.join(__dirname, '../judge/run.js'),
    '--pairs', save('pairs', pairs), '--out', save('grades', pairs), '--labels', save('labels', labels),
    '--model', pairs[0].judge.model, '--url', 'http://127.0.0.1:1/v1'], { encoding: 'utf8' });
  const [support] = judge.support(pairs, labels);
  assert.equal(support.low, decision.judgeProof.low);
  assert.equal(support.proven, false);
  assert.ok(output.includes('support at least ' + (Math.floor(support.low * 1000) / 10).toFixed(1) + '%'), output);
  assert.ok(output.includes(decision.status), output);
});

test('a version 1 file still opens and old sure flags cannot qualify a judge', () => {
  const lines = Array.from({ length: 100 }, (_, i) => {
    const id = i.toString(16).padStart(16, '0');
    return JSON.stringify({ type: 'check', v: 1, id, family: id, date: '2026-12-01', task: 'Write',
      employee: 'A', team: 'T', current: 'Big', candidate: 'Small', costMicros: 10, candidateCostMicros: 1,
      sure: true, critical: false, basis: i < 39 ? 'person' : 'judge', outcome: 'pass' });
  });
  lines.push('{"type":"end","v":1,"checks":100,"candidates":0}');
  assert.equal(checks.decide(checks.parse(lines.join('\n')))[0].status, 'Judge not checked');
});

test('looking after every five labels used to approve too many models just below the goal', () => {
  const { labels } = require('../evaluation/labels');
  const result = labels({ rate: 0.899, passBad: 1, answers: 300, runs: 500 });
  assert.ok(result.old > 0.07 && result.now > 0 && result.now <= 0.05, JSON.stringify(result));
  const several = labels({ rate: 0.899, passBad: 1, answers: 300, candidates: 5, runs: 200 });
  assert.ok(several.old > 0.25 && several.now <= 0.05, JSON.stringify(several));
  const good = labels({ rate: 0.95, passBad: 0.3, answers: 300, runs: 100 });
  assert.ok(good.now > 0.7 && good.now <= good.old, JSON.stringify(good));
});
