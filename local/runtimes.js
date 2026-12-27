'use strict';

// Talks to model runtimes on this computer or, when explicitly allowed, on the office network.
const runtimes = Object.freeze({
  ollama: { name: 'Ollama', url: 'http://127.0.0.1:11434', list: '/api/tags' },
  lmstudio: { name: 'LM Studio', url: 'http://127.0.0.1:1234', list: '/v1/models' },
  llamacpp: { name: 'llama.cpp', url: 'http://127.0.0.1:8080', list: '/v1/models' }
});

function address(url, allowRemote = false) {
  const { protocol, hostname, origin, username, password } = new URL(url);
  if (!['http:', 'https:'].includes(protocol) || username || password) throw new Error('Use a plain http or https address');
  // Task text goes to this address, so another computer is never used by accident.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname) && !allowRemote) {
    throw new Error('Add --allow-remote to send task text to ' + hostname);
  }
  return origin;
}

async function models(kind, url, transport = fetch) {
  const response = await transport(url + runtimes[kind].list, { signal: AbortSignal.timeout(2000), redirect: 'error' });
  if (!response.ok) throw new Error('Status ' + response.status);
  const body = await response.json();
  const list = kind === 'ollama' ? body.models?.map(model => model.name) : body.data?.map(model => model.id);
  if (!Array.isArray(list)) throw new Error('Unexpected reply');
  return list.filter(name => typeof name === 'string');
}

// Another program can own one of these ports, so only a valid model list counts as found.
async function detect(transport = fetch) {
  const found = await Promise.all(Object.entries(runtimes).map(async ([kind, { name, url }]) => {
    try { return { kind, name, url, models: await models(kind, url, transport) }; } catch { return null; }
  }));
  return found.filter(Boolean);
}

function request(kind, { model, prompt, schema, context, maxTokens }) {
  const messages = [{ role: 'user', content: prompt }];
  if (kind === 'ollama') {
    // Without num_ctx a runtime may reserve memory for a very long context, or silently cut the prompt.
    return ['/api/chat', { model, messages, stream: false, ...(schema && { format: schema }),
      options: { temperature: 0, seed: 1, num_ctx: context, num_predict: maxTokens } }];
  }
  return ['/v1/chat/completions', { model, messages, stream: false, temperature: 0, seed: 1, max_tokens: maxTokens,
    ...(schema && { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } }) }];
}

async function generate(kind, url, options, { transport = fetch, now = () => performance.now() } = {}) {
  const [path, body] = request(kind, options);
  const start = now();
  const response = await transport(url + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(options.timeout ?? 120000),
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error('Status ' + response.status);
  const reply = await response.json();
  const milliseconds = now() - start;
  const ollama = kind === 'ollama';
  const text = ollama ? reply.message?.content : reply.choices?.[0]?.message?.content;
  const input = ollama ? reply.prompt_eval_count : reply.usage?.prompt_tokens;
  const output = ollama ? reply.eval_count : reply.usage?.completion_tokens;
  if (typeof text !== 'string' || ![input, output].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Unexpected reply');
  return { text, input, output, milliseconds,
    loading: ollama ? (reply.load_duration || 0) / 1e6 : 0,
    // Only Ollama reports generation time separately. Total time would understate the speed.
    speed: ollama && reply.eval_duration ? output / (reply.eval_duration / 1e9) : null,
    cut: (ollama ? reply.done_reason : reply.choices[0].finish_reason) === 'length' || input + output >= options.context };
}

module.exports = { runtimes, address, models, detect, request, generate };
