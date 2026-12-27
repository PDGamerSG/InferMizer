'use strict';

// Calls one model and reads its reply. The bytes for the user pass through unchanged,
// while a copy is parsed for the answer text, tool calls and token counts.
const limits = { reply: 16 * 1024 * 1024, frame: 4 * 1024 * 1024 };

// `reason` is always our own wording. Provider text can hold private data, so it is only
// kept in `body`, for the user who made the request.
class Failure extends Error {
  constructor(reason, { status = 502, body, retryAfter } = {}) {
    super(reason);
    Object.assign(this, { reason, status, body, retryAfter });
  }
}

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

function flatten(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => typeof part?.text === 'string' ? part.text : '[' + (part?.type || 'attachment') + ']').join('\n');
}

// Collects one answer from a whole reply or from the parts of a stream.
function collector() {
  let text = '', usage, finished = false;
  const tools = new Map();
  return {
    add(data) {
      if (data?.usage) usage = data.usage;
      const choice = data?.choices?.find(item => (item.index ?? 0) === 0);
      if (!choice) return;
      if (choice.finish_reason) finished = true;
      const part = choice.message ?? choice.delta ?? {};
      text += flatten(part.content) || (typeof part.refusal === 'string' ? part.refusal : '');
      for (const [i, call] of (Array.isArray(part.tool_calls) ? part.tool_calls : []).entries()) {
        const key = call?.index ?? i;
        const tool = tools.get(key) ?? { name: '', arguments: '' };
        tool.name += call?.function?.name ?? '';
        tool.arguments += call?.function?.arguments ?? '';
        tools.set(key, tool);
      }
    },
    finish() { finished = true; },
    get finished() { return finished; },
    answer() {
      const cached = count(usage?.prompt_tokens_details?.cached_tokens) ?? 0;
      return { text, ...(tools.size && { tools: [...tools.values()] }),
        input: count(usage?.prompt_tokens), output: count(usage?.completion_tokens), cached };
    }
  };
}

/** USD micros. A price in USD per million tokens is also micros per token. */
function cost({ input, output, cached = 0 }, price, today = new Date().toISOString().slice(0, 10)) {
  if (price.until && today > price.until) return null; // An expired price says nothing about the cost now.
  if (input === null || output === null || cached > input) return null;
  return Math.ceil((input - cached) * price.input + cached * (price.cachedInput ?? price.input) + output * price.output - 1e-9);
}

// Splits a stream into complete events and keeps the exact text of each one.
async function* events(chunks) {
  const decoder = new TextDecoder();
  let buffer = '', searched = 0;
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    const boundary = /\r?\n\r?\n/g;
    boundary.lastIndex = Math.max(0, searched - 3);
    let start = 0;
    while (boundary.exec(buffer)) {
      yield buffer.slice(start, boundary.lastIndex);
      start = boundary.lastIndex;
    }
    buffer = buffer.slice(start);
    searched = buffer.length;
    if (buffer.length > limits.frame) throw new Failure('Reply too large');
  }
  buffer += decoder.decode();
  if (buffer) yield buffer;
}

function eventData(frame) {
  const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
  if (!data) return null;
  if (data.trim() === '[DONE]') return { done: true };
  try { return JSON.parse(data); } catch { return null; }
}

/**
 * Start one call. It resolves only when the reply is known to be usable: a whole JSON
 * reply, or the first real event of a stream. Until then the caller can try another model.
 * `hideUsage` drops the extra token count event that the gateway asked for itself.
 */
async function start(model, body, { signal, timeout, hideUsage = false }) {
  const idle = new AbortController();
  let timer;
  // The clock runs only while the provider is silent, not while a slow reader takes the reply.
  const pause = () => clearTimeout(timer);
  const wait = () => { pause(); timer = setTimeout(() => idle.abort(), timeout); };
  wait();
  const combined = AbortSignal.any([signal, idle.signal]);
  const began = performance.now();
  const answer = collector();
  let response, milliseconds = null;

  const close = () => { pause(); if (milliseconds === null) idle.abort(); };
  const translate = error => error instanceof Failure ? error
    : new Failure(signal.aborted ? 'Stopped' : idle.signal.aborted ? 'Timed out' : 'Provider unavailable',
      { status: idle.signal.aborted && !signal.aborted ? 504 : 502 });

  async function* chunks() {
    for await (const chunk of response.body) { wait(); yield chunk; }
  }
  async function whole(limit) {
    const parts = [];
    let size = 0;
    for await (const chunk of chunks()) {
      size += chunk.length;
      if (size > limit) throw new Failure('Reply too large');
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  try {
    response = await fetch(model.provider.url + '/chat/completions', { method: 'POST', redirect: 'error', signal: combined,
      headers: { 'content-type': 'application/json', ...(model.provider.key && { authorization: 'Bearer ' + model.provider.key }) },
      body: JSON.stringify({ ...body, ...model.settings, model: model.upstream }) });
    if (!response.ok) {
      const { status } = response;
      // The user's own mistakes come back with the provider's explanation. A rejected key is
      // the gateway's problem, and that message can contain part of the key.
      const explain = [400, 404, 408, 413, 422, 429].includes(status);
      const text = explain ? await whole(65536).catch(() => undefined) : undefined;
      throw new Failure('Status ' + status, { status: explain || status >= 500 ? status : 502, body: text,
        retryAfter: response.headers.get('retry-after') });
    }
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    let first = [], rest;
    if (type === 'application/json') {
      const bytes = await whole(limits.reply);
      let reply;
      try { reply = JSON.parse(bytes); } catch { throw new Failure('Invalid reply'); }
      if (!Array.isArray(reply?.choices) || !reply.choices.length) throw new Failure('Invalid reply');
      answer.add(reply);
      answer.finish();
      first = [bytes];
    } else if (type === 'text/event-stream' && response.body) {
      rest = events(chunks());
      for (;;) {
        const { value, done } = await rest.next();
        if (done) throw new Failure('Empty reply');
        first.push(value);
        const data = eventData(value);
        if (!data) continue; // A comment that keeps the connection open is not an answer.
        if (data.error || data.done) throw new Failure(data.error ? 'Provider reported an error' : 'Empty reply');
        break;
      }
    } else throw new Failure('Unsupported reply');

    const read = frame => {
      const data = eventData(frame);
      if (data?.error) throw new Failure('Provider reported an error');
      if (data?.done) answer.finish();
      else if (data) answer.add(data);
      return hideUsage && data?.usage && Array.isArray(data.choices) && !data.choices.length;
    };
    async function* output() {
      try {
        for (const piece of first) if (!rest || !read(piece)) { pause(); yield piece; wait(); }
        if (rest) for await (const piece of rest) if (!read(piece)) { pause(); yield piece; wait(); }
        if (!answer.finished) throw new Failure('Reply ended early');
        milliseconds = Math.round(performance.now() - began);
      } catch (error) { throw translate(error); } finally { close(); }
    }
    return { type, output, result() {
      const { cached, ...fields } = answer.answer();
      return { ...fields, milliseconds, costMicros: cost({ ...fields, cached }, model.price) };
    } };
  } catch (error) {
    close();
    throw translate(error);
  }
}

module.exports = { start, Failure, cost, flatten, events };
