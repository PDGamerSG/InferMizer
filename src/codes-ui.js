// The page codes.html. It holds no call that could send something. Its table shows codes in place of people.
(() => {
  const $ = id => document.getElementById(id);
  const { make, plural } = InferUI;
  let key, result, turn = 0;

  function problem(id, message = '') {
    $(id).textContent = message && message.replace(/\.$/, '') + '.';
    $(id).hidden = !message;
  }
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    make('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function read(file, largest, message) {
    if (/\.(xlsx?|numbers|ods)$/i.test(file.name)) throw Error('This is a spreadsheet file. In Excel, Numbers or Sheets, save the table as CSV and open that file');
    if (file.size > largest) throw Error(message);
    const data = await file.arrayBuffer();
    // A letter that cannot be read would change the file, and two names could become one.
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
    catch { throw Error('Some letters in this file cannot be read. Save it again as CSV UTF-8'); }
  }

  function show() {
    $('keyDone').textContent = key ? 'Open for team ' + key.team : '';
    $('usageWait').hidden = Boolean(key);
    $('usageOpen').hidden = !key;
    $('resultWait').hidden = Boolean(result);
    $('result').hidden = !result;
    $('rows').replaceChildren(...(result?.rows ?? []).slice(0, 5).map(row => make('tr', {}, ...[row.date, row.employee, row.team, row.task, row.current, row.candidate].map(value => make('td', {}, value)))));
    if (!result) return;
    const { people, already, list } = result;
    $('counts').textContent = (people === 1 ? '1 person' : people.toLocaleString('en-US') + ' people') + '. '
      + (!list.length ? 'All of them already had codes, so the file stays as it is.' : already ? already.toLocaleString('en-US') + ' already had a code and ' + (already === 1 ? 'keeps' : 'keep') + ' it.' : 'Nobody had a code before.')
      + ' The file has ' + plural(result.rows.length, 'row') + '.';
    $('private').hidden = !list.length;
  }

  // A new file takes the old result away at once, so nobody can download the wrong one.
  const picked = (id, where, next, work) => $(id).addEventListener('change', async event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    const mine = ++turn;
    result = undefined;
    if (id === 'key') { key = undefined; problem('usageProblem'); }
    problem(where);
    show();
    try {
      const done = await work(file);
      if (mine !== turn) return;
      done();
      show();
      $(next).focus();
    } catch (error) { if (mine === turn) problem(where, error.message); }
  });
  picked('key', 'keyProblem', 'usageTitle', async file => {
    const found = InferCodes.readKey(await read(file, 65536, 'This is not a team key file. It is too large'));
    return () => { key = found; $('made').textContent = ''; };
  });
  picked('usage', 'usageProblem', 'resultTitle', async file => {
    // One character takes at most three bytes here. The reader checks the exact limit.
    const found = await InferCodes.replace(await read(file, 3 * InferUsage.limit, 'File exceeds 8 MiB'), key);
    return () => { result = found; };
  });

  // The new key is only saved, not used. Opening the saved file shows that somebody really has it.
  $('make').addEventListener('click', () => {
    $('team').removeAttribute('aria-invalid');
    try {
      download('infermizer-team-key.json', InferCodes.newKey($('team').value), 'application/json');
      problem('keyProblem');
      $('made').textContent = 'Your browser saves infermizer-team-key.json. Put it in your password manager, then open it above.';
    } catch (error) {
      problem('keyProblem', error.message);
      $('team').setAttribute('aria-invalid', 'true');
      $('team').focus();
    }
  });
  $('save').addEventListener('click', () => { if (result) download('usage-with-codes.csv', result.file, 'text/csv'); });
  $('list').addEventListener('click', () => { if (result) download('names-and-codes-private.csv', InferCodes.listFile(result.list), 'text/csv'); });
  show();
})();
