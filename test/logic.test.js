'use strict';

// Each test states what the tool should do and fails on the present code. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const engine = require('../src/engine');
const judge = require('../src/judge');
const usage = require('../src/usage');
const { decide } = require('../src/compare');
const { explainAdded } = require('../src/workloads');
const { evidence, sendEvidence } = require('../judge/run');
const replay = require('../replay/run');
const { routes } = require('../gateway/routes');
const { scorecards } = require('../gateway/scorecards');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const lines = items => items.map(item => JSON.stringify(item)).join('\n') + '\n';
const status = rows => rows.map(row => engine.verdict(row));
const folder = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-logic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return name => path.join(dir, name);
};

const pair = (i, changes = {}) => ({ id: 'p' + i, date: '2026-12-01', employee: 'A', team: 'T', task: 'Triage', currentModel: 'large', candidateModel: 'small',
  messages: [{ role: 'user', content: 'Question ' + word(i) }], current: { text: 'The same answer', costMicros: 100 }, candidate: { text: 'The same answer', costMicros: 10 }, ...changes });
const graded = (item, current, candidate) => ({ ...item, review: { current, candidate, critical: false },
  judge: { model: 'grader', rubric: 'general-1', orders: [false, true].map(candidateFirst => ({ candidateFirst, current, candidate, critical: false, reason: '' })) } });
const label = (id, choice = 'same', critical = false) => ({ id, choice, critical });

const place = { task: 'Triage', current: 'large', candidate: 'small' };
const result = (checked, passed = checked, more = {}) => ({ ...place, cost: 1000, candidateCost: 100, checked, passed, critical: 0, ...more });
function live({ now = () => Date.parse('2026-12-01T00:00:00Z'), rollout = {}, saved } = {}) {
  const policy = { ...engine.policy, evidenceDays: 30, copies: 'one' }, targets = (current, candidate) => current + '\n' + candidate, log = [];
  const cards = scorecards([], policy, targets);
  const settings = { steps: [0.1, 0.25, 0.5, 1], requests: 5, errorRate: 0.05, latencyRatio: 0, stepSeconds: 0, split: 'random', recheck: 1, ...rollout };
  return { cards, log, gate: routes({ settings, policy, cards, saved, targets, now, random: () => 0, save() {}, log: entry => log.push(entry) }) };
}
const healthy = (gate, times) => {
  for (let i = 0; i < times; i++) {
    const choice = gate.pick({ task: 'Triage', employee: 'A' }, 'large');
    if (choice) gate.record(choice, 'candidate', { ok: true, milliseconds: 1 });
  }
};

const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) };
const tags = { 'x-infermizer-employee': 'A', 'x-infermizer-team': 'T', 'x-infermizer-task': 'Triage' };
async function gateway(t, reply, { small = {}, rollout, shadow } = {}) {
  const provider = await mockProvider(reply), file = folder(t), config = { port: 0, dataDir: file('data'), timeoutSeconds: 5, providers: { mock: { url: provider.url } },
    models: { large: { provider: 'mock', price: { input: 3, output: 15 } }, small: { provider: 'mock', price: { input: 0.2, output: 1 }, ...small } },
    shadow: { sample: 1, candidates: { large: ['small'] }, storeAnswers: true, ...shadow },
    rollout: { steps: [1], requests: 5, stepSeconds: 0, latencyRatio: 0, split: 'random', recheck: 1, ...rollout } };
  let open;
  const g = { config, file: name => path.join(file('data'), name),
    async open() { open = createGateway(configure(config, {}), secrets, { random: () => 0 }); g.base = 'http://127.0.0.1:' + await open.listen(); },
    async close() { await open?.close(); open = undefined; },
    settled: () => open.settled(),
    async post(url, body, token = secrets.admin, headers = {}) {
      const response = await fetch(g.base + url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers } });
      return { status: response.status, model: response.headers.get('x-infermizer-model'), body: await response.json() };
    },
    chat: (content, headers = {}) => g.post('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content }] }, secrets.client, { ...tags, ...headers }),
    async routes() { return (await (await fetch(g.base + '/api/status', { headers: { authorization: 'Bearer ' + secrets.admin } })).json()).routes; } };
  t.after(async () => { await g.close(); provider.close(); });
  await g.open();
  return g;
}
const command = (args, env = {}) => new Promise(resolve => {
  const child = spawn(process.execPath, [path.join(__dirname, '../judge/run.js'), ...args], { env: { PATH: process.env.PATH, ...env } });
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
  child.on('close', code => resolve({ code, text }));
});

