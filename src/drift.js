// Detects whether a candidate's quality has changed. A long running total hides a recent
// drop, for example after a provider updates a model, so this compares two recent windows.
const InferDrift = (() => {
  const defaults = Object.freeze({ window: 50, minimum: 20 });

  // Wilson score interval at 95%.
  function interval(passed, total) {
    const z = 1.96, p = passed / total, scale = 1 + z*z / total;
    const center = (p + z*z / (2*total)) / scale;
    const margin = z * Math.sqrt((p*(1-p) + z*z / (4*total)) / total) / scale;
    return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) };
  }

  // Newcombe interval for the difference between two independent pass rates.
  function difference(recent, before) {
    const p1 = recent.passed / recent.checked, p2 = before.passed / before.checked;
    const a = interval(recent.passed, recent.checked), b = interval(before.passed, before.checked);
    return { change: p1 - p2,
      low: p1 - p2 - Math.hypot(p1 - a.low, b.high - p2),
      high: p1 - p2 + Math.hypot(a.high - p1, p2 - b.low) };
  }

  /**
   * Compare the newest checks of one workload with the checks before them. Records are daily
   * totals, so each window takes whole days until it holds enough checks. The result is
   * "Worse" or "Better" only when the 95% interval of the change excludes zero.
   */
  function detect(rows, options) {
    const { window, minimum } = { ...defaults, ...options };
    const days = rows.flatMap(row => row.checkDays ?? [row]).filter(row => row.checked).sort((a, b) => b.date.localeCompare(a.date));
    const total = days.reduce((sum, row) => sum + row.checked, 0);
    const size = Math.max(minimum, Math.min(window, Math.floor(total / 2)));
    let next = 0;
    const take = () => {
      const result = { checked: 0, passed: 0, critical: 0, from: '', to: '' };
      while (next < days.length && result.checked < size) {
        const { date } = days[next];
        // Never split a date between the windows.
        for (; next < days.length && days[next].date === date; next++) {
          for (const key of ['checked', 'passed', 'critical']) result[key] += days[next][key];
        }
        result.from = date;
        result.to ||= date;
      }
      return result;
    };
    const recent = take(), before = take();
    if (recent.checked < minimum || before.checked < minimum) return { status: 'Too few checks', recent, before };
    const result = difference(recent, before);
    const status = result.high < 0 ? 'Worse' : result.low > 0 ? 'Better' : 'Steady';
    // A worse answer in the earlier window must never lift a hold. Check
    // whether even a perfect earlier window could have triggered one.
    const held = failures => difference({ checked: recent.checked, passed: recent.checked - failures }, { checked: before.checked, passed: before.checked }).high < 0;
    const sensitive = held(recent.checked - recent.passed);
    // How many failures the newest window may have, to tell the reader what ends the hold.
    let allowed = 0;
    while (allowed < recent.checked && !held(allowed + 1)) allowed++;
    return { status, recent, before, sensitive, allowed, ...result };
  }

  // One result per workload, using the same grouping as the engine.
  function detectAll(rows, options) {
    const groups = new Map();
    for (const row of rows) {
      const key = JSON.stringify([row.employee, row.team, row.task, row.current, row.candidate]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return new Map([...groups].map(([key, list]) => [key, detect(list, options)]));
  }

  return { detect, detectAll, difference, interval, defaults };
})();
if (typeof module !== 'undefined') module.exports = InferDrift;
