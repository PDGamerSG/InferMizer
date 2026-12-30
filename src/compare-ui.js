// Page logic for compare.html. InferCompare.decide makes every decision. The functions here
// explain its result and list the differences between two answers for a person to read.
const InferCompareUI = (() => {
  const compare = typeof InferCompare !== 'undefined' ? InferCompare : require('./compare');
  const LINES = 400, KEYS = 200;

  // In the order that decide() applies them.
  const steps = [
    { basis: 'call failed', name: 'Failed call', asks: "Did the smaller model's call fail?" },
    { basis: 'tool choice', name: 'Tool choice', asks: 'Did both models call the same tools?' },
    { basis: 'JSON structure', name: 'JSON structure', asks: 'Are the keys and types the same?' },
    { basis: 'review', name: 'Review scores', asks: 'Did a reviewer score both answers?' },
    { basis: 'exact match', name: 'Exact match', asks: 'Are the words or values identical?' },
    { basis: 'tool arguments', name: 'Tool arguments', asks: 'Did the tools get the same arguments?' },
    { basis: 'no signal', name: 'No decision', asks: 'Nothing above applied, so a person must look.' }
  ];
  const titles = { pass: 'Pass', fail: 'Fail', unscored: 'No decision' };
  const hasTools = pair => Boolean(pair.current.tools?.length || pair.candidate.tools?.length);
  const isDocument = text => compare.parseDocument(text) !== undefined;

  // What happened at each step, read back from the basis that decide() returned.
  function trace(pair, { outcome, basis }) {
    const decided = steps.findIndex(step => step.basis === basis);
    // decide() stops at usable scores, so reaching a later step means there were none.
    const applied = { 'tool choice': hasTools(pair), 'JSON structure': isDocument(pair.current.text),
      review: false, 'tool arguments': hasTools(pair) };
    return steps.map((step, i) => ({ ...step, state: i > decided ? 'Not reached'
      : i === decided ? (outcome === 'unscored' ? 'Ends here' : 'Decided: ' + outcome)
      : step.basis === 'exact match' ? 'No match'
      : applied[step.basis] === false ? 'Did not apply' : 'Passed', decided: i === decided }));
  }

  const names = calls => [...new Set(calls.map(call => call.name))].join(', ');

  const explanations = {
    'call failed': () => ['The smaller model returned an error, so there is no answer to judge.',
      'Find out why the call failed, then run the same request again.'],
    'tool choice': ({ current, candidate }) => {
      const kind = compare.toolDifference(current, candidate);
      return [kind === 'missing' ? `The current model called ${names(current.tools)}. The smaller model called no tool.`
        : kind === 'extra' ? `The smaller model called ${names(candidate.tools)}. The current model called no tool.`
        : names(current.tools) === names(candidate.tools) ? 'Both models called the same tools, but not the same number of times.'
        : `The current model called ${names(current.tools)}. The smaller model called ${names(candidate.tools)}.`,
        'Make the tool descriptions clearer about when to use each one, then test again.'];
    },
    'JSON structure': ({ candidate }) => [isDocument(candidate.text)
      ? 'The current answer is JSON, and the smaller model changed its keys or types. A program that reads this answer could break.'
      : "The current answer is JSON, but the smaller model's answer is not valid JSON.",
      'Read the differences below. Describe the exact format in the prompt, then test again.'],
    review: ({ review }, { outcome, critical }, tolerance) => {
      if (critical) return ["A reviewer marked the smaller model's answer as a critical failure. No score can outweigh that.",
        'Fix the cause before you test this workload again.'];
      const scores = `The current model scored ${review.current} and the smaller model scored ${review.candidate}. `;
      if (Array.isArray(review.missing) && review.missing.length) return [scores + 'The smaller model missed a required criterion that the current model met: ' + review.missing.join(', ') + '.',
        'Check the answers against the task rubric.'];
      tolerance = review.tolerance ?? tolerance;
      const gap = tolerance === 0 ? 'no gap' : 'a gap of ' + tolerance;
      return outcome === 'pass'
        ? [scores + (review.candidate >= review.current ? 'The smaller model did at least as well.' : `You allow ${gap}, so this is close enough.`),
          'Check more answers from the same task.']
        : [scores + `You allow ${gap}, so this is too far behind.`, 'Read both answers to see what the smaller model missed.'];
    },
    'exact match': pair => [(isDocument(pair.current.text) ? 'Both answers hold the same keys and values. Key order and spacing do not count.'
      : pair.current.text.trim() ? 'Both answers have the same words. Capital letters and spacing do not count.'
      : 'Neither model wrote any text.') + (hasTools(pair) ? ' Both models made the same tool calls.' : ''),
      'Check more answers from the same task.'],
    'tool arguments': () => ['Both models called the same tools, but with different arguments.',
      'Compare the arguments below. If both are acceptable, add review scores and the scores will decide.'],
    'no signal': ({ current, candidate, review }) => {
      const a = current.text.trim(), b = candidate.text.trim(), score = 'Give both answers a score from 1 to 10.';
      if (!a && !b && !current.tools?.length) return ['Both answers are empty, so there is nothing to compare.', 'Paste an answer on each side, or choose an example.'];
      if (!a && b) return ["The current model's answer is empty, so there is nothing to compare against.", "Paste the current model's answer."];
      if (a && !b) return ["The smaller model's answer is empty.", "Paste the smaller model's answer. If the call returned nothing, mark it as failed."];
      if ((review?.current === undefined) !== (review?.candidate === undefined)) return ['The answers differ and only one of them has a score.', score];
      return [isDocument(a) ? 'Both answers have the same JSON structure but different values. Only a person can say which values are right.'
        : 'The answers use different words. That does not make either one wrong.', score];
    }
  };

  function explain(pair, result, { tolerance = compare.defaults.tolerance } = {}) {
    const { outcome, basis, critical } = result;
    const [reason, next] = explanations[basis](pair, result, tolerance);
    return { title: titles[outcome], next,
      reason: reason + (critical && basis !== 'review' ? ' It is also marked as a critical failure.' : ''),
      counts: critical ? 'One failed check. A critical failure blocks the whole workload at any pass rate.'
        : outcome === 'pass' ? 'One passed check.' : outcome === 'fail' ? 'One failed check.'
        : 'Not counted. It neither raises nor lowers the pass rate.' };
  }

  /**
   * Line differences by longest common subsequence. Lines that differ only in capitals or
   * spacing are the same, as in the exact match rule. Only the first `limit` lines of each
   * side are compared, because the work grows with the product of both lengths.
   */
  function lineDiff(before, after, limit = LINES) {
    const split = text => text.trim() ? text.replace(/\r\n?/g, '\n').trim().split('\n') : [];
    const all = [split(before), split(after)], [a, b] = all.map(lines => lines.slice(0, limit));
    const key = line => line.trim().toLowerCase().replace(/\s+/g, ' ');
    const ka = a.map(key), kb = b.map(key), width = b.length + 1;
    const length = new Uint16Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
      length[i * width + j] = ka[i] === kb[j] ? length[(i + 1) * width + j + 1] + 1
        : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
    }
    const rows = [];
    let i = 0, j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && ka[i] === kb[j]) { rows.push({ change: 'same', text: a[i++] }); j++; }
      else if (j >= b.length || (i < a.length && length[(i + 1) * width + j] >= length[i * width + j + 1])) rows.push({ change: 'missing', text: a[i++] });
      else rows.push({ change: 'extra', text: b[j++] });
    }
    return { rows, hidden: Math.max(0, ...all.map(lines => lines.length - limit)) };
  }

  const kind = value => value === null ? 'null' : Array.isArray(value) ? 'list'
    : { string: 'text', boolean: 'true or false' }[typeof value] ?? typeof value;

  // Key differences between two parsed JSON values. `same` counts equal values, `hidden` the rows past the limit.
  function jsonDiff(before, after, limit = KEYS) {
    const rows = [];
    let same = 0, hidden = 0;
    const add = row => { if (rows.length < limit) rows.push(row); else hidden++; };
    function walk(a, b, path) {
      const type = kind(a);
      if (type !== kind(b)) return add({ path, change: 'type', before: a, after: b });
      if (type !== 'object' && type !== 'list') {
        const equal = type === 'text' ? a.trim() === b.trim() : a === b;
        return equal ? void same++ : add({ path, change: 'value', before: a, after: b });
      }
      const inside = key => type === 'list' ? `${path}[${key}]` : path ? path + '.' + key : key;
      for (const key of Object.keys(a)) {
        if (Object.hasOwn(b, key)) walk(a[key], b[key], inside(key));
        else add({ path: inside(key), change: 'missing', before: a[key] });
      }
      for (const key of Object.keys(b)) if (!Object.hasOwn(a, key)) add({ path: inside(key), change: 'extra', after: b[key] });
    }
    walk(before, after, '');
    return { rows, same, hidden };
  }

  // Tool calls as one JSON value, keyed by tool name, so that call order does not show as a difference.
  function toolDocument(calls = []) {
    const parsed = calls.map(({ name, arguments: text }) => {
      if (typeof text !== 'string') return [name, text ?? {}];
      try { return [name, JSON.parse(text)]; } catch { return [name, text]; }
    }).sort((a, b) => (a[0] + JSON.stringify(a[1])).localeCompare(b[0] + JSON.stringify(b[1])));
    const seen = new Map();
    return Object.fromEntries(parsed.map(([name, value]) => {
      const count = (seen.get(name) || 0) + 1;
      seen.set(name, count);
      return [count > 1 ? `${name} (call ${count})` : name, value];
    }));
  }

  return { steps, trace, explain, lineDiff, jsonDiff, toolDocument, kind };
})();
if (typeof module !== 'undefined') module.exports = InferCompareUI;

