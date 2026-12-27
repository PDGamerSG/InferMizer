// Pure calculations for the landing page, kept apart from the page so Node can test them.
const InferLanding = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');

  // Monthly cost before and after a switch, in USD micros. Prices are USD per 1,000 requests.
  // Returns null for input that cannot be a cost or a count.
  function estimate({ requests, current, smaller, share }) {
    if (![requests, current, smaller, share].every(n => Number.isFinite(n) && n >= 0) || share > 1) return null;
    const cost = requests * current * 1000;
    const saving = Math.max(0, requests * share * (current - smaller) * 1000);
    return { cost, saving, kept: cost - saving };
  }

  // The lower bound at each number of checks if the pass rate stays the same.
  function curve(rate, most) {
    return Array.from({ length: most }, (_, i) => ({ checks: i + 1, bound: engine.lowerBound(rate * (i + 1), i + 1) }));
  }

  return { estimate, curve };
})();
if (typeof module !== 'undefined') module.exports = InferLanding;
