'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { decisions } = require('../test/checked');
const { evidence } = require('../judge/run');
const judge = require('../src/judge');
const replay = require('../replay/run');
const engine = require('../src/engine');
const policy = require('../src/policy');

const list = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const lines = items => items.map(item => JSON.stringify(item)).join('\n') + '\n';
const pair = (i, extra = {}) => ({ id: 'p' + i, date: '2026-12-01', task: 'Reply', employee: 'A', team: 'T', currentModel: 'large', candidateModel: 'small',
  messages: [{ role: 'user', content: 'Question ' + String.fromCodePoint(0x4e00 + i) }],
  current: { text: 'Yes', costMicros: 100 }, candidate: { text: 'Yes', costMicros: 5 }, ...extra });
const row = (checked, passed, extra = {}) => ({ task: 'Reply', employee: 'A', team: 'T', current: 'large', candidate: 'small',
  requests: checked, cost: 1000, candidateCost: 50, checked, passed, critical: 0, ...extra });

async function command(t, pairs, ...options) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'judge-')), sent = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'GET') return res.end('{}');
    sent.push(JSON.parse(body));
    res.end('{"status":"More samples needed"}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  fs.writeFileSync(path.join(dir, 'pairs'), lines(pairs));
  fs.writeFileSync(path.join(dir, 'labels'), '');
  const args = [path.join(__dirname, '../judge/run.js'), '--url', url, '--model', 'grader', '--pairs', 'pairs', '--out', 'graded',
    '--gateway', url, '--labels', 'labels', '--csv', 'usage', ...options];
  const result = await promisify(execFile)(process.execPath, args, { cwd: dir, env: { INFERMIZER_ADMIN_TOKEN: 'test' } }).catch(error => error);
  return { ...result, sent, csv: fs.existsSync(path.join(dir, 'usage')) };
}

test('a stopped judge run exports nothing even with finished pairs', async t => {
  const result = await command(t, [pair(1), pair(2, { candidate: { text: 'Maybe', costMicros: 5 } })],
    '--parallel', '1', '--price', '1,1', '--max-usd', '0');
  assert.match(result.stdout, /1 of 2 pairs finished/);
  assert.match(result.stderr, /spending limit/);
  assert.equal(result.code, 1);
  assert.equal(result.csv, false);
  assert.deepEqual(result.sent, []);
});

test('a failing script stands for the whole task at the gateway', async t => {
  const bad = list(30, i => pair(1000 + i, { messages: [{ role: 'user', content: 'उत्तर ' + String.fromCharCode(0x915 + i) }],
    candidate: { error: 'timeout', costMicros: null } }));
  const { sent, stderr } = await command(t, [...list(1000, i => pair(i)), ...bad]);
  assert.equal(stderr, '');
  assert.deepEqual(sent.map(item => [item.checked, item.passed]), [[30, 0]]);
});

test('a failing person does not erase critical failures elsewhere', () => {
  const [item] = evidence(decisions([row(1000, 996, { critical: 4 }), row(50, 10, { employee: 'B' })]));
  assert.equal(item.critical, 4);
  assert.ok(item.passed + item.critical <= item.checked);
});

test('compared reaches the gateway after choosing a candidate', async t => {
  const { sent, stderr } = await command(t, [pair(1), pair(2, { candidateModel: 'other' })], '--candidate', 'small');
  assert.equal(stderr, '');
  assert.deepEqual(sent.map(item => item.compared), [2]);
});

function report(pairs) {
  const log = [];
  replay.report(pairs, [{ record: { task: 'Reply', model: 'large' } }], [{ name: 'small' }], engine.policy, line => log.push(line));
  return log.join('\n');
}

test('ungraded answers count as not passed in replay', () => {
  const log = report(list(100, i => pair(i, i < 60 ? {} : { candidate: { text: 'Maybe', costMicros: 5 } })));
  assert.match(log, /60 of 100 passed/);
  assert.doesNotMatch(log, /Recommend/);
});

test('partly known costs cannot support replay savings', () => {
  const log = report(list(60, i => pair(i, i ? {} : { candidate: { text: 'Yes', costMicros: null } })));
  assert.match(log, /Cost unknown/);
  assert.doesNotMatch(log, /Recommend/);
});

test('unsorted rows use the earliest check of each candidate', () => {
  const rows = [row(20, 20, { date: '2026-12-03' }), row(45, 45, { date: '2026-12-02', candidate: 'other' }), row(25, 25, { date: '2026-12-01' })];
  const other = engine.analyze(rows).workloads.find(item => item.candidate === 'other');
  assert.equal(other.place, 2);
  assert.equal(other.status, 'More samples needed');
});

test('near copies count once in the support shown on the judge page', () => {
  const pairs = list(60, i => pair(i, { messages: [{ role: 'user', content: 'Order ' + i }] }));
  assert.equal(judge.support(pairs, [])[0].low, judge.support(pairs.slice(0, 1), [])[0].low);
  assert.equal(judge.support(pairs, [])[0].proven, true);
});

