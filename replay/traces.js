'use strict';

const { Stop } = require('../connectors/client');
const { pseudonyms } = require('../connectors/run');
const { label } = require('../gateway/config');
const { cost, flatten } = require('../gateway/upstream');

const formats = ['pairs', 'openai', 'litellm', 'langfuse', 'otlp'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const decoded = value => typeof value === 'string' ? JSON.parse(value) : value;
const count = value => value == null ? null : Number.isSafeInteger(value) && value >= 0 ? value : skip('invalid count or cost');
const micros = usd => usd == null ? null : typeof usd === 'number' ? count(Math.round(usd * 1e6)) : skip('invalid cost');
const fields = (value, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(value, k)).map(k => [k, value[k]]));

class Skip extends Error {}
function skip(reason) { throw new Skip(reason); }
function only(value, keys) {
  if (!object(value) || Object.keys(value).some(key => !keys.includes(key))) skip('unsupported request field');
}

const settings = ['temperature', 'max_tokens', 'max_completion_tokens', 'top_p', 'stop', 'seed', 'frequency_penalty',
  'presence_penalty', 'logit_bias', 'reasoning_effort', 'verbosity', 'parallel_tool_calls', 'tool_choice', 'response_format'];
const requestFields = ['messages', 'tools', ...settings];

// Keep provider metadata, identities, logging and streaming options out of the next request.
function request(body, answer) {
  only(body, [...requestFields, 'model', 'n', 'user', 'metadata', 'stream', 'stream_options', 'store',
    'safety_identifier', 'prompt_cache_key', 'prompt_cache_retention', 'logprobs', 'top_logprobs', 'service_tier']);
  if ((body.n ?? 1) !== 1) skip('multiple choices');
  const result = fields(body, requestFields);
  const { messages, tools = [], tool_choice: choice } = result;
  if (!Array.isArray(messages) || !messages.length) skip('missing messages');
  for (const key of ['max_tokens', 'max_completion_tokens']) {
    if (key in body && !(count(body[key]) > 0)) skip('invalid token limit');
  }
  if (body.max_tokens && body.max_completion_tokens) skip('conflicting token limits');
  if (result.response_format && !['text', 'json_object', 'json_schema'].includes(result.response_format.type)) skip('unsupported response format');
  if (result.response_format?.type === 'json_schema' && !object(result.response_format.json_schema?.schema)) skip('missing schema');
  if (!Array.isArray(tools)) skip('missing tool definitions');
  const names = new Set();
  for (const tool of tools) {
    only(tool, ['type', 'function']);
    if (tool.type !== 'function' || !label(tool.function?.name) || names.has(tool.function.name)) skip('invalid tool definition');
    only(tool.function, ['name', 'parameters', 'description', 'strict']);
    if (!object(tool.function.parameters)) skip('missing tool parameters');
    names.add(tool.function.name);
  }
  const needed = (answer.tools ?? []).map(call => call.name);
  if (object(choice)) needed.push(choice.function?.name);
  if (choice && choice !== 'none' && !tools.length) skip('missing tool definitions');
  const pending = new Set();
  for (const message of messages) {
    only(message, ['role', 'name', 'content', 'tool_calls', 'tool_call_id']);
    const { role, content, tool_calls: calls, tool_call_id: id } = message;
    if (!['user', 'assistant', 'system', 'developer', 'tool'].includes(role)) skip('unsupported role');
    if (role === 'tool' ? !pending.delete(id) : pending.size || id) skip('incomplete tool history');
    if (calls) {
      if (role !== 'assistant' || !Array.isArray(calls)) skip('invalid tool history');
      for (const call of calls) {
        only(call, ['id', 'type', 'function']);
        only(call.function, ['name', 'arguments']);
        if (!label(call.id) || pending.has(call.id) || call.type !== 'function' || typeof call.function.arguments !== 'string') skip('invalid tool history');
        JSON.parse(call.function.arguments);
        pending.add(call.id);
        needed.push(call.function.name);
      }
    }
    if (content == null && calls?.length) continue;
    if (Array.isArray(content)) {
      if (!content.length) skip('missing message content');
      for (const part of content) {
        if (part?.type !== 'text' || typeof part.text !== 'string') skip('unsupported attachment');
        only(part, ['type', 'text']);
      }
    } else if (typeof content !== 'string' || !content.trim()) skip('missing message content');
  }
  if (pending.size) skip('incomplete tool history');
  if (needed.some(name => !names.has(name))) skip('missing tool definitions');
  return result;
}

