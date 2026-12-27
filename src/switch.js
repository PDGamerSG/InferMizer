// The gradual switch in the workload details: the planned steps, and advice for the current one.
// InferRollout makes every decision. This file reads what people type and words the result.
const InferSwitch = (() => {
  const ui = typeof InferUI !== 'undefined' ? InferUI : require('./ui');
  const rollout = typeof InferRollout !== 'undefined' ? InferRollout : require('./rollout');
  const { make, usd, percent, plural } = ui;
  const enough = rollout.defaults.requests;
  const roles = { candidate: 'smaller model', current: 'current model' };
  const labels = { requests: 'Requests', errors: 'Errors', p95: 'p95 in ms' };
  // Typed numbers survive a re-render of the workspace, but not a reload of the page.
  const drafts = new Map();
  let views = 0;

  // Reads "1200", "1,200" or "1 200". An empty field is null, which is not the same as 0.
  function parse(text, field) {
    const value = text.trim().replace(field === 'p95' ? /\s*ms$/i : '', '');
    if (!value) return { value: null };
    if (/^[-\u2212]/.test(value)) return { problem: 'Use a number of 0 or more.' };
    if (!/^(\d+|\d{1,3}([,\s]\d{3})+)(\.\d+)?$/.test(value)) {
      return { problem: field === 'p95' ? 'Use milliseconds, such as 900.' : 'Use digits only, such as 1200.' };
    }
    const number = Number(value.replace(/[,\s]/g, ''));
    if (number > Number.MAX_SAFE_INTEGER) return { problem: 'That number is too large.' };
    if (field === 'p95') return number > 0 ? { value: number } : { problem: 'Use a time above 0, or leave it empty.' };
    return Number.isInteger(number) ? { value: number } : { problem: 'Use a whole number, such as 1200.' };
  }

  /**
   * Turn typed text into advice. `values` holds the text of each field, such as "candidate.errors".
   * Returns { problems } by field, { ask } when a number is missing, or { advice, gap }, where
   * gap names a check that could not run.
   */
  function judge(values, { step, verdict, drift }) {
    const sides = { candidate: {}, current: {} }, problems = {};
    for (const side in sides) {
      for (const field in labels) {
        const { value, problem } = parse(values[side + '.' + field] || '', field);
        sides[side][field] = value;
        if (problem) problems[side + '.' + field] = problem;
      }
      const { requests, errors } = sides[side];
      if (requests !== null && errors > requests) {
        problems[side + '.errors'] = 'More errors than requests. Use ' + requests.toLocaleString('en-US') + ' or fewer.';
      }
    }
    if (Object.keys(problems).length) return { problems };

    const { candidate, current } = sides;
    const given = side => Object.values(side).some(value => value !== null);
    if (!given(candidate) && !given(current)) return { ask: 'Enter the requests and errors of the smaller model since this step began.' };
    for (const side in sides) {
      if (side === 'current' && !given(current)) continue;
      if (sides[side].requests === null) return { ask: 'Add the requests of the ' + roles[side] + '.' };
      if (sides[side].errors === null) return { ask: 'Add the errors of the ' + roles[side] + '. Enter 0 if there were none.' };
    }
    const count = side => ({ requests: side.requests ?? 0, errors: side.errors ?? 0, p95: side.p95 ?? 0 });
    const advice = rollout.guard({ step, verdict, drift, candidate: count(candidate), current: count(current) });
    const healthy = advice.action === 'advance' || advice.action === 'complete';
    const gap = !healthy ? ''
      : count(current).requests < enough ? 'Response times were not compared, because the current model has fewer than ' + enough + ' requests at this step.'
      : !candidate.p95 || !current.p95 ? 'Response times were not compared. Add p95 for both models to include them.' : '';
    return { advice, gap };
  }

  // The words for each action. "tone" is a badge class.
  function describe({ action, share }) {
    const to = percent(share);
    return {
      advance: { badge: 'Advance', tone: 'ready', title: 'Raise the smaller model to ' + to, next: 'After the change, count requests and errors from zero.' },
      hold: { badge: 'Hold', tone: 'promising', title: 'Stay at ' + to, next: 'Leave routing as it is and check again later.' },
      'roll back': { badge: 'Roll back', tone: 'not-ready', title: 'Return every request to the current model', next: 'Find the cause before you try again.' },
      complete: { badge: 'Complete', tone: 'switch-done', title: 'Keep the smaller model at ' + to, next: 'No routing change is left to make.' }
    }[action];
  }

  // Invented traffic that matches the share of the step. At 100% the current model gets none.
  function example(share) {
    const small = 60, large = Math.round(small * (1 - share) / share);
    return { 'candidate.requests': String(small), 'candidate.errors': '1', 'candidate.p95': '900',
      ...(large ? { 'current.requests': String(large), 'current.errors': String(Math.round(large / 100)), 'current.p95': '1100' } : {}) };
  }

  const rough = n => n >= 10 ? Math.round(n).toLocaleString('en-US') : n >= 0.1 ? String(Number(n.toFixed(1))) : 'Under 0.1';
  const money = micros => micros < 5000 ? 'Under $0.01' : usd(micros);

  // Mulberry is the current model. Blue fills it from the left as the smaller model takes over.
  function bar(share) {
    const fill = make('i'), node = make('div', { class: 'switch-bar', 'aria-hidden': 'true' }, fill);
    fill.style.width = percent(share);
    return node;
  }

  const model = (side, name) => [make('i', { class: 'switch-key ' + side, 'aria-hidden': 'true' }), make('span', {}, side === 'candidate' ? 'Smaller model ' : 'Current model ', make('strong', {}, name))];

  function planned(steps, item, drift) {
    const total = steps.reduce((sum, step) => sum + step.daysNeeded, 0);
    const fact = (value, label) => make('div', {}, make('dt', {}, label), make('dd', {}, value));
    return make('section', {},
      make('h3', { class: 'heading' }, 'Switch gradually'),
      make('p', { class: 'note' }, 'Move on only while a step stays healthy. Each one needs ' + enough + ' requests before you can judge it, so the whole switch takes about ' + plural(total, 'day') + ' at the current traffic.'),
      ...(drift === 'Worse' ? [make('div', { class: 'switch-wait' }, make('strong', {}, 'Wait before you start'),
        make('p', {}, 'Recent answers passed their checks less often than earlier ones. Find the cause before you move the first ' + percent(steps[0].share) + ', then use this plan.'))] : []),
      make('p', { class: 'switch-models' }, make('span', {}, ...model('candidate', item.candidate)), make('span', {}, ...model('current', item.current))),
      make('ol', { class: 'switch-plan' }, ...steps.map(step => make('li', {},
        make('p', { class: 'switch-share' }, make('strong', {}, percent(step.share)), make('span', {}, ' of requests')),
        bar(step.share),
        make('dl', {}, fact(rough(step.requestsPerDay), 'requests a day'), fact(money(step.savingPerDay), 'saved a day'),
          fact(plural(step.daysNeeded, 'day'), 'needed'))))),
      make('p', { class: 'note small' }, 'InferMizer only gives advice. The person or gateway that controls routing applies each change.'));
  }

  function checker(steps, item, drift) {
    if (!drafts.has(item.key)) drafts.set(item.key, { step: 0, values: {}, samples: {} });
    const draft = drafts.get(item.key), id = 'switch-' + ++views;
    // Each step keeps its own numbers, because the advice counts only traffic since the step began.
    const values = () => draft.values[draft.step] ||= {};
    const samples = () => draft.samples[draft.step] ||= new Set();
    const inputs = {}, problems = {};

    const field = (side, name) => {
      const key = side + '.' + name;
      inputs[key] = make('input', { type: 'text', inputmode: name === 'p95' ? 'decimal' : 'numeric', autocomplete: 'off', oninput: event => {
        values()[key] = event.target.value;
        samples().delete(key);
        update();
      } });
      return make('label', {}, make('span', {}, labels[name]), inputs[key]);
    };
    const group = side => {
      problems[side] = make('p', { class: 'switch-problem', id: id + '-' + side + '-problem', hidden: '' });
      return make('fieldset', {}, make('legend', {}, make('span', {}, ...model(side, item[side]))),
        make('div', { class: 'switch-fields' }, ...Object.keys(labels).map(name => field(side, name))), problems[side]);
    };

    const choices = steps.map((step, i) => make('button', { type: 'button', onclick: () => { draft.step = i; show(); } }, percent(step.share)));
    const sample = make('p', { class: 'switch-sample', role: 'status' });
    const fill = make('button', { type: 'button', class: 'button', onclick: () => {
      const next = filled() ? {} : example(steps[draft.step].share);
      draft.values[draft.step] = next;
      draft.samples[draft.step] = new Set(Object.keys(next));
      show();
    } });
    const filled = () => Object.values(values()).some(Boolean);
    const result = make('div', { class: 'switch-result dark', role: 'status', 'aria-atomic': 'true' });

    function update() {
      let outcome;
      try {
        outcome = judge(values(), { step: draft.step, verdict: item.status, drift });
      } catch (error) {
        outcome = { ask: 'These numbers could not be checked. ' + error.message + '.' };
      }
      for (const side in problems) {
        const found = Object.keys(labels).filter(name => outcome.problems?.[side + '.' + name]);
        problems[side].hidden = !found.length;
        problems[side].replaceChildren(...found.map(name => make('span', {}, labels[name] + ': ' + outcome.problems[side + '.' + name])));
      }
      for (const [key, input] of Object.entries(inputs)) {
        const wrong = Boolean(outcome.problems?.[key]);
        input.setAttribute('aria-invalid', wrong);
        input.setAttribute('aria-describedby', wrong ? problems[key.split('.')[0]].id : '');
      }
      fill.textContent = filled() ? 'Clear these numbers' : 'Fill with an example';
      const label = samples().size ? 'Example values, not your traffic.' : '';
      if (sample.textContent !== label) sample.textContent = label;

      const words = outcome.advice && describe(outcome.advice), share = outcome.advice?.share;
      const content = words ? [
        make('span', { class: 'badge ' + words.tone }, words.badge),
        make('h4', {}, words.title),
        make('p', {}, outcome.advice.reason),
        ...(outcome.gap ? [make('p', {}, outcome.gap)] : []),
        make('div', { class: 'switch-after' }, bar(share),
          make('p', {}, make('span', {}, 'Smaller model ' + percent(share)), make('span', {}, 'Current model ' + percent(1 - share)))),
        make('p', { class: 'note' }, words.next)
      ] : [make('h4', {}, outcome.problems ? 'Correct the marked number' : 'No advice yet'),
        make('p', { class: 'note' }, outcome.ask || 'The advice returns when every number can be read.')];
      // Replacing equal content would make a screen reader repeat it on every key press.
      if (result.textContent !== content.map(node => node.textContent).join('')) result.replaceChildren(...content);
    }

    function show() {
      choices.forEach((button, i) => button.setAttribute('aria-pressed', i === draft.step));
      for (const key in inputs) inputs[key].value = values()[key] || '';
      update();
    }

    const node = make('section', {},
      make('h3', { class: 'heading' }, 'Check a step'),
      make('p', { class: 'note' }, 'Choose the step you are on. Then copy its totals so far from your gateway or logs. Each step keeps its own numbers.'),
      make('div', { class: 'segments switch-choice', role: 'group', 'aria-label': 'Current step' }, ...choices),
      group('candidate'), group('current'),
      make('p', { class: 'note small' }, 'p95 is the time within which 95% of responses finish. It is optional.'),
      make('div', { class: 'switch-actions' }, fill, sample),
      result);
    show();
    return node;
  }

  /** The section for one workload, or null when it has no plan. */
  function view({ item, days, drift }) {
    const steps = rollout.plan(item, days);
    if (!steps.length) return null;
    return make('div', { class: 'switch' }, make('div', { class: 'switch-body' }, planned(steps, item, drift), checker(steps, item, drift)));
  }

  return { view, parse, judge, describe, example, rough, money };
})();
if (typeof module !== 'undefined') module.exports = InferSwitch;
