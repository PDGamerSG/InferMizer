// Answers two questions about a quality policy: what would change under other limits,
// and how much more evidence a workload needs. The engine still makes every decision.
const InferPolicy = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');

  function check(limits) {
    const { minimum, threshold } = { ...engine.policy, ...limits };
    if (!Number.isInteger(minimum) || minimum < 1) throw new Error('Minimum checks must be a whole number of 1 or more');
    if (!(threshold > 0 && threshold < 1)) throw new Error('Quality target must be between 0 and 1');
    return { minimum, threshold };
  }

  const checksNeeded = (row, limits) => engine.checksNeeded(row, check(limits));

  function evidence(row, limits) {
    return engine.proof(row, check(limits));
  }

  // Workload totals already hold the check windows and all candidate start dates.
  const run = (rows, options, limits) => rows[0]?.tested
    ? engine.reconsider(rows, check(limits))
    : engine.analyze(rows, { ...options, limits: check(limits) });

  // Compare a trial policy with the current one over the same usage records.
  function compare(rows, trial, { base, ...options } = {}) {
    const before = run(rows, options, base), after = run(rows, options, trial);
    const recommended = result => new Set(result.recommendations.map(item => item.key));
    const a = recommended(before), b = recommended(after);
    return { before, after, savingsChange: after.savings - before.savings,
      added: after.recommendations.filter(item => !a.has(item.key)),
      removed: before.recommendations.filter(item => !b.has(item.key)) };
  }

  // Savings and recommendation count at each quality target, for a what-if chart.
  function sweep(rows, thresholds, { base, ...options } = {}) {
    return thresholds.map(threshold => {
      const result = run(rows, options, { ...base, threshold });
      return { threshold, savings: result.savings, recommendations: result.recommendations.length };
    });
  }

  return { check, checksNeeded, evidence, compare, sweep };
})();
if (typeof module !== 'undefined') module.exports = InferPolicy;
