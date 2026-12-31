(() => {
  const $ = id => document.getElementById(id);
  const { make, usd, plural } = InferUI;
  const limits = InferEngine.policy;
  const local = () => { const now = new Date(), two = n => String(n).padStart(2, '0'); return now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate()); };
  const empty = () => ({ csv: '', rows: [], item: undefined, pairs: [], labels: [], earlier: [], kept: 0, example: false });
  let state = empty(), works = new Map(), shown;

  const { words: text, request } = InferStart;

  function problem(id, message = '') {
    $(id).textContent = message;
    $(id).hidden = !message;
  }
  function download(name, content, type = 'text/csv') {
    const url = URL.createObjectURL(new Blob([content], { type }));
    make('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const reading = (file, id) => { if (id !== 'saved' && file.size > InferStart.limit) throw Error('The file is larger than 16 MB'); return file.text(); };

  // Each task and model pair keeps its own answers. A candidate that somebody read before counts as a try.
  const place = item => JSON.stringify([item.task, item.current, item.candidate]);
  function remember() {
    if (!state.example && (state.pairs.length || state.rows.some(row => row.checked || row.version || row.compared))) {
      works.set(place(state.item), { ...state });
    }
  }
  function choose(item) {
    const prior = works.get(place(item));
    const sameTask = one => one.task === item.task && one.current === item.current;
    if (prior && prior.csv !== state.csv) {
      const evidence = rows => rows.filter(row => sameTask(row) && (row.checked || row.compared || row.version))
        .map(({ requests, cost, candidateCost, ...row }) => JSON.stringify(row));
      const current = new Set(evidence(state.rows));
      if (evidence(prior.rows).some(row => !current.has(row))) throw Error('This would remove earlier checks. Keep them in the usage CSV when changing costs');
    }
    const earlier = new Map();
    function tried(one) {
      const key = JSON.stringify([one.candidate, one.version]);
      if (one.candidate !== item.candidate && (!earlier.has(key) || one.since < earlier.get(key).since)) earlier.set(key, one);
    }
    // Opening a table does not reserve a place. The first decision does.
    if (prior && InferStart.progress(prior.pairs, prior.labels).taken.length) prior.earlier.forEach(tried);
    else for (const work of works.values()) {
      if (!sameTask(work.item)) continue;
      work.earlier.forEach(tried);
      for (const pair of InferStart.progress(work.pairs, work.labels).taken) {
        tried({ candidate: work.item.candidate, version: pair.candidate.version || undefined, since: pair.date });
      }
    }
    state = { ...empty(), ...prior, earlier: [...earlier.values()], csv: state.csv, rows: state.rows, item };
  }
  function costs(csv) {
    const rows = InferUsage.parse(csv), [first] = InferStart.tasks(rows);
    remember();
    state = { ...state, csv, rows };
    choose(first);
  }

  // Saved numbers and the example show in the form too, so that somebody can correct them.
  function fill() {
    const { item } = state;
    if (InferStart.tasks(state.rows).length > 1) return;
    for (const field of ['task', 'current', 'candidate', 'requests']) $(field).value = String(item[field]);
    for (const field of ['cost', 'candidateCost']) $(field).value = String(item[field] / 1e6);
  }

  function showCosts() {
    const { item, rows } = state;
    $('costDone').textContent = item ? plural(item.requests, 'request') + ', ' + usd(item.cost) + ' today, ' + usd(item.candidateCost) + ' with ' + item.candidate : '';
    const list = InferStart.tasks(rows);
    $('taskWait').hidden = Boolean(item);
    $('pick').hidden = !item;
    $('taskDone').textContent = item ? item.task : '';
    $('tasks').replaceChildren(...list.map((one, i) => make('option', { value: i, ...(one.task === item.task && one.current === item.current && one.candidate === item.candidate && { selected: '' }) },
      one.task + ': ' + one.current + ' to ' + one.candidate + (one.cost > one.candidateCost ? ', could save up to ' + usd(one.cost - one.candidateCost) : ', saves nothing'))));
  }

  function showReading(result) {
    const { item, pairs, labels } = state;
    $('readWait').hidden = Boolean(item);
    $('open').hidden = !item;
    if (!item) { for (const id of ['read', 'finished', 'readFiles', 'bar']) $(id).hidden = true; $('count').textContent = ''; return; }
    $('columns').textContent = 'The first line names the columns: request, current_answer, smaller_answer.' + (item.people.length > 1 ? ' Add person, because ' + item.people.length + ' people do this task: ' + item.people.slice(0, 5).join(', ') + (item.people.length > 5 ? ' and others' : '') + '.' : '') + ' A date column is optional. A pairs file of the gateway works too.';
    $('answersText').textContent = pairs.length ? 'Open a longer or corrected file' : 'Open the answers';
    $('how').hidden = Boolean(pairs.length);
    // Opening a file comes first, and later it must not stand between the reader and the answers.
    if (pairs.length) $('readFiles').after($('open')); else $('readWait').after($('open'));
    shown = result?.next;
    $('read').hidden = !shown;
    $('readFiles').hidden = !pairs.length;
    $('kept').hidden = !state.kept;
    $('kept').textContent = plural(state.kept, 'answer') + (state.kept <= labels.length ? ' that you read before ' : ' from the previous file ') + (state.kept === 1 ? 'is' : 'are') + ' not in this table. ' + (state.kept === 1 ? 'It still counts' : 'They still count') + ', so that nobody can replace a bad answer. To test a changed model or instruction, give it a new name in step 1.';
    $('undo').disabled = !labels.length;
    $('finished').hidden = !pairs.length || Boolean(shown);
    $('finished').textContent = 'You read every answer in this file.';
    $('bar').hidden = !pairs.length;
    $('count').textContent = pairs.length ? result.read + ' read, ' + result.left + ' left' + (result.settled ? '. ' + result.settled + ' needed no reading, because both answers are equal or one is missing' : '') : '';
    $('bar').max = Math.max(1, result ? result.read + result.left : 1);
    $('bar').value = result?.read ?? 0;
    if (!shown) return;
    // The decision is further down. One line here says how far it is.
    const words = result.item.checked || result.item.critical ? InferStart.say(result, limits) : undefined;
    $('soFar').textContent = !words ? 'At least ' + limits.minimum + ' answers are needed for a decision.'
      : 'So far: ' + words.decision + '.' + (result.shortest ? ' ' + plural(result.shortest, 'more good answer') + ' in a row could be enough. Each must answer a new question.' : '');
    const flip = InferStart.swapped(shown);
    $('request').textContent = request(shown);
    $('a').textContent = text(flip ? shown.candidate : shown.current);
    $('b').textContent = text(flip ? shown.current : shown.candidate);
    $('seriousA').checked = $('seriousB').checked = false;
  }

  // What to do with each result. One main action, then the files for later.
  function showNext(result, words) {
    const { item, shortest, left, read, settled } = result;
    const bad = InferStart.rejected(state.pairs, state.labels, prepared), steps = [], link = (href, name) => make('a', { href }, name);
    if (words.tone === 'go') steps.push(
      make('li', {}, 'Show this decision, and some of the answers, to the person who is responsible for the task.'),
      make('li', {}, link('setup.html#' + new URLSearchParams({ task: item.task, current: item.current, candidate: item.candidate }), 'Set up the gateway'), ' to move the requests in small steps. It goes back by itself when answers get worse.'),
      make('li', {}, 'Go on reading a few answers every week. A model can change without notice.'));
    else if (words.tone === 'wait' && item.status === 'Recommend') steps.push(make('li', {}, 'Read on. ' + plural(left, 'answer') + ' left in this file.'));
    else if (item.reason === 'recent' || item.status === 'More samples needed') steps.push(
      make('li', {}, left ? 'Read on. ' + plural(left, 'answer') + ' left in this file.' : 'Add new requests at the end of your table and open it again. Your labels stay.'),
      ...(shortest ? [make('li', {}, 'If the next ' + (shortest === 1 ? 'answer is' : shortest + ' answers are all') + ' good and each question is new, that could be enough.')] : []));
    else steps.push(
      make('li', {}, 'Stay with ' + item.current + ' for this task.'),
      make('li', {}, 'Look at the rejected answers below. A clearer instruction or another model may solve it.'),
      make('li', {}, 'To test that, give the smaller model a new name in step 1, such as “' + item.candidate + ', new instruction”, and open a new table. The report names the earlier model.'));
    $('next').hidden = false;
    $('next').replaceChildren(make('h3', {}, 'What to do next'), make('ol', {}, ...steps),
      ...(bad.length ? [make('details', {}, make('summary', {}, plural(bad.length, 'rejected answer')), ...bad.slice(0, 50).flatMap(one => [make('h3', {}, one.serious ? 'Serious mistake' : 'Worse than today'),
        make('p', { class: 'text' }, 'Request: ' + one.request), make('p', { class: 'text' }, item.current + ': ' + one.current), make('p', { class: 'text' }, item.candidate + ': ' + one.candidate)]))] : []),
      make('div', { class: 'files' },
        make('button', { class: 'button', type: 'button', onclick: () => download('first-decision.md', InferStart.report({ item, read, settled }, words, state, usd), 'text/markdown') }, 'Download the report'),
        make('button', { class: 'button plain', type: 'button', onclick: () => download('checks.jsonl', result.file, 'application/x-ndjson') }, 'Download the checks file'),
        make('button', { class: 'button plain', type: 'button', onclick: () => download('usage.csv', state.csv.trimEnd() + '\n') }, 'Download the usage CSV'),
        link('app.html', 'Open the workspace')),
      make('p', { class: 'note small' }, 'The report holds the rejected answers in full, so keep it private. To see all tasks together, open the usage CSV in the workspace and then choose Add checks. '
        + (item.employee.includes(', ') ? 'It decides for each person, so each needs enough checks. This page decides for the whole task.' : 'Several people can add their checks files to the same usage.')));
  }

  function showDecision(result) {
    const ready = Boolean(result && (result.item.checked || result.item.critical));
    $('decisionWait').hidden = ready;
    $('decision').hidden = $('next').hidden = !ready;
    $('decisionDone').textContent = state.example ? 'Invented example' : '';
    if (!ready) return;
    const { item } = result, words = InferStart.say(result, limits);
    $('decision').replaceChildren(make('div', { class: 'decision ' + words.tone },
      make('p', { class: 'decision-title' }, words.decision),
      make('dl', {}, ...[['Why', words.reason], ['What would change it', words.changes], ...(item.savings ? [['Saving', usd(item.savings) + ' for ' + plural(item.requests, 'request') + ', before retries and checks']] : [])]
        .map(([name, value]) => make('div', {}, make('dt', {}, name), make('dd', {}, value))))));
    if (item.checked) showNext(result, words); else $('next').hidden = true;
  }

  let prepared, previous;
  function render() {
    showCosts();
    if (previous !== state.pairs) {
      previous = state.pairs;
      prepared = InferStart.prepare(previous);
    }
    const result = state.item ? InferStart.decide(state.rows, state.item, state.pairs, state.labels, limits, state.earlier, prepared) : undefined;
    showReading(result);
    showDecision(result);
  }

  // Say what went wrong beside its step, and leave the page as it was.
  async function attempt(id, work) {
    const before = { ...state }, saved = new Map(works);
    try { await work(); problem(id); render(); return true; }
    catch (error) { state = before; works = saved; problem(id, error.message.replace(/\.$/, '') + '.'); return false; }
  }

  $('typed').addEventListener('submit', async event => {
    event.preventDefault();
    const inputs = ['task', 'current', 'candidate', 'requests', 'cost', 'candidateCost'].map($);
    for (const input of inputs) { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
    let wrong;
    const done = await attempt('costProblem', () => {
      try { costs(InferStart.typed(Object.fromEntries(inputs.map(input => [input.name, input.value])), local())); }
      catch (error) { wrong = error.field; throw error; }
    });
    $('exampleNote').textContent = '';
    if (done) $('readTitle').focus();
    else if (wrong) { $(wrong).setAttribute('aria-invalid', 'true'); $(wrong).setAttribute('aria-describedby', 'costProblem'); $(wrong).focus(); }
  });
  const picked = (id, where, work) => $(id).addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    const current = state;
    let content;
    try { content = await reading(file, id); }
    catch (error) { problem(where, error.message); return; }
    if (state !== current) return problem(where, 'The task changed. Open the file again.');
    await attempt(where, () => work(content));
  });
  picked('usage', 'costProblem', content => {
    try { costs(content); }
    catch (error) { throw /column order/.test(error.message) ? Error('This is not a usage CSV of InferMizer. An invoice does not work here. Type its numbers above instead') : error; }
  });
  $('wanted').textContent = InferStart.wanted;
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(InferStart.wanted); $('copied').textContent = 'Copied.'; }
    catch { $('copied').textContent = 'The browser blocked copying. Select the text instead.'; }
  });
  picked('saved', 'costProblem', content => {
    const { works: others, ...loaded } = InferStart.open(content);
    if ((works.size || state.pairs.length && !state.example) && !globalThis.confirm?.('Replace the work on this page? Cancel to save it first.')) throw Error('Save your work before replacing it');
    works = new Map(others.map(one => [place(one.item), one]));
    state = loaded;
    fill();
    $('exampleNote').textContent = state.example ? 'These answers are invented.' : '';
  });
  picked('answers', 'readProblem', content => {
    const old = state.example ? [] : state.pairs, { pairs, kept } = InferStart.renew(old, state.labels, InferStart.answers(content, state.item, local()));
    Object.assign(state, { pairs, kept, labels: InferJudge.matchingLabels(pairs, state.labels), example: false });
  });
  $('tasks').addEventListener('change', event => attempt('readProblem', () => {
    remember();
    choose(InferStart.tasks(state.rows)[event.target.value]);
  }));

  $('choices').addEventListener('click', event => {
    const { choice } = event.target.dataset;
    if (!choice || !shown) return;
    const flip = InferStart.swapped(shown);
    state.labels = [...state.labels, { id: shown.id, hash: InferJudge.answerHash(shown), choice: choice === 'same' ? 'same' : (choice === 'a') === flip ? 'candidate' : 'current', critical: $(flip ? 'seriousA' : 'seriousB').checked }];
    render();
    $(shown ? 'request' : 'decisionTitle').focus();
  });
  $('undo').addEventListener('click', () => { state.labels = state.labels.slice(0, -1); render(); });
  $('save').addEventListener('click', () => download('first-decision.json', InferStart.save(state, [...works.values()].filter(work => place(work.item) !== place(state.item))), 'application/json'));
  $('template').addEventListener('click', () => download('answers.csv', InferStart.template));

  // Invented answers. Thirty are read already, so that a visitor soon sees how a decision changes.
  $('example').addEventListener('click', async () => {
    await attempt('costProblem', () => {
      remember();
      state = empty();
      state.csv = InferStart.typed({ task: 'Short team texts', current: 'Large', candidate: 'Small', requests: 2000, cost: 18, candidateCost: 1.8 }, local());
      state.rows = InferUsage.parse(state.csv);
      [state.item] = InferStart.tasks(state.rows);
      const sample = InferJudgeSample.pairs(), bad = new Set(sample.filter(pair => !InferJudge.passes(pair.review)).map(pair => pair.id));
      state.pairs = sample.map(({ judge, review, ...pair }) => ({ ...pair, date: local(), task: state.item.task, employee: 'Team', team: 'Team' }));
      state.labels = InferStart.order(state.pairs).slice(0, 30).map(pair => ({ id: pair.id, hash: InferJudge.answerHash(pair), choice: bad.has(pair.id) ? 'current' : 'same', critical: false }));
      state.example = true;
      fill();
    });
    problem('readProblem');
    $('exampleNote').textContent = 'You see invented requests and prices. 30 answers are already read. Go on in step 3.';
    $('readTitle').focus();
  });
  render();
})();
