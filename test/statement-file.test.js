'use strict';

// From the checks file to a statement at a real gateway. Everything is invented and runs on this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const checks = require('../src/checks');
const { main } = require('../gateway/ctl');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');

const time = n => new Date(Date.parse('2026-12-02T10:00:00.000Z') + n * 60000).toISOString(), hex = n => n.toString(16).padStart(16, '0');
let next = 1;
const many = (n, more = {}) => Array.from({ length: n }, () => { const id = hex(next++); return { type: 'check', v: 1, date: '2026-12-01', employee: 'P', team: 'S', task: 'Refund', current: 'Large', candidate: 'Small', id, family: id, outcome: 'pass', critical: false, basis: 'person', sure: true, costMicros: 1000, candidateCostMicros: 100, ...more }; });
const place = { task: 'Refund', current: 'Large', candidate: 'Small' }, page = n => ({ writer: 'First decision', made: time(n) });
const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) }, env = { INFERMIZER_ADMIN_TOKEN: secrets.admin };

async function gateway(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'say-')), file = path.join(folder, 'c.jsonl'), model = (name, input) => ({ provider: 'p', model: name, price: { input, output: input } });
  let g;
  const open = async () => { g = createGateway(configure({ port: 0, dataDir: path.join(folder, 'data'), providers: { p: { url: 'http://127.0.0.1:9/v1' } }, models: { Large: model('l', 3), Small: model('s', 0.1) }, shadow: { sample: 0, candidates: { Large: ['Small'] } } }, {}), secrets, { now: () => Date.parse(time(600)) }); port = String(await g.listen()); };
  let port;
  await open();
  t.after(async () => { await g.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const call = async (url, body) => (await fetch('http://127.0.0.1:' + port + url, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + secrets.admin, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) })).json();
  const run = async (...args) => { const said = []; let error; await main([...args, '--port', port], { env, print: line => said.push(line) }).catch(problem => { error = problem.message; }); return { text: said.join('\n'), error }; };
  const start = async () => { assert.equal((await call('/api/evidence', { ...place, checked: 200, passed: 200, critical: 0, cost: 1000, candidateCost: 100 })).status, 'Recommend'); assert.equal((await call('/api/promote', place)).share, 0.1); };
  // Close it and start again from the real files.
  const again = async () => { const before = (await call('/api/status')).decisions; await g.close(); await open(); assert.deepEqual((await call('/api/status')).decisions, before); };
  return { call, run, start, again, routes: async () => (await call('/api/status')).routes.length, send: (text, ...args) => { fs.writeFileSync(file, text); return run('statement', '--checks', file, ...args); } };
}

