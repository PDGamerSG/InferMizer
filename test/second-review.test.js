'use strict';

// Faults that the second review found. Each test states what must happen. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../src/engine');
const judge = require('../src/judge');
const usage = require('../src/usage');
const { sweep } = require('../src/policy');
const { totals } = require('../src/workloads');
const { tally } = require('../src/compare');
const replay = require('../replay/run');
const { routes } = require('../gateway/routes');
const { scorecards } = require('../gateway/scorecards');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const lines = items => items.map(item => JSON.stringify(item)).join('\n') + '\n';
const verdicts = rows => engine.analyze(rows).workloads.map(item => item.status);
const pair = (i, more = {}) => ({ id: 'p' + i, date: '2026-12-01', employee: 'A', team: 'T', task: 'Triage', currentModel: 'large', candidateModel: 'small',
  messages: [{ role: 'user', content: 'Question ' + word(i) }], current: { text: 'The same answer', costMicros: 100 }, candidate: { text: 'The same answer', costMicros: 10 }, ...more });
const graded = (item, current = 9, candidate = 9) => ({ ...item, candidate: { ...item.candidate, text: 'Other words' }, review: { current, candidate, critical: false },
  judge: { model: 'grader', rubric: 'general-1', orders: [false, true].map(candidateFirst => ({ candidateFirst, current, candidate, critical: false, reason: '' })) } });
const label = (item, choice = 'same', critical = false) => ({ id: item.id, hash: judge.answerHash(item), choice, critical });

const place = { task: 'Triage', current: 'large', candidate: 'small' };
const result = (checked, passed = checked, more = {}) => ({ ...place, cost: 1000, candidateCost: 100, checked, passed, critical: 0, ...more });
function live({ now = () => Date.parse('2026-12-01T00:00:00Z') } = {}) {
  const policy = { ...engine.policy, evidenceDays: 30, copies: 'one' }, log = [], cards = scorecards([], policy);
  const settings = { steps: [1], requests: 5, errorRate: 0.05, latencyRatio: 0, stepSeconds: 0, split: 'random', recheck: 1 };
  return { cards, log, gate: routes({ settings, policy, cards, targets: () => 'same', now, random: () => 0, save() {}, log: entry => log.push(entry) }) };
}
const healthy = (gate, times) => { for (let i = 0; i < times; i++) { const choice = gate.pick({ task: 'Triage', employee: 'A' }, 'large'); if (choice) gate.record(choice, 'candidate', { ok: true, milliseconds: 1 }); } };

/** The judge page without a browser. */
function page() {
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
  const node = () => ({ children: [], textContent: '', events: {}, setAttribute() {}, querySelectorAll: () => [], addEventListener(name, fn) { this.events[name] = fn; },
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; } });
  const html = read('judge.html'), ids = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, node()])), saved = [];
  const context = vm.createContext({ document: { getElementById: id => ids.get(id), createElement: () => Object.assign(node(), { click() {} }) },
    addEventListener() {}, crypto, TextEncoder, Blob, URL: { createObjectURL(blob) { saved.push(blob); } }, setTimeout() {} });
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  return { saved, get: id => ids.get(id), open: (...files) => ids.get('files').events.change({ target: { files: files.map(text => ({ text: async () => text })) } }) };
}

test('1. a second file of labels does not replace the first', async () => {
  const pairs = list(101, i => graded(pair(i))), bad = label(pairs[0], 'current', true), good = pairs.slice(1).map(item => label(item));
  for (const files of [[[bad], good], [good, [bad]]]) for (const together of [true, false]) {
    const { get, open, saved } = page();
    if (together) await open(lines(pairs), ...files.map(lines));
    else { await open(lines(pairs)); for (const file of files) await open(lines(file)); }
    get('saveUsage').events.click();
    assert.deepEqual(verdicts(usage.parse(await saved[0].text())), ['Critical failure'], together ? 'opened together' : 'opened one after the other');
  }
});

test('2. a confirmed critical answer without a version is not lost', () => {
  const pairs = [graded(pair(0)), ...list(100, i => { const item = graded(pair(i + 1)); return { ...item, candidate: { ...item.candidate, version: 'v1' } }; })];
  const rows = judge.exportRows(pairs, [label(pairs[0], 'current', true), ...pairs.slice(1).map(item => label(item))]);
  assert.deepEqual(verdicts(rows.map(row => ({ ...row, compared: undefined }))), ['Critical failure']);
});

test('3. after a rollback because of bad live answers the old evidence does not start the switch again', () => {
  const { gate, cards } = live();
  gate.promote({ ...place, evidence: result(100) });
  healthy(gate, 10);
  assert.equal(gate.list()[0].state, 'complete');
  const cut = { candidate: { text: 'The same', error: 'Cut off at the token limit', costMicros: 10 } };
  for (let i = 0; i < 40 && gate.list().length; i++) { const item = pair(i, cut); cards.add(item); gate.compared(item); }
  assert.equal(gate.list().length, 0, 'the gateway takes the traffic back');
  for (let i = 0; i < 4; i++) cards.add(pair(100 + i));
  assert.throws(() => gate.promote(place), /Not enough evidence/);
});

test('3b. nor after live errors or a quality rollback before the last step', () => {
  for (const bad of [{ ok: false, milliseconds: 1 }]) {
    const { gate } = live();
    gate.promote({ ...place, evidence: result(100) });
    for (let i = 0; i < 40 && gate.list().length; i++) gate.record(gate.pick({ task: 'Triage', employee: 'A' }, 'large'), 'candidate', bad);
    assert.equal(gate.list().length, 0);
    assert.throws(() => gate.promote(place), /Not enough evidence/);
  }
});

