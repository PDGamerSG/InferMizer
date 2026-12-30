const test = require('node:test');
const assert = require('node:assert/strict');
const { configure } = require('../gateway/config');
const sample = require('../gateway/example.json');
const sarvam = require('../gateway/sarvam.json');
const setup = require('../src/setup');

const env = new Proxy({}, { get: (_, name) => name === 'INFERMIZER_ALERT_URL' ? 'http://localhost/' : 'stub' }); // Every environment variable is set.
const copy = value => JSON.parse(JSON.stringify(value));
const accepted = config => { try { configure(config, env); return true; } catch (error) { assert.match(error.message, /^Gateway config: /); return false; } };
const same = (config, note) => assert.equal(!setup.check(config).length, accepted(config), (note ?? '') + ' ' + JSON.stringify(config));

// Always the same numbers, so that a failure can be repeated.
function randomizer(seed) {
  const random = () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  return { chance: p => random() < p, pick: list => list[Math.floor(random() * list.length)] };
}

const base = { providers: { p: { url: 'https://api.example.com/v1', keyEnv: 'P_KEY' } },
  models: { large: { provider: 'p', price: { input: 3, output: 15 } }, small: { provider: 'p', model: 'id', price: { input: 1, output: 2 } } } };
const price = change => ({ models: { m: { provider: 'p', price: { input: 1, output: 1, ...change } } } });
const provider = change => ({ providers: { p: { url: 'https://api.example.com', ...change } } });

test('the defaults equal those of the gateway', () => {
  const { providers, models, ...rest } = configure(base, env);
  assert.deepEqual(setup.defaults, rest);
});

const table = {
  valid: [{}, { port: 0 }, { port: 65535 }, { dataDir: '/tmp/x' }, { timeoutSeconds: 0.01 }, { shadow: null }, { shadow: { candidates: { large: ['small'] } } },
    { shadow: { sample: 0, dailyCapUsd: 0 } }, { shadow: { sample: 1, storeAnswers: true, retentionDays: 3650 } }, { rollout: { steps: [0.001, 1] } }, { rollout: { latencyRatio: 0 } },
    { rollout: { recheck: 0, split: 'random', errorRate: 0.99, stepSeconds: 604800 } }, { policy: { minimum: 1, threshold: 0.5, evidenceDays: 1 } }, { policy: { threshold: 0.999 } },
    provider({ keyEnv: 'A' }), provider({ url: 'http://localhost:1234/v1' }), provider({ url: 'http://[::1]:1/' }), provider({ streamUsage: false }),
    price({ currency: 'INR', usdPerUnit: 0.01, until: '2026-12-31' }), price({ currency: 'USD' }), price({ input: 0, output: 0, cachedInput: 0, attachment: 1000 }),
    price({ input: 1e8, currency: 'IDR', usdPerUnit: 0.0001 }),
    { models: { m: { provider: 'p', price: { input: 1, output: 1 }, settings: { reasoning_effort: null, max_tokens: 10, temperature: 0 } } } },
    { models: { m: { provider: 'p', price: { input: 1, output: 1 }, settings: { max_completion_tokens: 10 } } } }],
  invalid: [{ extra: 1 }, { port: -1 }, { port: 1.5 }, { port: '8788' }, { port: null }, { dataDir: '' }, { timeoutSeconds: 0 }, { timeoutSeconds: 3601 }, { providers: {} }, { providers: null }, { providers: [] },
    { models: {} }, { models: null }, { models: { m: null } }, { models: { ' m': { provider: 'p', price: { input: 1, output: 1 } } } }, { models: { '=m': { provider: 'p', price: { input: 1, output: 1 } } } },
    { models: { ['m'.repeat(81)]: { provider: 'p', price: { input: 1, output: 1 } } } }, { models: { m: { provider: 'q', price: { input: 1, output: 1 } } } }, { models: { m: { provider: 'p' } } },
    { models: { m: { provider: 'p', model: '', price: { input: 1, output: 1 } } } }, { models: { m: { provider: 'p', price: { input: 1, output: 1 }, settings: { top_p: 1 } } } },
    provider({ url: 'http://example.com' }), provider({ url: 'nothing' }), provider({ url: 'https://u:p@example.com' }), provider({ url: 'https://example.com?k=1' }), provider({ url: 'https://example.com#k' }),
    provider({ url: 'ftp://localhost' }), provider({ keyEnv: 'lower_case' }), provider({ keyEnv: '' }), provider({ keyEnv: null }), provider({ key: 'x' }), provider({ streamUsage: 'yes' }),
    price({ input: -1 }), price({ output: null }), price({ output: '1' }), price({ input: 1e6 + 1 }), price({ cachedInput: -1 }), price({ attachment: 1001 }), price({ tokens: 1 }), price({ currency: 'INR' }),
    price({ usdPerUnit: 1 }), price({ currency: 'inr', usdPerUnit: 1 }), price({ currency: 'INR', usdPerUnit: 0 }), price({ until: 'soon' }), price({ until: '2026-13-01' }), price({ input: 1e5, currency: 'KWD', usdPerUnit: 100 }),
    { shadow: [] }, { shadow: { storeAnswer: true } }, { shadow: { sample: 1.1 } }, { shadow: { workers: 0 } }, { shadow: { workers: 65 } }, { shadow: { queue: 1001 } }, { shadow: { dailyCapUsd: -1 } }, { shadow: { storeAnswers: 1 } },
    { shadow: { retentionDays: 3651 } }, { shadow: { candidates: { large: ['large'] } } }, { shadow: { candidates: { large: ['small', 'small'] } } }, { shadow: { candidates: { large: 'small' } } }, { shadow: { candidates: { other: ['small'] } } },
    { shadow: { candidates: { large: ['other'] } } }, { shadow: { candidates: null } }, { rollout: { steps: [] } }, { rollout: { steps: [0.5, 0.5] } }, { rollout: { steps: [0.5, 0.1] } }, { rollout: { steps: [2] } }, { rollout: { steps: 0.5 } },
    { rollout: { steps: Array.from({ length: 21 }, (_, i) => (i + 1) / 100) } }, { rollout: { requests: 0 } }, { rollout: { errorRate: 1 } }, { rollout: { latencyRatio: 0.5 } }, { rollout: { latencyRatio: 101 } }, { rollout: { stepSeconds: -1 } },
    { rollout: { split: 'even' } }, { rollout: { recheck: 1.1 } }, { policy: { minimum: 0 } }, { policy: { threshold: 0.49 } }, { policy: { threshold: 1 } }, { policy: { evidenceDays: 0 } }]
};
for (const [kind, changes] of Object.entries(table)) test('the page and the gateway agree on ' + kind + ' configs', () => {
  for (const change of changes) {
    assert.equal(accepted({ ...base, ...change }), kind === 'valid', JSON.stringify(change));
    same({ ...base, ...change });
  }
});

