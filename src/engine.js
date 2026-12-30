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
   * Several candidates for one task share the 5%, see `standing`.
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

  const lowerBound = (passed, total, penalty = 1) => sequence(passed, total, 0.05 / penalty).low;

  /**
   * How much stronger the evidence for one candidate must be, so that the chance of any wrong
   * approval for a task stays under 5%, however many candidates come, and whenever they come.
   * `since` is the day of the first check of a candidate. Those of the first day were chosen
   * together and share the first part of the 5% equally. Each later day gets a part of the rest.
   *
   * The first part costs less than 5%. The weight Beta(19, 1) lies above the target t only by
   * 1 - t^19. An approval needs a measured rate above t, where every rate below t explains the
   * results worse than t itself. So the part below t adds at most t^19 to the evidence, and
   * "evidence of 20" is really at least (20 - t^19) / (1 - t^19) from the part above t. That part
   * grows on average for no true rate up to t, so Ville's inequality bounds its error by the inverse.
   */
  function standing(tested, candidate, threshold = policy.threshold) {
    const days = [...new Set(tested.map(item => item.since))].sort(), own = tested.find(item => item.candidate === candidate);
    const place = own ? days.indexOf(own.since) + 1 : days.length + 1;
    const size = tested.filter(item => item.since === own?.since).length || 1;
    const compared = tested.length + (own ? 0 : 1);
    if (place <= 1) return { compared, place: 1, penalty: size };
    const below = threshold ** 19, rest = 0.05 - (1 - below) / (20 - below);
    const share = rest / ((place - 1) * place) / size; // 1/2 + 1/6 + 1/12 + ... is 1.
    return { compared, place, penalty: ((1 - below) / share + below) / 20 };
  }

  // What it costs to answer the failed share of all requests again with the current model.
  const redoCost = row => row.checked ? Math.round(row.cost * (row.checked - row.passed) / row.checked) : 0;
  // A cheap model that fails often can cost more than the model it replaces.
  const savesNothing = (row, limits = policy) => row.candidateCost >= row.cost ||
    (row.checked >= limits.minimum && row.candidateCost + redoCost(row) >= row.cost);

  function verdict(row, limits = policy) {
    if (row.critical) return 'Critical failure';
    if (savesNothing(row, limits)) return 'No savings';
    if (row.checked < limits.minimum) return 'More samples needed';
    const { low, high } = sequence(row.passed, row.checked, (limits.alpha ?? 0.05) / (row.penalty ?? row.compared ?? 1));
    if (low >= limits.threshold) return 'Recommend';
    // Only a range that lies completely under the target shows a miss. Otherwise it is still open.
    return high < limits.threshold ? 'Below quality target' : 'More samples needed';
  }

  /**
   * The person for whom the candidate clearly fails, or undefined. A good total can hide one: 1,010
   * of 1,050 looks fine when 40 of the failures belong to one person's 50 requests. The 5% is split
   * over all people, so that a large team does not lose a good model by chance.
   */
  function failing(people, limits = policy) {
    const checked = people.filter(person => person.checked);
    return checked.find(({ checked: total, passed }) => sequence(passed, total, 0.05 / checked.length).high < limits.threshold);
  }

  function accumulate(map, id, info, row) {
    if (!map.has(id)) map.set(id, { ...info, requests: 0, cost: 0, savings: 0 });
    const total = map.get(id);
    total.requests += row.requests;
    total.cost += row.cost;
    total.savings += row.savings || 0;
    return total;
  }

  /**
   * Input is validated by the usage adapter. A period ends on the last reported day and chooses which
   * spend to show. Quality always comes from all days: a shorter period could hide a critical failure,
   * and every new period would be another chance to approve a bad model by luck.
   */
  function analyze(rows, { days = 0, employee = '', limits = policy } = {}) {
    if (!rows.length) throw new Error('No usage records');
    const end = rows.reduce((d, row) => row.date > d ? row.date : d, '');
    const start = days ? new Date(Date.parse(end) - (days - 1) * 86400000).toISOString().slice(0, 10) : '';
    const groups = new Map();
    const daysMap = new Map();
    const people = new Map();
    const models = new Map();
    const daily = [];
    // Count the candidates over all days, so that a filter cannot hide a comparison.
    const tested = new Map(), place = row => JSON.stringify([row.employee, row.team, row.task, row.current]);
    for (const row of rows) {
      if (!row.checked) continue;
      if (!tested.has(place(row))) tested.set(place(row), new Map());
      const since = row.checkDays?.[0]?.date ?? row.date;
      const found = tested.get(place(row)), known = found.get(row.candidate) ?? { candidate: row.candidate, since, stated: 1 };
      if (since < known.since) known.since = since;
      known.stated = Math.max(known.stated, row.compared ?? 1);
      found.set(row.candidate, known);
    }
    const quality = new Map();
    for (const row of rows) {
      if (employee && employee !== row.employee) continue;
      const { employee: name, team, task, current, candidate } = row;
      const key = JSON.stringify([name, team, task, current, candidate]);
      const evidence = quality.get(key) ?? { checked: 0, passed: 0, critical: 0 };
      for (const field of ['checked', 'passed', 'critical']) evidence[field] += row[field];
      quality.set(key, evidence);
      if (row.date < start) continue;
      const group = accumulate(groups, key, { key, employee: name, team, task, current, candidate,
        checked: 0, passed: 0, critical: 0, candidateCost: 0 }, row);
      group.candidateCost += row.candidateCost;
      daily.push({ row, group });
    }
    let cost = 0, savings = 0, requests = 0;
    for (const item of groups.values()) {
      Object.assign(item, quality.get(item.key));
      const all = [...(tested.get(place(item))?.values() ?? [])];
      Object.assign(item, standing(all, item.candidate, limits.threshold));
      // A file can state that more candidates were compared than it holds.
      const stated = Math.max(1, ...all.map(other => other.stated));
      item.compared = Math.max(item.compared, stated);
      item.penalty = Math.max(item.penalty, stated);
      item.bound = lowerBound(item.passed, item.checked, item.penalty);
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

  return { analyze, policy, sequence, lowerBound, standing, redoCost, savesNothing, failing, verdict };
})();
if (typeof module !== 'undefined') module.exports = InferEngine;
