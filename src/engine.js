// Browser and Node share the same pure calculations. Monetary values are USD micros.
const InferEngine = (() => {
  const policy = Object.freeze({ minimum: 40, threshold: 0.90 });

  // ln of the gamma function (Lanczos approximation), for positive numbers.
  const lanczos = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -0.000005395239384953];
  function logGamma(x) {
    const sum = lanczos.reduce((total, c, i) => total + c / (x + 1 + i), 1.000000000190015);
    return (x + 0.5) * Math.log(x + 5.5) - (x + 5.5) + Math.log(2.5066282746310005 * sum / x);
  }
  const logBeta = (a, b) => logGamma(a) + logGamma(b) - logGamma(a + b);

  /**
   * The range of true pass rates that the checks still allow, at 95% confidence. It holds for
   * all looks together, so a team can read it after every check. An ordinary interval cannot:
   * it is wrong more often the more often somebody looks. (Beta-binomial confidence sequence
   * with a Beta(19, 1) weight, which is narrowest near a pass rate of 95%.)
   * For several comparisons, callers can split the default 0.05 error allowance among them.
   */
  function sequence(passed, total, alpha = 0.05) {
    if (!total) return { low: 0, high: 1 };
    const failed = total - passed, rate = passed / total;
    const mix = logBeta(19 + passed, 1 + failed) - logBeta(19, 1) - Math.log(1 / alpha);
    const allowed = p => mix < (passed ? passed * Math.log(p) : 0) + (failed ? failed * Math.log(1 - p) : 0);
    // The allowed rates are one range around the measured rate, so halving finds each end.
    const end = far => {
      let inside = rate, outside = far;
      for (let i = 0; i < 40; i++) {
        const middle = (inside + outside) / 2;
        if (allowed(middle)) inside = middle; else outside = middle;
      }
      return inside;
    };
    return { low: passed ? end(0) : 0, high: failed ? end(1) : 1 };
  }

  const lowerBound = (passed, total) => sequence(passed, total).low;

  function verdict(row, limits = policy) {
    if (row.critical) return 'Critical failure';
    if (row.candidateCost >= row.cost) return 'No savings';
    if (row.checked < limits.minimum) return 'More samples needed';
    const { low, high } = sequence(row.passed, row.checked, limits.alpha);
    if (low >= limits.threshold) return 'Recommend';
    // Only a range that lies completely under the target shows a miss. Otherwise it is still open.
    return high < limits.threshold ? 'Below quality target' : 'More samples needed';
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

  return { analyze, policy, sequence, lowerBound, verdict };
})();
if (typeof module !== 'undefined') module.exports = InferEngine;
