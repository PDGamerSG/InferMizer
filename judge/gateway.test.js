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
  const decision = async () => (await (await fetch(base + '/api/status', { headers:{ authorization:'Bearer ' + secrets.admin } })).json()).decisions[0];
  const early = await cli('--labels', file('labels'), '--gateway', base);
  assert.equal(early.code, 0, early.text);
  assert.match(early.text, /Gateway, Replies: On hold\. Judge not checked/);
  assert.deepEqual([(await decision()).status, (await decision()).hold], ['On hold', 'Judge not checked']);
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

test('after an automatic way back the judge sends only newer answers', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'newer-')), file = name => path.join(folder, name), secrets = { client:'c'.repeat(32), admin:'a'.repeat(32) };
  const serve = async handler => {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port + '/v1';
  };
  const grader = await serve((request, response) => { request.resume(); response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices:[{ index:0, finish_reason:'stop', message:{ content:'{"reason":"ok","score_a":8,"score_b":8,"critical_a":false,"critical_b":false}' } }], usage:{ prompt_tokens:1, completion_tokens:1 } })); });
  const provider = await serve(async (request, response) => { let text = ''; for await (const part of request) text += part;
    response.statusCode = JSON.parse(text).model === 'small' ? 500 : 200; response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices:[{ index:0, finish_reason:'stop', message:{ content:'Fine' } }], usage:{ prompt_tokens:1, completion_tokens:1 } })); });
  let time = Date.parse('2026-12-01T12:00:00Z');
  const gateway = createGateway(configure({ port:0, dataDir:file('data'), providers:{ mock:{ url:provider } },
    models:{ large:{ provider:'mock', price:{ input:3, output:15 } }, small:{ provider:'mock', price:{ input:0.1, output:0.5 } } },
    shadow:{ sample:0, candidates:{ large:['small'] } }, rollout:{ steps:[1], requests:5, stepSeconds:0, split:'random' } }, {}), secrets, { now:() => time, random:() => 0 });
  const base = 'http://127.0.0.1:' + await gateway.listen();
  t.after(async () => { await gateway.close(); fs.rmSync(folder, { recursive:true }); });
  const call = (url, token, body, headers = {}) => fetch(base + url, { method:'POST', body:JSON.stringify(body), headers:{ 'content-type':'application/json', authorization:'Bearer ' + token, ...headers } });
  const pairs = [], add = (n, date) => { for (let i = 0; i < n; i++) pairs.push({ id:'p' + pairs.length, date, employee:'E', team:'S', task:'Replies', currentModel:'large', candidateModel:'small',
    messages:[{ role:'user', content:'Reply about ' + word(pairs.length) }], current:{ text:'Dear Asha, sent today.', costMicros:100 }, candidate:{ text:'Hello Asha, on its way.', costMicros:10 } });
    fs.writeFileSync(file('pairs'), pairs.map(pair => JSON.stringify(pair)).join('\n'));
    fs.writeFileSync(file('labels'), pairs.map(pair => JSON.stringify({ id:pair.id, hash:answerHash(pair), choice:'same' })).join('\n')); };
  const cli = () => new Promise(resolve => { const child = spawn(process.execPath, [path.join(__dirname, 'run.js'), '--pairs', file('pairs'), '--out', file('graded'), '--model', 'grader', '--url', grader, '--labels', file('labels'), '--gateway', base],
    { env:{ PATH:process.env.PATH, INFERMIZER_ADMIN_TOKEN:secrets.admin } }); let text = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; }); child.on('close', () => resolve(text)); });
  const route = { task:'Replies', current:'large', candidate:'small' };
  add(60, '2026-12-01');
  assert.match(await cli(), /Gateway, Replies: Recommend/);
  const seen = async () => (await (await fetch(base + '/api/status', { headers:{ authorization:'Bearer ' + secrets.admin } })).json()).decisions[0];
  assert.equal((await call('/api/promote', secrets.admin, route)).status, 200);
  for (let i = 0; i < 30; i++) await (await call('/v1/chat/completions', secrets.client, { model:'large', messages:[{ role:'user', content:'x' }] }, { 'x-infermizer-employee':'E', 'x-infermizer-team':'S', 'x-infermizer-task':'Replies' })).text();
  const log = await (await fetch(base + '/api/rollouts', { headers:{ authorization:'Bearer ' + secrets.admin } })).json();
  assert.equal(log.rollouts.at(-1).action, 'roll back', JSON.stringify(log.rollouts.at(-1)));
  time += 86400000;
  assert.match(await cli(), /only checks from after 2026-12-01 count.*There are none yet/);
  add(1, '2026-12-02');
  assert.match(await cli(), /only checks from after 2026-12-01 count.*Sending those\n.*Gateway, Replies: (On hold|More samples needed)/s);
  assert.equal((await call('/api/promote', secrets.admin, route)).status, 409);
  add(120, '2026-12-02');
  assert.match(await cli(), /Sending those\n.*Gateway, Replies: Recommend/s);
  assert.equal((await call('/api/promote', secrets.admin, route)).status, 200);
});