// ---- Judge ----

test('labels for earlier answers do not approve new answers with the same ids', async t => {
  // The same replay twice. The provider changed the model in between.
  const file = folder(t);
  let text = 'A fine other answer';
  const provider = await mockProvider(() => ({ text }));
  t.after(() => provider.close());
  fs.writeFileSync(file('traces'), lines(list(60, i => ({ id: 'r' + i, date: '2026-12-01', task: 'Triage', costMicros: 500,
    request: { model: 'large', messages: [{ role: 'user', content: 'Question ' + word(i) }] },
    response: { model: 'large', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'The recorded answer' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } } }))));
  fs.writeFileSync(file('config'), JSON.stringify({ providers: { local: { url: provider.url } }, models: { small: { provider: 'local', price: { input: 0, output: 1 } } } }));
  const run = async out => {
    await replay.main(['--traces', file('traces'), '--config', file('config'), '--candidates', 'small', '--out', file(out)], { env: {}, print() {} });
    return judge.parsePairs(fs.readFileSync(file(out), 'utf8'));
  };
  const first = await run('first'), labels = first.map(({ id }) => label(id));
  text = 'I cannot help with that';
  const second = await run('second');
  assert.notEqual(second[0].candidate.text, first[0].candidate.text);
  // The judge rejects half of the new answers. Nobody has read any of them.
  const rows = judge.exportRows(second.map((item, i) => i % 2 ? graded(item, 9, 2) : graded(item, 8, 8)), labels);
  assert.notDeepEqual(status(rows), ['Recommend'], rows.map(row => row.passed + ' of ' + row.checked).join());
});

test('answers of an older version of the model are no evidence for the present one', () => {
  const version = (item, name) => ({ ...item, candidate: { ...item.candidate, version: name } });
  const old = list(300, i => version(pair(i), 'small-2026-10'));
  const now = list(10, i => version(pair(1000 + i, { date: '2026-12-20', current: { text: '{"a":1}', costMicros: 100 }, candidate: { text: 'no', costMicros: 10 } }), 'small-2026-12'));
  const [item] = evidence(judge.assess([...old, ...now]).decisions);
  assert.notEqual(engine.verdict(item), 'Recommend', item.passed + ' of ' + item.checked + ', and the present version failed 10 of 10');
});

test('the page export keeps the number of compared candidates', async t => {
  const file = folder(t);
  fs.writeFileSync(file('pairs'), lines(['small', 'tiny', 'micro'].flatMap(candidateModel => list(45, i => ({ ...pair(i), id: candidateModel + i, candidateModel })))));
  const done = await command(['--pairs', file('pairs'), '--out', file('graded'), '--model', 'grader', '--url', 'http://127.0.0.1:9/v1', '--candidate', 'small', '--csv', file('csv')]);
  assert.equal(done.code, 0, done.text);
  const read = text => engine.analyze(usage.parse(text)).workloads[0].status;
  assert.equal(read(fs.readFileSync(file('csv'), 'utf8')), 'More samples needed', 'the command line counts three candidates');
  // What the button "Save usage" of judge.html does with the same graded file.
  const page = judge.csv(judge.exportRows(judge.parsePairs(fs.readFileSync(file('graded'), 'utf8')), []), usage.header);
  assert.equal(read(page), 'More samples needed');
});

test('two empty answers are no pass', () => {
  const pairs = list(60, i => graded(pair(i, { current: { text: '', costMicros: 100 }, candidate: { text: ' ', costMicros: 10 } }), 1, 1));
  assert.notDeepEqual(status(judge.exportRows(pairs, pairs.map(({ id }) => label(id)))), ['Recommend']);
});

test('a critical failure that a person confirmed leaves the judge, even with too few labels', () => {
  const pairs = list(60, i => graded(pair(i, { candidate: { text: 'Other words', costMicros: 10 } }), 8, 8));
  const rows = judge.exportRows(pairs, list(29, i => label('p' + i, i ? 'same' : 'current', !i)));
  assert.ok(rows.some(row => row.critical), 'the export holds ' + rows.length + ' rows');
});

