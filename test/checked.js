// Make independent examples for tests that specify the exact counts per day.
module.exports = function checked(rows) {
  const result = rows.map(row => ({ ...row, checked: 0, passed: 0, critical: 0 }));
  result.records = rows.flatMap(({ date, employee, team, task, current, candidate, version, checked, passed, critical, cost, candidateCost }, index) =>
    Array.from({ length: checked }, (_, i) => {
      const id = (index * 1000000 + i).toString(16).padStart(16, '0');
      return { type: 'check', v: 1, id, family: id, date, employee, team, task, current, candidate, version,
        outcome: i < passed ? 'pass' : 'fail', critical: i >= checked - critical, basis: 'rule', sure: true,
        costMicros: Math.floor(cost * (i + 1) / checked) - Math.floor(cost * i / checked),
        candidateCostMicros: Math.floor(candidateCost * (i + 1) / checked) - Math.floor(candidateCost * i / checked) };
    }));
  return result;
};

module.exports.decisions = rows => require('../src/checks').decide(module.exports(rows.map(row => ({
  date: '2026-12-01', employee: 'A', team: 'T', ...row
}))).records);
