// Plans a gradual switch to a smaller model and judges each step on its own traffic.
// It gives advice only: the person or gateway that controls routing applies it.
const InferRollout = (() => {
  const defaults = Object.freeze({ steps: Object.freeze([0.1, 0.25, 0.5, 1]), requests: 50, errorRate: 0.05, latencyRatio: 1.5 });

  // Nobody notices a smaller difference. Without this, 6 instead of 2 milliseconds would end a good switch.
  const noticed = 200;

  function settings(options) {
    const result = { ...defaults, ...options };
    const { steps, requests, errorRate, latencyRatio } = result;
    if (!Array.isArray(steps) || !steps.length || steps.length > 20 ||
        steps.some((step, i) => !(step > 0 && step <= 1) || (i && step <= steps[i - 1]))) {
      throw new Error('Steps must be 1 to 20 increasing shares, up to 100%');
    }
    if (!Number.isInteger(requests) || requests < 1) throw new Error('Requests per step must be a whole number of 1 or more');
    if (!(errorRate >= 0 && errorRate < 1)) throw new Error('Error limit must be from 0 up to 1');
    if (!(latencyRatio === 0 || latencyRatio >= 1)) throw new Error('Latency limit must be 0 (off) or at least 1');
    return result;
  }

  /**
   * The plan for one recommended workload: what each step moves, saves and needs. `days` is
   * the number of days behind the workload totals. A workload without a recommendation has
   * no plan, so the quality rule cannot be skipped here.
   */
  function plan(item, days, options) {
    const { steps, requests } = settings(options);
    if (item.status !== 'Recommend') return [];
    if (!(days > 0)) throw new Error('Days must be more than 0');
    const daily = item.requests / days, saving = (item.cost - item.candidateCost) / days;
    return steps.map(share => ({ share, requestsPerDay: daily * share, savingPerDay: saving * share,
      daysNeeded: Math.max(1, Math.ceil(requests / (daily * share))) }));
  }

  const rate = side => side.requests ? side.errors / side.requests : 0;
  const text = value => (value * 100).toFixed(1) + '%';

  /**
   * How strongly the errors speak for a rate above `limit`: 1 means not at all. It can be read
   * after every request, and exceeds 20 by chance in at most 5% of healthy steps.
   */
  function errorEvidence(errors, requests, limit) {
    if (limit >= 1) return 0;
    const parts = [0.025, 0.05, 0.1, 0.2, 0.5].map(k => {
      const worse = limit + (1 - limit) * k;
      return Math.exp((errors ? errors * Math.log(worse / limit) : 0) + (requests - errors) * Math.log((1 - worse) / (1 - limit)));
    });
    return parts.reduce((sum, value) => sum + value, 0) / parts.length;
  }

  function count(side, name) {
    const { requests = 0, errors = 0, p95 } = side || {};
    if (![requests, errors].every(n => Number.isSafeInteger(n) && n >= 0) || errors > requests) {
      throw new Error('Invalid ' + name + ' request counts');
    }
    return { requests, errors, p95: p95 > 0 ? p95 : 0 };
  }

  /**
   * Decide what to do at the current step from traffic seen since that step began.
   * `verdict` is the engine's latest status for the workload and `drift` the latest drift
   * status. Returns { action, reason }, where action is roll back, hold, advance or complete.
   */
  function guard({ step, candidate, current, verdict, drift }, options) {
    const { steps, requests, errorRate, latencyRatio } = settings(options);
    if (!Number.isInteger(step) || step < 0 || step >= steps.length) throw new Error('Unknown step');
    const small = count(candidate, 'candidate'), large = count(current, 'current model');
    const result = (action, reason) => ({ action, reason, share: action === 'roll back' ? 0
      : action === 'advance' ? steps[step + 1] : steps[step] });

    // Failed quality checks end the rollout. Thin evidence, by contrast, only pauses it.
    if (verdict === 'Critical failure' || verdict === 'Below quality target') {
      return result('roll back', 'Quality checks no longer support the smaller model: ' + verdict.toLowerCase() + '.');
    }
    // A shared outage must not count against the candidate, so its limit is never
    // stricter than the error rate of the current model on enough traffic.
    const limit = Math.max(errorRate, large.requests >= requests ? rate(large) : 0);
    // A clear failure ends the step early, but never on fewer than 20 requests (or the step's
    // own minimum), and only on strong evidence, so that one unlucky request cannot decide it.
    if (small.requests >= Math.min(20, requests) && errorEvidence(small.errors, small.requests, limit) >= 20) {
      return result('roll back', 'Error rate ' + text(rate(small)) + ' is clearly above the ' + text(limit) + ' limit.');
    }
    if (small.requests < requests) {
      return result('hold', small.requests + ' of ' + requests + ' requests seen at this step.');
    }
    if (latencyRatio && large.p95 && large.requests >= requests && small.p95 > latencyRatio * large.p95 && small.p95 - large.p95 > noticed) {
      return result('roll back', 'Slow responses: p95 is ' + (small.p95 / large.p95).toFixed(1) + ' times that of the current model.');
    }
    if (verdict && verdict !== 'Recommend') return result('hold', 'The workload is not recommended right now: ' + verdict.toLowerCase() + '.');
    if (rate(small) > limit) {
      return result('hold', 'Error rate ' + text(rate(small)) + ' is above the ' + text(limit) + ' limit, but the evidence is not clear yet.');
    }
    if (step === steps.length - 1) return result('complete', 'The last step is healthy. Keep checking answers.');
    return result('advance', 'Healthy over ' + small.requests + ' requests. Move to ' + Math.round(steps[step + 1] * 100) + '%.');
  }

  return { plan, guard, errorEvidence, defaults };
})();
if (typeof module !== 'undefined') module.exports = InferRollout;
