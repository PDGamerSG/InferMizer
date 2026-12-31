// What the workspace says about workloads: which to show, what each result means and what
// to do next. No page access here, so Node can test it. The engine makes every decision.
const InferWorkloads = (() => {
  const inPage = typeof InferEngine !== 'undefined';
  const policy = inPage ? InferPolicy : require('./policy');
  const engine = inPage ? InferEngine : require('./engine');
  const { usd, percent, plural, day } = inPage ? InferUI : require('./ui');

  const views = ['overview', 'workloads', 'target', 'plan', 'people'];
  const stages = ['Ready', 'Promising', 'Not ready', 'Not tested'];

  // "#workloads/3" opens the third workload of the file. Returns null for any other hash.
  function route(hash) {
    const [, view, number] = /^#([a-z]+)(?:\/(\d{1,6}))?$/.exec(hash || '#overview') || [];
    if (!views.includes(view)) return null;
    return { view, number: view === 'workloads' && number ? Number(number) : 0 };
  }

  // One entry per workload. `drift` holds every workload of the file in file order, so the
  // position is a stable number that filters do not change.
  function list(result, limits, drift, today) {
    const numbers = new Map([...drift.keys()].map((key, i) => [key, i + 1]));
    return result.workloads.map(item => {
      const ending = today ? engine.notices(item.current, item.candidate, today) : item.ending;
      const proof = policy.evidence({ ...item, ending }, limits);
      return { item, change: item.change, number: numbers.get(item.key), proof, falling: item.change?.status === 'Worse', ending };
    });
  }

  function search(entries, query) {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter(({ item }) => {
      const text = [item.task, item.employee, item.team, item.current, item.candidate].join(' ').toLowerCase();
      return words.every(word => text.includes(word));
    });
  }

  const values = { spend: entry => entry.item.cost, saving: entry => entry.item.savings, stage: entry => stages.indexOf(entry.proof.stage) };
  // Equal values keep the engine's order: largest saving first, then largest spend.
  const sort = (entries, column, descending) =>
    [...entries].sort((a, b) => (values[column](a) - values[column](b)) * (descending ? -1 : 1));

  // Keep the windows and first dates, including candidates outside the spend period.
  const totals = result => result.workloads;

  function verdict({ item, proof, falling, ending }) {
    if (proof.reason === 'other') return engine.otherFailure(item);
    if (ending.candidate?.urgent) return 'Choose another candidate.';
    if (proof.reason === 'disagree') return 'Totals disagree. Review the usage file.';
    if (proof.reason === 'veto' && item.veto.status === 'On hold') return 'Wait. The checks file is not finished.';
    if (proof.reason === 'veto') return 'Keep ' + item.current + '. The checks file says no.';
    if (proof.reason === 'recent') return 'Wait. Recent failures exceed your goal.';
    if (proof.stage === 'Ready') return 'Ready to move to ' + item.candidate + '.';
    if (proof.stage === 'Promising') return 'Keep checking. The evidence is still thin.';
    if (proof.stage === 'Not tested') return 'Check some answers first.';
    if (ending.current?.urgent) return 'Test another candidate.';
    return 'Keep ' + item.current + '.';
  }

  // The evidence chart explains the numbers, so this says only what to do about them.
  function advice({ item, proof, falling, ending }, limits) {
    // Evidence about a model that ends does not carry over to its successor.
    if (ending.candidate?.urgent) return 'Test ' + ending.candidate.to + ' or another model instead. The checks of ' + item.candidate + ' do not count for a different model.';
    if (proof.reason === 'other') return engine.otherFailure(item);
    if (item.critical) return 'Review the failed ' + (item.critical === 1 ? 'answer' : 'answers') + ' first, and keep the current model until you know the cause.';
    if (proof.reason === 'veto' && item.veto.status === 'On hold') return (item.veto.reason ?? '') + ' Finish there, export the checks again and add the new file.';
    if (proof.reason === 'veto') return (item.veto.reason ?? item.veto.status) + ' Solve the cause and export the checks again.';
    if (!proof.cheaper) return 'The candidate costs ' + usd(item.candidateCost) + ' for the same requests, so there is nothing to save. Compare a cheaper one.';
    if (proof.reason === 'retry') return 'The candidate costs less on average, but in these checks ' + percent((item.checked - item.passed) / item.checked, 1) + ' of its answers failed. Answering those again with ' + item.current + (proof.equal ? ' would use up the whole saving.' : ' costs more than the estimated saving.');
    if (proof.stage === 'Not tested') return 'Check at least ' + plural(limits.minimum, 'answer') + ' to get a first result.';
    if (proof.reason === 'recent') return engine.wait(proof) + ' Check again before you move any requests.';
    if (proof.stage === 'Ready') return 'Move a small share of requests first and keep checking answers.';
    if (proof.stage === 'Promising') return 'Check about ' + plural(proof.needed, 'more answer') + '. That could clear the quality target at the same pass rate.';
    if (ending.current?.urgent) return 'The current model ends, and this candidate is not ready. Compare another one.';
    return 'Keep the current model. Review the failed answers before testing again.';
  }

  /** The setup page, filled in for this workload. Null when testing or switching it makes no sense. */
  function setupLink({ item, proof, falling, ending }) {
    if (proof.stage === 'Not ready' || ending.candidate?.urgent) return null;
    return 'setup.html#' + new URLSearchParams({ task: item.task, current: item.current, candidate: item.candidate });
  }

  /** What happened to a file of checks, in words. `added` comes from InferUsage.addChecks. */
  function explainAdded({ workloads, checks, already, revised, critical, unknown, unmatched, estimate, measured }) {
    return [workloads && 'Added ' + plural(checks, 'check') + ' to ' + plural(workloads, 'workload') + '. They stay in this page until you close it.',
      measured !== estimate && 'The smaller model would cost ' + usd(measured) + ', measured on the compared requests. The estimate was ' + usd(estimate) + '.',
      critical && plural(critical, 'serious mistake') + ' found.',
      revised && 'Updated ' + plural(revised, 'overlapping day') + '. Kept the lower pass count and the higher failure and comparison counts.',
      unmatched && plural(unmatched, 'serious mistake') + ' in checks without matching usage. Review these before switching.',
      already && plural(already, 'workload') + ' already had checks, so ' + (already === 1 ? 'it was' : 'they were') + ' not counted again.',
      unknown && plural(unknown, 'check') + ' ' + (unknown === 1 ? 'belongs' : 'belong') + ' to a person, task or pair of models that is not in this usage.']
      .filter(Boolean).join(' ') || 'The file has no checked answers.';
  }

  function coverage(item) {
    return [item.tied && 'Every version on the latest day must qualify. Showing one of ' + item.tied + '.',
      item.repeated && engine.repeats,
      item.pending && plural(item.pending, 'ungraded answer') + ' counted as not passed.',
      item.totalsCritical && 'Serious mistakes in the daily totals still block this switch.',
      item.version && 'Candidate version ' + item.version + '.',
      item.excluded && plural(item.excluded, 'older check') + ' excluded. Serious mistakes still count.',
      item.unknown && plural(item.unknown, 'check') + ' without a version counted as failed.',
      item.unmatched && plural(item.unmatched, 'serious mistake') + ' without matching usage for this task and model pair.',
      item.overlap && 'Overlapping daily totals disagree. Open one complete file before switching.'].filter(Boolean).join(' ');
  }

  const rate = part => percent(part.passed / part.checked, 1);

  function explainDrift({ status, recent, before }) {
    if (status === 'Too few checks') return 'There are too few checks to tell whether quality has changed over time.';
    const figures = 'The latest ' + recent.checked + ' checks passed ' + rate(recent) + ' (since ' + day(recent.from) + '), against '
      + rate(before) + ' of the ' + before.checked + ' before them.';
    return { Worse: 'Quality has fallen. ', Better: 'Quality has improved. ', Steady: 'No clear change over time. ' }[status] + figures;
  }

  // The few things worth doing now, most useful first. Each one names a real workload.
  function actions(entries) {
    const best = (test, value) => entries.filter(test).reduce((a, b) => !a || value(b) > value(a) ? b : a, undefined);
    const ending = best(e => e.ending.current?.urgent, e => e.item.cost);
    const replace = best(e => e.ending.candidate?.urgent, e => e.item.cost);
    const ready = best(e => e.proof.stage === 'Ready' && !e.ending.candidate?.urgent, e => e.item.savings);
    const waiting = best(e => ['recent', 'overlap'].includes(e.proof.reason), e => e.item.cost);
    const promising = best(e => e.proof.stage === 'Promising' && !e.ending.candidate?.urgent, e => -e.proof.needed);
    const critical = best(e => e.item.critical > 0 || e.item.otherCritical > 0, e => e.item.cost);
    const untested = best(e => e.proof.stage === 'Not tested' && !e.ending.candidate?.urgent, e => e.item.cost);
    return [
      ending && { entry: ending, title: 'Replace ' + ending.item.current + ' in ' + ending.item.task, reason: ending.ending.current.text },
      replace && { entry: replace, title: 'Choose another candidate for ' + replace.item.task, reason: replace.ending.candidate.text },
      ready && { entry: ready, title: 'Start with ' + ready.item.task,
        reason: 'The largest ready saving: ' + usd(ready.item.savings) + ' of ' + usd(ready.item.cost) + '.' },
      waiting && { entry: waiting, title: 'Wait with ' + waiting.item.task, reason: waiting.proof.reason === 'overlap' ? 'Daily totals of the checks disagree. Open one complete file.'
        : waiting.proof.hold.bad + ' of the newest ' + waiting.proof.hold.checked + ' were bad, and your goal allows ' + waiting.proof.hold.allowed + '.' },
      promising && { entry: promising, title: 'Finish checking ' + promising.item.task,
        reason: 'About ' + plural(promising.proof.needed, 'more check') + ' for ' + promising.item.employee + ' at the same pass rate could clear the target.' },
      critical && { entry: critical, title: 'Review the failure in ' + critical.item.task,
        reason: critical.item.critical ? plural(critical.item.critical, 'serious mistake') + ' in ' + plural(critical.item.checked, 'check') + ' blocks the switch.' : engine.otherFailure(critical.item) },
      untested && { entry: untested, title: 'Start checking ' + untested.item.task,
        reason: 'No answers checked yet for ' + usd(untested.item.cost) + ' of spend.' }
    ].filter(Boolean).slice(0, 4);
  }

  return { route, list, coverage, search, sort, totals, verdict, advice, setupLink, explainAdded, explainDrift, actions, views, stages };
})();
if (typeof module !== 'undefined') module.exports = InferWorkloads;
