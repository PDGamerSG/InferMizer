const checkedRows = require('./checked');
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
  const result = analyze(checkedRows(list));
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
  const result = analyze(checkedRows([row,{ ...row,date:'2026-12-26',checked:1,passed:0 }]));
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
    const result = analyze(checkedRows(list));
    assert.ok(result.projected>=0 && result.projected<=result.cost);
    for(const group of [result.series,result.models,result.people,result.workloads]){
      for(const key of ['cost','savings','requests']){
        assert.equal(group.reduce((sum,x)=>sum+x[key],0),result[key]);
      }
    }
  }
});

test('several candidates share the 5%, and a filter cannot hide one', () => {
  const other = (candidate, date) => ({ ...row, candidate, date, checked:40, passed:40 });
  const one = analyze(checkedRows([other('A', '2026-12-27')])).workloads[0];
  assert.deepEqual([one.compared, one.status], [1, 'Recommend']);
  const data = ['A', 'B', 'C', 'D'].map((name, i) => other(name, '2026-12-' + (10 + i)));
  const all = analyze(checkedRows(data)).workloads;
  const at = name => all.find(item => item.candidate === name);
  // A came first and keeps the full first part. The others came later and need much more.
  assert.deepEqual(['A', 'B', 'C', 'D'].map(name => [at(name).compared, at(name).place, at(name).status]),
    [[4, 1, 'Recommend'], [4, 2, 'More samples needed'], [4, 3, 'More samples needed'], [4, 4, 'More samples needed']]);
  const together = analyze(checkedRows(data.map(item => ({ ...item, date:'2026-12-10' })))).workloads;
  assert.deepEqual(together.map(item => [item.compared, item.place, item.status]), Array(4).fill([4, 1, 'More samples needed']));
  assert.equal(together[0].bound, sequence(40, 40, 0.0125).low);
  assert.equal(analyze(checkedRows(data), { days:1 }).workloads[0].compared, 4);
  // A candidate without checks, or one of another person, is no comparison.
  assert.equal(analyze([data[0], { ...data[1], checked:0, passed:0 }, { ...data[2], employee:'Ben' }]).workloads.find(w => w.candidate === 'A').compared, 1);
});
test('with the correction, the chance of any wrong approval stays under 5%', () => {
  let seed = 11;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const wrong = (candidates, compared) => {
    const need = [];
    for (let n = 40; n <= 500; n++) { let k = Math.max(0, (need[n - 1] ?? 41) - 1); while (k <= n && lowerBound(k, n, compared) < 0.9) k++; need[n] = k; }
    let runs = 0;
    for (let run = 0; run < 3000; run++) for (let c = 0, hit = false; c < candidates && !hit; c++) {
      for (let n = 1, passed = 0; n <= 500 && !hit; n++) { if (random() < 0.8999) passed++; hit = n >= 40 && passed >= need[n]; }
      if (hit) runs++;
    }
    return runs / 3000;
  };
  assert.ok(wrong(5, 1) > 0.1, 'without it, five candidates at the limit are far over 5%');
  assert.ok(wrong(5, 5) < 0.05);
});
test('a cheaper model that fails often saves nothing', () => {
  const dear = { ...row, cost:1000, candidateCost:900, checked:100, passed:89 };
  assert.equal(verdict(dear), 'No savings');
  assert.notEqual(verdict({ ...dear, candidateCost:800 }), 'No savings');
  assert.equal(verdict({ ...dear, checked:10, passed:8 }), 'More samples needed', 'too few checks say nothing about failures');
});
