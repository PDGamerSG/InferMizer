(() => {
  const $ = id => document.getElementById(id);
  // The next step comes to the top of the screen. On a phone it would otherwise stay below the edge.
  const go = id => { $(id).focus({ preventScroll: true }); $(id).closest?.('.panel').scrollIntoView({ block: 'start' }); };
  const { make, usd, plural } = InferUI;
  const limits = InferEngine.policy;
  const local = () => { const now = new Date(), two = n => String(n).padStart(2, '0'); return now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate()); };
  const empty = () => ({ csv: '', rows: [], item: undefined, pairs: [], labels: [], earlier: [], kept: 0, example: false, last: undefined, stopped: false, switched: undefined, assumed: undefined, returned: undefined });
  let state = empty(), works = new Map(), shown, hint = {}, unsaved = false;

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
  const reading = (file, id) => { if (/\.(xlsx?|numbers|ods)$/i.test(file.name ?? '')) throw Error('This is a spreadsheet file. In Excel, Numbers or Sheets, save the table as CSV and open that file.'); if (id !== 'saved' && file.size > InferStart.limit) throw Error('The file is larger than 16 MB'); return file.text(); };

  // Each task and model pair keeps its own answers. A candidate that somebody read before counts as a try.
  const { fold } = InferStart;
  const place = item => JSON.stringify([item.task, item.current, item.candidate].map(fold));
  const sameTask = (a, b) => fold(a.task) === fold(b.task) && fold(a.current) === fold(b.current);
  const known = row => row.checked || row.version || row.compared;
  const evidence = (rows, item) => rows.filter(row => known(row) && sameTask(row, item)).map(({ requests, cost, candidateCost, ...row }) => JSON.stringify(row));
  // Keep what the usage file knows about every task, not only about the one on the page.
  function remember() {
    if (state.example || !state.item) return;
    for (const item of InferStart.tasks(state.rows)) if (place(item) !== place(state.item) && item.rows.some(known)) {
      works.set(place(item), { ...empty(), ...works.get(place(item)), csv: state.csv, rows: state.rows, item });
    }
    if (state.pairs.length || state.rows.some(row => known(row) && sameTask(row, state.item))) works.set(place(state.item), { ...state });
  }
  function choose(item) {
    const prior = works.get(place(item));
    // Another candidate of this task can hold checks that the new file leaves out. Those stay as a try. The same
    // candidate cannot lose them.
    if (prior && prior.csv !== state.csv) {
      const current = new Set(evidence(state.rows, item));
      if (evidence(prior.rows, item).some(row => fold(JSON.parse(row).candidate) === fold(item.candidate) && !current.has(row))) {
        throw Error('This would remove earlier checks of ' + item.task + '. Keep them in the usage CSV when changing costs');
      }
    }
    const earlier = new Map();
    function tried(one) {
      const key = JSON.stringify([fold(one.candidate), one.version]);
      if (fold(one.candidate) !== fold(item.candidate) && (!earlier.has(key) || one.since < earlier.get(key).since)) earlier.set(key, one);
    }
    // Opening a table does not reserve a place. The first decision does.
    if (prior && InferStart.progress(prior.pairs, prior.labels).taken.length) prior.earlier.forEach(tried);
    else for (const work of works.values()) {
      if (!sameTask(work.item, item)) continue;
      work.earlier.forEach(tried);
      for (const row of work.rows) if (row.checked && sameTask(row, item)) tried({ candidate: row.candidate, version: row.version, since: row.date });
      for (const pair of InferStart.progress(work.pairs, work.labels).taken) {
        tried({ candidate: work.item.candidate, version: pair.candidate.version || undefined, since: pair.date });
      }
    }
    state = { ...empty(), ...prior, earlier: [...earlier.values()], csv: state.csv, rows: state.rows, item, last: undefined, stopped: false };
  }
  function costs(csv) {
    const rows = InferUsage.parse(csv);
    remember();
    // One name has one spelling, because answers and labels carry it.
    const spelled = new Map([...works.values()].flatMap(({ item }) => [item.task, item.current, item.candidate]).map(name => [fold(name), name]));
    for (const row of rows) for (const name of [row.task, row.current, row.candidate]) {
      const before = spelled.get(fold(name));
      if (before && before !== name) throw Error('This file writes “' + name + '”, and your work here has “' + before + '”. Use one spelling');
    }
    state = { ...state, csv, rows };
    choose(InferStart.tasks(rows)[0]);
  }
  // Somebody who types gets the spelling that the page already knows.
  function respell(values) {
    const names = [state.item, ...[...works.values()].map(work => work.item)].filter(Boolean).flatMap(item => [item.task, item.current, item.candidate]);
    for (const field of ['task', 'current', 'candidate']) values[field] = names.find(name => fold(name) === fold(values[field])) ?? values[field];
    return values;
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

  // While somebody reads, the page says nothing that depends on which model won. The reader stops first.
  // Missing answers count without a reader, so this holds before the first choice too.
  const reads = result => Boolean(result && (result.next || state.last)) && !state.stopped;
  function showReading(result) {
    const { item, pairs, labels } = state;
    $('readWait').hidden = Boolean(item);
    $('open').hidden = !item;
    $('stop').hidden = !reads(result) || !(result.item.checked || result.item.critical);
    $('more').hidden = !result?.next || !state.stopped;
    if (!item) { for (const id of ['read', 'finished', 'readFiles', 'bar', 'copies', 'soFar']) $(id).hidden = true; $('count').textContent = ''; return; }
    $('columns').textContent = 'The first line names the columns: request, current_answer, smaller_answer.' + (item.people.length > 1 ? ' Add person, because ' + item.people.length + ' people do this task: ' + item.people.slice(0, 5).join(', ') + (item.people.length > 5 ? ' and others' : '') + '.' : '') + ' A date column is optional. A pairs file of the gateway works too.';
    $('answersText').textContent = pairs.length ? 'Open a longer or corrected file' : 'Open the answers';
    $('how').hidden = Boolean(pairs.length);
    // Opening a file comes first, and later it must not stand between the reader and the answers.
    if (pairs.length) $('readFiles').after($('open')); else $('readWait').after($('open'));
    shown = result?.next;
    $('read').hidden = !shown || state.stopped;
    const different = InferStart.questions(pairs);
    $('copies').hidden = different === pairs.length;
    $('copies').textContent = 'This table has ' + plural(pairs.length, 'answer') + ' to only ' + plural(different, 'different question') + '. Rows that differ only in numbers, spaces or capitals ask the same question and count once.';
    $('readFiles').hidden = !pairs.length;
    $('kept').hidden = !state.kept;
    $('kept').textContent = plural(state.kept, 'answer') + (state.kept <= labels.length ? ' that you read before ' : ' from the previous file ') + (state.kept === 1 ? 'is' : 'are') + ' not in this table. ' + (state.kept === 1 ? 'It still counts' : 'They still count') + ', so that nobody can replace a bad answer. To test a changed model or instruction, give it a new name in step 1.';
    // Only a person knows if the answers from a table came from the version that the gateway names.
    const version = InferStart.mixedVersion(pairs);
    $('version').hidden = !version || state.assumed !== undefined;
    $('versionText').textContent = version ? 'Some answers come from version ' + version + ' of ' + item.candidate + '. The others name no version. Did they come from the same one?' : '';
    $('undo').disabled = !state.last || state.stopped;
    $('finished').hidden = !pairs.length || Boolean(shown);
    $('finished').textContent = 'You read every answer in this file.';
    $('bar').hidden = !pairs.length;
    $('soFar').hidden = !shown || state.stopped;
    $('count').textContent = pairs.length ? result.read + ' read, ' + result.left + ' left' + (result.settled ? '. ' + result.settled + ' needed no reading, because both answers are equal, or one is missing or has a wrong form' : '') : '';
    $('bar').max = Math.max(1, result ? result.read + result.left : 1);
    $('bar').value = result?.read ?? 0;
    if (!shown) return;
    // One line says if it is worth stopping. It does not say in whose favour. It looks at full tens of answers and
    // leaves the newest one out, so choosing, looking and undoing tells nothing about that choice.
    const tens = Math.max(0, Math.floor((labels.length - 1) / 10) * 10);
    if (hint.pairs !== pairs || hint.item !== item || hint.tens !== tens) {
      // A serious mark can only hit the smaller model. So it may not change this line.
      const plain = labels.slice(0, tens).map(label => label.critical ? { ...label, critical: false } : label);
      const then = tens ? InferStart.decide(state.rows, item, pairs, plain, limits, state.earlier, prepared, state.assumed || undefined, state.switched, state.returned) : undefined;
      hint = { pairs, item, tens, few: !then || then.read + then.settled < limits.minimum, enough: Boolean(then?.item.checked) && InferStart.say(then, limits).tone !== 'wait' };
    }
    const { enough, few } = hint;
    $('soFar').textContent = few ? 'At least ' + limits.minimum + ' different answers are needed for a yes. You can stop at any time.'
      : enough ? 'There is enough for an answer. Stop to see it, or read on.' : 'Not enough answers for a comparison yet. Read on, or stop at any time.';
    const flip = InferStart.swapped(shown);
    $('request').textContent = request(shown);
    $('a').textContent = text(flip ? shown.candidate : shown.current);
    $('b').textContent = text(flip ? shown.current : shown.candidate);
    // The same note for both sides. It names no model.
    const note = InferNumbers.words(InferNumbers.compare($('a').textContent, $('b').textContent), 'A', 'B');
    $('numbers').hidden = !note;
    $('numbers').textContent = note && 'Look at the numbers. ' + note;
    $('seriousA').checked = $('seriousB').checked = false;
  }

  // What to do with each result. One main action, then the files for later.
  function showNext(result, words) {
    const { item, shortest, left, read, settled } = result;
    const bad = InferStart.rejected(state.pairs, state.labels, prepared), steps = [], link = (href, name) => make('a', { href }, name);
    if (state.switched) steps.push(make('li', {}, 'You switched on ' + state.switched.date + '. Go on with step 5.'), ...(state.switched.back ? [make('li', {}, 'If the gateway runs this switch, download the checks file and send it with ', make('code', {}, 'node gateway/ctl.js statement --checks FILE'), '. It stops the switch at once.')] : []));
    else if (words.tone === 'go') steps.push(
      make('li', {}, 'Show this decision, and some of the answers, to the person who is responsible for the task.'),
      make('li', {}, link('setup.html#' + new URLSearchParams({ task: item.task, current: item.current, candidate: item.candidate }), 'Set up the gateway'), ' to move the requests in small steps. It collects its own evidence before it starts. It goes back by itself when calls fail, get much slower or break a fixed check. It cannot judge free text, so go on reading answers each week. Without the gateway, use the checklist below.'),
      make('li', {}, 'After the switch, enter its day below. Step 5 then tells you what to read each week. A model can change without notice.'));
    else if (result.waiting) steps.push(make('li', {}, 'Stay with ' + item.current + ', and find out why the answers got worse.'), make('li', {}, 'Then open a table with new requests, or give a changed model or instruction a new name in step 1.'));
    else if (words.tone === 'wait' && item.status === 'Recommend') steps.push(make('li', {}, 'Read on. ' + plural(left, 'answer') + ' left in this file.'));
    else if (item.reason === 'recent' || item.status === 'More samples needed') steps.push(
      make('li', {}, left ? 'Read on. ' + plural(left, 'answer') + ' left in this file.' : 'Add new requests at the end of your table and open it again. Your labels stay.'),
      ...(shortest ? [make('li', {}, 'If the next ' + (shortest === 1 ? 'answer is' : shortest + ' answers are all') + ' good and each question is new, that could be enough.')] : []));
    else steps.push(
      make('li', {}, 'Stay with ' + item.current + ' for this task.'),
      ...(bad.length ? [make('li', {}, 'Look at the rejected answers below. A clearer instruction or another model may solve it.')]
        : result.broken ? [make('li', {}, plural(result.broken, 'time') + ', ' + item.candidate + ' gave no answer or one in a wrong form. Look for the cause first. The calls may have failed.')] : []),
      make('li', {}, 'To test a new instruction or another model, give the smaller model a new name in step 1, such as “' + item.candidate + ', new instruction”, and open a new table. The report names the earlier model.'));
    const doubt = InferStart.doubtful(state.pairs, state.labels, prepared), many = doubt.length;
    if (many) steps.unshift(make('li', {}, 'In ' + plural(many, 'answer') + ' that you accepted, the numbers are not the same as in today’s answer, or may differ. Look at ' + (many === 1 ? 'it' : 'them') + ' again before anybody signs. The list is below.'));
    $('next').hidden = false;
    $('next').replaceChildren(make('h3', {}, 'What to do next'), make('ol', {}, ...steps),
      ...((state.switched ? !state.switched.back : words.tone === 'go') ? [make('details', {}, make('summary', {}, 'Switch without the gateway: a checklist'), make('ol', {}, ...InferStart.checklist(item).map(text => make('li', {}, text))),
        make('p', {}, 'InferMizer cannot see this switch. It only knows the answers that you open here, and it cannot go back for you.'))] : []),
      ...(many ? [make('details', {}, make('summary', {}, plural(many, 'accepted answer') + ' with other numbers'), ...doubt.slice(0, 50).flatMap(one => [make('h3', {}, one.note),
        make('p', { class: 'text' }, 'Request: ' + one.request), make('p', { class: 'text' }, item.current + ': ' + one.current), make('p', { class: 'text' }, item.candidate + ': ' + one.candidate)]),
        make('p', { class: 'note' }, 'A label cannot be changed after the decision was shown. If one of these is a serious mistake, do not switch, whatever this page says.' + (many > 50 ? ' The first 50 are shown.' : '')))] : []),
      ...(bad.length ? [make('details', {}, make('summary', {}, plural(bad.length, 'rejected answer')), ...bad.slice(0, 50).flatMap(one => [make('h3', {}, one.serious ? 'Serious mistake' : 'Worse than today'),
        make('p', { class: 'text' }, 'Request: ' + one.request), make('p', { class: 'text' }, item.current + ': ' + one.current), make('p', { class: 'text' }, item.candidate + ': ' + one.candidate)]))] : []),
      make('div', { class: 'files' },
        make('button', { class: 'button', type: 'button', onclick: () => download('decision.html', InferDecisionPage.page({ item, words, read, answers: result.answers, shortest, switched: state.switched, asked: state.switched?.now?.asked, assumed: state.assumed || undefined, doubt, bad, kept: state.kept, earlier: state.earlier, returned: state.returned?.date, today: local(), example: state.example }, usd, limits), 'text/html') }, 'Download one page to sign'),
        make('button', { class: 'button plain', type: 'button', onclick: () => download('first-decision.md', InferStart.report({ item, read, settled }, words, state, usd), 'text/markdown') }, 'Download the full report'),
        make('button', { class: 'button plain', type: 'button', onclick: () => download('checks.jsonl', result.export(words, new Date().toISOString()), 'application/x-ndjson') }, 'Download the checks file'),
        make('button', { class: 'button plain', type: 'button', onclick: () => download('usage.csv', state.csv.trimEnd() + '\n') }, 'Download the usage CSV'),
        make('a', { href: 'app.html', target: '_blank', rel: 'noopener' }, 'Open the workspace in a new tab')),
      make('p', { class: 'note small' }, 'The page is for the person who is responsible. It holds up to five rejected answers, and the full report up to fifty. Keep both private. To see all tasks together, open the usage CSV in the workspace and then choose Add checks. '
        + (item.employee.includes(', ') ? 'It decides for each person, so each needs enough checks. This page decides for the whole task.' : 'Several people can add their checks files to the same usage.')));
  }

  function showDecision(result) {
    const ready = Boolean(result && !reads(result) && (result.item.checked || result.item.critical));
    $('decisionWait').hidden = ready;
    $('decisionWait').textContent = reads(result) && !$('stop').hidden ? 'Hidden while you read, so that you judge without knowing who is ahead. Choose “Stop and see the decision” in step 3.' : 'Read some answers first.';
    $('decision').hidden = $('next').hidden = !ready;
    $('decisionDone').textContent = state.example ? 'Invented example' : '';
    if (!ready) return;
    const { item } = result, { switched } = state, now = switched?.back ? { ...switched.back, state: 'back' } : switched?.now;
    const words = now ? InferWatch.after(InferStart.say(result, limits), now, item) : InferStart.say(result, limits);
    $('decision').replaceChildren(make('div', { class: 'decision ' + words.tone },
      make('p', { class: 'decision-title' }, words.decision),
      make('dl', {}, ...[['Why', ['back', 'cost', 'closer'].includes(now?.state) ? 'Step 5 says why, and what to do.' : words.reason], ...(words.changes ? [['What would change it', words.changes]] : []), ...(item.repeated ? [['Counted once', plural(item.repeated, 'answer') + ' asked a question that another row had asked before. They count together, with their average.']] : []), ...(item.savings ? [['Saving', usd(item.savings) + ' for ' + plural(item.requests, 'request') + ', before retries and checks']] : [])]
        .map(([name, value]) => make('div', {}, make('dt', {}, name), make('dd', {}, value))))));
    if (item.checked) showNext(result, words); else $('next').hidden = true;
  }

  // After a switch. A new message can name a winner, so it waits until the reader stops. A warning from before stays on
  // the page, also while somebody reads, until a person confirms that the requests are back.
  function showWatch(result) {
    const { switched } = state, open = reads(result), yes = result && !open && result.item.checked && InferStart.say(result, limits).tone === 'go';
    $('switch').hidden = !(switched ? state.redate : yes);
    $('switchButton').textContent = switched ? 'Save the day' : 'Start the weekly check';
    $('watch').hidden = !switched;
    if (!switched) return;
    $('watchDone').textContent = 'Switched on ' + switched.date;
    if (!open && !switched.back) {
      // Until somebody says if the version is the same, look at the answers as if it was. Bad ones count either way.
      const asked = $('version').hidden || !switched.version ? undefined : InferStart.mixedVersion(state.pairs);
      const seen = asked ? InferStart.decide(state.rows, state.item, state.pairs, state.labels, limits, state.earlier, undefined, asked, switched) : result;
      const look = () => InferWatch.watch({ item: seen.item, answers: seen.answers, switched, today: local(), left: seen.left }, limits);
      let found = look();
      // More answers are due from the day on which somebody saw the doubt.
      if (found.state !== 'closer') delete switched.doubt;
      else if (!asked && !switched.doubt) { switched.doubt = local(); unsaved ||= !state.example; found = look(); }
      if (asked && found.state !== 'back') found = { state: 'closer', asked: true, title: 'Is it still the same version?', text: 'Some answers name no version, and the approval was for version ' + switched.version + '. Answer the question in step 3 first.' };
      if (found.state === 'back') { switched.back = { title: found.title, text: found.text, date: local(), ...(found.version && { version: true }) }; unsaved ||= !state.example; }
      else switched.now = found;
    }
    const shown = switched.back ? { state: 'back', title: switched.back.title, text: switched.back.text + ' Found on ' + switched.back.date + '.' }
      : open ? { state: 'read', title: 'Hidden while you read', text: 'Stop in step 3 to see how the smaller model does.' } : switched.now;
    $('watchText').replaceChildren(make('div', { class: 'decision ' + ({ back: 'stop', cost: 'stop', done: 'go' }[shown.state] ?? 'wait') }, make('p', { class: 'decision-title' }, shown.title), ...(shown.parts ?? [shown.text]).map(part => make('p', {}, part))));
    $('returned').hidden = !['back', 'cost'].includes(shown.state);
    $('redate').hidden = Boolean(switched.back);
  }

  let prepared, previous, priced, lastItem, lastResult;
  function render() {
    showCosts();
    if (!state.example) $('exampleNote').textContent = '';
    if (previous !== state.pairs || priced !== state.item) {
      if (state.item) state.pairs = InferStart.price(state.pairs, state.item);
      previous = state.pairs;
      priced = state.item;
      prepared = InferStart.prepare(previous);
    }
    const result = state.item ? InferStart.decide(state.rows, state.item, state.pairs, state.labels, limits, state.earlier, prepared, state.assumed || undefined, state.switched, state.returned) : undefined;
    lastItem = result?.item;
    lastResult = result;
    showReading(result);
    // Step 5 first, because step 4 repeats its answer after a switch.
    showWatch(result);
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
      try { costs(InferStart.typed(respell(Object.fromEntries(inputs.map(input => [input.name, input.value]))), local())); }
      catch (error) { wrong = error.field; throw error; }
    });
    $('exampleNote').textContent = '';
    if (done) go('readTitle');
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
  $('prompt').textContent = InferStart.prompt;
  $('copyPrompt').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(InferStart.prompt); $('promptCopied').textContent = 'Copied.'; }
    catch { $('promptCopied').textContent = 'The browser blocked copying. Select the text instead.'; }
  });
  const estimate = () => {
    // The same forms as in the main fields: 1,200 or 1200, and a point for cents.
    const [cost, now, small] = ['cost', 'priceNow', 'priceSmall'].map(id => { const text = $(id).value.trim().replace(/^\$/, ''), plain = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replaceAll(',', '') : text; return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN; });
    const right = cost > 0 && now > 0 && small >= 0;
    problem('priceProblem', right ? '' : 'Enter the cost today and both prices as numbers, such as 1,200 or 2.50.');
    // Cents are enough for most, and small amounts keep up to six decimals, as many as the field takes.
    const value = cost * small / now;
    if (right) $('candidateCost').value = String(Number(value.toFixed(value < 1 ? 6 : 2)));
  };
  $('useprices').addEventListener('click', estimate);
  // Enter belongs to this small form. It must not send the big one.
  for (const id of ['priceNow', 'priceSmall']) $(id).addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); estimate(); } });
  $('wanted').textContent = InferStart.wanted;
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(InferStart.wanted); $('copied').textContent = 'Copied.'; }
    catch { $('copied').textContent = 'The browser blocked copying. Select the text instead.'; }
  });
  picked('saved', 'costProblem', content => {
    const { works: others, ...loaded } = InferStart.open(content);
    if ((works.size || state.pairs.length && !state.example) && !globalThis.confirm?.('Replace the work on this page? Cancel to save it first.')) throw Error('Save your work before replacing it');
    works = new Map(others.map(one => [place(one.item), one]));
    state = { ...empty(), ...loaded };
    unsaved = false;
    fill();
    $('exampleNote').textContent = state.example ? 'These answers are invented.' : '';
  });
  picked('answers', 'readProblem', content => {
    // The costs are invented too. Step 1 also brings back what somebody read before under the same names.
    if (state.example) throw Error('The task and the costs on this page belong to the example. Enter your own in step 1 first, then open your answers');
    const { pairs, kept } = InferStart.renew(state.pairs, state.labels, InferStart.answers(content, state.item, local()), state.switched && local());
    Object.assign(state, { pairs, kept, labels: InferJudge.matchingLabels(pairs, state.labels), example: false, last: undefined, stopped: false });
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
    Object.assign(state, { last: shown.id, stopped: false });
    if (state.switched) state.switched = { ...state.switched, last: local() };
    unsaved ||= !state.example;
    render();
    $(shown ? 'request' : 'stop').focus();
  });
  // Only the last answer, and only before the decision was seen. A slip can be corrected, a result cannot.
  $('undo').addEventListener('click', () => {
    if (!state.last || state.stopped || state.labels.at(-1)?.id !== state.last) return;
    Object.assign(state, { labels: state.labels.slice(0, -1), last: undefined });
    render();
  });
  $('switch').addEventListener('submit', event => {
    event.preventDefault();
    attempt('switchProblem', () => {
      const day = $('switched').value;
      if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) || day > local()) throw Error('Enter the day of the switch, not later than today');
      // Tables from now on are new answers. The yes belongs to the version that got it.
      const { switched } = state, last = Math.max(1, ...state.pairs.map(pair => pair.batch ?? 1));
      state.switched = switched ? { ...switched, date: day } : { date: day, batch: last, read: state.labels.length, version: lastItem?.version ?? undefined };
      state.redate = false;
      unsaved ||= !state.example;
    }).then(done => { if (done) go('watchTitle'); });
  });
  const answered = same => () => {
    const version = InferStart.mixedVersion(state.pairs);
    state.assumed = same ? version : false;
    if (same && state.switched && !state.switched.version) state.switched = { ...state.switched, version, back: state.switched.back?.version ? undefined : state.switched.back };
    unsaved ||= !state.example;
    render();
    go('readTitle');
  };
  $('sameVersion').addEventListener('click', answered(true));
  $('otherVersion').addEventListener('click', answered(false));
  $('redate').addEventListener('click', () => { state.redate = true; $('switched').value = state.switched.date; render(); $('switched').focus(); });
  $('returned').addEventListener('click', () => {
    // The answers stay. After a fall only later tables can give another yes. A new version and a wrong cost are no fall.
    // Both can come together: bad answers that also name another version.
    const { back } = state.switched;
    if (back && (!back.version || InferWatch.fell(lastResult.answers, state.switched, limits))) state.returned = { date: local(), batch: Math.max(1, ...state.pairs.map(pair => pair.batch ?? 1)), times: (state.returned?.times ?? 0) + 1 };
    state.switched = undefined;
    unsaved ||= !state.example;
    render();
    go('decisionTitle');
  });
  $('stop').addEventListener('click', () => { Object.assign(state, { stopped: true, last: undefined }); render(); go('decisionTitle'); });
  $('more').addEventListener('click', () => { state.stopped = false; render(); $('request').focus(); });
  // Nothing is stored in the browser, so leaving with unsaved labels asks first.
  addEventListener('beforeunload', event => { if (unsaved) event.preventDefault(); });
  $('save').addEventListener('click', () => {
    remember();
    download('first-decision.json', InferStart.save(state, [...works.values()].filter(work => state.example || place(work.item) !== place(state.item))), 'application/json');
    unsaved = false;
  });
  $('template').addEventListener('click', () => download('answers.csv', InferStart.template));

  // Invented answers. Thirty are read already, so that a visitor soon sees how a decision changes.
  $('example').addEventListener('click', async () => {
    if (unsaved && state.pairs.length && !state.example && !globalThis.confirm?.('The example takes the place of your answers on this page. Choose Cancel to save them first.')) return;
    await attempt('costProblem', () => {
      remember();
      state = empty();
      state.csv = InferStart.typed({ task: 'Short team texts', current: 'Large', candidate: 'Small', requests: 2000, cost: 18, candidateCost: 1.8 }, local());
      state.rows = InferUsage.parse(state.csv);
      [state.item] = InferStart.tasks(state.rows);
      const sample = InferJudgeSample.pairs(), bad = new Set(sample.filter(pair => !InferJudge.passes(pair.review)).map(pair => pair.id));
      state.pairs = sample.map(({ judge, review, ...pair }) => ({ ...pair, date: local(), task: state.item.task, employee: state.item.people[0], team: state.item.rows[0].team }));
      state.labels = InferStart.order(state.pairs).slice(0, 30).map(pair => ({ id: pair.id, hash: InferJudge.answerHash(pair), choice: bad.has(pair.id) ? 'current' : 'same', critical: false }));
      state.example = true;
      fill();
    });
    problem('readProblem');
    $('exampleNote').textContent = 'You see invented requests and prices. 30 answers are already read. Go on in step 3.';
    go('readTitle');
  });
  render();
})();
