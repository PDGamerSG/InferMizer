'use strict';

// Codes for the names in a usage CSV, made in the browser. For a name in folded form they are the codes that the server makes. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const codes = require('../src/codes');
const usage = require('../src/usage');
// The database driver is not installed here. The store only needs it for a real database.
require.cache[require.resolve('../server/database')] = { exports: { uuid: undefined } };
const { store } = require('../server/store');

const secret = 'k'.repeat(43), team = 'team-1', key = { team, key: secret };
const expected = (label, of = key) => 'p-' + createHmac('sha256', of.key).update(of.team + '\n' + label).digest('hex').slice(0, 16);
const line = (day, person, more = 'Support,Refund replies,Large,Small,100,10,1,0,0,0') => `\n2026-12-${String(day).padStart(2, '0')},${person},${more}`;
const file = change => JSON.stringify({ type: 'infermizer-team-key', v: 1, ...key, ...change });

test('for a name in folded form, a code is the one that the server makes for the same key and team', async () => {
  const labels = ['asha rao', 'åsa öberg', '山田 太郎', 'rao, "ash"', '😀', 'openai:user-1', 'p-123', 'p-0123456789abcdef0'];
  for (const of of [key, { team: '5b0c7f0e-8f4e-4f43-9d3c-0d9f1f1b2a77', key: 'ü !'.repeat(12) }]) {
    const code = await codes.coder(of);
    for (const label of labels) assert.equal(await code(label), expected(label, of), label);
  }
  assert.equal(await (await codes.coder(key))('p-0123456789abcdef'), 'p-0123456789abcdef', 'a code stays');
});

test('capitals, spaces and wide letters give the same code', async () => {
  const code = await codes.coder(key);
  for (const label of ['Asha Rao', 'ASHA RAO', ' asha   rao ', 'Ａｓｈａ　Ｒａｏ', 'asha\u00a0rao']) assert.equal(await code(label), expected('asha rao'), label);
  assert.equal(await code('A\u030asa'), expected('åsa'), 'a letter and its mark as two characters');
  assert.equal(await code('P-0123456789ABCDEF'), expected('p-0123456789abcdef'), 'capitals are not a code');
  assert.notEqual(await code('Asha R.'), await code('Asha Rao'));
});

test('files that spell a person in different ways first give the same code', async () => {
  const seen = [];
  for (const first of ['Asha Rao', 'asha  rao', '" ASHA RAO "', 'Ａｓｈａ Ｒａｏ']) {
    const result = await codes.replace(usage.header + line(1, first) + line(2, 'Asha Rao'), key);
    seen.push(...usage.parse(result.file).map(row => row.employee));
  }
  assert.deepEqual(seen, Array(8).fill(expected('asha rao')));
});

test('the server stores the same codes only for folded names, and keeps the codes of the new file', async () => {
  // A stand-in for the database that stops at the people of the file.
  const imported = async text => {
    let people;
    const client = { async query(sql, values) {
      if (/INTO employees/.test(sql)) { [, people] = values; throw Error('seen enough'); }
      return { rows: /FROM members/.test(sql) ? [{ role: 'owner' }] : [] };
    } };
    await assert.rejects(store({ withTenant: (_, work) => work(client) }, { tenant: team, actor: 'a', key: secret }).importCSV(text), /seen enough/);
    return people;
  };
  const folded = usage.header + line(1, 'asha rao') + line(2, 'ASHA RAO') + line(3, '"lee, ben"'), same = [expected('asha rao'), expected('lee, ben')];
  assert.deepEqual(await imported(folded), same);
  assert.deepEqual(await imported((await codes.replace(folded, key)).file), same);
  const other = usage.header + line(1, 'Asha Rao'), file = (await codes.replace(other, key)).file;
  assert.deepEqual(await imported(other), [expected('Asha Rao')]);
  assert.deepEqual(await imported(file), [expected('asha rao')]);
});

