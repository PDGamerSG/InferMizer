'use strict';

// Codes for the names in a usage CSV, made in the browser. They must be the codes that the server makes. All data is invented.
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

test('a code is the one that the server makes for the same key, team and label', async () => {
  const labels = ['Asha Rao', 'Åsa Öberg', '山田 太郎', 'Rao, "Ash"', '😀', 'openai:user-1', 'p-123', 'P-0123456789ABCDEF', 'p-0123456789abcdef0'];
  for (const of of [key, { team: '5b0c7f0e-8f4e-4f43-9d3c-0d9f1f1b2a77', key: 'ü !'.repeat(12) }]) {
    const code = await codes.coder(of);
    for (const label of labels) assert.equal(await code(label), expected(label, of), label);
  }
  assert.equal(await (await codes.coder(key))('p-0123456789abcdef'), 'p-0123456789abcdef', 'a code stays');
});

test('the server itself stores the same codes for the original file, and keeps the codes of the new one', async () => {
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
  const text = usage.header + line(1, 'Asha Rao') + line(2, 'ASHA RAO') + line(3, '"Lee, Ben"'), before = await imported(text);
  assert.deepEqual(before, [expected('Asha Rao'), expected('Lee, Ben')]);
  assert.deepEqual(await imported((await codes.replace(text, key)).file), before);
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
      const raw = row.map(cell), label = first.get(id), code = /^p-[0-9a-f]{16}$/.test(label) ? label : expected(label);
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
  assert.deepEqual(mixed.list, [['Asha', expected('Asha')]]);
  assert.deepEqual(usage.parse(mixed.file).map(row => row.employee), [done, expected('Asha'), expected('Asha')]);
});

test('capitals and spaces do not make two people, and the first spelling gives the code', async () => {
  const result = await codes.replace(usage.header + line(1, 'Asha Rao') + line(2, 'asha  rao') + line(3, '" ASHA RAO "') + line(4, 'Asha R.'), key);
  assert.deepEqual(usage.parse(result.file).map(row => row.employee), [...Array(3).fill(expected('Asha Rao')), expected('Asha R.')]);
  assert.equal(result.people, 2);
});

test('one person by name and by code counts once, and rows that collide are refused without a name', async () => {
  const code = expected('Asha'), fine = await codes.replace(usage.header + line(1, 'Asha') + line(2, code), key);
  assert.deepEqual([fine.people, fine.already], [1, 1]);
  await assert.rejects(codes.replace(usage.header + line(1, 'Asha') + line(1, code), key), error => /by name and by code.*Row 3/.test(error.message) && !error.message.includes('Asha'));
});

test('a wrong usage file gives the known message', async () => {
  for (const text of ['a,b\n1,2', usage.header, usage.header + line(1, ''), usage.header + line(1, '=1+1'), usage.header + line(1, '"Asha'), usage.header + line(1, 'Asha') + line(1, 'asha'), 'x'.repeat(usage.limit + 1)]) {
    let known;
    try { usage.parse(text); } catch (error) { known = error.message; }
    assert.ok(known);
    await assert.rejects(codes.replace(text, key), { message: known });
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
  assert.equal(codes.listFile(list), `name,code\r\n"Rao, ""Ash""",${expected('Rao, "Ash"')}\r\nBen,${expected('Ben')}\r\n`);
});
