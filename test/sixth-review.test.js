'use strict';

// Smaller faults that the sixth review found in the running gateway. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]), day = 86400000;
const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) }, place = { task: 'T', current: 'large', candidate: 'small' };
const report = (checked, passed = checked, more = {}) => ({ ...place, cost: 1000, candidateCost: 100, checked, passed, critical: 0, ...more });

async function start(t, { reply = () => ({ text: 'ok' }), sample = 0, options = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-sixth-')), file = name => path.join(dir, name);
  const provider = await mockProvider(request => g.reply(request)), model = (input, output) => ({ provider: 'mock', price: { input, output } });
  let gateway, base, number = 0;
  const g = { reply, file, time: Date.parse('2026-12-01T12:00:00Z'),
    config: { port: 0, dataDir: dir, providers: { mock: { url: provider.url } }, models: { large: model(3, 15), small: model(0.2, 1), tiny: model(0.1, 0.5) },
      shadow: { sample, candidates: { large: ['small'] }, workers: 64 }, rollout: { steps: [1], requests: 5, stepSeconds: 0, latencyRatio: 0, split: 'random', recheck: 0 } },
    async open() { gateway = createGateway(configure(g.config, {}), secrets, { random: () => 0, now: () => g.time, ...options }); base = 'http://127.0.0.1:' + await gateway.listen(); },
    // What a hard kill leaves: the files as they are now, without the work of a clean stop.
    async kill() { const kept = dir + '-kept'; fs.cpSync(dir, kept, { recursive: true }); await gateway.close(); fs.rmSync(dir, { recursive: true }); fs.renameSync(kept, dir); fs.rmSync(file('gateway.lock'), { force: true }); await g.open(); },
    second: () => createGateway(configure(g.config, {}), secrets, { random: () => 0, now: () => g.time }),
    linesOf: text => text.trim().split('\n'),
    lines: () => fs.readFileSync(file('rollouts.jsonl'), 'utf8').trim().split('\n'),
    async restart(change = () => {}) { await gateway.close(); await change(); await g.open(); },
    async post(url, body, token = secrets.admin, headers = {}) {
      const response = await fetch(base + url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers } });
      return { status: response.status, model: response.headers.get('x-infermizer-model'), body: await response.json() };
    },
    get: async url => (await fetch(base + '/api/' + url, { headers: { authorization: 'Bearer ' + secrets.admin } })).json(),
    evidence: body => g.post('/api/evidence', body), promote: (more = {}) => g.post('/api/promote', { ...place, ...more }),
    ask: (more = {}) => g.post('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: 'Question ' + word(number++) }], ...more }, secrets.client, { 'x-infermizer-employee': 'A', 'x-infermizer-team': 'S', 'x-infermizer-task': 'T' }),
    async many(n, more) { for (let i = 0; i < n; i++) await g.ask(more); await gateway.settled(); },
    settled: () => gateway.settled(), served: async () => (await g.ask()).model,
    // The state file cannot be written, because a folder has the name of its temporary file.
    blockState: () => fs.mkdirSync(file('routes.json.tmp')), freeState: () => fs.rmSync(file('routes.json.tmp'), { recursive: true, force: true }) };
  t.after(async () => { await gateway.close(); provider.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await g.open();
  return g;
}

test('1. a log that lost its beginning while the gateway ran is refused', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl');
  await g.evidence(report(100));
  await g.evidence(report(90, 89, { critical: 1 }));
  await g.evidence(report(1, 1, { candidate: 'tiny' }));
  const whole = fs.readFileSync(log, 'utf8');
  fs.truncateSync(log);
  await g.promote({ task: 'other' });
  assert.equal(await g.served(), 'large');
  await assert.rejects(g.restart(), /rollouts\.jsonl/);
  for (const text of ['', g.linesOf(whole).slice(1).join('\n') + '\n', g.linesOf(whole).filter((_, i) => i !== 1).join('\n') + '\n']) {
    fs.writeFileSync(log, text);
    await assert.rejects(g.open(), /rollouts\.jsonl/, JSON.stringify(text.slice(0, 40)));
  }
  fs.writeFileSync(log, whole);
  await g.open();
  assert.equal((await g.promote({ evidence: report(150) })).status, 409);
});

test('2. a second gateway on the same folder does not start', async t => {
  const g = await start(t);
  assert.throws(() => g.second(), /another gateway/i);
  await g.restart();
  assert.equal(await g.served(), 'large', 'a stopped gateway gives the folder back');
});

test('3. an old line copied to the end of the log is refused', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl');
  await g.evidence(report(100));
  await g.evidence(report(90, 89, { critical: 1 }));
  const whole = fs.readFileSync(log, 'utf8');
  await assert.rejects(g.restart(() => fs.appendFileSync(log, g.lines()[0] + '\n')), /rollouts\.jsonl/);
  fs.writeFileSync(log, whole);
  await g.open();
});

