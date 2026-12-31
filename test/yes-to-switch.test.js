'use strict';

// From a yes on the page First decision to a running switch, a weekly reading of the gateway's own answers, and the way
// back. All data is invented and the models are simulated.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const page = require('./start-page');
const setup = require('../src/setup');
const { story } = require('../evaluation/story');
const { main } = require('../gateway/ctl');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway/index');
const { mockProvider } = require('../gateway/mock');

const find = (node, name) => node?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child, name)), undefined);
const secrets = { client: 'c'.repeat(32), admin: 'a'.repeat(32) }, env = { INFERMIZER_ADMIN_TOKEN: secrets.admin };
const read = at => { for (let n = 0; !at.raw('read').hidden && n < 200; n++) { const [a, b] = ['a', 'b'].map(side => /\$\d/.test(at.raw(side).textContent)); at.choose(a === b ? 'same' : a ? 'a' : 'b'); } at.raw('stop').events.click(); };

test('a yes on the page becomes a switch without typing a name or a number again', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'yes-')), file = name => path.join(folder, name), today = new Date().toISOString().slice(0, 10), said = [];
  const { costs, first } = story(today), at = page({ today });
  await at.enter(costs);
  await at.open('answers', first.replaceAll(/\d{4}-\d\d-\d\d/g, today));
  read(at);
  assert.match(at.raw('decision').text, /Switch to Small/);
  find(at.raw('next'), 'Download the checks file').events.click();
  fs.writeFileSync(file('checks.jsonl'), at.saved.at(-1));
  // The link of the page fills in the names of the setup form.
  const link = find(at.raw('next'), 'Set up the gateway').attributes.href, given = setup.fromAddress(link.slice(link.indexOf('#')));
  assert.deepEqual(given, { task: 'Refund replies', current: 'Large', candidate: 'Small' });

  let good = true, number = 0;
  const provider = await mockProvider(body => ({ text: body.model === 'large-id' ? 'We sent $20 back today.' : good ? 'Your $20 is on its way.' : 'Your refund is on its way.', ...(body.model === 'small-id' && !good && { status: 500 }) }));
  const gateway = createGateway(configure({ port: 0, dataDir: file('data'), providers: { mock: { url: provider.url } },
    models: { [given.current]: { provider: 'mock', model: 'large-id', price: { input: 3, output: 15 } }, [given.candidate]: { provider: 'mock', model: 'small-id', price: { input: 0.2, output: 1 } } },
    shadow: { sample: 0, candidates: { [given.current]: [given.candidate] }, storeAnswers: true }, rollout: { steps: [0.5, 1], requests: 5, stepSeconds: 0, latencyRatio: 0, split: 'random', recheck: 1 } }, {}), secrets, { random: () => 0 });
  const port = await gateway.listen(), run = (...args) => { said.length = 0; return main([...args, '--port', String(port)], { env, print: text => said.push(text) }); };
  t.after(async () => { await gateway.close(); provider.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const ask = async () => { const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', body: JSON.stringify({ model: given.current, messages: [{ role: 'user', content: 'Question ' + (++number).toString(26).replace(/\d/g, d => 'qrstuvwxyz'[d]) }] }),
    headers: { authorization: 'Bearer ' + secrets.client, 'content-type': 'application/json', 'x-infermizer-employee': 'P1', 'x-infermizer-team': 'S', 'x-infermizer-task': given.task } }); await response.text(); return response.headers.get('x-infermizer-model'); };

  assert.equal(await ask(), 'Large');
  await assert.rejects(run('promote', '--task', given.task, '--current', 'Large', '--candidate', 'Small'), /Not enough evidence/);
  await run('evidence', '--checks', file('checks.jsonl'));
  assert.match(said.join('\n'), /Refund replies, Large to Small: 69 of 70 good\. Recommend/);
  // The printed command works as it is.
  const command = said.join('\n').split('\n').at(-1), args = [...command.matchAll(/'([^']*)'|(\S+)/g)].map(match => match[1] ?? match[2]).slice(2);
  said.length = 0;
  await main(args, { env, print: text => said.push(text) });
  assert.match(said[0], /Started at 50%/);
  for (let i = 0; i < 30; i++) await ask();
  await gateway.settled();
  assert.equal(await ask(), 'Small');
  await run('status');
  assert.match(said.join(), /Refund replies: 100% on Small instead of Large/);

  // The weekly reading uses the gateway's own answers. The page knows the names.
  at.raw('switched').value = today;
  await at.raw('switch').events.submit({ preventDefault() {} });
  await at.open('answers', fs.readFileSync(file('data/pairs.jsonl'), 'utf8'));
  assert.equal(at.raw('readProblem').hidden, true, at.raw('readProblem').textContent);
  assert.match(at.raw('count').textContent, /left/);
  // The answers from the table had no version. Nobody but the user can know if it was the same one.
  assert.equal(at.raw('version').hidden, false);
  assert.match(at.raw('versionText').textContent, /version small-id of Small.*same one/);
  read(at);
  assert.match(at.raw('watchText').text, /Go back to Large.*version small-id.*approval was for answers without a version/);
  at.raw('sameVersion').events.click();
  assert.equal(at.raw('version').hidden, true);
  // The answer goes into the checks file, so the gateway does not count the older answers as unknown.
  find(at.raw('next'), 'Download the checks file').events.click();
  const versions = at.saved.at(-1).trim().split('\n').map(line => JSON.parse(line)).filter(line => line.type === 'check').map(line => line.version);
  assert.deepEqual([...new Set(versions)], ['small-id']);
  assert.match(at.raw('watchText').text, /0 of the \d+ answers since the switch were bad/);

  good = false;
  for (let i = 0; i < 12; i++) await ask();
  assert.equal(await ask(), 'Large', 'failures send all requests back');
  // The old model also answers when a single call fails. So look at the switch itself, and at who is asked.
  await run('status');
  assert.match(said.join('\n'), /No switch is running/);
  await run('log');
  assert.match(said.join('\n'), /roll back 0%/);
  const asked = provider.seen.filter(({ body }) => body.model === 'small-id').length;
  for (let i = 0; i < 10; i++) await ask();
  assert.equal(provider.seen.filter(({ body }) => body.model === 'small-id').length, asked, 'nobody asks the smaller model any more');
});