test('advice for more checks includes the comparison penalty', () => {
  for (const extra of [{ compared: 5 }, { compared: 2, penalty: 15 }]) {
    const item = row(40, 40, extra), { needed } = policy.evidence(item);
    assert.ok(needed > 0);
    const status = more => engine.verdict(row(40 + more, 40 + more, extra));
    assert.equal(status(needed - 1), 'More samples needed');
    assert.equal(status(needed), 'Recommend');
  }
});

test('exact matches keep long JSON numbers apart in answers and tool arguments', () => {
  const { decide } = require('../src/compare');
  for (const answer of [text => ({ text }), text => ({ tools: [{ name: 'lookup', arguments: text }] })]) {
    const result = (a, b) => decide({ current: answer('{"id":' + a + '}'), candidate: answer('{"id":' + b + '}') }).outcome;
    assert.equal(result('1', '1.0'), 'pass');
    assert.equal(result('12345678901234567', '12345678901234567'), 'pass');
    assert.notEqual(result('1.00000000000000001', '1'), 'pass');
    assert.notEqual(result('12345678901234567', '12345678901234568'), 'pass');
  }
});

test('a grade or label cannot pass empty answers and tool calls still count', () => {
  const { decide } = require('../src/compare');
  const empty = pair(1, { current: { text: '' }, candidate: { text: ' ' }, review: { current: 8, candidate: 8, decision: 'pass' } });
  assert.equal(judge.needsJudge(empty), false);
  assert.notEqual(decide(empty).outcome, 'pass');
  assert.equal(decide({ ...empty, review: { critical: true } }).outcome, 'fail');
  const call = { tools: [{ name: 'read', arguments: '{}' }] };
  assert.equal(decide({ current: call, candidate: call }).outcome, 'pass');
});

test('replay pools one person across days but needs known failures to prove a miss', () => {
  const answers = candidate => list(50, i => pair(i, { date: '2026-12-' + (10 + i % 20), employee: 'B', ...(i >= 10 && { candidate }) }));
  assert.match(report(answers({ error: 'timeout', costMicros: null })), /Below quality target for one person/);
  assert.doesNotMatch(report(answers({ text: 'Maybe', costMicros: 5 })), /Below quality target/);
});

test('overlapping check files keep failures, measured costs, dates and comparison counts once', () => {
  const { addChecks } = require('../src/usage');
  const usage = [row(0, 0, { date: '2026-11-01', requests: 500 })];
  const first = row(60, 60, { date: '2026-12-02' }), second = row(200, 20, { date: '2026-12-03', candidateCost: 600 });
  const once = addChecks(usage, [first]).rows, twice = addChecks(once, [first, second]).rows;
  assert.deepEqual(addChecks(twice, [second, first]).rows, twice);
  assert.deepEqual([twice[0].checked, twice[0].passed, twice[0].candidateCost], [260, 80, 325]);
  assert.equal(require('../src/drift').detect(twice).recent.from, second.date);
  const bad = { ...first, passed: 10, compared: 8, critical: 3 };
  const changed = addChecks(once, [bad]);
  assert.ok(changed.revised);
  const [item] = engine.analyze(addChecks(changed.rows, [first]).rows).workloads;
  assert.deepEqual([item.checked, item.passed, item.critical, item.compared], [60, 10, 3, 8]);
  assert.equal(once[0].passed, 60);
});

test('gateway delivery reports every failure after trying all tasks', async () => {
  const { sendEvidence } = require('../judge/run');
  const sent = [];
  const transport = async (_, { body }) => {
    const { task } = JSON.parse(body);
    sent.push(task);
    if (task === 'Offline') throw Error('private');
    if (task === 'Old') return new Response('private', { status: 400 });
    return Response.json({ status: task === 'Broken' ? 'private' : 'Critical failure' });
  };
  const tasks = ['Old', 'Offline', 'Broken', 'Last'];
  await assert.rejects(sendEvidence('http://localhost', 'test', tasks.map(task => row(1, 0, { task, critical: 1 })), transport),
    error => /Old.*400[^]*Offline[^]*Broken/.test(error.message) && !/private/.test(error.message));
  assert.deepEqual(sent, tasks);
});

test('a failing person cannot truncate a larger critical count', () => {
  const [item] = evidence(decisions([row(1000, 950, { critical: 50 }), row(25, 0, { employee: 'B' })]));
  assert.equal(item.critical, 50);
  assert.ok(item.checked >= item.passed + item.critical);
});