function complete(reason) {
  if (reason !== undefined && !['stop', 'tool_calls', 'end_turn', 'tool_use'].includes(reason)) skip('cut or filtered answer');
}

function answerOf(message) {
  if (typeof message === 'string') message = { content: message };
  if (!object(message) || message.error || message.function_call || message.refusal || message.audio ||
      (message.role && message.role !== 'assistant')) skip('missing or unsupported answer');
  const content = message.content ?? message.text;
  if (content != null && typeof content !== 'string' && !(Array.isArray(content) && content.every(p => p.type === 'text' && typeof p.text === 'string'))) skip('unsupported answer content');
  const text = flatten(content);
  const tools = (message.tool_calls ?? message.tools ?? []).map(call => {
    const { name, arguments: args } = call.function ?? call;
    if (!label(name) || !object(decoded(args))) skip('incomplete tool call');
    return { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) };
  });
  if (!text.trim() && !tools.length) skip('empty answer');
  return { text, tools };
}

// OpenAI, Chat API reference, 2026-12-31. https://developers.openai.com/api/reference/resources/chat
function chat(response) {
  if (!Array.isArray(response?.choices) || response.choices.length !== 1 || response.error) skip('need one complete answer');
  const [choice] = response.choices;
  complete(choice.finish_reason);
  const answer = answerOf(choice.message), usage = response.usage ?? {};
  if (choice.finish_reason === 'tool_calls' && !answer.tools.length) skip('missing tool calls');
  return { answer, actual: response.model, input: usage.prompt_tokens, output: usage.completion_tokens, cached: usage.prompt_tokens_details?.cached_tokens };
}

// InferMizer, Grade answer pairs, 2026-12-31. https://github.com/PDGamerSG/InferMizer/blob/main/judge/README.md
function pair(row) {
  const { current } = row;
  return { body: row.request ?? { ...fields(row, requestFields), ...row.settings }, model: row.currentModel,
    answer: answerOf(current), ...fields(current, ['input', 'output', 'cached', 'milliseconds', 'costMicros']) };
}

// LiteLLM, Getting Started with UI Logs and Spend Tracking, 2026-12-31.
// https://docs.litellm.ai/docs/proxy/ui_logs and https://docs.litellm.ai/docs/proxy/cost_tracking
function spend(row) {
  const proxy = decoded(row.proxy_server_request);
  const body = decoded(proxy?.body ?? row.request) ?? (proxy?.messages ? proxy :
    { ...fields(row, [...requestFields, 'n']), ...decoded(row.model_parameters), ...row.settings });
  body.messages = decoded(body.messages);
  const result = chat(decoded(row.response));
  return { ...result, body, model: row.model ?? body.model, input: row.prompt_tokens ?? result.input,
    output: row.completion_tokens ?? result.output, cached: row.cached_tokens ?? result.cached, costMicros: micros(row.spend) };
}

// Langfuse, Public API, observation field groups, 2026-12-31. https://langfuse.com/docs/api-and-data-platform/features/public-api
function generation(row) {
  if (row.type !== 'GENERATION' || row.level === 'ERROR') skip('not a successful generation');
  const input = decoded(row.input), usage = row.usageDetails ?? row.usage ?? {};
  const body = { ...decoded(row.modelParameters), ...(Array.isArray(input) ? { messages: input } : input) };
  let output = row.output;
  if (Array.isArray(output) && output.length === 1) [output] = output;
  complete(output?.finish_reason);
  return { body, model: row.model ?? body.model, actual: output?.model, answer: output?.choices ? chat(output).answer : answerOf(output),
    input: usage.input ?? row.inputUsage, output: usage.output ?? row.outputUsage, cached: usage.cache_read_input_tokens ?? usage.cached_tokens,
    costMicros: micros(row.totalCost ?? row.costDetails?.total) };
}

