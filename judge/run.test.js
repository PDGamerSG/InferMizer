const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { client, budget, grade } = require('./run');
const { answerHash } = require('../src/judge');
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.

const pair = i => ({ id:'p' + i, date:'2026-12-01', employee:'E', team:'T', task:'Write', currentModel:'big', candidateModel:'tiny',
  messages:[{ role:'user', content:'Q ' + word(i) }], current:{ text:'answer one', costMicros:100 }, candidate:{ text:'another reply', costMicros:10 } });
const good = { text:'{"reason":"r","score_a":8,"score_b":8,"critical_a":false,"critical_b":false}', input:100, output:20 };
const run = async (pairs, ask, options = {}) => { const saved = []; const result = await grade(pairs, ask, { model:'grader', save:p => saved.push(p), ...options }); return { saved, ...result }; };

test('every pair is graded once in each order', async () => {
  const { saved, stopped } = await run([pair(1), pair(2), pair(3)], async () => good);
  assert.equal(stopped, '');
  assert.equal(saved.length, 3);
  assert.deepEqual(saved[0].judge.orders.map(o => o.candidateFirst), [false, true]);
  assert.deepEqual(saved[0].review, { current:8, candidate:8, critical:false });
});
test('exact matches cost nothing', async () => {
  const { saved } = await run([{ ...pair(1), candidate:{ text:'answer one', costMicros:1 } }], () => assert.fail());
  assert.equal(saved[0].judge, undefined);
});
test('an unreadable grade is recorded and never becomes a pass', async () => {
  const { saved } = await run([pair(1)], async () => ({ ...good, text:'I cannot' }));
  assert.equal(saved[0].judge.error, 'Unreadable grade');
  assert.equal(saved[0].review, undefined);
});
test('a wrong key stops the run without saving', async () => {
  let calls = 0;
  const { saved, stopped } = await run([pair(1), pair(2), pair(3)], async () => { calls++; throw Object.assign(new Error('status 401'), { fatal:true }); }, { parallel:1 });
  assert.equal(calls, 1);
  assert.equal(saved.length, 0);
  assert.match(stopped, /401/);
});
test('the spending limit holds with parallel calls', async () => {
  const price = { input:10, output:100 }, money = budget(price, 0.2);
  let real = 0;
  const { saved, stopped } = await run(Array.from({ length:50 }, (_, i) => pair(i)), async () => {
    await new Promise(resolve => setTimeout(resolve, 1));
    real += (good.input * price.input + good.output * price.output) / 1e6;
    return good;
  }, { money, maxTokens:500, parallel:8 });
  assert.match(stopped, /limit/);
  assert.ok(saved.length > 0 && saved.length < 50);
  assert.ok(real <= 0.2 && Math.abs(real - money.spent) < 1e-9);
});
test('a failed call is charged at its highest possible cost', () => {
  const money = budget({ input:0, output:1 }, 1);
  money.reserve([], 1000)(undefined);
  assert.equal(money.spent, 0.001);
});
test('busy servers are tried again, refused requests are not', async () => {
  const replies = [429, 503, 200], waits = [];
  const transport = async () => { const status = replies.shift(); return new Response(JSON.stringify({ choices:[{ message:{ content:'x' } }], usage:{ prompt_tokens:1, completion_tokens:2 } }), { status }); };
  const settings = { url:'http://127.0.0.1:1/v1/', model:'m', maxTokens:5 }, options = { transport, wait:async ms => { waits.push(ms); } };
  assert.deepEqual(await client(settings, options)([]), { text:'x', input:1, output:2 });
  assert.deepEqual(waits, [1000, 2000]);
  replies.push(401);
  await assert.rejects(client(settings, options)([]), error => error.fatal);
});

