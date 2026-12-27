const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, lowerBound, sequence, verdict } = require('../src/engine');

const row = { date:'2026-12-27', employee:'Ana', team:'Sales', task:'Email',
  current:'Big', candidate:'Small', requests:200, cost:500, candidateCost:100,
  checked:100, passed:99, critical:0 };

test('the range matches independently calculated values', () => {
  for (const [passed, total, low, high] of [[40,40,0.9019,1],[41,42,0.8574,0.9997],[285,300,0.9034,0.9790],[150,200,0.6200,0.8552]]) {
    const range = sequence(passed, total);
    assert.ok(Math.abs(range.low - low) < 5e-5 && Math.abs(range.high - high) < 6e-5, JSON.stringify([passed, total, range]));
    assert.equal(lowerBound(passed, total), range.low);
  }
  assert.deepEqual(sequence(0, 0), { low:0, high:1 });
  for (const [passed, total] of [[0,1],[0,1e6],[1e6,1e6],[9e5,1e6]]) { const { low, high } = sequence(passed, total); assert.ok(low >= 0 && low <= passed / total && high >= passed / total && high <= 1); }
});
test('reading the result after every check rarely accepts a model below the target', () => {
  let seed = 7, wrong = 0;
  const random = () => { seed = (Math.imul(seed, 48271) >>> 0) % 2147483647; return seed / 2147483647; };
  for (let run = 0; run < 400; run++) {
    let passed = 0;
    for (let n = 1; n <= 300; n++) {
      if (random() < 0.89) passed++;
      if (n >= 40 && verdict({ checked:n, passed, critical:0, cost:2, candidateCost:1 }) === 'Recommend') { wrong++; break; }
    }
  }
  assert.ok(wrong / 400 <= 0.05, wrong + ' of 400');
});
for (const [name, change, result] of [
  ['accept sufficient evidence', {}, 'Recommend'],
  ['accept minimum sample', { checked:40, passed:40 }, 'Recommend'],
  ['withhold small samples', { checked:39, passed:39 }, 'More samples needed'],
  ['withhold missing checks', { checked:0, passed:0 }, 'More samples needed'],
  ['reject critical failures', { critical:1 }, 'Critical failure'],
  ['keep an open question open', { passed:95 }, 'More samples needed'],
  ['one failure is not proof of low quality', { checked:42, passed:41 }, 'More samples needed'],
  ['reject clearly low quality', { passed:75 }, 'Below quality target'],
  ['reject more expensive candidate', { candidateCost:600 }, 'No savings'],
  ['reject equal cost', { candidateCost:500 }, 'No savings']
]) test(name, () => assert.equal(verdict({ ...row, ...change }), result));

test('tasks and employees do not share evidence', () => {
  const list = [row, { ...row, employee:'Bea', passed:30 }, { ...row, task:'Code', critical:1 }];
  const result = analyze(list);
  assert.equal(result.people.length,2);
  assert.equal(result.workloads.length,3);
  assert.equal(result.recommendations.length,1);
  assert.equal(result.projected,1100);
  assert.equal(analyze(list,{employee:'Bea'}).savings,0);
});
test('window has an inclusive start in UTC and anchors to latest input', () => {
  const list = [row, ...['20','21'].map(d => ({...row,date:'2026-12-'+d}))];
  const result = analyze(list,{days:7});
  assert.equal(result.cost,1000);
  assert.equal(result.series[0].date,'2026-12-21');
  assert.equal(result.series[1].date,'2026-12-27');
});
test('combine actual sample counts before judging individual days', () => {
  const result = analyze([row,{ ...row,date:'2026-12-26',checked:1,passed:0 }]);
  assert.equal(result.savings,800);
  assert.equal(result.series[0].savings,400);
});
test('reject empty input', () => assert.throws(() => analyze([])));
test('100 deterministic portfolios reconcile across all summaries', () => {
  let seed = 109;
  const rand = n => (seed = (Math.imul(1664525,seed)+1013904223)>>>0) % n;
  for (let i=0;i<100;i++) {
    const list = Array.from({length:60},(_,j)=>({...row, employee:'User '+j,
      date:'2026-12-'+String(1+rand(27)).padStart(2,'0'), passed:rand(101),
      candidateCost:rand(700),cost:rand(1000)}));
    const result = analyze(list);
    assert.ok(result.projected>=0 && result.projected<=result.cost);
    for(const group of [result.series,result.models,result.people,result.workloads]){
      for(const key of ['cost','savings','requests']){
        assert.equal(group.reduce((sum,x)=>sum+x[key],0),result[key]);
      }
    }
  }
});