// OTLP JSON Protobuf Encoding and Gen AI attribute registry, 2026-12-31.
// https://opentelemetry.io/docs/specs/otlp/ and https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/
function attributes(list) {
  return Object.fromEntries(list.map(({ key, value }) => [key, unpack(value)]));
}
function unpack(value) {
  if (value.arrayValue) return value.arrayValue.values.map(unpack);
  if (value.kvlistValue) return attributes(value.kvlistValue.values);
  if (value.intValue != null) return Number(value.intValue);
  return value.stringValue ?? value.boolValue ?? value.doubleValue;
}

function turn(message) {
  if (!message.parts) return message;
  only(message, ['role', 'name', 'parts', 'finish_reason']);
  const { role, name, parts } = message;
  const result = { role, ...(name && { name }) }, texts = [], calls = [];
  for (const part of parts) {
    if (part.type === 'text' && typeof part.content === 'string') texts.push(part.content);
    else if (part.type === 'tool_call') {
      const args = typeof part.arguments === 'string' ? part.arguments : JSON.stringify(part.arguments);
      calls.push({ type: 'function', id: part.id, function: { name: part.name, arguments: args } });
    } else if (part.type === 'tool_call_response' && parts.length === 1 && typeof part.response === 'string') {
      result.tool_call_id = part.id;
      texts.push(part.response);
    } else skip('unsupported message part');
  }
  result.content = texts.length > 1 ? texts.map(text => ({ type: 'text', text })) : texts[0] ?? null;
  if (calls.length) result.tool_calls = calls;
  return result;
}

function span(row) {
  if (row.droppedAttributesCount || row.status?.code === 2) skip('incomplete span');
  const a = attributes(row.attributes);
  if (a['gen_ai.operation.name'] && a['gen_ai.operation.name'] !== 'chat') skip('not a chat span');
  const messages = decoded(a['gen_ai.input.messages']), outputs = decoded(a['gen_ai.output.messages']);
  if (!Array.isArray(messages) || !Array.isArray(outputs) || outputs.length !== 1) skip('missing span messages');
  const body = { messages: messages.map(turn) };
  const system = decoded(a['gen_ai.system_instructions']);
  if (system) body.messages.unshift(turn({ role: 'system', parts: system }));
  const tools = decoded(a['gen_ai.tool.definitions']);
  if (tools) body.tools = tools.map(({ type, ...tool }) => tool.function ? { type, ...tool } : { type, function: tool });
  for (const [key, value] of Object.entries(a)) {
    if (!key.startsWith('gen_ai.request.') || key === 'gen_ai.request.model') continue;
    const field = key.slice('gen_ai.request.'.length);
    if (field === 'stream') continue;
    if (field === 'stop_sequences') body.stop = value;
    else if (field === 'choice.count' && value === 1) continue;
    else if (settings.includes(field)) body[field] = ['response_format', 'logit_bias'].includes(field) ? decoded(value) : value;
    else skip('unsupported generation setting');
  }
  complete(outputs[0].finish_reason);
  for (const reason of a['gen_ai.response.finish_reasons'] ?? []) complete(reason);
  const start = BigInt(row.startTimeUnixNano);
  return { body, tags: a, actual: a['gen_ai.response.model'], model: a['gen_ai.request.model'] ?? a['gen_ai.response.model'], answer: answerOf(turn(outputs[0])),
    date: new Date(Number(start / 1000000n)).toISOString(), milliseconds: row.endTimeUnixNano ? Number(BigInt(row.endTimeUnixNano) - start) / 1e6 : null,
    input: a['gen_ai.usage.input_tokens'], output: a['gen_ai.usage.output_tokens'], cached: a['gen_ai.usage.cache_read.input_tokens'],
    costMicros: a.costMicros ?? micros(a['gen_ai.usage.cost']) };
}

