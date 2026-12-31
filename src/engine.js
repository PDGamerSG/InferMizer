// Browser and Node share the same pure calculations. Monetary values are USD micros.
const InferEngine = (() => {
  const policy = Object.freeze({ minimum: 40, threshold: 0.90 });

  const showCount = n => (Number.isInteger(n) ? '' : 'about ') + Math.floor(n).toLocaleString('en-US');
  const wait = item => item.hold.needed === 1 ? 'One good answer would end the wait.' : item.hold.needed + ' good answers in a row would end the wait.';
  const otherFailure = item => 'This model made ' + item.otherCritical + ' serious mistake' + (item.otherCritical === 1 ? '' : 's') + ' for another person.';
  const repeats = 'Repeated questions count once, with their average.';

  // "Large", "large " and the same letters in full width are one name. Otherwise a mistake under one would not block the
  // other. "m²" and "m2" stay apart.
  const fold = name => name.normalize('NFC').replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).trim().toLowerCase().replace(/\s+/g, ' ');
  /** Gives each name the spelling that was seen first, apart for tasks, models and people. */
  function names() {
    const make = () => {
      const first = new Map(), known = new Map();
      return name => {
        if (known.has(name)) return known.get(name);
        const id = fold(name);
        if (!first.has(id)) first.set(id, name);
        known.set(name, first.get(id));
        return first.get(id);
      };
    };
    return { task: make(), model: make(), person: make() };
  }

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

  // Whether the whole range lies under the target. The same answer as `sequence(...).high < threshold`, without the search.
  function misses(passed, total, threshold, alpha = 0.05) {
    const failed = total - passed;
    return total > 0 && passed < threshold * total && logBeta(19 + passed, 1 + failed) - logBeta(19, 1) - Math.log(1 / alpha)
      >= (passed ? passed * Math.log(threshold) : 0) + failed * Math.log(1 - threshold);
  }
  const supports = (bound, threshold) => bound >= threshold;
  const lowerBound = (passed, total, penalty = 1) => sequence(passed, total, 0.05 / penalty).low;

  /**
   * How much stronger the evidence for one candidate must be, so that the chance of any wrong
   * approval for a task stays under 5%, however many candidates come, and whenever they come.
   * `since` is the day of the first check of a candidate. Those of the first day were chosen
   * together and share the first part of the 5% equally. With k candidates before a later day and
   * m on it, that day shares 1/k - 1/(k+m) of the rest equally. The differences telescope
   * to at most one, and moving an earlier trial to an earlier date buys no extra share.
   *
   * The first part costs less than 5%. The weight Beta(19, 1) lies above the target t only by
   * 1 - t^19. An approval needs a measured rate above t, where every rate below t explains the
   * results worse than t itself. So the part below t adds at most t^19 to the evidence, and
   * "evidence of 20" is really at least (20 - t^19) / (1 - t^19) from the part above t. That part
   * grows on average for no true rate up to t, so Ville's inequality bounds its error by the inverse.
   */
  function standing(tested, candidate, threshold = policy.threshold, version) {
    const days = [...new Set(tested.map(item => item.since))].sort(), own = tested.find(item => item.candidate === candidate && item.version === version);
    const place = own ? days.indexOf(own.since) + 1 : days.length + 1;
    const size = tested.filter(item => item.since === own?.since).length || 1;
    const compared = tested.length + (own ? 0 : 1);
    if (place <= 1) return { compared, place: 1, penalty: size };
    const below = threshold ** 19, rest = 0.05 - (1 - below) / (20 - below);
    const earlier = own ? tested.filter(item => item.since < own.since).length : tested.length;
    const share = rest / (earlier * (earlier + size));
    return { compared, place, penalty: ((1 - below) / share + below) / 20 };
  }

  // What it costs to answer the failed share of all requests again with the current model.
  const redoCost = row => row.checked ? Math.round(row.cost * (row.checked - row.passed) / row.checked) : 0;
  /**
   * Further checks needed if the pass rate stays where it is. Returns 0 when the evidence
   * is already sufficient, and null when no realistic amount would be: the measured rate
   * is at or below the target, or the total would exceed 100,000 checks.
   */
  function checksNeeded({ passed, checked, compared, penalty = compared }, limits) {
    const { minimum, threshold } = limits;
    if (!checked) return null;
    const rate = passed / checked;
    const clears = total => lowerBound(rate * total, total, penalty) >= threshold;
    if (checked >= minimum && clears(checked)) return 0;
    if (rate <= threshold || !clears(100000)) return null;
    let low = Math.max(checked, minimum), high = 100000;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (clears(middle)) high = middle; else low = middle + 1;
    }
    return low - checked;
  }

  /** The fewest further answers that could be enough if all of them are good, or null when 500 are not. */
  function fewest(row, limits = policy) {
    const { checked, passed, penalty = 1, checkDays } = row;
    if (row.views || row.dailyTotals || row.pending) return null;
    for (let more = Math.max(1, limits.minimum - checked); more <= 500; more++) {
      if (sequence(passed + more, checked + more, (limits.alpha ?? 0.05) / penalty).low < limits.threshold) continue;
      // New questions on a new day must cover retries and end any recent hold too.
      const days = checkDays && [...checkDays, { date: '9999-12-31', checked: more, passed: more, critical: 0 }];
      const result = decide({ ...row, checked: checked + more, passed: passed + more, checkDays: days }, limits);
      if (result.status === 'Recommend') return more;
      if (result.reason !== 'retry' && result.reason !== 'recent' && result.status !== 'More samples needed') return null;
    }
    return null;
  }

  // Recent failures. Test every group of newest whole days. Adding a failure can never
  // push a bad day out of all the groups that included it.
  // The groups do not depend on the goal, and one view asks for twenty goals.
  const grouped = new WeakMap();
  function newest(days) {
    const known = grouped.get(days);
    if (known?.size === days.length) return known.groups;
    const sorted = [...days].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0), groups = [];
    let checked = 0, bad = 0;
    for (const [i, day] of sorted.entries()) {
      checked += day.checked;
      bad += day.checked - day.passed;
      if (sorted[i + 1]?.date !== day.date) groups.push({ from: day.date, checked, bad });
    }
    grouped.set(days, { size: days.length, groups });
    return groups;
  }
  function recent(days, threshold) {
    if (!days) return;
    const groups = newest(days);
    // `more` good answers in a row join every group. A group below 100 counts only if it proves a rate
    // under the goal, such as 30 failures in a row. One more failure can only add to each group.
    const allowed = size => Math.floor((1 - threshold) * size + 1e-9);
    const holds = ({ checked: size, bad: wrong }, more = 0) => size + more >= 100 ? wrong > allowed(size + more) : misses(size + more - wrong, size + more, threshold);
    const hold = groups.find(group => holds(group));
    if (!hold) return;
    // From 100 more answers on, every group is large, and this many good ones are enough for all of them.
    const most = Math.max(...groups.map(group => Math.ceil((group.bad - 1e-9) / (1 - threshold)) - group.checked));
    let needed = 1;
    while (needed < Math.min(most, 100) && groups.some(group => holds(group, needed))) needed++;
    return { ...hold, allowed: allowed(hold.checked), needed: needed < 100 ? needed : most };
  }

  // Dates and counts enter here once. A policy sweep can reuse the two windows,
  // but must recalculate the allowance for later candidates at each target.
  /** A `veto` comes with a checks file. It knows more than the checks, so it can turn a yes into a no and nothing else. */
  function decide(row, limits = policy) {
    const answer = weigh(row, limits);
    return row.veto && answer.status === 'Recommend' ? { ...answer, status: row.veto.status, reason: 'veto', savings: 0 } : answer;
  }
  function weigh(row, limits) {
    if (row.views) {
      const answers = row.views.map(view => {
        const input = { ...view, ending: row.ending, unmatched: row.unmatched, otherCritical: row.otherCritical, critical: Math.max(view.critical, row.critical) };
        return { ...input, ...decide(input, limits) };
      });
      const answer = answers.find(a => a.status !== 'Recommend') ?? answers.reduce((a, b) => a.savings < b.savings ? a : b);
      return { ...answer, tied: answers.length };
    }
    const answer = assess(row, limits);
    const totals = row.dailyTotals;
    if (!totals || ['Critical failure', 'Below quality target', 'Model ending'].includes(answer.status)) return answer;
    const disagree = why => ({ ...answer, newer: undefined, fall: undefined, ...why, status: 'Totals disagree', reason: 'disagree', savings: 0 });
    const other = one(totals, limits);
    if (other.status === 'Below quality target') return disagree();
    // Good single checks do not answer a newer version or a recent fall that only the totals show.
    if (totals.newer) return disagree({ newer: totals.newer });
    if (answer.status === 'Recommend' && other.hold) return disagree({ fall: other.hold });
    return answer;
  }

  function assess(row, limits) {
    const all = one(row, limits);
    if (row.judgeProof) all.judgeProof = judgeSupport(row.judgeProof, row, limits, all.penalty);
    if (!row.sureView || row.critical || row.otherCritical || row.unmatched || all.reason === 'ending') return all;
    if (all.judgeProof?.proven) return all;
    const sure = one({ ...row, ...row.sureView }, limits);
    if (all.status === 'Recommend' && sure.status === 'Recommend' || all.reason === 'recent' && sure.reason === 'recent') return all;
    if (['price','free','cost'].includes(all.reason)) return all;
    if (sure.status === 'Below quality target') return { ...all, status: sure.status, reason: sure.reason, weak: sure.weak, savings: 0 };
    return { ...all, status: 'Judge not checked', reason: 'judge', savings: 0 };
  }

  function comparison(row, limits) {
    const { tested } = row;
    const rank = tested ? standing(tested, row.candidate, limits.threshold, row.single ? row.version : undefined) : {};
    const stated = tested ? tested.reduce((n, item) => Math.max(n, item.stated ?? 1), row.planned ?? 1) : row.compared ?? 1;
    // A backdated failure cannot buy a later candidate the first day's allowance.
    const later = row.firstPass && rank.compared > 1 ? standing(tested.map(t =>
      t.candidate === row.candidate && t.version === row.version ? { ...t, since: row.firstPass } : t),
      row.candidate, limits.threshold, row.version).penalty : 1;
    const penalty = tested ? Math.max(rank.penalty, stated, later) : row.penalty ?? stated;
    const compared = Math.max(rank.compared ?? 1, stated);
    return { ...rank, compared, penalty };
  }

  /**
   * Lowest pass rate supported once the judge's own mistakes are counted. Each group holds
   * pairs with the same grade: `size` pairs, of which a person labelled `labels` and accepted
   * `passed`. Labels must be a random sample within a group. Without labels a group counts as
   * failed. Each group uses the same allowance as the candidate at this goal.
   */
  function stratifiedLower(groups, penalty = 1, bound = lowerBound) {
    const total = groups.reduce((sum, group) => sum + group.size, 0);
    if (!total) return { rate: 0, low: 0 };
    const parts = groups.filter(group => group.size).map(({ size, passed, labels }) => ({ weight: size / total, rate: labels ? passed / labels : 0, low: bound(passed, labels, penalty) }));
    const sum = f => parts.reduce((value, part) => value + f(part), 0);
    const rate = sum(part => part.weight * part.rate);
    const spread = Math.sqrt(sum(part => (part.weight * (part.rate - part.low)) ** 2) + 1.96 ** 2 * sum(part => part.weight * (part.rate - rate) ** 2) / total);
    return { rate, low: Math.max(0, rate - spread) };
  }

  // Each calibration builds fresh groups. A sweep can reuse their rate until
  // the allowance changes, but must compare it with every new goal.
  const judgeRates = new WeakMap();
  function judgeSupport(proof, row, limits = policy, penalty = comparison(row, limits).penalty) {
    const cached = judgeRates.get(proof.groups);
    const low = cached?.penalty === penalty ? cached.low : stratifiedLower(proof.groups, penalty).low;
    if (cached?.penalty !== penalty) judgeRates.set(proof.groups, { penalty, low });
    return { ...proof, low, proven: proof.usable && supports(low, limits.threshold) };
  }

  function one(row, limits) {
    const { checked, passed, candidateCost, cost, people, checkDays, ending } = row;
    const rank = comparison(row, limits), { penalty } = rank;
    const { low, high } = sequence(passed, checked, (limits.alpha ?? 0.05) / penalty);
    const change = row.change ?? (checkDays && drift().detect(checkDays));
    const weak = people && failing(people, limits);
    const rate = checked ? passed / checked : null;
    const price = candidateCost >= cost;
    const retry = candidateCost + redoCost(row) - cost;
    const hold = recent(checkDays, limits.threshold);
    const evidence = { hold, ...rank, bound: low, high, rate, change, weak,
      position: rate > limits.threshold ? 'just above' : rate === limits.threshold ? 'exactly' : 'under',
      supported: low >= limits.threshold, cheaper: !price, equal: retry === 0 };
    const result = (status, reason) => ({ ...evidence, status, reason, savings: status === 'Recommend' ? cost - candidateCost : 0 });
    if (row.critical) return result('Critical failure', 'critical');
    if (row.otherCritical) return result('Critical failure', 'other');
    if (row.unmatched) return result('Critical failure', 'unmatched');
    if (ending?.candidate?.urgent) return result('Model ending', 'ending');
    if (weak) return result('Below quality target', 'person');
    if (row.noGrades) return result('Judge not checked', 'judge');
    if (row.unknownCost) return result('Cost unknown', 'cost');
    if (price) return result('No savings', cost ? 'price' : 'free');
    if (checked >= limits.minimum && retry >= 0) return result('No savings', 'retry');
    if (checked < limits.minimum) return result('More samples needed', checked ? 'minimum' : 'empty');
    if (low < limits.threshold) {
      const best = row.pending ? sequence(row.possible ?? passed + row.pending, checked, (limits.alpha ?? 0.05) / penalty).high : high;
      return best < limits.threshold ? result('Below quality target', 'low') : result('More samples needed', 'uncertain');
    }
    if (hold) return result('Recent failures', 'recent');
    if (row.overlap) return result('Check overlapping totals', 'overlap');
    if (row.totalsOnly) return result('Totals only', 'totals');
    return result('Recommend', 'ready');
  }

  // After a switch two questions matter: is there a doubt, and is it clear? See evaluation/monitor.js for the choice of the
  // numbers. One bad answer alone is no doubt. At a doubt somebody reads `more` answers at once, and again, up to `most` in one week.
  // With every copy of a question counted, `clear` is a doubt and `copies` a clear fall. That is about 14 more bad copies than usual.
  const watching = Object.freeze({ doubt: 1.1, clear: 5, copies: 15, more: 25, most: 100 });
  /**
   * A running sum over the tables since the switch, the oldest first, each as { good, bad }. It compares a model halfway
   * between the goal and perfect (95 of 100) with one as far under the goal (85 of 100). A bad answer adds, a good one takes a
   * little away, and it never goes below zero, so a long good time hides nothing. Returns the sum, the answers since it last
   * was zero as `checked` and `bad`, and `end`: how many good answers in a row bring it under `doubt`. A sum of `clear` is a
   * fall and stays one, whatever comes later, so the sum stops there, and `later` says how many tables followed.
   */
  function fallSum(tables, { threshold } = policy, { doubt = watching.doubt, clear = watching.clear } = {}) {
    const fine = (1 + threshold) / 2, fallen = 2 * threshold - fine, worse = Math.log((1 - fallen) / (1 - fine)), better = Math.log(fallen / fine);
    let sum = 0, checked = 0, bad = 0, later = tables.length;
    for (const table of tables) {
      later--;
      sum += table.bad * worse + table.good * better;
      checked += table.good + table.bad;
      bad += table.bad;
      if (sum <= 1e-9) sum = checked = bad = 0;
      if (sum >= clear) break;
    }
    return { sum, checked, bad, later, end: sum < doubt ? 0 : Math.floor((sum - doubt) / -better + 1e-9) + 1 };
  }

  /**
   * Does a yes from before a switch still hold? `item` is a decided row, `version` the one that got the yes, and `fall` the
   * running sum over the answers since the switch. `copies` is the same sum with every copy of a question.
   * back: the quality speaks against it. version: the answers now come from another one. cost: it saves nothing, perhaps
   * because of a typing error, so nobody should remember it. closer: a doubt, more answers are needed now.
   */
  function afterSwitch(item, version, fall, { threshold } = policy, copies = fall) {
    if (item.critical || item.status === 'Critical failure') return 'back';
    // Answers of an unknown version count as failed beside known ones. So look at the version before the failures.
    if ((item.version ?? null) !== (version ?? null)) return 'version';
    if (['Below quality target', 'Totals disagree', 'Model ending'].includes(item.status) || item.checked && item.high < threshold || fall.sum >= watching.clear || copies.sum >= watching.copies) return 'back';
    if (item.status === 'No savings') return 'cost';
    // Many bad copies can have one cause, so they count once. But nobody should call that a good week.
    return fall.sum >= watching.doubt || copies.sum >= watching.clear ? 'closer' : 'holds';
  }

  const verdict = (row, limits) => decide(row, limits).status;
  const savesNothing = (row, limits) => verdict({ ...row, critical: 0 }, limits) === 'No savings';
  const drift = () => typeof InferDrift !== 'undefined' ? InferDrift : require('./drift');
  function notices(current, candidate, today = new Date().toISOString().slice(0, 10)) {
    const { notice } = typeof InferRetirements !== 'undefined' ? InferRetirements : require('./retirements');
    return { current: notice(current, today), candidate: notice(candidate, today) };
  }

  function proof(row, limits) {
    const answer = decide(row, limits);
    const needed = answer.status === 'Recommend' ? 0 : answer.status === 'More samples needed'
      ? checksNeeded({ ...row, penalty: answer.penalty }, limits) : null;
    const stage = needed === 0 ? 'Ready' : needed > 0 ? 'Promising' : answer.reason === 'empty' ? 'Not tested' : 'Not ready';
    return { ...answer, stage, needed };
  }

  function reconsider(items, limits) {
    const workloads = items.map(item => ({ ...item, ...decide(item, limits) })).sort(bySavings);
    const recommendations = workloads.filter(item => item.savings);
    return { workloads, recommendations, savings: recommendations.reduce((n, item) => n + item.savings, 0) };
  }

  // Versions are opaque. Use the first name in code point order for a same-day tie.
  // Unknown answers can never supply passes once a version is known.
  function versions(records) {
    const latest = new Map();
    const name = row => row.candidateModel ?? row.candidate;
    const version = row => row.candidateModel ? row.candidate.version : row.version;
    for (const row of records) {
      const id = version(row), old = latest.get(name(row));
      if (id && (!old || row.date > old.date || (row.date === old.date && id < old.id))) {
        latest.set(name(row), { date: row.date, id });
      }
    }
    const state = row => {
      const id = latest.get(name(row))?.id;
      return !id || version(row) === id ? 'current' : version(row) ? 'older' : 'unknown';
    };
    return Object.assign(state, { latest: candidate => latest.get(candidate) });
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

  const bySavings = (a, b) => b.savings - a.savings || b.cost - a.cost;

  // A script is a diagnostic subgroup, independent of cost.
  function quality(row, limits, compared) {
    const { low, high } = sequence(row.passed, row.checked, 0.05 / compared);
    const state = row.critical || high < limits.threshold ? 'failing'
      : row.checked >= limits.minimum && low >= limits.threshold ? 'supported' : 'unproven';
    return { bound: low, state };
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
  // Trials from the usage file join the trials of the single checks. A total without a version is the same trial.
  // The own trial keeps the date of its checks, because a later place needs more of them.
  function tried({ candidate, tested, planned }, { stated, trials }) {
    const all = [...tested];
    for (const trial of trials.values()) {
      const known = all.findIndex(t => t.candidate === trial.candidate && (!trial.version || t.version === trial.version));
      if (known < 0) all.push(trial);
      else if (trial.candidate !== candidate && trial.since < all[known].since) all[known] = { ...all[known], since: trial.since };
    }
    return { tested: all, planned: Math.max(planned, stated) };
  }

  function analyze(rows, { days = 0, employee = '', limits = policy, today } = {}) {
    if (!rows.length) throw new Error('No usage records');
    const end = rows.reduce((d, row) => row.date > d ? row.date : d, '');
    const start = days ? new Date(Date.parse(end) - (days - 1) * 86400000).toISOString().slice(0, 10) : '';
    const groups = new Map();
    const daysMap = new Map();
    const people = new Map();
    const models = new Map();
    const daily = [];
    // A period or person filter must never select an old version or hide a comparison.
    const tested = new Map(), quality = new Map(), tries = new Map();
    const place = row => JSON.stringify([row.employee, row.task, row.current]);
    const reader = rows.records && (typeof InferChecks !== 'undefined' ? InferChecks : require('./checks'));
    const singles = reader && reader.workspace(rows, limits);
    const identity = row => JSON.stringify([row.employee, row.task, row.current, row.candidate]);
    const checks = rows.flatMap(row => row.checkDays ?? (row.checked || row.version ? [row] : []));
    const version = versions(checks);
    const unmatched = [...(rows[0].unmatched ?? [])];
    if (singles) {
      const known = new Set(rows.map(identity));
      for (const [id, item] of singles) if (!known.has(id) && item.critical) unmatched.push(item);
    }
    for (const row of rows) {
      const { employee: name, team, task, current, candidate } = row;
      const key = JSON.stringify([name, team, task, current, candidate]);
      const evidence = quality.get(identity(row)) ?? { checked: 0, passed: 0, critical: 0, checkDays: [], excluded: 0, unknown: 0 };
      quality.set(identity(row), evidence);
      // The usage file can say how many models were compared, or name others. Single checks must count them too.
      const seen = tries.get(place(row)) ?? { stated: 1, trials: new Map() };
      tries.set(place(row), seen);
      seen.stated = Math.max(seen.stated, row.compared ?? 1);
      for (const day of row.checkDays ?? [row]) {
        if (!day.checked && !day.version) continue;
        seen.stated = Math.max(seen.stated, day.compared ?? 1);
        const trial = JSON.stringify([candidate, day.version]), first = seen.trials.get(trial);
        if (day.checked && !(first?.since <= day.date)) seen.trials.set(trial, { candidate, version: day.version, since: day.date });
        const state = version(day);
        if (state === 'current' && day.version) evidence.version = day.version;
        if (state === 'older') evidence.excluded += day.checked - day.critical;
        if (state === 'unknown') evidence.unknown += day.checked;
        const checked = state === 'older' ? day.critical : day.checked;
        if (!checked) continue;
        const passed = state === 'current' ? day.passed : 0;
        evidence.checked += checked;
        evidence.passed += passed;
        evidence.critical += day.critical;
        if (day.overlap) evidence.overlap = true;
        evidence.checkDays.push({ date: day.date, checked, passed, critical: day.critical });
        if (!tested.has(place(row))) tested.set(place(row), new Map());
        const found = tested.get(place(row)), known = found.get(candidate) ?? { candidate, since: day.date, stated: 1 };
        if (day.date < known.since) known.since = day.date;
        known.stated = Math.max(known.stated, day.compared ?? 1, row.compared ?? 1);
        found.set(candidate, known);
      }
      if (row.date < start || employee && employee !== name) continue;
      const group = accumulate(groups, key, { key, employee: name, team, task, current, candidate, candidateCost: 0 }, row);
      group.candidateCost += row.candidateCost;
      daily.push({ row, group });
    }
    // Count each person once across teams, before filtering spend or people.
    const taskKey = row => JSON.stringify([row.task, row.current, row.candidate]);
    const blocks = new Map();
    for (const [id, total] of quality) {
      const count = Math.max(total.critical, singles?.get(id)?.critical ?? 0);
      if (!count) continue;
      const key = JSON.stringify(JSON.parse(id).slice(1));
      blocks.set(key, (blocks.get(key) ?? 0) + count);
    }
    let cost = 0, savings = 0, requests = 0;
    for (const item of groups.values()) {
      const total = quality.get(identity(item)), single = singles?.get(identity(item));
      const trials = [...(tested.get(place(item))?.values() ?? [])];
      if (single) {
        // Keep the original counts and price for a fresh decision at each goal.
        const last = version.latest(item.candidate), active = (single.views ?? [single]).map(view => view.version);
        // A usage row can name a newer version before anyone checked it.
        const newer = last && !active.includes(last.id) && (!single.version || last.date >= single.newest) ? last.id : undefined;
        const dailyTotals = (total.checked || newer) && { ...item, ...total, tested: trials, totalsOnly: true, ...(newer && { newer }) };
        const forBill = view => ({ ...view, ...tried(view, tries.get(place(item))), cost: item.cost, requests: item.requests, candidateCost: reader.price(item, view),
          critical: Math.max(total.critical, view.critical), totalsCritical: total.critical, dailyTotals });
        const priced = forBill(single);
        if (single.views) priced.views = single.views.map(forBill);
        Object.assign(item, priced);
      } else {
        Object.assign(item, total, { totalsOnly: true });
        item.tested = trials;
      }
      item.unmatched = unmatched.reduce((count, row) => count + (row.task === item.task && row.current === item.current && row.candidate === item.candidate ? row.critical : 0), 0);
      item.otherCritical = (blocks.get(taskKey(item)) ?? 0) - item.critical + item.unmatched;
      item.ending = notices(item.current, item.candidate, today);
      Object.assign(item, decide(item, limits));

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
    // Allocate the chosen version's saving. Round cumulative amounts once
    // so the daily chart agrees with the headline down to the last micro.
    const spent = new Map();
    for (const { row, group } of daily) {
      const day = accumulate(daysMap, row.date, { date: row.date }, row);
      if (!group.savings) continue;
      const before = spent.get(group) ?? 0, after = before + row.cost;
      const share = amount => Math.round(amount / group.cost * group.savings);
      day.savings += share(after) - share(before);
      spent.set(group, after);
    }
    const workloads = [...groups.values()].sort(bySavings);
    return {
      unmatched, cost, savings, projected: cost - savings, requests, end, start,
      workloads, recommendations: workloads.filter(x => x.savings > 0),
      people: [...people.values()].sort(bySavings),
      models: [...models.values()].sort((a,b) => b.cost - a.cost),
      series: [...daysMap.values()].sort((a,b) => a.date.localeCompare(b.date))
    };
  }

  return { recentFailures: recent, watching, fallSum, afterSwitch, fold, names, showCount, wait, repeats, otherFailure, analyze, decide, quality, supports, stratifiedLower, judgeSupport, proof, checksNeeded, fewest, reconsider, versions, notices, policy, sequence, lowerBound, standing, redoCost, savesNothing, failing, verdict };
})();
if (typeof module !== 'undefined') module.exports = InferEngine;
