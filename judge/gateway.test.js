const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { decisions } = require('../test/checked');
const { evidence } = require('./run');
const { answerHash } = require('../src/judge');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway');
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.

test('results are added over people and days', () => {
  const row = { task:'T', current:'large', candidate:'small', cost:10, candidateCost:1, checked:2, passed:1, critical:1 };
  assert.deepEqual(evidence(decisions([{ ...row, employee:'A' }, { ...row, employee:'B' }, { ...row, task:'U' }])).map(item => [item.task, item.cost, item.checked, item.critical]),
    [['T', 20, 4, 2], ['U', 10, 2, 1]]);
});

test('a written task goes from copied traffic to a promotion', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chain-')), file = name => path.join(folder, name);
  const serve = async handler => {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port + '/v1';
  };
  t.after(() => fs.rmSync(folder, { recursive:true }));
  const reply = (response, content) => { response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices:[{ index:0, finish_reason:'stop', message:{ content } }], usage:{ prompt_tokens:100, completion_tokens:50 } })); };
  const provider = await serve(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    reply(response, JSON.parse(text).model === 'large' ? 'Dear Asha, we sent your refund today.' : 'Hello Asha, your refund is on its way.');
  });
  const grader = await serve((request, response) => { request.resume();
    reply(response, '{"reason":"ok","score_a":8,"score_b":8,"critical_a":false,"critical_b":false}'); });

  const secrets = { client:'c'.repeat(32), admin:'a'.repeat(32) };
  const gateway = createGateway(configure({ port:0, dataDir:folder, providers:{ mock:{ url:provider } },
    models:{ large:{ provider:'mock', price:{ input:3, output:15 } }, small:{ provider:'mock', price:{ input:0.1, output:0.5 } } },
    shadow:{ sample:1, candidates:{ large:['small'] }, storeAnswers:true } }), secrets);
  const base = 'http://127.0.0.1:' + await gateway.listen();
  t.after(() => gateway.close());
  const call = (url, token, body, headers = {}) => fetch(base + url, { method:'POST', body:JSON.stringify(body),
    headers:{ 'content-type':'application/json', authorization:'Bearer ' + token, ...headers } });
  for (let i = 0; i < 60; i++) {
    const response = await call('/v1/chat/completions', secrets.client, { model:'large', messages:[{ role:'user', content:'Reply to Asha about ' + word(i) }] },
      { 'x-infermizer-employee':'E' + i % 3, 'x-infermizer-team':'Support', 'x-infermizer-task':'Replies' });
    assert.equal(response.status, 200);
    await response.text();
  }
  await gateway.settled();
  const route = { task:'Replies', current:'large', candidate:'small' };
  assert.equal((await call('/api/promote', secrets.admin, route)).status, 409);

  const cli = (...extra) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, 'run.js'), '--pairs', file('pairs.jsonl'), '--out', file('graded'), '--model', 'grader', '--url', grader, ...extra],
      { env:{ PATH:process.env.PATH, INFERMIZER_ADMIN_TOKEN:secrets.admin } });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
    child.on('close', code => resolve({ code, text }));
  });
  assert.match((await cli('--gateway', base)).text, /Give --labels/);
  const readPairs = () => fs.readFileSync(file('pairs.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const ids = readPairs().map(pair => pair.id);
  const save = (n, rejected = []) => fs.writeFileSync(file('labels'), readPairs().slice(0, n)
    .map(pair => JSON.stringify({ id:pair.id, hash:answerHash(pair), choice:rejected.includes(pair.id) ? 'current' : 'same' })).join('\n'));
  save(5);
  let blocked;
  const receiver = await serve(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    blocked = JSON.parse(text);
    response.end(JSON.stringify({ status: blocked.hold }));
  });
  const early = await cli('--labels', file('labels'), '--gateway', receiver);
  assert.equal(early.code, 0, early.text);
  assert.equal(blocked.hold, 'Judge not checked');
  assert.deepEqual([blocked.checked, blocked.passed], [60, 60]);
  assert.equal((await call('/api/promote', secrets.admin, route)).status, 409);
  save(40);
  const sent = await cli('--labels', file('labels'), '--gateway', base);
  assert.equal(sent.code, 0, sent.text);
  assert.match(sent.text, /Gateway, Replies: Recommend/);
  assert.equal((await call('/api/promote', secrets.admin, route)).status, 200);
  // The same grades cannot promote the task when most Hindi answers are rejected by a person.
  const hindi = ids.slice(0, 20);
  for (const name of ['pairs.jsonl', 'graded']) {
    const lines = fs.readFileSync(file(name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    fs.writeFileSync(file(name), lines.map(pair => JSON.stringify(hindi.includes(pair.id) ? { ...pair, messages:[{ role:'user', content:'आशा को जवाब लिखो ' + word(Number(pair.id.replace(/\D/g, '')) || 0) + pair.id }] } : pair)).join('\n'));
  }
  save(ids.length, hindi.slice(0, 5));
  const mixed = await cli('--labels', file('labels'), '--gateway', base);
  assert.match(mixed.text, /Devanagari script: passed 15 of 20, (unproven|failing)/);
  assert.match(mixed.text, /Gateway, Replies: More samples needed/);
});
