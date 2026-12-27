'use strict';

const { randomUUID } = require('node:crypto');
const { start, flatten } = require('./upstream');

const largest = 256 * 1024; // Characters of one request or answer. Bounds the memory of a full queue.

function transcript(messages) {
  return messages.map(message => {
    const calls = (Array.isArray(message?.tool_calls) ? message.tool_calls : [])
      .map(call => '[tool call] ' + call?.function?.name + '(' + (call?.function?.arguments ?? '') + ')');
    return { role: String(message?.role), content: [flatten(message?.content), ...calls].filter(Boolean).join('\n') };
  });
}

/**
 * Copies sampled requests to candidate models after the user has the answer. The queue and
 * the number of workers are fixed. When the queue is full, the copy is dropped.
 */
function shadow({ settings, models, timeout, budget, onPair, random = Math.random, now = () => new Date() }) {
  const queue = [], stop = new AbortController(), idle = [];
  const counts = { sampled: 0, completed: 0, failed: 0, dropped: 0, overBudget: 0, tooLarge: 0 };
  let running = 0;

  // One choice per request only: a second choice has no partner to compare with.
  const sample = (model, body) => Boolean(settings.candidates[model]?.length) && (body.n ?? 1) === 1 && random() < settings.sample;

  function enqueue({ tags, body, model, answer }) {
    counts.sampled++;
    const { stream, stream_options, ...request } = body;
    const size = JSON.stringify(request).length;
    if (size > largest || JSON.stringify(answer).length > largest) { counts.tooLarge++; return; }
    for (const candidate of settings.candidates[model]) {
      if (queue.length >= settings.queue || stop.signal.aborted) { counts.dropped++; continue; }
      queue.push({ tags, request, size, model, candidate, answer });
    }
    work();
  }

  function work() {
    while (running < settings.workers && queue.length) {
      running++;
      run(queue.shift()).catch(() => { counts.failed++; }).finally(() => { running--; work(); });
    }
    if (!running && !queue.length) for (const resolve of idle.splice(0)) resolve();
  }

  async function run({ tags, request, size, model, candidate, answer }) {
    const target = models.get(candidate);
    // One token is at least one byte, so the request size is a safe upper limit for its tokens.
    const longest = Math.max(request.max_completion_tokens ?? 0, target.settings?.max_tokens ?? request.max_tokens ?? 0);
    const output = Number.isSafeInteger(longest) && longest > 0 ? longest : 4096;
    const ticket = budget.reserve(Math.ceil(Buffer.byteLength(JSON.stringify(request)) * target.price.input + output * target.price.output));
    if (!ticket) { counts.overBudget++; return; }
    let result, spent = null;
    try {
      const reply = await start(target, request, { signal: stop.signal, timeout });
      for await (const _ of reply.output()) { /* Read to the end. */ }
      result = reply.result();
      spent = result.costMicros;
    } catch (error) {
      if (stop.signal.aborted) return; // Says nothing about the candidate.
      // A refused call is free. After a timeout the provider may still charge for the work.
      if (error.reason?.startsWith('Status ')) spent = 0;
      result = { text: '', error: error.reason ?? 'Call failed', input: null, output: null, milliseconds: null, costMicros: null };
      counts.failed++;
    } finally { budget.settle(ticket, spent); }
    counts.completed++;
    onPair({ id: randomUUID(), date: now().toISOString().slice(0, 10), ...tags, currentModel: model, candidateModel: candidate,
      messages: transcript(request.messages), current: answer, candidate: result });
  }

  return {
    sample, enqueue,
    status: () => ({ ...counts, waiting: queue.length, running }),
    settled: () => running || queue.length ? new Promise(resolve => idle.push(resolve)) : Promise.resolve(),
    stop() { counts.dropped += queue.length; queue.length = 0; stop.abort(); }
  };
}

module.exports = { shadow };