test('only the column with people changes, in random files with quotes and commas', async () => {
  let seed = 31122026;
  const random = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 65536 % n, pick = list => list[random(list.length)];
  const people = ['Rao, Asha', 'Ben "Benny" Lee', 'Zoë', '"', 'a,b,"c"', "O'Neil", 'p-00000000000000aa', '李 雷', 'p-123'];
  const words = ['Refund, replies', 'A "quoted" task', 'Plain', '  spaces  ', 'Ünïcode', 'p-00000000000000bb', 'Asha'];
  const quoted = value => '"' + value.replaceAll('"', '""') + '"', cell = value => /[",]/.test(value) || random(3) === 0 ? quoted(value) : value;
  const spelled = name => pick([name, name.toUpperCase(), ' ' + name + ' ', name.replace(' ', '   ')]);
  for (let run = 0; run < 300; run++) {
    const width = pick([12, 13, 14]), end = pick(['\n', '\r\n']), first = new Map(), lines = [], wanted = [], given = new Set();
    const top = pick(['', '\uFEFF']) + [usage.header, 'compared', 'version'].slice(0, width - 11).join(',');
    for (let i = 0; i <= random(12); i++) {
      const base = pick(people), name = spelled(base), id = base.toLowerCase();
      if (!first.has(id)) first.set(id, name.trim());
      const row = [new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), name, pick(words), pick(words), 'Large, new', 'Small', pick(['100', '0100']), pick(['10', '10.50', '0.000001']), '1.0', '40', '39', '1', '2', pick(['', 'v 1, "b"'])].slice(0, width);
      const raw = row.map(cell), label = first.get(id), code = /^p-[0-9a-f]{16}$/.test(label) ? label : expected(id);
      given.add(code);
      lines.push(raw.join(','));
      wanted.push(raw.with(1, code).join(','));
    }
    const tail = pick(['', end, end + end, ' ' + end]);
    const result = await codes.replace([top, ...lines].join(end) + tail, key);
    assert.equal(result.file, [top, ...wanted].join(end) + tail, 'run ' + run);
    assert.equal(result.people, given.size);
    const plain = rows => rows.map(({ employee, ...row }) => row);
    assert.deepEqual(plain(usage.parse(result.file)), plain(usage.parse([top, ...lines].join(end) + tail)));
  }
});

test('a file that already has codes stays as it is, and a mixed file keeps its codes', async () => {
  const done = 'p-0123456789abcdef', all = usage.header + line(1, done) + line(2, done) + '\n';
  const same = await codes.replace(all, key);
  assert.deepEqual([same.file, same.people, same.already, same.list.length], [all, 1, 1, 0]);
  const mixed = await codes.replace(usage.header + line(1, done) + line(2, 'Asha') + line(3, 'Asha'), key);
  assert.deepEqual([mixed.people, mixed.already], [2, 1]);
  assert.deepEqual(mixed.list, [['Asha', expected('asha')]]);
  assert.deepEqual(usage.parse(mixed.file).map(row => row.employee), [done, expected('asha'), expected('asha')]);
});

test('capitals and spaces do not make two people, and the first spelling gives the code', async () => {
  const result = await codes.replace(usage.header + line(1, 'Asha Rao') + line(2, 'asha  rao') + line(3, '" ASHA RAO "') + line(4, 'Asha R.'), key);
  assert.deepEqual(usage.parse(result.file).map(row => row.employee), [...Array(3).fill(expected('asha rao')), expected('asha r.')]);
  assert.equal(result.people, 2);
});

test('one person by name and by code counts once, and rows that collide are refused without a name', async () => {
  const code = expected('asha'), fine = await codes.replace(usage.header + line(1, 'Asha') + line(2, code), key);
  assert.deepEqual([fine.people, fine.already], [1, 1]);
  await assert.rejects(codes.replace(usage.header + line(1, 'Asha') + line(1, code), key), error => /by name and by code.*Row 3/.test(error.message) && !error.message.includes('Asha'));
});

