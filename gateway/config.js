'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const defaults = {
  port: 8788, dataDir: 'local-data/gateway', timeoutSeconds: 120,
  shadow: { sample: 0.1, candidates: {}, workers: 4, queue: 200, dailyCapUsd: 5, storeAnswers: false, retentionDays: 0 },
  rollout: { steps: [0.1, 0.25, 0.5, 1], requests: 50, errorRate: 0.05, latencyRatio: 1.5, stepSeconds: 60, split: 'sticky', recheck: 0.02 },
  policy: { minimum: 40, threshold: 0.9, evidenceDays: 30, copies: 'one' }
};

// Settings of a request that a model can do without. Leaving out a tool or a format would change the task.
const removable = ['temperature', 'top_p', 'stop', 'seed', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'reasoning_effort', 'verbosity', 'parallel_tool_calls'];

function need(ok, message) {
  if (!ok) throw new Error('Gateway config: ' + message);
}

// A misspelled setting is an error, so that nobody believes a limit is active when it is not.
function object(value, name, allowed) {
  need(value && typeof value === 'object' && !Array.isArray(value), name + ' must be an object');
  if (allowed) for (const key of Object.keys(value)) need(allowed.includes(key), 'unknown setting ' + name + '.' + key);
  return value;
}

const between = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
const whole = (value, low, high) => Number.isInteger(value) && between(value, low, high);

