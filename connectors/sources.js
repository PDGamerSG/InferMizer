'use strict';

const { client, pages, Stop } = require('./client');
const { money } = require('./money');

/*
 * Each source returns { records, notes }. One record is the usage of one person, one model and
 * one set of IDs on one UTC day:
 *   { day, person, ids, model, requests, tokens, billed, other }
 * `person` is an ID and never a name or an email address, unless the company chose an address as the ID.
 * `ids` can be found in the map file, best match first. `billed` is the charge for tokens in
 * picodollars, or null if the vendor does not state it. `other` is for charges that stay the same with
 * another model, such as web search.
 */

const day = 86400000;
const iso = time => new Date(time).toISOString();
const date = time => iso(time).slice(0, 10);
const count = value => {
  if (value === undefined || value === null) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw new Stop('The reply has an invalid count');
  return value;
};
const amount = (value, shift) => { try { return money(value, shift); } catch { throw new Stop('The reply has an invalid amount'); } };
const key = parts => JSON.stringify(parts);

// Whole UTC days from `from` to before `to`, at most `size` days each.
function windows(from, to, size = 31) {
  const list = [];
  for (let start = from; start < to; start += size * day) list.push([start, Math.min(to, start + size * day)]);
  return list;
}

function actorId(actor) {
  if (!actor) return null;
  const id = actor.user_id ?? actor.service_account_id ?? actor.api_key_id ?? actor.subject;
  // Some cloud identities have no ID of their own. The fields that remain hold no name.
  return typeof id === 'string' && id ? id : actor.provider ? key(actor.provider) : null;
}

async function anthropic(get, { from, to }) {
  const records = [], notes = [];
  let committed = 0, free = 0, refreshed = Infinity, unmatched = 0n;
  const dimensions = ['actor', 'model', 'api_key_id', 'workspace_id', 'service_tier'];
  const place = ({ starting_at: start, group }) => key([start.slice(0, 10), actorId(group.actor), ...dimensions.slice(1).map(name => group[name])]);
  for (const [start, end] of windows(from, to)) {
    const range = [['starting_at', iso(start)], ['ending_at', iso(end)], ['time_bucket_width', '1d'], ...dimensions.map(name => ['group_by[]', name]), ['limit', '1000']];
    const path = '/v1/organizations/analytics/';
    const usage = await pages(get, path + 'usage', range);
    const costs = await pages(get, path + 'cost', [...range, ['group_by[]', 'cost_type']]);
    for (const page of [...usage, ...costs]) {
      // Null means that no data is ready for any part of this range.
      const time = page.data_refreshed_at ? Date.parse(page.data_refreshed_at) : start;
      if (time < end) refreshed = Math.min(refreshed, time);
    }
    const charges = new Map();
    for (const row of costs.flatMap(page => page.data)) {
      if (row.cost.currency !== 'USD') throw new Stop('The costs are not in USD');
      const id = place(row), charge = charges.get(id) ?? { tokens: 0n, other: 0n };
      // Amounts are in cents.
      charge[row.group.cost_type === 'tokens' ? 'tokens' : 'other'] += amount(row.cost.amount, 2);
      charges.set(id, charge);
    }
    const used = new Set();
    for (const row of usage.flatMap(page => page.data)) {
      const { group, usage: total } = row, id = place(row);
      if (!group.model) continue; // Code execution has no model. Its charge is reported below.
      if (group.service_tier === 'priority') { committed += count(total.requests); used.add(id); continue; }
      // Two cloud identities can lack an ID, so a charge is only given to the first of equal rows.
      const charge = (used.has(id) ? null : charges.get(id)) ?? { tokens: 0n, other: 0n };
      used.add(id);
      if (!charge.tokens) free += count(total.requests);
      records.push({ day: row.starting_at.slice(0, 10), person: actorId(group.actor), ids: [group.api_key_id, group.workspace_id].filter(Boolean), model: group.model,
        requests: count(total.requests), billed: charge.tokens, other: charge.other,
        tokens: { input: count(total.uncached_input_tokens), cachedInput: count(total.cache_read_input_tokens), output: count(total.output_tokens),
          cacheWrite: count(total.cache_creation?.ephemeral_5m_input_tokens), cacheWriteLong: count(total.cache_creation?.ephemeral_1h_input_tokens) } });
    }
    for (const [id, charge] of charges) if (!used.has(id)) unmatched += charge.tokens + charge.other;
  }
  if (refreshed < Infinity) notes.push('The vendor has complete data only until ' + iso(refreshed) + '. Fetch these days again later');
  if (free) notes.push(free + ' requests have no charge, or none yet. They count as free, so they show no saving');
  if (committed) notes.push(committed + ' requests are left out, because a paid commitment covers them and a switch would not lower the bill');
  return { records, notes, unmatched };
}

