// Page logic for setup.html. InferSetup checks the form and builds the file.
(() => {
  const $ = id => document.getElementById(id);
  const { make, usd, percent, plural } = InferUI;
  const form = InferSetup.example();
  // The workspace can open this page for one task and two models.
  const given = InferSetup.fromAddress(location.hash);
  if (given) [form.models[0].name, form.models[1].name] = [given.current, given.candidate];
  const touched = new Set(), cleared = new Map(); // Fields that show their error, and fields where a key was removed.
  const rows = new Map(); // Row id to the parts of the row that change with its data.
  let shown, count = 10, clearedAt = 0;

  const code = text => make('code', {}, text);
  const input = field => $('f-' + field);
  const rowOf = field => { const [group, id] = field.split('.'); return Array.isArray(form[group]) && form[group].find(row => row.id === id); };

  // ---- Rows for providers, models and comparisons ----

  function field(key, label, { hint, size, node = make('input', { spellcheck: 'false' }), ...props } = {}) {
    node.id = 'f-' + key;
    for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
    return prepare(make('div', { class: 'field' + (size ? ' ' + size : '') }, make('label', { for: node.id }, label), node, ...(hint ? [make('p', { class: 'hint' }, hint)] : [])));
  }
  function check(key, label, { hint, size = 'wide' } = {}) {
    return prepare(make('div', { class: 'field ' + size }, make('label', { class: 'check' }, make('input', { type: 'checkbox', id: 'f-' + key }), ' ' + label), ...(hint ? [make('p', { class: 'hint' }, hint)] : [])));
  }

  // Give a field a place for its message and show its value.
  function prepare(box) {
    const node = box.querySelector('input, select'), key = node.id.slice(2), hint = box.querySelector('.hint');
    const note = make('p', { class: 'message', id: node.id + '-message', hidden: '' });
    if (hint) hint.id = node.id + '-hint';
    node.setAttribute('aria-describedby', (hint ? hint.id + ' ' : '') + note.id);
    box.append(note);
    const row = rowOf(key), value = row ? row[key.split('.')[2]] : key === 'latencyLimit' ? form.latencyLimit : form.values[key];
    if (node.type === 'checkbox') node.checked = value; else if (node.localName === 'input') node.value = value ?? '';
    return box;
  }

  function options(node, list, value) {
    const wanted = [['', 'Choose'], ...list];
    if (JSON.stringify(wanted) !== node.dataset.list) {
      node.replaceChildren(...wanted.map(([id, text]) => make('option', { value: id }, text)));
      node.dataset.list = JSON.stringify(wanted);
    }
    node.value = value;
  }

  const title = { providers: 'Provider', models: 'Model', comparisons: 'Comparison' };
  const titleOf = (group, row) => row.name?.trim() || title[group] + ' ' + (form[group].indexOf(row) + 1);

  const contents = {
    providers: key => [
      field(key + 'name', 'Name', { hint: 'Any short name. Only this file uses it.' }),
      field(key + 'url', 'Address', { hint: 'Usually ends with /v1.', inputmode: 'url' }),
      check(key + 'needsKey', 'This provider needs a key', { size: 'beside' }),
      field(key + 'keyEnv', 'Environment variable for the key', { hint: 'Only its name, such as PROVIDER_API_KEY. Never enter the key here.', autocapitalize: 'characters' })],
    models: key => [
      field(key + 'name', 'Name', { hint: 'Your application asks for this name.' }),
      field(key + 'model', 'Model ID at the provider', { hint: 'Leave empty if it equals the name.' }),
      field(key + 'provider', 'Provider', { node: make('select'), size: 'third' }),
      field(key + 'input', 'Input price', { inputmode: 'decimal', hint: ' ', size: 'third' }),
      field(key + 'output', 'Output price', { inputmode: 'decimal', hint: ' ', size: 'third' }),
      make('details', { class: 'wide' }, make('summary', {}, 'Cached input, attachments, currency or a price that ends'), make('div', { class: 'fields' },
        field(key + 'cachedInput', 'Cached input price', { inputmode: 'decimal', hint: 'Per million tokens. Empty means the normal input price.' }),
        field(key + 'attachment', 'Highest cost of one attachment', { inputmode: 'decimal', hint: 'An image, audio clip or file. If empty, requests with attachments are not copied.' }),
        field(key + 'currency', 'Currency', { hint: 'A code such as USD or INR.', autocapitalize: 'characters' }),
        field(key + 'usdPerUnit', 'Value of one unit in USD', { inputmode: 'decimal', hint: 'For example 0.01 if 100 units are 1 USD.' }),
        field(key + 'until', 'Last day of this price', { type: 'date', hint: 'Only for a temporary offer.' })))],
    comparisons: key => [
      field(key + 'current', 'Current model', { node: make('select') }),
      field(key + 'candidate', 'Smaller model to test', { node: make('select') })]
  };

  function rowNode(group, row) {
    const heading = make('h3'), role = make('span', { class: 'role' });
    const remove = make('button', { class: 'button plain', type: 'button', onclick: () => removeRow(group, row) }, 'Remove');
    const node = make('div', { class: 'row', role: 'group', 'aria-labelledby': 'title-' + row.id }, make('div', { class: 'row-head' }, heading, role, remove),
      make('div', { class: 'fields' }, ...contents[group](`${group}.${row.id}.`)));
    heading.id = 'title-' + row.id;
    rows.set(row.id, { node, heading, role, remove });
    return node;
  }
  function placeRow(group, row) {
    const node = rowNode(group, row);
    $(group).insertBefore(node, $(group).children[form[group].indexOf(row)] ?? null);
    if (group === 'providers') $('streams').insertBefore(check(`providers.${row.id}.streamUsage`, titleOf(group, row)), $('streams').children[form.providers.indexOf(row)] ?? null);
  }

  function addRow(group) {
    const id = group[0] + count++;
    const row = group === 'providers' ? { ...InferSetup.blankProvider, id }
      : group === 'models' ? { ...InferSetup.blankModel, id, provider: form.providers.length === 1 ? form.providers[0].id : '' }
      : { id, current: form.comparisons.at(-1)?.current ?? '', candidate: '' };
    form[group].push(row);
    placeRow(group, row);
    forget(group);
    refresh();
    rows.get(id).node.querySelector(group === 'comparisons' && row.current ? '[id$=candidate]' : 'input, select').focus();
  }

  // Rows that used the removed one are changed as well. Undo restores exactly those.
  function removeRow(group, row) {
    const name = titleOf(group, row), index = form[group].indexOf(row);
    const users = group === 'providers' ? form.models.filter(model => model.provider === row.id) : [];
    const lost = group === 'models' ? form.comparisons.filter(item => [item.current, item.candidate].includes(row.id)) : [];
    const take = (list, item) => { form[list].splice(form[list].indexOf(item), 1); rows.get(item.id).node.remove(); rows.delete(item.id); };
    take(group, row);
    if (group === 'providers') $('streams').children[index].remove();
    for (const model of users) { model.provider = ''; touched.add(`models.${model.id}.provider`); }
    for (const item of lost) take('comparisons', item);
    if (lost.length) forget('comparisons');

    const message = make('p', { id: group + 'Removed' }, `Removed ${name}.` +
      (users.length ? ` Choose another provider for ${users.map(model => titleOf('models', model)).join(' and ')}.` : '') +
      (lost.length ? ` ${plural(lost.length, 'comparison')} that used it ${lost.length === 1 ? 'is' : 'are'} gone too.` : ''));
    const undo = make('button', { class: 'button', type: 'button', 'aria-describedby': message.id, onclick: () => {
      form[group].splice(Math.min(index, form[group].length), 0, row);
      placeRow(group, row);
      for (const model of users) if (form.models.includes(model) && !model.provider) model.provider = row.id;
      for (const item of lost) { form.comparisons.push(item); placeRow('comparisons', item); }
      forget(group);
      refresh();
      rows.get(row.id).node.querySelector('input, select').focus();
    } }, 'Undo');
    $(group + 'Undo').replaceChildren(message, undo);
    $(group + 'Undo').hidden = false;
    refresh();
    undo.focus();
  }
  function forget(group) { $(group + 'Undo').hidden = true; $(group + 'Undo').replaceChildren(); }

  // ---- Changes ----

  function clearedText(field) {
    if (field.endsWith('.urlEnv')) return 'This page removed a possible secret. Enter only the variable name.';
    return 'That looked like a secret key, so this page removed it. It was not stored or sent. ' +
      (field.endsWith('.keyEnv') ? 'Enter only the name of the environment variable, such as PROVIDER_API_KEY.' : 'This page never needs a key.');
  }

  function change(event) {
    const node = event.target, key = node.id.slice(2);
    if (!node.id.startsWith('f-') || node.localName === 'button') return;
    if (node.localName === 'input' && node.type !== 'checkbox') {
      // Someone who types a key by hand goes on after its start was removed. Remove the rest as well.
      const goesOn = cleared.has(key) && event.inputType === 'insertText' && event.timeStamp - clearedAt < 1000;
      if (goesOn || InferSetup.looksLikeKey(key, node.value)) {
        node.value = '';
        clearedAt = event.timeStamp;
        cleared.set(key, clearedText(key));
        say(clearedText(key));
      } else if (node.value) cleared.delete(key);
    }
    const value = node.type === 'checkbox' ? node.checked : node.value, [group, id, property] = key.split('.'), row = rowOf(key);
    if (group === 'traffic') (form.traffic[id] ??= {})[property] = value;
    else if (row) {
      row[property] = value;
      if (['input', 'output'].includes(property)) row.examplePrice = false;
    } else if (key === 'latencyLimit') form.latencyLimit = value;
    else form.values[key] = value;
    refresh();
  }

  let timer;
  function say(text) {
    clearTimeout(timer);
    // Wait for a pause in typing, so that a screen reader hears the result once.
    timer = setTimeout(() => { $('announce').textContent = text; }, 500);
  }

  function describe(field) {
    if (['providers', 'models', 'comparisons'].includes(field)) return title[field] + 's';
    const row = rowOf(field), group = field.split('.')[0], node = input(field), label = node.closest('.field').querySelector('label').textContent.replace(/ \(.*\)$/, '').trim();
    return row ? titleOf(group, row) + ', ' + label.charAt(0).toLowerCase() + label.slice(1) : label;
  }
  function go(event, field) {
    event.preventDefault();
    const node = input(field);
    for (let parent = node.closest('details'); parent; parent = parent.parentElement.closest('details')) parent.open = true;
    touched.add(field);
    refresh();
    node.focus({ preventScroll: true });
    (node.closest('.field') ?? node).scrollIntoView({ block: 'center' });
  }
  // Links in the order of the form.
  function jumps(list, items) {
    items.sort((a, b) => input(a.field).compareDocumentPosition(input(b.field)) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    const text = JSON.stringify(items.map(item => [item, describe(item.field)]));
    if (list.dataset.items === text) return;
    list.dataset.items = text;
    list.replaceChildren(...items.map(({ field, message }) => make('li', {}, make('a', { href: '#f-' + field, onclick: event => go(event, field) }, describe(field)), message ? ': ' + message : '')));
  }

  // ---- Everything that follows from the form ----

  function refresh() {
    const models = form.models.map(row => [row.id, titleOf('models', row)]);
    for (const row of form.providers) {
      input(`providers.${row.id}.keyEnv`).closest('.field').hidden = !row.needsKey;
      input(`providers.${row.id}.streamUsage`).parentElement.lastChild.textContent = ' ' + titleOf('providers', row);
    }
    const currents = new Set(form.comparisons.map(row => row.current)), candidates = new Set(form.comparisons.map(row => row.candidate));
    for (const row of form.models) {
      options(input(`models.${row.id}.provider`), form.providers.map(item => [item.id, titleOf('providers', item)]), row.provider);
      const currency = row.currency.trim().toUpperCase() || 'USD', { role } = rows.get(row.id);
      for (const kind of ['input', 'output']) $(`f-models.${row.id}.${kind}-hint`).textContent = currency + ' per million tokens';
      input(`models.${row.id}.usdPerUnit`).closest('.field').hidden = currency === 'USD';
      const kind = currents.has(row.id) ? 'current' : candidates.has(row.id) ? 'smaller' : '';
      role.className = 'role ' + kind;
      role.textContent = kind === 'current' ? 'Current model' : kind ? 'Smaller model' : 'Not compared';
    }
    for (const row of form.comparisons) for (const side of ['current', 'candidate']) options(input(`comparisons.${row.id}.${side}`), models, row[side]);
    for (const group of ['providers', 'models', 'comparisons']) for (const row of form[group]) {
      const { heading, remove } = rows.get(row.id), name = titleOf(group, row);
      heading.textContent = name;
      remove.setAttribute('aria-label', 'Remove ' + name);
    }
    $('f-comparisons').disabled = form.models.length < 2;
    $('retention').hidden = !form.values['shadow.storeAnswers'];
    $('webhook').hidden = !form.values.webhook;
    $('latency').hidden = !form.latencyLimit;

    const problems = InferSetup.problems(form), warnings = InferSetup.warnings(form);
    showMessages(problems, warnings);
    showFile(problems, warnings);
    showTraffic();
    showCost();
    const checks = InferSetup.checksWithoutFailure(form);
    $('checksNeeded').textContent = checks === null ? '' : `If every checked answer passes, a switch needs ${plural(checks, 'check')}. Each failed answer raises that number.`;
  }

  function showMessages(problems, warnings) {
    const errors = new Map(problems.map(({ field, message }) => [field, message])), notes = new Map(warnings.map(item => [item.field, item]));
    for (const node of $('form').querySelectorAll('[id^="f-"]')) {
      const key = node.id.slice(2), message = $(node.id + '-message');
      if (!message) continue;
      const error = cleared.get(key) ?? (touched.has(key) ? errors.get(key) : undefined), note = notes.get(key);
      const text = error ?? (note?.kind === 'warning' ? note.message : '');
      message.className = 'message' + (error ? ' error' : '');
      if (message.textContent !== text) message.textContent = text;
      message.hidden = !text;
      if (error) node.setAttribute('aria-invalid', 'true'); else node.removeAttribute('aria-invalid');
      node.closest('.field').classList.toggle('is-example', note?.kind === 'example');
    }
  }

  function showFile(problems, warnings) {
    const valid = !problems.length, examples = warnings.filter(item => item.kind === 'example'), others = warnings.filter(item => item.kind === 'warning');
    if (valid) {
      const config = InferSetup.build(form), text = JSON.stringify(config);
      if (text !== shown?.text) {
        shown = { text, config, lines: InferSetup.lines(config) };
        $('preview').replaceChildren(...shown.lines.map(line => make('span', {}, line.text + '\n')));
        showSteps();
      }
    }
    const state = valid ? (examples.length ? 'Valid, with example values' : 'Valid and ready to use')
      : plural(problems.length, 'thing') + ' to fix. Below is the last valid file.';
    if ($('fileState').textContent !== state) {
      $('fileState').textContent = state;
      if ($('fileState').dataset.ready && !cleared.size) say(valid ? 'The file is valid.' : state);
    }
    $('fileState').dataset.ready = 'yes'; // Nothing is announced when the page opens.
    $('fileState').className = valid ? '' : 'broken';
    $('preview').className = valid ? '' : 'old';
    $('actions').hidden = !valid;
    $('problems').hidden = valid;
    jumps($('problems'), problems);
    for (const [id, list] of [['examples', examples.map(({ field }) => ({ field }))], ['warnings', others]]) {
      $(id).hidden = !list.length || !valid;
      jumps($(id).querySelector('ul'), list);
    }
    mark();
  }

  // Show which lines of the file belong to the field in use.
  function mark() {
    const active = document.activeElement, field = active?.id?.startsWith('f-') && active.localName !== 'button' ? active.id.slice(2) : '';
    const path = field && !field.startsWith('traffic') ? InferSetup.toPath(form, field) : null;
    const under = line => path && line.path.length >= path.length && path.every((part, i) => part === line.path[i]);
    // A short object stays on one line, so look for its parent when the value has no line of its own.
    const exists = path && path.reduce((node, part) => node && typeof node === 'object' && Object.hasOwn(node, part) ? node[part] : undefined, shown.config) !== undefined;
    const own = shown.lines.some(under), parent = path?.slice(0, -1);
    const chosen = shown.lines.map(line => Boolean(exists && (own ? under(line) : JSON.stringify(line.path) === JSON.stringify(parent))));
    [...$('preview').children].forEach((node, i) => node.classList.toggle('marked', chosen[i]));
    const first = $('preview').children[chosen.indexOf(true)], box = $('preview');
    if (first && (first.offsetTop < box.scrollTop || first.offsetTop + first.offsetHeight > box.scrollTop + box.clientHeight)) box.scrollTop = first.offsetTop - box.clientHeight / 3;
  }

  // ---- Cost of copies ----

  function showTraffic() {
    const ids = [...new Set(form.comparisons.map(row => row.current))].filter(id => form.models.some(row => row.id === id));
    if ($('traffic').dataset.ids !== ids.join()) {
      $('traffic').dataset.ids = ids.join();
      $('traffic').replaceChildren(...ids.map(id => {
        const box = (name, label) => make('div', { class: 'field' }, make('label', { for: `f-traffic.${id}.${name}` }, label), make('input', { id: `f-traffic.${id}.${name}`, inputmode: 'decimal' }));
        const set = make('fieldset', { class: 'fields thirds' }, make('legend'), box('requests', 'Requests a day'), box('input', 'Input tokens each'), box('output', 'Output tokens each'));
        for (const node of set.querySelectorAll('input')) node.value = form.traffic[id]?.[node.id.split('.')[2]] ?? '';
        return set;
      }));
    }
    ids.forEach((id, i) => { $('traffic').children[i].firstChild.textContent = 'Labelled requests to ' + titleOf('models', form.models.find(row => row.id === id)); });
    for (const node of $('traffic').querySelectorAll('input')) {
      if (cleared.has(node.id.slice(2))) node.setAttribute('aria-invalid', 'true'); else node.removeAttribute('aria-invalid');
    }
  }

  const money = micros => micros > 0 && micros < 10000 ? 'Less than $0.01' : usd(micros);

  function showCost() {
    const result = InferSetup.estimate(form), { state, cost, cap, held, stops } = result;
    const lost = [...cleared.keys()].some(key => key.startsWith('traffic'));
    $('cost').hidden = state !== 'ready' || lost;
    const text = $('costText');
    if (lost) { text.textContent = clearedText(''); return; }
    if (state !== 'ready') {
      text.textContent = { nothing: 'Add a comparison to estimate its cost.', empty: 'Enter your traffic to see the cost for one day.', invalid: 'Fix the numbers above, the prices, the share or the cap to see the cost.',
        expired: `The price of ${result.model} has ended, so its cost is unknown.` }[state];
      return;
    }
    $('costFigure').textContent = money(cost);
    $('costUnit').textContent = `on an average day, for about ${plural(Math.round(result.copies), 'copy').replace('copys', 'copies')}`;
    const scale = Math.max(cost, cap) || 1;
    $('capBar').querySelector('i').style.width = Math.min(cost, cap) / scale * 100 + '%';
    const over = $('capBar').querySelector('b');
    over.style.width = Math.max(0, cost - cap) / scale * 100 + '%';
    over.hidden = cost <= cap;
    const early = ' The gateway sets aside ' + (held < 10000 ? 'less than $0.01' : 'at least ' + usd(held)) + ' before each copy without an output limit, so copies can stop slightly before the cap.';
    text.textContent = !cost ? 'These copies are free, so the cap does not matter.'
      : held > cap ? `The cap of ${usd(cap)} is too low. Before each copy, the gateway sets aside the highest likely cost. That is at least ${money(held)} for a request of this size without an output limit, so such requests are never copied.`
      : stops < 1 ? `The cap of ${usd(cap)} stops copies early, after about ${percent(stops)} of them.` + early
      : cost + held > cap ? `This is just under the cap of ${usd(cap)}.` + early
      : `This is ${percent(cost / cap)} of the ${usd(cap)} cap, so an average day stays under it.`;
  }

  // ---- Files and commands ----

  async function copy(button, text, source) {
    let done = true;
    try { await navigator.clipboard.writeText(text); } catch {
      done = false;
      getSelection().selectAllChildren(source);
    }
    const label = button.dataset.label ??= button.textContent;
    button.textContent = done ? 'Copied' : 'Selected';
    say(done ? 'Copied.' : 'This browser does not allow copying. The text is selected, so copy it with the keyboard.');
    clearTimeout(button.timer);
    button.timer = setTimeout(() => { button.textContent = label; }, 2000);
  }
  function command(text, name) {
    const source = make('code', {}, text);
    const button = make('button', { class: 'button', type: 'button', 'aria-label': 'Copy ' + name, onclick: () => copy(button, text, source) }, 'Copy');
    return make('div', { class: 'command' }, make('pre', { tabindex: '0', role: 'region', 'aria-label': 'Command: ' + name }, source), button);
  }

  function showSteps() {
    const next = InferSetup.nextSteps(shown.config, given?.task), p = (...parts) => make('p', {}, ...parts);
    const step = (name, ...parts) => make('li', {}, make('h3', { class: 'heading' }, name), make('div', { class: 'step' }, ...parts));
    const save = 'mkdir -p local-data && mv -i ~/Downloads/gateway.json local-data/gateway.json';
    $('steps').replaceChildren(
      step('Save the file', p('Download the file above and move it to ', code('local-data/gateway.json'), '. Git ignores that folder. If your browser saves files elsewhere, change the first path.'), command(save, 'the command that moves the file')),
      step(next.keys.length ? 'Set the provider keys' : 'Provider keys', ...(next.keys.length
        ? [p('Run each command, paste the key and press Enter. The key does not appear on screen or in the command history.'), ...next.keys.map(({ name, command: text }) => command(text, 'the command for ' + name))]
        : [p('None of your providers needs a key, so there is nothing to set.')])),
      step('Create two tokens', p('The gateway needs one token for applications and a different one for the person who controls the switch. Each has 32 to 256 characters: letters, digits, dots, hyphens, underscores or tildes. This command prints a new one:'),
        command(next.create, 'the command that creates a token'), p('Run it twice and keep both results in your password manager. Then set them the same way as a key:'),
        ...next.tokens.map(({ name, command: text }) => command(text, 'the command for ' + name))),
      ...(next.webhook ? [step('Set the webhook address', p('Run this command and paste the HTTPS address in the terminal. Press Enter.'),
        command(next.webhook.command, 'the command for ' + next.webhook.name))] : []),
      step('Start the gateway', command(next.start, 'the start command'), p('It prints its address when it is ready', next.anyPort ? '. With port 0 the port is different each time, so replace PORT below with the one it prints.' : ': ', ...(next.anyPort ? [] : [code(next.address), '.']), ' Leave this terminal open.')),
      step('Send a request', p('In your application, set the base URL to ', code(next.address), ', the API key to the first token and the model to ', code(next.model), '.'),
        p('Add three headers so that the gateway can compare and switch requests: ', code('x-infermizer-employee'), ', ', code('x-infermizer-team'), ' and ', code('x-infermizer-task'), '. Send all three or none, with up to 80 characters each. Use a pseudonym for the person.'),
        p('To try it, open a second terminal, set the first token there again and run:'), command(next.request, 'the example request')),
      step('Watch the results', p('Set the second token in that terminal too. This shows copies, spending and active switches:'), command(next.status, 'the status command')),
      ...(next.candidate ? [
        step('Grade written answers', ...(next.stored
          ? [p('The gateway checks answers with a fixed form by itself. For free text, a third model grades the stored answers. Replace ', code('JUDGE'), ' with its name. This example uses a model on this computer:'), command(next.grade, 'the command that grades answers'),
            p('Then open ', make('a', { href: 'judge.html' }, 'Check the judge'), ', label about 40 pairs or more, save the labels in ', code('local-data'), ' and send the result to the gateway:'), command(next.send, 'the command that sends the result')]
          : [p('The gateway checks answers with a fixed form by itself. To switch a task with free text, turn on “Store prompts and answers for review” above. This step then shows the commands.')])),
        step('Or send checks that you have', p('If First decision or the judge page gave you a checks file, send it. The names of the task and the models must be the same as in this form. If they differ, add them to the command, see ', code('--help'), ':'), command(next.evidence, 'the command that sends the checks file')),
        step('Switch the task', p('Run this when the evidence is complete. The gateway refuses if it is not. It then moves the task in steps, and takes all requests back if the smaller model fails:'), command(next.promote, 'the command that starts the switch'))] : []));
  }

  $('download').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([shown.lines.map(line => line.text).join('\n') + '\n'], { type: 'application/json' }));
    make('a', { href: url, download: 'gateway.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say('Downloaded gateway.json.');
  });
  $('copy').addEventListener('click', event => copy(event.currentTarget, shown.lines.map(line => line.text).join('\n') + '\n', $('preview')));

  for (const box of $('form').querySelectorAll('.field')) prepare(box);
  for (const group of ['providers', 'models', 'comparisons']) {
    for (const row of form[group]) placeRow(group, row);
    $('f-' + group).addEventListener('click', () => addRow(group));
  }
  $('form').addEventListener('submit', event => event.preventDefault());
  $('form').addEventListener('input', change);
  $('form').addEventListener('focusin', mark);
  $('form').addEventListener('focusout', event => {
    const key = event.target.id.slice(2);
    if (event.target.localName !== 'button') touched.add(key);
    // Leaving a field for a link or button must not move that control before the click lands.
    setTimeout(refresh, 150);
  });
  if (given) {
    $('given').textContent = `Filled in for ${given.task}: ${given.current} is the current model and ${given.candidate} the smaller one. Add their providers, model IDs and prices.`;
    $('given').hidden = false;
  }
  refresh();
})();