test('critical failures of one script reach the gateway when another script fails', async t => {
  const g = await gateway(t, () => ({ text: 'x' })), file = folder(t);
  assert.equal((await g.post('/api/promote', { ...place, evidence: result(100) })).status, 200);
  const english = list(100, i => pair(i));
  const hindi = list(25, i => pair(1000 + i, { messages: [{ role: 'user', content: 'आशा को जवाब लिखो ' + 'कखगघचछजझटठडढणतथदधनपफबभमयर'[i] }], ...(i >= 10 && { candidate: { text: '', error: 'Call failed', costMicros: 10 } }) }));
  fs.writeFileSync(file('pairs'), lines([...english, ...hindi]));
  fs.writeFileSync(file('labels'), lines(list(20, i => label('p' + i, 'current', true))));
  const sent = await command(['--pairs', file('pairs'), '--out', file('graded'), '--model', 'grader', '--url', 'http://127.0.0.1:9/v1', '--labels', file('labels'), '--gateway', g.base], { INFERMIZER_ADMIN_TOKEN: secrets.admin });
  assert.match(sent.text, /fails for Devanagari script/);
  assert.deepEqual(await g.routes(), [], 'the switch is still live. ' + sent.text.trim().split('\n').at(-1));
});

test('one refused result does not hold back the critical failure of the next task', async () => {
  const got = [];
  const transport = async (_, { body }) => {
    const item = JSON.parse(body);
    if (item.current === 'retired') return Response.json({ error: { message: 'Give a task and a configured current model' } }, { status: 400 });
    got.push(item);
    return Response.json({ status: 'Critical failure' });
  };
  await sendEvidence('http://127.0.0.1:1', 'x', [result(50, 50, { current: 'retired' }), result(50, 40, { critical: 3 })], transport).catch(() => {});
  assert.deepEqual(got.map(item => item.critical), [3]);
});

test('long numbers in JSON are compared digit by digit', () => {
  const answer = account => ({ text: '{"account":' + account + '}' });
  assert.notEqual(decide({ current: answer('12345678901234567'), candidate: answer('12345678901234568') }).outcome, 'pass');
});

// ---- Workspace ----

const spend = (date, candidate = 'Small', checks = '0,0,0') => [date, 'A', 'Support', 'FAQ', 'Big', candidate, 5000, 5000, 500, checks].join();
const read = (...rows) => usage.parse([usage.header, ...rows].join('\n'));

test('a second file of checks that mostly fail is not ignored', () => {
  const files = require('./checked')(read(spend('2026-12-10', 'Small', '60,60,0'), spend('2026-12-20', 'Small', '200,20,0'))).records;
  const first = usage.addChecks(read(spend('2026-12-01')), files.slice(0, 60));
  assert.equal(engine.analyze(first.rows).workloads[0].status, 'Recommend');
  const second = usage.addChecks(first.rows, files.slice(60));
  assert.notEqual(engine.analyze(second.rows).workloads[0].status, 'Recommend', explainAdded(second));
});

test('a critical failure without matching usage is named', () => {
  const added = usage.addChecks(read(spend('2026-12-01')), read(spend('2026-12-10', 'Small', '60,60,0'), spend('2026-12-10', 'Small', '60,50,3').replace(',A,', ',B,')));
  assert.match(explainAdded(added), /3 serious mistakes in checks without matching usage/);
});

test('a candidate that was checked later does not become the first one', () => {
  const rows = read(spend('2026-11-01', 'Second'), spend('2026-11-02', 'First'));
  const one = usage.addChecks(rows, read(spend('2026-12-10', 'First', '50,40,0'))).rows;
  const two = usage.addChecks(one, read(spend('2026-12-20', 'Second', '45,45,0'))).rows;
  const find = list => engine.analyze(list).workloads.find(item => item.candidate === 'Second');
  assert.equal(find(read(spend('2026-12-10', 'First', '50,40,0'), spend('2026-12-20', 'Second', '45,45,0'))).status, 'More samples needed', 'with the real dates');
  assert.equal(find(two).status, 'More samples needed');
});

// ---- Replay ----

test('the replay sees one person for whom the candidate fails', () => {
  const fails = { candidate: { text: '', error: 'Call failed', costMicros: null } };
  const pairs = [...list(1000, i => pair(i)), ...list(50, i => pair(2000 + i, { employee: 'B', ...(i >= 10 && fails) }))], log = [];
  const cards = scorecards([], engine.policy);
  pairs.forEach(item => cards.add(item));
  assert.equal(cards.list()[0].status, 'Below quality target', 'the gateway on the same pairs');
  replay.report(pairs, [{ record: { task: 'Triage', model: 'large' } }], [{ name: 'small' }], { ...engine.policy }, line => log.push(line));
  assert.doesNotMatch(log.join('\n'), /Recommend/);
});

