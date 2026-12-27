'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { convert } = require('./cost');

const prices = {
  big:{ input:'2.5', cachedInput:1, output:8, candidate:'small' },
  small:{ input:1, cachedInput:'0.50', output:3 }
};
const row = { date:'2026-12-27', employee:'u22', team:'Engineering', task:'Coding', model:'big',
  inputTokens:1000, cachedInputTokens:200, outputTokens:100, reasoningTokens:30 };
const data = (...changes) => changes.map(x => JSON.stringify({...row,...x})).join('\n');

test('group daily costs, charging cached input separately and reasoning only once', () => {
  const csv = convert(data({},{}),prices);
  assert.equal(csv,'date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical\n' +
    '2026-12-27,u22,Engineering,Coding,big,small,2,0.006000,0.002400,0,0,0\n');
});

test('tasks, employees and dates stay separate, commas and quotes are escaped', () => {
  const csv = convert(data({}, { task:'Code, "review"' }, { employee:'u34' }, { date:'2026-12-26' }), prices);
  assert.equal(csv.trim().split('\n').length,5);
  assert.ok(csv.includes('"Code, ""review"""'));
});

test('round only after aggregating small fractional costs', () => {
  const tiny = {inputTokens:1,cachedInputTokens:1,outputTokens:0,reasoningTokens:0};
  assert.ok(convert(data(tiny,tiny),prices).includes(',2,0.000002,0.000001,0,0,0'));
});

test('reject empty, malformed or inconsistent usage data', () => {
  for (const input of ['', 'bad', 'null', data({ date:'2026-02-30' }), data({ cachedInputTokens:1001 }),
    data({ reasoningTokens:101 }), data({inputTokens:1.5}), data({}, {team:'Elsewhere'})]) {
    assert.throws(() => convert(input,prices));
  }
});

test('reject missing, self-referencing and malformed rates', () => {
  for (const change of [{candidate:'big'}, {candidate:'missing'}, {input:null}, {input:-1},
    {cachedInput:undefined}, {output:'0.0000001'}]) {
    assert.throws(() => convert(data({}),{...prices,big:{...prices.big,...change}}));
  }
});

test('reject formula-style labels and unsupported lengths', () => {
  for (const label of ['+3','-4','@name','=34',' =34','a\rb','', 'x'.repeat(81)]) {
    assert.throws(() => convert(data({employee:label}),prices));
    assert.throws(() => convert(data({}),{...prices,[label]:prices.big}));
  }
  assert.ok(convert(data({task:'x'.repeat(80)}),prices));
});

test('CLI rejects invalid rate files without exposing usage data', () => {
  const result = spawnSync(process.execPath,[require.resolve('./cost'), __filename],{input:data({}),encoding:'utf8'});
  assert.equal(result.status,1);
  assert.equal(result.stdout,'');
  assert.ok(!result.stderr.includes('u22'));
});

test('metered usage alone can never qualify a candidate', () => {
  const {parse} = require('../src/usage');
  const {analyze} = require('../src/engine');
  const result = analyze(parse(convert(data(...Array(100).fill({})),prices)));
  assert.equal(result.requests,100);
  assert.equal(result.cost,300000);
  assert.equal(result.savings,0);
  assert.equal(result.workloads[0].status,'More samples needed');
});
