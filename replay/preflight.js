'use strict';

// Before any comparison: does the new model accept the requests that a team really sends?
// A model can refuse a setting, a tool or a format that the old one accepted, or stop at a token limit
// that used to be enough. A few examples of each kind of request find that at a low price.
const { start, prepare, highest, empty } = require('../gateway/upstream');

const settings = ['temperature', 'top_p', 'stop', 'seed', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'reasoning_effort', 'verbosity', 'parallel_tool_calls'];
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

/** The kind of a request in words: its settings, tools, format and turns, but never its text. */
function describe(request) {
  const { messages, tools = [], tool_choice: choice, response_format: format, max_tokens: older, max_completion_tokens: newer } = request;
  const parts = settings.filter(name => request[name] !== undefined).map(name => name === 'temperature' ? 'temperature ' + request.temperature : name);
  if (older !== undefined) parts.push('max_tokens');
  if (newer !== undefined) parts.push('max_completion_tokens');
  if (format && format.type !== 'text') parts.push(format.type === 'json_schema' ? 'JSON schema' + (format.json_schema.strict ? ' (strict)' : '') : 'JSON object');
  if (tools.length) parts.push(plural(tools.length, 'tool'));
  if (choice && choice !== 'auto') parts.push('fixed tool choice');
  if (messages.some(message => message.role === 'tool')) parts.push('tool results');
  if (messages.some(message => message.role === 'developer')) parts.push('developer message');
  else if (messages.some(message => message.role === 'system')) parts.push('system message');
  if (messages.filter(message => message.role === 'user').length > 1) parts.push('several turns');
  return parts.join(', ') || 'plain text';
}

/**
 * The kinds of request, each with up to three examples: the longest, because it fills the most
 * context, a middle one and the shortest. Two schemas or two sets of tools are different kinds,
 * even when they read the same.
 */
function kinds(records) {
  const found = new Map();
  for (const { task, request } of records) {
    const { response_format: format, tools = [] } = request, name = describe(request);
    const key = JSON.stringify([name, format, tools.map(tool => tool.function)]), size = JSON.stringify(request).length;
    const kind = found.get(key) ?? { name, count: 0, tasks: new Set(), all: [] };
    kind.count++;
    kind.tasks.add(task);
    kind.all.push({ size, request });
    found.set(key, kind);
  }
  return [...found.values()].sort((a, b) => b.count - a.count).map(({ all, ...kind }) => {
    all.sort((a, b) => b.size - a.size);
    const places = new Set([0, all.length >> 1, all.length - 1]);
    return { ...kind, examples: [...places].map(i => all[i].request) };
  });
}

// The provider's own words help most. They can repeat a part of the request, so such words stay hidden.
function explanation(error, request) {
  let words;
  try { words = JSON.parse(error.body).error?.message; } catch { /* No explanation. */ }
  if (typeof words !== 'string' || !words.trim()) return '';
  const plain = words.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim(), said = JSON.stringify(request.messages).replace(/\s+/g, ' ');
  for (let i = 0; i + 16 <= plain.length; i++) if (said.includes(plain.slice(i, i + 16))) return ' The provider repeats a part of the request, so its explanation is hidden.';
  return ' The provider says: ' + plain.slice(0, 240);
}

/** A change of the gateway config that removes the problem, if the refusal names a setting. */
function remedy(words, request) {
  if (/max_completion_tokens/.test(words) && request.max_tokens !== undefined) return '"limitField": "max_completion_tokens"';
  if (/max_tokens/.test(words) && request.max_completion_tokens !== undefined) return '"limitField": "max_tokens"';
  const named = settings.find(name => request[name] !== undefined && new RegExp('\\b' + name + '\\b').test(words));
  return named ? '"drop": ["' + named + '"]' : '';
}

async function attempt(model, request, timeout) {
  try {
    const reply = await start(model, request, { timeout, signal: new AbortController().signal });
    for await (const _ of reply.output()) { /* Read to the end. */ }
    const result = reply.result(), paid = result.costMicros;
    if (result.cut) return { paid, problem: (empty(result) ? 'Gave no answer' : 'Stopped in the middle') + ' at the token limit of the request.' + (result.thinking ? ' It used ' + result.thinking + ' tokens to think first.' : ''), fix: 'a higher "max_completion_tokens" in "settings"' };
    if (empty(result)) return { paid, problem: 'Gave an empty answer with status 200.' };
    if (result.input === null) return { paid, warning: 'Sends no token counts, so its cost stays unknown.' };
    return { paid };
  } catch (error) {
    const refused = /^Status /.test(error.reason ?? ''), words = refused ? explanation(error, prepare(model, request)) : '';
    const setup = { 'Status 401': ' The key was refused.', 'Status 402': ' The account has no credit.', 'Status 403': ' The key has no access.', 'Status 429': ' Too many requests, or no credit.' }[error.reason] ?? '';
    return { paid: refused ? 0 : null, problem: (refused ? 'Refused with ' + error.reason.toLowerCase() + '.' : (error.reason ?? 'The call failed') + '.') + setup + words, fix: remedy(words, request) };
  }
}

/** Send the examples of each kind to each model. Returns the number of kinds that do not work. */
async function preflight(records, models, { cap, timeout, print }) {
  const list = kinds(records), most = models.reduce((sum, model) => sum + list.reduce((part, kind) => part + kind.examples.reduce((all, request) => all + highest(model, request), 0), 0), 0);
  if (most > cap) throw Error('The preflight alone could cost more than --max-usd');
  print('Preflight: ' + plural(list.length, 'kind') + ' of request in ' + plural(records.length, 'record') + ', up to 3 examples of each.');
  let broken = 0, spent = 0;
  for (const model of models) {
    const results = [];
    for (const kind of list) results.push(await Promise.all(kind.examples.map(request => attempt(model, request, timeout))));
    const bad = results.filter(tries => tries.some(result => result.problem)).length;
    broken += bad;
    print(model.name + ': ' + (list.length - bad) + ' of ' + list.length + ' kinds work.');
    results.forEach((tries, i) => {
      const { name, count, tasks, examples } = list[i], failed = tries.filter(result => result.problem);
      tries.forEach(({ paid }, j) => { spent += paid ?? highest(model, examples[j]); });
      const { problem, fix } = failed[0] ?? {}, warning = tries.find(result => result.warning)?.warning;
      if (problem) print('  Problem with ' + plural(count, 'request') + ' (' + name + ') of ' + [...tasks].slice(0, 5).join(', ') + ', in ' + failed.length + ' of ' + plural(tries.length, 'example') + '. ' + problem + (fix ? '\n    Try ' + fix + ' for this model in the config.' : ''));
      else if (warning) print('  Note for ' + name + '. ' + warning);
    });
  }
  return { broken, spent };
}

module.exports = { preflight, kinds, describe, remedy };
