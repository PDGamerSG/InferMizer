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
  const result=analyze(rows,{days:30});
  assert.equal(result.recommendations.length,7);
  assert.equal(result.workloads.length,13);
  assert.equal(result.people.length,10);
});
