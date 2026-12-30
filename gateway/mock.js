'use strict';

const http = require('node:http');
const { once } = require('node:events');

/**
 * A stand-in model provider for the demo and the tests. `reply(body)` returns
 * { text, tools, status, error, delay, cut, version, finish }. No key and no network are needed.
 */
async function mockProvider(reply) {
  const seen = [];
  const server = http.createServer((req, res) => answer(req, res).catch(() => {
    // A host can probe every open port with an empty request. That must not stop the program.
    if (res.headersSent) return res.destroy();
    res.writeHead(400).end();
  }));
  async function answer(req, res) {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const body = JSON.parse(Buffer.concat(parts));
    seen.push({ body, headers: req.headers });
    const { text = '', tools, status = 200, error, delay = 0, cut = false, version = body.model, finish = 'stop', usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } } = await reply(body);
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (res.destroyed) return;
    if (status !== 200) {
      res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '7' });
      return res.end(JSON.stringify({ error: { message: error ?? 'mock failure' } }));
    }
    const base = { id: 'mock', model: version };
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ...base, object: 'chat.completion', usage,
        choices: [{ index: 0, message: { role: 'assistant', content: text, ...(tools && { tool_calls: tools.map(call => ({ type: 'function', function: call })) }) }, finish_reason: finish }] }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = data => res.write('data: ' + (typeof data === 'string' ? data : JSON.stringify({ ...base, ...data })) + '\n\n');
    for (const part of text.match(/[\s\S]{1,8}/gu) ?? ['']) event({ choices: [{ index: 0, delta: { content: part }, finish_reason: null }] });
    if (cut) return res.end();
    event({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
    if (body.stream_options?.include_usage) event({ choices: [], usage });
    event('[DONE]');
    res.end();
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: 'http://127.0.0.1:' + server.address().port, seen, close() { server.close(); server.closeAllConnections(); } };
}

module.exports = { mockProvider };
