// Turns the form in setup.html into a gateway config. The site does not publish gateway/, so
// the defaults and checks here repeat gateway/config.js. test/setup.test.js runs both on the
// same configs and fails when they disagree.
const InferSetup = (() => {
  const policies = typeof InferPolicy !== 'undefined' ? InferPolicy : require('./policy');

  const defaults = {
    port: 8788, dataDir: 'local-data/gateway', timeoutSeconds: 120,
    shadow: { sample: 0.1, candidates: {}, workers: 4, queue: 200, dailyCapUsd: 5, storeAnswers: false, retentionDays: 0 },
    rollout: { steps: [0.1, 0.25, 0.5, 1], requests: 50, errorRate: 0.05, latencyRatio: 1.5, stepSeconds: 60, split: 'sticky', recheck: 0.02 },
    policy: { minimum: 40, threshold: 0.9, evidenceDays: 30, copies: 'one' }
  };
  const modelFields = ['input', 'output', 'cachedInput', 'attachment', 'currency', 'usdPerUnit', 'until'];
  const removable = ['temperature', 'top_p', 'stop', 'seed', 'frequency_penalty', 'presence_penalty', 'logit_bias', 'reasoning_effort', 'verbosity', 'parallel_tool_calls'];
  const outputLimit = 4096; // What the gateway assumes when a request sets no limit.

  const between = (value, low, high) => typeof value === 'number' && value >= low && value <= high;
  const whole = (value, low, high) => Number.isInteger(value) && between(value, low, high);
  const label = value => typeof value === 'string' && value.length > 0 && value.length <= 80 && value === value.trim() &&
    !/^[=+@-]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

  function urlProblem(text) {
    let url;
    try { url = new URL(text); } catch { return 'Enter a full address, such as https://api.example.com/v1.'; }
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return 'Use https. Only an address on this computer can use http.';
    if (url.username || url.password || url.search || url.hash) return 'Leave out user names, passwords and everything after ? or #.';
  }

  /** Every reason why the gateway would refuse this config, as { path, message }. Empty means valid. */
  function check(input) {
    const found = [];
    const need = (ok, path, message) => { if (!ok) found.push({ path, message }); return Boolean(ok); };
    const object = (value, path, allowed) => {
      if (!need(value && typeof value === 'object' && !Array.isArray(value), path, 'This must be an object.')) return false;
      if (allowed) for (const key of Object.keys(value)) need(allowed.includes(key), [...path, key], 'The gateway does not know this setting.');
      return true;
    };
    if (!object(input, [], [...Object.keys(defaults), 'providers', 'models', 'alerts'])) return found;

    const { port, dataDir, timeoutSeconds } = { ...defaults, ...input };
    need(whole(port, 0, 65535), ['port'], 'Enter a whole number from 0 to 65535.');
    need(typeof dataDir === 'string' && dataDir, ['dataDir'], 'Enter a folder.');
    need(between(timeoutSeconds, 0.01, 3600), ['timeoutSeconds'], 'Enter seconds from 0.01 to 3600.');

    const providers = new Set(), models = new Set();
    if (object(input.providers, ['providers'])) for (const [name, provider] of Object.entries(input.providers)) {
      const path = ['providers', name];
      providers.add(name);
      if (!object(provider, path, ['url', 'keyEnv', 'streamUsage'])) continue;
      const { url, keyEnv, streamUsage = true } = provider, problem = urlProblem(url);
      need(!problem, [...path, 'url'], problem);
      need(keyEnv === undefined || /^[A-Z][A-Z0-9_]*$/.test(keyEnv), [...path, 'keyEnv'], 'Use capital letters, digits and underscores, starting with a letter. Example: PROVIDER_API_KEY.');
      need(typeof streamUsage === 'boolean', [...path, 'streamUsage'], 'Choose on or off.');
    }
    if (object(input.models, ['models'])) for (const [name, model] of Object.entries(input.models)) {
      const path = ['models', name];
      models.add(name);
      need(label(name), path, 'Use 1 to 80 characters. Do not start with =, +, - or @.');
      if (!object(model, path, ['provider', 'model', 'price', 'settings', 'drop', 'limitField'])) continue;
      need(providers.has(model.provider), [...path, 'provider'], 'Choose a provider.');
      need(model.model === undefined || (typeof model.model === 'string' && model.model), [...path, 'model'], 'Enter the ID as text.');
      object(model.settings ?? {}, [...path, 'settings'], ['reasoning_effort', 'max_tokens', 'max_completion_tokens', 'temperature']);
      const { drop = [], limitField } = model;
      need(Array.isArray(drop) && new Set(drop).size === drop.length && drop.every(field => removable.includes(field) && model.settings?.[field] === undefined), [...path, 'drop'], 'List settings that this model refuses, such as temperature.');
      need(limitField === undefined || ['max_tokens', 'max_completion_tokens'].includes(limitField), [...path, 'limitField'], 'Enter max_tokens or max_completion_tokens.');
      if (object(model.price, [...path, 'price'], modelFields)) checkPrice(model.price, [...path, 'price'], need);
    }
    need(models.size, ['models'], 'Add at least one model.');

    if (input.alerts !== undefined && object(input.alerts, ['alerts'], ['webhook'])) {
      const { webhook } = input.alerts;
      if (webhook !== undefined && object(webhook, ['alerts', 'webhook'], ['urlEnv'])) {
        need(typeof webhook.urlEnv === 'string' && /^[A-Z][A-Z0-9_]*$/.test(webhook.urlEnv), ['alerts', 'webhook', 'urlEnv'],
          'Enter a variable name that starts with a capital letter. Use capital letters, digits and underscores.');
        const used = ['INFERMIZER_GATEWAY_TOKEN', 'INFERMIZER_ADMIN_TOKEN', ...Object.values(input.providers ?? {}).map(p => p?.keyEnv)];
        need(!used.includes(webhook.urlEnv), ['alerts', 'webhook', 'urlEnv'], 'Use a different variable for the webhook, provider keys and gateway tokens.');
      }
    }
    const parts = {};
    for (const part of ['shadow', 'rollout', 'policy']) {
      const given = input[part] ?? {};
      if (object(given, [part], Object.keys(defaults[part]))) parts[part] = { ...defaults[part], ...given };
    }
    const { shadow, rollout, policy } = parts;
    if (shadow) {
      need(between(shadow.sample, 0, 1), ['shadow', 'sample'], 'Enter a percentage from 0 to 100.');
      need(whole(shadow.workers, 1, 64), ['shadow', 'workers'], 'Enter a whole number from 1 to 64.');
      need(whole(shadow.queue, 1, 1000), ['shadow', 'queue'], 'Enter a whole number from 1 to 1000.');
      need(between(shadow.dailyCapUsd, 0, 1e6), ['shadow', 'dailyCapUsd'], 'Enter an amount from 0 to 1,000,000.');
      need(typeof shadow.storeAnswers === 'boolean', ['shadow', 'storeAnswers'], 'Choose on or off.');
      need(whole(shadow.retentionDays, 0, 3650), ['shadow', 'retentionDays'], 'Enter a whole number from 0 to 3650.');
      if (object(shadow.candidates, ['shadow', 'candidates'])) for (const [current, list] of Object.entries(shadow.candidates)) {
        need(models.has(current) && Array.isArray(list) && new Set(list).size === list.length &&
          list.every(name => models.has(name) && name !== current), ['shadow', 'candidates', current], 'List other models from this file, each one once.');
      }
    }
    if (rollout) {
      const { steps } = rollout;
      need(Array.isArray(steps) && steps.length >= 1 && steps.length <= 20 && steps.every((step, i) => between(step, 0.001, 1) && (!i || step > steps[i - 1])),
        ['rollout', 'steps'], 'Enter 1 to 20 rising percentages from 0.1 to 100, such as 10, 25, 50, 100.');
      need(whole(rollout.requests, 1, 10000), ['rollout', 'requests'], 'Enter a whole number from 1 to 10,000.');
      need(between(rollout.errorRate, 0, 0.99), ['rollout', 'errorRate'], 'Enter a percentage from 0 to 99.');
      need(rollout.latencyRatio === 0 || between(rollout.latencyRatio, 1, 100), ['rollout', 'latencyRatio'], 'Enter a number from 1 to 100.');
      need(between(rollout.stepSeconds, 0, 604800), ['rollout', 'stepSeconds'], 'Enter seconds from 0 to 604,800 (7 days).');
      need(between(rollout.recheck, 0, 1), ['rollout', 'recheck'], 'Enter a percentage from 0 to 100.');
      need(['sticky', 'random'].includes(rollout.split), ['rollout', 'split'], 'Choose one of the two.');
    }
    if (policy) {
      need(whole(policy.minimum, 1, 100000), ['policy', 'minimum'], 'Enter a whole number from 1 to 100,000.');
      need(between(policy.threshold, 0.5, 0.999), ['policy', 'threshold'], 'Enter a percentage from 50 to 99.9.');
      need(whole(policy.evidenceDays, 1, 3650), ['policy', 'evidenceDays'], 'Enter a whole number from 1 to 3650.');
      need(['one', 'each'].includes(policy.copies), ['policy', 'copies'], 'Enter one or each.');
    }
    return found;
  }

  function checkPrice(price, path, need) {
    const { currency = 'USD', usdPerUnit = 1, until } = price;
    const usd = value => typeof value === 'number' ? value * usdPerUnit : value; // The limits apply after conversion.
    need(/^[A-Z]{3}$/.test(currency), [...path, 'currency'], 'Enter a three-letter code, such as INR.');
    need((currency === 'USD') === (price.usdPerUnit === undefined) && between(usdPerUnit, 1e-6, 1e4), [...path, 'usdPerUnit'],
      'Enter what one unit of the currency is worth in USD, such as 0.01.');
    need(until === undefined || (/^\d{4}-\d{2}-\d{2}$/.test(until) && Number.isFinite(Date.parse(until))), [...path, 'until'], 'Enter a full date.');
    for (const field of ['input', 'output']) need(between(usd(price[field]), 0, 1e6), [...path, field], 'Enter a price of 0 or more per million tokens.');
    need(price.cachedInput === undefined || between(usd(price.cachedInput), 0, 1e6), [...path, 'cachedInput'], 'Enter a price of 0 or more per million tokens.');
    need(price.attachment === undefined || between(usd(price.attachment), 0, 1e3), [...path, 'attachment'], 'Enter a cost from 0 to 1,000 USD for one attachment.');
  }

  // Settings with one value. Percentages are typed as 10 and saved as 0.1.
  const percentages = ['shadow.sample', 'rollout.errorRate', 'rollout.recheck', 'policy.threshold'];
  const texts = ['dataDir', 'rollout.split', 'policy.copies'];

  // Blank becomes undefined and other text NaN. The checks refuse both.
  function number(text) {
    const plain = text.trim().replace(/^\$|%$/g, '').trim();
    if (!plain) return undefined;
    if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(plain)) return Number(plain.replaceAll(',', ''));
    return /^-?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : NaN;
  }
  const share = text => { const value = number(text); return value === undefined ? value : Number((value / 100).toPrecision(12)); };
  const optional = (name, value) => value === undefined || value === '' ? {} : { [name]: value };

  /** The form as it opens. Rows refer to each other by id, so a new name never breaks a link. */
  function example() {
    return {
      providers: [
        { id: 'p1', name: 'hosted', url: 'https://api.example.com/v1', needsKey: true, keyEnv: 'HOSTED_API_KEY', streamUsage: true },
        { id: 'p2', name: 'local', url: 'http://127.0.0.1:11434/v1', needsKey: false, keyEnv: '', streamUsage: true }],
      models: [
        { ...blankModel, id: 'm1', name: 'large', provider: 'p1', model: 'provider-model-id', input: '3', output: '15', examplePrice: true },
        { ...blankModel, id: 'm2', name: 'small', provider: 'p2', model: 'local-model-id', input: '0.05', output: '0.05', examplePrice: true }],
      comparisons: [{ id: 'c1', current: 'm1', candidate: 'm2' }],
      traffic: {},
      latencyLimit: true,
      values: { webhook: false, 'alerts.webhook.urlEnv': 'INFERMIZER_ALERT_URL', port: '8788', dataDir: defaults.dataDir, timeoutSeconds: '120',
        'shadow.sample': '10', 'shadow.dailyCapUsd': '5', 'shadow.storeAnswers': false, 'shadow.retentionDays': '30', 'shadow.workers': '4', 'shadow.queue': '200',
        'rollout.steps': '10, 25, 50, 100', 'rollout.requests': '50', 'rollout.errorRate': '5', 'rollout.latencyRatio': '1.5', 'rollout.stepSeconds': '60',
        'rollout.split': 'sticky', 'rollout.recheck': '2', 'policy.minimum': '40', 'policy.threshold': '90', 'policy.evidenceDays': '30', 'policy.copies': 'one' }
    };
  }
  const blankProvider = { name: '', url: '', needsKey: true, keyEnv: '', streamUsage: true };
  const blankModel = { name: '', provider: '', model: '', input: '', output: '', cachedInput: '', attachment: '', currency: 'USD', usdPerUnit: '', until: '' };

  const nameOf = (rows, id) => rows.find(row => row.id === id)?.name.trim();

  function price(row) {
    const currency = row.currency.trim().toUpperCase();
    return { input: number(row.input), output: number(row.output), ...optional('cachedInput', number(row.cachedInput)), ...optional('attachment', number(row.attachment)),
      ...(currency !== 'USD' && { currency, usdPerUnit: number(row.usdPerUnit) }), ...optional('until', row.until) };
  }

  function value(form, key) {
    const raw = form.values[key];
    if (key === 'rollout.steps') return raw.split(/[\s,;]+/).filter(Boolean).map(share);
    if (key === 'rollout.latencyRatio' && !form.latencyLimit) return 0;
    if (key === 'shadow.retentionDays' && !form.values['shadow.storeAnswers']) return defaults.shadow.retentionDays;
    if (typeof raw === 'boolean') return raw;
    return texts.includes(key) ? raw.trim() : percentages.includes(key) ? share(raw) : number(raw);
  }

  /** The config for this form. Settings that equal the default are left out, except three that a reader should see. */
  function build(form) {
    const visible = ['shadow.sample', 'shadow.dailyCapUsd', 'shadow.storeAnswers'];
    const part = name => {
      const result = {};
      for (const key of Object.keys(defaults[name])) {
        const full = name + '.' + key;
        if (full === 'shadow.candidates') {
          if (candidates.size) result.candidates = Object.fromEntries([...candidates].map(([current, list]) => [current, [...list]]));
          continue;
        }
        const chosen = value(form, full);
        if (visible.includes(full) || JSON.stringify(chosen) !== JSON.stringify(defaults[name][key])) result[key] = chosen;
      }
      return Object.keys(result).length ? { [name]: result } : {};
    };
    const candidates = new Map();
    for (const row of form.comparisons) {
      const current = nameOf(form.models, row.current), candidate = nameOf(form.models, row.candidate);
      if (current && candidate && current !== candidate) candidates.set(current, (candidates.get(current) ?? new Set()).add(candidate));
    }
    const top = {};
    for (const key of ['port', 'dataDir', 'timeoutSeconds']) if (value(form, key) !== defaults[key]) top[key] = value(form, key);
    return { ...top,
      providers: Object.fromEntries(form.providers.map(row => [row.name.trim(), { url: row.url.trim(),
        ...(row.needsKey && { keyEnv: row.keyEnv.trim() }), ...(!row.streamUsage && { streamUsage: false }) }])),
      models: Object.fromEntries(form.models.map(row => [row.name.trim(), { provider: nameOf(form.providers, row.provider), ...optional('model', row.model.trim()), price: price(row) }])),
      ...part('shadow'), ...part('rollout'), ...part('policy'),
      ...(form.values.webhook && { alerts: { webhook: { urlEnv: form.values['alerts.webhook.urlEnv'].trim() } } }) };
  }

  // A form field is named like a config path, but with the id of its row: models.m1.input.
  function toField(form, [group, name, ...rest]) {
    const row = ['providers', 'models'].includes(group) && form[group].find(row => row.name.trim() === name);
    return row ? [group, row.id, rest.at(-1) ?? 'name'].join('.') : [group, name, ...rest].filter(part => part !== undefined).join('.');
  }
  function toPath(form, field) {
    const [group, id, property] = field.split('.'), row = Array.isArray(form[group]) && form[group].find(row => row.id === id);
    if (field === 'latencyLimit') return ['rollout', 'latencyRatio'];
    if (!row) return field.split('.');
    if (group === 'comparisons') return ['shadow', 'candidates', nameOf(form.models, row.current)];
    return [group, row.name.trim(), ...(property === 'name' ? [] : property === 'needsKey' ? ['keyEnv'] : modelFields.includes(property) ? ['price', property] : [property])];
  }

  /** What must be fixed before there is a file, as { field, message }, at most one for each field. */
  function problems(form) {
    const found = new Map();
    const add = (field, message) => { if (!found.has(field)) found.set(field, message); };
    if (!form.providers.length) add('providers', 'Add at least one provider.');
    for (const group of ['providers', 'models']) {
      const seen = new Set();
      for (const row of form[group]) {
        const name = row.name.trim();
        if (!name) add(`${group}.${row.id}.name`, 'Enter a name.');
        else if (seen.has(name)) add(`${group}.${row.id}.name`, 'This name is already used. Each one must be different.');
        seen.add(name);
      }
    }
    for (const row of form.providers) if (row.needsKey && !row.keyEnv.trim()) add(`providers.${row.id}.keyEnv`, 'Enter the name of the environment variable that will hold the key, such as PROVIDER_API_KEY.');
    for (const row of form.models) if (!form.providers.some(({ id }) => id === row.provider)) add(`models.${row.id}.provider`, 'Choose a provider.');
    const pairs = new Set();
    for (const { id, current, candidate } of form.comparisons) {
      if (!current) add(`comparisons.${id}.current`, 'Choose a model.');
      if (!candidate) add(`comparisons.${id}.candidate`, 'Choose a model.');
      if (!current || !candidate) continue;
      if (current === candidate) add(`comparisons.${id}.candidate`, 'Choose a different model. A model cannot be compared with itself.');
      else if (pairs.has(current + ' ' + candidate)) add(`comparisons.${id}.candidate`, 'This comparison is already in the list.');
      pairs.add(current + ' ' + candidate);
    }
    for (const { path, message } of check(build(form))) add(toField(form, path), message);
    return [...found].map(([field, message]) => ({ field, message }));
  }

  const usdPrice = row => { const { usdPerUnit = 1, input, output } = price(row); return { input: input * usdPerUnit, output: output * usdPerUnit }; };
  const utcDay = () => new Date().toISOString().slice(0, 10);

  /** Choices with consequences, and example values that are still in place (kind "example"). */
  function warnings(form, today = utcDay()) {
    const found = [], add = (field, message, kind = 'warning') => found.push({ field, message, kind });
    const { values } = form, model = id => form.models.find(row => row.id === id);
    for (const row of form.providers) {
      const field = `providers.${row.id}.`, key = row.keyEnv.trim();
      if (/^https?:\/\/([^/]*\.)?example\.(com|org|net)([:/]|$)/i.test(row.url.trim())) add(field + 'url', 'Example address', 'example');
      if (/\/chat\/completions\/*$/.test(row.url.trim())) add(field + 'url', 'The gateway adds /chat/completions itself. Leave it out here.');
      if (row.needsKey && ['INFERMIZER_GATEWAY_TOKEN', 'INFERMIZER_ADMIN_TOKEN'].includes(key)) {
        add(field + 'keyEnv', 'This variable holds a token of the gateway itself. The provider would receive it. Use a different name.');
      }
    }
    for (const row of form.models) {
      const field = `models.${row.id}.`;
      if (['provider-model-id', 'local-model-id'].includes(row.model.trim())) add(field + 'model', 'Example ID', 'example');
      if (row.examplePrice) add(field + 'input', 'Example prices', 'example');
      if (row.until && row.until < today) add(field + 'until', 'This price has ended. The gateway treats the cost as unknown, so it cannot support a switch.');
    }
    if (!form.comparisons.length) add('comparisons', 'Nothing will be compared. The gateway only forwards requests.');
    for (const row of form.comparisons) {
      const current = model(row.current), small = model(row.candidate);
      if (!current || !small || current === small) continue;
      const a = usdPrice(current), b = usdPrice(small), names = [small.name.trim() || 'This model', current.name.trim() || 'the current model'];
      if (b.input >= a.input && b.output >= a.output) add(`comparisons.${row.id}.candidate`, `${names[0]} is not cheaper than ${names[1]}, so a switch cannot save money.`);
      else if (b.input > a.input || b.output > a.output) {
        const [more, less] = b.input > a.input ? ['input', 'output'] : ['output', 'input'];
        add(`comparisons.${row.id}.candidate`, `${names[0]} costs more than ${names[1]} for ${more} and less for ${less}. Whether it saves money depends on your requests.`);
      }
    }
    const sample = value(form, 'shadow.sample');
    if (sample === 1) add('shadow.sample', 'Every labelled request is sent again to each smaller model, until the daily cap is reached.');
    if (sample === 0) add('shadow.sample', 'No request is copied, so the gateway collects no evidence of its own.');
    if (value(form, 'shadow.dailyCapUsd') === 0) add('shadow.dailyCapUsd', 'A cap of 0 stops every copy that costs money. Only models with a price of 0 are compared.');
    if (values['shadow.storeAnswers']) {
      add('shadow.storeAnswers', `Full prompts and answers are written, unencrypted, to ${values.dataDir.trim().replace(/\/+$/, '')}/pairs.jsonl. Protect that folder like the data in the prompts.`);
      if (value(form, 'shadow.retentionDays') === 0) add('shadow.retentionDays', 'Stored prompts and answers are never deleted for you.');
    }
    if (!form.latencyLimit) add('latencyLimit', 'A smaller model that answers slowly will not be stopped.');
    if (value(form, 'rollout.recheck') === 0) add('rollout.recheck', 'After a complete switch, the gateway no longer compares answers.');
    return found;
  }

  /**
   * True when text looks like a secret. It would rather clear a strange name than show a key.
   * An address may hold a long account ID, so only its user name, password and query count.
   */
  function looksLikeKey(field, text) {
    const plain = text.trim();
    if (field.endsWith('.urlEnv') && /[:/?#]/.test(plain)) return true;
    if (/^sk-/i.test(plain)) return true;
    if (/(^|[^a-z0-9])(((sk|rk|pk)[-_]|gsk_|xai-|hf_|gh[oprsu]_|github_pat_|glpat-|AIza|AKIA|xox[abprs]-)[\w-]{16,}|eyJ[\w-]{10,}\.[\w-]{10,}|bearer\s+\S{8,})/i.test(plain)) return true;
    const random = part => part.length >= 24 && (part.match(/\d/g) ?? []).length >= 3 && (part.match(/[a-z]/gi) ?? []).length >= 3;
    if (/^[a-z]+:\/\//i.test(plain)) {
      return /^[a-z]+:\/\/[^/?#]*:[^/?#]+@/i.test(plain) || (plain.split(/[?#]/).slice(1).join('&').split(/[&=]/)).some(part => random(part) || part.length >= 32);
    }
    if (plain.split(/[^A-Za-z0-9]+/).some(random)) return true;
    return field.endsWith('.keyEnv') && plain.length >= 20 && !/^[A-Z][A-Z0-9_]*$/.test(plain);
  }

  /**
   * What copies cost on an average day, in USD micros. A price in USD per million tokens is
   * also micros per token. `stops` is the share of the day's copies that the cap still pays
   * for. `held` is the least the gateway sets aside for one copy without an output limit.
   */
  function estimate(form, today = utcDay()) {
    const currents = [...new Set(form.comparisons.map(row => row.current))].map(id => form.models.find(row => row.id === id)).filter(Boolean);
    if (!currents.length) return { state: 'nothing' };
    const cap = value(form, 'shadow.dailyCapUsd') * 1e6, sample = value(form, 'shadow.sample');
    if (!between(sample, 0, 1) || !between(cap, 0, 1e12)) return { state: 'invalid' };
    let cost = 0, copies = 0, held = 0;
    for (const current of currents) {
      const traffic = ['requests', 'input', 'output'].map(name => number(form.traffic[current.id]?.[name] ?? ''));
      if (traffic.includes(undefined)) return { state: 'empty' };
      if (!traffic.every(n => between(n, 0, 1e12))) return { state: 'invalid' };
      const [requests, input, output] = traffic;
      for (const id of new Set(form.comparisons.filter(row => row.current === current.id).map(row => row.candidate))) {
        const small = form.models.find(row => row.id === id);
        if (!small || small === current) return { state: 'invalid' };
        if (small.until && small.until < today) return { state: 'expired', model: small.name.trim() };
        const unit = usdPrice(small), one = input * unit.input + output * unit.output;
        if (!Number.isFinite(one)) return { state: 'invalid' };
        copies += requests * sample;
        cost += requests * sample * one;
        held = Math.max(held, input * unit.input + outputLimit * unit.output);
      }
    }
    return { state: 'ready', cost, copies, cap, held, stops: cost > cap ? cap / cost : 1 };
  }

  /** Good results in a row that a switch needs under this policy, or null when it is out of reach. */
  function checksWithoutFailure(form) {
    const limits = { minimum: value(form, 'policy.minimum'), threshold: value(form, 'policy.threshold') };
    if (!whole(limits.minimum, 1, 100000) || !between(limits.threshold, 0.5, 0.999)) return null;
    const more = policies.checksNeeded({ passed: 1, checked: 1 }, limits);
    return more === null ? null : more + 1;
  }

  /** The config as lines of JSON, each with the path of the value that starts on it. */
  function lines(config, width = 50) {
    const flat = item => Array.isArray(item) ? '[' + item.map(flat).join(', ') + ']'
      : item && typeof item === 'object' ? '{ ' + Object.entries(item).map(([key, inner]) => JSON.stringify(key) + ': ' + flat(inner)).join(', ') + ' }' : JSON.stringify(item);
    const walk = (item, path, before, after) => {
      const indent = '  '.repeat(path.length), entries = item && typeof item === 'object' && !Array.isArray(item) ? Object.entries(item) : [];
      const simple = !entries.some(([, inner]) => inner && typeof inner === 'object' && !Array.isArray(inner));
      const text = indent + before + (entries.length || Array.isArray(item) || typeof item !== 'object' ? flat(item) : '{}') + after;
      if (!entries.length || (path.length && simple && text.length <= width)) return [{ path, text }];
      return [{ path, text: indent + before + '{' },
        ...entries.flatMap(([key, inner], i) => walk(inner, [...path, key], JSON.stringify(key) + ': ', i < entries.length - 1 ? ',' : '')),
        { path, text: indent + '}' + after }];
    };
    return walk(config, [], '', '');
  }

  /** The commands and names for the steps after the file. They never contain a key or a token. */
  const quoted = text => "'" + String(text).replaceAll("'", "'\\''") + "'";
  // A header cannot carry every letter, and a shell gives some of them a meaning.
  const headerText = text => encodeURIComponent(text).replace(/[!'()*]/g, letter => '%' + letter.charCodeAt(0).toString(16).toUpperCase());

  /** Read what the workspace put in the address. Text that the gateway would refuse is ignored. */
  function fromAddress(hash) {
    const given = new URLSearchParams(hash.replace(/^#/, '')), read = name => given.get(name) ?? '';
    const [task, current, candidate] = ['task', 'current', 'candidate'].map(read);
    return [task, current, candidate].every(label) && current !== candidate ? { task, current, candidate } : null;
  }

  function nextSteps(config, task = 'Ticket routing') {
    const port = config.port ?? defaults.port, address = `http://127.0.0.1:${port || 'PORT'}/v1`;
    const [first] = Object.keys(config.shadow?.candidates ?? config.models);
    const body = JSON.stringify({ model: first, messages: [{ role: 'user', content: 'Hello' }] }).replaceAll("'", "'\\''");
    const grade = `node judge/run.js --pairs ${quoted((config.dataDir ?? defaults.dataDir) + '/pairs.jsonl')} --out local-data/graded.jsonl --model JUDGE --url http://127.0.0.1:11434/v1`;
    const candidate = config.shadow?.candidates?.[first]?.[0], atPort = port === defaults.port ? '' : ' --port ' + (port || 'PORT');
    const read = name => ({ name, command: `read -rs ${name} && export ${name}` });
    return { address, anyPort: port === 0, model: first,
      ...(config.alerts?.webhook && { webhook: read(config.alerts.webhook.urlEnv) }),
      keys: [...new Set(Object.values(config.providers).map(provider => provider.keyEnv).filter(Boolean))].map(read),
      tokens: ['INFERMIZER_GATEWAY_TOKEN', 'INFERMIZER_ADMIN_TOKEN'].map(read),
      create: `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`,
      start: 'node gateway/index.js local-data/gateway.json',
      request: [`curl ${address}/chat/completions`, '-H "authorization: Bearer $INFERMIZER_GATEWAY_TOKEN"', '-H "content-type: application/json"',
        '-H "x-infermizer-employee: person-1"', '-H "x-infermizer-team: support"', `-H "x-infermizer-task: ${headerText(task)}"`, `-d '${body}'`].join(' \\\n  '),
      candidate, stored: Boolean(config.shadow?.storeAnswers),
      grade, send: `${grade} --labels local-data/judge-labels.jsonl --gateway http://127.0.0.1:${port || 'PORT'}`,
      evidence: 'node gateway/ctl.js evidence --checks ~/Downloads/checks.jsonl' + atPort,
      promote: `node gateway/ctl.js promote --task ${quoted(task)} --current ${quoted(first)} --candidate ${quoted(candidate ?? 'CANDIDATE')}` + atPort,
      status: 'node gateway/ctl.js status' + atPort };
  }

  return { defaults, check, example, blankProvider, blankModel, build, problems, warnings, looksLikeKey, estimate, checksWithoutFailure, lines, fromAddress, nextSteps, toPath };
})();
if (typeof module !== 'undefined') module.exports = InferSetup;