test('the page and the gateway agree on other values and on the shipped examples', () => {
  for (const value of [null, [], 'text', 1, {}, sample, sarvam]) same(value);
  assert.deepEqual([setup.check(sample), setup.check(sarvam)], [[], []]);
});

test('the page and the gateway agree when any value of a full config changes', () => {
  const { pick, chance } = randomizer(1);
  const full = { ...copy(sample), models: { ...copy(sample.models), indic: { ...copy(sarvam.models.indic), provider: 'local' } } };
  full.shadow = { ...full.shadow, retentionDays: 5, candidates: { large: ['small', 'indic'] } };
  full.rollout.recheck = 0.1;
  full.policy.evidenceDays = 9;
  const values = [null, '', 'x', 'large', 'https://a.example', 'INR', 'USD', '2026-02-30', true, false, 0, 1, -1, 0.5, 1.5, 2, 100, 1e7, [], {}, [1], ['small'], ['X']];
  let good = 0;
  for (let i = 0; i < 4000; i++) {
    const config = copy(full);
    for (let edits = pick([1, 1, 2]); edits; edits--) {
      let node = config;
      for (;;) {
        const keys = Object.keys(node);
        if (!keys.length) break;
        const key = pick(keys);
        if (node[key] && typeof node[key] === 'object' && chance(0.85)) { node = node[key]; continue; }
        if (chance(0.15)) delete node[key]; else if (chance(0.1)) node.surprise = 1; else node[key] = copy(pick(values));
        break;
      }
    }
    good += accepted(config);
    same(config);
  }
  assert.ok(good > 400 && good < 3600, good + ' valid');
});

