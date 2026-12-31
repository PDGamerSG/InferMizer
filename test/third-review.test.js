'use strict';

// Faults that the third review found. Each test states what must happen. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const engine = require('../src/engine');
const judge = require('../src/judge');
const usage = require('../src/usage');
const replay = require('../replay/run');

const today = '2026-12-31', word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);
let number = 0;
const pair = ({ q, bad, diff, ...more } = {}) => { const id = 'p' + ++number; return { id, date: '2026-12-01', employee: 'P', team: 'T', task: 'Triage', currentModel: 'large', candidateModel: 'small',
  messages: [{ role: 'user', content: q ?? 'Question ' + word(number) }], current: { text: 'The same answer', costMicros: 100 },
  candidate: { text: bad ? '' : diff ? 'Other words' : 'The same answer', costMicros: 10, ...(bad && { error: 'Call failed' }), ...(more.version && { version: more.version }) }, ...more, version: undefined }; };
const many = (n, make = {}) => Array.from({ length: n }, (_, i) => pair(typeof make === 'function' ? make(i) : make));
const graded = (item, bad) => { const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: bad ? 4 : 9, critical: false, reason: '' }));
  return { ...item, candidate: { ...item.candidate, text: 'Other words' }, judge: { model: 'grader', rubric: 'general-1', orders }, review: judge.combine(orders) }; };
const same = item => ({ id: item.id, hash: judge.answerHash(item), choice: 'same', critical: false });
const bill = (...candidates) => usage.parse([usage.header, ...(candidates.length ? candidates : ['small']).map((name, i) => `2026-11-${20 + i},P,T,Triage,large,${name},5000,5,0.5,0,0,0`)].join('\n'));

// What the judge gives the workspace for an approval: the file of single checks, or the daily totals before it existed.
const carry = (pairs, labels = []) => judge.checksFile ? judge.checksFile(pairs, labels) : usage.parse(judge.csv(judge.exportRows(pairs, labels), usage.header));
const page = (rows, ...files) => engine.analyze(files.reduce((all, file) => usage.addChecks(all, file).rows, rows), { today }).workloads.find(item => item.candidate === 'small');
const verdict = (pairs, labels) => judge.assess(pairs, labels).decisions.find(item => item.candidate === 'small');

test('1. near copies that fail are not lost on the way to the workspace', () => {
  const pairs = [...many(100), pair({ q: 'Where is order 1?' }), ...many(299, i => ({ q: 'Where is order ' + (i + 2) + '?', bad: true }))];
  assert.notEqual(verdict(pairs).status, 'Recommend');
  assert.notEqual(page(bill(), carry(pairs)).status, 'Recommend');
});

test('2. a critical failure stays with a person who changes teams', () => {
  const row = (date, team, passed, critical) => ({ date, employee: 'Ann', team, task: 'Triage', current: 'large', candidate: 'small', requests: 500, cost: 5e6, candidateCost: 5e5, checked: 100, passed, critical });
  const { workloads } = engine.analyze([row('2026-12-01', 'Support', 98, 2), row('2026-12-02', 'Sales', 100, 0)], { today });
  assert.deepEqual(workloads.map(item => item.status), workloads.map(() => 'Critical failure'));
});

test('3. the same questions on three days are one set of checks', () => {
  const day = d => Array.from({ length: 45 }, (_, i) => pair({ q: 'Same question ' + word(i), bad: d === 1 && i < 2, date: '2026-12-0' + d })), days = [1, 2, 3].map(day);
  assert.notEqual(page(bill(), carry(days.flat())).status, 'Recommend', 'one file');
  const split = page(bill(), ...days.map(part => carry(part)));
  assert.notEqual(split.status, 'Recommend', split.passed + ' of ' + split.checked);
});

test('4. one more failure never lifts a hold', () => {
  const rows = change => usage.parse([usage.header, ...[['2026-12-01', 300, 300], ['2026-12-02', 49 + change, 49], ['2026-12-03', 50, 46]].map(([date, checked, passed]) => `${date},P,T,Triage,large,small,5000,5,0.5,${checked},${passed},0`)].join('\n'));
  const [before, after] = [0, 1].map(change => engine.analyze(rows(change), { today }).workloads[0].status);
  if (before !== 'Recommend') assert.notEqual(after, 'Recommend', before + ' before the failure');
});

