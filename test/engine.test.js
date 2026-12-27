const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, lowerBound, verdict } = require('../src/engine');

const row = { date:'2026-12-27', employee:'Ana', team:'Sales', task:'Email',
  current:'Big', candidate:'Small', requests:200, cost:500, candidateCost:100,
  checked:100, passed:99, critical:0 };

test('Wilson interval uses the lower end of a two-sided 95% interval', () => {
  assert.equal(lowerBound(0,0), 0);
  assert.ok(Math.abs(lowerBound(99,100)-0.9455125)<0.00001);
});
for (const [name, change, result] of [
  ['accept sufficient evidence', {}, 'Recommend'],
  ['accept minimum sample', { checked:40, passed:40 }, 'Recommend'],
  ['withhold small samples', { checked:39, passed:39 }, 'More samples needed'],
  ['withhold missing checks', { checked:0, passed:0 }, 'More samples needed'],
  ['reject critical failures', { critical:1 }, 'Critical failure'],
  ['reject marginal quality', { passed:95 }, 'Below quality target'],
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