test('the example form gives a short valid file that keeps the three settings a reader should see', () => {
  const form = setup.example();
  assert.deepEqual(setup.problems(form), []);
  const config = setup.build(form);
  assert.ok(accepted(config));
  assert.deepEqual(config, {
    providers: sample.providers,
    models: { large: { provider: 'hosted', model: 'provider-model-id', price: { input: 3, output: 15 } }, small: sample.models.small },
    shadow: { sample: 0.1, candidates: { large: ['small'] }, dailyCapUsd: 5, storeAnswers: false } });
  assert.deepEqual(setup.warnings(form).map(({ field, kind }) => [field, kind]), [['providers.p1.url', 'example'], ['models.m1.model', 'example'], ['models.m1.input', 'example'],
    ['models.m2.model', 'example'], ['models.m2.input', 'example']]);
});

test('every file that the form can make is accepted by the gateway', () => {
  const { pick, chance } = randomizer(2);
  const numbers = ['0', '1', '2.5', '5', '10', '33.3', '60', '100', '1,000', '$3', '7%', '', '-1', 'abc', '1e3', '0.07', '3650', '65535', '1000000'];
  const names = ['large', 'small', "Bob's model", '__proto__', 'constructor', '7', ' spaced ', '=bad', '', 'हिन्दी'];
  let good = 0;
  for (let i = 0; i < 6000; i++) {
    const form = setup.example(), risk = pick([0.02, 0.1, 0.4]);
    if (chance(0.3)) form.providers.push({ ...setup.blankProvider, id: 'p3', name: 'third', url: 'https://third.example/v1/', keyEnv: 'THIRD' });
    if (chance(0.3)) form.models.push({ ...setup.blankModel, id: 'm3', name: 'medium', provider: 'p1', input: '1', output: '2' });
    if (chance(0.3)) form.comparisons.push({ id: 'c2', current: pick(['m1', 'm2', '']), candidate: pick(['m1', 'm2', 'm3']) });
    if (chance(0.1)) form.comparisons = [];
    if (chance(0.05)) form.providers.shift();
    for (const row of form.providers) {
      if (chance(risk)) row.name = pick(names);
      if (chance(risk)) row.url = pick(['http://localhost:1/v1', 'http://a.example', 'https://a.example/v1?x=1', 'text', '']);
      if (chance(risk)) row.keyEnv = pick(['A_KEY', 'a_key', '', '9A']);
      if (chance(risk)) row.needsKey = chance(0.5);
      if (chance(risk)) row.streamUsage = false;
    }
    for (const row of form.models) {
      if (chance(risk)) row.name = pick(names);
      if (chance(risk)) row.provider = pick(['p1', 'p2', '']);
      if (chance(risk)) row.model = pick(['', 'vendor/model:free']);
      for (const field of ['input', 'output', 'cachedInput', 'attachment', 'usdPerUnit']) if (chance(risk)) row[field] = pick(numbers);
      if (chance(risk)) row.currency = pick(['INR', 'inr', 'USD', 'usd', '', 'RUPEE']);
      if (chance(risk)) row.until = '2026-12-31';
    }
    for (const key of Object.keys(form.values)) if (chance(risk / 2)) form.values[key] = typeof form.values[key] === 'boolean' ? !form.values[key] : key === 'rollout.split' ? 'random' : pick(numbers);
    if (chance(0.1)) form.values['rollout.steps'] = pick(['5 50', '1,2,3', '100', '50, 10', '', '0.05']);
    if (chance(0.1)) form.latencyLimit = false;
    setup.warnings(form);
    if (setup.problems(form).length) continue;
    good++;
    const config = JSON.parse(setup.lines(setup.build(form)).map(line => line.text).join('\n'));
    assert.ok(accepted(config), JSON.stringify(config));
    assert.deepEqual(config, copy(setup.build(form)));
  }
  assert.ok(good > 1000 && good < 5500, good + ' valid');
});

test('names rows by id, so a new name reaches every use of it', () => {
  const form = setup.example();
  form.models[1].name = 'tiny';
  form.providers[1].name = 'laptop';
  const config = setup.build(form);
  assert.deepEqual(config.shadow.candidates, { large: ['tiny'] });
  assert.equal(config.models.tiny.provider, 'laptop');
  assert.deepEqual(setup.toPath(form, 'models.m2.input'), ['models', 'tiny', 'price', 'input']);
  form.models[1].name = 'large';
  assert.deepEqual(setup.problems(form).map(problem => problem.field), ['models.m2.name']);
});

