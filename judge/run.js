'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const judge = require('../src/judge');
const engine = require('../src/engine');
const { header, parse } = require('../src/usage');
const { byScript } = require('../src/language');
const { createHash } = require('node:crypto');
const { decide } = require('../src/compare');

const help = `Usage: node judge/run.js --pairs FILE --out FILE --model NAME [options]

Grades pairs of answers with a language model. Each pair is graded in both orders.

  --pairs FILE       Answer pairs, one JSON object per line
  --out FILE         Graded pairs. An existing file is continued, so a stopped run loses nothing
  --model NAME       Model that grades. Use neither the current nor the candidate model
  --rubrics FILE     JSON array of task rubrics. Other tasks use general-1
  --url URL          OpenAI-compatible address (default https://api.openai.com/v1)
  --key-env NAME     Environment variable that holds the API key (default OPENAI_API_KEY)
  --allow-remote     Send requests, answers and matching rubrics outside this computer
  --price IN,OUT     USD per million input and output tokens of the judge
  --max-usd N        Stop before the judge costs more than this. Required with --price
  --parallel N       Pairs graded at the same time, 1 to 16 (default 4)
  --max-tokens N     Longest grade in tokens (default 1000)
  --checks FILE      Write private checks for approval with Add checks
  --csv FILE         Write daily totals for spend only. Needs --labels if the judge graded any pair
  --count-copies     Count requests that differ only in numbers one by one. Use it only if the
                     number is the point of the task. Normally each group counts once
  --candidate NAME   Use only the pairs of this candidate model
  --labels FILE      Labels downloaded from judge.html. They replace the judge's grades for those pairs
  --gateway URL      Send the results to a gateway on this computer, as evidence for a promotion.
                     Needs --labels and the environment variable INFERMIZER_ADMIN_TOKEN
`;

const local = host => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Returns ask(messages), which gives the reply text and the tokens used.
function client({ url, model, key, maxTokens }, { transport = fetch, wait = pause } = {}) {
  const { hostname } = new URL(url);
  // Newer OpenAI models reject max_tokens and a fixed temperature. Other servers expect them.
  const settings = hostname === 'api.openai.com' ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens, temperature: 0 };
  // `again` says whether the limit allows one more call after a lost one, which may have been charged.
  return async (messages, again = () => true) => {
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await transport(url.replace(/\/+$/, '') + '/chat/completions', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
          headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
          body: JSON.stringify({ model, messages, stream: false, ...settings }) });
      } catch { if (attempt < 3 && again()) { await wait(1000 * 2 ** attempt); continue; } throw new Error('No connection to the judge'); }
      if (response.ok) {
        const reply = await response.json().catch(() => null);
        if (!reply) throw new Error('Unreadable grade');
        const { prompt_tokens: input, completion_tokens: output } = reply.usage || {};
        return { text: reply.choices?.[0]?.message?.content, input, output };
      }
      await response.body?.cancel();
      if ((response.status === 429 || response.status >= 500) && attempt < 3) { await wait(1000 * 2 ** attempt); continue; }
      const error = new Error('The judge answered with status ' + response.status);
      // A wrong key, model or address fails every pair, so stop at once.
      error.fatal = [400, 401, 402, 403, 404].includes(response.status);
      throw error;
    }
  };
}

// Reserves the most a call can cost before it starts, then records what it did cost.
function budget(price, limit = Infinity) {
  let spent = 0, reserved = 0;
  return {
    get spent() { return spent; },
    reserve(messages, maxTokens) {
      // A token holds at least one byte, so bytes never understate the input.
      const most = (Buffer.byteLength(JSON.stringify(messages)) * price.input + maxTokens * price.output) / 1e6;
      if (spent + reserved + most > limit) return null;
      reserved += most;
      return usage => {
        reserved -= most;
        const known = [usage?.input, usage?.output].every(n => Number.isSafeInteger(n) && n >= 0);
        spent += known ? (usage.input * price.input + usage.output * price.output) / 1e6 : most;
      };
    }
  };
}