test('4. a few checks that all fail end an override', async t => {
  const g = await start(t);
  await g.promote({ override: 'Pilot' });
  await g.evidence(report(39, 39));
  assert.equal(await g.served(), 'small');
  await g.evidence(report(39, 0));
  assert.equal(await g.served(), 'large');
});

test('5. the first version name that a provider sends does not end evidence for that version', async t => {
  const g = await start(t, { reply: ({ model }) => ({ text: 'ok', version: model + '-2026-01' }) });
  assert.equal((await g.promote({ evidence: report(100, 100, { version: 'small-2026-01' }) })).status, 200);
  for (let i = 0; i < 4; i++) assert.equal(await g.served(), 'small');
  await g.restart();
  assert.equal(await g.served(), 'small');
});

test('5b. nor evidence without a version, but another name than the evidence does, and so does a later change', async t => {
  let version = '-v1';
  const g = await start(t, { reply: ({ model }) => ({ text: 'ok', version: model + version }) });
  await g.promote({ evidence: report(100) });
  await g.many(3);
  assert.equal(await g.served(), 'small');
  version = '-v2';
  await g.ask();
  assert.equal(await g.served(), 'large');
  const other = await start(t, { reply: ({ model }) => ({ text: 'ok', version: model + '-v1' }) });
  await other.promote({ evidence: report(100, 100, { version: 'small-v0' }) });
  await other.ask();
  assert.equal(await other.served(), 'large');
});

test('6. a small step back of the clock changes nothing, and a large one only pauses', async t => {
  const g = await start(t, { sample: 1 });
  await g.many(60);
  assert.equal((await g.promote()).status, 200);
  g.time -= 500;
  assert.equal(await g.served(), 'small');
  g.time -= day;
  assert.equal(await g.served(), 'large');
  g.time += day + 1000;
  assert.equal(await g.served(), 'small');
});

test('7. a short write failure pauses the candidate and keeps good evidence', async t => {
  let release, hold = false;
  const g = await start(t, { reply: async ({ model }) => { if (hold && model === 'small') await new Promise(resolve => { release = resolve; }); return { text: 'ok' }; } });
  await g.promote({ evidence: report(100) });
  hold = true;
  const asked = g.ask();
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  fs.chmodSync(g.file('rollouts.jsonl'), 0o444);
  hold = false;
  release();
  await asked;
  assert.equal(await g.served(), 'large');
  fs.chmodSync(g.file('rollouts.jsonl'), 0o644);
  assert.equal(await g.served(), 'small');
});

test('7b. a hard kill right after compared answers keeps them', async t => {
  const g = await start(t, { sample: 1 });
  await g.many(60);
  await g.kill();
  assert.equal((await g.get('scorecards')).scorecards[0]?.pairs, 60);
  assert.equal((await g.promote()).status, 200);
});

test('7c. nor does a kill lose failures', async t => {
  const g = await start(t, { sample: 1, reply: ({ model, messages }) => model === 'small' && /[aeiou]$/.test(messages[0].content) ? { status: 500 } : { text: 'ok' } });
  await g.many(60);
  const { failed, passed } = (await g.get('scorecards')).scorecards[0];
  await g.kill();
  const [after] = (await g.get('scorecards')).scorecards;
  assert.deepEqual([after.failed, after.passed], [failed, passed]);
  assert.ok(failed > 5);
});

test('8. more good evidence never ends a switch because a second candidate came later', async t => {
  const g = await start(t);
  await g.promote({ evidence: report(45) });
  await g.evidence(report(1, 1, { candidate: 'tiny' }));
  await g.evidence(report(46));
  assert.equal(await g.served(), 'small');
  await g.restart();
  assert.equal(await g.served(), 'small');
  await g.evidence(report(90, 60));
  assert.equal(await g.served(), 'large', 'bad evidence still does');
});

// ---- Found by the review of these repairs ----

