'use strict';

// A person adds labels and looks again. The rate that the labels support must stay right after any number of looks.
const test = require('node:test');
const assert = require('node:assert/strict');
const judge = require('../src/judge');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);
const pair = (i, more = {}) => {
  const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: 9, critical: false, reason: '' }));
  return { id: 'p' + i + (more.candidateModel ?? ''), date: '2026-12-02', employee: 'P', team: 'T', task: 'Replies', currentModel: 'large', candidateModel: 'small', messages: [{ role: 'user', content: 'Reply to ' + word(i) }],
    current: { text: 'Yes ' + word(i), costMicros: 1000 }, candidate: { text: 'Sure ' + word(i), costMicros: 100 }, judge: { model: 'grader', rubric: 'general-1', orders }, review: judge.combine(orders), ...more };
};
const label = (item, good = true) => ({ id: item.id, hash: judge.answerHash(item), choice: good ? 'same' : 'current', critical: false });
const pairs = Array.from({ length: 300 }, (_, i) => pair(i));
const proven = (list, labels, candidate = 'small') => judge.support(list, labels).find(item => item.candidate === candidate).proven;

test('a model just under the goal is rarely proven, also with a look after every five labels', () => {
  let state = 5, wrong = 0;
  const random = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const counts = new Map(), low = (passed, labels) => { const key = passed + '/' + labels; if (!counts.has(key)) counts.set(key, judge.stratifiedLower([{ size: 300, passed, labels }]).low); return counts.get(key); };
  for (let run = 0; run < 2000; run++) {
    for (let labels = 1, passed = 0; labels <= 300; labels++) {
      passed += random() < 0.899;
      if (labels >= 30 && labels % 5 === 0 && low(passed, labels) >= 0.9) { wrong++; break; }
    }
  }
  assert.ok(wrong / 2000 <= 0.05, wrong / 20 + '% of runs');
});

test('the page and the export use that rate', () => {
  assert.equal(proven(pairs, pairs.slice(0, 35).map(item => label(item))), false, '35 good labels were enough for one look only');
  assert.equal(proven(pairs, pairs.slice(0, 45).map(item => label(item))), true);
});

test('a candidate that was tried later needs more labels', () => {
  const later = pairs.map((_, i) => pair(i, { candidateModel: 'tiny', date: '2026-12-09' })), all = [...pairs, ...later];
  assert.equal(proven(all, later.slice(0, 45).map(item => label(item)), 'tiny'), false);
  assert.equal(proven(all, later.slice(0, 120).map(item => label(item)), 'tiny'), true);
  assert.equal(proven(all, pairs.slice(0, 45).map(item => label(item))), true, 'the first candidate is not changed');
});

// ---- One candidate chosen with --candidate ----

test('choosing one candidate does not hide that others were tried before', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), { spawn } = require('node:child_process');
  const { evidence } = require('../judge/run');
  const later = pairs.map((_, i) => pair(i, { candidateModel: 'tiny', date: '2026-12-09' })), all = [...pairs, ...later], labels = later.slice(0, 55).map(item => label(item));
  const chosen = judge.currentPairs(all, 'tiny');
  assert.equal(proven(all, labels, 'tiny'), false);
  assert.equal(proven(chosen, labels, 'tiny'), false, 'the option gives the same answer');
  assert.equal(judge.support(chosen, labels)[0].low, judge.support(all, labels).find(item => item.candidate === 'tiny').low);
  const status = list => judge.assess(list, labels).decisions.find(item => item.candidate === 'tiny').status;
  assert.deepEqual([status(all), status(chosen)], ['More samples needed', 'More samples needed']);
  assert.ok(evidence(judge.assess(chosen, labels).rows)[0].compared > 2, 'the gateway hears about the later start');

  // The same through the real command, its output file, and a second run that reads this file again.
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'looks-')), file = name => path.join(folder, name);
  const server = http.createServer((request, response) => { request.resume(); response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { content: '{"reason":"ok","score_a":9,"score_b":9,"critical_a":false,"critical_b":false}' } }], usage: { prompt_tokens: 10, completion_tokens: 10 } })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(folder, { recursive: true }); });
  const small = [...pairs.slice(0, 60), ...later.slice(0, 60)].map(({ judge: _, review, ...one }) => one);
  fs.writeFileSync(file('pairs'), small.map(one => JSON.stringify(one)).join('\n'));
  fs.writeFileSync(file('labels'), labels.map(one => JSON.stringify(one)).join('\n'));
  const run = () => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'judge', 'run.js'), '--pairs', file('pairs'), '--out', file('graded'), '--model', 'grader', '--url', 'http://127.0.0.1:' + server.address().port + '/v1', '--labels', file('labels'), '--candidate', 'tiny'], { env: { PATH: process.env.PATH } });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
    child.on('close', () => resolve(text));
  });
  for (const round of [1, 2]) {
    const text = await run();
    assert.match(text, /Replies, tiny: More samples needed/, 'round ' + round + ': ' + text);
    if (round === 2) assert.doesNotMatch(text, /changed since the last run/);
  }
  const graded = judge.parsePairs(fs.readFileSync(file('graded'), 'utf8'));
  assert.equal(graded.length, 60);
  assert.equal(status(graded), 'More samples needed', 'the page reads the output file with the same result');
});

test('the gateway hears a hold when the number of tries does not fit into its report', async () => {
  const { evidence, sendEvidence } = require('../judge/run'), engine = require('../src/engine');
  // Eight candidates, one a week. The last one has 95 good labels.
  const day = week => new Date(Date.parse('2026-10-01') + week * 7 * 86400000).toISOString().slice(0, 10);
  const all = Array.from({ length: 8 }, (_, week) => pairs.slice(0, 120).map((_, i) => pair(i, { candidateModel: 'model' + week, date: day(week) }))).flat();
  const labels = all.filter(item => item.candidateModel === 'model7').slice(0, 95).map(item => label(item));
  for (const list of [all, judge.currentPairs(all, 'model7')]) {
    const { rows, decisions } = judge.assess(list, labels), own = decisions.find(item => item.candidate === 'model7'), sent = evidence(rows).find(item => item.candidate === 'model7');
    assert.equal(own.status, 'More samples needed');
    assert.equal(engine.decide(sent).status, 'Recommend', 'the counts alone would pass');
    assert.equal(sent.hold, 'More samples needed');
    const replies = [];
    const log = console.log;
    console.log = text => replies.push(text);
    try { await sendEvidence('http://127.0.0.1:1', 'token', [sent], async () => ({ ok: true, status: 200, json: async () => ({ status: 'On hold', hold: sent.hold }) })); }
    finally { console.log = log; }
    assert.match(replies.join(), /On hold\. More samples needed/);
  }
});