test('every kind of no in the file stops the switch, and a corrected file lifts it', async t => {
  for (const [name, text] of [
    ['a veto of the usage file', checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'The usage file and the checks disagree.', veto: true }], page(1))],
    ['a fall that only the checks show', checks.file([...many(500), ...many(80, { date: '2026-12-02' }), ...many(20, { date: '2026-12-02', outcome: 'fail' })], [], page(1))],
    ['a fall without prices', checks.file([...many(500, { costMicros: null, candidateCostMicros: null }), ...many(80, { date: '2026-12-02', costMicros: null, candidateCostMicros: null }), ...many(20, { date: '2026-12-02', outcome: 'fail', costMicros: null, candidateCostMicros: null })], [], page(1))],
    ['a page that says go back', checks.file(many(100), [{ ...place, status: 'Go back', reason: 'Go back to Large. 9 of the newest 50 were bad.' }], page(1))]]) {
    const g = await gateway(t);
    await g.start();
    const said = await g.send(text);
    assert.match(said.text, /Refund, Large to Small: no\. .*The switch is stopped/, name);
    assert.equal(await g.routes(), 0, name);
    assert.match((await g.run('status')).text, /stopped by First decision — /, name);
    await g.again();
    assert.match((await g.send(checks.file(many(100), [], page(2)))).text, /yes\. .*starts nothing/, name);
    assert.match((await g.run('promote', '--task', 'Refund', '--current', 'Large', '--candidate', 'Small')).text, /Started at 10%/, name);
    await g.again();
    // The older file, sent once more by mistake, changes nothing.
    assert.match((await g.send(text)).text, /older/, name);
    assert.equal(await g.routes(), 1, name);
  }
});
test('a serious mistake blocks until a person clears it', async t => {
  const g = await gateway(t);
  await g.start();
  await g.send(checks.file([...many(99), ...many(1, { outcome: 'fail', critical: true })], [], page(1)));
  assert.equal(await g.routes(), 0);
  await g.send(checks.file(many(100), [], page(2)));
  assert.match((await g.run('promote', '--task', 'Refund', '--current', 'Large', '--candidate', 'Small')).error, /critical failure/);
  assert.equal((await g.run('clear', '--task', 'Refund', '--current', 'Large', '--candidate', 'Small', '--reason', 'Fixed')).error, undefined);
  await g.again();
});
test('“not yet” is no statement: it stops nothing and lifts nothing', async t => {
  const g = await gateway(t);
  await g.start();
  for (const text of [checks.file(many(20), [], page(1)), checks.file(many(100), [{ ...place, status: 'On hold', reason: 'Read ten more answers first.' }], page(1))]) assert.match((await g.send(text)).text, /not yet\. .*Nothing was sent/);
  assert.equal(await g.routes(), 1);
  await g.send(checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'x', veto: true }], page(2)));
  await g.send(checks.file(many(20), [], page(3)));
  assert.match((await g.run('status')).text, /stopped by First decision/);
});
test('joined files, files without a time, names of the gateway and a refused task', async t => {
  const g = await gateway(t), no = checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'x', veto: true }], page(2)), yes = checks.file(many(100), [], page(1));
  await g.start();
  assert.match((await g.send(yes + no)).text, /: no\./);
  assert.equal(await g.routes(), 0);
  assert.match((await g.send(checks.file(many(100)))).text, /names no time.*Export the checks again/);
  const h = await gateway(t);
  await h.start();
  const other = many(100, { task: 'Aa', candidate: 'Unknown' }), named = many(100, { current: 'Big', candidate: 'Tiny' });
  const both = await h.send(checks.file([...other, ...many(100)], [{ task: 'Aa', current: 'Large', candidate: 'Unknown', status: 'Totals disagree', reason: 'x', veto: true }, { ...place, status: 'Totals disagree', reason: 'x', veto: true }], page(1)));
  assert.match(both.error, /Aa/);
  assert.equal(await h.routes(), 0, 'the other task is still stopped');
  assert.match((await h.send(checks.file(named, [], page(5)), '--current', 'Large', '--candidate', 'Small')).text, /yes/);
});
test('only a plain yes lifts a no', async t => {
  const free = { costMicros: null, candidateCostMicros: null };
  for (const [name, text] of [['no prices', checks.file(many(100, free), [], page(5))], ['no prices, and the page says go back', checks.file(many(100, free), [{ ...place, status: 'Go back', reason: 'Another version.' }], page(5))], ['read on', checks.file(many(100), [{ ...place, status: 'On hold', reason: 'Read on.' }], page(5))]]) {
    const g = await gateway(t);
    await g.start();
    await g.send(checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'x', veto: true }], page(1)));
    await g.send(text);
    assert.match((await g.run('status')).text, /stopped by First decision/, name);
  }
});
test('a joined file speaks for each writer with its own time', async t => {
  const g = await gateway(t), by = (writer, n) => ({ writer, made: time(n) });
  await g.start();
  await g.send(checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'x', veto: true }], by('First decision', 10)));
  const said = await g.send(checks.file(many(100), [], by('First decision', 9)) + checks.file(many(100), [], by('judge', 11)));
  assert.equal(said.text.match(/yes\./g).length + (said.text.match(/older/g)?.length ?? 0), 2);
  assert.match((await g.run('status')).text, /stopped by First decision/);
});
test('the page writes into the file what it shows, also without prices', () => {
  const start = require('../src/start'), usage = require('../src/usage'), judge = require('../src/judge'), rows = usage.parse(usage.header + '\n2026-12-01,P,S,Refund,Large,Small,1000,40,4,0,0,0\n'), [item] = start.tasks(rows);
  const pairs = Array.from({ length: 80 }, (_, i) => ({ id: 'g' + i, date: '2026-12-01', employee: 'P', team: 'S', task: 'Refund', currentModel: 'Large', candidateModel: 'Small', messages: [{ role: 'user', content: 'Question ' + String.fromCharCode(97 + i % 26) + String.fromCharCode(97 + Math.floor(i / 26)) }], current: { text: 'Yes ' + i }, candidate: { text: 'Sure ' + i } }));
  const result = start.decide(rows, item, pairs, pairs.map(pair => ({ id: pair.id, hash: judge.answerHash(pair), choice: 'same', critical: false })));
  assert.equal(result.item.status, 'Cost unknown');
  const says = words => checks.statements(checks.parse(result.export(words, time(1)))).map(one => one.says);
  assert.deepEqual(says({ tone: 'stop', decision: 'Go back to Large', reason: 'Another version.' }), ['no']);
  assert.deepEqual(says({ tone: 'wait', decision: 'Read on', reason: 'Ten are left.' }), ['not yet']);
});
test('a veto of one writer is no statement of another', async t => {
  const g = await gateway(t), list = many(100), by = (writer, n) => ({ writer, made: time(n) });
  await g.start();
  await g.send(checks.file(list, [], by('First decision', 1)) + checks.file(list, [{ ...place, status: 'Below quality target', reason: 'One language fails.', veto: true }], by('judge', 2)));
  assert.equal(await g.routes(), 0);
  assert.match((await g.run('status')).text, /stopped by judge/);
  await g.send(checks.file(list, [], by('judge', 3)));
  assert.doesNotMatch((await g.run('status')).text, /stopped by/);
});
test('a fall of one of two versions without prices is a no', () => {
  const free = { costMicros: null, candidateCostMicros: null };
  const list = [...many(100, { ...free, version: 'v1' }), ...many(50, { ...free, version: 'v2' }), ...many(50, { ...free, version: 'v2', outcome: 'fail' })];
  assert.deepEqual(checks.statements(checks.parse(checks.file(list, [], page(1)))).map(one => one.says), ['no']);
});
test('the log names what a person lifted', async t => {
  const g = await gateway(t);
  await g.send(checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'x', veto: true }], page(1)));
  await g.run('clear', '--task', 'Refund', '--current', 'Large', '--candidate', 'Small', '--reason', 'Fixed', '--writer', 'First decision');
  const { text } = await g.run('log');
  assert.doesNotMatch(text, /undefined/);
  assert.match(text, /lift First decision/);
  assert.match(text, /statement no/);
});
test('the log says what a yes did', async t => {
  const g = await gateway(t);
  await g.start();
  await g.send(checks.file(many(100), [{ ...place, status: 'Totals disagree', reason: 'x', veto: true }], page(1)));
  await g.send(checks.file(many(100), [], page(2)));
  const { text } = await g.run('log');
  assert.match(text, /statement yes {2}Refund {2}First decision has no objection\. This starts nothing/);
  assert.doesNotMatch(text, /undefined/);
});