test('points each problem at one field', () => {
  const form = setup.example(), fields = () => setup.problems(form).map(problem => problem.field);
  form.models[0].provider = '';
  form.models[1].input = 'free';
  form.providers[0].keyEnv = '';
  form.values['shadow.sample'] = '101';
  form.comparisons.push({ id: 'c2', current: 'm1', candidate: 'm2' }, { id: 'c3', current: 'm1', candidate: 'm1' });
  assert.deepEqual(fields().sort(), ['comparisons.c2.candidate', 'comparisons.c3.candidate', 'models.m1.provider', 'models.m2.input', 'providers.p1.keyEnv', 'shadow.sample']);
  Object.assign(form, { providers: [], models: [], comparisons: [] });
  assert.deepEqual(fields().sort(), ['models', 'providers', 'shadow.sample']);
});

test('warns about choices with consequences', () => {
  const form = setup.example();
  Object.assign(form.values, { 'shadow.sample': '100', 'shadow.dailyCapUsd': '0', 'shadow.storeAnswers': true, 'shadow.retentionDays': '0' });
  form.latencyLimit = false;
  form.models[1].output = '15';
  form.models[1].until = '2026-01-01';
  const found = () => setup.warnings(form, '2026-12-27').filter(({ kind }) => kind === 'warning');
  assert.deepEqual(found().map(({ field }) => field), ['models.m2.until', 'shadow.sample', 'shadow.dailyCapUsd', 'shadow.storeAnswers', 'shadow.retentionDays', 'latencyLimit']);
  assert.match(found().find(({ field }) => field === 'shadow.storeAnswers').message, /unencrypted, to local-data\/gateway\/pairs\.jsonl/);
  form.models[1].input = '3';
  assert.match(found().find(({ field }) => field === 'comparisons.c1.candidate').message, /^small is not cheaper than large/);
  form.models[1].output = '1';
  form.models[1].input = '4';
  assert.match(found().find(({ field }) => field === 'comparisons.c1.candidate').message, /more than large for input and less for output/);
  // 300 rupees at 0.01 are 3 USD, so the currency counts and not the number alone.
  Object.assign(form.models[1], { input: '200', currency: 'INR', usdPerUnit: '0.01' });
  assert.ok(!found().some(({ field }) => field.startsWith('comparisons')));
});