test('a wrong usage file gives the known message', async () => {
  for (const text of ['a,b\n1,2', usage.header, usage.header + line(1, ''), usage.header + line(1, '=1+1'), usage.header + line(1, '"Asha'), usage.header + line(1, 'Asha') + line(1, 'Asha'), 'x'.repeat(usage.limit + 1)]) {
    let known;
    try { usage.parse(text); } catch (error) { known = error.message; }
    assert.ok(known);
    await assert.rejects(codes.replace(text, key), { message: known });
  }
});

// The reader of the usage file quotes the two spellings. This page must not.
const day = (person, task = 'Refund replies', model = 'Large') => line(1, person, `Support,${task},${model},Small,100,10,1,0,0,0`);
const twice = [
  [day('Asha Rao') + day('ASHA RAO'), 3],
  [day('Ben', 'Mail for Asha') + day('Ben', 'mail for asha'), 3],
  [day('Ben', 'Replies', 'Asha model') + day('Ben', 'Replies', 'asha model'), 3],
  [day('Asha\u2028Rao') + day('asha\u2028rao'), 3],
  [day('Asha', 'Mail for Asha') + day(expected('asha'), 'mail for asha'), 3],
];

test('two spellings of one row are refused without repeating a name', async () => {
  for (const [rows, row] of twice) {
    await assert.rejects(codes.replace(usage.header + rows, key), error => new RegExp(`Row ${row} — .*written in two ways\\. Add these two rows together$`).test(error.message)
      && !/asha|\bben\b|“/i.test(error.message), rows);
  }
});

test('no message of the page repeats a name', async () => {
  const { get, open } = page();
  await open('key', file());
  for (const [rows] of twice) {
    await open('usage', usage.header + rows);
    assert.match(get('usageProblem').textContent, /written in two ways/);
    assert.doesNotMatch(get('usageProblem').textContent, /asha|\bben\b/i);
  }
});

test('a new key file holds 32 random bytes and can be read back', () => {
  const one = codes.newKey('  team-1 '), two = codes.newKey('team-1'), content = JSON.parse(one);
  assert.deepEqual(Object.keys(content), ['type', 'v', 'team', 'key']);
  assert.deepEqual([content.type, content.v, content.team], ['infermizer-team-key', 1, 'team-1']);
  assert.match(content.key, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(content.key, 'base64url').length, 32);
  assert.notEqual(content.key, JSON.parse(two).key);
  assert.deepEqual(codes.readKey(one), { team: 'team-1', key: content.key });
  for (const empty of ['', '   ', undefined]) assert.throws(() => codes.newKey(empty), /team ID/);
  assert.throws(() => codes.newKey('a\nb'), /team ID/);
});

test('a wrong or cut key file is refused, and the message never repeats what is in it', () => {
  const whole = file();
  for (let end = 0; end < whole.length; end++) assert.throws(() => codes.readKey(whole.slice(0, end)), error => /key file/.test(error.message) && !error.message.includes('kkk'));
  for (const text of ['null', '[]', '1', '"text"', '{}', file({ type: 'other' }), file({ v: 2 }), file({ v: '1' }), usage.header + line(1, 'Asha')]) assert.throws(() => codes.readKey(text), /key file/, text);
  for (const wrong of ['', 'k'.repeat(31), 5, null, Array(40).fill('k')]) assert.throws(() => codes.readKey(file({ key: wrong })), /at least 32 characters/);
  for (const wrong of ['', '  ', null, 7, 'a\nb', ' team-1']) assert.throws(() => codes.readKey(file({ team: wrong })), /team ID/);
  assert.deepEqual(codes.readKey('\uFEFF' + file({ key: 'k'.repeat(32) })), { team, key: 'k'.repeat(32) });
});

test('the private list opens as a table, also with quotes and commas in names', async () => {
  const { list } = await codes.replace(usage.header + line(1, '"Rao, ""Ash"""') + line(2, 'Ben'), key);
  assert.equal(codes.listFile(list), `name,code\r\n"Rao, ""Ash""",${expected('rao, "ash"')}\r\nBen,${expected('ben')}\r\n`);
});

// The page codes.html without a browser: its scripts run in order on simple elements.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const read = name => readFileSync(join(__dirname, '..', name), 'utf8');
const html = read('codes.html'), scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(match => match[1]);