test('the second calculation keeps the candidates that were tested before', async () => {
  const { sendEvidence } = require('./run'), sent = [], place = { task:'T', current:'large', candidate:'small' };
  await sendEvidence('http://127.0.0.1:1', 'x', [{ ...place, checked:100, passed:100, compared:14 }], async (url, { body }) => { sent.push(JSON.parse(body));
    return Response.json(sent.length === 1 ? { status:'Checks predate the last reset. Send newer', after:'2026-12-01' } : { status:'More samples needed' }); }, () => ({ ...place, checked:60, passed:60 }));
  assert.deepEqual(sent.map(item => [item.checked, item.compared]), [[100, 14], [60, 14]]);
});

test('missing prices keep the hold, also when the judge prefers the answer that it reads first', async t => {
  const judge = require('../src/judge'), folder = fs.mkdtempSync(path.join(os.tmpdir(), 'price-')), secrets = { client:'c'.repeat(32), admin:'a'.repeat(32) };
  // The judge gives four more points to the answer that it sees first.
  const orders = [{ candidateFirst:false, current:9, candidate:5, critical:false, reason:'' }, { candidateFirst:true, current:5, candidate:9, critical:false, reason:'' }];
  const pairs = Array.from({ length:200 }, (_, i) => ({ id:'m' + i, date:'2026-12-01', employee:'E', team:'S', task:'Replies', currentModel:'large', candidateModel:'small', messages:[{ role:'user', content:'Reply about ' + word(i) }],
    current:{ text:'Dear ' + word(i), costMicros:1000 }, candidate:{ text:'Hello ' + word(i), ...(i >= 20 && { costMicros:100 }) }, judge:{ model:'grader', rubric:'general-1', orders }, review:judge.combine(orders) }));
  const labels = pairs.map(pair => ({ id:pair.id, hash:answerHash(pair), choice:'same', critical:false })), report = judge.audit(pairs, labels);
  assert.equal(report.reports[0].checks.find(check => check.name === 'Answer order').state, 'warn');
  const { decisions } = judge.assess(pairs, labels), [sent] = evidence(decisions);
  assert.notEqual(decisions[0].status, 'Recommend');
  const gateway = createGateway(configure({ port:0, dataDir:path.join(folder, 'data'), providers:{ mock:{ url:'http://127.0.0.1:9/v1' } },
    models:{ large:{ provider:'mock', price:{ input:3, output:15 } }, small:{ provider:'mock', price:{ input:0.1, output:0.5 } } }, shadow:{ sample:0, candidates:{ large:['small'] } } }, {}), secrets, { now:() => Date.parse('2026-12-02') });
  const base = 'http://127.0.0.1:' + await gateway.listen();
  t.after(async () => { await gateway.close(); fs.rmSync(folder, { recursive:true }); });
  const call = async (url, body) => (await fetch(base + url, { method:'POST', body:JSON.stringify(body), headers:{ 'content-type':'application/json', authorization:'Bearer ' + secrets.admin } })).json();
  const reply = await call('/api/evidence', sent);
  assert.equal(reply.status, 'On hold', decisions[0].status + ' ' + JSON.stringify(reply));
  assert.match((await call('/api/promote', { task:'Replies', current:'large', candidate:'small' })).error.message, /Not enough evidence/);
});

test('a fall of one of two versions is a hold, also without prices', () => {
  const checks = require('../src/checks'), hex = n => n.toString(16).padStart(16, '0');
  const line = (i, version, outcome) => ({ type:'check', v:1, date:'2026-12-01', employee:'E', team:'S', task:'Replies', current:'large', candidate:'small', version, id:hex(i + 1), family:hex(i + 1), outcome, critical:false, basis:'person', sure:true, costMicros:null, candidateCostMicros:null });
  const list = [...Array.from({ length:100 }, (_, i) => line(i, 'v1', 'pass')), ...Array.from({ length:100 }, (_, i) => line(100 + i, 'v2', i < 50 ? 'pass' : 'fail'))];
  for (const records of [list, [...list].reverse()]) {
    const [sent] = evidence(checks.decide(records));
    assert.match(sent.hold ?? '', /Below quality target|Recent failures/, JSON.stringify(sent));
  }
  // Two good versions without prices stay without a hold. The gateway learns the prices from its own copies.
  const [good] = evidence(checks.decide(list.map(one => ({ ...one, outcome:'pass' }))));
  assert.equal(good.hold, undefined);
});