// Other pages load this file only for the functions above.
if (typeof document !== 'undefined' && document.getElementById('checker')) (() => {
  const { make, percent, plural } = InferUI;
  const { trace, explain, lineDiff, jsonDiff, toolDocument, kind } = InferCompareUI;
  const $ = id => document.getElementById(id);
  const clip = (text, size) => text.length > size ? text.slice(0, size) + '… (' + plural(text.length - size, 'more character') + ')' : text;

  // Tool calls
  function addCall(side, { name = '', arguments: args = '' } = {}) {
    const hintId = 'hint-' + crypto.randomUUID();
    const tool = make('input', { type: 'text', class: 'tool-name', spellcheck: 'false', 'aria-describedby': hintId });
    const json = make('textarea', { class: 'tool-arguments', rows: 5, spellcheck: 'false', placeholder: '{"order": "5521"}', 'aria-describedby': hintId });
    tool.value = name;
    json.value = args;
    const row = make('div', { class: 'call' }, make('label', {}, 'Tool name', tool), make('label', {}, 'Arguments as JSON', json),
      make('p', { class: 'hint', id: hintId }),
      make('button', { type: 'button', class: 'button plain', onclick: () => {
        row.remove();
        $(side === 'current' ? 'addCurrent' : 'addCandidate').focus();
        edited();
      } }, 'Remove this call'));
    $(side + 'Tools').append(row);
    return tool;
  }

  function readCalls(side) {
    return [...$(side + 'Tools').children].flatMap(row => {
      const name = row.querySelector('.tool-name').value.trim(), args = row.querySelector('.tool-arguments').value.trim();
      let valid = true;
      try { if (args) JSON.parse(args); } catch { valid = false; }
      row.querySelector('.hint').textContent = !name && args ? 'Add the tool name. This call is ignored until it has one.'
        : valid ? '' : 'These arguments are not valid JSON, so they are compared as plain text.';
      return name ? [{ name, arguments: args || undefined }] : [];
    });
  }

  // Reading the form
  function readScores() {
    const inputs = [$('currentScore'), $('candidateScore')];
    const wrong = inputs.map(input => !input.validity.valid);
    inputs.forEach((input, i) => input.setAttribute('aria-invalid', wrong[i]));
    $('scoreHint').textContent = wrong.some(Boolean) ? 'Scores go from 1 to 10. Anything else is ignored.' : '';
    return inputs.map((input, i) => wrong[i] || input.value === '' ? undefined : Number(input.value));
  }

  function readPair() {
    const [current, candidate] = readScores();
    return { current: { text: $('currentText').value, tools: readCalls('current') },
      candidate: { text: $('candidateText').value, tools: readCalls('candidate'), error: $('failed').checked },
      review: { current, candidate, critical: $('critical').checked } };
  }

  // Differences
  const words = { missing: 'Missing', extra: 'Extra', value: 'New value', type: 'New type' };
  function keyTable(result, label) {
    if (!result.rows.length) return make('p', { class: 'panel-body' }, `${label}: no differences. ` + (result.same ? plural(result.same, 'value') + ' match.' : ''));
    const show = (row, side) => {
      if (!(side in row)) return make('span', { class: 'absent' }, 'Not there');
      const text = clip(JSON.stringify(row[side]), 160);
      return make('span', {}, text + (row.change === 'type' ? ' (' + kind(row[side]) + ')' : ''));
    };
    return make('table', { class: 'keys' },
      make('caption', {}, `${label}: ${plural(result.rows.length + result.hidden, 'difference')}, ${plural(result.same, 'matching value')}` +
        (result.hidden ? `. Only the first ${result.rows.length} are shown.` : '')),
      make('thead', {}, make('tr', {}, ...['Key', 'Change', 'Current model', 'Smaller model'].map(text => make('th', { scope: 'col' }, text)))),
      make('tbody', {}, ...result.rows.map(row => make('tr', {}, make('th', { scope: 'row' }, row.path || 'Whole answer'),
        make('td', {}, words[row.change]),
        make('td', { class: 'before' + ('before' in row ? '' : ' none'), 'data-side': 'Current' }, show(row, 'before')),
        make('td', { class: 'after' + ('after' in row ? '' : ' none'), 'data-side': 'Smaller' }, show(row, 'after'))))));
  }

  function lineList(a, b, exact) {
    const { rows, hidden } = lineDiff(a, b);
    if (!rows.length) return make('p', { class: 'panel-body' }, 'Text: both answers are empty.');
    const changed = rows.filter(row => row.change !== 'same').length;
    const who = { same: 'Both', missing: 'Current', extra: 'Smaller' };
    return make('div', {},
      make('p', { class: 'caption' }, 'Text: ' + (changed ? plural(changed, 'different line') : 'no different lines') +
        (exact && changed ? '. Only the line breaks differ, and they do not count' : '') +
        (hidden ? `. Only the first ${Math.max(...['missing', 'extra'].map(side => rows.filter(row => row.change === side || row.change === 'same').length))} lines of each answer are compared` : '') + '.'),
      make('div', { class: 'lines', tabindex: 0, role: 'region', 'aria-label': 'Line differences' },
        ...rows.map(row => make('p', { class: row.change }, make('span', {}, who[row.change]), clip(row.text, 600)))));
  }

  function renderDifferences(pair, result) {
    const nodes = [], a = pair.current, b = pair.candidate, tools = a.tools.length || b.tools.length;
    if (tools) nodes.push(keyTable(jsonDiff(toolDocument(a.tools), toolDocument(b.tools)), 'Tool calls'));
    const before = InferCompare.parseDocument(a.text), after = InferCompare.parseDocument(b.text);
    if (before !== undefined && after !== undefined) nodes.push(keyTable(jsonDiff(before, after), 'JSON'));
    else if (!tools || a.text.trim() || b.text.trim()) nodes.push(lineList(a.text, b.text, result.basis === 'exact match'));
    $('differences').replaceChildren(...nodes);
  }

  // Verdict
  let announced = '', announceTimer;
  function announce(message, quiet) {
    clearTimeout(announceTimer);
    if (quiet) { announced = message; return; }
    announceTimer = setTimeout(() => {
      if (message !== announced) $('announce').textContent = announced = message;
    }, 1000);
  }

  function show({ outcome = 'unscored', title, reason, next, counts }, order) {
    $('outcome').dataset.outcome = outcome;
    $('verdict').textContent = title;
    $('reason').textContent = reason;
    $('next').textContent = next;
    $('counts').textContent = counts;
    $('order').replaceChildren(...order.map(step => make('li', step.decided ? { class: 'decided', 'aria-current': 'step' } : { class: step.state === 'Passed' ? 'passed' : '' },
      make('div', {}, make('strong', {}, step.name), make('span', {}, step.asks)), make('em', {}, step.state))));
  }

  function update(quiet) {
    const pair = readPair(), tolerance = Number($('tolerance').value);
    $('toleranceValue').textContent = plural(tolerance, 'point');
    $('toolCount').textContent = `${pair.current.tools.length} current, ${pair.candidate.tools.length} smaller`;
    try {
      const result = InferCompare.decide(pair, { tolerance }), words = explain(pair, result, { tolerance });
      renderDifferences(pair, result);
      show({ ...words, outcome: result.outcome }, trace(pair, result));
      announce(`${words.title}. ${words.reason}`, quiet === true);
    } catch (error) {
      // JSON nested thousands of levels deep overflows the recursive comparison.
      if (!(error instanceof RangeError)) throw error;
      $('differences').replaceChildren();
      show({ title: 'No decision', reason: 'This JSON is nested too deeply to compare.', next: 'Paste a smaller part of each answer.', counts: 'Not counted.' }, []);
      announce('No decision. This JSON is nested too deeply to compare.');
    }
  }

  let updateTimer;
  function edited() {
    for (const button of $('examples').children) button.setAttribute('aria-pressed', false);
    $('request').textContent = 'Edited pair. Nothing you type or paste leaves this page.';
    clearTimeout(updateTimer);
    updateTimer = setTimeout(update, 150);
  }

  function load({ request = '', current = {}, candidate = {}, review = {} }, button) {
    clearTimeout(updateTimer);
    $('currentText').value = current.text ?? '';
    $('candidateText').value = candidate.text ?? '';
    $('currentScore').value = review.current ?? '';
    $('candidateScore').value = review.candidate ?? '';
    $('critical').checked = review.critical === true;
    $('failed').checked = Boolean(candidate.error);
    $('tolerance').value = InferCompare.defaults.tolerance;
    for (const [side, answer] of [['current', current], ['candidate', candidate]]) {
      $(side + 'Tools').replaceChildren();
      for (const call of answer.tools ?? []) addCall(side, call);
    }
    $('tools').open = Boolean(current.tools?.length || candidate.tools?.length);
    for (const other of $('examples').children) other.setAttribute('aria-pressed', other === button);
    $('request').replaceChildren(...(button ? [make('strong', {}, 'The request: '), request] : ['Paste one answer on each side. Nothing you type or paste leaves this page.']));
  }

  for (const example of InferExamples) {
    const button = make('button', { type: 'button', 'aria-pressed': false, onclick: () => { load(example, button); update(); } }, example.label);
    $('examples').append(button);
  }
  $('clear').addEventListener('click', () => { load({}); update(); $('currentText').focus(); });
  $('addCurrent').addEventListener('click', () => { addCall('current').focus(); });
  $('addCandidate').addEventListener('click', () => { addCall('candidate').focus(); });
  $('checker').addEventListener('input', edited);
  $('checker').addEventListener('submit', event => event.preventDefault());

  // Evidence, with figures from the engine
  const { minimum, threshold } = InferEngine.policy;
  $('evidenceText').textContent = `One pass proves little. Each result adds one check to its workload. A workload is ready to move after at least ${minimum} checks, when the evidence supports a pass rate of at least ${percent(threshold)}.`;
  for (const passed of [minimum, minimum - 1]) {
    const row = { passed, checked: minimum, critical: 0, cost: 1, candidateCost: 0 }, proof = InferPolicy.evidence(row);
    $('proofs').append(make('li', {}, make('p', {}, make('strong', {}, `${passed} of ${minimum} passed`),
      ` supports at least ${percent(proof.bound, 1)}. ` + (proof.needed ? `Ready after ${proof.needed} more checks at the same pass rate.` : 'Ready.')),
      InferCharts.track(proof, InferEngine.policy)));
  }

  load(InferExamples[0], $('examples').firstElementChild);
  update(true);
})();
