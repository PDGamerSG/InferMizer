(() => {
  const $ = id => document.getElementById(id);
  const { make, usd, percent, plural, slug } = InferUI;

  let rows = [], drift = new Map(), result;
  const base = InferEngine.policy;
  let open = '';

  function explain(item, proof, limits) {
    const target = percent(limits.threshold);
    if (item.critical) return [plural(item.critical, 'critical failure') + ' in ' + plural(item.checked, 'check') + '. Keep the current model.',
      'A critical failure blocks the switch at any quality target. Review the failed answer first.'];
    if (item.candidateCost >= item.cost) return ['The candidate costs ' + usd(item.candidateCost) + ' for the same requests, so there is nothing to save.',
      'Keep the current model or compare a cheaper candidate.'];
    if (!item.checked) return ['No answers from the candidate have been checked yet.', 'Check at least ' + limits.minimum + ' answers to get a first result.'];
    const measured = item.passed + ' of ' + plural(item.checked, 'check') + ' passed (' + percent(proof.rate, 1) + '). ';
    if (proof.stage === 'Ready') return [measured + 'The evidence supports a rate of at least ' + percent(proof.bound, 1) + ', above the ' + target + ' target.',
      'Move a small share of requests first and keep checking answers.'];
    if (proof.stage === 'Promising') return [measured + 'The rate is above ' + target + ', but the evidence is still thin.',
      'About ' + plural(proof.needed, 'more check') + ' at the same pass rate would be enough.'];
    return [measured + 'That is too low for the ' + target + ' target.', 'More checks at this rate would not change the result. Keep the current model.'];
  }

  function explainDrift({ status, recent, before }) {
    if (status === 'Too few checks') return 'There are too few checks to tell whether quality has changed over time.';
    const rate = part => percent(part.passed / part.checked, 1) + ' of ' + part.checked;
    const figures = 'The latest checks passed ' + rate(recent) + ' (from ' + recent.from + '), against ' + rate(before) + ' before that.';
    return { Worse: 'Quality has fallen. ' + figures + ' Find the cause before moving more requests.',
      Better: 'Quality has improved. ' + figures, Steady: 'No clear change over time. ' + figures }[status];
  }

  function workload(item, limits) {
    const proof = InferPolicy.evidence(item, limits), change = drift.get(item.key), expanded = open === item.key;
    const toggle = make('button', { type: 'button', 'aria-expanded': expanded, onclick: () => {
      open = expanded ? '' : item.key;
      render();
      document.querySelector('[data-key="' + CSS.escape(item.key) + '"]')?.focus();
    } }, make('strong', {}, item.task), make('span', {}, item.employee + ', ' + item.team));
    toggle.dataset.key = item.key;
    const list = [make('tr', { class: 'item' },
      make('th', { scope: 'row' }, toggle),
      make('td', { class: 'models' }, item.current + ' to ' + item.candidate),
      make('td', { class: 'evidence' }, InferCharts.track(proof, limits)),
      make('td', { class: 'number spend' }, usd(item.cost)),
      make('td', { class: 'number saving' + (item.savings ? ' some' : '') }, item.savings ? usd(item.savings) : 'None'),
      make('td', { class: 'stage ' + slug(proof.stage) }, proof.stage,
        ...(change.status === 'Worse' ? [make('small', {}, 'Quality falling')] : [])))];
    if (expanded) {
      const [first, second] = explain(item, proof, limits);
      list.push(make('tr', { class: 'detail' }, make('td', { colspan: 6 }, make('p', {}, first), make('p', {}, ...(change.status === 'Worse' && proof.stage === 'Ready' ? [] : [second])), make('p', {}, explainDrift(change)))));
    }
    return list;
  }

  function person(item, top) {
    const bar = make('div', { class: 'bar', 'aria-hidden': 'true' }, make('i', { class: 'kept' }), make('i', { class: 'saved' }));
    bar.children[0].style.flexBasis = (item.cost - item.savings) / top * 100 + '%';
    bar.children[1].style.flexBasis = item.savings / top * 100 + '%';
    return make('li', {}, make('div', {}, make('strong', {}, item.employee), ' ', make('span', {}, item.team)), bar,
      make('span', { class: 'total' }, item.savings ? usd(item.savings) + ' of ' + usd(item.cost) : usd(item.cost) + ', no saving'));
  }

  function render() {
    const minimum = Number($('minimum').value);
    const limits = { threshold: Number($('target').value) / 100, minimum: Number.isInteger(minimum) && minimum > 0 ? minimum : base.minimum };
    const options = { days: Number($('days').value), employee: $('person').value };
    const { after, savingsChange, added, removed } = InferPolicy.compare(rows, limits, { ...options, base });
    result = after;
    const count = result.recommendations.length;

    $('targetValue').textContent = percent(limits.threshold);
    $('headline').textContent = count ? plural(count, 'workload') + ' can move to a smaller model' : 'No workload is ready to move yet';
    $('subline').textContent = count
      ? 'That would have saved ' + usd(result.savings) + ' of ' + usd(result.cost) + (result.series.length > 1 ? ' between ' + result.series[0].date + ' and ' : ' on ') + result.end + '.'
      : 'Nothing meets a ' + percent(limits.threshold) + ' target with at least ' + plural(limits.minimum, 'check') + '. Open a workload to see what is missing.';
    $('kept').style.flexBasis = (result.cost ? result.projected / result.cost * 100 : 0) + '%';
    $('saved').style.flexBasis = (result.cost ? result.savings / result.cost * 100 : 0) + '%';
    $('legend').replaceChildren(make('span', {}, usd(result.projected) + ' still needed'), make('span', {}, usd(result.savings) + ' could be saved'));

    const standard = limits.threshold === base.threshold && limits.minimum === base.minimum;
    $('effect').textContent = standard ? '' : 'Compared with the standard policy (' + percent(base.threshold) + ', ' + base.minimum + ' checks): '
      + (savingsChange === 0 ? 'same savings' : usd(Math.abs(savingsChange)) + (savingsChange > 0 ? ' more' : ' less') + ' savings')
      + ', ' + added.length + ' added, ' + removed.length + ' removed.';

    $('rows').replaceChildren(...result.workloads.flatMap(item => workload(item, limits)));
    const targets = Array.from({ length: 20 }, (_, i) => (80 + i) / 100);
    $('sweep').replaceChildren(InferCharts.sweep(InferPolicy.sweep(rows, targets, { ...options, base: limits }), limits));
    $('daily').replaceChildren(InferCharts.daily(result.series));
    const top = Math.max(...result.people.map(p => p.cost), 1);
    $('people').replaceChildren(...result.people.map(item => person(item, top)));
    InferPlanner.update(result);
  }

  // Replace the data in one step. Filters reset because people and dates can differ.
  function load(next, label, sample) {
    rows = next;
    drift = InferDrift.detectAll(rows);
    open = '';
    $('source').textContent = label;
    $('sample').hidden = sample;
    $('problem').hidden = true;
    $('person').replaceChildren(make('option', { value: '' }, 'Everyone'),
      ...[...new Set(rows.map(row => row.employee))].sort().map(name => make('option', { value: name }, name)));
    $('days').value = '0';
    InferPlanner.reset();
    render();
  }
  const loadSample = () => load(InferSample.rows(), 'Sample data with invented people and prices', true);

  function save(name, text) {
    const link = make('a', { download: name, href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })) });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  $('file').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > InferUsage.limit) throw Error('File exceeds 8 MiB');
      const next = InferUsage.parse(await file.text());
      load(next, file.name + ', ' + plural(next.length, 'daily record'), false);
    } catch (error) {
      $('problem').textContent = 'Could not open ' + file.name + '. ' + error.message + '. The previous data is still shown.';
      $('problem').hidden = false;
    }
  });
  $('sample').addEventListener('click', loadSample);
  $('template').addEventListener('click', () => save('infermizer-template.csv',
    InferUsage.header + '\n2026-12-01,User A,Support,Triage,Large,Small,220,28.30,7.55,100,99,0\n'));
  $('export').addEventListener('click', () => save('infermizer-decisions.csv', InferUsage.exportReport(result.workloads)));
  $('controls').addEventListener('input', render);
  $('controls').addEventListener('submit', event => event.preventDefault());
  $('controls').addEventListener('reset', () => setTimeout(render));
  loadSample();
})();