test('the judge selects versions by date before audit and keeps the largest comparison count', () => {
  const version = (i, date, version) => pair(i, { date, candidate: { ...pair(i).candidate, version } });
  const pairs = [version(1, '2026-12-10', 'z'), version(2, '2026-12-10', 'a'), version(3, '2026-12-02', 'z'),
    pair(4, { compared: 5 }), pair(5, { candidate: { error: 'timeout' } })];
  const notes = [], current = judge.currentPairs(pairs, 'small', note => notes.push(note));
  assert.deepEqual(current.map(p => p.id), ['p2', 'p4', 'p5']);
  assert.match(notes.join(' '), /2 answers from older/);
  const [item] = evidence(judge.assess(pairs).decisions);
  // Five were compared, and this version started after another one. The gateway gets the larger number of both rules.
  assert.equal(current[1].compared, 5);
  assert.deepEqual([item.checked, item.passed, item.compared], [3, 1, 41]);
});

test('a saved label is bound to both answers, tools, versions and the request', () => {
  const input = pair(1), label = { id: input.id, choice: 'same', hash: judge.answerHash(input) };
  const saved = judge.parseLabels(lines([label]));
  assert.equal(judge.matchingLabels([input], saved).length, 1);
  for (const change of [{ text: 'No' }, { tools: [{ name: 'charge', arguments: '{}' }] }, { version: 'new' }]) {
    for (const side of ['candidate', 'current']) {
      const changed = { ...input, [side]: { ...input[side], ...change } };
      assert.equal(judge.matchingLabels([changed], saved).length, 0);
      assert.equal(judge.applyLabels([changed], saved)[0].review, undefined);
    }
  }
  assert.equal(judge.matchingLabels([{ ...input, messages: [] }], saved).length, 0);
  assert.equal(judge.matchingLabels([input], [{ ...label, rubric: 'other' }]).length, 0);
  assert.throws(() => judge.parseLabels(lines([{ ...label, hash: '' }])), /hash/);
});

test('unconfirmed old labels cannot qualify a judge and a confirmed critical label alone can leave it', () => {
  const pairs = require('../src/judge-sample').pairs().filter(p => p.task === 'Meeting notes');
  const old = pairs.map(({ id }) => ({ id, choice: 'same' }));
  assert.equal(judge.matchingLabels(pairs, old).length, 0);
  assert.deepEqual(judge.exportRows(pairs, old), []);
  const imported = judge.parseLabels(lines(old));
  assert.equal(judge.audit(pairs, imported).people.labels, 0);
  assert.equal(judge.applyLabels(pairs, imported)[0].review.decision, undefined);
  assert.deepEqual(judge.exportRows(pairs, imported), []);
  const confirmed = old.map((label, i) => ({ ...label, hash: judge.answerHash(pairs[i]) }));
  assert.equal(judge.exportRows(pairs, confirmed)[0].passed, 40);
  const [critical] = judge.exportRows(pairs, [{ ...confirmed[0], critical: true }]);
  assert.deepEqual([critical.checked, critical.passed, critical.critical], [1, 0, 1]);
  const changed = pairs.map(p => ({ ...p, candidate: { ...p.candidate, text: 'Refused' } }));
  assert.deepEqual(judge.exportRows(changed, confirmed), []);
});

test('the page asks before binding old labels and warns when a replay changes the answer', async () => {
  const vm = require('node:vm');
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8'), html = read('judge.html');
  const element = () => ({ children: [], events: {}, addEventListener(name, fn) { this.events[name] = fn; },
    querySelectorAll() { return []; }, replaceChildren() {}, append() {}, setAttribute() {}, click() {} });
  const elements = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, element()]));
  const get = id => elements.get(id), saved = [];
  const context = vm.createContext({ addEventListener() {}, document: { getElementById: get, createElement: element }, crypto, TextEncoder, Blob,
    URL: { createObjectURL(blob) { saved.push(blob); } }, setTimeout() {} });
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  const open = (...items) => get('files').events.change({ target: { files: items.map(item => ({ text: async () => JSON.stringify(item) })) } });
  const [item] = require('../src/judge-sample').pairs();
  await open(item, { id: item.id, choice: 'same' });
  assert.match(get('legacy').textContent, /no answer hash/);
  assert.match(get('saveLabels').textContent, /Confirm/);
  assert.match(get('saveUsage').textContent, /Confirm/);
  get('saveLabels').events.click();
  const label = JSON.parse(await saved[0].text());
  assert.equal(label.hash, judge.answerHash(item));
  const other = { ...item, current: { ...item.current, text: 'New reference' } };
  await open(other, label);
  assert.match(get('source').textContent, /Ignored 1/);
  assert.equal(get('bar').value, 0);
  get('choices').events.click({ target: { dataset: { choice: 'same' } } });
  get('saveLabels').events.click();
  assert.equal(JSON.parse(await saved[1].text()).hash, judge.answerHash(other));
});

test('the judge understands why the gateway does not count a result', async () => {
  const { sendEvidence } = require('../judge/run');
  const reasons = ['Price expired', 'Evidence expired', 'Evidence is dated in the future', 'Model changed. Send new checks. These counts equal the old ones, so they may be the same checks', 'Answers got worse. Send new checks'];
  for (const status of reasons) await sendEvidence('http://localhost', 'test', [row(1, 1)], async () => Response.json({ status }));
});
