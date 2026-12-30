// The panel for one workload: verdict, evidence, figures, next step, report and plan.
const InferDetails = (() => {
  const { make, usd, slug } = InferUI;
  const { verdict, advice, setupLink, explainDrift } = InferWorkloads;

  function save(name, text, type) {
    const link = make('a', { download: name, href: URL.createObjectURL(new Blob([text], { type })) });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const figure = (name, value, note) => make('div', {}, make('dt', {}, name), make('dd', { class: 'figure' }, value), ...(note ? [make('dd', {}, note)] : []));
  const part = (title, ...children) => make('section', {}, make('h3', { class: 'heading' }, title), ...children);

  function report(item, rows, options) {
    const status = make('p', { class: 'note small', role: 'status' });
    const text = () => InferReport.markdown(rows, item.key, options);
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(text());
        status.textContent = 'Report copied as Markdown.';
      } catch { status.textContent = 'The browser blocked copying. Download the report instead.'; }
    };
    const name = 'infermizer-' + (item.task.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workload') + '.md';
    return part('Readiness report', make('p', { class: 'note' }, 'The decision, evidence and method in one Markdown file.'),
      make('div', { class: 'files' },
        make('button', { class: 'button', type: 'button', onclick: copy }, 'Copy report'),
        make('button', { class: 'button', type: 'button', onclick: () => save(name, text(), 'text/markdown') }, 'Download report')), status);
  }

  // The way from advice to the tool that does it.
  function route(entry) {
    const href = setupLink(entry);
    if (!href) return [];
    const link = make('p', {}, make('a', { class: 'button', href }, 'Set up the gateway for this task'));
    if (entry.proof.stage === 'Ready') return [link, make('p', { class: 'note' }, 'The gateway moves the task in steps and takes it back if it fails.')];
    return [link, make('ol', { class: 'route' },
      make('li', {}, 'The gateway sends copies of real requests to ' + entry.item.candidate + '. Users still get the answer from ' + entry.item.current + '.'),
      make('li', {}, 'A ', make('a', { href: 'judge.html' }, 'judge that you check'), ' grades written answers. Fixed answers need no judge.'),
      make('li', {}, 'Save the result as a CSV file and open it here with “Add checks”.'))];
  }

  // A model that its vendor stops. The date comes first, because it does not wait for evidence.
  const notices = ({ ending }) => [ending.current, ending.candidate].filter(Boolean).map(({ text, note, source, urgent }) =>
    make('div', { class: 'ending' + (urgent ? ' urgent' : '') }, make('p', {}, text), make('p', { class: 'note small' }, make('a', { href: source, rel: 'noreferrer' }, 'Source'), '. ' + note)));

  const head = (title, onclose) => make('header', { class: 'panel-head' },
    make('h2', { class: 'heading', id: 'detailsTitle', tabindex: -1 }, title),
    make('button', { class: 'button close', type: 'button', onclick: onclose }, 'Close'));

  /**
   * Nodes for the panel. `options` are the engine options behind `entry`, and `days` is the
   * number of days in the period.
   */
  function view(entry, { rows, options, days, onclose }) {
    const { item, proof, change, falling } = entry, { limits } = options;
    const plan = InferSwitch.view({ item, days, drift: change.status });
    return [head(item.task, onclose),
      make('div', { class: 'panel-body' },
        make('div', { class: 'verdict' }, make('p', { class: 'note' }, item.employee + ', ' + item.team + '. ' + item.current + ' to ' + item.candidate + '.'),
          make('p', {}, make('span', { class: 'badge ' + slug(proof.stage) }, proof.stage), ...(falling ? [' ', make('span', { class: 'falling' }, 'Quality falling')] : [])),
          make('p', { class: 'heading' }, verdict(entry))),
        ...notices(entry),
        InferCharts.evidence(item, limits),
        ...(item.compared > 1 ? [make('p', { class: 'note small' }, item.compared + ' models were compared for this task. ' + (item.place > 1 ? 'This one was added after others had been checked, so it needs much stronger evidence than a first choice.' : 'Each one needs stronger evidence, because several models have several chances to look good by luck.'))] : [])),
      make('dl', { class: 'stats' },
        figure('Checked', item.checked.toLocaleString('en-US'), options.days ? 'over all days' : 'of ' + item.requests.toLocaleString('en-US')),
        figure('Passed', item.passed.toLocaleString('en-US')),
        figure('Critical failures', item.critical.toLocaleString('en-US')),
        figure('Cost now', usd(item.cost)),
        figure('Cost after', usd(item.candidateCost)),
        figure('Saving', usd(item.savings), !item.savings ? 'Counted only when ready' : item.checked > item.passed ? usd(item.savings - InferEngine.redoCost(item)) + ' if ' + item.current + ' redoes the failed share' : '')),
      make('div', { class: 'panel-body' }, part('Next step', make('p', {}, advice(entry, limits)), ...route(entry)),
        part('Quality over time', make('p', {}, explainDrift(change))), report(item, rows, options)),
      ...(plan ? [make('div', { class: 'panel-body plan' }, plan)] : [])];
  }

  const missing = onclose => [head('No usage in this period', onclose),
    make('div', { class: 'panel-body' }, make('p', {}, 'This workload has no records for the chosen period and person. Close this panel and clear the filters to see it.'))];

  return { view, missing, save };
})();
