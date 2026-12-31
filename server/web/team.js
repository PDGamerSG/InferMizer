(() => {
  const $ = id => document.getElementById(id), { make, usd, plural, day } = InferUI, { call, reason } = InferTeamAPI;
  const page = 25, order = ['Totals only', 'More samples needed', 'Below quality target', 'Critical failure', 'No savings'];
  const status = { 'Totals only': ['Totals only', 'not-ready'], 'More samples needed': ['More checks needed', 'promising'], 'Below quality target': ['Below target', 'not-ready'], 'Critical failure': ['Critical failure', 'not-ready'], 'No savings': ['No saving', ''] };
  const steps = { promote: 'Switch started', advance: 'Moved up', complete: 'Switch completed', refuse: 'Switch refused', 'roll back': 'Rolled back', clear: 'Failure cleared' };
  const roles = [['viewer', 'Viewer'], ['admin', 'Admin'], ['owner', 'Owner']];
  const when = at => at ? new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Never';
  let me, items = [], shown = page;

  const problem = error => {
    if (error.status === 401) return leave('This device was signed out');
    $('done').textContent = '';
    $('problem').textContent = reason(error) + '.';
    $('problem').hidden = false;
    $('problem').scrollIntoView({ block: 'nearest' });
  };
  const done = text => { $('problem').hidden = true; $('done').textContent = text; };

  function leave(text = '') {
    $('window').close();
    $('shell').hidden = true;
    // Nothing of the team stays on the page after signing out.
    for (const id of ['workloads', 'switches', 'memberRows', 'activityRows', 'who']) $(id).replaceChildren();
    $('headline').textContent = $('lead').textContent = $('done').textContent = '';
    items = [];
    $('door').hidden = false;
    $('doorProblem').textContent = text && text + '.';
    $('doorProblem').hidden = !text;
    document.querySelector('#door .title').focus();
  }

  // One dialog for every question. `act` runs on the main button and can keep the dialog open by failing.
  function ask(title, parts, label, act) {
    const problemLine = make('p', { class: 'problem', role: 'alert', hidden: '' }), main = label && make('button', { class: 'button primary', type: 'submit' }, label);
    const form = make('form', { class: 'panel-body', onsubmit: async event => {
      event.preventDefault();
      main.disabled = true;
      try { await act(); $('window').close(); } catch (error) {
        if (error.status === 401) return problem(error);
        problemLine.textContent = reason(error) + '.';
        problemLine.hidden = false;
      } finally { main.disabled = false; }
    } }, ...parts, problemLine, make('div', { class: 'window-foot' }, make('button', { class: 'button', type: 'button', onclick: () => $('window').close() }, label ? 'Cancel' : 'Close'), ...(main ? [main] : [])));
    $('window').replaceChildren(make('div', { class: 'panel-head' }, make('h2', { class: 'heading', id: 'windowTitle' }, title)), form);
    if (!$('window').open) $('window').showModal();
  }

  function showLink(user, link, text = 'Send this link to ' + user + ' in a private message. It works once, for 48 hours. It is shown only now. Whoever opens it first can use the page as ' + user + '.') {
    const field = make('input', { readonly: '', value: link, 'aria-label': 'Link for ' + user, onfocus: () => field.select() });
    const copy = make('button', { class: 'button', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(link); copy.textContent = 'Copied'; } catch { field.focus(); } } }, 'Copy the link');
    ask('Link for ' + user, [make('p', {}, text), field, make('div', { class: 'row' }, copy)]);
  }

  function decide(item) {
    const action = make('select', {}, ...[['move', 'Move to ' + item.candidate], ['test', 'Keep testing'], ['keep', 'Keep ' + item.current], ['roll back', 'Roll back to ' + item.current]].map(([value, name]) => make('option', { value }, name)));
    const why = make('input', { maxlength: 500, autocomplete: 'off' }), note = make('p', { class: 'note small' });
    action.value = 'test';
    const explain = () => {
      const override = action.value === 'move';
      why.required = override;
      note.textContent = override ? 'Team storage holds only daily totals and cannot approve a move. Give a reason, which is saved with the decision.' : 'This records a decision with its evidence. It does not move any traffic.';
      why.parentElement.hidden = !override;
    };
    const field = make('label', {}, 'Reason', why);
    action.addEventListener('change', explain);
    ask('Decide on ' + item.task, [make('p', {}, item.passed.toLocaleString('en-US') + ' of ' + plural(item.checked, 'check') + ' passed.'), make('label', {}, 'Decision', action), field, note], 'Save the decision', async () => {
      await call('decide', { workload: item.id, action: action.value, ...(why.required && { reason: why.value }) });
      done('Decision saved for ' + item.task + '.');
      await showWorkloads();
    });
    explain();
  }

  function drawWorkloads() {
    $('workloads').replaceChildren(...items.slice(0, shown).map(item => {
      const [name, tone] = status[item.status] ?? [item.status, 'not-ready'], { decision } = item;
      return make('tr', {}, make('th', { scope: 'row' }, item.task, make('small', {}, item.employee + ', ' + item.team)), make('td', {}, item.current, make('small', {}, 'to ' + item.candidate)),
        make('td', {}, make('span', { class: 'badge ' + tone }, name), make('small', {}, item.passed.toLocaleString('en-US') + ' of ' + item.checked.toLocaleString('en-US') + ' passed')), make('td', {}, usd(item.savings)),
        make('td', {}, decision ? { move: 'Move', test: 'Keep testing', keep: 'Keep', 'roll back': 'Roll back' }[decision.action] : 'None yet', ...(decision ? [make('small', {}, decision.actor + ', ' + when(decision.at)), ...(decision.reason ? [make('small', {}, decision.reason)] : [])] : [])),
        make('td', {}, ...(me.role === 'viewer' ? [] : [make('button', { class: 'button', type: 'button', 'aria-label': 'Decide on ' + item.task + ' for ' + item.employee, onclick: () => decide(item) }, 'Decide')])));
    }));
    $('workloadsTable').hidden = !items.length;
    $('more').hidden = items.length <= shown;
  }
  async function showWorkloads() {
    const { workloads, cost, savings, start, end } = await call('recommendations');
    items = workloads.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || b.savings - a.savings || b.cost - a.cost);
    $('headline').textContent = items.length ? 'Daily totals cannot approve a move' : 'No usage is stored yet';
    $('lead').textContent = items.length ? 'Spend was ' + usd(cost) + ' until ' + day(end) + '. Open individual checks in the workspace. A move here needs a reason.'
      : me.role === 'viewer' ? 'Ask an admin to import a usage file.' : 'Import a usage file to begin.';
    $('openWorkspace').hidden = !items.length;
    $('workloadsNote').textContent = items.length ? 'People are shown as codes. A decision keeps a copy of its evidence.' : 'They appear after the first import.';
    drawWorkloads();
  }

  async function showGateway() {
    const [switches, savings] = await Promise.all([call('switches?days=90'), call('savings?days=90')]);
    const known = savings.filter(row => row.savingMicros !== null);
    $('gatewayNote').textContent = !switches.length && !savings.length ? 'No gateway results are stored. Save them with: node server/cli.js gateway FOLDER'
      : known.length ? 'Switches saved about ' + usd(known.reduce((sum, row) => sum + row.savingMicros, 0)) + ' in the last 90 days, estimated from the prices of live answers.' : 'The saving is not known yet. It needs 20 answers with a price from both models.';
    $('switches').replaceChildren(...switches.slice(0, 20).map(row => make('li', {}, make('time', { datetime: row.at }, when(row.at)), make('div', {}, make('strong', {}, steps[row.action] + ': ' + row.task),
      ' ' + row.current + ' to ' + row.candidate + ', ' + Math.round(row.share * 100) + '%. ' + (row.automatic ? 'Automatic. ' : row.override ? 'By a person, without enough evidence. ' : 'By a person. ') + (row.reason ?? '')))));
  }

  async function showMembers() {
    const owner = me.role === 'owner', list = await call('members');
    $('manageHead').hidden = !owner;
    $('add').hidden = !owner;
    const change = (work, text) => async () => { try { await work(); done(text); await showMembers(); } catch (error) { problem(error); await showMembers().catch(() => {}); } };
    $('memberRows').replaceChildren(...list.map(({ user, role, devices, seen, invited }) => {
      const choice = make('select', { 'aria-label': 'Role of ' + user }, ...roles.map(([value, name]) => make('option', { value }, name)));
      choice.value = role;
      choice.addEventListener('change', () => change(() => call('members/role', { user, role: choice.value }), user + ' is now ' + choice.value + '.')());
      return make('tr', {}, make('th', { scope: 'row' }, user, ...(user === me.user ? [make('small', {}, 'You')] : [])), make('td', {}, owner && user !== me.user ? choice : roles.find(([value]) => value === role)[1]),
        make('td', {}, devices ? when(seen) : invited ? 'Link not used yet' : 'No device', ...(invited ? [make('small', {}, 'Link ends ' + when(invited))] : [])),
        ...(owner ? [make('td', {}, user === me.user ? '' : make('div', { class: 'row' },
          make('button', { class: 'button', type: 'button', 'aria-label': 'New link for ' + user, onclick: () => ask('New link for ' + user + '?', [make('p', {}, devices ? 'Use this when a device is lost. ' + user + ' is signed out on every device at once.' : 'The earlier link stops working.')], 'Create a new link', async () => {
            const { link } = await call('members/reset', { user });
            await showMembers();
            setTimeout(() => showLink(user, link));
          }) }, 'New link'),
          make('button', { class: 'button', type: 'button', 'aria-label': 'Remove ' + user, onclick: () => ask('Remove ' + user + '?', [make('p', {}, user + ' loses access at once, and unused links that they made stop working. Their past decisions stay. Check the activity log for members they added.')], 'Remove', async () => { await call('members/remove', { user }); done(user + ' was removed.'); await showMembers(); }) }, 'Remove')))] : []));
    }));
  }

  async function showActivity() {
    const rows = await call('activity');
    $('activityRows').replaceChildren(...rows.map(row => make('li', {}, make('time', { datetime: row.at }, when(row.at)), make('div', {}, make('strong', {}, row.actor), ' ' + row.action + Object.entries(row.detail).filter(([name, value]) => name !== 'file' && value !== null).map(([name, value]) => ', ' + name + ': ' + value).join('')))));
  }

  async function enter() {
    me = await call('me');
    $('door').hidden = true;
    $('shell').hidden = false;
    $('who').textContent = me.user + ', ' + me.role + ' at ' + me.company;
    $('importing').hidden = me.role === 'viewer';
    $('members').hidden = me.role === 'viewer';
    $('activity').hidden = me.role !== 'owner';
    $('activityBox').open = false;
    const parts = [showWorkloads(), showGateway(), ...(me.role === 'viewer' ? [] : [showMembers()])];
    for (const result of await Promise.allSettled(parts)) if (result.status === 'rejected') problem(result.reason);
    $('headline').focus();
  }

  $('addDevice').addEventListener('click', async () => {
    try {
      const { link } = await call('devices/add', {});
      showLink(me.user, link, 'Open this link on your other device within 15 minutes. It works once. Do not send it to anybody else.');
    } catch (error) { problem(error); }
  });
  $('signOut').addEventListener('click', () => ask('Sign out on this device?', [make('p', {}, 'To come back you need a new link, from an owner or from another device of yours.' + (me.role === 'owner' ? ' If you are the only owner, add another device first.' : ''))], 'Sign out', async () => { await call('sign-out', {}); leave(); }));
  $('file').addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    done('Importing ' + file.name + '.');
    try {
      const text = await file.text(), people = InferUsage.names(text);
      if (people) throw new Error('This file holds the names of ' + people.toLocaleString('en-US') + (people === 1 ? ' person' : ' people') + '. Nothing was sent. Replace the names by codes such as p-3f9a62c1d07be845 first');
      const { rows, changed, skipped, checksKept } = await call('import', text, 'text/csv');
      done(plural(rows, 'row') + ' read, ' + changed.toLocaleString('en-US') + ' changed.' + (skipped ? ' ' + plural(skipped, 'row') + ' skipped, because the person was erased.' : '') + (checksKept ? ' ' + plural(checksKept, 'row') + ' had no checks, so the stored checks stay.' : ''));
      await showWorkloads();
    } catch (error) { problem(error); }
  });
  $('more').addEventListener('click', () => { const first = shown; shown += page; drawWorkloads(); $('workloads').children[first].querySelector('button')?.focus(); });
  $('add').addEventListener('submit', async event => {
    event.preventDefault();
    const user = $('newName').value.trim();
    try { const { link } = await call('members/add', { user, role: $('newRole').value }); $('add').reset(); done(user + ' was added.'); await showMembers(); showLink(user, link); } catch (error) { problem(error); }
  });
  $('activityBox').addEventListener('toggle', () => { if ($('activityBox').open) showActivity().catch(problem); });

  enter().catch(error => leave(error.status === 401 ? '' : reason(error)));
})();