test('5. answers without a grade do not disappear on the way to the workspace', () => {
  const pairs = [...many(100), ...many(100, { diff: true })];
  assert.notEqual(verdict(pairs).status, 'Recommend');
  assert.notEqual(page(bill(), carry(pairs)).status, 'Recommend');
});

test('6. a later candidate is a later candidate, also when it is seen alone', () => {
  const pairs = [...many(60, { candidateModel: 'old' }), ...many(60, { date: '2026-12-02' })], whole = verdict(pairs);
  assert.equal(whole.status, 'More samples needed');
  const [alone] = judge.assess(pairs, [], { candidate: 'small' }).decisions;
  assert.deepEqual([alone.status, alone.penalty], [whole.status, whole.penalty], 'with --candidate');
  const shown = page(bill(), carry(pairs));
  assert.deepEqual([shown.status, shown.penalty], [whole.status, whole.penalty], 'in the workspace, with usage for one candidate only');
});

test('7. one more judged failure never earns an approval', () => {
  for (const [exact, judged, fails, labels] of [[60, 35, 3, 30], [60, 40, 2, 34], [100, 40, 4, 32], [100, 50, 3, 36], [200, 60, 5, 40]]) {
    const items = [...many(judged - fails).map(item => graded(item)), ...many(fails).map(item => graded(item, true))], pairs = [...many(exact), ...items];
    for (let count = labels - 2; count <= Math.min(labels + 6, judged - fails); count++) {
      const read = items.slice(0, count).map(same), before = verdict(pairs, read), after = verdict([...pairs, graded(pair(), true)], read);
      if (before.status !== 'Recommend') assert.notEqual(after.status, 'Recommend', [exact, judged, fails, count] + ': ' + before.passed + '/' + before.checked + ' then ' + after.passed + '/' + after.checked);
    }
  }
});

test('8. the command keeps a critical review that has no judge field', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-third-')), file = name => path.join(dir, name);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pairs = many(100);
  pairs[5].review = { decision: 'fail', critical: true };
  assert.equal(verdict(pairs).status, 'Critical failure');
  fs.writeFileSync(file('pairs'), pairs.map(item => JSON.stringify(item)).join('\n') + '\n');
  const text = await new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, '../judge/run.js'), '--pairs', file('pairs'), '--out', file('out'), '--model', 'grader', '--url', 'http://127.0.0.1:9/v1'], { env: { PATH: process.env.PATH } });
    let all = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { all += data; });
    child.on('close', () => resolve(all));
  });
  assert.match(text, /Critical failure/);
});

test('9. an old version that fails on the day of the new one does not bring its old checks back', () => {
  const pairs = [...many(100, { version: 'v1' }), ...many(60, { version: 'v2', bad: true, date: '2026-12-02' })], more = [...pairs, pair({ version: 'v1', bad: true, date: '2026-12-02' })];
  for (const items of [pairs, more, [...more].reverse()]) {
    assert.notEqual(verdict(items).status, 'Recommend');
    assert.notEqual(page(bill(), carry(items)).status, 'Recommend');
  }
});

test('10. the replay and the judge count candidates in the same way', () => {
  const pairs = [...many(45), ...many(45, { currentModel: 'xl' })], text = [];
  replay.report(pairs, ['large', 'xl'].map(model => ({ record: { task: 'Triage', model } })), [{ name: 'small' }], engine.policy, line => text.push(line));
  for (const item of judge.assess(pairs).decisions) assert.ok(text.some(line => line.includes('need a grade. ' + item.status)), item.status + ' in\n' + text.join('\n'));
});

test('a new version is one more candidate, so eight of them do not get eight times 5%', () => {
  // 45 perfect checks are enough for a first candidate, and not for the second version of it.
  const first = many(45, { version: 'v1' }), second = many(45, { version: 'v2', date: '2026-12-02' });
  assert.equal(verdict(first).status, 'Recommend');
  assert.equal(verdict([...first, ...second]).status, 'More samples needed');
  assert.equal(page(bill(), carry(first), carry(second)).status, 'More samples needed');
});
