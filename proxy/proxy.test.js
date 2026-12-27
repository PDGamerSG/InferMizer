'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const { handler, config } = require('./index');

const env = {
  OPENAI_API_KEY: 'test-only-upstream',
  INFERMIZER_PROXY_TOKEN: 'x'.repeat(48),
  INFERMIZER_EMPLOYEE: 'user-22',
  INFERMIZER_TEAM: 'Product',
  INFERMIZER_TASK: 'Code review'
};
const settings = config(env);
const answer = {
  model: 'test-model', status: 'completed', id: 'private-id', output: ['sensitive'],
  usage: { input_tokens: 24, output_tokens: 9, input_tokens_details: { cached_tokens: 4 },
    output_tokens_details: { reasoning_tokens: 3 } }
};
const counts = {
  model: 'test-model', inputTokens: 24, cachedInputTokens: 4, outputTokens: 9, reasoningTokens: 3
};
const event = 'data: ' + JSON.stringify({ type: 'response.completed', response: answer }) + '\r\n\r\n';

async function simulate({ change, status = 200, type = 'application/json', split, failure,
  data = JSON.stringify(answer) } = {}) {
  const records = [], chunks = [];
  const req = Object.assign(Readable.from(['{"input":"private"}']), {
    url: '/v1/responses', method: 'POST', headers: {
      authorization: 'Bearer ' + settings.token, 'content-type': 'application/json; charset=UTF-8',
      cookie: 'private', 'x-user': 'sensitive'
    }
  });
  change?.(req);
  const res = Object.assign(new EventEmitter(), {
    writeHead(code, headers) { this.status = code; this.headers = headers; this.headersSent = true; },
    write(chunk) { chunks.push(chunk); return true; },
    end(text) { if (text) chunks.push(Buffer.from(text)); },
    destroy() { this.destroyed = true; }
  });
  let sent;
  await handler(settings, record => records.push(record), async (url, opts) => {
    sent = { url, opts, body: await new Response(opts.body).text() };
    if (failure) throw new Error('secret');
    const body = split ? new ReadableStream({ start(controller) {
      for (const byte of Buffer.from(data)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } }) : data;
    return new Response(body, { status, headers: { 'content-type': type, 'set-cookie': 'secret' } });
  })(req, res);
  return { res, sent, records, output: Buffer.concat(chunks).toString() };
}

test('requires distinct secrets and explicit labels', () => {
  assert.throws(() => config({ ...env, OPENAI_API_KEY: env.INFERMIZER_PROXY_TOKEN }));
  assert.throws(() => config({ ...env, INFERMIZER_TASK: '' }));
  assert.throws(() => config({ ...env, INFERMIZER_PROXY_TOKEN:'short' }));
});

test('fixed destination, separate credentials, no forwarded client headers', async () => {
  const { sent, res, output, records } = await simulate();
  assert.equal(sent.url,'https://api.openai.com/v1/responses');
  assert.equal(sent.opts.redirect, 'error');
  assert.deepEqual(sent.opts.headers, {
    authorization:'Bearer test-only-upstream', 'content-type':'application/json'
  });
  assert.equal(sent.body,'{"input":"private"}');
  assert.equal(res.status, 200);
  assert.equal(res.headers['set-cookie'],undefined);
  assert.equal(output, JSON.stringify(answer));
  assert.match(records[0].date,/^\d{4}-\d\d-\d\d$/);
  assert.deepEqual(records, [{ date:records[0].date, ...settings.tags, ...counts }]);
});

test('SSE survives single-byte framing, emoji, repeated completions and comments', async () => {
  const data = ': 🐈\n\ndata: {"type":"response.created"}\n\n' + event + event + 'data: [DONE]\n\n';
  const { output, records } = await simulate({ data, split:true, type:'text/event-stream; charset=utf-8' });
  assert.equal(output, data);
  assert.deepEqual(records, [{ date:records[0].date, ...settings.tags, ...counts }]);
});

test('oversized event does not prevent later usage from being observed', async () => {
  const data = 'data: ' + 'a'.repeat(5*1024*1024) + '\n\n' + event;
  const { output, records } = await simulate({ data, type:'text/event-stream' });
  assert.equal(output.length, data.length);
  assert.equal(records.length,1);
});

for (const [description, change, code] of [
  ['missing token', req => delete req.headers.authorization,401],
  ['incorrect token', req => req.headers.authorization = 'Bearer ' + 'y'.repeat(48),401],
  ['unknown endpoint', req => req.url = '/v1/models',404],
  ['incorrect method', req => req.method = 'GET',404],
  ['compressed input', req => req.headers['content-encoding']='gzip',415]
]) test(description + ' never reaches upstream', async () => {
  const { sent, res, records } = await simulate({ change });
  assert.equal(sent,undefined);
  assert.equal(res.status,code);
  assert.equal(records.length,0);
});

test('incomplete, malformed and inconsistent counts produce no record', async () => {
  for (const data of ['invalid', JSON.stringify({...answer,status:'failed'}),
    JSON.stringify({...answer,usage:{...answer.usage,input_tokens:1}})]) {
    const result = await simulate({ data });
    assert.equal(result.output,data);
    assert.equal(result.records.length,0);
  }
});

test('transport failures and upstream errors omit sensitive details', async () => {
  for (const input of [{ failure:true }, { status:429, data:'secret' }]) {
    const result = await simulate(input);
    assert.equal(result.res.status,input.status || 502);
    assert.equal(result.records.length,0);
    assert.ok(!result.output.includes('secret'));
  }
});
