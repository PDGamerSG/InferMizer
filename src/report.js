// Writes a Markdown readiness report for one workload: the decision, the evidence behind
// it, what is missing, and a gradual plan when a switch is supported.
const InferReport = (() => {
  const inPage = typeof InferEngine !== 'undefined';
  const engine = inPage ? InferEngine : require('./engine');
  const policy = inPage ? InferPolicy : require('./policy');
  const drift = inPage ? InferDrift : require('./drift');
  const rollout = inPage ? InferRollout : require('./rollout');
  const { notice } = inPage ? InferRetirements : require('./retirements');
  const { explain, checks, caution } = inPage ? InferExplain : require('./explain');

  const usd = micros => '$' + (micros / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2,
    maximumFractionDigits: micros && Math.abs(micros) < 1e6 ? 4 : 2 });
  const percent = (value, digits = 1) => (value * 100).toFixed(digits) + '%';
  const count = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');
  // Labels come from usage files. Escape them so they cannot add links, HTML or table cells.
  const safe = value => String(value).replace(/\s+/g, ' ').replace(/[\\`*_{}[\]<>()#+!|~&:@]/g, character => '\\' + character);

  function decision(item, proof, change, limits) {
    const target = percent(limits.threshold, 0);
    if (item.critical) return ['Keep ' + safe(item.current), count(item.critical, 'critical failure') + ' in ' + count(item.checked, 'check') + '. This blocks a switch at any quality target.'];
    if (item.candidateCost >= item.cost) return ['Keep ' + safe(item.current), 'The candidate does not cost less for this workload.'];
    if (engine.savesNothing(item, limits)) return ['Keep ' + safe(item.current), 'The candidate costs less for each request, but answering its failed share again with the current model costs more than the switch saves.'];
    if (proof.stage === 'Not tested') return ['Test first', 'No candidate answers have been checked. At least ' + limits.minimum + ' are needed.'];
    if (proof.stage === 'Promising') return ['Keep testing', 'The measured rate is above ' + target + ', but the evidence is thin. About ' + count(proof.needed, 'more check') + ' at the same rate would be enough.'];
    if (proof.stage === 'Not ready') return ['Keep ' + safe(item.current), 'The measured rate does not support the ' + target + ' target.'];
    if (change.status === 'Worse') return ['Wait', 'The overall evidence is sufficient, but recent quality has fallen. Find the cause before switching.'];
    return ['Switch gradually to ' + safe(item.candidate), 'The evidence supports a pass rate of at least ' + percent(proof.bound) + ', above the ' + target + ' target.'];
  }

  /**
   * `rows` are the usage records and `key` is a workload key from the engine. `options` takes
   * the engine's `days` and `limits`, and `rollout` settings for the plan.
   */
  function markdown(rows, key, { rollout: settings, today = new Date().toISOString().slice(0, 10), ...options } = {}) {
    const limits = policy.check(options.limits);
    const result = engine.analyze(rows, { ...options, limits });
    const item = result.workloads.find(workload => workload.key === key);
    if (!item) throw new Error('Workload not found in this period');
    const proof = policy.evidence(item, limits);
    const change = drift.detectAll(rows).get(key);
    const ending = [item.current, item.candidate].map(model => notice(model, today)), gone = ending[1]?.urgent;
    const words = explain(item, limits, { change, ending: { current: ending[0], candidate: ending[1] } });
    const [title, reason] = gone ? ['Choose another candidate', 'The vendor stops or replaces the candidate, so its evidence does not last.'] : decision(item, proof, change, limits);
    // Use this workload's own dates. Days without use still count towards its daily average.
    const dates = rows.filter(row => row.date >= result.start && row.employee === item.employee && row.team === item.team &&
      row.task === item.task && row.current === item.current && row.candidate === item.candidate).map(row => row.date).sort();
    const first = dates[0], last = dates.at(-1);
    const days = Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1;
    const sides = gone ? null : caution(item, limits, days);
    const share = part => percent(part.passed / part.checked) + ' of ' + part.checked;

    const lines = ['# ' + safe(item.task) + ': ' + title, '',
      safe(item.employee) + ', ' + safe(item.team) + '. ' + (days > 1 ? first + ' to ' + last : first) + '.', '', '> Made by a prototype. A person must read the answers and decide.', '', reason, '',
      '**In plain words:** ' + safe(words.decision) + '. ' + safe(words.reason), '', '- What would change it: ' + safe(words.changes), '- More checks needed: ' + safe(checks(words)), ...(sides ? ['- Waiting: ' + safe(sides.wait), '- Risk: ' + safe(sides.risk)] : []), '',
      '| Measure | Current | Candidate |', '| --- | --- | --- |',
      '| Model | ' + safe(item.current) + ' | ' + safe(item.candidate) + ' |',
      '| Cost of ' + count(item.requests, 'request') + ' | ' + usd(item.cost) + ' | ' + usd(item.candidateCost) + ' |',
      ...(item.checked ? ['| Cost with failed answers repeated on the current model | ' + usd(item.cost) + ' | ' + usd(item.candidateCost + engine.redoCost(item)) + ' |'] : []),
      '| Cost per 1,000 requests | ' + usd(item.cost / item.requests * 1000) + ' | ' + usd(item.candidateCost / item.requests * 1000) + ' |', '',
      '## Evidence', '',
      '- Checks passed: ' + (item.checked ? item.passed + ' of ' + item.checked + ' (' + percent(proof.rate) + ')' : 'none yet'),
      '- Lowest pass rate supported at 95% confidence: ' + (item.checked ? percent(proof.bound) : 'unknown'),
      ...(item.compared > 1 ? ['- Candidates compared for this task: ' + item.compared + '. ' + (item.place > 1 ? 'This one was added after others had been checked, so it needs much stronger evidence than a first choice.' : 'Each one needs stronger evidence, because several candidates have several chances to look good by luck.')] : []),
      '- Critical failures: ' + item.critical,
      '- Change over time: ' + (change.status === 'Too few checks' ? 'too few checks to tell'
        : change.status.toLowerCase() + ' (latest ' + share(change.recent) + ', before ' + share(change.before) + ')')];

    if (ending.some(Boolean)) lines.push('', '## Models that end', '', ...ending.filter(Boolean).map(({ text, note, source }) => '- ' + safe(text) + ' ' + safe(note) + ' <' + source + '>'));

    const steps = gone || change.status === 'Worse' ? [] : rollout.plan(item, days, settings);
    if (steps.length) {
      lines.push('', '## Gradual plan', '', '| Share | Requests a day | Saving a day | Days at this step |', '| --- | --- | --- | --- |',
        ...steps.map(step => '| ' + percent(step.share, 0) + ' | ' + Math.round(step.requestsPerDay).toLocaleString('en-US') + ' | '
          + usd(step.savingPerDay) + ' | ' + step.daysNeeded + ' |'), '',
        'Move to the next step only while error rate, response time and answer quality stay healthy.');
    }
    lines.push('', '## Method', '',
      'A switch needs a lower cost, no critical failure, at least ' + count(limits.minimum, 'check') + ' and a supported pass rate of at least '
      + percent(limits.threshold, 0) + ' at 95% confidence, which stays valid however often you look. Checks that do not represent real use can still mislead. Savings are for the recorded requests and exclude the cost of checking.');
    return lines.join('\n') + '\n';
  }
  return { markdown };
})();
if (typeof module !== 'undefined') module.exports = InferReport;
