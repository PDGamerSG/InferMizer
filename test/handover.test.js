'use strict';

// The way from a checks file to the gateway may only make a decision stricter. Everything is invented and runs here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const checks = require('../src/checks');
const engine = require('../src/engine');
const start = require('../src/start');
const judge = require('../src/judge');
const usage = require('../src/usage');
const { main } = require('../gateway/ctl');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { random } = require('../evaluation/repeats');

const day = n => new Date(Date.UTC(2026, 10, 1 + n)).toISOString().slice(0, 10), hex = n => n.toString(16).padStart(16, '0');
let next = 1;
const check = (more = {}) => { const id = hex(next++); return { type: 'check', v: 1, date: day(0), employee: 'P', team: 'S', task: 'Refund', current: 'Large', candidate: 'Small', id, family: id, outcome: 'pass', critical: false, basis: 'person', sure: true, costMicros: 1000, candidateCostMicros: 100, ...more }; };
const many = (n, more) => Array.from({ length: n }, () => check(more));
const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) };

async function gateway(t, more = {}) {
  let time = Date.parse(day(20));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-')), file = path.join(folder, 'checks.jsonl'), model = (name, input) => ({ provider: 'p', model: name, price: { input, output: input } });
  const g = createGateway(configure({ port: 0, dataDir: path.join(folder, 'data'), providers: { p: { url: 'http://127.0.0.1:9/v1' } }, models: { Large: model('l', 3), Small: model('s', 0.1), Tiny: model('t', 0.05) },
    shadow: { sample: 0, candidates: { Large: ['Small', 'Tiny'] } }, ...more }, {}), secrets, { now: () => time });
  const port = String(await g.listen());
  t.after(async () => { await g.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const call = async (url, body) => (await fetch('http://127.0.0.1:' + port + url, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + secrets.admin, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) })).json();
  return { call, later: days => { time += days * 86400000; }, status: async (task = 'Refund') => (await call('/api/status')).decisions.find(item => item.task === task),
    async send(text, ...args) {
      const said = [];
      fs.writeFileSync(file, text);
      let error;
      await main(['evidence', '--checks', file, '--port', port, ...args], { env: { INFERMIZER_ADMIN_TOKEN: secrets.admin }, print: line => said.push(line) }).catch(problem => { error = problem.message; });
      return { text: said.join('\n'), error };
    } };
}
// What the page First decision exports, with a usage file that may say no.
function page(usageRow, bad = 0, n = 100) {
  const csv = usage.header + '\n' + usageRow + '\n', rows = usage.parse(csv), [item] = start.tasks(rows);
  const pairs = start.answers('request,current_answer,smaller_answer\n' + Array.from({ length: n }, (_, i) => `Question ${String.fromCharCode(97 + i % 26)}${String.fromCharCode(97 + Math.floor(i / 26))} please,Yes ${i},Sure ${i}`).join('\n'), item, day(10));
  const labels = start.order(pairs).map((pair, i) => ({ id: pair.id, hash: judge.answerHash(pair), choice: i < bad ? 'current' : 'same', critical: false }));
  return start.decide(rows, item, pairs, labels);
}
const row = tail => `${day(9)},P,S,Refund,Large,Small,1000,40,4,${tail}`;

