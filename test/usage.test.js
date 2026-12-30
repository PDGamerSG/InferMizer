const test = require('node:test');
const assert = require('node:assert/strict');
const {parse,demoCSV,exportReport,header} = require('../src/usage');
const {analyze} = require('../src/engine');
const row = '2026-12-01,User A,Support,FAQ,Big,Small,500,12.24,3.002001,50,49,0';
const read = body=>parse(header+'\n'+body);
test('round trip sample, quotes, commas and precise amounts',()=>{
  const rows = read(row.replace('User A','"User, ""A"""'));
  assert.equal(rows[0].employee,'User, "A"');
  assert.equal(rows[0].candidateCost,3002001);
  assert.match(exportReport(analyze(rows).workloads), /"User, ""A"""/);
});
for (const [name,bad] of [
  ['duplicates',row+'\n'+row], ['nonexistent date',row.replace('12-01','02-31')],
  ['formulas',row.replace('FAQ','=2+2')], ['overclaim',row.replace('49,0','49,2')],
  ['negative costs',row.replace('12.24','-1')],['ambiguous model',row.replace('Big','Small')],
  ['missing data',''],['excess precision',row.replace('12.24','1.2345678')],
  ['too many checks',row.replace('500','40')],['malformed quotes',row.replace('FAQ','"FAQ')],
  ['conflicting teams',row+'\n'+row.replace('Support','Other').replace('FAQ','Review')]
]) test('reject '+name,()=>assert.throws(()=>read(bad)));
test('demo is reproducible and contains recommendations and holds',()=>{
  const rows=parse(demoCSV());
  assert.equal(rows.length,1170);
  assert.equal(demoCSV(),demoCSV());
  const result=analyze(require('./checked')(rows),{days:30});
  assert.equal(result.recommendations.length,7);
  assert.equal(result.workloads.length,13);
  assert.equal(result.people.length,10);
});
const {addChecks} = require('../src/usage');
const spend = '2026-12-01,User A,Support,FAQ,Big,Small,5000,5000,500,0,0,0', graded = '2026-12-20,User A,Support,FAQ,Big,Small,50,0.45,0.05,50,50,0';
test('checks join the real bill instead of replacing it',()=>{
  const usage = read(spend), {rows,...added} = addChecks(usage, read(graded)), result = analyze(rows);
  assert.deepEqual(added,{workloads:1,checks:50,already:0,critical:0,unknown:0,estimate:500e6,measured:555555556});
  assert.equal(result.cost,5000e6);
  assert.equal(result.workloads[0].status, 'Totals only');
  assert.equal(result.savings,0);
  const checks = require('./checked')(read(graded)).records;
  assert.equal(analyze(addChecks(usage, checks).rows).savings,5000e6-555555556,'the measured cost replaces the estimate');
  assert.equal(result.requests,5000);
  assert.equal(result.end,'2026-12-01');
  assert.equal(usage[0].checked,0,'the opened usage must not change');
});
test('the same checks never count twice, but a new critical failure does',()=>{
  const once = addChecks(read(spend), read(graded)).rows, twice = addChecks(once, read(graded));
  assert.deepEqual(twice.rows,once);
  assert.equal(twice.already,1);
  const bad = addChecks(once, read(graded.replace('50,50,0','50,49,1')));
  assert.equal(bad.critical,1);
  assert.equal(analyze(bad.rows).workloads[0].status,'Critical failure');
});
test('checks for other people or models are reported and not used',()=>{
  const {rows,...added} = addChecks(read(spend), read(graded.replace('User A','User B')+'\n'+graded.replace('Small','Medium').replace('12-20','12-21')));
  assert.deepEqual(added,{workloads:0,checks:0,already:0,critical:0,unknown:100,estimate:0,measured:0});
  assert.equal(rows[0].checked,0);
});
test('checks land on the nearest earlier day, so quality over time stays readable',()=>{
  const {rows} = addChecks(read(spend+'\n'+spend.replace('12-01','12-10')), read(graded.replace('12-20','12-05')+'\n'+graded+'\n'+graded.replace('12-20','11-20')));
  assert.deepEqual(rows.map(r=>r.checked),[100,50]);
});
test('a model with a lower price but longer answers turns out to be dearer',()=>{
  // The estimate used equal token counts. On 60 real requests the smaller model wrote and reasoned more.
  const {rows,estimate,measured} = addChecks(read(spend), read('2026-12-01,User A,Support,FAQ,Big,Small,60,1.20,1.50,60,60,0'));
  assert.deepEqual([estimate,measured],[500e6,6250e6]);
  assert.equal(analyze(rows).workloads[0].status,'No savings');
});
test('fewer than 20 compared requests do not replace the estimate',()=>{
  const {rows} = addChecks(read(spend), read('2026-12-01,User A,Support,FAQ,Big,Small,19,0.19,0.10,19,19,0'));
  assert.equal(rows[0].candidateCost,500e6);
});
test('the number of compared models travels with the checks',()=>{
  const file = rest => parse(header+',compared\n'+rest), row = graded+',4';
  assert.equal(file(row)[0].compared,4);
  assert.equal(addChecks(read(spend),file(row)).rows[0].compared,4);
  assert.equal(read(graded)[0].compared,undefined);
  for (const bad of [graded,graded+',0',graded+',101',graded+',x']) assert.throws(()=>file(bad));
});