test('9. after a half line and one failed write the gateway goes on, and keeps a block', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl'), append = fs.appendFileSync;
  await g.promote({ evidence: report(100) });
  let fail = 0;
  t.after(() => { fs.appendFileSync = append; });
  await g.restart(() => {
    append(log, '{"n":99,"at":"2026');
    fail = 1;
    fs.appendFileSync = (file, ...rest) => { if (fail && String(file).endsWith('rollouts.jsonl')) { fail--; throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); } return append(file, ...rest); };
  });
  await g.ask();
  await g.evidence(report(1, 1, { candidate: 'tiny' }));
  assert.equal((await g.get('status')).logWritable, true);
  await g.evidence(report(90, 89, { critical: 1 }));
  fs.appendFileSync = append;
  await g.restart();
  assert.equal((await g.get('status')).decisions.find(item => item.candidate === 'small').status, 'Critical failure');
});

test('9b. a report that could not be saved says so', async t => {
  const g = await start(t);
  await g.evidence(report(100));
  fs.chmodSync(g.file('rollouts.jsonl'), 0o444);
  const { body } = await g.evidence(report(90, 89, { critical: 1 }));
  fs.chmodSync(g.file('rollouts.jsonl'), 0o644);
  assert.deepEqual([body.status, body.saved], ['Critical failure', false]);
  assert.equal((await g.evidence(report(90, 89, { critical: 1 }))).body.saved, undefined);
});

for (const how of ['the counter file is lost', 'a hard kill']) test('10. restored answers keep the price that they were measured at: ' + how, async t => {
  const g = await start(t, { sample: 1 });
  await g.many(60);
  assert.equal((await g.get('scorecards')).scorecards[0].status, 'Recommend');
  const dear = () => { g.config.models.small.price = { input: 60, output: 300 }; g.config.shadow.sample = 0; };
  if (how === 'a hard kill') { dear(); await g.kill(); } else await g.restart(() => { fs.rmSync(g.file('scorecards.json')); dear(); });
  const [card] = (await g.get('scorecards')).scorecards;
  assert.deepEqual([card.pairs, card.status], [60, 'Cost unknown']);
  assert.equal((await g.promote()).status, 409);
});

test('11. a paused switch loses its old bar when its evidence ends', async t => {
  const g = await start(t);
  await g.promote({ evidence: report(45) });
  await g.restart(() => { g.config.shadow.sample = 1; g.config.models.small.price = { input: 0.3, output: 1 }; });
  await g.many(1);
  g.time += 31 * day;
  await g.get('status');
  for (let i = 0; i < 44; i++) { assert.equal(await g.served(), 'large', 'after ' + i + ' new checks'); await g.settled(); }
});

test('12. an old part of the log without numbers cannot be cut away', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl');
  await g.evidence(report(90, 89, { critical: 1 }));
  const plain = () => fs.writeFileSync(log, g.lines().map(line => { const { n, ...entry } = JSON.parse(line); return JSON.stringify(entry); }).join('\n') + '\n');
  await g.restart(plain);
  await g.evidence(report(1, 1, { candidate: 'tiny' }));
  await g.restart();
  const numbered = g.lines().filter(line => JSON.parse(line).n);
  assert.ok(numbered.length && numbered.length < g.lines().length);
  const whole = fs.readFileSync(log, 'utf8');
  await assert.rejects(g.restart(() => fs.writeFileSync(log, numbered.join('\n') + '\n')), /rollouts\.jsonl/);
  fs.writeFileSync(log, whole);
  await g.open();
});

test('12b. a log that already mixes both kinds of lines is protected from the next line on', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl');
  await g.evidence(report(90, 89, { critical: 1 }));
  await g.evidence(report(1, 1, { candidate: 'tiny' }));
  // As an earlier version left it: old lines without a number, then numbers from 1 without the count of old lines.
  let n = 0;
  const mixed = () => fs.writeFileSync(log, g.lines().map((line, i, all) => { const { n: _, before, ...entry } = JSON.parse(line); return JSON.stringify(i < all.length - 1 ? entry : { n: ++n, ...entry }); }).join('\n') + '\n');
  await g.restart(mixed);
  await g.evidence(report(2, 2, { candidate: 'tiny' }));
  await g.restart();
  const numbered = g.lines().filter(line => JSON.parse(line).n), whole = fs.readFileSync(log, 'utf8');
  assert.ok(numbered.length >= 2 && numbered.length < g.lines().length);
  assert.equal(numbered.filter(line => JSON.parse(line).before !== undefined).length, 1, 'the count is written once');
  await assert.rejects(g.restart(() => fs.writeFileSync(log, numbered.join('\n') + '\n')), /rollouts\.jsonl/);
  fs.writeFileSync(log, whole);
  await g.open();
});