async function openai(get, { from, to }) {
  const records = [], notes = [];
  let unmatched = 0n, refused = false;
  const place = (bucket, row) => key([date(bucket.start_time * 1000), row.user_id ?? null, row.api_key_id ?? null, row.model ?? null]);
  for (const [start, end] of windows(from, to)) {
    const range = [['start_time', start / 1000], ['end_time', end / 1000], ['bucket_width', '1d'], ['limit', '31']];
    const read = async (path, groups) => (await pages(get, '/v1/organization/' + path, [...range, ...groups.map(name => ['group_by', name])]))
      .flatMap(page => page.data).flatMap(bucket => bucket.results.map(row => ({ bucket, row })));
    const usage = await read('usage/completions', ['user_id', 'project_id', 'api_key_id', 'model']);
    let costs = [];
    try { costs = await read('costs', ['user_id', 'api_key_id', 'line_item']); }
    catch (error) {
      // Not every organization can split its costs by person. The prices in the map file are used instead.
      if (error.refused !== 400) throw error;
      refused = true;
    }
    const charges = new Map();
    for (const { bucket, row } of costs) {
      if (String(row.amount?.currency).toLowerCase() !== 'usd') throw new Stop('The costs are not in USD');
      const value = amount(row.amount.value);
      if (!row.model || !row.token_type) { unmatched += value; continue; }
      const id = place(bucket, row);
      charges.set(id, (charges.get(id) ?? 0n) + value);
    }
    // Costs are not split by project, so two usage rows can share one charge.
    const shared = new Map();
    for (const { bucket, row } of usage) shared.set(place(bucket, row), (shared.get(place(bucket, row)) ?? 0) + 1);
    const used = new Set();
    for (const { bucket, row } of usage) {
      const id = place(bucket, row), exact = shared.get(id) === 1 && charges.has(id);
      if (exact) used.add(id);
      const cached = count(row.input_cached_tokens), long = count(row.input_cache_write_12h_tokens);
      const written = Math.max(count(row.input_cache_write_tokens), long + count(row.input_cache_write_30m_tokens));
      const input = row.input_uncached_tokens ?? count(row.input_tokens) - cached - written;
      records.push({ day: date(bucket.start_time * 1000), person: row.user_id ?? null, ids: [row.api_key_id, row.project_id].filter(Boolean), model: row.model ?? 'Unknown model',
        requests: count(row.num_model_requests), billed: exact ? charges.get(id) : null, other: 0n,
        tokens: { input: count(input), cachedInput: cached, cacheWrite: written - long, cacheWriteLong: long, output: count(row.output_tokens) } });
    }
    for (const [id, value] of charges) if (!used.has(id)) unmatched += value;
  }
  if (refused) notes.push('This organization cannot split its costs by person and key, so all costs are calculated from your prices');
  return { records, notes, unmatched };
}

const parsed = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } };

