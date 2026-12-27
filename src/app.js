(() => {
  const $ = id => document.getElementById(id);
  const svgNames = new Set(['svg', 'line', 'circle', 'path', 'rect', 'text', 'title']);

  // Labels come from usage files, so they are only ever inserted as text.
  function make(name, props = {}, ...children) {
    const node = svgNames.has(name) ? document.createElementNS('http://www.w3.org/2000/svg', name) : document.createElement(name);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }
  const usd = micros => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD',
    maximumFractionDigits: Math.abs(micros) >= 1e8 ? 0 : 2 });
  const percent = (value, digits = 0) => (value * 100).toFixed(digits) + '%';
  const plural = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');
  const slug = stage => stage.toLowerCase().replace(' ', '-');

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

  // Quality from 50% to 100%. Lower values sit at the left edge.
  function track(proof, limits) {
    const x = value => Math.max(0, Math.min(1, (value - 0.5) / 0.5)) * 200;
    const label = proof.rate === null ? 'No checks yet'
      : percent(proof.rate, 1) + ' passed, at least ' + percent(proof.bound, 1) + ' supported, target ' + percent(limits.threshold);
    const node = make('svg', { class: 'track', viewBox: '0 0 200 32', preserveAspectRatio: 'none', role: 'img', 'aria-label': label },
      make('title', {}, label), make('line', { class: 'base', x1: 0, x2: 200, y1: 16, y2: 16 }));
    if (proof.rate !== null) node.append(make('line', { class: 'span ' + slug(proof.stage), y1: 16, y2: 16,
      x1: x(proof.bound), x2: Math.max(x(proof.rate), x(proof.bound) + 2) }));
    node.append(make('line', { class: 'limit', x1: x(limits.threshold), x2: x(limits.threshold), y1: 3, y2: 29 }));
    return node;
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
      make('td', { class: 'evidence' }, track(proof, limits)),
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

  function sweepChart(points, limits) {
    const top = Math.max(...points.map(p => p.savings), 1), w = 520, h = 220, left = 8, bottom = 188;
    const x = t => left + (t - 0.8) / 0.19 * (w - 2 * left), y = s => bottom - s / top * 150;
    // Savings change in steps as workloads stop qualifying, so the line is stepped too.
    const path = points.map((p, i) => (i ? 'H' + x(p.threshold) + 'V' : 'M' + x(p.threshold) + ' ') + y(p.savings)).join('');
    const here = points.reduce((a, b) => Math.abs(b.threshold - limits.threshold) < Math.abs(a.threshold - limits.threshold) ? b : a);
    const at = x(here.threshold), end = at > w * 0.6;
    return make('svg', { class: 'chart', viewBox: `0 0 ${w} ${h}`, role: 'img',
      'aria-label': 'Savings of ' + usd(here.savings) + ' at a ' + percent(here.threshold) + ' target, falling to ' + usd(points.at(-1).savings) + ' at 99%' },
      make('line', { class: 'axis', x1: 0, x2: w, y1: bottom, y2: bottom }),
      make('path', { class: 'curve', d: path }),
      make('line', { class: 'marker', x1: at, x2: at, y1: 24, y2: bottom }),
      make('text', { x: at + (end ? -8 : 8), y: 18, 'text-anchor': end ? 'end' : 'start' }, usd(here.savings) + ' at ' + percent(here.threshold)),
      make('text', { x: 0, y: h - 12 }, '80%'), make('text', { x: w, y: h - 12, 'text-anchor': 'end' }, '99%'));
  }

  function dailyChart(series) {
    const w = 520, h = 220, bottom = 188, top = Math.max(...series.map(d => d.cost), 1), step = w / series.length;
    const node = make('svg', { class: 'chart', viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': 'Daily spend from ' + series[0].date + ' to ' + series.at(-1).date + ', highest ' + usd(top) },
      make('text', { x: 0, y: 14 }, 'Highest day ' + usd(top)));
    series.forEach((day, i) => {
      const full = day.cost / top * 160, saved = day.savings / top * 160, width = Math.min(step * 0.72, 40);
      const label = day.date + ': ' + usd(day.cost) + ' spent, ' + usd(day.savings) + ' could be saved';
      node.append(make('rect', { class: 'saved-bar', x: i * step, width, y: bottom - full, height: saved }, make('title', {}, label)),
        make('rect', { class: 'kept-bar', x: i * step, width, y: bottom - full + saved, height: full - saved }, make('title', {}, label)));
    });
    node.append(make('text', { x: 0, y: h - 12 }, series[0].date), make('text', { x: w, y: h - 12, 'text-anchor': 'end' }, series.at(-1).date));
    return node;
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
    $('sweep').replaceChildren(sweepChart(InferPolicy.sweep(rows, targets, { ...options, base: limits }), limits));
    $('daily').replaceChildren(dailyChart(result.series));
    const top = Math.max(...result.people.map(p => p.cost), 1);
    $('people').replaceChildren(...result.people.map(item => person(item, top)));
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
