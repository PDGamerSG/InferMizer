'use strict';

const http = require('node:http');
const { once } = require('node:events');
const { timingSafeEqual } = require('node:crypto');
const { observer } = require('./usage');

const endpoint = 'https://api.openai.com/v1/responses';

function config(env) {
  const apiKey = env.OPENAI_API_KEY;
  const token = env.INFERMIZER_PROXY_TOKEN;
  if (!apiKey || !token || apiKey === token || !/^[A-Za-z0-9._~-]{32,256}$/.test(token)) {
    throw new Error('Set OPENAI_API_KEY and a distinct INFERMIZER_PROXY_TOKEN of 32–256 URL-safe characters.');
  }
  const tags = {};
  for (const field of ['employee', 'team', 'task']) {
    const name = 'INFERMIZER_' + field.toUpperCase();
    const label = env[name]?.trim();
    if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
      throw new Error('Set a short, single-line label for ' + name);
    }
    tags[field] = label;
  }
  return { apiKey, token, tags };
}

function fail(res, status, message) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ error: { message } }));
}

function handler(settings, emit, transport = fetch) {
  const expected = Buffer.from('Bearer ' + settings.token);
  return async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses') return fail(res, 404, 'Unsupported route');
    const provided = Buffer.from(req.headers.authorization || '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return fail(res, 401, 'Invalid local proxy token');
    }
    if (req.headers['content-encoding'] ||
        req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return fail(res, 415, 'Expected uncompressed JSON');
    }

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]);
    res.once('close', () => controller.abort());
    try {
      const upstream = await transport(endpoint, {
        method: 'POST', body: req, duplex: 'half', redirect: 'error', signal,
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + settings.apiKey
        }
      });
      if (!upstream.ok) {
        await upstream.body?.cancel();
        return fail(res, upstream.status, 'Upstream request failed');
      }
      const type = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (!upstream.body || !['application/json', 'text/event-stream'].includes(type)) {
        await upstream.body?.cancel();
        return fail(res, 502, 'Unsupported upstream response');
      }
      const monitor = observer(type === 'text/event-stream', usage => emit({
        date: new Date().toISOString().slice(0, 10), ...settings.tags, ...usage
      }));
      res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-store' });
      for await (const chunk of upstream.body) {
        if (!res.write(chunk)) await once(res, 'drain', { signal });
        monitor.push(chunk);
      }
      monitor.end();
      res.end();
    } catch {
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) fail(res, 502, 'Upstream unavailable');
    }
  };
}

if (require.main === module) {
  const route = handler(config(process.env), event => console.log(JSON.stringify(event)));
  http.createServer(route).listen(8787, '127.0.0.1', () => {
    console.error('InferMizer listening on http://127.0.0.1:8787/v1');
  });
}

module.exports = { config, handler };
