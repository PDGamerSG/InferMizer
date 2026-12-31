// Writes a Markdown readiness report for one workload: the decision, the evidence behind
// it, what is missing, and a gradual plan when a switch is supported.
const InferReport = (() => {
  const inPage = typeof InferEngine !== 'undefined';
  const engine = inPage ? InferEngine : require('./engine');
  const policy = inPage ? InferPolicy : require('./policy');
  const rollout = inPage ? InferRollout : require('./rollout');
  const { explain, checks, caution, costs } = inPage ? InferExplain : require('./explain');

  const usd = micros => '$' + (micros / 1e6).toLocaleString('en-US', micros && Math.abs(micros) < 10000
    ? { maximumSignificantDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(micros) < 1e6 ? 4 : 2 });
  const percent = (value, digits = 1) => (value * 100).toFixed(digits) + '%';
  const count = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');
  // Labels come from usage files. Escape them so they cannot add links, HTML or table cells.
  const safe = value => String(value).replace(/\s+/g, ' ').replace(/[\\`*_{}[\]<>()#+!|~&:@]/g, character => '\\' + character);

  function title(item, proof) {
    if (proof.reason === 'ending') return 'Choose another candidate';
    if (['recent', 'overlap'].includes(proof.reason)) return 'Wait';
    if (proof.stage === 'Ready') return 'Switch gradually to ' + safe(item.candidate);
    if (proof.stage === 'Not tested') return 'Test first';
    if (proof.stage === 'Promising') return 'Keep testing';
    return item.ending.current?.urgent ? 'Test another candidate' : 'Keep ' + safe(item.current);
  }

  /**
   * `rows` are the usage records and `key` is a workload key from the engine. `options` takes
   * the engine's `days` and `limits`, `rollout` settings and an optional `badAnswerCost` in dollars.
   */
  function markdown(rows, key, { rollout: settings, badAnswerCost, today = new Date().toISOString().slice(0, 10), ...options } = {}) {
    const limits = policy.check(options.limits);
    const result = engine.analyze(rows, { ...options, limits, today });
    const item = result.workloads.find(workload => workload.key === key);
    if (!item) throw new Error('Workload not found in this period');
    const proof = policy.evidence(item, limits);
    const { change } = item, ending = [item.ending.current, item.ending.candidate];
    const words = explain(item, limits);
    // Use this workload's own dates. Days without use still count towards its daily average.
    const dates = rows.filter(row => row.date >= result.start && row.employee === item.employee && row.team === item.team &&
      row.task === item.task && row.current === item.current && row.candidate === item.candidate).map(row => row.date).sort();
    const first = dates[0], last = dates.at(-1);
    const days = Math.round((Date.parse(last) - Date.parse(first)) / 86400000) + 1;
    const sides = item.ending.candidate?.urgent ? null : caution(item, limits, days);
    const estimate = sides?.breakEven && costs(item, badAnswerCost).text;
    const share = part => percent(part.passed / part.checked) + ' of ' + part.checked;

    const lines = ['# ' + safe(item.task) + ': ' + title(item, proof), '',
      safe(item.employee) + ', ' + safe(item.team) + '. ' + (days > 1 ? first + ' to ' + last : first) + '.', '', '> Made by a prototype. A person must read the answers and decide.', '', '**Decision:** ' + item.status + '. Estimated saving before retries and checks: ' + usd(item.savings) + '.', '',
      '**In plain words:** ' + safe(words.decision) + '. ' + safe(words.reason), '', '- What would change it: ' + safe(words.changes), '- More checks needed: ' + safe(checks(words)),
      ...(sides?.checked ? ['- Waiting: ' + safe(sides.wait)] : []),
      ...(sides ? ['- Risk: ' + safe(sides.risk)] : []),
      ...(estimate ? ['', sides.assumption, '', estimate, ...(sides.reminder ? ['', sides.reminder] : [])] : []), '',
      '| Measure | Current | Candidate |', '| --- | --- | --- |',
      '| Model | ' + safe(item.current) + ' | ' + safe(item.candidate) + ' |',
      '| Cost of ' + count(item.requests, 'request') + ' | ' + usd(item.cost) + ' | ' + usd(item.candidateCost) + ' |',
      ...(item.checked ? ['| Cost with failed answers repeated on the current model | ' + usd(item.cost) + ' | ' + usd(item.candidateCost + engine.redoCost(item)) + ' |'] : []),
      '| Cost per 1,000 requests | ' + usd(item.cost / item.requests * 1000) + ' | ' + usd(item.candidateCost / item.requests * 1000) + ' |', '',
      '## Evidence', '',
      '- Checks passed: ' + (item.checked ? engine.showCount(item.passed) + ' of ' + item.checked + ' (' + percent(proof.rate) + ')' : 'none yet'),
      '- Lowest pass rate supported at 95% confidence: ' + (item.checked ? percent(proof.bound) : 'unknown'),
      ...(item.compared > 1 ? ['- Candidates compared for this task: ' + item.compared + '. ' + (item.place > 1 ? 'This one was added after others had been checked, so it needs much stronger evidence than a first choice.' : 'Each one needs stronger evidence, because several candidates have several chances to look good by luck.')] : []),
      '- Critical failures: ' + item.critical,
      ...((inPage ? InferWorkloads : require('./workloads')).coverage(item) ? ['- ' + safe((inPage ? InferWorkloads : require('./workloads')).coverage(item))] : []),
      '- Change over time: ' + (change.status === 'Too few checks' ? 'too few checks to tell'
        : change.status.toLowerCase() + ' (latest ' + share(change.recent) + ', before ' + share(change.before) + ')')];

    if (ending.some(Boolean)) lines.push('', '## Models that end', '', ...ending.filter(Boolean).map(({ text, note, source }) => '- ' + safe(text) + ' ' + safe(note) + ' <' + source + '>'));

    const steps = rollout.plan(item, days, settings);
    if (steps.length) {
      lines.push('', '## Gradual plan', '', '| Share | Requests a day | Saving a day | Days at this step |', '| --- | --- | --- | --- |',
        ...steps.map(step => '| ' + percent(step.share, 0) + ' | ' + Math.round(step.requestsPerDay).toLocaleString('en-US') + ' | '
          + usd(step.savingPerDay) + ' | ' + step.daysNeeded + ' |'), '',
        'Move to the next step only while error rate, response time and answer quality stay healthy.');
    }
    lines.push('', '## Method', '',
      'A switch needs a lower cost, no critical failure, at least ' + count(limits.minimum, 'check') + ' and a supported pass rate of at least '
      + percent(limits.threshold, 0) + ' at 95% confidence, which stays valid however often you look. Checks that do not represent real use can still mislead. Every group of newest whole days with at least 100 checks must meet the goal. The estimated saving excludes checks and retries. The cost must still be lower if the current model repeats the failed share.');
    return lines.join('\n') + '\n';
  }
  return { markdown };
})();
if (typeof module !== 'undefined') module.exports = InferReport;
