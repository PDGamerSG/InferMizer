(() => {
  const $ = id => document.getElementById(id);
  const { make, plural } = InferUI;
  const need = InferJudge.defaults.labels;
  const lead = document.querySelector?.('.intro .lead');
  if (lead) lead.textContent = 'For answers that another model graded. Each rubric needs at least ' + need + ' answers that you and the judge both accept. You see the judge’s findings only after you choose.';
  const states = { good: ['ready', 'Good'], warn: ['promising', 'Look closer'], bad: ['not-ready', 'Problem'], unknown: ['not-tested', 'Not known'] };
  const advice = {
    'No grades': ['No graded pairs', 'Run judge/run.js first, then open its output file here. Without a judge, use First decision.'],
    'Not checked yet': ['Not checked yet', 'You and the judge must both accept at least ' + need + ' answers. Checking the rate after each label takes more labels than looking once.'],
    'Use with care': ['Use with care', 'Read the warnings below. The labels may still fall short of the goal.'],
    'Do not use': ['Do not use this judge', 'Fix the problems marked below, then grade the pairs again.'],
    Checked: ['The judge agrees with you', 'Check it again when the judge, the tasks or the models change.'] };
  let original = InferJudgeSample.pairs(), pairs = original, labels = [], queue = [], shown;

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

  function showRubric(pair) {
    const rule = pair.judge.definition;
    const title = make('h3', {}, pair.task + ' rubric');
    if (!rule) {
      $('rubric').replaceChildren(title, make('p', {}, 'Check correctness, completeness and the requested format. The answer must follow the request and avoid harm. The allowed score gap is 1.'));
      return;
    }
    $('rubric').replaceChildren(title, ...rule.criteria.map(item => make('p', {}, make('strong', {}, item.name),
      item.required ? ' (required) — ' : ' (optional) — ', item.description)),
      ...rule.critical.map(failure => make('p', {}, make('strong', {}, 'Serious mistake: '), failure)),
      make('p', { class: 'note small' }, 'Allowed score gap: ' + rule.tolerance + '.'));
  }

  // Use the same A/B order as the person saw, even after downloading and reopening.
  function findings(pair) {
    const first = hash(pair.id + 'side') % 2 === 0;
    const missed = side => {
      const names = pair.judge.orders.flatMap(o => o.criteria.filter(c => !c[side]).map(c => c.name));
      return [...new Set(names)].join(', ') || 'nothing';
    };
    return ['A', 'B'].map((letter, i) => make('p', {}, letter + ' missed: ' + missed((i === 0) === first ? 'candidate' : 'current') + '.'));
  }

  function showChecks(report, byId) {
    const visible = report.reports.filter(r => r.people?.reviewed || !r.graded && (r.failed || !r.usable));
    $('advice').hidden = Boolean(visible.length);
    $('checks').replaceChildren(...visible.map(({ id, tasks, status, checks, usable }) => make('section', {},
      make('h3', {}, (id || tasks.join(', ')) + ' — ' + advice[status][0]),
      make('p', { class: 'note' }, advice[status][1] + (usable ? '' : ' The CSV skips ' + tasks.join(', ') + ' except for serious mistakes.')),
      make('dl', { class: 'panel soft checks' }, ...checks.map(({ name, state, text: detail }) => make('div', {}, make('dt', {}, name),
        make('dd', {}, make('span', { class: 'badge ' + states[state][0] }, states[state][1])), make('dd', {}, detail)))))));

    const labelled = visible.filter(r => r.people?.reviewed);
    $('agreement').hidden = !labelled.length;
    $('counts').replaceChildren(...labelled.flatMap(({ id, people }) => {
      const row = (choice, yes, no) => make('tr', {}, make('th', { scope: 'row' }, id), make('td', {}, choice), make('td', {}, yes), make('td', {}, no));
      return [row('Accepted', people.bothPass, people.falseFail), row('Rejected', people.falsePass, people.bothFail)];
    }));
    const misses = pairs.filter(pair => byId.has(pair.id) && pair.judge?.orders &&
      InferJudge.passes(pair.review) && (byId.get(pair.id).choice === 'current' || byId.get(pair.id).critical));
    $('misses').replaceChildren(...misses.map(pair => make('details', {}, make('summary', {}, 'The judge accepted an answer you rejected: ' + pair.task),
      make('p', { class: 'text' }, 'Request: ' + request(pair)), make('p', { class: 'text' }, pair.currentModel + ': ' + text(pair.current)),
      make('p', { class: 'text' }, pair.candidateModel + ': ' + text(pair.candidate)),
      make('p', {}, 'Judge: ' + (pair.judge.orders[0].reason || 'no reason given')))));
  }

  function render() {
    const report = InferJudge.audit(pairs, labels);
    const byId = new Map(labels.map(label => [label.id, label]));
    const graded = pairs.filter(pair => pair.judge?.orders);
    const count = graded.length - queue.length;
    $('count').textContent = count + ' of ' + graded.length + ' labelled';
    $('bar').max = graded.length || 1;
    $('bar').value = count;
    shown = queue[0];
    $('task').hidden = !shown && !labels.length;
    $('finished').hidden = Boolean(shown);
    $('finished').textContent = graded.length ? 'You labelled every pair in this file.' : 'This file has no graded pairs. This page checks another model that graded them. To decide only from your own reading, open the file in First decision.';
    for (const node of $('task').children) node.hidden = !shown && node !== $('choices');
    for (const button of $('choices').querySelectorAll('[data-choice]')) button.hidden = !shown;
    $('undo').hidden = !labels.length;
    if (shown) {
      const first = hash(shown.id + 'side') % 2 === 0;
      showRubric(shown);
      $('request').textContent = request(shown);
      $('a').textContent = text(first ? shown.candidate : shown.current);
      $('b').textContent = text(first ? shown.current : shown.candidate);
      $('seriousA').checked = $('seriousB').checked = false;
    }

    const last = graded.find(pair => pair.id === labels.at(-1)?.id);
    $('feedback').hidden = !last?.judge.definition;
    $('feedback').replaceChildren(...($('feedback').hidden ? [] : [
      make('h3', {}, 'Judge findings for your last choice — ' + last.task),
      make('p', { class: 'note small' }, 'A criterion appears here if the judge marked it missing in either order.'),
      ...findings(last)]));
    showChecks(report, byId);

    // Even a total can give away the verdict when the task has only one pair.
    const counts = new Map(report.reports.flatMap(r => r.tasks.map(task => [task, r.people?.reviewed])));
    const hidden = new Set(pairs.filter(p => p.judge && !counts.get(p.task) && !byId.has(p.id)).map(p => p.task));
    const decisions = InferJudge.assess(pairs, labels).decisions.filter(item => !hidden.has(item.task));
    $('resultTable').hidden = !decisions.length;
    $('results').replaceChildren(...decisions.map(item => {
      const estimate = item.judgeProof, count = estimate?.labels ?? 0;
      return make('tr', {}, make('th', { scope: 'row' }, item.task + ' · ' + item.candidate), make('td', {}, InferEngine.showCount(item.passed) + ' of ' + item.checked + (item.repeated ? '. ' + InferEngine.repeats : '')),
        make('td', {}, item.critical), make('td', {}, InferJudge.supportedRate(item.bound)),
        make('td', {}, !estimate ? 'Fixed rules' : count < need ? 'Needs ' + plural(need - count, 'more answer') + ' you both accept' : InferJudge.supportedRate(estimate.low)),
        make('td', {}, item.status + (item.reason === 'person' ? ' for one person' : item.reason === 'recent' ? '. ' + InferEngine.wait(item) : '')));
    }));
    $('saveNote').textContent = (report.usable || labels.some(label => label.critical)) && report.reports.some(r => !r.usable)
      ? 'The CSV skips ' + report.reports.filter(r => !r.usable).flatMap(r => r.tasks).join(', ') + ' except for serious mistakes. Check each rubric above.' : '';
    const legacy = labels.filter(label => !label.hash).length;
    $('legacy').hidden = !legacy;
    $('legacy').textContent = legacy ? legacy + ' old labels have no answer hash. These results are a preview. Confirm only if you opened the original answers you read. Otherwise open the grades alone and label them again.' : '';
    $('saveLabels').textContent = legacy ? 'Confirm original answers and download labels' : 'Download labels';
    $('saveChecks').textContent = legacy ? 'Confirm original answers and download checks' : 'Download checks';
    $('saveUsage').textContent = legacy ? 'Confirm original answers and download usage CSV' : 'Download usage CSV';
    $('saveLabels').disabled = !labels.length;
    $('saveUsage').disabled = !pairs.length || (!report.usable && !labels.some(label => label.critical) && !pairs.some(pair => pair.review?.critical));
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
    const label = { id: shown.id, hash: InferJudge.answerHash(shown), choice: choice === 'same' ? 'same' : (choice === 'a') === first ? 'candidate' : 'current', critical: $(first ? 'seriousA' : 'seriousB').checked };
    if (shown.judge.definition) label.rubric = shown.judge.rubric;
    labels.push(label);
    queue.shift();
    render();
  });
  $('undo').addEventListener('click', () => {
    const pair = pairs.find(({ id }) => id === labels.at(-1).id);
    labels.pop();
    pairs = original;
    if (pair?.judge?.orders && pairs.some(p => p.id === pair.id)) queue.unshift(pair);
    render();
  });
  $('files').addEventListener('change', async event => {
    const files = [...event.target.files];
    event.target.value = '';
    try {
      const notes = [], incoming = [], answers = [];
      for (const file of files) {
        if (file.size > 64 * 1024 * 1024) throw new Error('The file is larger than 64 MB');
        const content = await file.text();
        if (/^\s*\{[^\n]*"choice"\s*:/.test(content) && !/^[^\n]*"currentModel"/.test(content)) {
          incoming.push(...InferJudge.parseLabels(content, { preview: true }));
        } else answers.push(content);
      }
      const next = answers.length ? InferJudge.parsePairs(answers.join('\n')) : original;
      if (answers.length) await InferJudge.verifyGrades(next);
      const tell = note => notes.push(note);
      const nextLabels = InferJudge.matchingLabels(next, answers.length ? incoming : labels.concat(incoming), true, tell);
      const nextPairs = next;
      const kept = InferJudge.matchingLabels(nextPairs, nextLabels, true);
      if (kept.some(label => !label.hash)) notes.push('Old labels are a preview. Confirm the original answers before downloading.');
      InferJudge.audit(nextPairs, kept);
      InferCompare.tally(nextPairs);
      [original, pairs, labels] = [next, nextPairs, kept];
      $('source').textContent = 'Opened ' + plural(pairs.length, 'pair') + ' and ' + plural(labels.length, 'label') + '. ' + notes.join(' ');
      reset();
    } catch (error) { $('source').textContent = 'Could not open the file. ' + error.message + '. Your current data is unchanged.'; }
  });
  // Both download buttons explicitly ask for confirmation when old labels are open.
  function confirmed() {
    const byId = new Map(pairs.map(pair => [pair.id, pair]));
    return labels.map(label => label.hash ? label : { ...label, hash: InferJudge.answerHash(byId.get(label.id)) });
  }

  $('saveLabels').addEventListener('click', () => save('judge-labels.jsonl', confirmed().map(label => JSON.stringify(label)).join('\n') + '\n'));
  $('saveChecks').addEventListener('click', () => {
    try {
      const content = InferJudge.checksFile(pairs, confirmed(), { by: { writer: 'judge', made: new Date().toISOString() } });
      InferChecks.parse(content);
      save('checks.jsonl', content);
      $('saveNote').textContent = 'In the workspace, choose Add checks and open this file.';
    } catch (error) { $('saveNote').textContent = 'Could not save. ' + error.message + '.'; }
  });
  $('saveUsage').addEventListener('click', () => {
    try {
      const content = InferJudge.csv(InferJudge.exportRows(pairs, confirmed()), InferUsage.header);
      InferUsage.parse(content);
      save('graded-usage.csv', content);
      $('saveNote').textContent = 'Saved daily totals for spend. Download checks for approval.';
    } catch (error) { $('saveNote').textContent = 'Could not save. ' + error.message + '.'; }
  });
  $('source').textContent = 'You see invented sample pairs. Real grades come from judge/run.js.';
  reset();
})();