// ---- Two spellings of one task ----

test('13. a critical failure blocks every spelling of the task', async t => {
  const g = await start(t);
  await g.evidence(report(100, 98, { task: 'T', critical: 1 }));
  for (const task of ['t', 'Ｔ']) {
    assert.equal((await g.evidence(report(100, 100, { task }))).body.status, 'Critical failure', JSON.stringify(task));
    assert.equal((await g.promote({ task })).status, 409);
  }
  await g.restart();
  assert.equal((await g.promote({ task: 't' })).status, 409, 'after a restart');
  // The operator clears the task once, under any of its names.
  assert.equal((await g.post('/api/clear', { ...place, task: 't', reason: 'Fixed the prompt' })).status, 200);
  assert.equal((await g.evidence(report(120, 120, { task: 'T' }))).body.status, 'Recommend');
  assert.equal((await g.promote({ task: 'T' })).status, 200);
});

test('13b. it also stops a switch that runs under another spelling', async t => {
  const g = await start(t);
  await g.promote({ evidence: report(100) });
  assert.equal(await g.served(), 'small');
  await g.evidence(report(90, 89, { task: 't', critical: 1 }));
  assert.equal(await g.served(), 'large');
  assert.deepEqual((await g.get('status')).routes, []);
  await g.restart();
  assert.equal(await g.served(), 'large');
});

test('13c. another task and another candidate are not blocked', async t => {
  const g = await start(t);
  await g.evidence(report(100, 98, { critical: 1 }));
  assert.equal((await g.evidence(report(100, 100, { task: 'T2' }))).body.status, 'Recommend');
  assert.equal((await g.evidence(report(100, 100, { candidate: 'tiny' }))).body.status, 'Recommend');
});

test('14. a clear asks for new checks under every spelling, and one spelling cannot pass another', async t => {
  const g = await start(t), under = (task, more) => g.evidence(report(100, 100, { task, ...more }));
  await under('t');
  await g.evidence(report(100, 98, { task: 'T', critical: 1 }));
  assert.equal((await g.post('/api/clear', { ...place, task: 'T', reason: 'Fixed' })).status, 200);
  for (const task of ['t', 'T']) assert.equal((await g.promote({ task })).status, 409, task);
  assert.equal((await g.evidence(report(120, 120, { task: 'T' }))).body.status, 'Recommend');
  assert.equal((await g.promote({ task: 't' })).status, 200, 'new checks count for all spellings');
  assert.equal(await g.served(), 'small', 'requests with the other spelling follow the same switch');
  assert.equal((await g.promote({ task: 'T' })).status, 409, 'there is one switch');
  assert.equal((await g.post('/api/rollback', { task: 'T', current: 'large' })).status, 200);
  assert.equal(await g.served(), 'large');
});

test('14b. a hold and a failure under one spelling count for the other', async t => {
  const g = await start(t);
  await g.evidence(report(100, 100, { task: 't' }));
  await g.evidence(report(110, 110, { task: 'T', hold: 'Judge not checked', newest: '2026-12-01', digest: 'a1'.repeat(32) }));
  assert.equal((await g.promote({ task: 't' })).status, 409, 'on hold');
  await g.evidence(report(200, 100, { task: 'T' }));
  assert.equal((await g.promote({ task: 't' })).status, 409, 'failed');
});

test('14c. a log from an older version with two spellings of one task is refused with a way out', async t => {
  for (const other of [{ task: 'Other' }, { task: 'Other', current: 'mid' }]) {
    const g = await start(t), log = g.file('rollouts.jsonl');
    g.config.models.mid = structuredClone(g.config.models.large);
    await g.restart();
    await g.evidence(report(100));
    await g.evidence(report(100, 100, other));
    const old = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.stringify(JSON.parse(line), (key, value) => key === 'task' && value === 'Other' ? 't' : value)).join('\n') + '\n';
    await assert.rejects(g.restart(() => fs.writeFileSync(log, old)), error => /“T” and “t”/.test(error.message) && /dataDir/.test(error.message) && /critical/.test(error.message));
    assert.equal(fs.readFileSync(log, 'utf8'), old, 'the log is not changed');
    assert.equal(fs.existsSync(g.file('gateway.lock')), false);
    // The way out: another folder, with new checks.
    g.config.dataDir = g.file('new');
    await g.open();
    assert.equal((await g.promote()).status, 409);
    assert.equal((await g.promote({ evidence: report(100) })).status, 200);
  }
});

