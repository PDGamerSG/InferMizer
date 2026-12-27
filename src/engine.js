// Browser and Node share the same pure calculations. Monetary values are USD micros.
const InferEngine = (() => {
  const policy = Object.freeze({ minimum: 40, threshold: 0.90 });

  function lowerBound(passed, total) {
    if (!total) return 0;
    const z = 1.96;
    const p = passed / total;
    return (p + z*z / (2*total) -
      z * Math.sqrt((p*(1-p) + z*z/(4*total)) / total)) / (1 + z*z/total);
  }

  function verdict(row, limits = policy) {
    if (row.critical) return 'Critical failure';
    if (row.candidateCost >= row.cost) return 'No savings';
    if (row.checked < limits.minimum) return 'More samples needed';
    if (lowerBound(row.passed, row.checked) < limits.threshold) return 'Below quality target';
    return 'Recommend';
  }

  function accumulate(map, id, info, row) {
    if (!map.has(id)) map.set(id, { ...info, requests: 0, cost: 0, savings: 0 });
    const total = map.get(id);
    total.requests += row.requests;
    total.cost += row.cost;
    total.savings += row.savings || 0;
    return total;
  }

  // Input is validated by the usage adapter. Date windows end on the last reported day.
  function analyze(rows, { days = 0, employee = '', limits = policy } = {}) {
    if (!rows.length) throw new Error('No usage records');
    const end = rows.reduce((d, row) => row.date > d ? row.date : d, '');
    const start = days ? new Date(Date.parse(end) - (days - 1) * 86400000).toISOString().slice(0, 10) : '';
    const groups = new Map();
    const daysMap = new Map();
    const people = new Map();
    const models = new Map();
    const daily = [];
    for (const row of rows) {
      if (row.date < start || (employee && employee !== row.employee)) continue;
      const { employee: name, team, task, current, candidate } = row;
      const key = JSON.stringify([name, team, task, current, candidate]);
      const group = accumulate(groups, key, { key, employee: name, team, task, current, candidate,
        checked: 0, passed: 0, critical: 0, candidateCost: 0 }, row);
      for (const field of ['checked','passed','critical','candidateCost']) group[field] += row[field];
      daily.push({ row, group });
    }
    let cost = 0, savings = 0, requests = 0;
    for (const item of groups.values()) {
      item.bound = lowerBound(item.passed, item.checked);
      item.status = verdict(item, limits);
      item.savings = item.status === 'Recommend' ? item.cost - item.candidateCost : 0;
      const person = accumulate(people, item.employee, {
        employee: item.employee, team: item.team, suggested: 0, workloads: 0
      }, item);
      person.workloads++;
      if (item.savings) person.suggested++;
      accumulate(models, item.current, { model: item.current }, item);
      cost += item.cost;
      savings += item.savings;
      requests += item.requests;
    }
    for (const { row, group } of daily) {
      const day = accumulate(daysMap, row.date, { date: row.date }, row);
      if (group.savings) day.savings += row.cost - row.candidateCost;
    }
    const bySavings = (a, b) => b.savings - a.savings || b.cost - a.cost;
    const workloads = [...groups.values()].sort(bySavings);
    return {
      cost, savings, projected: cost - savings, requests, end, start,
      workloads, recommendations: workloads.filter(x => x.savings > 0),
      people: [...people.values()].sort(bySavings),
      models: [...models.values()].sort((a,b) => b.cost - a.cost),
      series: [...daysMap.values()].sort((a,b) => a.date.localeCompare(b.date))
    };
  }

  return { analyze, policy, lowerBound, verdict };
})();
if (typeof module !== 'undefined') module.exports = InferEngine;