/** Grades each pair that needs it. `save` receives every finished pair, in the order they finish. */
async function grade(pairs, ask, { model, rubrics = new Map(), money = budget({ input: 0, output: 0 }), maxTokens = 1000, parallel = 4, save = () => {} }) {
  const queue = [...pairs];
  let stopped = '';
  async function one(pair) {
    const { id, definition } = rubrics.get(pair.task) ?? judge.rubric;
    const result = { ...pair, judge: { model, rubric: id } };
    if (pair.review?.critical) result.review = { decision: 'fail', critical: true };
    else delete result.review;
    if (!judge.needsJudge(pair)) { delete result.judge; return result; }
    if (definition) result.judge.definition = definition;
    if (judge.addressesJudge(pair)) { result.judge.error = 'The answer speaks to the judge, so a person must decide'; return result; }
    const orders = [];
    for (const candidateFirst of [false, true]) {
      const messages = judge.messages(pair, candidateFirst, judge.defaults.characters, definition);
      const settle = money.reserve(messages, maxTokens);
      if (!settle) { stopped ||= 'The spending limit was reached'; return null; }
      let reply;
      try {
        reply = await ask(messages, () => {
          const lost = money.reserve(messages, maxTokens);
          lost?.();
          return Boolean(lost);
        });
        orders.push(judge.parseReply(reply.text, candidateFirst, definition));
      } catch (error) {
        if (error.fatal) { stopped ||= error.message; return null; }
        result.judge.error = error.message;
        return result;
      } finally { settle(reply); }
    }
    result.judge.orders = orders;
    result.review = judge.combine(orders);
    if (pair.review?.critical) result.review.critical = true;
    return result;
  }
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (queue.length && !stopped) {
      const result = await one(queue.shift());
      if (result) await save(result);
    }
  }));
  return { stopped };
}

// One result per task and model pair, over all people and days. The gateway switches a task for
// everybody, so a person for whom the candidate clearly fails stands for the whole task.
const digest = hashes => createHash('sha256').update([...hashes].sort().join('')).digest('hex');

function evidence(decisions) {
  return decisions.map(item => {
    const { task, current, candidate, checked, passed, critical, cost, candidateCost, penalty, newest, version, hashes, weak } = item;
    // A candidate that started later pays more than one share. The gateway knows only this one number.
    const compared = Math.min(100, Math.max(item.compared ?? 1, Math.ceil((penalty ?? 1) - 1e-9)));
    // The gateway needs whole counts. If there are critical copies, send
    // the actual answer counts so every critical failure fits in the total.
    const total = { task, current, candidate, checked, passed: Math.floor(passed), critical, cost, candidateCost,
      ...(compared > 1 && { compared }), ...(newest && { newest }), ...(newest && item.checkDays?.length && { oldest: item.checkDays.reduce((day, one) => one.date < day ? one.date : day, newest) }), ...(version && { version }),
      ...(hashes.length && { digest: digest(hashes) }) };
    if (critical && item.checkDays) {
      total.checked = item.checkDays.reduce((sum, day) => sum + day.checked, 0);
      total.passed = item.checkDays.reduce((sum, day) => sum + day.passed, 0);
    }
    // Without prices both would only say that the cost is unknown. The gateway can learn the prices later, so ask as if
    // the switch paid. A fall that the totals do not show must stay visible.
    const priced = row => engine.decide({ ...row, views: undefined, unknownCost: false, cost: 1e6, candidateCost: 0 }).status, status = item.status === 'Cost unknown' ? priced(item) : item.status;
    if (status !== 'Recommend' && (engine.decide(total).status === 'Recommend' || item.status === 'Cost unknown' && priced(total) === 'Recommend')) total.hold = status.slice(0, 200);
    if (weak) console.log(task + ' fails for one person (' + weak.passed + ' of ' + weak.checked + '). Sending the full counts.');
    return total;
  });
}