test('other model names in the gateway are named once, and a file with a serious mistake stops the switch', async t => {
  const { main: ctl } = require('../gateway/ctl'), http = require('node:http'), got = [], folder = fs.mkdtempSync(path.join(os.tmpdir(), 'names-'));
  const server = http.createServer(async (request, response) => { let text = ''; for await (const part of request) text += part; if (request.method === 'GET') return response.end('{}'); got.push(JSON.parse(text)); response.end(JSON.stringify({ status: JSON.parse(text).critical ? 'Critical failure' : 'Recommend' })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); fs.rmSync(folder, { recursive: true }); });
  const port = String(server.address().port), said = [], run = (...args) => ctl(['evidence', '--port', port, ...args], { env, print: text => said.push(text) });
  const checks = require('../src/checks'), line = (task, i, critical = false) => ({ type: 'check', v: 1, date: '2026-12-01', employee: 'P', team: 'S', task, current: 'Large', candidate: 'Small', id: (task.length * 1000 + i).toString(16).padStart(16, '0'), family: (task.length * 1000 + i).toString(16).padStart(16, '0'),
    outcome: critical ? 'fail' : 'pass', critical, basis: 'person', sure: true, costMicros: 1000, candidateCostMicros: 100 });
  const list = [...Array.from({ length: 60 }, (_, i) => line('Refund', i)), ...Array.from({ length: 60 }, (_, i) => line('Notes', i, i === 7))];
  fs.writeFileSync(path.join(folder, 'c.jsonl'), checks.file(list));
  const file = path.join(folder, 'c.jsonl');
  await assert.rejects(run('--checks', file, '--current', 'gpt-big'), /several tasks/);
  await run('--checks', file, '--task', 'refund', '--current', 'gpt-big', '--candidate', 'gpt-small');
  assert.deepEqual([got[0].task, got[0].current, got[0].candidate, got[0].checked], ['Refund', 'gpt-big', 'gpt-small', 60]);
  assert.match(said.join('\n'), /promote --task 'Refund' --current 'gpt-big' --candidate 'gpt-small' --port/);
  said.length = 0;
  await run('--checks', file, '--task', 'Notes');
  assert.match(said.join('\n'), /Critical failure/);
  assert.doesNotMatch(said.join('\n'), /promote/);
  await assert.rejects(run('--checks', file, '--task', 'Other'), /no answers for the task Other/);
});