test('command line: grade, continue, protect and export', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-'));
  let calls = 0, auth;
  const server = http.createServer((request, response) => { calls++; auth = request.headers.authorization; request.resume();
    response.end(JSON.stringify({ choices:[{ message:{ content:good.text } }], usage:{ prompt_tokens:1, completion_tokens:1 } })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const file = name => path.join(folder, name), url = 'http://127.0.0.1:' + server.address().port + '/v1';
  const cli = (...args) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, 'run.js'), ...args], { env:{ PATH:process.env.PATH, TEST_KEY:'k1' } });
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
    child.on('close', code => resolve({ code, text }));
  });
  const base = ['--pairs', file('in'), '--out', file('out'), '--model', 'grader'];
  try {
    fs.writeFileSync(file('in'), [1, 2].map(i => JSON.stringify(pair(i))).join('\n'));
    const first = await cli(...base, '--url', url, '--key-env', 'TEST_KEY', '--csv', file('csv'));
    assert.equal(first.code, 1, 'nobody checked the judge');
    assert.match(first.text, /No CSV was written[^]*Label at least 30/);
    assert.equal(fs.existsSync(file('csv')), false);
    assert.match(first.text, /passed 2 of 2[^]*Judge: Not checked yet/);
    assert.equal(calls, 4);
    assert.equal(auth, 'Bearer k1');
    fs.appendFileSync(file('in'), '\n' + JSON.stringify(pair(3)));
    await cli(...base, '--url', url);
    assert.equal(calls, 6);

    // A changed answer and a cut last line are graded again. Everything else is kept.
    const changed = { ...pair(2), candidate:{ text:'a new reply', costMicros:10 } };
    fs.writeFileSync(file('in'), [pair(1), changed, pair(3)].map(item => JSON.stringify(item)).join('\n'));
    fs.writeFileSync(file('out'), fs.readFileSync(file('out'), 'utf8').trimEnd().slice(0, -20));
    const again = await cli(...base, '--url', url);
    assert.match(again.text, /1 pairs changed[^]*passed 3 of 3/);
    assert.equal(calls, 10);
    assert.equal(fs.readFileSync(file('out'), 'utf8').trim().split('\n').length, 3);

    fs.writeFileSync(file('many'), Array.from({ length:40 }, (_, i) => JSON.stringify(pair(i))).join('\n'));
    fs.writeFileSync(file('labels'), Array.from({ length:40 }, (_, i) => JSON.stringify({ id:'p' + i, hash:answerHash(pair(i)), choice:i ? 'same' : 'current' })).join('\n'));
    const many = ['--pairs', file('many'), '--out', file('out2'), '--model', 'grader', '--url', url, '--labels', file('labels'), '--csv', file('csv')];
    const full = await cli(...many);
    assert.equal(full.code, 0, full.text);
    assert.match(full.text, /Failed: p0\n/);
    assert.match(fs.readFileSync(file('csv'), 'utf8'), /big,tiny,40,0.004000,0.000400,40,39,0/);
    assert.match((await cli(...many)).text, /already exists/);
    fs.appendFileSync(file('in'), '\n' + JSON.stringify({ ...pair(9), candidateModel:'micro' }));
    assert.match((await cli(...base, '--url', url, '--csv', file('new'))).text, /one candidate[^]*--candidate/);
    // One candidate is exported, but both were compared, so the file must say so.
    fs.writeFileSync(file('two'), Array.from({ length:40 }, (_, i) => [pair(i), { ...pair(i), id:'m' + i, candidateModel:'micro' }]).flat().map(item => JSON.stringify(item)).join('\n'));
    const two = await cli('--pairs', file('two'), '--out', file('out3'), '--model', 'grader', '--url', url, '--labels', file('labels'), '--csv', file('csv2'), '--candidate', 'tiny');
    assert.equal(two.code, 0, two.text);
    assert.match(fs.readFileSync(file('csv2'), 'utf8'), /critical,compared\n[^]*big,tiny,40,0.004000,0.000400,40,39,0,2/);
    calls = 6;
    for (const [args, message] of [
      [[...base, '--url', 'https://api.example.com/v1'], /allow-remote/],
      [[...base, '--url', 'http://api.example.com/v1', '--allow-remote'], /https/],
      [[...base, '--url', 'https://api.example.com/v1', '--allow-remote', '--key-env', 'NONE'], /environment variable NONE/],
      [[...base, '--url', url, '--price', '1,2'], /max-usd/],
      [[...base.slice(0, -1), 'tiny', '--url', url], /own answers/],
      [[...base.slice(0, -1), 'other', '--url', url], /another judge/]
    ]) {
      const result = await cli(...args);
      assert.equal(result.code, 1);
      assert.match(result.text, message);
    }
    assert.equal(calls, 6);
  } finally { server.close(); fs.rmSync(folder, { recursive:true }); }
});