test('1. a no from the usage file reaches the gateway', async t => {
  assert.equal(page(row('0,0,0')).item.status, 'Recommend');
  for (const [tail, status] of [['100,99,1', 'Critical failure'], ['300,200,0', 'Totals disagree']]) {
    const g = await gateway(t), result = page(row(tail));
    assert.equal(result.item.status, status);
    const said = await g.send(result.file);
    assert.doesNotMatch(said.text, /promote|Recommend/, status);
    assert.notEqual((await g.status()).status, 'Recommend');
    assert.match((await g.call('/api/promote', { task: 'Refund', current: 'Large', candidate: 'Small' })).error.message, /Not enough evidence/);
    // The workspace reads the same file and says no as well.
    const rows = usage.parse(usage.header + '\n' + row('0,0,0') + '\n'), added = checks.add(rows, result.file).rows;
    assert.notEqual(engine.analyze(added, 30).workloads[0].status, 'Recommend');
  }
  const g = await gateway(t), yes = await g.send(page(row('0,0,0')).file);
  assert.match(yes.text, /Recommend[\s\S]*promote --task 'Refund'/);
});
test('1b. ten more answers must be read first, and the command says so', async t => {
  const g = await gateway(t), csv = usage.header + '\n' + row('0,0,0') + '\n', rows = usage.parse(csv), [item] = start.tasks(rows);
  const pairs = start.answers('request,current_answer,smaller_answer\n' + Array.from({ length: 100 }, (_, i) => `Question ${String.fromCharCode(97 + i % 26)}${String.fromCharCode(97 + Math.floor(i / 26))},Yes,${i < 90 ? 'Yes' : 'No'}`).join('\n'), item, day(10));
  const result = start.decide(rows, item, pairs, []);
  assert.equal(start.say(result).tone, 'wait');
  assert.doesNotMatch((await g.send(result.file)).text, /promote/);
});
test('2. a refused task does not stop the others, and blocks go first', async t => {
  const g = await gateway(t), text = checks.file([...many(60, { task: 'Aa', candidate: 'Unknown' }), ...many(60, { task: 'Ab' }), ...many(59, { task: 'Bb' }), check({ task: 'Bb', outcome: 'fail', critical: true })]);
  const said = await g.send(text);
  assert.match(said.error, /Aa/);
  assert.equal((await g.status('Bb')).status, 'Critical failure');
  assert.equal((await g.status('Ab')).status, 'Recommend');
  assert.ok(said.text.indexOf('Bb') < said.text.indexOf('Ab'));
});
test('3. a recent fall stays, also when only the gateway knows the prices', async t => {
  const g = await gateway(t), free = { costMicros: null, candidateCostMicros: null };
  const text = checks.file([...many(500, free), ...many(85, { ...free, date: day(5) }), ...many(15, { ...free, date: day(5), outcome: 'fail' })]);
  await g.send(text);
  const { status, reason } = await g.status();
  assert.equal(status, 'On hold');
  assert.match(reason, /Recent failures/);
});
test('5. unread answers are not bad answers', async t => {
  const g = await gateway(t);
  await g.send(checks.file(many(100)));
  assert.equal((await g.call('/api/promote', { task: 'Refund', current: 'Large', candidate: 'Small' })).share, 0.1);
  const said = await g.send(checks.file([...many(100), ...many(60, { outcome: 'ungraded', basis: undefined, sure: false, date: day(1) })]));
  assert.match(said.text, /60 answers have no result yet. Nothing was sent/);
  assert.equal((await g.call('/api/status')).routes.length, 1);
  // Bad news among the read ones still goes out.
  await g.send(checks.file([...many(60), ...many(40, { outcome: 'fail' }), ...many(10, { outcome: 'ungraded', basis: undefined, sure: false })]));
  assert.equal((await g.call('/api/status')).routes.length, 0);
});
test('6. a result that the gateway could not save is an error', async t => {
  const server = http.createServer((request, response) => { request.resume(); response.end(JSON.stringify({ status: 'Critical failure', saved: false })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hand-')), file = path.join(folder, 'c.jsonl');
  t.after(() => { server.close(); fs.rmSync(folder, { recursive: true }); });
  fs.writeFileSync(file, checks.file(many(60)));
  await assert.rejects(main(['evidence', '--checks', file, '--port', String(server.address().port)], { env: { INFERMIZER_ADMIN_TOKEN: secrets.admin }, print() {} }), /could not save/);
});
test('7. a language that fails stops the checks file of the judge too', async t => {
  const pair = (i, text, ok) => ({ id: 'x' + i, date: day(1), employee: 'P', team: 'S', task: 'Refund', currentModel: 'Large', candidateModel: 'Small', messages: [{ role: 'user', content: text + ' ' + String.fromCharCode(97 + i % 26) + String.fromCharCode(97 + Math.floor(i / 26)) }],
    current: { text: 'a' + i, costMicros: 1000 }, candidate: { text: 'b' + i, costMicros: 100 }, ok });
  const pairs = [...Array.from({ length: 300 }, (_, i) => pair(i, 'Where is my refund', true)), ...Array.from({ length: 20 }, (_, i) => pair(300 + i, 'मेरा पैसा कहाँ है', i < 8))];
  const labels = pairs.map(one => ({ id: one.id, hash: judge.answerHash(one), choice: one.ok ? 'same' : 'current', critical: false })), text = judge.checksFile(pairs.map(({ ok, ...one }) => one), labels);
  const g = await gateway(t), said = await g.send(text);
  assert.doesNotMatch(said.text, /promote/);
  assert.match(said.text, /Devanagari/);
  const rows = usage.parse(usage.header + '\n' + row('0,0,0') + '\n');
  assert.notEqual(engine.analyze(checks.add(rows, text).rows, 30).workloads[0].status, 'Recommend');
});
test('a file without a decision approves nothing', async t => {
  const g = await gateway(t), lines = checks.file(many(100)).trim().split('\n').map(line => JSON.parse(line)), old = lines.filter(line => line.type !== 'decision').map(({ decisions, ...line }) => JSON.stringify(line)).join('\n') + '\n';
  const said = await g.send(old);
  assert.doesNotMatch(said.text, /promote/);
  assert.match(said.text + said.error, /names no decision.*Export the checks again/);
  // Cutting only the line with the decision is noticed.
  assert.throws(() => checks.parse(lines.filter(line => line.type !== 'decision').map(line => JSON.stringify(line)).join('\n')), /incomplete/);
});
test('for any file, the gateway says yes only if the page and the checks both do', async t => {
  const pick = random(11), int = n => Math.floor(pick() * n), seen = { yes: 0, no: 0 };
  for (let run = 0; run < 150; run++) {
    const g = await gateway(t), risk = [0, 0.02, 0.05, 0.12][int(4)], n = 40 + int(200), unknown = pick() < 0.2;
    const list = Array.from({ length: n }, (_, i) => check({ date: day(int(12)), outcome: pick() < risk ? 'fail' : 'pass', ...(pick() < 0.003 && { outcome: 'fail', critical: true }), ...(unknown && { costMicros: null, candidateCostMicros: null }), ...(pick() < 0.02 && { outcome: 'ungraded', basis: undefined, sure: false, critical: false }) }));
    const veto = pick() < 0.3 ? [{ task: 'Refund', current: 'Large', candidate: 'Small', status: ['Totals disagree', 'Critical failure', 'On hold'][int(3)], reason: 'Invented reason', veto: pick() < 0.7 }] : [];
    const text = checks.file(list, veto), [own] = checks.decide(checks.parse(text)), said = await g.send(text), at = (await g.status())?.status;
    if (own.status !== 'Recommend' || veto.length) { assert.doesNotMatch(said.text, /promote/, 'run ' + run); assert.notEqual(at, 'Recommend', 'run ' + run); seen.no++; }
    else { assert.equal(at, 'Recommend', 'run ' + run); seen.yes++; }
  }
  assert.ok(seen.yes > 8 && seen.no > 20, JSON.stringify(seen));
});

test('after a proven failure only the newer part goes out, and earlier candidates still count', async t => {
  const g = await gateway(t), early = [...many(60, { date: day(1) }), ...many(40, { date: day(1), outcome: 'fail' })];
  await g.send(checks.file(early));
  assert.match((await g.status()).status, /Below quality target|More samples needed/);
  assert.equal((await g.status()).after, day(20));
  // The gateway's day is the 20th, so newer checks have a later one.
  g.later(1);
  const fresh = many(200, { date: day(21) }), said = await g.send(checks.file([...early, ...fresh]));
  assert.match(said.text, /only checks from after .* count/);
  assert.match(said.text, /200 of 200 good\. Recommend/);
  assert.equal((await g.status()).after, day(20), 'old bad answers do not renew the reset');
  // Forty earlier candidates make every new yes harder, also when their checks are older.
  const tested = { type: 'candidates', v: 1, task: 'Refund', current: 'Large', tested: Array.from({ length: 40 }, (_, i) => ({ candidate: 'Old ' + i, since: day(0) })) };
  const { evidence } = require('../judge/run'), whole = evidence(checks.decide([tested, ...early, ...fresh]))[0].compared;
  assert.ok(whole > 10);
  const h = await gateway(t);
  await h.send(checks.file([tested, ...early]));
  h.later(1);
  await h.send(checks.file([tested, ...early, ...many(60, { date: day(21) })]));
  assert.notEqual((await h.status()).status, 'Recommend');
});

// Brings the gateway to the state after an automatic way back, with the reset on the 20th.
async function reset(g, list) { await g.send(checks.file(list)); assert.equal((await g.status()).after, day(20)); g.later(1); }
const failed = () => [...many(20, { date: day(1) }), ...many(80, { date: day(1), outcome: 'fail' })];
test('1b. after a reset, a no from the usage file still goes out, whatever the dates', async t => {
  for (const [tail, status] of [['100,99,1', /Critical failure/], ['300,200,0', /On hold/]]) {
    const g = await gateway(t);
    await reset(g, failed());
    const said = await g.send(page(row(tail)).file);
    assert.match((await g.status()).status, status, said.text);
    if (/Critical/.test(status)) {
      await g.send(checks.file(many(200, { date: day(21) })));
      assert.equal((await g.status()).status, 'Critical failure', 'a block stays');
    }
  }
});
test('2b. after a reset, a language that fails still stops the newer part', async t => {
  const g = await gateway(t), pair = (i, date, text, ok) => ({ id: 'y' + i, date, employee: 'P', team: 'S', task: 'Refund', currentModel: 'Large', candidateModel: 'Small', messages: [{ role: 'user', content: text + ' ' + String.fromCharCode(97 + i % 26) + String.fromCharCode(97 + Math.floor(i / 26)) }],
    current: { text: 'a' + i, costMicros: 1000 }, candidate: { text: 'b' + i, costMicros: 100 }, ok });
  const old = Array.from({ length: 100 }, (_, i) => pair(i, day(1), 'Where is my refund', i < 20)), fresh = [...Array.from({ length: 300 }, (_, i) => pair(100 + i, day(21), 'Where is my refund', true)), ...Array.from({ length: 20 }, (_, i) => pair(400 + i, day(21), 'मेरा पैसा कहाँ है', i < 8))];
  const text = list => judge.checksFile(list.map(({ ok, ...one }) => one), list.map(one => ({ id: one.id, hash: judge.answerHash(one), choice: one.ok ? 'same' : 'current', critical: false })));
  await g.send(text(old));
  g.later(1);
  const said = await g.send(text([...old, ...fresh]));
  assert.doesNotMatch(said.text, /promote/);
  assert.notEqual((await g.status()).status, 'Recommend', said.text);
});

test('3. a corrected file lifts the hold that it caused', async t => {
  const g = await gateway(t), text = checks.file(many(100)), old = text.trim().split('\n').map(line => JSON.parse(line)).filter(line => line.type !== 'decision').map(({ decisions, ...line }) => JSON.stringify(line)).join('\n') + '\n';
  assert.match((await g.send(old)).text, /names no decision.*Nothing was sent/);
  assert.match((await g.send(text)).text, /Recommend[\s\S]*promote/);
  // The usage file was wrong and is corrected. The answers are the same.
  const h = await gateway(t);
  assert.match((await h.send(page(row('300,200,0')).file)).text, /On hold/);
  assert.match((await h.send(page(row('0,0,0')).file)).text, /Recommend[\s\S]*promote/);
});
test('4. unread answers end no switch, whatever else is open', async t => {
  const unread = (n, more) => many(n, { outcome: 'ungraded', basis: undefined, sure: false, date: day(1), ...more });
  for (const [name, more, part] of [['a small saving', { candidateCostMicros: 700 }], ['no prices', { costMicros: null, candidateCostMicros: null }], ['a judge that nobody checked', {}, { basis: 'judge', sure: false, grade: 'pass', grader: 'a'.repeat(16) }]]) {
    const g = await gateway(t);
    await g.send(checks.file(many(100)));
    assert.equal((await g.call('/api/promote', { task: 'Refund', current: 'Large', candidate: 'Small' })).share, 0.1);
    const said = await g.send(checks.file([...many(100, { ...more, ...part }), ...unread(60, more)]));
    assert.match(said.text, /60 answers have no result yet/, name);
    assert.equal((await g.call('/api/status')).routes.length, 1, name);
  }
});
test('5. in joined files the strictest decision counts, in any order', async t => {
  const list = many(100), yes = checks.file(list), wait = checks.file(list, [{ task: 'Refund', current: 'Large', candidate: 'Small', status: 'On hold', reason: 'Read on.' }]);
  for (const text of [yes + wait, wait + yes]) {
    const g = await gateway(t), said = await g.send(text);
    assert.doesNotMatch(said.text, /promote/);
    assert.notEqual((await g.status()).status, 'Recommend');
  }
});
test('after a reset, for any newer part, a veto is never lost', async t => {
  const pick = random(23), int = n => Math.floor(pick() * n), seen = { yes: 0, no: 0 };
  for (let run = 0; run < 60; run++) {
    const g = await gateway(t);
    await reset(g, failed());
    const veto = pick() < 0.5 ? [{ task: 'Refund', current: 'Large', candidate: 'Small', status: ['Totals disagree', 'Critical failure', 'Below quality target'][int(3)], reason: 'Invented reason', veto: true }] : [], fresh = pick() < 0.8 ? many(150 + int(200), { date: day(21) }) : [];
    const said = await g.send(checks.file([...failed(), ...fresh], veto)), at = (await g.status()).status;
    if (veto.length || !fresh.length) { assert.notEqual(at, 'Recommend', 'run ' + run); assert.doesNotMatch(said.text, /promote/); seen.no++; }
    else { assert.equal(at, 'Recommend', 'run ' + run + said.text); seen.yes++; }
  }
  assert.ok(seen.yes > 10 && seen.no > 20, JSON.stringify(seen));
});
