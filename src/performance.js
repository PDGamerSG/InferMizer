// Speed and cost of two models on the same requests, from stored answer pairs.
const InferPerformance = (() => {
  const known = n => Number.isFinite(n) && n >= 0;

  function percentile(values, share) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] : null;
  }

  function median(sorted) {
    const middle = sorted.length >> 1;
    return sorted.length ? sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2 : null;
  }

  // The interval uses ranks only, so a few very slow answers cannot distort it.
  function difference(values) {
    const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
    const rank = Math.floor((n - 1.96 * Math.sqrt(n)) / 2);
    return { median: median(sorted), low: n >= 10 ? sorted[Math.max(0, rank - 1)] : null, high: n >= 10 ? sorted[Math.min(n - 1, n - rank)] : null };
  }

  /**
   * One item per task and model pair. A failed call has no useful time or cost, so times and
   * costs use only the pairs where both models answered. Failed calls are counted separately.
   * `change.median` is milliseconds: negative means the candidate is faster.
   */
  function summarize(pairs) {
    const groups = new Map();
    for (const pair of pairs) {
      const key = JSON.stringify([pair.task, pair.currentModel, pair.candidateModel]);
      if (!groups.has(key)) groups.set(key, { task: pair.task, current: pair.currentModel, candidate: pair.candidateModel, list: [] });
      groups.get(key).list.push(pair);
    }
    return [...groups.values()].map(({ list, ...names }) => {
      const answered = list.filter(pair => !pair.current.error && !pair.current.cut && !pair.candidate.error && !pair.candidate.cut);
      const timed = answered.filter(pair => known(pair.current.milliseconds) && known(pair.candidate.milliseconds));
      const priced = answered.filter(pair => known(pair.current.costMicros) && known(pair.candidate.costMicros));
      const side = name => {
        const times = timed.map(pair => pair[name].milliseconds);
        const cost = priced.reduce((sum, pair) => sum + pair[name].costMicros, 0);
        return { failed: list.filter(pair => pair[name].error || pair[name].cut).length, p50: percentile(times, 0.5), p95: percentile(times, 0.95),
          costPerThousand: priced.length ? cost / priced.length * 1000 : null };
      };
      const current = side('current'), candidate = side('candidate');
      return { ...names, pairs: list.length, timed: timed.length, priced: priced.length, currentStats: current, candidateStats: candidate,
        change: difference(timed.map(pair => pair.candidate.milliseconds - pair.current.milliseconds)),
        costChange: current.costPerThousand ? candidate.costPerThousand / current.costPerThousand - 1 : null };
    });
  }
  return { summarize, percentile, difference };
})();
if (typeof module !== 'undefined') module.exports = InferPerformance;