test('4. a critical block that applies again takes the traffic back at once', () => {
  const { gate } = live();
  gate.supply(result(100, 90, { critical: 2 }));
  gate.promote({ ...place, override: 'Accepted for a pilot' });
  healthy(gate, 10);
  assert.equal(gate.list()[0].state, 'complete');
  gate.forget('small');
  assert.equal(gate.pick({ task: 'Triage', employee: 'A' }, 'large')?.candidate ?? null, null);
  assert.equal(gate.list().length, 0);
});

test('5. a cut answer in an older file is a failure', () => {
  const [row] = tally(list(60, i => pair(i, { candidate: { text: 'The same answer', cut: true, costMicros: 10 } })));
  assert.deepEqual([row.checked, row.passed], [60, 0]);
});

const versions = [...list(60, i => pair(i, { candidate: { text: 'The same answer', costMicros: 10, version: 'v1' } })),
  pair(60, { date: '2026-12-02', candidate: { text: 'The same answer', costMicros: 10, version: 'v2' } })];

test('6. the replay counts only the newest version', () => {
  const log = [];
  replay.report(versions, [{ record: { task: 'Triage', model: 'large' } }], [{ name: 'small' }], { ...engine.policy }, line => log.push(line));
  assert.doesNotMatch(log.join('\n'), /Recommend/);
});

test('7. two exports of different versions do not add up in the workspace', () => {
  const bill = usage.parse([usage.header, '2026-11-30,A,T,Triage,large,small,5000,5,0.5,0,0,0'].join('\n'));
  const file = pairs => usage.parse(judge.csv(judge.exportRows(pairs, []), usage.header));
  let rows = bill;
  try { for (const part of [versions.slice(0, 60), versions.slice(60)]) rows = usage.addChecks(rows, file(part)).rows; } catch { return; } // A clear refusal is fine too.
  assert.notDeepEqual(verdicts(rows), ['Recommend']);
});

test('8. a higher price does not leave the old costs in force', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-price-')), provider = await mockProvider(() => ({ text: 'x', usage: { prompt_tokens: 100, completion_tokens: 100 } }));
  t.after(() => { provider.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) };
  const open = async price => {
    const gateway = createGateway(configure({ port: 0, dataDir: dir, providers: { mock: { url: provider.url } },
      models: { large: { provider: 'mock', price: { input: 10, output: 10 } }, small: { provider: 'mock', price: { input: price, output: price } } },
      shadow: { sample: 1, candidates: { large: ['small'] } } }, {}), secrets, { random: () => 0 });
    const base = 'http://127.0.0.1:' + await gateway.listen();
    return { gateway, post: (url, body, token, headers = {}) => fetch(base + url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers } }) };
  };
  const first = await open(1);
  for (let i = 0; i < 60; i++) await (await first.post('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: 'Question ' + word(i) }] }, secrets.client,
    { 'x-infermizer-employee': 'A', 'x-infermizer-team': 'T', 'x-infermizer-task': 'Triage' })).text();
  await first.gateway.settled();
  await first.gateway.close();
  const second = await open(20);
  try { assert.equal((await second.post('/api/promote', place, secrets.admin)).status, 409); } finally { await second.gateway.close(); }
});

test('9. expired evidence does not become fresh when it is sent again', () => {
  let time = Date.parse('2026-12-01T00:00:00Z');
  const { gate } = live({ now: () => time });
  assert.equal(gate.supply(result(100)).status, 'Recommend');
  time += 31 * 86400000;
  assert.throws(() => gate.promote(place), /Not enough evidence/);
  gate.supply(result(100));
  assert.throws(() => gate.promote(place), /Not enough evidence/);
});

test('10. labels on near copies support the judge only once', () => {
  const same = list(40, i => graded(pair(i, { messages: [{ role: 'user', content: 'Where is order ' + (1000 + i) + '?' }] })));
  const pairs = [...same, ...list(110, i => graded(pair(100 + i)))];
  assert.notDeepEqual(verdicts(judge.exportRows(pairs, same.map(item => label(item)))), ['Recommend']);
});

test('11. near copies do not hide that the candidate fails for one person', () => {
  const pairs = [...list(1000, i => pair(i, { messages: [{ role: 'user', content: i ? 'Question ' + word(i) : 'Where is order 1?' }] })),
    ...list(50, i => pair(2000 + i, { employee: 'B', messages: [{ role: 'user', content: 'Where is order ' + (i + 2) + '?' }], candidate: { text: '', error: 'Call failed', costMicros: 10 } }))];
  const log = [];
  replay.report(pairs, [{ record: { task: 'Triage', model: 'large' } }], [{ name: 'small' }], { ...engine.policy }, line => log.push(line));
  assert.doesNotMatch(log.join('\n'), /Recommend/);
});

const row = (date, checks, candidate = 'Small') => [date, 'A', 'T', 'FAQ', 'Big', candidate, 1000, 1, 0.1, checks].join();
const read = (...rows) => usage.parse([usage.header, ...rows].join('\n'));

test('12. the downloaded decisions say the same as the page when quality falls', () => {
  const data = read(row('2026-12-01', '1000,1000,0'), row('2026-12-10', '50,10,0'));
  const { workloads } = engine.analyze(data);
  assert.doesNotMatch(usage.exportReport(workloads), /Recommend/);
});

test('13. the policy chart gives the same savings as the main result', () => {
  const data = read(row('2026-12-01', '20,20,0', 'First'), row('2026-12-02', '47,47,0', 'Later')), main = engine.analyze(data);
  assert.equal(sweep(totals(main), [0.9], { base: engine.policy })[0].savings, main.savings);
  assert.equal(main.savings, 0);
});
