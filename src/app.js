(() => {
  const $ = id => document.getElementById(id);
  const { make, usd, percent, plural, slug, day, drawCut, showCurrentLink } = InferUI;
  const { route: readRoute, stages, views } = InferWorkloads;
  const base = InferEngine.policy, page = 50, targets = Array.from({ length: 20 }, (_, i) => (80 + i) / 100);
  // The details panel sits beside the table only when both fit.
  const wide = matchMedia('(min-width: 75rem)');

  const dropped = 'The checks you added before are gone, with any critical failure in them. Add them again.';
  let joined = false, rows = [], drift = new Map(), route = { view: 'overview', number: 0 };
  let stage = '', sorting = { column: 'saving', descending: true }, shownRows = page, shownPeople = page;
  let result, entries, options, analyzed = '', swept = '', detailed = '', drawnShare;

  const headingOf = view => document.querySelector('[data-view="' + view + '"] h1');
  const date = value => day(value).replace(' ', '\u00a0');
  const period = () => result.series.length > 1 ? 'between ' + date(result.series[0].date) + ' and ' + date(result.end) : 'on ' + date(result.end);
  const link = ({ item, number }, ...children) => make('a', { href: '#workloads/' + number }, ...(children.length ? children : [item.task]));

  function limits() {
    const field = $('minimum'), valid = field.value !== '' && field.validity.valid;
    field.setAttribute('aria-invalid', !valid);
    $('minimumNote').textContent = valid ? 'The standard is ' + base.minimum + '.' : 'Enter a whole number from 1 to 1,000. Until then, ' + base.minimum + ' is used.';
    return { threshold: Number($('threshold').value) / 100, minimum: valid ? Number(field.value) : base.minimum };
  }

  function analyze() {
    options = { days: Number($('days').value), employee: $('person').value, limits: limits() };
    const signature = JSON.stringify(options);
    if (signature === analyzed) return;
    analyzed = signature;
    result = InferEngine.analyze(rows, options);
    entries = InferWorkloads.list(result, options.limits, drift);
  }

  function renderOverview() {
    const count = result.recommendations.length, any = entries.length > 0;
    const holds = entries.filter(e => e.item.reason === 'recent').length;
    $('headline').textContent = !any ? 'No usage matches these filters'
      : count ? plural(count, 'workload') + ' can move to a smaller model' : 'No workload is ready to move yet';
    $('subline').textContent = !any ? 'Choose a longer period or another person.'
      : (count ? 'Estimated saving before retries and checks is ' + usd(result.savings) + ' of ' + usd(result.cost) + ' ' + period() + '.'
        : 'No switch meets all the requirements.')
      + (holds ? ' Recent quality puts ' + plural(holds, 'workload') + ' on hold.' : '');
    if (entries.some(e => e.item.reason === 'totals')) $('subline').textContent += ' These are daily totals. To approve a switch, open the checks file from the judge.';
    const missing = result.unmatched.reduce((n, row) => n + row.critical, 0);
    if (missing) $('subline').textContent += ' ' + plural(missing, 'critical failure') + ' without matching usage. Matching tasks are on hold.';
    for (const id of ['summary', 'dailySection']) $(id).hidden = !any;
    const steps = InferWorkloads.actions(entries);
    $('steps').replaceChildren(...steps.map(({ entry, title, reason }) => make('li', {},
      link(entry, make('strong', {}, title), make('span', {}, reason)))));
    if (!steps.length) $('steps').append(make('li', { class: 'note' }, any ? 'Nothing needs your attention. Keep the current models.' : 'Clear the filters to see next steps.'));
    if (!any) return;

    const share = result.cost ? result.savings / result.cost : 0;
    // The cut moves only when it changes, not every time the view opens.
    if (share !== drawnShare) drawCut($('spendBar'), share, { animate: drawnShare !== undefined });
    drawnShare = share;
    $('keptText').textContent = usd(result.projected) + ' still needed';
    $('savedText').textContent = result.savings ? usd(result.savings) + ' could be saved' : 'No saving yet';
    const checked = entries.reduce((sum, e) => sum + e.item.checked, 0);
    const figures = [['Spend', usd(result.cost), plural(result.series.length, 'day') + ' of usage'],
      ['Possible saving', usd(result.savings), percent(share) + ' of spend'],
      ['Ready workloads', count.toLocaleString('en-US'), 'of ' + entries.length.toLocaleString('en-US')],
      ['Requests', result.requests.toLocaleString('en-US'), checked.toLocaleString('en-US') + ' answers checked' + (options.days ? ' over all days' : '')]];
    $('stats').replaceChildren(...figures.map(([name, value, note]) => make('div', {},
      make('dt', {}, name), make('dd', { class: 'figure' }, value), make('dd', {}, note))));
    $('daily').replaceChildren(InferCharts.daily(result.series));
  }

  function row(entry) {
    const { item, proof, number, falling } = entry;
    const cell = (name, ...children) => make('td', { role: 'cell', class: name }, ...children);
    const node = make('tr', { role: 'row' },
      make('th', { role: 'rowheader', scope: 'row' }, link(entry, make('strong', {}, item.task)), make('span', {}, item.employee + ', ' + item.team)),
      cell('models', item.current + ' to ' + item.candidate),
      cell('evidence', InferCharts.track(proof, options.limits)),
      cell('number spend', usd(item.cost)),
      cell('number saving' + (item.savings ? ' some' : ''), item.savings ? usd(item.savings) : 'None'),
      cell('stage', make('span', { class: 'badge ' + slug(proof.stage) }, proof.reason === 'totals' ? proof.status : proof.stage), ...(falling ? [make('small', { class: 'falling' }, 'Quality falling')] : []),
        ...(entry.ending.current?.urgent || entry.ending.candidate?.urgent ? [make('small', { class: 'falling' }, 'Model ends')] : [])));
    node.dataset.number = number;
    return node;
  }

  function markSelected() {
    for (const node of $('rows').children) {
      const selected = Number(node.dataset.number) === route.number;
      node.classList.toggle('selected', selected);
      if (selected) node.querySelector('a').setAttribute('aria-current', 'true');
      else node.querySelector('a').removeAttribute('aria-current');
    }
  }

  function renderWorkloads() {
    const query = $('query').value.trim(), found = InferWorkloads.search(entries, query);
    for (const button of $('stages').children) {
      const { value } = button.dataset, count = value ? found.filter(e => e.proof.stage === value).length : found.length;
      button.setAttribute('aria-pressed', value === stage);
      button.lastChild.textContent = count.toLocaleString('en-US');
    }
    for (const head of document.querySelectorAll('[data-sort]')) {
      if (head.dataset.sort === sorting.column) head.setAttribute('aria-sort', sorting.descending ? 'descending' : 'ascending');
      else head.removeAttribute('aria-sort');
    }
    const matching = InferWorkloads.sort(stage ? found.filter(e => e.proof.stage === stage) : found, sorting.column, sorting.descending);
    const visible = matching.slice(0, shownRows);
    $('rows').replaceChildren(...visible.map(row));
    $('empty').hidden = matching.length > 0;
    $('emptyText').textContent = !entries.length ? 'No usage matches the period and person above.'
      : 'No ' + (stage ? stage.toLowerCase() + ' ' : '') + 'workload matches' + (query ? ' “' + query + '”' : ' this stage') + '.';
    $('showAll').hidden = !entries.length;
    $('more').hidden = visible.length === matching.length;
    $('tableStatus').textContent = 'Showing ' + visible.length.toLocaleString('en-US') + ' of ' + plural(entries.length, 'workload');
    $('keyTarget').textContent = percent(options.limits.threshold);
    // An example built by the real rule, so the key always matches the rows.
    const example = { checked: 200, passed: 192, critical: 0, cost: 2, candidateCost: 1 };
    $('keyTrack').replaceChildren(InferCharts.track(InferPolicy.evidence(example, options.limits), options.limits));
    markSelected();
  }

  const close = () => { location.hash = '#workloads'; };

  function renderDetails() {
    const panel = $('details');
    $('split').classList.toggle('open', route.number > 0);
    if (!route.number) {
      if (panel.open) panel.close();
      panel.replaceChildren();
      detailed = '';
      return;
    }
    const signature = route.number + analyzed;
    if (signature !== detailed) {
      detailed = signature;
      const entry = entries.find(e => e.number === route.number);
      panel.replaceChildren(...(entry ? InferDetails.view(entry, { rows, options, days: result.series.length, onclose: close }) : InferDetails.missing(close)));
      panel.scrollTop = 0;
    }
    if (!panel.open) wide.matches ? panel.show() : panel.showModal();
  }

  function renderTarget() {
    const { threshold, minimum } = options.limits, small = InferWorkloads.totals(result);
    if (!small.length) {
      $('outcome').textContent = usd(0);
      $('outcomeNote').textContent = 'No usage matches these filters.';
      for (const id of ['sweep', 'effect', 'changes']) $(id).replaceChildren();
      swept = '';
      return;
    }
    const { savingsChange, added, removed } = InferPolicy.compare(small, options.limits, { base });
    const standard = threshold === base.threshold && minimum === base.minimum;
    $('targetValue').textContent = percent(threshold);
    $('threshold').setAttribute('aria-valuetext', percent(threshold));
    $('outcome').textContent = usd(result.savings);
    $('outcomeNote').textContent = plural(result.recommendations.length, 'workload') + ' of ' + entries.length.toLocaleString('en-US') + ' ready, from ' + usd(result.cost) + ' of spend.';
    $('effect').textContent = standard ? 'This is the standard policy.'
      : (savingsChange === 0 ? 'The same saving as' : usd(Math.abs(savingsChange)) + (savingsChange > 0 ? ' more than' : ' less than'))
        + ' the standard policy (' + percent(base.threshold) + ', ' + plural(base.minimum, 'check') + ').';

    // The chart changes with every setting, but its points do not depend on the chosen target.
    const signature = analyzed.replace(/"threshold":[\d.]+/, '');
    if (signature !== swept) { renderTarget.points = InferPolicy.sweep(small, targets, { base: options.limits }); swept = signature; }
    $('sweep').replaceChildren(InferCharts.sweep(renderTarget.points, options.limits, { onpick: value => {
      $('threshold').value = Math.round(value * 100);
      render();
    } }));

    const byKey = new Map(entries.map(e => [e.item.key, e]));
    const list = (title, items, none, amount) => make('div', {}, make('h3', {}, title + ' (' + items.length + ')'),
      items.length ? make('ul', { class: 'ruled' }, ...items.slice(0, 8).map(item => make('li', {}, make('p', {}, link(byKey.get(item.key)), ' ' + item.employee), make('span', {}, amount(item)))),
        ...(items.length > 8 ? [make('li', { class: 'note' }, 'and ' + (items.length - 8).toLocaleString('en-US') + ' more')] : []))
        : make('p', { class: 'note' }, none));
    $('changes').replaceChildren(
      list('Added', added, standard ? 'Change the policy to see which workloads it adds.' : 'No workload becomes ready.', item => 'saves ' + usd(item.savings)),
      list('Removed', removed, standard ? 'Change the policy to see which workloads it removes.' : 'No workload stops being ready.', item => 'gives up ' + usd(item.savings)));
  }

  function renderPeople() {
    const top = Math.max(...result.people.map(p => p.cost), 1);
    $('peopleList').replaceChildren(...result.people.slice(0, shownPeople).map(person => {
      const kept = make('i'), saved = make('i', { class: 'saved' }), left = person.cost - person.savings;
      const bar = make('span', { class: 'pieces', 'aria-hidden': 'true' }, ...(left || !person.savings ? [kept] : []), ...(person.savings ? [saved] : []));
      bar.style.width = person.cost / top * 100 + '%';
      kept.style.flexGrow = left;
      saved.style.flexGrow = person.savings;
      return make('li', {}, make('button', { type: 'button', onclick: () => {
        $('person').value = person.employee;
        resetList();
        location.hash = '#workloads';
      } }, make('span', { class: 'who' }, make('strong', {}, person.employee), make('span', {}, person.team)),
      make('span', { class: 'length' }, bar),
      make('span', { class: 'total' }, make('strong', {}, person.savings ? usd(person.savings) + ' of ' + usd(person.cost) : usd(person.cost) + ', no saving'),
        make('span', {}, person.suggested + ' of ' + plural(person.workloads, 'workload') + ' ready'))));
    }));
    if (!result.people.length) $('peopleList').append(make('li', { class: 'note' }, 'No usage matches the period and person above.'));
    $('morePeople').hidden = result.people.length <= shownPeople;
  }

  const renderers = { overview: renderOverview, workloads: renderWorkloads, target: renderTarget, plan: () => InferPlanner.update(result), people: renderPeople };

  // Only the open view is drawn, so hidden charts cost nothing.
  function render() {
    analyze();
    const { threshold, minimum } = options.limits;
    $('count').textContent = entries.length.toLocaleString('en-US');
    $('policyText').textContent = 'Ready requires evidence for a pass rate of at least ' + percent(threshold) + ', from ' + plural(minimum, 'check') + ' or more, lower cost even with retries and no safety hold.';
    $('activePolicy').hidden = route.view === 'target';
    $('clear').hidden = !options.days && !options.employee;
    for (const view of document.querySelectorAll('[data-view]')) view.hidden = view.dataset.view !== route.view;
    renderers[route.view]();
    renderDetails();
  }

  function navigate(moveFocus = true) {
    const next = readRoute(location.hash), before = route;
    if (!next && moveFocus) return;
    route = next || { view: 'overview', number: 0 };
    if (route.number > drift.size) route.number = 0;
    for (const anchor of $('views').children) {
      if (anchor.hash === '#' + route.view) anchor.setAttribute('aria-current', 'page');
      else anchor.removeAttribute('aria-current');
    }
    showCurrentLink();
    render();
    const name = [...$('views').children].find(link => link.hash === '#' + route.view).firstChild.textContent.trim();
    document.title = (route.number ? $('detailsTitle').textContent : name) + ' | InferMizer';
    if (!moveFocus) return;
    if (route.view !== before.view) (route.number ? $('split') : wide.matches ? document.body : $('filters')).scrollIntoView();
    const opener = before.number && !route.number && route.view === 'workloads' && $('rows').querySelector('[data-number="' + before.number + '"] a');
    (route.number ? $('detailsTitle') : opener || headingOf(route.view)).focus({ preventScroll: !opener });
  }

  function resetList() {
    stage = '';
    shownRows = page;
    $('query').value = '';
  }

  // Replace the data in one step. Filters reset because people and dates can differ.
  function load(next, label, sample, note = 'The file stays on this device.', sameWorkloads = false) {
    rows = next;
    joined = false;
    drift = InferDrift.detectAll(rows);
    analyzed = swept = detailed = '';
    shownPeople = page;
    resetList();
    const dates = rows.map(r => r.date).sort(), days = day(dates[0]) + (dates[0] === dates.at(-1) ? '' : ' to ' + day(dates.at(-1)));
    $('source').replaceChildren(make('strong', {}, label), make('span', {}, sample ? 'Invented people and prices. Open your own file, or drop it on this page.'
      : plural(rows.length, 'daily record') + ', ' + days + '. ' + note));
    $('source').classList.toggle('sample', sample);
    $('sample').hidden = sample;
    $('vendors').hidden = !sample;
    $('problem').hidden = true;
    $('person').replaceChildren(make('option', { value: '' }, 'Everyone'),
      ...[...new Set(rows.map(r => r.employee))].sort().map(name => make('option', { value: name }, name)));
    $('days').value = '0';
    InferPlanner.reset();
    // A workload number belongs to the file it came from.
    if (route.number && !sameWorkloads) history.replaceState(null, '', '#workloads');
    navigate(false);
  }
  function loadSample() {
    const lost = joined;
    load(InferSample.rows(), 'Sample data', true);
    if (lost) $('source').lastChild.textContent = dropped;
  }

  async function openFile(file) {
    if (!file) return;
    try {
      if (file.size > InferUsage.limit) throw Error('File exceeds 8 MiB');
      const next = InferUsage.parse(await file.text()), lost = joined;
      load(next, file.name, false, lost ? dropped : undefined);
    } catch (error) {
      $('problem').textContent = 'Could not open ' + file.name + '. ' + error.message + '. The previous data is still shown.';
      $('problem').hidden = false;
      $('problem').scrollIntoView({ block: 'nearest' });
    }
  }

  // The checks join the open usage, so spend stays the real bill and only the evidence changes.
  async function openChecks(file) {
    if (!file) return;
    try {
      if (file.size > InferChecks.limit) throw Error('Checks exceed 32 MiB');
      const content = await file.text();
      const added = InferUsage.addChecks(rows, content.trimStart().startsWith('{') ? content : InferUsage.parse(content));
      const text = InferWorkloads.explainAdded(added), sample = $('source').classList.contains('sample');
      if (!added.history && !added.workloads && !added.unmatched && !added.critical && !added.revised) throw Error(text.replace(/\.$/, ''));
      load(added.rows, $('source').firstChild.textContent, sample, text, true);
      joined = true;
      if (sample) $('source').lastChild.textContent = text;
    } catch (error) {
      $('problem').textContent = 'No checks were added from ' + file.name + '. ' + error.message.replace(/\.$/, '') + '.';
      $('problem').hidden = false;
      $('problem').scrollIntoView({ block: 'nearest' });
    }
  }

  $('checks').addEventListener('change', async event => {
    const files = [...event.target.files];
    event.target.value = '';
    for (const file of files) await openChecks(file);
  });
  $('file').addEventListener('change', event => {
    const [file] = event.target.files;
    event.target.value = '';
    openFile(file);
  });
  const hasFiles = event => event.dataTransfer?.types.includes('Files');
  addEventListener('dragover', event => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    $('drop').hidden = false;
  });
  addEventListener('dragleave', event => { if (!event.relatedTarget) $('drop').hidden = true; });
  addEventListener('drop', event => {
    $('drop').hidden = true;
    if (!hasFiles(event)) return;
    event.preventDefault();
    openFile(event.dataTransfer.files[0]);
  });
  $('sample').addEventListener('click', () => { loadSample(); headingOf(route.view).focus(); });
  $('template').addEventListener('click', () => InferDetails.save('infermizer-template.csv',
    InferUsage.header + '\n2026-12-01,User A,Support,Triage,Large,Small,220,28.30,7.55,100,99,0\n', 'text/csv'));
  $('export').addEventListener('click', () => InferDetails.save('infermizer-decisions.csv', InferUsage.exportReport(result.workloads), 'text/csv'));

  for (const id of ['filters', 'policy']) {
    $(id).addEventListener('input', () => { shownRows = page; render(); });
    $(id).addEventListener('submit', event => event.preventDefault());
    $(id).addEventListener('reset', () => setTimeout(() => {
      render();
      if (id === 'filters') $('days').focus();
    }));
  }

  for (const value of ['', ...stages]) {
    const button = make('button', { type: 'button', onclick: () => { stage = value; shownRows = page; renderWorkloads(); } }, value || 'All', ' ', make('span', {}));
    button.dataset.value = value;
    $('stages').append(button);
  }
  $('query').addEventListener('input', () => { shownRows = page; renderWorkloads(); });
  $('showAll').addEventListener('click', () => { resetList(); renderWorkloads(); $('query').focus(); });
  for (const head of document.querySelectorAll('[data-sort]')) {
    head.firstChild.addEventListener('click', () => {
      const column = head.dataset.sort;
      sorting = { column, descending: sorting.column === column ? !sorting.descending : column !== 'stage' };
      renderWorkloads();
    });
  }
  $('more').addEventListener('click', () => {
    const first = shownRows;
    shownRows += page;
    renderWorkloads();
    $('rows').children[first].querySelector('a').focus();
  });
  $('morePeople').addEventListener('click', () => {
    const first = shownPeople;
    shownPeople += page;
    renderPeople();
    $('peopleList').children[first].firstChild.focus();
  });
  // With a panel already open, another choice replaces it. Back then leaves the panel in one step.
  $('rows').addEventListener('click', event => {
    const anchor = event.target.closest('a');
    if (!anchor || !route.number || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    history.replaceState(null, '', anchor.hash);
    navigate();
  });

  $('details').addEventListener('cancel', event => { event.preventDefault(); close(); });
  $('details').addEventListener('click', event => { if (event.target === $('details') && !wide.matches) close(); });
  addEventListener('keydown', event => {
    if (event.key === 'Escape' && route.number && wide.matches && !event.defaultPrevented
        && !(event.target === $('query') && $('query').value)) close();
  });
  wide.addEventListener('change', () => {
    if ($('details').open) $('details').close();
    renderDetails();
  });
  $('skip').addEventListener('click', event => { event.preventDefault(); headingOf(route.view).focus(); });
  addEventListener('hashchange', () => navigate());
  // The team server adds this script. Everywhere else the page starts with sample data.
  if (new URLSearchParams(location.search).get('data') === 'ticket-test') {
    load(InferUsage.parse(InferCase.csv(InferUsage.header)), 'Real test', false, 'Real answers of a small model to invented tickets. The cost of the hosted model is an estimate.', true);
  } else if (typeof InferTeamData !== 'undefined') InferTeamData.open(load, loadSample);
  else loadSample();
})();