test('recognizes keys in any field and leaves normal values alone', () => {
  const random = 'a8Kd92LmQ0z7'.repeat(3);
  for (const [field, text] of [['providers.p1.keyEnv', 'sk-'], ['models.m1.model', 'sk-proj-abc'], ['port', random], ['models.m1.name', 'gsk_' + random], ['providers.p1.url', random],
    ['providers.p1.url', 'https://user:pass@example.com'], ['providers.p1.url', 'https://example.com/v1?key=' + random], ['providers.p1.keyEnv', 'my provider secret value'], ['dataDir', 'Bearer ' + random]]) {
    assert.ok(setup.looksLikeKey(field, text), field + ' ' + text);
  }
  for (const [field, text] of [['providers.p1.keyEnv', 'PROVIDER_API_KEY'], ['providers.p1.keyEnv', 'A_VERY_LONG_NAME_FOR_THE_PROVIDER_API_KEY_2'], ['providers.p1.keyEnv', 'provider_key'],
    ['models.m1.model', 'meta-llama/Meta-Llama-3.1-405B-Instruct-Turbo'], ['models.m1.model', 'Qwen3-Coder-480B-A35B-Instruct-FP8'], ['models.m1.model', 'claude-sonnet-4-5-20250929'],
    ['models.m1.model', 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123def456'], ['providers.p1.url', 'https://api.example.com/accounts/0123456789abcdef0123456789abcdef/v1'],
    ['rollout.steps', '10, 25, 50, 100'], ['dataDir', '/Users/name/Projects/company/gateway-data-2026']]) {
    assert.ok(!setup.looksLikeKey(field, text), field + ' ' + text);
  }
});

test('estimates the cost of copies and when the cap stops them', () => {
  const form = setup.example();
  assert.equal(setup.estimate(form).state, 'empty');
  form.traffic.m1 = { requests: '20,000', input: '1000', output: '500' };
  Object.assign(form.models[1], { input: '1', output: '4' });
  // 2,000 copies of 1,000 + 2,000 micros each.
  assert.deepEqual(setup.estimate(form), { state: 'ready', copies: 2000, cost: 6e6, cap: 5e6, held: 1000 + 4096 * 4, stops: 5 / 6 });
  form.values['shadow.dailyCapUsd'] = '6';
  assert.equal(setup.estimate(form).stops, 1);
  Object.assign(form.models[1], { input: '100', output: '400', currency: 'INR', usdPerUnit: '0.01' });
  assert.equal(setup.estimate(form).cost, 6e6);
  form.models[1].until = '2026-01-01';
  assert.deepEqual(setup.estimate(form, '2026-01-02'), { state: 'expired', model: 'small' });
  form.comparisons = [];
  assert.equal(setup.estimate(form).state, 'nothing');
});

test('takes the number of checks from the decision rule', () => {
  const form = setup.example(), { lowerBound } = require('../src/engine');
  const total = setup.checksWithoutFailure(form);
  assert.ok(lowerBound(total, total) >= 0.9 && (total === 40 || lowerBound(total - 1, total - 1) < 0.9));
  form.values['policy.threshold'] = '';
  assert.equal(setup.checksWithoutFailure(form), null);
});

test('writes next steps that quote names safely and never hold a secret', () => {
  const form = setup.example();
  form.models[0].name = "Bob's model";
  form.values.port = '9000';
  const steps = setup.nextSteps(setup.build(form));
  assert.equal(steps.address, 'http://127.0.0.1:9000/v1');
  assert.ok(steps.request.includes(`-d '{"model":"Bob'\\''s model"`));
  assert.deepEqual(steps.keys, [{ name: 'HOSTED_API_KEY', command: 'read -rs HOSTED_API_KEY && export HOSTED_API_KEY' }]);
  assert.equal(steps.status, 'node gateway/ctl.js status --port 9000');
  assert.equal(setup.nextSteps(setup.build(setup.example())).status, 'node gateway/ctl.js status');
});

test('webhook setup is optional and only accepts a variable name', () => {
  const form = setup.example(), field = 'alerts.webhook.urlEnv';
  assert.equal(setup.build(form).alerts, undefined);
  form.values.webhook = true;
  form.values[field] = 'ALERT_URL';
  const config = setup.build(form);
  assert.deepEqual(config.alerts, { webhook: { urlEnv: 'ALERT_URL' } });
  assert.deepEqual(setup.problems(form), []);
  assert.ok(configure(config, { HOSTED_API_KEY: 'stub', ALERT_URL: 'http://localhost/' }));
  assert.equal(setup.nextSteps(config).webhook.name, 'ALERT_URL');
  for (const alerts of [null, [], { surprise: true }, { webhook: { urlEnv: 'HOOK', extra: true } }, { webhook: { urlEnv: ['HOOK'] } }]) {
    assert.ok(setup.check({ ...config, alerts }).length);
  }
  for (const value of ['', 'bad name', 'HOSTED_API_KEY', 'https://example.invalid/private']) {
    form.values[field] = value;
    assert.ok(setup.problems(form).some(item => item.field === field));
  }
  assert.ok(setup.looksLikeKey(field, form.values[field]));
  form.values.webhook = false;
  assert.deepEqual(setup.problems(form), []);
  assert.equal(setup.build(form).alerts, undefined);
});
test('takes a task and two models from the address, and refuses anything else', () => {
  const address = (task, current, candidate) => '#' + new URLSearchParams({ task, current, candidate });
  assert.deepEqual(setup.fromAddress(address('Rückfragen & more', 'Large', 'Small')), { task: 'Rückfragen & more', current: 'Large', candidate: 'Small' });
  for (const bad of ['', '#', '#%', '#task=a', address('a', 'b', 'b'), address('=1', 'b', 'c'), address('a'.repeat(81), 'b', 'c'), address('a\nb', 'b', 'c')]) assert.equal(setup.fromAddress(bad), null, bad);
});
test('the steps reach a switch, with every name quoted for the shell', () => {
  const form = setup.example();
  form.models[0].name = "Bob's $(id)";
  let steps = setup.nextSteps(setup.build(form), "It's 100% `x`!");
  assert.equal(steps.promote, "node gateway/ctl.js promote --task 'It'\\''s 100% `x`!' --current 'Bob'\\''s $(id)' --candidate 'small'");
  assert.ok(steps.request.includes('-H "x-infermizer-task: It%27s%20100%25%20%60x%60%21"'));
  assert.equal(steps.stored, false);
  form.values['shadow.storeAnswers'] = true;
  form.values.port = '9000';
  steps = setup.nextSteps(setup.build(form));
  assert.equal(steps.stored, true);
  assert.ok(steps.grade.includes("--pairs 'local-data/gateway/pairs.jsonl'"));
  assert.ok(steps.send.endsWith('--labels local-data/judge-labels.jsonl --gateway http://127.0.0.1:9000'));
  assert.ok(steps.promote.endsWith("--candidate 'small' --port 9000"));
});