function detect(row) {
  if (row.currentModel) return 'pairs';
  if (row.spanId && row.attributes) return 'otlp';
  if (row.type === 'GENERATION' || 'input' in row && 'output' in row) return 'langfuse';
  if (row.request_id || row.proxy_server_request || 'spend' in row || row.messages && row.response) return 'litellm';
  if (row.request && row.response) return 'openai';
  skip('unknown format');
}

function taskOf(key, row, tags, metadata, model) {
  if (!key) return row.task ?? tags.task ?? tags['metadata.task'] ?? metadata.task;
  if (['model', 'model_alias', 'model_group'].includes(key)) return row.model_alias ?? row.model_group ?? model;
  if (['name', 'trace.name', 'traceName', 'trace_name'].includes(key)) return row.trace?.name ?? row.traceName ?? row.trace_name ?? tags['trace.name'] ?? row.name;
  if (key.startsWith('metadata.')) return tags[key] ?? metadata[key.slice(9)];
  const list = decoded(row.request_tags ?? row.tags ?? row.trace?.tags ?? metadata.tags ?? []);
  if (key === 'tag' && Array.isArray(list) && list.length === 1) return list[0];
  const name = key.replace(/^tags?\./, '');
  const tag = Array.isArray(list) ? list.find(v => typeof v === 'string' && (v.startsWith(name + ':') || v.startsWith(name + '=')))?.slice(name.length + 1) : list[name];
  return tags[key] ?? tag ?? metadata[key] ?? (key === 'task' ? row.task : undefined);
}

const lost = /\[(?:earlier text cut|cut[:\]]|tool call\]|(?:image(?:_url)?|audio|input_audio|file)\]|attachment\]|(?:content )?(?:redacted|removed|truncated|masked|omitted))|<(?:redacted|removed|truncated|masked)>|\*{5,}|(?:^|\s)redacted$|litellm redacted/i;
function intact(value, checkText, depth = 0) {
  if (depth > 64) skip('too deeply nested');
  if (checkText && typeof value === 'string' && lost.test(value)) skip('cut or removed content');
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (/^(is_?)?(truncated|redacted|masked|cut)$/i.test(key) && child === true) skip('cut or removed content');
      intact(child, checkText, depth + 1);
    }
  }
}

