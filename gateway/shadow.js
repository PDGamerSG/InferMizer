'use strict';

const { randomUUID } = require('node:crypto');
const { start, prepare, flatten, empty } = require('./upstream');

const largest = 256 * 1024; // Characters of one request or answer. Bounds the memory of a full queue.

function transcript(messages) {
  return messages.map(message => {
    const calls = (Array.isArray(message?.tool_calls) ? message.tool_calls : [])
      .map(call => '[tool call] ' + call?.function?.name + '(' + (call?.function?.arguments ?? '') + ')');
    return { role: String(message?.role), content: [flatten(message?.content), ...calls].filter(Boolean).join('\n') };
  });
}

// Images, audio and files have a token count that the request size does not show.
const attachments = messages => messages.reduce((sum, message) => sum +
  (Array.isArray(message?.content) ? message.content.filter(part => typeof part?.text !== 'string').length : 0), 0);

/**
 * Copies sampled requests to candidate models after the user has the answer. Once a switch is
 * complete, a small sample goes the other way, to the old model. The queue and the number of
 * workers are fixed. When the queue is full, the copy is dropped.
 */
function shadow({ settings, recheck = 0, hopeless = () => false, models, timeout, budget, onPair, random = Math.random, now = () => new Date() }) {
  const queue = [], stop = new AbortController(), idle = [];
  const counts = { sampled: 0, completed: 0, failed: 0, dropped: 0, overBudget: 0, tooLarge: 0, unpriced: 0, spared: 0, setupErrors: 0 };
  let running = 0, problem;

  // One choice per request only: a second choice has no partner to compare with.
  const sample = (model, body) => Boolean(settings.candidates[model]?.length) && (body.n ?? 1) === 1 && random() < settings.sample;
  const sampleBack = body => (body.n ?? 1) === 1 && random() < recheck;

  // With `candidate`, that model already answered, and the copy goes to the old model.
  function enqueue({ tags, body, model, answer, candidate: served, stamp }) {
    counts.sampled++;
    const { stream, stream_options, ...request } = body;
    const size = JSON.stringify(request).length;
    if (size > largest || JSON.stringify(answer).length > largest) { counts.tooLarge++; return; }
    for (const candidate of served ? [served] : settings.candidates[model]) {
      // Its share of the daily cap goes to the others. One copy in twenty still shows a better version.
      if (!served && hopeless(tags.task, model, candidate) && random() >= 0.05) { counts.spared++; continue; }
      if (queue.length >= settings.queue || stop.signal.aborted) { counts.dropped++; continue; }
      queue.push({ tags, request, model, candidate, answer, stamp, back: Boolean(served) });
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

  async function run({ tags, request, model, candidate, answer, stamp, back }) {
    const target = models.get(back ? model : candidate), parts = attachments(request.messages);
    if (parts && target.price.attachment === undefined) { counts.unpriced++; return; }
    // One token is at least one byte, so the request size is a safe upper limit for its tokens.
    const sent = prepare(target, request), longest = Math.max(sent.max_completion_tokens ?? 0, sent.max_tokens ?? 0);
    const output = Number.isSafeInteger(longest) && longest > 0 ? longest : 4096;
    const ticket = budget.reserve(Math.ceil(Buffer.byteLength(JSON.stringify(request)) * target.price.input + output * target.price.output + parts * (target.price.attachment ?? 0) * 1e6));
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
      // A wrong key or model ID, an empty account and a rate limit say nothing about quality.
      if (/^Status (401|402|403|404|429)$/.test(error.reason)) {
        counts.setupErrors++;
        problem = target.name + ': ' + error.reason;
        return;
      }
      result = { text: '', error: error.reason ?? 'Call failed', input: null, output: null, milliseconds: null, costMicros: null };
      counts.failed++;
      if (back) return; // The old model failed, not the one under test.
    } finally { budget.settle(ticket, spent); }
    const current = back ? result : answer, trial = back ? answer : result;
    if (trial.cut && !current.cut) trial.error = 'Cut off at the token limit';
    else if (!trial.cut && !trial.error && empty(trial) && !empty(current)) trial.error = 'Empty answer';
    counts.completed++;
    await onPair({ id: randomUUID(), date: now().toISOString().slice(0, 10), ...tags, currentModel: model, candidateModel: candidate,
      messages: transcript(request.messages), current, candidate: trial }, target.name, stamp);
  }

  return {
    sample, sampleBack, enqueue,
    status: () => ({ ...counts, ...(problem && { problem }), waiting: queue.length, running }),
    settled: () => running || queue.length ? new Promise(resolve => idle.push(resolve)) : Promise.resolve(),
    stop() { counts.dropped += queue.length; queue.length = 0; stop.abort(); }
  };
}

module.exports = { shadow, transcript, attachments };