test('14e. the name of a task never changes at a restart', async t => {
  const g = await start(t);
  await g.evidence(report(1, 1, { task: 't' }));
  await g.promote({ task: 'T', evidence: report(100, 100, { task: 'T' }) });
  const names = async () => [...new Set((await g.get('status')).decisions.map(item => item.task))];
  assert.deepEqual(await names(), ['t']);
  await g.post('/api/rollback', { task: 'T', current: 'large' });
  await g.restart();
  assert.deepEqual(await names(), ['t']);
  await g.restart();
  assert.equal((await g.evidence(report(150, 150, { task: 'T' }))).body.status, 'Recommend');
  await g.restart();
  assert.equal((await g.promote({ task: 'T' })).status, 200, 'new checks stay after a restart');
});

test('14d. tasks that only look alike stay apart', async t => {
  const g = await start(t);
  await g.evidence(report(100, 98, { task: 'Area m²', critical: 1 }));
  assert.equal((await g.evidence(report(100, 100, { task: 'Area m2' }))).body.status, 'Recommend');
  await g.evidence(report(100, 98, { task: 'Step ①', critical: 1 }));
  assert.equal((await g.evidence(report(100, 100, { task: 'Step 1' }))).body.status, 'Recommend');
});

test('15. a log of this version never holds two names, whatever the requests, copies in flight and restarts', async t => {
  const g = await start(t, { sample: 1 }), ask = (task, n) => g.post('/v1/chat/completions', { model: 'large', messages: [{ role: 'user', content: 'Mixed ' + word(n) }] }, secrets.client, { 'x-infermizer-employee': 'A', 'x-infermizer-team': 'S', 'x-infermizer-task': task });
  // The first copy is still running when the second spelling arrives.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  g.reply = request => request.model === 'small' ? gate.then(() => ({ text: 'ok' })) : { text: 'ok' };
  await ask('Refund', 1);
  await ask('refund', 2);
  release();
  await g.settled();
  await g.restart();
  assert.deepEqual([...new Set((await g.get('status')).decisions.map(item => item.task))], ['Refund']);
  g.reply = () => ({ text: 'ok' });

  let state = 41, number = 10;
  const below = n => { state = Math.imul(state ^ state >>> 15, 2246822507) + 0x6d2b79f5 | 0; return ((state ^ state >>> 13) >>> 0) % n; };
  for (let step = 0; step < 60; step++) {
    const task = ['Refund', 'refund', 'REFUND', 'Notes', 'notes', 'Triage', 'tRIAGE'][below(7)];
    try {
      if (below(8) === 0) await g.restart();
      else if (below(6) === 0) await g.evidence(report(1 + below(120), undefined, { task, checked: 100 + step, passed: 100 + step }));
      else if (below(8) === 0) await g.promote({ task });
      else await Promise.all(Array.from({ length: 1 + below(4) }, () => ask(['Refund', 'refund', 'Notes', 'nOTES', 'Triage', 'triage'][below(6)], ++number)));
    } catch (error) { error.message = 'step ' + step + ': ' + error.message; throw error; }
  }
  await g.settled();
  await g.restart();
});

test('15b. an older log is refused before anything is written', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl');
  const old = ['Refund', 'refund'].map(task => JSON.stringify({ at: '2026-11-30T10:00:00.000Z', action: 'critical', task, current: 'large', candidate: 'small', reason: 'Critical failure' })).join('\n') + '\n';
  await assert.rejects(g.restart(() => { for (const name of fs.readdirSync(g.file('.'))) if (/\.json/.test(name)) fs.rmSync(g.file(name)); fs.writeFileSync(log, old); }), /“Refund” and “refund”/);
  assert.equal(fs.readFileSync(log, 'utf8'), old);
  g.config.dataDir = g.file('new');
  await g.open();
});

test('15c. no cost line is written before an older log is refused', async t => {
  const g = await start(t), log = g.file('rollouts.jsonl');
  await g.promote({ evidence: report(100) });
  await g.many(3);
  await g.evidence(report(100, 100, { task: 'Other' }));
  let old;
  await assert.rejects(g.restart(() => {
    old = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.stringify(JSON.parse(line), (key, value) => key === 'task' && value === 'Other' ? 't' : value)).join('\n') + '\n';
    assert.match(old, /"action":"cost"/);
    fs.writeFileSync(log, old);
    fs.rmSync(g.file('costs.json'));
  }), /“T” and “t”/);
  assert.equal(fs.readFileSync(log, 'utf8'), old);
  g.config.dataDir = g.file('new');
  await g.open();
});
