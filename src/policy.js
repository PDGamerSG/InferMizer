// Answers two questions about a quality policy: what would change under other limits,
// and how much more evidence a workload needs. The engine still makes every decision.
const InferPolicy = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const LIMIT = 100000;

  function check(limits) {
    const { minimum, threshold } = { ...engine.policy, ...limits };
    if (!Number.isInteger(minimum) || minimum < 1) throw new Error('Minimum checks must be a whole number of 1 or more');
    if (!(threshold > 0 && threshold < 1)) throw new Error('Quality target must be between 0 and 1');
    return { minimum, threshold };
  }

  /**
   * Further checks needed if the pass rate stays where it is. Returns 0 when the evidence
   * is already sufficient, and null when no realistic amount would be: the measured rate
   * is at or below the target, or the total would exceed 100,000 checks.
   */
  function checksNeeded({ passed, checked, compared, penalty = compared }, limits) {
    const { minimum, threshold } = check(limits);
    if (!checked) return null;
    const rate = passed / checked;
    const clears = total => engine.lowerBound(rate * total, total, penalty) >= threshold;
    if (checked >= minimum && clears(checked)) return 0;
    if (rate <= threshold || !clears(LIMIT)) return null;
    let low = Math.max(checked, minimum), high = LIMIT;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (clears(middle)) high = middle; else low = middle + 1;
    }
    return low - checked;
  }

  // "Promising" separates a good rate with thin evidence from a genuinely low rate.
  function evidence(row, limits) {
    const policy = check(limits);
    const status = engine.verdict(row, policy);
    const needed = row.critical || engine.savesNothing(row, policy) ? null : checksNeeded(row, policy);
    const stage = status === 'Recommend' ? 'Ready'
      : needed > 0 ? 'Promising'
      : status === 'More samples needed' && !row.checked ? 'Not tested' : 'Not ready';
    return { status, stage, needed, rate: row.checked ? row.passed / row.checked : null,
      bound: engine.lowerBound(row.passed, row.checked, row.penalty ?? row.compared) };
  }

  // Compare a trial policy with the current one over the same usage records.
  function compare(rows, trial, { base, ...options } = {}) {
    const run = limits => engine.analyze(rows, { ...options, limits: check(limits) });
    const before = run(base), after = run(trial);
    const recommended = result => new Set(result.recommendations.map(item => item.key));
    const a = recommended(before), b = recommended(after);
    return { before, after, savingsChange: after.savings - before.savings,
      added: after.recommendations.filter(item => !a.has(item.key)),
      removed: before.recommendations.filter(item => !b.has(item.key)) };
  }

  // Savings and recommendation count at each quality target, for a what-if chart.
  function sweep(rows, thresholds, { base, ...options } = {}) {
    return thresholds.map(threshold => {
      const result = engine.analyze(rows, { ...options, limits: check({ ...base, threshold }) });
      return { threshold, savings: result.savings, recommendations: result.recommendations.length };
    });
  }

  return { check, checksNeeded, evidence, compare, sweep };
})();
if (typeof module !== 'undefined') module.exports = InferPolicy;
