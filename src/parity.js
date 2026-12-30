// Paired accuracy difference, candidate minus current. One test per workload.
const InferParity = (() => {
  const delta = 0.05;
  const fractions = [0.05, 0.15, 0.30, 0.50, 0.75, 0.95];
  const threshold = Math.log(20);

  // For E[Y | past] <= mu, lambda = b/(1+mu) keeps each factor >= 1-b.
  // Each product and their fixed average are nonnegative supermartingales
  // (martingales at equality). Ville bounds the chance of ever reaching 20 by 1/20.
  function logEvidence(gains, regressions, ties, mu) {
    const logs = fractions.map(b => gains * Math.log1p(b * (1 - mu) / (1 + mu)) +
      regressions * Math.log1p(-b) + ties * Math.log1p(-b * mu / (1 + mu)));
    const max = Math.max(...logs);
    return max + Math.log(logs.reduce((sum, x) => sum + Math.exp(x - max), 0) / logs.length);
  }

  function counts(order) {
    const result = { gains:0, regressions:0, bothPass:0, bothFail:0 };
    for (const y of order) {
      if (y === 1) result.gains++;
      else if (y === -1) result.regressions++;
      else if (y === 0) result.bothPass++; // Both kinds of tie have the same factor.
      else throw new Error('Expected paired differences of -1, 0 or 1');
    }
    return result;
  }

  function assess(input, margin = delta) {
    const { gains, regressions, bothPass, bothFail } = Array.isArray(input) ? counts(input) : input;
    const ties = bothPass + bothFail, checked = gains + regressions + ties;
    if (![gains, regressions, bothPass, bothFail, checked].every(x => Number.isSafeInteger(x) && x >= 0)) {
      throw new Error('Expected four nonnegative whole counts with a safe total');
    }
    if (!Number.isFinite(margin) || margin < 0 || margin >= 1) throw new Error('Expected 0 <= margin < 1');
    const evidence = mu => logEvidence(gains, regressions, ties, mu);
    const logWealth = evidence(-margin);
    // Each factor decreases or stays flat as mu rises. Keep the rejected end
    // as a conservative lower limit. Never evaluate the singular endpoint -1.
    let low = -1, high = 1;
    for (let i = 0; i < 52 && gains + ties > 0; i++) {
      const mid = (low + high) / 2;
      if (evidence(mid) >= threshold) low = mid; else high = mid;
    }
    return { checked, delta:margin, logWealth, low, approved:logWealth >= threshold };
  }

  return { assess, delta, logEvidence, threshold };
})();
if (typeof module !== 'undefined') module.exports = InferParity;