async function litellm(get, { from, to }) {
  const groups = new Map();
  let failed = 0, repeated = 0;

  function add(row) {
    if (row.status === 'failure' || parsed(row.metadata)?.status === 'failure') { failed++; return; }
    if (String(row.cache_hit).toLowerCase() === 'true') { repeated++; return; }
    if (!row.model) return; // Tool calls and similar events use no model.
    const tags = parsed(row.request_tags), ids = [...(Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string') : []), row.api_key, row.team_id].filter(Boolean);
    const id = key([row.startTime.slice(0, 10), row.user || null, ids, row.model]);
    if (!groups.has(id)) groups.set(id, { day: row.startTime.slice(0, 10), person: row.user || null, ids, model: row.model, requests: 0, billed: 0n, other: 0n,
      tokens: { input: 0, cachedInput: 0, cacheWrite: 0, cacheWriteLong: 0, output: 0 } });
    const total = groups.get(id), usage = parsed(row.metadata)?.usage_object ?? {}, details = usage.prompt_tokens_details ?? {};
    // The prompt count includes tokens read from and written to a cache.
    const cached = count(details.cached_tokens ?? usage.cache_read_input_tokens), written = count(usage.cache_creation_input_tokens ?? details.cache_creation_tokens);
    total.requests++;
    total.billed += amount(row.spend ?? 0);
    total.tokens.input += Math.max(0, count(row.prompt_tokens) - cached - written);
    total.tokens.cachedInput += cached;
    total.tokens.cacheWrite += written;
    total.tokens.output += count(row.completion_tokens);
  }

  // Pages have no stable order and end at 10,000 rows. So the time is split until one page holds all of it.
  const most = 1000, stamp = time => iso(time).slice(0, 19).replace('T', ' ');
  async function read(start, end) {
    const page = await get('/spend/logs/v2', [['start_date', stamp(start)], ['end_date', stamp(end)], ['page', 1], ['page_size', most], ['sort_by', 'startTime'], ['sort_order', 'asc']]);
    if (!Array.isArray(page?.data) || !Number.isSafeInteger(page.total)) throw new Stop('The reply has an unknown form');
    if (page.total > page.data.length || page.total_is_capped) {
      if (end - start <= 1000) throw new Stop('One second has more than ' + most + ' requests. This connector cannot read that');
      const middle = start + Math.max(1, Math.floor((end - start) / 2000)) * 1000;
      await read(start, middle);
      return read(middle, end);
    }
    for (const row of page.data) {
      const text = String(row.startTime), time = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(text) ? text : text.replace(' ', 'T') + 'Z');
      if (!Number.isFinite(time)) throw new Stop('The reply has an invalid time');
      // The gateway includes both ends, so a row at the end belongs to the next part.
      if (time >= start && time < end) add({ ...row, startTime: iso(time) });
    }
  }
  for (const [start, end] of windows(from, to, 1)) await read(start, end);
  const notes = ['LiteLLM calculates these costs from its own price list. They are not the vendor\'s bill'];
  if (failed) notes.push(failed + ' failed requests are left out');
  if (repeated) notes.push(repeated + ' requests answered from the gateway\'s own cache are left out, because no model was used');
  return { records: [...groups.values()], notes, unmatched: 0n };
}

// The LiteLLM address comes from the user. The key must not cross a network without encryption.
function gatewayAddress(value) {
  let url;
  try { url = new URL(value); } catch { throw new Stop('Set LITELLM_URL to the address of your gateway'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) {
    throw new Stop('LITELLM_URL needs https, or http on this computer, without a user name or parameters');
  }
  return url.href.replace(/\/+$/, '');
}

const sources = {
  anthropic: { variable: 'ANTHROPIC_ANALYTICS_KEY', base: 'https://api.anthropic.com', read: anthropic,
    headers: secret => ({ 'x-api-key': secret, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'analytics-usage-cost-2026-08-24' }) },
  openai: { variable: 'OPENAI_ADMIN_KEY', base: 'https://api.openai.com', read: openai, headers: secret => ({ authorization: 'Bearer ' + secret }) },
  litellm: { variable: 'LITELLM_KEY', read: litellm, headers: secret => ({ authorization: 'Bearer ' + secret }) }
};

/** `base` and `options` are for the tests only. The command line cannot change a vendor's address. */
function open(name, env, { base, ...options } = {}) {
  const source = sources[name], secret = env[source.variable];
  if (!secret || /[^\x21-\x7e]/.test(secret)) throw new Stop('Set the environment variable ' + source.variable);
  const get = client({ base: base ?? source.base ?? gatewayAddress(env.LITELLM_URL), headers: source.headers(secret), ...options });
  return range => source.read(get, range);
}

module.exports = { open, sources, windows, gatewayAddress, day };
