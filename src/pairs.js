// Views of stored answer pairs: speed and cost per task, and a list to read the answers.
// pairs.html and live.html use them, so nothing here depends on the markup of a page.
const InferPairs = (() => {
  const { make, usd, percent, plural, day } = typeof InferUI !== 'undefined' ? InferUI : require('./ui');
  // wordDiff() needs none of these, so a page that only uses that function does not have to load them.
  const compare = () => typeof InferCompare !== 'undefined' ? InferCompare : require('./compare');
  const reader = () => typeof InferCompareUI !== 'undefined' ? InferCompareUI : require('./compare-ui');
  const speeds = () => typeof InferPerformance !== 'undefined' ? InferPerformance : require('./performance');

  const CELLS = 4e6, CHARACTERS = 4e5; // Largest word comparison: about 2,000 changed words on each side.
  const PAGE = 25, GROUPS = 8, LONG = 6000;

  // Differences between two texts

  // A word, a number such as 1,240.50, or one other character, each with the space around it.
  // Scripts without spaces between words are split into characters.
  const dense = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}', letter = '(?:(?![' + dense + '])[\\p{L}\\p{M}\\p{N}_])';
  const token = new RegExp('(?:^\\s+)?(?:\\p{N}+(?:[.,]\\p{N}+)+|' + letter + '+(?:[\'’]' + letter + '+)*|[^\\s]\\p{M}*)\\s*|^\\s+$', 'gu');

  /**
   * Word differences by longest common subsequence. Spacing is not a difference. Each part has
   * its text in both answers: "missing" parts are only in `before`, "extra" parts only in `after`.
   * All `before` texts together are the first answer, and all `after` texts the second.
   * If too many words differ, `limited` is true and everything between the shared start and end
   * is one change, because the work grows with the product of both lengths.
   */
  function wordDiff(before, after, { cells = CELLS, characters = CHARACTERS } = {}) {
    const texts = [String(before ?? ''), String(after ?? '')], parts = [];
    const push = (change, a, b) => {
      const last = parts.at(-1);
      if (last?.change === change) { last.before += a; last.after += b; } else if (a || b) parts.push({ change, before: a, after: b });
    };
    if (texts[0].length + texts[1].length > characters && texts[0] !== texts[1]) {
      push('missing', texts[0], '');
      push('extra', '', texts[1]);
      return { parts, limited: true };
    }
    const [a, b] = texts.map(text => text.match(token) ?? []), [ka, kb] = [a, b].map(list => list.map(word => word.trim()));
    let start = 0, end = 0;
    while (start < a.length && start < b.length && ka[start] === kb[start]) start++;
    while (end < a.length - start && end < b.length - start && ka.at(-1 - end) === kb.at(-1 - end)) end++;
    const rows = a.length - start - end, columns = b.length - start - end, limited = rows * columns > cells;
    for (let i = 0; i < start; i++) push('same', a[i], b[i]);
    if (limited) {
      push('missing', a.slice(start, start + rows).join(''), '');
      push('extra', '', b.slice(start, start + columns).join(''));
    } else {
      const width = columns + 1, length = new Uint32Array((rows + 1) * width);
      for (let i = rows - 1; i >= 0; i--) for (let j = columns - 1; j >= 0; j--) {
        length[i * width + j] = ka[start + i] === kb[start + j] ? length[(i + 1) * width + j + 1] + 1 : Math.max(length[(i + 1) * width + j], length[i * width + j + 1]);
      }
      let i = 0, j = 0;
      while (i < rows || j < columns) {
        if (i < rows && j < columns && ka[start + i] === kb[start + j]) push('same', a[start + i++], b[start + j++]);
        else if (j >= columns || (i < rows && length[(i + 1) * width + j] >= length[i * width + j + 1])) push('missing', a[start + i++], '');
        else push('extra', '', b[start + j++]);
      }
    }
    for (let i = end; i > 0; i--) push('same', a.at(-i), b.at(-i));
    return { parts, limited };
  }

  const words = text => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;

  // Reading pairs

  // Message content can be text, a list of parts or missing.
  function content(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(part => typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : '[' + (part?.type ?? 'attachment') + ']').join('\n');
    return value === null || value === undefined ? '' : JSON.stringify(value);
  }
  const calls = list => (Array.isArray(list) ? list : []).filter(call => call && typeof call === 'object')
    .map(call => ({ name: String(call.name ?? call.function?.name ?? 'unnamed tool'), arguments: call.arguments ?? call.function?.arguments }));
  const callText = call => 'Tool call: ' + call.name + ' ' + (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments ?? {}));
  const messages = pair => (Array.isArray(pair.messages) ? pair.messages : []).filter(message => message && typeof message === 'object')
    .map(message => ({ role: String(message.role ?? 'message'), text: [content(message.content), ...calls(message.tool_calls).map(callText)].filter(Boolean).join('\n') }));

  const deep = { outcome: 'unscored', basis: 'too deep', critical: false };
  // JSON nested thousands of levels deep overflows the recursive comparison.
  function shallow(action, otherwise) {
    try { return action(); } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return otherwise;
    }
  }

  const known = new WeakMap();
  /** The pair with predictable fields, and its result. Files can hold answers without text or with odd tool calls. */
  function read(pair) {
    if (known.has(pair)) return known.get(pair);
    const side = answer => ({ ...answer, text: content(answer?.text), tools: calls(answer?.tools), error: answer?.error ? content(answer.error) : undefined });
    const clean = { ...pair, current: side(pair.current), candidate: side(pair.candidate) };
    const entry = { pair: clean, id: pair.id, result: shallow(() => compare().decide(clean), deep) };
    known.set(pair, entry);
    return entry;
  }

  const outcomes = { pass: ['Pass', 'ready'], fail: ['Fail', 'not-ready'], unscored: ['No decision', 'not-tested'] };
  const short = { 'call failed': 'The call failed', 'tool choice': 'Different tool', 'JSON structure': 'Different JSON structure', person: 'Decided by a person', review: 'Review scores',
    'exact match': 'Same answer', 'tool arguments': 'Different tool arguments', 'not graded': 'The judge gave no grade', 'no signal': 'Different answer, not reviewed', 'too deep': 'Too deeply nested' };
  const brief = ({ pair, result }) => pair.current.error && result.basis === 'no signal' ? 'The current model failed' : result.critical ? 'Critical failure' : short[result.basis];

  /** Why a pair passed, failed or has no decision, in words. */
  function reason({ pair, result }) {
    if (pair.candidate.cut) return 'The candidate answer was cut short. This counts as a failure.';
    if (pair.current.cut) return 'The reference was cut short. This pair cannot support a pass.';
    const own = {
      person: () => 'A person ' + (result.outcome === 'pass' ? 'accepted' : 'rejected') + " the smaller model's answer." + (result.critical ? ' It is also marked as a critical failure.' : ''),
      'not graded': () => 'The judge could not grade this pair, so it counts as a failed check.' + (result.critical ? ' It is also marked as a critical failure.' : ''),
      'too deep': () => 'This JSON is nested too deeply to compare.',
      'no signal': () => pair.current.error ? "The current model's call failed, so there is nothing to compare against."
        : compare().toolDifference(pair.current, pair.candidate) === 'different wording' ? 'Both models called the same tools with the same values, but they worded a text differently. That does not make either one wrong.' : ''
    }[result.basis]?.();
    return own || reader().explain(pair, result).reason;
  }

  // Speed and cost

  function time(milliseconds, seconds = milliseconds >= 1000) {
    if (!seconds) return Math.round(milliseconds).toLocaleString('en-US') + ' ms';
    const value = milliseconds / 1000, digits = value < 10 ? 2 : value < 100 ? 1 : 0;
    return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + ' s';
  }
  // Small amounts keep two meaningful digits instead of showing $0.00.
  const money = micros => micros > 0 && micros < 1e5 ? '$' + (micros / 1e6).toLocaleString('en-US', { maximumSignificantDigits: 2, maximumFractionDigits: 8 }) : usd(micros);

  /** The paired time difference of one item from InferPerformance.summarize, in words. */
  function speedText({ timed, change: { median, low, high } }) {
    if (!timed) return { title: 'Speed not known', note: 'No request has a response time from both models.' };
    if (low === null) return { title: 'Too few to compare speed', note: 'Only ' + plural(timed, 'request') + (timed === 1 ? ' has' : ' have') + ' times from both models. At least 10 are needed.' };
    // One unit for all three, and no more precision than such an estimate has.
    const seconds = Math.max(Math.abs(low), Math.abs(high)) >= 1000;
    const rough = value => time(Math.abs(value) >= 100 ? Math.round(Math.abs(value) / 10) * 10 : Math.abs(value), seconds);
    const signed = value => value ? rough(value) + (value < 0 ? ' faster' : ' slower') : 'no difference';
    if (low <= 0 && high >= 0) return { title: 'No clear difference in speed', note: low === high ? 'Both models took the same time.' : 'The typical difference is between ' + signed(low) + ' and ' + signed(high) + '.' };
    const [near, far] = median < 0 ? [high, low] : [low, high];
    return { title: 'About ' + signed(median), note: 'Between ' + rough(near).replace(/ m?s$/, '') + ' and ' + rough(far) + ', from ' + plural(timed, 'request') + '.' };
  }

  function costText({ priced, currentStats, candidateStats, costChange }) {
    if (!priced) return { title: 'Cost not known', note: 'No request has a cost from both models.' };
    const note = money(currentStats.costPerThousand) + ' to ' + money(candidateStats.costPerThousand) + ' per 1,000 requests.';
    if (costChange === null) return { title: candidateStats.costPerThousand ? 'Costs more' : 'Both are free', note };
    const size = percent(Math.abs(costChange));
    return { title: size === '0%' ? 'About the same cost' : size + (costChange < 0 ? ' cheaper' : ' more expensive'), note };
  }

  const kinds = { current: ['Current model', 'currentStats'], candidate: ['Smaller model', 'candidateStats'] };
  const model = (kind, name) => make('span', { class: 'pairs-model ' + kind }, name);

  function speedRow(item) {
    const longest = Math.max(item.currentStats.p95 ?? 0, item.candidateStats.p95 ?? 0);
    const row = kind => {
      const [label, key] = kinds[kind], stats = item[key], bar = make('span', { class: 'pairs-bar ' + kind, 'aria-hidden': 'true' });
      if (longest && stats.p50 !== null) {
        const typical = make('i'), slow = make('i', { class: 'slow' });
        typical.style.width = stats.p50 / longest * 100 + '%';
        slow.style.width = (stats.p95 - stats.p50) / longest * 100 + '%';
        bar.append(typical, slow);
      }
      const cell = (name, value) => make('td', { 'data-name': name, role: 'cell' }, value);
      return make('tr', { role: 'row' }, make('th', { scope: 'row', role: 'rowheader' }, model(kind, item[kind]), make('span', { class: 'pairs-hidden' }, ', ' + label.toLowerCase())), make('td', { class: 'pairs-bars', role: 'cell' }, bar),
        cell('Typical', stats.p50 === null ? 'Unknown' : time(stats.p50)), cell('Slow', stats.p95 === null ? 'Unknown' : time(stats.p95)),
        cell('Failed', stats.failed ? stats.failed.toLocaleString('en-US') + ' of ' + item.pairs.toLocaleString('en-US') : 'None'),
        cell('Cost per 1,000', stats.costPerThousand === null ? 'Unknown' : money(stats.costPerThousand)));
    };
    const finding = ({ title, note }) => make('div', {}, make('p', { class: 'pairs-finding' }, title), make('p', { class: 'note small' }, note));
    return make('section', { class: 'pairs-group' },
      make('header', {}, make('h3', { class: 'heading' }, item.task), make('p', { class: 'note small' }, plural(item.pairs, 'answer pair'))),
      make('div', { class: 'pairs-findings' }, finding(speedText(item)), finding(costText(item))),
      make('table', { role: 'table', 'aria-label': 'Speed and cost of ' + item.task },
        make('thead', { role: 'rowgroup' }, make('tr', { role: 'row' }, ...['Model', '', 'Typical', 'Slow', 'Failed', 'Cost per 1,000'].map(name => name ? make('th', { scope: 'col', role: 'columnheader' }, name) : make('td', { role: 'cell' })))),
        make('tbody', { role: 'rowgroup' }, row('current'), row('candidate'))));
  }

  /** One element with speed and cost per task and model pair, largest first. It uses h3 headings. */
  function speedView(pairs) {
    const items = speeds().summarize(pairs.map(pair => read(pair).pair)).sort((a, b) => b.pairs - a.pairs), rows = make('div');
    const node = make('div', { class: 'pairs-speed' }, make('div', { class: 'panel' },
      make('p', { class: 'pairs-key small' }, make('span', {}, make('span', { class: 'pairs-bar', 'aria-hidden': 'true' }, make('i')), 'Typical: half of the answers are faster'),
        make('span', {}, make('span', { class: 'pairs-bar', 'aria-hidden': 'true' }, make('i', { class: 'slow' })), 'Slow: 95% are faster'), make('span', {}, 'Compare the bars within one task.')), rows));
    rows.append(...items.slice(0, GROUPS).map(speedRow));
    if (!items.length) rows.append(make('p', { class: 'panel-body note' }, 'No answer pairs yet.'));
    if (items.length > GROUPS) {
      const more = make('button', { class: 'button', type: 'button', onclick: () => {
        const added = items.slice(GROUPS).map(speedRow);
        rows.append(...added);
        more.remove();
        added[0].setAttribute('tabindex', '-1');
        added[0].focus();
      } }, 'Show ' + plural(items.length - GROUPS, 'more task'));
      node.append(more);
    }
    return node;
  }

  // One pair

  // Long text starts short, so that one huge answer cannot slow the page down.
  function longText(pieces, tag = 'p') {
    const node = make(tag, { class: 'pairs-text' }), total = pieces.reduce((sum, [text]) => sum + text.length, 0);
    const fill = limit => {
      let left = limit;
      const shown = [];
      for (const [text, marked] of pieces) {
        if (left <= 0) break;
        const piece = text.slice(0, left);
        left -= piece.length;
        const end = marked ? piece.trimEnd().length : 0; // The space after a marked word is not a difference.
        if (end) shown.push(make('mark', {}, piece.slice(0, end)));
        shown.push(piece.slice(end));
      }
      node.replaceChildren(...shown);
    };
    fill(LONG);
    if (total <= LONG) return [node];
    const more = make('button', { class: 'button plain', type: 'button', onclick: () => {
      fill(Infinity);
      more.remove();
      node.setAttribute('tabindex', '-1');
      node.focus();
    } }, 'Show ' + plural(total - LONG, 'more character'));
    return [node, more];
  }

  function request(pair) {
    const all = messages(pair), last = all.pop();
    if (!last) return [make('p', { class: 'note' }, 'The request is not stored in this pair.')];
    const names = { system: 'Instructions', user: 'User', assistant: 'Assistant', tool: 'Tool result' };
    const show = message => make('div', { class: 'pairs-message' }, make('p', { class: 'note small' }, names[message.role] ?? message.role), ...longText([[message.text || '(empty message)']]));
    if (!all.length) return [show(last)];
    const earlier = make('details', {}, make('summary', {}, plural(all.length, 'earlier message')));
    earlier.addEventListener('toggle', () => { if (earlier.childElementCount === 1) earlier.append(...all.map(show)); });
    return [earlier, show(last)];
  }

  const changes = { missing: 'Missing', extra: 'Extra', value: 'New value', type: 'New type' };
  function keyTable({ rows, same, hidden }, label) {
    if (!rows.length) return make('p', { class: 'note' }, label + ': no differences.');
    const cell = (row, side, name) => {
      const text = side in row ? JSON.stringify(row[side]) : '';
      return make('td', { role: 'cell', class: text ? side : '', 'data-name': name }, text ? text.length > 300 ? text.slice(0, 300) + '…' : text : 'Not there');
    };
    return make('table', { class: 'pairs-keys', role: 'table' },
      make('caption', {}, label + ': ' + plural(rows.length + hidden, 'difference') + ', ' + plural(same, 'matching value') + '.' + (hidden ? ' Only the first ' + rows.length + ' are shown.' : '')),
      make('thead', { role: 'rowgroup' }, make('tr', { role: 'row' }, ...['Key', 'Change', 'Current', 'Smaller'].map(name => make('th', { scope: 'col', role: 'columnheader' }, name)))),
      make('tbody', { role: 'rowgroup' }, ...rows.map(row => make('tr', { role: 'row' }, make('th', { scope: 'row', role: 'rowheader' }, row.path || 'Whole answer'), make('td', { role: 'cell' }, changes[row.change]),
        cell(row, 'before', 'Current'), cell(row, 'after', 'Smaller')))));
  }

  function lineList(before, after) {
    const { rows, hidden } = reader().lineDiff(before, after), who = { same: 'Both', missing: 'Current', extra: 'Smaller' };
    return make('div', {}, make('p', { class: 'note' }, 'Too many words differ to mark them one by one, so whole lines are compared.' + (hidden ? ' Only the first lines of each answer are included.' : '')),
      make('div', { class: 'pairs-lines', tabindex: 0, role: 'region', 'aria-label': 'Line differences' },
        ...rows.map(({ change, text }) => make('p', { class: change }, make('span', {}, who[change]), text.length > 600 ? text.slice(0, 600) + '…' : text))));
  }

  // Marked words for each answer, or a table when keys or tool arguments say more.
  function differences({ current, candidate }) {
    const plain = { before: [[current.text]], after: [[candidate.text]], nodes: [] };
    if (current.error || candidate.error) return { ...plain, nodes: [make('p', { class: 'note' }, 'There is nothing to compare, because a call failed.')] };
    const nodes = [], { jsonDiff, toolDocument } = reader();
    if (current.tools.length || candidate.tools.length) nodes.push(keyTable(jsonDiff(toolDocument(current.tools), toolDocument(candidate.tools)), 'Tool calls'));
    const [a, b] = [current, candidate].map(answer => compare().parseDocument(answer.text));
    if (a !== undefined && b !== undefined) return { ...plain, nodes: [...nodes, keyTable(jsonDiff(a, b), 'JSON')] };
    if (!current.text.trim() && !candidate.text.trim()) return { ...plain, nodes: nodes.length ? nodes : [make('p', { class: 'note' }, 'Both answers are empty.')] };
    const { parts, limited } = wordDiff(current.text, candidate.text);
    if (limited) return { ...plain, nodes: [...nodes, lineList(current.text, candidate.text)] };
    const pieces = side => parts.filter(part => part[side]).map(part => [part[side], part.change !== 'same']);
    const only = side => pieces(side).reduce((sum, [text, marked]) => sum + (marked ? words(text) : 0), 0), counts = [['before', 'current'], ['after', 'smaller']]
      .flatMap(([side, name]) => only(side) ? [plural(only(side), 'word') + ' only in the ' + name + " model's answer"] : []);
    return { before: pieces('before'), after: pieces('after'), nodes: [...nodes, make('p', { class: 'note' }, counts.length ? counts.join(', ') + '. The words are marked above.'
      : parts.some(part => part.change !== 'same') ? 'Only punctuation differs. It is marked above.' : current.text === candidate.text ? 'The text is identical.' : 'Only the spacing differs.')] };
  }

  function answer(kind, name, { text, tools, error, milliseconds, costMicros }, pieces) {
    const facts = [Number.isFinite(milliseconds) ? time(milliseconds) : 'Time not known', Number.isFinite(costMicros) ? money(costMicros) : 'cost not known'].join(', ');
    return make('div', { class: 'pairs-answer ' + kind }, make('h4', {}, model(kind, name)), make('p', { class: 'note small' }, facts),
      ...(error ? [make('p', {}, 'The call failed: ' + error + '.')] : []), ...(text.trim() ? longText(pieces) : error || tools.length ? [] : [make('p', { class: 'note' }, 'Empty answer')]),
      ...tools.flatMap(call => longText([[callText(call)]])));
  }

  function details(entry) {
    const { pair, result } = entry, [name, tone] = outcomes[result.outcome];
    const found = shallow(() => differences(pair), { before: [[pair.current.text]], after: [[pair.candidate.text]], nodes: [make('p', { class: 'note' }, 'This JSON is nested too deeply to compare.')] });
    const part = (title, ...nodes) => make('section', {}, make('h4', {}, title), ...nodes);
    return [make('div', { class: 'pairs-reason' }, make('p', {}, make('span', { class: 'badge ' + tone }, name)), make('p', {}, reason(entry)),
      ...(result.outcome === 'unscored' ? [make('p', { class: 'note' }, 'You can decide such pairs yourself in ', make('a', { href: 'start.html' }, 'First decision'), '. A judge is another model that scores both answers, and you can ', make('a', { href: 'judge.html' }, 'check how far to trust it'), '.')] : [])),
      part('Request', ...request(pair)),
      make('div', { class: 'pairs-answers' }, answer('current', pair.currentModel, pair.current, found.before), answer('candidate', pair.candidateModel, pair.candidate, found.after)),
      part('Difference', ...found.nodes)];
  }

  // The list

  const date = value => /^\d{4}-\d\d-\d\d$/.test(value) ? day(value) + ' ' + value.slice(0, 4) : value;
  const searchable = entry => entry.search ??= [...messages(entry.pair).map(message => message.text), ...[entry.pair.current, entry.pair.candidate].flatMap(({ text, tools }) => [text, ...tools.map(callText)])].join('\n').toLowerCase();

  /** Entries that match, and the counts for each choice if the other filters stay the same. */
  function filter(entries, { task = '', outcome = '', query = '' } = {}) {
    const wanted = query.trim().toLowerCase(), tasks = new Map(), results = { '': 0, pass: 0, fail: 0, unscored: 0 }, list = [];
    for (const entry of entries) {
      const name = entry.pair.task;
      if (!tasks.has(name)) tasks.set(name, 0);
      if (wanted && !searchable(entry).includes(wanted)) continue;
      const sameTask = !task || name === task, sameOutcome = !outcome || entry.result.outcome === outcome;
      if (sameOutcome) tasks.set(name, tasks.get(name) + 1);
      if (sameTask) { results['']++; results[entry.result.outcome]++; }
      if (sameTask && sameOutcome) list.push(entry);
    }
    return { list, tasks, results };
  }

  /**
   * Filters, list and details for answer pairs, newest last in `pairs` and first in the list.
   * Returns { node, update(pairs, { reset }) }. update() keeps the filters, the page and the open
   * pair. With `reset` it starts again, for another file.
   */
  function explorer(pairs = []) {
    const wide = matchMedia('(min-width: 75rem)');
    const state = { task: '', outcome: '', query: '' };
    let entries = [], found, shown = PAGE, open, drawn, timer;

    const tasks = make('select', { onchange: () => { state.task = tasks.value; refilter(); } });
    const search = make('input', { type: 'search', autocomplete: 'off', placeholder: 'Words in a request or answer', oninput: () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.query = search.value; refilter(); }, 150);
    } });
    const results = Object.entries({ '': ['All'], ...outcomes }).map(([value, [name]]) => {
      const number = make('span'), button = make('button', { type: 'button', onclick: () => { state.outcome = value; refilter(); } }, name + ' ', number);
      return { value, number, button };
    });
    const list = make('ol', { class: 'pairs-list' }), status = make('p', { class: 'note small', role: 'status' });
    const more = make('button', { class: 'button', type: 'button', onclick: () => {
      const first = shown;
      shown += PAGE;
      drawList();
      list.children[first]?.firstChild.focus();
    } }, 'Show more');
    const reset = make('button', { class: 'button', type: 'button', onclick: () => {
      Object.assign(state, { task: '', outcome: '', query: '' });
      search.value = '';
      refilter();
      search.focus();
    } }, 'Clear filters');
    const empty = make('div', { class: 'pairs-empty panel' }, make('p', {}), reset);

    const title = make('h3', { class: 'heading', tabindex: -1 }), place = make('p', { class: 'note small', role: 'status' }), meta = make('p', { class: 'note small' }), body = make('div', { class: 'panel-body' });
    const step = (name, by) => make('button', { class: 'button', type: 'button', 'aria-label': name + ' pair', onclick: event => {
      if (event.currentTarget.getAttribute('aria-disabled') === 'true') return;
      const at = position();
      show(found.list[at < 0 ? 0 : at + by]);
    } }, name);
    const previous = step('Previous', -1), next = step('Next', 1), close = make('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Close');
    const pane = make('section', { class: 'pairs-pane panel', 'aria-label': 'Selected pair' },
      make('header', { class: 'panel-head' }, make('div', {}, title, meta), make('div', { class: 'pairs-steps' }, place, previous, next, close)), body);
    const dialog = make('dialog', { class: 'pairs-dialog', 'aria-label': 'Selected pair', onclose: () => {
      const id = open;
      if (wide.matches) return;
      open = undefined;
      mark();
      focusRow(id);
    }, onclick: event => { if (event.target === dialog) dialog.close(); } });
    const split = make('div', { class: 'pairs-split' }, make('div', {}, list, empty, make('div', { class: 'pairs-more' }, status, more)), dialog);
    const node = make('div', { class: 'pairs-explorer' }, make('div', { class: 'pairs-tools' },
      make('label', {}, 'Task ', tasks), make('div', { class: 'segments', role: 'group', 'aria-label': 'Result' }, ...results.map(({ button }) => button)), make('label', { class: 'pairs-search' }, 'Search ', search)), split);

    const position = () => found.list.findIndex(entry => entry.id === open);
    const buttonOf = id => [...list.children].map(item => item.firstChild).find(button => button.dataset.id === id);
    const focusRow = id => buttonOf(id)?.focus();

    function row(entry) {
      const { pair, result } = entry, [name, tone] = outcomes[result.outcome];
      return make('li', {}, make('button', { type: 'button', 'data-id': entry.id, onclick: () => show(entry) },
        make('strong', {}, pair.task), make('span', { class: 'badge ' + tone }, name), make('span', {}, brief(entry)), make('span', { class: 'note small' }, date(pair.date) + ', ' + pair.currentModel + ' to ' + pair.candidateModel)));
    }

    function mark() {
      for (const { firstChild: button } of list.children) {
        if (button.dataset.id === open) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      }
    }

    function drawList() {
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : undefined, visible = found.list.slice(0, shown);
      list.replaceChildren(...visible.map(row));
      if (focused !== undefined) buttonOf(focused)?.focus({ preventScroll: true });
      list.hidden = !visible.length;
      empty.hidden = Boolean(visible.length);
      empty.firstChild.textContent = entries.length ? 'No pair matches these filters.' : 'No answer pairs yet.';
      reset.hidden = !entries.length;
      status.textContent = visible.length ? visible.length.toLocaleString('en-US') + ' of ' + plural(found.list.length, 'pair') + ', newest first' : '';
      more.hidden = found.list.length <= shown;
      mark();
    }

    function drawFilters() {
      const names = [...found.tasks.keys()].sort((a, b) => a.localeCompare(b));
      // An option is only replaced when the tasks change, so an open menu is not disturbed.
      if (tasks.options.length !== names.length + 1 || names.some((name, i) => tasks.options[i + 1].value !== name)) {
        tasks.replaceChildren(make('option', { value: '' }), ...names.map(name => make('option', { value: name })));
      }
      const total = [...found.tasks.values()].reduce((sum, n) => sum + n, 0);
      for (const option of tasks.options) option.textContent = (option.value || 'All tasks') + ' (' + (option.value ? found.tasks.get(option.value) : total).toLocaleString('en-US') + ')';
      tasks.value = state.task;
      for (const { value, number, button } of results) {
        number.textContent = found.results[value].toLocaleString('en-US');
        button.setAttribute('aria-pressed', state.outcome === value);
      }
    }

    // The open pair is only drawn again when it changed, so reading and scrolling are not interrupted.
    function drawPane() {
      const entry = open === undefined ? undefined : entries.find(item => item.id === open);
      pane.hidden = !entry;
      if (!entry) { drawn = undefined; if (dialog.open) dialog.close(); return; }
      const at = position(), text = JSON.stringify(entry.pair);
      place.textContent = at < 0 ? 'Not in this list' : (at + 1).toLocaleString('en-US') + ' of ' + found.list.length.toLocaleString('en-US');
      previous.setAttribute('aria-disabled', at <= 0 && !(at < 0 && found.list.length));
      next.setAttribute('aria-disabled', at >= found.list.length - 1);
      close.hidden = wide.matches;
      if (text === drawn) return;
      drawn = text;
      title.textContent = entry.pair.task;
      meta.textContent = date(entry.pair.date) + '. ' + entry.pair.employee + ', ' + entry.pair.team + '.';
      body.replaceChildren(...details(entry));
      pane.scrollTop = 0;
    }

    function show(entry) {
      open = entry.id;
      const at = position();
      if (at >= shown) { shown = Math.ceil((at + 1) / PAGE) * PAGE; drawList(); } else mark();
      drawPane();
      if (wide.matches) buttonOf(open)?.scrollIntoView({ block: 'nearest' });
      else if (!dialog.open) { dialog.showModal(); title.focus(); }
    }

    // Beside the list when both fit, otherwise over the page.
    function arrange() {
      if (wide.matches) { if (dialog.open) dialog.close(); split.append(pane); } else dialog.append(pane);
      if (wide.matches && open === undefined) open = found.list[0]?.id;
      if (!wide.matches && !dialog.open) open = undefined;
      drawPane();
      mark();
    }

    function refilter() {
      found = filter(entries, state);
      shown = PAGE;
      if (wide.matches && position() < 0) open = found.list[0]?.id;
      drawFilters();
      drawList();
      drawPane();
    }

    function update(pairs, { reset = false } = {}) {
      if (reset) {
        Object.assign(state, { task: '', outcome: '', query: '' });
        clearTimeout(timer);
        search.value = '';
        shown = PAGE;
        open = undefined;
      }
      entries = pairs.map(read).reverse();
      if (state.task && !entries.some(entry => entry.pair.task === state.task)) state.task = '';
      found = filter(entries, state);
      if (!entries.some(entry => entry.id === open)) open = wide.matches ? found.list[0]?.id : undefined;
      drawFilters();
      drawList();
      drawPane();
    }

    wide.addEventListener('change', arrange);
    update(pairs);
    arrange();
    return { node, update };
  }

  return { wordDiff, speedView, explorer, read, reason, filter, speedText, costText, messages };
})();
if (typeof module !== 'undefined') module.exports = InferPairs;