function page() {
  const ids = new Map(), saved = [], links = [];
  let focused = '';
  const node = id => ({ id, children: [], textContent: '', value: '', events: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; if (name === 'href') links.push(value); }, removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(name, fn) { this.events[name] = fn; }, focus() { focused = id; }, click() { saved.push([this.attributes.download, last]); },
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    get text() { return this.textContent + this.children.map(item => item.text ?? item).join(' '); } });
  let last;
  for (const [tag, id] of html.matchAll(/<[^>]* id="([^"]+)"[^>]*>/g)) ids.set(id, Object.assign(node(id), { hidden: / hidden[ >]/.test(tag) }));
  const get = id => { assert.ok(ids.has(id), 'no element ' + id); return ids.get(id); };
  const context = vm.createContext({ document: { getElementById: get, createElement: () => node('') }, addEventListener() {}, setTimeout() {}, crypto: globalThis.crypto, btoa, TextEncoder, TextDecoder,
    Blob: class { constructor(parts) { last = parts.join(''); } }, URL: { createObjectURL: () => 'blob:here', revokeObjectURL() {} } });
  for (const script of scripts) vm.runInContext(read(script), context);
  const pick = (id, file) => get(id).events.change({ target: { files: [file], value: 'x' } });
  const open = (id, content, name = 'file') => { const data = Buffer.from(content); return pick(id, { name, size: data.length, arrayBuffer: async () => new Uint8Array(data).buffer }); };
  return { get, saved, links, pick, open, focused: () => focused, click: id => get(id).events.click(), all: () => [...ids.values()].map(item => item.text + item.value).join('\n') };
}
const names = usage.header + line(1, 'Asha Rao') + line(2, 'asha rao') + line(3, '"Lee, Ben"') + line(4, 'p-0123456789abcdef') + '\n';

test('the policy of the page forbids every connection, and it stands before everything that loads', () => {
  const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  assert.ok(policy.index < html.search(/<(link|script|img)/));
  assert.deepEqual(Object.fromEntries(policy[1].split('; ').map(rule => rule.split(/ (.*)/).slice(0, 2))), { 'default-src': "'none'", 'connect-src': "'none'", 'form-action': "'none'", 'base-uri': "'none'",
    'script-src': "'self'", 'style-src': "'self'", 'font-src': "'self'", 'img-src': "'self'" });
});

test('the page says what it can and cannot do, and how names are matched', () => {
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const part of ['forbids every connection and every form', 'own scripts, styles, fonts and images load from its own site', 'Nothing is stored in the browser',
    'Capitals and extra spaces do not make two people, also between files', '“Asha R.” and “Asha Rao” are always two people', 'codes that a team server made with its own key']) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /same spelling|is sent anywhere|stay on this computer|impossible/i);
});

