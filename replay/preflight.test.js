'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main } = require('./run');
const { kinds, remedy } = require('./preflight');
const { mockProvider } = require('../gateway/mock');
const { configure } = require('../gateway/config');
const { prepare } = require('../gateway/upstream');
const setupPage = require('../src/setup');
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.

const secretText = 'The parcel of Asha Verma is lost near the old bridge';
const record = (id, request, content = 'Question ' + word(id)) => ({ id: 'r' + id, date: '2026-12-20', metadata: { task: id % 2 ? 'Triage' : 'Replies' },
  request: { model: 'large', messages: [{ role: 'user', content }], ...request },
  response: { model: 'large', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Fine.' } }], usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 } } });

async function open(t, reply, records) {
  const provider = await mockProvider(reply), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  t.after(() => { provider.close(); fs.rmSync(dir, { recursive: true }); });
  const file = name => path.join(dir, name), models = { large: { provider: 'p', price: { input: 3, output: 15 } }, small: { provider: 'p', price: { input: 1, output: 1 } } };
  fs.writeFileSync(file('logs.jsonl'), records.map(item => JSON.stringify(item)).join('\n'));
  const log = [], config = { providers: { p: { url: provider.url } }, models };
  return { log, dir, provider, models, async run(...extra) {
    fs.writeFileSync(file('config.json'), JSON.stringify(config));
    log.length = 0;
    provider.seen.length = 0;
    await main(['--traces', file('logs.jsonl'), '--config', file('config.json'), '--task-from', 'metadata.task', '--candidates', 'small', '--out', file('pairs.jsonl'), ...extra], { print: line => log.push(line), env: {} });
  } };
}

// Refuses a temperature and the older name of the token limit, and thinks until a small limit is used up.
const strict = body => body.temperature !== undefined ? { status: 400, error: "Unsupported parameter: 'temperature' is not supported with this model." }
  : body.max_tokens !== undefined ? { status: 400, error: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." }
    : body.max_completion_tokens < 50 ? { text: '', finish: 'length', usage: { prompt_tokens: 50, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 20 } } } : { text: 'Fine.' };

test('names each kind of request that the new model refuses, with a change that helps', async t => {
  const g = await open(t, strict, [...Array.from({ length: 6 }, (_, i) => record(i, { temperature: 0.2 })), record(7, { max_tokens: 300 }), record(8, { max_completion_tokens: 20 }), record(9, {}), record(11, {})]);
  await assert.rejects(g.run('--preflight'), /Fix the 3 problems above/);
  const text = g.log.join('\n');
  assert.equal(g.provider.seen.length, 3 + 1 + 1 + 2, 'up to three calls for each kind');
  assert.match(text, /small: 1 of 4 kinds work/);
  assert.match(text, /6 requests \(temperature 0\.2\) of Replies, Triage, in 3 of 3 examples\. Refused with status 400\. The provider says: Unsupported parameter: 'temperature'/);
  assert.match(text, /Try "drop": \["temperature"\]/);
  assert.match(text, /Try "limitField": "max_completion_tokens"/);
  assert.match(text, /Gave no answer at the token limit of the request\. It used 20 tokens to think first/);
  assert.equal(fs.existsSync(path.join(g.dir, 'pairs.jsonl')), false, 'nothing is compared yet');

  Object.assign(g.models.small, { drop: ['temperature'], limitField: 'max_completion_tokens' });
  await assert.rejects(g.run('--preflight'), /Fix the problem above/);
  g.models.small.settings = { max_completion_tokens: 200 };
  await g.run('--preflight');
  assert.match(g.log.join('\n'), /Every kind of request works/);
  await g.run();
  assert.ok(g.provider.seen.every(({ body }) => body.temperature === undefined && body.max_tokens === undefined));
});
test('never prints the text of a request, also when the provider repeats it', async t => {
  const g = await open(t, () => ({ status: 400, error: 'Bad input: ' + secretText }), [record(1, {}, secretText)]);
  await assert.rejects(g.run('--preflight'));
  assert.ok(!g.log.join('\n').includes('Asha'));
  assert.match(g.log.join('\n'), /explanation is hidden/);
});
test('finds an empty answer, and stops before it costs more than allowed', async t => {
  const g = await open(t, () => ({ text: '' }), [record(1, {})]);
  await assert.rejects(g.run('--preflight'), /Fix the problem/);
  assert.match(g.log.join('\n'), /empty answer with status 200/);
  await assert.rejects(g.run('--preflight', '--max-usd', '0.000001'), /more than --max-usd/);
  assert.equal(g.provider.seen.length, 0);
});
test('a cut answer fails the comparison, because the recorded one was complete', async t => {
  const g = await open(t, () => ({ text: 'Fine', finish: 'length' }), [record(1, {}), record(3, {})]);
  await g.run();
  assert.match(g.log.join('\n'), /0 of 2 passed, 2 failed/);
});
test('finds a problem that only some examples show', async t => {
  let n = 0;
  const g = await open(t, () => ++n === 2 ? { text: '', finish: 'length' } : { text: 'Fine.' }, [1, 3, 5, 7].map(id => record(id, { max_tokens: 20 }, 'x'.repeat(id))));
  await assert.rejects(g.run('--preflight'), /Fix the problem/);
  assert.match(g.log.join('\n'), /in 1 of 3 examples\. Gave no answer at the token limit/);
});
test('two schemas are two kinds, and the longest request is always an example', () => {
  const schema = name => ({ response_format: { type: 'json_schema', json_schema: { name: 'a', strict: true, schema: { type: 'object', properties: { [name]: {} } } } } });
  const list = [['a', 'short'], ['b', 'x'], ['a', 'a much longer question']].map(([name, content]) => ({ task: 'T', request: { messages: [{ role: 'user', content }], ...schema(name) } }));
  const found = kinds(list);
  assert.deepEqual(found.map(kind => [kind.name, kind.count]), [['JSON schema (strict)', 2], ['JSON schema (strict)', 1]]);
  assert.equal(found[0].examples[0].messages[0].content, 'a much longer question');
  assert.equal(remedy('The value of seed is wrong', { temperature: 1 }), '');
});
test('the gateway leaves out refused settings and renames the token limit', () => {
  const model = (extra, settings) => ({ providers: { p: { url: 'http://127.0.0.1:1/v1' } }, models: { a: { provider: 'p', price: { input: 1, output: 1 }, ...(settings && { settings }), ...extra } } });
  const sent = (extra, body, settings) => { const { model: _, ...rest } = prepare(configure(model(extra, settings)).models.get('a'), body); return rest; };
  assert.deepEqual(sent({ drop: ['temperature'] }, { temperature: 1, seed: 2 }), { seed: 2 });
  assert.deepEqual(sent({ limitField: 'max_completion_tokens' }, { max_tokens: 9 }), { max_completion_tokens: 9 });
  assert.deepEqual(sent({ limitField: 'max_tokens' }, { max_completion_tokens: 9 }, { max_completion_tokens: 5 }), { max_tokens: 5 });
  assert.deepEqual(sent({ limitField: 'max_tokens' }, {}), {});
  for (const [extra, settings] of [[{ drop: ['tools'] }], [{ drop: 'temperature' }], [{ drop: ['seed', 'seed'] }], [{ limitField: 'tokens' }], [{ drop: ['temperature'] }, { temperature: 0 }]]) {
    assert.throws(() => configure(model(extra, settings)), /drop|limitField/);
    assert.ok(setupPage.check(model(extra, settings)).length, 'the setup page agrees');
  }
  assert.deepEqual(setupPage.check(model({ drop: ['temperature'], limitField: 'max_completion_tokens' })), []);
});
