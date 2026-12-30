'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { evaluate, demo, csv } = require('./score');

const pair = {
  id: 'pair-1', date: '2026-02-01', employee: 'Agent 3', team: 'Support', task: 'Inbox',
  current: 'Large', candidate: 'Lite', cost_usd: '0.000001', candidate_usd: '0',
  critical: false, expected: { route: 'Help', labels: [3,5] },
  current_result: { route: 'Help', labels: [3,5] }, candidate_result: { labels: [3,5], route: 'Help' }
};
const lines = changes => changes.map((change, i) => JSON.stringify({ ...pair, id: 'row' + i, ...change }));
const run = changes => evaluate(lines(changes));

test('demo produces separate quality, regression and critical outcomes', async () => {
  const rows = await evaluate(demo());
  assert.deepEqual(rows.map(r => [r.checked, r.passed, r.critical, r.regressions, r.gains, r.bothFail]), [
    [100,99,0,1,1,0], [100,90,0,9,0,1], [100,99,1,1,1,0]
  ]);
  assert.equal(csv(rows), await evaluate(demo()).then(csv));
});
test('compares each output to expected, including shared failures and critical gains', async () => {
  const [row] = await run([
    { critical: true },
    { current_result: false, candidate_result: false, critical: true },
    { current_result: false, critical: true },
    { candidate_result: { route: 'Help', labels: [5,3] } },
    { expected: 1, current_result: 1, candidate_result: '1' }
  ]);
  assert.deepEqual([row.bothPass,row.bothFail,row.gains,row.regressions,row.critical,row.passed],
    [1,1,1,2,1,2]);
});
test('separates people, tasks, dates and source models', async () => {
  assert.equal((await run([{}, { employee: 'Agent 2' }, { task: 'Other' },
    { date: '2026-02-02' }, { current: 'Larger' }])).length, 5);
});
test('serializes required fields, quote escaping and exact micros', async () => {
  const result = csv(await run(Array(3).fill({ employee: 'A, "J"', candidate_usd: '1.2' })));
  assert.equal(result,
    'date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical\n' +
    '2026-02-01,"A, ""J""",Support,Inbox,Large,Lite,3,0.000003,3.600000,3,3,0\n');
});
for (const [name, changes, message] of [
  ['empty input', [], /No evaluation/],
  ['duplicate example', [{id:'x'}, {id:'x'}], /duplicate/],
  ['impossible date', [{date:'2026-02-29'}], /date/],
  ['empty answer key', [{expected:undefined}], /result/],
  ['missing output', [{candidate_result:undefined}], /result/],
  ['unclassified risk', [{critical:'false'}], /boolean/],
  ['overly precise cost', [{cost_usd:'0.0000005'}], /USD/],
  ['unsafe cost sum', [{cost_usd:'9007199254'},{cost_usd:'1'}], /safe range/],
  ['conflicting employee teams', [{}, {team:'Office'}], /team/],
  ['conflicting daily candidate', [{}, {candidate:'Small'}], /conflicting/],
  ['same models', [{candidate:'Large'}], /models/],
  ['spreadsheet formula', [{task:'=A1'}], /label/],
  ['embedded newline', [{task:'a\nb'}], /label/],
  ['oversized label', [{employee:'x'.repeat(81)}], /label/]
]) test('rejects ' + name, () => assert.rejects(run(changes), message));

test('CLI emits no partial rows and redacts malformed JSON', () => {
  const cmd = spawnSync(process.execPath, [require.resolve('./score')], {
    input: lines([{}])[0] + '\n{"expected":"private-example" invalid}', encoding:'utf8'
  });
  assert.equal(cmd.status,1);
  assert.equal(cmd.stdout,'');
  assert.match(cmd.stderr,/Line 2/);
  assert.doesNotMatch(cmd.stderr,/private-example/);
});
test('CLI never includes raw IDs, contents or extra private fields in output', () => {
  for (const args of [[], ['--report']]) {
    const cmd = spawnSync(process.execPath, [require.resolve('./score'), ...args], {
      input: lines([{id:'private-id', prompt:'private-question', expected:'private-key',
        current_result:'private-output', candidate_result:'private-guess'}])[0],
      encoding:'utf8'
    });
    assert.equal(cmd.status,0);
    assert.match(cmd.stdout,/Agent 3/);
    assert.doesNotMatch(cmd.stdout + cmd.stderr,/private/);
  }
});

test('100 reproducible portfolios preserve all four paired outcomes', async () => {
  let seed = 593;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2**32;
  for (let round = 0; round < 100; round++) {
    const pairs = Array.from({ length: 50 }, () => ({
      expected: true, current_result: rand() < 0.8, candidate_result: rand() < 0.7, critical: rand() < 0.1
    }));
    const [row] = await run(pairs);
    assert.equal(row.checked, pairs.length);
    assert.equal(row.passed, pairs.filter(p => p.candidate_result).length);
    assert.equal(row.bothPass + row.regressions, pairs.filter(p => p.current_result).length);
    assert.equal(row.gains, pairs.filter(p => !p.current_result && p.candidate_result).length);
    assert.equal(row.critical, pairs.filter(p => p.critical && !p.candidate_result).length);
  }
});

test('the dashboard imports the demo and recommends only ticket routing', async () => {
  const { parse } = require('../src/usage');
  const { analyze } = require('../src/engine');
  const report = analyze(await demoUsage());
  assert.equal(report.requests,300);
  assert.equal(report.savings,2000000);
  assert.deepEqual(report.recommendations.map(row => row.task), ['Ticket routing']);
  assert.deepEqual(report.workloads.map(row => row.status).sort(),
    ['Critical failure', 'More samples needed', 'Recommend']);
});

test('the demo guide states what the demo really shows', async () => {
  const { readFileSync } = require('node:fs'), { parse } = require('../src/usage'), { analyze } = require('../src/engine'), { evidence } = require('../src/policy');
  const guide = readFileSync(require.resolve('../docs/demo.md'), 'utf8'), rows = await demoUsage();
  const at = threshold => new Map(analyze(rows, { limits: { minimum: 40, threshold } }).workloads.map(item => [item.task, { ...item, ...evidence(item, { minimum: 40, threshold }) }]));
  for (const item of at(0.9).values()) {
    const line = guide.split('\n').find(text => text.startsWith('| ' + item.task + ' | ' + item.stage + ' | ' + item.status + ' |'));
    assert.ok(line, item.task + ' should be ' + item.stage + ', ' + item.status);
    if (!item.critical) assert.ok(line.includes((item.bound * 100).toFixed(1) + '%'), item.task + ' supports ' + item.bound);
  }
  assert.deepEqual([0.95, 0.8, 0.78].map(threshold => [at(threshold).get('Ticket routing').stage, at(threshold).get('Invoice extraction').stage, at(threshold).get('Account changes').stage]),
    [['Promising', 'Not ready', 'Not ready'], ['Ready', 'Promising', 'Not ready'], ['Ready', 'Ready', 'Not ready']]);
});

async function demoUsage() {
  const records = [], rows = await evaluate(demo(), records);
  const usage = require('../src/usage');
  return usage.addChecks(usage.parse(csv(rows)), require('../src/checks').file(records)).rows;
}