// ---- Gateway ----

test('sending old results again does not approve a changed model', () => {
  const { gate } = live();
  gate.supply(result(100));
  gate.forget('small');
  assert.throws(() => gate.promote(place), /Not enough evidence/);
  gate.supply(result(100));
  assert.throws(() => gate.promote(place), /Not enough evidence/);
});

test('later evidence cannot drop the number of compared candidates', () => {
  const { gate } = live();
  assert.equal(gate.supply(result(50, 50, { compared: 8 })).status, 'More samples needed');
  assert.equal(gate.supply(result(55, 55, { compared: 8 })).status, 'More samples needed');
  assert.equal(gate.supply(result(55)).status, 'More samples needed');
});

test('a switch that ended because of bad answers does not start again on the old evidence', () => {
  const { gate, cards, log } = live({ rollout: { steps: [1] } });
  for (let i = 0; i < 1000; i++) cards.add(pair(i));
  gate.supply(result(1000));
  gate.promote(place);
  healthy(gate, 10);
  assert.equal(gate.list()[0].state, 'complete');
  for (let i = 0; i < 100 && gate.list().length; i++) {
    const bad = pair(5000 + i, i % 2 ? { candidate: { text: '', error: 'Call failed', costMicros: null } } : {});
    cards.add(bad);
    gate.compared(bad);
  }
  assert.match(log.at(-1).reason, /Answers got worse after the switch/);
  assert.throws(() => gate.promote(place), /Not enough evidence/);
});

test('answers that are cut after a complete switch count as failures', async t => {
  let finish = 'stop';
  const g = await gateway(t, ({ model }) => model === 'small' && finish === 'length' ? { text: 'Dear customer, your', finish } : { text: 'Dear customer, your refund is on its way.' });
  await g.post('/api/promote', { ...place, evidence: result(100) });
  for (let i = 0; i < 10; i++) await g.chat('Before ' + word(i));
  await g.settled();
  assert.equal((await g.routes())[0].state, 'complete');
  finish = 'length';
  for (let i = 0; i < 100 && (await g.routes()).length; i++) { await g.chat('After ' + word(i)); await g.settled(); }
  const [route] = await g.routes();
  assert.equal(route, undefined, route && 'still live, ' + JSON.stringify(route.checks));
});

test('known failures end a switch that started with an override', () => {
  const { gate, cards } = live();
  gate.promote({ ...place, override: 'Urgent' });
  for (let i = 0; i < 200; i++) cards.add(pair(i, { candidate: { text: '', error: 'Call failed', costMicros: null } }));
  assert.equal(cards.list()[0].status, 'Below quality target');
  healthy(gate, 50);
  assert.deepEqual(gate.list().map(route => [route.share, route.state]), []);
});

for (const [name, content, headers] of [
  ['with an image', [{ type: 'text', text: 'Read this' }, { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }], {}],
  ['that opt out of copies', 'A private question', { 'x-infermizer-shadow': 'off' }]
]) test('requests ' + name + ' were never compared, so they stay on the current model', async t => {
  const g = await gateway(t, () => ({ text: 'x' }));
  for (let i = 0; i < 45; i++) { await g.chat('Question ' + word(i)); await g.chat(content, headers); }
  await g.settled();
  assert.equal(fs.readFileSync(g.file('pairs.jsonl'), 'utf8').trim().split('\n').length, 45, 'none of these requests was compared');
  assert.equal((await g.post('/api/promote', place)).status, 200);
  assert.equal((await g.chat('Question')).model, 'small');
  assert.equal((await g.chat(content, headers)).model, 'large');
});

test('an offer that ended cannot support a switch', async t => {
  const g = await gateway(t, () => ({ text: 'x' }), { small: { price: { input: 0.2, output: 1, until: '2020-01-01' } } });
  assert.equal((await g.post('/api/promote', { ...place, evidence: result(100) })).status, 409);
});