// Never forward or persist a known key, including one echoed inside text.
function unsafe(value, secrets = []) {
  const text = JSON.stringify(value);
  return secrets.some(secret => text.includes(JSON.stringify(secret).slice(1, -1))) ||
    /\b(?:sk-[a-zA-Z0-9_-]{16,}|Bearer [a-zA-Z0-9._~-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(text);
}

function normalize(row, options) {
  intact(row, false);
  const format = options.format ?? detect(row);
  const call = format === 'pairs' ? pair(row) : format === 'litellm' ? spend(row) : format === 'langfuse' ? generation(row)
    : format === 'otlp' ? span(row) : { body: row.request, model: row.request.model ?? row.response.model, ...chat(row.response) };
  const { body, answer, model, tags = {} } = call;
  const metadata = { ...body.metadata, ...decoded(row.metadata) };
  const task = options.task ?? taskOf(options.taskFrom, row, tags, metadata, model);
  if (!label(task)) skip('missing or invalid task');
  const team = row.team ?? metadata.team ?? tags.team ?? tags['metadata.team'] ?? 'Unknown';
  if (!label(team) || !label(model)) skip('missing or invalid team or model');
  const person = row.employee ?? row.userId ?? row.end_user ?? row.user ?? body.user ?? metadata.user_id ?? metadata.user ?? metadata.employee ?? tags['user.id'] ?? tags['enduser.id'];
  let employee = 'Anonymous';
  if (person && person !== employee) {
    if (typeof person !== 'string') skip('invalid person');
    employee = pseudonyms(format, options.env ?? process.env)(person);
  }
  const when = call.date ?? row.date ?? row.startTime ?? row.timestamp ?? (row.response?.created && row.response.created * 1000);
  if (!when || !Number.isFinite(new Date(when).getTime())) skip('missing or invalid date');
  if (typeof when === 'string') {
    const day = when.slice(0, 10);
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day) skip('invalid calendar date');
  }
  const date = new Date(when).toISOString().slice(0, 10);
  const milliseconds = call.milliseconds ?? row.milliseconds ?? (row.endTime ? Date.parse(row.endTime) - Date.parse(when) : null);
  if (milliseconds !== null && !(Number.isFinite(milliseconds) && milliseconds >= 0)) skip('invalid duration');
  const input = count(call.input), output = count(call.output), cached = count(call.cached ?? 0);
  if (cached > input) skip('invalid cached tokens');
  const matches = [...(options.models?.values() ?? [])].filter(m => m.upstream === model);
  const current = options.models?.get(model) ?? (matches.length === 1 ? matches[0] : undefined);
  const costMicros = count(call.costMicros ?? row.costMicros ?? micros(row.cost_usd) ?? (current && cost({ input, output, cached }, current.price, date)));
  if (options.requireCost && costMicros === null) skip('missing recorded cost or model price and usage');
  const id = row.id ?? row.request_id ?? row.spanId ?? row.response?.id;
  const result = { id, date, employee, team, task, model, request: request(body, answer), answer, input, output, cached, milliseconds, costMicros };
  intact(result, true);
  if (unsafe(result, options.secrets)) skip('possible credential');
  if (JSON.stringify(result).length > 512 * 1024) skip('record too large');
  // A request alias and the provider's actual model ID can differ.
  const names = new Set([model, body.model, call.actual, current?.upstream]);
  if (options.candidates?.some(candidate => names.has(candidate.name) || names.has(candidate.upstream))) {
    throw new Stop('A candidate matches the recorded model. Choose other candidates');
  }
  return result;
}

// Object keys keep their source order in these exports. Count opening braces outside
// quoted strings so a bad observation in a formatted JSON document has its own line.
function locations(text, document) {
  const lines = new WeakMap();
  let line = 1;
  const tokens = text.matchAll(/"(?:[^"\\]|\\.)*"|\n|\{/g);
  function visit(value, depth) {
    if (!value || typeof value !== 'object' || depth > 64) return;
    if (!Array.isArray(value)) {
      for (let next = tokens.next(); !next.done; next = tokens.next()) {
        if (next.value[0] === '\n') line++;
        if (next.value[0] === '{') break;
      }
      lines.set(value, line);
    }
    for (const child of Object.values(value)) visit(child, depth + 1);
  }
  visit(document, 0);
  return lines;
}

function read(text, options = {}) {
  if (options.format && !formats.includes(options.format)) throw Error('Unknown --format');
  const records = [], skipped = [];
  let positions;
  function add(row, line) {
    line = positions?.get(row) ?? line;
    try {
      if (Array.isArray(row)) { for (const item of row) add(item, line); return; }
      if (Array.isArray(row?.resourceSpans)) {
        for (const resource of row.resourceSpans) for (const scope of resource.scopeSpans) for (const item of scope.spans) add(item, line);
        return;
      }
      if (Array.isArray(row?.data) || Array.isArray(row?.observations)) return add(row.data ?? row.observations, line);
      const value = normalize(row, options);
      value.id ??= 'record-' + (records.length + 1);
      records.push(value);
    } catch (error) {
      if (error instanceof Stop) throw error;
      skipped.push({ line, reason: error instanceof Skip ? error.message : 'damaged record' });
    }
  }
  text = text.replace(/^\uFEFF/, '');
  let document;
  try { document = JSON.parse(text); } catch { /* Try each JSON line independently. */ }
  if (document !== undefined) {
    if (text.trim().includes('\n')) positions = locations(text, document);
    add(document, 1);
  }
  else text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let row;
    try { row = JSON.parse(line); } catch { skipped.push({ line: i + 1, reason: 'invalid JSON' }); return; }
    add(row, i + 1);
  });
  return { records, skipped };
}

module.exports = { read, formats, unsafe };
