'use strict';

// Calls one model and reads its reply. The bytes for the user pass through unchanged,
// while a copy is parsed for the answer text, tool calls and token counts.
// Only short answers are compared, so a long one is passed on but not collected to its end.
const limits = { reply: 16 * 1024 * 1024, frame: 4 * 1024 * 1024, collected: 1024 * 1024 };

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
  let text = '', usage, version, finished = false, cut = false, size = 0;
  const tools = new Map();
  return {
    add(data) {
      if (data?.usage) usage = data.usage;
      // The model that the provider says it used. It is stored and shown, so only a plain name counts.
      if (typeof data?.model === 'string' && /^[\w.:/@+-]{1,120}$/.test(data.model)) version = data.model;
      const choice = data?.choices?.find(item => (item.index ?? 0) === 0);
      if (!choice) return;
      if (choice.finish_reason) finished = true;
      if (choice.finish_reason === 'length') cut = true;
      const part = choice.message ?? choice.delta ?? {};
      if (size > limits.collected) return;
      const added = flatten(part.content) || (typeof part.refusal === 'string' ? part.refusal : '');
      text += added;
      size += added.length;
      const calls = Array.isArray(part.tool_calls) ? part.tool_calls : part.function_call ? [{ function: part.function_call }] : [];
      for (const [i, call] of calls.entries()) {
        const key = call?.index ?? i;
        const tool = tools.get(key) ?? { name: '', arguments: '' };
        tool.name += call?.function?.name ?? '';
        tool.arguments += call?.function?.arguments ?? '';
        size += call?.function?.arguments?.length ?? 0;
        tools.set(key, tool);
      }
    },
    finish() { finished = true; },
    get finished() { return finished; },
    answer() {
      const cached = count(usage?.prompt_tokens_details?.cached_tokens) ?? 0, thinking = count(usage?.completion_tokens_details?.reasoning_tokens);
      return { text, ...(tools.size && { tools: [...tools.values()] }),
        input: count(usage?.prompt_tokens), output: count(usage?.completion_tokens), cached,
        // Part of `output`: tokens that the user pays for and never sees.
        ...(thinking && { thinking }), ...(version && { version }), ...(cut && { cut }) };
    }
  };
}

const empty = ({ text, tools }) => !text.trim() && !tools?.length;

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

/** The request as this model receives it. Newer models accept only one of the two length limits, so a configured one replaces both. */
function prepare({ settings = {}, upstream, drop = [], limitField }, body) {
  const sent = { ...body, ...settings, model: upstream };
  // Some models refuse a setting that others need. It is left out, and the checks judge the result.
  for (const name of drop) delete sent[name];
  if (settings.max_tokens !== undefined && settings.max_completion_tokens === undefined) delete sent.max_completion_tokens;
  if (settings.max_completion_tokens !== undefined && settings.max_tokens === undefined) delete sent.max_tokens;
  if (limitField) {
    const limit = sent[limitField] ?? sent.max_completion_tokens ?? sent.max_tokens;
    delete sent.max_tokens;
    delete sent.max_completion_tokens;
    if (limit !== undefined) sent[limitField] = limit;
  }
  return sent;
}

// The highest likely cost of one call. One token is at least one byte.
function highest(model, body) {
  const sent = prepare(model, body), output = Math.max(sent.max_completion_tokens ?? 0, sent.max_tokens ?? 0) || 4096;
  return Math.ceil(Buffer.byteLength(JSON.stringify(sent)) * Math.max(model.price.input, model.price.cachedInput ?? 0) + output * model.price.output);
}

/**
 * Start one call. It resolves only when the reply is known to be usable: a whole JSON
 * reply, or the first real event of a stream. Until then the caller can try another model.
 * `hideUsage` drops the extra token count event that the gateway asked for itself.
 * `needed` treats a whole reply without an answer as a failure.
 */
async function start(model, body, { signal, timeout, hideUsage = false, needed = false }) {
  const idle = new AbortController();
  let timer, left = timeout, since;
  // The clock runs only while the provider owes data, not while a slow reader takes the reply.
  // A comment that keeps the connection open is not data, so it gives no extra time.
  const pause = () => { clearTimeout(timer); left -= performance.now() - since; };
  const wait = (time = left) => { left = time; since = performance.now(); timer = setTimeout(() => idle.abort(), Math.max(0, left)); };
  wait();
  const combined = AbortSignal.any([signal, idle.signal]);
  const began = performance.now();
  const answer = collector();
  let response, milliseconds = null;

  const close = () => { pause(); if (milliseconds === null) idle.abort(); };
  const translate = error => error instanceof Failure ? error
    : new Failure(signal.aborted ? 'Stopped' : idle.signal.aborted ? 'Timed out' : 'Provider unavailable',
      { status: idle.signal.aborted && !signal.aborted ? 504 : 502 });

  async function whole(limit) {
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new Failure('Reply too large');
      parts.push(chunk);
    }
    return Buffer.concat(parts);
  }

  try {
    response = await fetch(model.provider.url + '/chat/completions', { method: 'POST', redirect: 'error', signal: combined,
      headers: { 'content-type': 'application/json', ...(model.provider.key && { authorization: 'Bearer ' + model.provider.key }) },
      body: JSON.stringify(prepare(model, body)) });
    if (!response.ok) {
      const { status } = response;
      // The user's own mistakes come back with the provider's explanation. A rejected key is
      // the gateway's problem, and that message can contain part of the key.
      const explain = [400, 404, 408, 413, 422, 429].includes(status);
      let text = explain ? await whole(65536).catch(() => undefined) : undefined;
      const { key } = model.provider;
      if (key && text?.includes(key)) text = Buffer.from(text.toString().replaceAll(key, '[key removed]'));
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
      if (needed && empty(answer.answer())) throw new Failure('Empty answer');
      answer.finish();
      first = [bytes];
    } else if (type === 'text/event-stream' && response.body) {
      rest = events(response.body);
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

    const read = data => {
      if (data?.error) throw new Failure('Provider reported an error');
      if (data?.done) answer.finish();
      else if (data) answer.add(data);
      return hideUsage && data?.usage && Array.isArray(data.choices) && !data.choices.length;
    };
    async function* output() {
      try {
        for (const piece of first) if (!rest || !read(eventData(piece))) { pause(); yield piece; wait(timeout); }
        if (rest) for await (const piece of rest) {
          const data = eventData(piece), hidden = read(data);
          pause();
          if (!hidden) yield piece;
          wait(data ? timeout : left);
        }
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

module.exports = { start, prepare, highest, Failure, cost, flatten, events, empty };