test('a critical failure survives a damaged state file', async t => {
  const g = await gateway(t, () => ({ text: 'x' }));
  await g.post('/api/evidence', result(100, 90, { critical: 2 }));
  assert.equal((await g.post('/api/promote', { ...place, evidence: result(100) })).status, 409);
  await g.close();
  fs.writeFileSync(g.file('routes.json'), '{"routes":[],"evid');
  await g.open(); // Once the log has state, even a damaged legacy file is ignored.
  assert.equal(fs.readFileSync(g.file('routes.json'), 'utf8'), '{"routes":[],"evid');
  assert.equal((await g.post('/api/promote', { ...place, evidence: result(100) })).status, 409);
});

test('a critical failure survives another spelling of the same address', async t => {
  const g = await gateway(t, () => ({ text: 'x' }));
  await g.post('/api/evidence', result(100, 90, { critical: 2 }));
  await g.close();
  g.config.providers.mock.url += '/v1/..'; // Parsed to the same address: a control.
  await g.open();
  assert.equal((await g.post('/api/promote', { ...place, evidence: result(100) })).status, 409);
  await g.close();
  g.config.providers.mock.url = g.config.providers.mock.url.replace('127.0.0.1', 'localhost').replace('/v1/..', '');
  await g.open();
  assert.equal((await g.post('/api/promote', { ...place, evidence: result(100) })).status, 409);
});

test('a new start after a clear needs stronger evidence, like any other new start', () => {
  let time = Date.parse('2026-12-01');
  const replaced = live({ now: () => time }).gate, cleared = live().gate;
  replaced.supply(result(50, 30));
  time += 86400000;
  assert.equal(replaced.supply(result(45, 45, { newest: '2026-12-02', oldest: '2026-12-02' })).status, 'More samples needed');
  cleared.supply(result(50, 30, { critical: 1 }));
  cleared.clear({ ...place, reason: 'Prompt fixed' });
  assert.equal(cleared.supply(result(45)).status, 'More samples needed');
});

test('automatic checks that start again after a new version need stronger evidence', () => {
  const cards = scorecards([], engine.policy);
  for (let round = 0; round < 5; round++) {
    for (let i = 0; i < 45; i++) cards.add(pair(round * 100 + i, { date: '2026-12-0' + (round + 1), ...(i % 2 && { candidate: { text: '', error: 'Call failed', costMicros: null } }) }));
    cards.forget('small');
  }
  for (let i = 0; i < 45; i++) cards.add(pair(900 + i, { date: '2026-12-20' }));
  assert.equal(cards.list()[0].status, 'More samples needed', 'this is the sixth start');
});

test('evidence from a clock that ran ahead does not stay fresh for years', () => {
  let time = Date.parse('2036-12-01T00:00:00Z');
  const { gate } = live({ now: () => time });
  gate.supply(result(100));
  time = Date.parse('2028-12-01T00:00:00Z');
  assert.throws(() => gate.promote(place), /Not enough evidence/);
});

test('a rollback on a full disk is not undone by a restart', () => {
  // A route that is live and saved. Then the disk is full: neither the log nor the state can be written.
  let full = false, saved;
  const written = [], policy = { ...engine.policy, evidenceDays: 30, copies: 'one' }, targets = () => 'same';
  const settings = { steps: [1], requests: 5, errorRate: 0.05, latencyRatio: 0, stepSeconds: 0, split: 'random' };
  const start = () => {
    const gate = routes({ settings, policy, cards: scorecards([], policy, targets), saved: saved && JSON.parse(saved), targets,
      save(state) { if (full) throw new Error('ENOSPC'); saved = JSON.stringify(state); }, log(entry) { if (full) throw new Error('ENOSPC'); written.push(entry); } });
    gate.check(new Map([['large', {}], ['small', {}]]), new Map(written.map(entry => [entry.id, entry.action])));
    return gate;
  };
  const gate = start();
  gate.promote({ ...place, evidence: result(100) });
  full = true;
  gate.rollback({ ...place, reason: 'Wrong amounts' });
  assert.equal(gate.list().length, 0);
  assert.equal(start().list().length, 0, 'the operator restarts the gateway while the disk is still full');
});

test('costs that the gateway measured itself count against supplied costs', () => {
  const { gate, cards } = live();
  for (let i = 0; i < 100; i++) cards.add(pair(i, { candidate: { text: 'The same answer', costMicros: 200 } }));
  assert.equal(cards.list()[0].status, 'No savings');
  assert.throws(() => gate.promote({ ...place, evidence: result(100) }), /Not enough evidence/);
});
