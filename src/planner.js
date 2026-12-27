// What-if savings planner. It estimates costs from the current analysis and never changes
// real traffic. The engine decides eligibility. Monetary values are USD micros.
const InferPlanner = (() => {
  const defaults = Object.freeze({ rollout: 1, retries: 0, overhead: 0 });
  const MAX_USD = 1e8;

  const eligible = analysis => analysis.recommendations.filter(item => item.status === 'Recommend' && item.savings > 0);

  function checkShare(value, name) {
    if (!(Number.isFinite(value) && value >= 0 && value <= 1)) throw new RangeError(name + ' must be between 0 and 1');
  }

  // Text from the overhead field to micros. Returns null when it is not a usable amount.
  function toMicros(text) {
    const value = String(text).trim() === '' ? 0 : Number(text);
    return value >= 0 && value <= MAX_USD ? Math.round(value * 1e6) : null;
  }

  /**
   * Cost of moving a share of the selected workloads. A retried request is billed twice:
   * once on the smaller model and once more on the current model. Keys that are not
   * eligible are ignored, so those workloads keep their full current cost.
   */
  function plan(analysis, { selected, rollout = defaults.rollout, retries = defaults.retries, overhead = defaults.overhead } = {}) {
    checkShare(rollout, 'Rollout');
    checkShare(retries, 'Retry rate');
    if (!Number.isSafeInteger(overhead) || overhead < 0) throw new RangeError('Overhead must be a whole number of micros, 0 or more');
    const keys = selected && new Set(selected);
    const items = eligible(analysis).filter(item => !keys || keys.has(item.key)).map(item => {
      const moved = Math.round(item.cost * rollout);
      const candidate = Math.round(item.candidateCost * rollout);
      const retry = Math.round(moved * retries);
      return { key: item.key, moved, candidate, retry, net: moved - candidate - retry };
    });
    const sum = field => items.reduce((total, item) => total + item[field], 0);
    const moved = sum('moved'), candidate = sum('candidate'), retry = sum('retry');
    const parts = { current: analysis.cost - moved, candidate, retry, overhead };
    const projected = parts.current + candidate + retry + overhead;
    return { before: analysis.cost, projected, net: analysis.cost - projected, parts, items,
      // Retry rate at which net savings reach zero. Negative when overhead alone exceeds the savings.
      breakEven: moved ? (moved - candidate - overhead) / moved : null };
  }

  // Share of quality checks that failed, weighted by spend because retries are billed by spend.
  function measuredFailure(analysis, selected) {
    const keys = new Set(selected);
    let cost = 0, failed = 0;
    for (const item of eligible(analysis)) {
      if (!keys.has(item.key) || !item.checked) continue;
      cost += item.cost;
      failed += item.cost * (item.checked - item.passed) / item.checked;
    }
    return cost ? failed / cost : null;
  }

  // Everything below needs a page. Labels come from usage files, so they are only inserted as text.
  const { make } = typeof InferUI !== 'undefined' ? InferUI : {};
  // Whole cents at every size, so that the parts visibly add up.
  const usd = micros => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD',
    maximumFractionDigits: micros && Math.abs(micros) < 1e4 ? 6 : 2 });
  const percent = value => (value * 100).toLocaleString('en-US', { maximumFractionDigits: 1 }) + '%';
  const partNames = { current: 'Current models', candidate: 'Smaller models', retry: 'Fallback retries', overhead: 'Evaluation overhead' };

  let analysis, ui;
  // Workloads the user turned off. Newly eligible workloads therefore start selected.
  const excluded = new Set();
  const chosen = () => eligible(analysis).map(item => item.key).filter(key => !excluded.has(key));

  function row(name) {
    const label = make('span', {}, name), value = make('strong', { class: 'plan-value' });
    const bar = make('div', { class: 'plan-bar', 'aria-hidden': 'true' });
    return { label, value, bar, node: make('div', { class: 'plan-row' }, label, bar, value) };
  }

  function slider(text, step) {
    const output = make('output'), input = make('input', { type: 'range', min: 0, max: 100, step, oninput: calculate });
    return { input, output, node: make('label', { class: 'plan-slider' }, make('span', {}, text), output, input) };
  }

  function mount() {
    const summary = document.querySelector('main > .summary');
    if (!summary) return false;
    const root = make('section', { class: 'planner', id: 'planner', 'aria-label': 'What-if savings planner' });
    summary.after(root);
    ui = { root, badge: make('span', { class: 'plan-badge' }), verdict: make('p', { class: 'plan-verdict', role: 'status' }),
      today: row('Today'), after: row('With this plan'), net: row('Net saving'),
      rollout: slider('Rollout, share of requests moved', 5), retries: slider('Fallback retries, share of moved requests', 0.5),
      evidence: make('p', { class: 'plan-hint' }), breakEven: make('p', { class: 'plan-hint' }),
      period: make('span'), problem: make('p', { class: 'plan-problem', id: 'plan-problem', role: 'alert' }),
      list: make('ul', { class: 'plan-list' }), others: make('p', { class: 'plan-hint' }), checks: new Map(), parts: {}, segments: {} };
    ui.today.bar.append(make('i', { class: 'plan-current' }));
    ui.net.bar.append(make('i'));
    const legend = make('dl', { class: 'plan-parts' });
    for (const [part, name] of Object.entries(partNames)) {
      ui.segments[part] = make('i', { class: 'plan-' + part });
      ui.after.bar.append(ui.segments[part]);
      ui.parts[part] = make('dd');
      legend.append(make('div', {}, make('dt', {}, make('i', { class: 'plan-' + part, 'aria-hidden': 'true' }), name), ui.parts[part]));
    }
    ui.overhead = make('input', { type: 'number', min: 0, max: MAX_USD, step: '0.01', inputmode: 'decimal',
      'aria-describedby': 'plan-problem', oninput: calculate });
    ui.measured = make('button', { class: 'button', type: 'button', onclick: () => {
      ui.retries.input.value = ui.measured.value;
      calculate();
    } });
    const setAll = on => () => {
      for (const item of eligible(analysis)) {
        if (on) excluded.delete(item.key);
        else excluded.add(item.key);
      }
      calculate();
    };
    ui.bulk = make('div', { class: 'plan-actions' }, make('button', { class: 'button', type: 'button', onclick: setAll(true) }, 'Select all'),
      make('button', { class: 'button', type: 'button', onclick: setAll(false) }, 'Clear selection'));

    const title = make('span', { class: 'plan-title' }, make('strong', { role: 'heading', 'aria-level': 2 }, 'What-if savings planner'),
      make('span', {}, 'Include rollout, retries and evaluation costs'));
    const assumptions = make('fieldset', {}, make('legend', {}, 'Assumptions'), ui.rollout.node, ui.retries.node,
      make('p', { class: 'plan-hint' }, 'Each retry pays for both the smaller model call and a second call to the current model.'),
      ui.evidence, ui.measured, ui.breakEven,
      make('label', { class: 'plan-cost' }, make('span', {}, 'Evaluation overhead in USD, total for ', ui.period), ui.overhead), ui.problem,
      make('button', { class: 'button', type: 'button', onclick: () => { reset(); calculate(); } }, 'Reset plan'));
    const workloads = make('fieldset', {}, make('legend', {}, 'Workloads to move'), ui.bulk, ui.list, ui.others);
    root.append(make('details', {}, make('summary', {}, title, ui.badge),
      make('div', { class: 'plan-body' }, ui.verdict,
        make('div', { class: 'plan-chart' }, ui.today.node, ui.after.node, ui.net.node), legend,
        make('div', { class: 'plan-inputs' }, assumptions, workloads),
        make('p', { class: 'plan-hint' }, 'This is an estimate from recorded usage. It does not change any live traffic.'))));
    reset();
    return true;
  }

  function listWorkloads() {
    const items = eligible(analysis), rest = analysis.workloads.length - items.length;
    ui.checks.clear();
    ui.list.replaceChildren(...items.map(item => {
      const input = make('input', { type: 'checkbox', onchange: () => {
        if (input.checked) excluded.delete(item.key);
        else excluded.add(item.key);
        calculate();
      } });
      const net = make('span', { class: 'plan-item-net' });
      ui.checks.set(item.key, { input, net });
      const evidence = item.passed.toLocaleString('en-US') + ' of ' + item.checked.toLocaleString('en-US') + ' checks passed';
      return make('li', {}, make('label', {}, input, make('span', { class: 'plan-item' }, make('strong', {}, item.task),
        make('span', {}, item.employee + ', ' + item.team),
        make('span', {}, item.current + ' to ' + item.candidate + ', ' + evidence)), net));
    }));
    ui.bulk.hidden = !items.length;
    const kept = rest === 1 ? '1 workload does not meet the policy and stays on the current model.'
      : rest + ' workloads do not meet the policy and stay on the current model.';
    ui.others.textContent = (items.length ? '' : 'No workload is eligible under the current filters and policy. ') + (rest ? kept : '');
  }

  function calculate() {
    const overhead = ui.overhead.validity.badInput ? null : toMicros(ui.overhead.value);
    const selected = chosen(), rollout = Number(ui.rollout.input.value) / 100, retries = Number(ui.retries.input.value) / 100;
    const result = plan(analysis, { selected, rollout, retries, overhead: overhead ?? 0 });
    const { before, projected, net, parts, breakEven } = result, loss = net < 0;

    ui.problem.hidden = overhead !== null;
    ui.problem.textContent = overhead === null ? 'Enter an amount from 0 to 100,000,000. Overhead is counted as $0 until then.' : '';
    ui.overhead.setAttribute('aria-invalid', overhead === null);
    for (const [control, value] of [[ui.rollout, rollout], [ui.retries, retries]]) {
      control.output.textContent = percent(value);
      control.input.setAttribute('aria-valuetext', percent(value));
    }

    ui.root.classList.toggle('plan-loss', loss);
    const outcome = loss ? 'Extra cost' : 'Net saving';
    ui.badge.replaceChildren(outcome + ' ', make('strong', {}, usd(Math.abs(net))));
    ui.verdict.textContent = loss ? 'This plan costs ' + usd(-net) + ' more than today.'
      : net ? 'This plan saves ' + usd(net) + ', or ' + percent(net / before) + ' of current spend.'
      : selected.length && rollout ? 'This plan breaks even.' : 'Nothing moves in this plan, so there is no saving.';

    // All three bars share one scale. The last one spans the distance between the first two.
    const scale = Math.max(before, projected, 1), width = value => value / scale * 100 + '%';
    ui.today.bar.firstChild.style.width = width(before);
    for (const part of Object.keys(partNames)) {
      ui.segments[part].style.width = width(parts[part]);
      ui.parts[part].textContent = usd(parts[part]);
    }
    const gap = ui.net.bar.firstChild;
    gap.style.marginLeft = width(Math.min(before, projected));
    gap.style.width = width(Math.abs(net));
    ui.today.value.textContent = usd(before);
    ui.after.value.textContent = usd(projected);
    ui.net.label.textContent = outcome;
    ui.net.value.textContent = usd(Math.abs(net));

    const nets = new Map(result.items.map(item => [item.key, item.net]));
    for (const [key, { input, net: cell }] of ui.checks) {
      const value = nets.get(key);
      input.checked = nets.has(key);
      cell.textContent = value === undefined ? 'Stays' : value < 0 ? usd(-value) + ' extra' : usd(value) + ' saved';
      cell.classList.toggle('plan-negative', value < 0);
    }

    const failure = measuredFailure(analysis, selected);
    ui.evidence.hidden = ui.measured.hidden = failure === null;
    if (failure !== null) {
      // Round up to the slider step so the suggestion is never below the evidence.
      const suggestion = Math.ceil(failure * 200 - 1e-9) / 2;
      ui.evidence.textContent = percent(failure) + ' of quality checks failed on the selected workloads, weighted by spend.';
      ui.measured.value = suggestion;
      ui.measured.textContent = 'Use ' + suggestion + '% retries';
    }
    ui.breakEven.hidden = breakEven === null;
    if (breakEven !== null) ui.breakEven.textContent = breakEven < 0 ? 'The overhead is larger than the saving, even with no retries.'
      : 'Savings reach zero at ' + percent(breakEven) + ' retries.';
  }

  // Called when the data source changes, and by the reset button.
  function reset() {
    excluded.clear();
    if (!ui) return;
    ui.rollout.input.value = defaults.rollout * 100;
    ui.retries.input.value = defaults.retries * 100;
    ui.overhead.value = defaults.overhead;
  }

  // Called after every analysis, so filters and policy changes always apply.
  function update(next) {
    analysis = next;
    if (!ui && !mount()) return;
    const start = analysis.series[0]?.date;
    ui.period.textContent = !start || start === analysis.end ? analysis.end : start + ' to ' + analysis.end;
    listWorkloads();
    calculate();
  }

  return { eligible, plan, measuredFailure, toMicros, update, reset };
})();
if (typeof module !== 'undefined') module.exports = InferPlanner;