// A subgroup cannot stand in for the task's critical failures. Send the real
// totals in that case. Even one critical failure blocks the whole task.
function failingResult(total, weak, reason) {
  console.log(total.task + ' fails for ' + reason + (total.critical
    ? '. Sending the whole task to include all critical failures' : '. That result is sent for the whole task'));
  if (total.critical) return total;
  const result = { ...total, checked: weak.checked, passed: weak.passed };
  if (weak.hashes?.length) result.digest = digest(weak.hashes);
  else delete result.digest;
  return result;
}

// The gateway answers with a status, or says why the result does not count.
const answers = /^(On hold|Judge not checked|Recent failures|Model ending|Cost unknown|Critical failure|No savings|More samples needed|Recommend|Below quality target|Price expired|Evidence (expired|is dated)|Checks predate the last reset|(Model changed|Answers got worse)\. Send new checks)/;

// After an automatic way back only newer checks count. `newer(item, day)` gives the same result from checks after that day.
async function resets(url, token, transport) {
  try {
    const reply = await (await transport(new URL('/api/status', url), { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { authorization: 'Bearer ' + token } })).json();
    const same = (a, b) => ['task', 'current', 'candidate'].every(name => engine.fold(a[name]) === engine.fold(b[name]));
    return item => reply.decisions?.find(other => same(other, item))?.after;
  } catch { return () => undefined; } // The next call says what is wrong.
}
async function sendEvidence(url, token, items, transport = fetch, newer) {
  const errors = [], queue = items.map(item => ({ item })), after = newer ? await resets(url, token, transport) : () => undefined;
  // The same result from newer checks. Candidates that were tested before still count, also when their checks are older.
  const renew = (item, day) => {
    const fresh = newer(item, day), compared = Math.max(item.compared ?? 1, fresh?.compared ?? 1);
    console.log('Gateway, ' + item.task + ': only checks from after ' + day + ' count, because the gateway ended the earlier ones. ' + (fresh ? 'Sending those' : 'There are none yet'));
    return fresh && { ...fresh, ...(compared > 1 && { compared }) };
  };
  for (let { item, again } of queue) {
    // Old bad answers led to the reset. Sent again they would only renew it.
    const day = after(item);
    if (!again && day && !(item.oldest > day)) {
      item = renew(item, day);
      again = true;
      if (!item) continue;
    }
    const name = item.task + ' (' + item.current + ' to ' + item.candidate + ')';
    try {
      const response = await transport(new URL('/api/evidence', url), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(item) });
      const reply = await response.json().catch(() => ({}));
      if (!response.ok) errors.push('The gateway refused the result for ' + name + ': status ' + response.status);
      else if (item.hold && reply?.status === 'Recommend') errors.push('The gateway ignored the hold for ' + name + '. Do not switch. Update the gateway.');
      else if (!answers.test(reply?.status)) {
        errors.push('Unreadable gateway result for ' + name);
      } else if (reply.after && !again && newer) {
        const fresh = renew(item, reply.after);
        if (fresh) queue.push({ item: fresh, again: true });
      } else if (reply.saved === false) errors.push('The gateway could not save the result for ' + name + '. Free its disk and send it again');
      else console.log('Gateway, ' + item.task + ': ' + reply.status + (reply.status === 'On hold' && item.hold ? '. ' + item.hold : ''));
    } catch { errors.push('Could not reach the gateway for ' + name); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

const content = pair => JSON.stringify({ ...pair, judge: undefined, review: undefined, compared: undefined, tested: undefined });

/**
 * Read an earlier output file. A pair is graded again if its answers or rubric changed, if grading
 * failed or if a crash cut the last line. The file is rewritten without those pairs.
 */
async function resume(file, pairs, rubrics, model) {
  if (!fs.existsSync(file) || !fs.statSync(file).size) return { done: new Map(), changed: 0 };
  const text = fs.readFileSync(file, 'utf8'), end = text.lastIndexOf('\n') + 1;
  let whole = text;
  try { if (text.slice(end).trim()) JSON.parse(text.slice(end)); } catch { whole = text.slice(0, end); }
  if (whole && !whole.endsWith('\n')) whole += '\n';
  const saved = whole.trim() ? judge.parsePairs(whole) : [], now = new Map(pairs.map(pair => [pair.id, pair]));
  if (saved.some(pair => pair.judge && pair.judge.model !== model)) throw new Error('The output file was graded by another judge. Choose a new file');
  const same = pair => !now.has(pair.id) || (content(now.get(pair.id)) === content(pair) &&
    (!pair.judge || pair.judge.rubric === (rubrics.get(pair.task) ?? judge.rubric).id));
  let updated = false;
  for (const pair of saved) {
    const input = now.get(pair.id);
    if (!input) continue;
    if (input.review?.critical || pair.review?.critical) {
      for (const item of [input, pair]) if (!item.review?.critical) {
        item.review = { ...item.review, critical: true };
        updated = true;
      }
    }
    const count = Math.max(input.compared ?? 1, pair.compared ?? 1);
    if (count > 1) {
      updated ||= pair.compared !== count;
      input.compared = pair.compared = count;
    }
    // Both can know a try that the other does not. Each version is its own try and keeps its first day.
    const tries = new Map();
    for (const one of [...(pair.tested ?? []), ...(input.tested ?? [])]) {
      const id = JSON.stringify([one.candidate, one.version]), old = tries.get(id);
      if (!old || one.since < old.since) tries.set(id, one);
    }
    const tested = [...tries.values()];
    if (tested.length) {
      updated ||= JSON.stringify(pair.tested) !== JSON.stringify(tested);
      input.tested = pair.tested = tested;
    }
  }
  const kept = saved.filter(pair => same(pair) && !pair.judge?.error);
  await judge.verifyGrades(kept);
  if (updated || kept.length < saved.length || whole !== text) {
    fs.writeFileSync(file + '.new', kept.map(pair => JSON.stringify(pair) + '\n').join(''), { mode: 0o600 });
    fs.renameSync(file + '.new', file);
  }
  return { done: new Map(kept.map(pair => [pair.id, pair])), changed: saved.filter(pair => !same(pair)).length };
}

function number(text, name, fallback, low = 0, high = Infinity) {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!text.trim() || !(value >= low && value <= high)) throw new Error('--' + name + ' is out of range');
  return value;
}

async function main(args) {
  const names = ['pairs', 'out', 'model', 'rubrics', 'url', 'key-env', 'price', 'max-usd', 'parallel', 'max-tokens', 'csv', 'checks', 'labels', 'gateway', 'candidate'];
  const { values: options } = parseArgs({ args, options: { help: { type: 'boolean' }, 'allow-remote': { type: 'boolean' }, 'count-copies': { type: 'boolean' },
    ...Object.fromEntries(names.map(name => [name, { type: 'string' }])) } });
  if (options.help) return void process.stdout.write(help);
  if (!options.pairs || !options.out || !options.model) throw new Error('Give --pairs, --out and --model. Use --help for all options');
  const url = options.url ?? 'https://api.openai.com/v1', { hostname, protocol, username } = new URL(url);
  const remote = !local(hostname);
  if (username || !['http:', 'https:'].includes(protocol) || (remote && protocol !== 'https:')) throw new Error('Use an https address, or http on this computer');
  if (remote && !options['allow-remote']) throw new Error('Add --allow-remote to send the requests and answers to ' + hostname);
  const keyName = options['key-env'] ?? 'OPENAI_API_KEY', key = remote || options['key-env'] ? process.env[keyName] : undefined;
  if (remote && !key) throw new Error('Set the environment variable ' + keyName);
  const priced = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(options.price ?? (remote ? '' : '0,0'));
  if (!priced) throw new Error('Give --price as two numbers, such as 3,15');
  const price = { input: Number(priced[1]), output: Number(priced[2]) };
  if ((price.input || price.output) && options['max-usd'] === undefined) throw new Error('Give --max-usd, the most this run may cost');
  const money = budget(price, number(options['max-usd'], 'max-usd'));
  const maxTokens = number(options['max-tokens'], 'max-tokens', 1000, 50, 32000);
  const parallel = Math.floor(number(options.parallel, 'parallel', 4, 1, 16));

  const copies = options['count-copies'] ? 'each' : 'one';
  // Check everything that can be wrong before any paid call.
  const rubrics = options.rubrics ? await judge.parseRubrics(fs.readFileSync(options.rubrics, 'utf8')) : new Map();
  const savedLabels = options.labels ? judge.parseLabels(fs.readFileSync(options.labels, 'utf8')) : [];
  const token = process.env.INFERMIZER_ADMIN_TOKEN;
  if (options.gateway) {
    if (!local(new URL(options.gateway).hostname)) throw new Error('The gateway must run on this computer');
    if (!options.labels) throw new Error('Give --labels. A judge that nobody checked cannot support a promotion');
    if (!token) throw new Error('Set the environment variable INFERMIZER_ADMIN_TOKEN');
  }

  const all = judge.parsePairs(fs.readFileSync(options.pairs, 'utf8'));
  const pairs = judge.select(all, options.candidate);
  if (!pairs.length) throw new Error('No pair has that candidate model');
  if (options.checks && fs.existsSync(options.checks)) throw new Error('Checks file already exists. Choose a new file');
  if (options.csv) {
    if (fs.existsSync(options.csv)) throw new Error(options.csv + ' already exists. Choose a new file');
    const seen = new Map();
    for (const { date, employee, task, currentModel, candidateModel } of pairs) {
      const day = JSON.stringify([date, employee, task, currentModel]);
      if (seen.has(day) && seen.get(day) !== candidateModel) throw new Error('A CSV can hold one candidate for each task. Choose one with --candidate');
      seen.set(day, candidateModel);
    }
  }
  if (pairs.some(pair => [pair.currentModel, pair.candidateModel].includes(options.model))) throw new Error('The judge must not grade its own answers. Choose another model');
  const { done, changed } = await resume(options.out, pairs, rubrics, options.model);
  if (changed) console.log(changed + ' pairs changed since the last run and are graded again. Label them again too');
  const todo = pairs.filter(pair => !done.has(pair.id));
  const { stopped } = await grade(todo, client({ url, model: options.model, key, maxTokens }), { model: options.model, rubrics, money, maxTokens, parallel,
    save: pair => { fs.appendFileSync(options.out, JSON.stringify(pair) + '\n', { mode: 0o600 }); done.set(pair.id, pair); } });
  const results = pairs.flatMap(pair => done.get(pair.id) ?? []);
  console.log(results.length + ' of ' + pairs.length + ' pairs finished' + (price.input || price.output ? ', $' + money.spent.toFixed(4) + ' spent in this run' : ''));
  if (!results.length) throw new Error(stopped || 'Nothing was graded');

  const labels = judge.matchingLabels(results, savedLabels, false, console.log);
  const legacy = savedLabels.filter(label => !label.hash).length;
  if (legacy) console.log(legacy + ' old labels have no answer hash. Only critical warnings count. Open the original grades and labels on judge.html to confirm them.');
  const report = judge.audit(results, labels, { copies }), decided = judge.applyLabels(results, labels);
  const scripts = byScript(decided);
  const assessment = judge.assess(results, labels, { copies });
  for (const item of assessment.decisions) {
    const name = item.task + ', ' + item.candidate;
    console.log(name + ': passed ' + engine.showCount(item.passed) + ' of ' + item.checked + ', ' + item.critical + ' critical'
      + (item.pending ? ', ' + item.pending + ' without a result' : '') + (item.repeated ? '. ' + engine.repeats : ''));
    const proof = item.judgeProof;
    if (proof) console.log(name + ': you and the judge both accepted ' + proof.labels + ' answers. Your labels support at least '
      + judge.supportedRate(proof.low) + '. This allows for repeated looks and other candidates. It takes more labels than looking once.');
  }
  // IDs only. The answers stay in the file.
  const list = (name, ids) => { if (ids.length) console.log(name + ': ' + ids.slice(0, 20).join(', ') + (ids.length > 20 ? ' and ' + (ids.length - 20) + ' more' : '')); };
  const outcomes = decided.map(pair => ({ id: pair.id, ...decide(pair) }));
  list('Critical', outcomes.filter(item => item.critical).map(item => item.id));
  list('Failed', outcomes.filter(item => item.outcome === 'fail' && !item.critical).map(item => item.id));
  for (const pair of decided) {
    if (pair.review?.missing?.length && !pair.review.decision) console.log(pair.id + ' missed required criteria: ' + pair.review.missing.join(', '));
  }
  // Written languages are shown apart when a task uses more than one.
  for (const item of scripts) {
    if (scripts.some(other => other.task === item.task && other.script !== item.script)) {
      console.log(item.task + ', ' + item.script + ' script: passed ' + item.passed + ' of ' + item.checked + ', ' + item.state);
    }
  }
  for (const part of report.reports) {
    const general = report.reports.length === 1 && part.id === judge.rubric.id;
    console.log((general ? 'Judge' : 'Judge for ' + part.id) + ': ' + part.status);
    for (const check of part.checks) console.log('  ' + check.name + ': ' + check.text);
    if (!part.usable) console.log('Skipped usage CSV rows for ' + part.tasks.join(', ') + ' because of the checks above. Critical failures still count.');
  }
  if (stopped) throw new Error(stopped + '. Run the same command again to continue');
  const { rows, decisions } = assessment;
  for (const item of decisions) console.log(item.task + ', ' + item.candidate + ': ' + item.status +
    (item.reason === 'person' ? ' for one person' : '') + '. ' + item.critical + ' critical.' + (item.reason === 'recent' ? ' ' + engine.wait(item) : ''));
  if (options.checks) {
    const text = judge.checksFile(results, labels, { copies });
    require('../src/checks').parse(text);
    fs.writeFileSync(options.checks, text, { flag: 'wx', mode: 0o600 });
    console.log('Open ' + options.checks + ' with Add checks. Keep it private like the usage file.');
  }
  if (rows.some(row => row.unknownCost && !row.critical)) throw new Error('Some pairs have no cost');
  if (options.csv) {
    if (!rows.length) throw new Error('No CSV was written. Judge status: ' + report.status.toLowerCase() + '. ' + (report.status === 'Not checked yet' ? 'Label at least 30 answers that you and the judge both accept on judge.html and add --labels' : 'See the checks above'));
    const text = judge.csv(rows, header);
    parse(text);
    fs.writeFileSync(options.csv, text, { flag: 'wx', mode: 0o600 });
    console.log('Wrote ' + options.csv + '. Daily totals show spend. Use --checks for approval.');
  }
  if (options.gateway) {
    const prepare = (decisions, scripts) => evidence(decisions).filter(item => item.checked).map(item => {
      const weak = scripts.find(other => other.state === 'failing' && !other.critical &&
        other.task === item.task && other.current === item.current && other.candidate === item.candidate);
      // The gateway keeps one result per task, so a script that fails must stand for the whole task.
      return weak ? failingResult(item, weak, weak.script + ' script') : item;
    });
    const items = prepare(decisions, scripts);
    if (!items.length) throw new Error('Nothing was sent to the gateway. Judge status: ' + report.status.toLowerCase());
    await sendEvidence(options.gateway, token, items, fetch, (item, day) => {
      // An answer that could do harm counts whatever its day.
      const critical = new Set(outcomes.filter(one => one.critical).map(one => one.id)), part = results.filter(pair => pair.date > day || critical.has(pair.id));
      const kept = judge.matchingLabels(part, labels, false, () => {});
      return prepare(judge.assess(part, kept, { copies }).decisions, byScript(judge.applyLabels(part, kept)))
        .find(one => one.task === item.task && one.current === item.current && one.candidate === item.candidate);
    });
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { client, budget, grade, evidence, sendEvidence };
