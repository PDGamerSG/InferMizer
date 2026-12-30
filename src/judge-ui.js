(() => {
  const $ = id => document.getElementById(id);
  const { make, percent, plural } = InferUI;
  const need = InferJudge.defaults.labels;
  const states = { good: ['ready', 'Good'], warn: ['promising', 'Look closer'], bad: ['not-ready', 'Problem'], unknown: ['not-tested', 'Not known'] };
  const advice = {
    'No grades': ['No graded pairs', 'Run judge/run.js first, then open its output file here.'],
    'Not checked yet': ['Not checked yet', 'Label at least ' + need + ' pairs before you rely on these grades.'],
    'Use with care': ['Use with care', 'The judge is usable, but read the points marked below.'],
    'Do not use': ['Do not use this judge', 'Fix the problems marked below, then grade the pairs again.'],
    Checked: ['The judge agrees with you', 'Check it again when the judge, the tasks or the models change.'] };
  let pairs = InferJudgeSample.pairs(), labels = [], queue = [], shown;

  // A fixed but arbitrary order. It makes the labelled pairs a fair sample and hides which side is which.
  function hash(text) {
    let value = 2166136261;
    for (const c of text) value = Math.imul(value ^ c.codePointAt(0), 16777619);
    value = Math.imul(value ^ value >>> 15, 2246822507);
    return (value ^ value >>> 13) >>> 0;
  }

  const text = answer => [answer.text, ...(answer.tools || []).map(call => 'Tool call: ' + call.name + ' ' + (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)))]
    .filter(Boolean).join('\n') || '(empty answer)';
  const request = pair => (pair.messages || []).map(({ content }) => typeof content === 'string' ? content : JSON.stringify(content)).join('\n\n') || '(not stored)';

  function reset() {
    const done = new Set(labels.map(label => label.id));
    queue = pairs.filter(pair => pair.review && pair.judge && !done.has(pair.id)).sort((a, b) => hash(a.id) - hash(b.id));
    render();
  }

  function render() {
    const report = InferJudge.audit(pairs, labels), { people } = report;
    const goal = Math.min(need, report.graded) || 1;
    $('count').textContent = people.labels + ' of ' + goal + ' labelled';
    $('bar').max = goal;
    $('bar').value = Math.min(people.labels, goal);
    shown = queue[0];
    $('task').hidden = !shown && !labels.length;
    $('finished').hidden = Boolean(shown);
    $('finished').textContent = report.graded ? 'You labelled every pair in this file.' : 'This file has no graded pairs.';
    for (const node of $('task').children) node.hidden = !shown && node !== $('choices');
    for (const button of $('choices').querySelectorAll('[data-choice]')) button.hidden = !shown;
    $('undo').hidden = !labels.length;
    if (shown) {
      const first = hash(shown.id + 'side') % 2 === 0;
      $('request').textContent = request(shown);
      $('a').textContent = text(first ? shown.candidate : shown.current);
      $('b').textContent = text(first ? shown.current : shown.candidate);
      $('seriousA').checked = $('seriousB').checked = false;
    }

    [$('statusTitle').textContent, $('advice').textContent] = advice[report.status];
    $('checks').replaceChildren(...report.checks.map(({ name, state, text: detail }) => make('div', {}, make('dt', {}, name),
      make('dd', {}, make('span', { class: 'badge ' + states[state][0] }, states[state][1])), make('dd', {}, detail))));

    // Hidden until enough labels exist, so the judge's view cannot influence the next ones.
    $('agreement').hidden = people.labels < goal || !people.labels;
    for (const key of ['bothPass', 'falseFail', 'falsePass', 'bothFail']) $(key).textContent = people[key];
    const byId = new Map(labels.map(label => [label.id, label]));
    const misses = $('agreement').hidden ? [] : pairs.filter(pair => byId.has(pair.id) && pair.review && pair.judge &&
      InferJudge.passes(pair.review, InferJudge.defaults.tolerance) && (byId.get(pair.id).choice === 'current' || byId.get(pair.id).critical));
    $('misses').replaceChildren(...misses.map(pair => make('details', {}, make('summary', {}, 'The judge accepted an answer you rejected: ' + pair.task),
      make('p', { class: 'text' }, 'Request: ' + request(pair)), make('p', { class: 'text' }, pair.currentModel + ': ' + text(pair.current)),
      make('p', { class: 'text' }, pair.candidateModel + ': ' + text(pair.candidate)),
      make('p', {}, 'Judge: ' + (pair.judge.orders[0].reason || 'no reason given')))));

    const tasks = new Map(), support = InferJudge.support(pairs, labels);
    for (const row of InferCompare.tally(InferJudge.applyLabels(pairs, labels))) {
      const total = tasks.get(row.task) || { checked: 0, passed: 0, critical: 0 };
      for (const key of Object.keys(total)) total[key] += row[key];
      tasks.set(row.task, total);
    }
    $('results').replaceChildren(...[...tasks].map(([task, t]) => make('tr', {}, make('th', { scope: 'row' }, task), make('td', {}, t.passed + ' of ' + t.checked),
      make('td', {}, t.critical), make('td', {}, percent(InferEngine.lowerBound(t.passed, t.checked), 1)),
      make('td', {}, people.labels < need ? 'Needs ' + plural(need - people.labels, 'more label') : percent(Math.min(...support.filter(item => item.task === task).map(item => item.low)), 1)))));
    $('saveLabels').disabled = !labels.length;
    $('saveUsage').disabled = !pairs.length || !report.usable;
  }

  function save(name, content) {
    const url = URL.createObjectURL(new Blob([content]));
    make('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  $('choices').addEventListener('click', event => {
    const { choice } = event.target.dataset;
    if (!choice || !shown) return;
    const first = hash(shown.id + 'side') % 2 === 0;
    labels.push({ id: shown.id, choice: choice === 'same' ? 'same' : (choice === 'a') === first ? 'candidate' : 'current', critical: $(first ? 'seriousA' : 'seriousB').checked });
    queue.shift();
    render();
  });
  $('undo').addEventListener('click', () => {
    const pair = pairs.find(({ id }) => id === labels.at(-1).id);
    labels.pop();
    if (pair) queue.unshift(pair);
    render();
  });
  $('files').addEventListener('change', async event => {
    const files = [...event.target.files];
    event.target.value = '';
    try {
      let nextPairs = pairs, nextLabels = labels;
      for (const file of files) {
        if (file.size > 64 * 1024 * 1024) throw new Error('The file is larger than 64 MB');
        const content = await file.text();
        // A label has a choice. An answer pair does not.
        if (/^\s*\{[^\n]*"choice"\s*:/.test(content) && !/^[^\n]*"currentModel"/.test(content)) nextLabels = InferJudge.parseLabels(content);
        else { nextPairs = InferJudge.parsePairs(content); if (files.length === 1) nextLabels = []; }
      }
      const known = new Set(nextPairs.map(pair => pair.id));
      nextLabels = nextLabels.filter(label => known.has(label.id));
      InferJudge.audit(nextPairs, nextLabels);
      InferCompare.tally(nextPairs);
      [pairs, labels] = [nextPairs, nextLabels];
      $('source').textContent = 'Opened ' + plural(pairs.length, 'pair') + ' and ' + plural(labels.length, 'label') + '.';
      reset();
    } catch (error) { $('source').textContent = 'Could not open the file. ' + error.message + '. Your current data is unchanged.'; }
  });
  $('saveLabels').addEventListener('click', () => save('judge-labels.jsonl', labels.map(label => JSON.stringify(label)).join('\n') + '\n'));
  $('saveUsage').addEventListener('click', () => {
    try {
      const content = InferJudge.csv(InferJudge.usageRows(InferJudge.trusted(pairs, labels)), InferUsage.header);
      InferUsage.parse(content);
      save('graded-usage.csv', content);
      $('saveNote').textContent = 'Saved. In the workspace, choose “Add checks” and open this file.';
    } catch (error) { $('saveNote').textContent = 'Could not save. ' + error.message + '.'; }
  });
  $('source').textContent = 'You see invented sample pairs. Real grades come from judge/run.js.';
  reset();
})();
