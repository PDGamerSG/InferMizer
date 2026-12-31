// The panel for one workload: verdict, evidence, figures, next step, report and plan.
const InferDetails = (() => {
  const { make, usd, plural } = InferUI;
  const { setupLink, explainDrift } = InferWorkloads;
  // Shared by workloads of one task for as long as this page stays open.
  const prices = new Map();

  function save(name, text, type) {
    const link = make('a', { download: name, href: URL.createObjectURL(new Blob([text], { type })) });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  // Verdict first, money second. The statistics stay one click away for whoever wants them.
  const figure = (name, value, note) => make('div', {}, make('dt', {}, name), make('dd', { class: 'figure' }, value), ...(note ? [make('dd', {}, note)] : []));
  const part = (title, ...children) => make('section', {}, make('h3', { class: 'heading' }, title), ...children);

  function report(item, rows, options) {
    const status = make('p', { class: 'note small', role: 'status' });
    const text = () => InferReport.markdown(rows, item.key, { ...options, badAnswerCost: prices.get(item.task) });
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
    if (entry.proof.stage === 'Ready') return [link, make('p', { class: 'note' }, 'The gateway can move traffic in steps and roll back if it detects a problem.')];
    return [make('p', {}, 'To decide from your own reading, without a gateway or a judge, use ', make('a', { href: 'start.html' }, 'First decision'), '.'), link, make('ol', { class: 'route' },
      make('li', {}, 'The gateway sends copies of real requests to ' + entry.item.candidate + '. Users still get the answer from ' + entry.item.current + '.'),
      make('li', {}, 'A ', make('a', { href: 'judge.html' }, 'judge that you check'), ' grades written answers. Fixed answers need no judge.'),
      make('li', {}, 'Download the checks file from the judge and open it here with “Add checks”.'))];
  }

  // A model that its vendor stops. The date comes first, because it does not wait for evidence.
  const notices = ({ ending }) => [ending.current, ending.candidate].filter(Boolean).map(({ text, note, source, urgent }) =>
    make('div', { class: 'ending' + (urgent ? ' urgent' : '') }, make('p', {}, text), make('p', { class: 'note small' }, make('a', { href: source, rel: 'noreferrer' }, 'Source'), '. ' + note)));

  function priceField(item, sides) {
    const result = make('p', { id: 'answerCostResult', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const field = make('input', { id: 'answerCost', type: 'text', inputmode: 'decimal', size: 14, autocomplete: 'off',
      'aria-describedby': 'answerCostHelp answerCostResult', oninput: () => {
        if (field.value.trim()) prices.set(item.task, field.value);
        else prices.delete(item.task);
        update();
      } });
    function update() {
      const { text, problem } = InferExplain.costs(item, field.value);
      field.setAttribute('aria-invalid', Boolean(problem));
      result.className = problem ? 'problem' : '';
      result.textContent = problem || text;
    }
    field.value = prices.get(item.task) ?? '';
    update();
    return [make('p', { class: 'note' }, sides.assumption), make('p', {}, sides.breakEven),
      make('label', { for: field.id }, 'What does one bad answer cost your team?'),
      make('p', { class: 'note small', id: 'answerCostHelp' }, 'In US dollars. Count the time to notice and repair it, a refund, or a lost customer.'),
      field, result, ...(sides.reminder ? [make('p', { class: 'note' }, sides.reminder)] : [])];
  }

  // The two sides of waiting. The bar shows bad answers per 100 against the limit.
  function balance(item, limits, days) {
    const sides = InferExplain.caution(item, limits, days);
    if (!sides) return [];
    if (!sides.checked) return [part('Waiting and risk', make('p', {}, sides.risk))];
    const scale = Math.max(20, Math.min(100, sides.most * 1.15)), at = value => value / scale * 100 + '%';
    const range = make('i', { class: item.status === 'Recommend' ? 'ok' : item.reason === 'low' ? 'bad' : '' }), line = make('b', {}), name = make('span', {}, 'limit ' + sides.limit);
    range.style.left = at(sides.least);
    range.style.width = at(Math.max(1, sides.most - sides.least));
    line.style.left = name.style.left = at(sides.limit);
    return [part('Waiting and risk', make('p', {}, sides.wait), make('p', {}, sides.risk),
      make('div', { class: 'risk', role: 'img', 'aria-label': 'Bad answers per 100: ' + sides.least + ' to ' + sides.most + ', limit ' + sides.limit }, range, line),
      make('p', { class: 'risk-ends', 'aria-hidden': 'true' }, make('span', {}, '0 bad'), name, make('span', {}, Math.round(scale) + ' of 100')),
      ...priceField(item, sides))];
  }

  const head = (title, onclose) => make('header', { class: 'panel-head' },
    make('h2', { class: 'heading', id: 'detailsTitle', tabindex: -1 }, title),
    make('button', { class: 'button close', type: 'button', onclick: onclose }, 'Close'));

  /**
   * Nodes for the panel. `options` are the engine options behind `entry`, and `days` is the
   * number of days in the period.
   */
  function view(entry, { rows, options, days, onclose }) {
    const { item, change } = entry, { limits } = options;
    const plan = InferSwitch.view({ item, days, drift: change.status });
    const words = InferExplain.explain(item, limits, { change, ending: entry.ending });
    const chart = InferCharts.evidence(item, limits);
    if (!Number.isInteger(item.passed)) {
      const caption = chart.querySelector('figcaption');
      caption.textContent = caption.textContent.replace(item.passed.toLocaleString('en-US') + ' of ', InferEngine.showCount(item.passed) + ' of ');
    }
    return [head(item.task, onclose),
      make('div', { class: 'panel-body' },
        make('div', { class: 'decision ' + words.tone },
          make('p', { class: 'decision-title' }, words.decision),
          make('dl', {}, ...[['Why', words.reason], ['What would change it', words.changes], ['More checks needed', InferExplain.checks(words)]]
            .map(([name, text]) => make('div', {}, make('dt', {}, name), make('dd', {}, text))))),
        ...(InferWorkloads.coverage(item) ? [make('p', {}, InferWorkloads.coverage(item))] : []), ...notices(entry)),
      make('dl', { class: 'stats' },
        figure('Cost now', usd(item.cost)),
        figure('Candidate estimate', usd(item.candidateCost)),
        figure('Saving', usd(item.savings), !item.savings ? 'Counted only when ready' : item.checked > item.passed ? usd(item.savings - InferEngine.redoCost(item)) + ' if ' + item.current + ' answers the bad ones again' : '')),
      make('div', { class: 'panel-body' }, ...balance(item, limits, days), ...(setupLink(entry) ? [part('Next step', ...route(entry))] : []),
        make('details', { class: 'numbers' }, make('summary', {}, 'The numbers behind this'),
          make('p', { class: 'note' }, item.employee + ', ' + item.team + '. ' + item.current + ' to ' + item.candidate + '. ' + (options.days ? 'Checks count over all days. ' : '')
            + plural(item.checked, 'answer') + ' checked. Usage in this period covers ' + plural(item.requests, 'request') + ', ' + InferEngine.showCount(item.passed) + ' good enough, ' + plural(item.critical, 'serious mistake') + '.'),
          chart,
          ...(item.compared > 1 ? [make('p', { class: 'note small' }, item.compared + ' models were compared for this task. ' + (item.place > 1 ? 'This one was added after others had been checked, so it needs much stronger evidence than a first choice.' : 'Each one needs stronger evidence, because several models have several chances to look good by luck.'))] : []),
          make('p', {}, explainDrift(change, item.reason === 'recent'))),
        report(item, rows, options)),
      ...(plan ? [make('div', { class: 'panel-body plan' }, plan)] : [])];
  }

  const missing = onclose => [head('No usage in this period', onclose),
    make('div', { class: 'panel-body' }, make('p', {}, 'This workload has no records for the chosen period and person. Close this panel and clear the filters to see it.'))];

  return { view, missing, save };
})();
