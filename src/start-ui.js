(() => {
  const $ = id => document.getElementById(id);
  const { make, usd, plural } = InferUI;
  const limits = InferEngine.policy;
  const local = () => { const now = new Date(), two = n => String(n).padStart(2, '0'); return now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate()); };
  const empty = () => ({ csv: '', rows: [], item: undefined, pairs: [], labels: [], example: false });
  let state = empty(), shown;

  const text = answer => [answer.text, ...(answer.tools || []).map(call => 'Tool call: ' + call.name + ' ' + (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)))]
    .filter(Boolean).join('\n') || '(empty answer)';
  const request = pair => (pair.messages || []).map(({ content }) => typeof content === 'string' ? content : JSON.stringify(content)).join('\n\n') || '(not stored)';

  function problem(id, message = '') {
    $(id).textContent = message;
    $(id).hidden = !message;
  }
  function download(name, content, type = 'text/csv') {
    const url = URL.createObjectURL(new Blob([content], { type }));
    make('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const reading = file => { if (file.size > InferStart.limit) throw Error('The file is larger than 16 MB'); return file.text(); };

  // Another cost or task makes old answers meaningless. The same task keeps them.
  function choose(item) {
    const keep = state.item && ['task', 'current', 'candidate'].every(field => item[field] === state.item[field]);
    Object.assign(state, { item, ...(!keep && { pairs: [], labels: [], example: false }) });
  }
  function costs(csv) {
    const rows = InferUsage.parse(csv), [first] = InferStart.tasks(rows);
    Object.assign(state, { csv, rows });
    choose(first);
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
    $('undo').disabled = !labels.length;
    $('finished').hidden = !pairs.length || Boolean(shown);
    $('finished').textContent = 'You read every answer in this file.';
    $('bar').hidden = !pairs.length;
    $('count').textContent = pairs.length ? result.read + ' read, ' + result.left + ' left' + (result.settled ? ', ' + result.settled + ' settled without you' : '') : '';
    $('bar').max = Math.max(1, result ? result.read + result.left : 1);
    $('bar').value = result?.read ?? 0;
    if (!shown) return;
    // The decision is further down. One line here says how far it is.
    const words = result.item.checked ? InferExplain.explain(result.item, limits) : undefined;
    $('soFar').textContent = !words ? 'At least ' + limits.minimum + ' answers are needed for a decision.'
      : 'So far: ' + words.decision + '.' + (result.shortest ? ' ' + plural(result.shortest, 'more good answer') + ' in a row would be enough.' : '');
    const flip = InferStart.swapped(shown);
    $('request').textContent = request(shown);
    $('a').textContent = text(flip ? shown.candidate : shown.current);
    $('b').textContent = text(flip ? shown.current : shown.candidate);
    $('seriousA').checked = $('seriousB').checked = false;
  }

  // What to do with each result. One main action, then the files for later.
  function showNext({ item, file, shortest, left }, words) {
    const steps = [], link = (href, name) => make('a', { href }, name);
    if (words.tone === 'go') steps.push(
      make('li', {}, 'Show this decision, and some of the answers, to the person who is responsible for the task.'),
      make('li', {}, link('setup.html#' + new URLSearchParams({ task: item.task, current: item.current, candidate: item.candidate }), 'Set up the gateway'), ' to move the requests in small steps. It goes back by itself when answers get worse.'),
      make('li', {}, 'Go on reading a few answers every week. A model can change without notice.'));
    else if (item.reason === 'recent' || item.status === 'More samples needed') steps.push(
      make('li', {}, left ? 'Read on. ' + plural(left, 'answer') + ' left in this file.' : 'Add new requests at the end of your table and open it again. Your labels stay.'),
      ...(shortest ? [make('li', {}, 'If the next ' + (shortest === 1 ? 'answer is' : shortest + ' answers are all') + ' good, that is enough. Each bad one adds more.')] : []));
    else steps.push(
      make('li', {}, 'Stay with ' + item.current + ' for this task.'),
      make('li', {}, 'Look at the answers you rejected. A clearer instruction or another model may solve it. New answers need a new table.'));
    $('next').hidden = false;
    $('next').replaceChildren(make('h3', {}, 'What to do next'), make('ol', {}, ...steps),
      make('div', { class: 'files' },
        make('button', { class: 'button', type: 'button', onclick: () => download('checks.jsonl', file, 'application/x-ndjson') }, 'Download the checks file'),
        make('button', { class: 'button plain', type: 'button', onclick: () => download('usage.csv', state.csv.trimEnd() + '\n') }, 'Download the usage CSV'),
        link('app.html', 'Open the workspace')),
      make('p', { class: 'note small' }, 'In the workspace, open the usage CSV and then choose Add checks. There you see all tasks together. '
        + (item.employee.includes(', ') ? 'It decides for each person, so each needs enough checks. This page decides for the whole task.' : 'Several people can add their checks files to the same usage.')));
  }

  function showDecision(result) {
    const ready = Boolean(result && result.item.checked);
    $('decisionWait').hidden = ready;
    $('decision').hidden = $('next').hidden = !ready;
    $('decisionDone').textContent = state.example ? 'Invented example' : '';
    if (!ready) return;
    const { item } = result, words = InferExplain.explain(item, limits);
    $('decision').replaceChildren(make('div', { class: 'decision ' + words.tone },
      make('p', { class: 'decision-title' }, words.decision),
      make('dl', {}, ...[['Why', words.reason], ['What would change it', words.changes], ...(item.savings ? [['Saving', usd(item.savings) + ' for ' + plural(item.requests, 'request') + ', before retries and checks']] : [])]
        .map(([name, value]) => make('div', {}, make('dt', {}, name), make('dd', {}, value))))));
    showNext(result, words);
  }

  function render() {
    showCosts();
    const result = state.pairs.length ? InferStart.decide(state.rows, state.item, state.pairs, state.labels, limits) : undefined;
    showReading(result);
    showDecision(result);
  }

  // Say what went wrong beside its step, and leave the page as it was.
  async function attempt(id, work) {
    const before = { ...state };
    try { await work(); problem(id); render(); return true; }
    catch (error) { state = before; problem(id, error.message.replace(/\.$/, '') + '.'); return false; }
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
    if (file) await attempt(where, async () => work(await reading(file)));
  });
  picked('usage', 'costProblem', costs);
  picked('saved', 'costProblem', content => { state = { ...empty(), ...InferStart.open(content) }; $('exampleNote').textContent = ''; });
  picked('answers', 'readProblem', content => {
    const pairs = InferStart.renew(state.example ? [] : state.pairs, InferStart.answers(content, state.item, local()));
    Object.assign(state, { pairs, labels: InferJudge.matchingLabels(pairs, state.labels), example: false });
  });
  $('tasks').addEventListener('change', event => { choose(InferStart.tasks(state.rows)[event.target.value]); problem('readProblem'); render(); });

  $('choices').addEventListener('click', event => {
    const { choice } = event.target.dataset;
    if (!choice || !shown) return;
    const flip = InferStart.swapped(shown);
    state.labels = [...state.labels, { id: shown.id, hash: InferJudge.answerHash(shown), choice: choice === 'same' ? 'same' : (choice === 'a') === flip ? 'candidate' : 'current', critical: $(flip ? 'seriousA' : 'seriousB').checked }];
    render();
    $(shown ? 'request' : 'decisionTitle').focus();
  });
  $('undo').addEventListener('click', () => { state.labels = state.labels.slice(0, -1); render(); });
  $('save').addEventListener('click', () => download('first-decision.json', InferStart.save(state), 'application/json'));
  $('template').addEventListener('click', () => download('answers.csv', InferStart.template));

  // Invented answers. Thirty are read already, so that a visitor soon sees how a decision changes.
  $('example').addEventListener('click', async () => {
    await attempt('costProblem', () => {
      state = empty();
      costs(InferStart.typed({ task: 'Short team texts', current: 'Large', candidate: 'Small', requests: 2000, cost: 18, candidateCost: 1.8 }, local()));
      const sample = InferJudgeSample.pairs(), bad = new Set(sample.filter(pair => !InferJudge.passes(pair.review)).map(pair => pair.id));
      state.pairs = sample.map(({ judge, review, ...pair }) => ({ ...pair, date: local(), task: state.item.task, employee: 'Team', team: 'Team' }));
      state.labels = InferStart.order(state.pairs).slice(0, 30).map(pair => ({ id: pair.id, hash: InferJudge.answerHash(pair), choice: bad.has(pair.id) ? 'current' : 'same', critical: false }));
      state.example = true;
    });
    problem('readProblem');
    $('exampleNote').textContent = 'You see invented requests and prices. 30 answers are already read. Go on in step 3.';
    $('readTitle').focus();
  });
  render();
})();