function label(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 80 && value === value.trim() &&
    !/^[=+@-]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

function webhookConfig(alerts, env, required) {
  const { webhook } = object(alerts, 'alerts', ['webhook']);
  if (webhook === undefined) return {};
  const { urlEnv } = object(webhook, 'alerts.webhook', ['urlEnv']);
  need(typeof urlEnv === 'string' && /^[A-Z][A-Z0-9_]*$/.test(urlEnv), 'alerts.webhook.urlEnv must name an environment variable');
  need(!['INFERMIZER_GATEWAY_TOKEN', 'INFERMIZER_ADMIN_TOKEN'].includes(urlEnv), 'use a different variable for the webhook and gateway tokens');
  if (!required) return { webhook: { urlEnv } }; // Replay reads the same file and sends no alerts.
  const address = env[urlEnv];
  need(typeof address === 'string' && address, 'set the webhook environment variable ' + urlEnv);
  let url;
  try { url = new URL(address); } catch { need(false, 'invalid webhook address'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  need(url.protocol === 'https:' || (url.protocol === 'http:' && local), 'the webhook must use https, except on this computer');
  need(!url.username && !url.password && !url.hash, 'leave user names, passwords and fragments out of the webhook address');
  // The path and query can both contain a secret.
  return { webhook: Object.defineProperty({ urlEnv }, 'url', { value: url }) };
}

function providerURL(text, name) {
  let url;
  try { url = new URL(text); } catch { need(false, name + '.url is not a valid address'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  need(url.protocol === 'https:' || (url.protocol === 'http:' && local), name + '.url must use https, except on this computer');
  need(!url.username && !url.password && !url.search && !url.hash, name + '.url must not hold credentials or a query');
  return url.href.replace(/\/+$/, '');
}

/**
 * Prices are compared in USD. A price list in another currency needs an exchange rate, and a
 * temporary price needs its last day, so that nobody switches because of an expired offer.
 */
function usdPrice(price, name) {
  const { currency = 'USD', usdPerUnit = 1, until, ...amounts } = price;
  need(/^[A-Z]{3}$/.test(currency), name + '.currency must be a code such as INR');
  need((currency === 'USD') === (price.usdPerUnit === undefined), name + '.usdPerUnit is needed for a currency other than USD, and only then');
  need(between(usdPerUnit, 1e-6, 1e4), name + '.usdPerUnit must be the value of one unit in USD');
  need(until === undefined || (/^\d{4}-\d{2}-\d{2}$/.test(until) && Number.isFinite(Date.parse(until)) && new Date(until).toISOString().slice(0, 10) === until), name + '.until must be a date such as 2026-12-31');
  return { currency, usdPerUnit, ...Object.fromEntries(Object.entries(amounts).map(([field, value]) => [field, typeof value === 'number' ? value * usdPerUnit : value])), ...(until && { until }) };
}

// Settings can contain private text. Hash only what goes into the request, never the provider key.
// Keep the quote separate so a change of price alone preserves the quality checks.
function identity(model, version) {
  if (!model) return {};
  const { provider, upstream, settings, drop, limitField, price = {} } = model;
  const request = [provider?.url, upstream, Object.entries(settings ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    [...(drop ?? [])].sort(), limitField, version ?? upstream];
  const target = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  const { input, output, cachedInput, attachment, currency, usdPerUnit, until } = price;
  return { target, quote: [input, output, cachedInput, attachment, currency, usdPerUnit, until] };
}

function prices(models, current, candidate) {
  if (models) return JSON.stringify([current, candidate].map(name => identity(models.get(name)).quote));
}

/** Check a parsed config, fill in defaults and read each provider key from the environment. */
function configure(input, env = process.env, { requireKeys = true } = {}) {
  object(input, 'config', ['port', 'dataDir', 'timeoutSeconds', 'providers', 'models', 'shadow', 'rollout', 'policy', 'alerts']);
  const result = { ...defaults, ...input };
  if (input.alerts !== undefined) result.alerts = webhookConfig(input.alerts, env, requireKeys);
  for (const part of ['shadow', 'rollout', 'policy']) {
    result[part] = { ...defaults[part], ...object(input[part] ?? {}, part, Object.keys(defaults[part])) };
  }
  need(whole(result.port, 0, 65535), 'port must be from 0 to 65535');
  need(typeof result.dataDir === 'string' && result.dataDir, 'dataDir must be a folder path');
  need(between(result.timeoutSeconds, 0.01, 3600), 'timeoutSeconds must be at most 3600');

  const providers = new Map(), models = new Map();
  for (const [name, provider] of Object.entries(object(input.providers, 'providers'))) {
    object(provider, 'providers.' + name, ['url', 'keyEnv', 'streamUsage']);
    const { keyEnv, streamUsage = true } = provider;
    need(keyEnv === undefined || /^[A-Z][A-Z0-9_]*$/.test(keyEnv), 'providers.' + name + '.keyEnv must be the name of an environment variable');
    need(!keyEnv || String(keyEnv) !== result.alerts?.webhook?.urlEnv, 'use a different variable for the webhook and provider keys');
    need(typeof streamUsage === 'boolean', 'providers.' + name + '.streamUsage must be true or false');
    need(!requireKeys || !keyEnv || env[keyEnv], 'set the environment variable ' + keyEnv + ' for provider ' + name);
    // Not enumerable, so that a printed or serialized config cannot reveal the key.
    providers.set(name, Object.defineProperty({ url: providerURL(provider.url, 'providers.' + name), streamUsage },
      'key', { value: keyEnv ? env[keyEnv] || undefined : '' }));
  }
  for (const [name, model] of Object.entries(object(input.models, 'models'))) {
    object(model, 'models.' + name, ['provider', 'model', 'price', 'settings', 'drop', 'limitField']);
    need(label(name), 'model names need 1 to 80 plain characters');
    need(providers.has(model.provider), 'models.' + name + '.provider is not in providers');
    need(model.model === undefined || (typeof model.model === 'string' && model.model), 'models.' + name + '.model must be text');
    const listed = object(model.price, 'models.' + name + '.price', ['input', 'output', 'cachedInput', 'attachment', 'currency', 'usdPerUnit', 'until']);
    const price = usdPrice(listed, 'models.' + name + '.price');
    const settings = object(model.settings ?? {}, 'models.' + name + '.settings', ['reasoning_effort', 'max_tokens', 'max_completion_tokens', 'temperature']);
    const { drop = [], limitField } = model;
    need(Array.isArray(drop) && new Set(drop).size === drop.length && drop.every(field => removable.includes(field)), 'models.' + name + '.drop must list settings such as "temperature", each one once');
    need(drop.every(field => settings[field] === undefined), 'models.' + name + ' cannot both set and drop the same setting');
    need(limitField === undefined || ['max_tokens', 'max_completion_tokens'].includes(limitField), 'models.' + name + '.limitField must be max_tokens or max_completion_tokens');
    for (const field of ['input', 'output']) need(between(price[field], 0, 1e6), 'models.' + name + '.price.' + field + ' must be a price per million tokens');
    need(price.cachedInput === undefined || between(price.cachedInput, 0, 1e6), 'models.' + name + '.price.cachedInput must be a price per million tokens');
    need(price.attachment === undefined || between(price.attachment, 0, 1e3), 'models.' + name + '.price.attachment must be the highest cost of one image, audio clip or file');
    const provider = providers.get(model.provider), upstream = model.model ?? name;
    // Results belong to the model that really answered. A name alone can later point to another one.
    const configured = { name, upstream, provider, price, settings, drop, limitField };
    models.set(name, { ...configured, target: identity(configured).target });
  }
  need(models.size, 'add at least one model');

  const { shadow, rollout, policy } = result;
  need(between(shadow.sample, 0, 1), 'shadow.sample must be from 0 to 1');
  need(whole(shadow.workers, 1, 64) && whole(shadow.queue, 1, 1000), 'shadow.workers must be 1 to 64 and shadow.queue 1 to 1000');
  need(between(shadow.dailyCapUsd, 0, 1e6), 'shadow.dailyCapUsd must be 0 or more');
  need(typeof shadow.storeAnswers === 'boolean', 'shadow.storeAnswers must be true or false');
  need(whole(shadow.retentionDays, 0, 3650), 'shadow.retentionDays must be 0 (keep) to 3650');
  for (const [current, list] of Object.entries(object(shadow.candidates, 'shadow.candidates'))) {
    need(models.has(current) && Array.isArray(list) && new Set(list).size === list.length &&
      list.every(name => models.has(name) && name !== current), 'shadow.candidates.' + current + ' must list other configured models');
  }
  need(Array.isArray(rollout.steps) && rollout.steps.length >= 1 && rollout.steps.length <= 20 &&
    rollout.steps.every((step, i) => between(step, 0.001, 1) && (!i || step > rollout.steps[i - 1])), 'rollout.steps must be increasing shares up to 1');
  need(whole(rollout.requests, 1, 10000), 'rollout.requests must be 1 to 10000');
  need(between(rollout.errorRate, 0, 0.99), 'rollout.errorRate must be from 0 to 0.99');
  need(rollout.latencyRatio === 0 || between(rollout.latencyRatio, 1, 100), 'rollout.latencyRatio must be 0 (off) or at least 1');
  need(between(rollout.stepSeconds, 0, 604800), 'rollout.stepSeconds must be at most 7 days');
  need(between(rollout.recheck, 0, 1), 'rollout.recheck must be from 0 to 1');
  need(['sticky', 'random'].includes(rollout.split), 'rollout.split must be sticky or random');
  need(whole(policy.minimum, 1, 100000) && between(policy.threshold, 0.5, 0.999), 'policy needs a minimum of 1 or more and a threshold from 0.5 to 0.999');
  need(whole(policy.evidenceDays, 1, 3650), 'policy.evidenceDays must be 1 to 3650');
  need(['one', 'each'].includes(policy.copies), 'policy.copies must be one or each');
  return { ...result, providers, models };
}

/** The two local secrets: one for applications, one for whoever controls routing. */
function tokens(env = process.env) {
  const client = env.INFERMIZER_GATEWAY_TOKEN, admin = env.INFERMIZER_ADMIN_TOKEN;
  const valid = token => /^[A-Za-z0-9._~-]{32,256}$/.test(token || '');
  need(valid(client) && valid(admin) && client !== admin,
    'set INFERMIZER_GATEWAY_TOKEN and a different INFERMIZER_ADMIN_TOKEN, each 32 to 256 URL-safe characters');
  return { client, admin };
}

function load(file, env, options) {
  let input;
  try { input = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); }
  catch (error) { throw new Error('Gateway config: cannot read ' + file + (error instanceof SyntaxError ? ' as JSON' : '')); }
  return configure(input, env, options);
}

module.exports = { configure, tokens, load, label, prices, identity };