test('no script of the page can send, open an address or store anything, and no link carries data', async () => {
  assert.ok(scripts.includes('src/codes.js') && scripts.includes('src/codes-ui.js'));
  const calls = /\bfetch\b|XMLHttpRequest|WebSocket|WebTransport|EventSource|sendBeacon|\bRTC|\bImage\b|\bAudio\b|Worker|importScripts|\bimport\b|\blocation\b|\bhistory\b|\bopen\s*\(|\bsrc\b|\baction\b|\bsubmit\b|postMessage|BroadcastChannel|localStorage|sessionStorage|indexedDB|\bcookie|\bcaches\b|\beval\b|\bFunction\b|innerHTML|insertAdjacent|document\.write/;
  for (const script of scripts) assert.doesNotMatch(read(script), calls, script);
  assert.doesNotMatch(html, /<(form|iframe|object|embed|base)\b|http-equiv="refresh"|\sping=|\starget=/i);
  for (const [, target] of html.matchAll(/\shref="([^"]*)"/g)) assert.match(target, /^(#main|[\w/-]+\.(html|css|svg|woff2)(#[a-z]+)?)$/);
  const { get, open, click, links } = page();
  get('team').value = team;
  click('make');
  await open('key', file());
  await open('usage', names);
  click('save');
  click('list');
  assert.deepEqual([...new Set(links)], ['blob:here']);
});

test('from a new key to a file with codes, and no name stays on the page', async () => {
  const { get, open, click, saved, focused, all } = page();
  assert.deepEqual([get('usageOpen').hidden, get('result').hidden], [true, true]);
  click('make');
  assert.match(get('keyProblem').textContent, /team ID/);
  assert.deepEqual([focused(), saved.length], ['team', 0]);
  get('team').value = team;
  click('make');
  const [[name, content]] = saved;
  assert.equal(name, 'infermizer-team-key.json');
  assert.equal(get('usageOpen').hidden, true, 'a key that nobody kept must not make codes');
  assert.doesNotMatch(all(), new RegExp(JSON.parse(content).key));
  await open('key', content);
  assert.deepEqual([get('keyProblem').hidden, get('usageOpen').hidden, focused()], [true, false, 'usageTitle']);
  await open('usage', '\uFEFF' + names);
  assert.deepEqual([get('usageProblem').hidden, get('result').hidden, focused()], [true, false, 'resultTitle']);
  assert.match(get('counts').textContent, /^3 people\. 1 already had a code/);
  assert.doesNotMatch(all(), /asha|\bben\b/i);
  const of = JSON.parse(content), code = expected('asha rao', of), ben = expected('lee, ben', of);
  assert.equal(get('rows').children.length, 4);
  assert.match(get('rows').text, new RegExp(code));
  click('save');
  assert.equal(saved[1][0], 'usage-with-codes.csv');
  assert.equal(saved[1][1], '\uFEFF' + names.replace(/asha rao/gi, code).replace('"Lee, Ben"', ben));
  assert.deepEqual(usage.parse(saved[1][1]).map(row => row.employee), [code, code, ben, 'p-0123456789abcdef']);
  click('list');
  assert.match(saved[2][0], /private/);
  assert.equal(saved[2][1], `name,code\r\nAsha Rao,${code}\r\n"Lee, Ben",${ben}\r\n`);
});

test('a file that fails takes the old result away, so nobody downloads the wrong file', async () => {
  const { get, open, pick, click, saved } = page();
  await open('key', file());
  await open('usage', names);
  await open('usage', usage.header + line(1, ''));
  assert.match(get('usageProblem').textContent, /Row 2 — Invalid label\.$/);
  assert.equal(get('result').hidden, true);
  click('save');
  click('list');
  assert.deepEqual(saved, []);
  await open('usage', names);
  await open('key', '{"type":');
  assert.match(get('keyProblem').textContent, /key file/);
  assert.deepEqual([get('result').hidden, get('usageOpen').hidden], [true, true]);
  await open('key', file());
  await open('usage', Buffer.from(names.replace('Asha', 'Zoë'), 'latin1'));
  assert.match(get('usageProblem').textContent, /UTF-8/, 'letters that cannot be read would join two people');
  await open('usage', 'x', 'usage.xlsx');
  assert.match(get('usageProblem').textContent, /spreadsheet/);
  await pick('usage', { name: 'a.csv', size: 1e9, arrayBuffer: () => assert.fail('too large to read') });
  assert.match(get('usageProblem').textContent, /8 MiB/);
});

test('the file that was chosen last wins, also when an earlier one is read later', async () => {
  const { get, open, pick, click, saved } = page();
  await open('key', file());
  let finish;
  const slow = pick('usage', { name: 'slow.csv', size: 9, arrayBuffer: () => new Promise(done => { finish = done; }) });
  await open('usage', usage.header + line(1, 'Ben'));
  finish(new Uint8Array(Buffer.from(names)).buffer);
  await slow;
  assert.match(get('counts').textContent, /^1 person\b/);
  click('save');
  assert.equal(saved[0][1], usage.header + line(1, expected('ben')));
});

test('a file with only codes needs no private list', async () => {
  const { get, open } = page();
  await open('key', file());
  await open('usage', usage.header + line(1, 'p-0123456789abcdef'));
  assert.equal(get('private').hidden, true);
  assert.match(get('counts').textContent, /already/);
});
