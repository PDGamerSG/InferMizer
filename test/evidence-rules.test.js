'use strict';

// Rules that must hold for any evidence. RUNS=200 node --test test/evidence-rules.test.js searches further.
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/engine');
const judge = require('../src/judge');
const usage = require('../src/usage');
const { sweep } = require('../src/policy');
const { list, totals } = require('../src/workloads');
const { detectAll } = require('../src/drift');
const { markdown } = require('../src/report');
const { evidence } = require('../judge/run');
const replay = require('../replay/run');

const runs = 20 * Number(process.env.RUNS ?? 1), today = '2026-12-31';
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);

/** The same numbers for the same seed. */
function random(seed) {
  let state = seed;
  const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  return { next, below: n => Math.floor(next() * n), pick: items => items[Math.floor(next() * items.length)],
    shuffle(items) { const all = [...items]; for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; } return all; } };
}

// Checks near the border of an approval, or the search would only see clear cases.
function world(seed) {
  const r = random(seed), days = 1 + r.below(4), people = 1 + r.below(2), versions = r.pick([[undefined], ['v1'], ['v1', 'v2'], [undefined, 'v1']]);
  const bad = r.pick([0, 0, 0.02, 0.1, 0.5]), critical = r.next() < 0.25 ? 0.02 : 0, size = r.pick([20, 41, 60, 120, 200]), copies = r.pick([1, 1, 3]);
  const checks = Array.from({ length: size }, (_, i) => {
    const day = r.below(days), fail = r.next() < bad;
    return { id: 'c' + i, date: '2026-12-0' + (1 + day), employee: 'P' + r.below(people), team: 'T', task: 'Triage', currentModel: 'large', candidateModel: 'small',
      messages: [{ role: 'user', content: 'Question ' + word(Math.floor(i / copies)) + ' about order ' + (100 + i) }], current: { text: 'Yes', costMicros: 1000 },
      candidate: { text: 'Yes', costMicros: r.pick([100, 120]), ...(fail && { text: '', error: 'Call failed' }), version: versions[Math.min(versions.length - 1, Math.floor(day * versions.length / days))] },
      ...(r.next() < critical && { review: { decision: 'fail', critical: true } }) };
  });
  const bill = usage.parse([usage.header, ...[...new Set(checks.map(item => item.employee))].map(name => ['2026-11-30', name, 'T', 'Triage', 'large', 'small', 5000, 5, 0.5, 0, 0, 0].join())].join('\n'));
  return { r, checks, bill };
}
const file = pairs => judge.checksFile(pairs);
const open = (bill, files) => files.reduce((rows, part) => usage.addChecks(rows, part).rows, bill);
const statuses = rows => new Map(engine.analyze(rows, { today }).workloads.map(item => [item.employee, item]));
const parts = (r, items) => { const n = 2 + r.below(3), files = Array.from({ length: n }, () => []); for (const item of items) files[r.below(n)].push(item); return files.filter(part => part.length); };
const spoil = item => ({ ...item, candidate: { ...item.candidate, text: '', error: 'Call failed' } });

function rule(name, run) {
  test(name, () => {
    for (let seed = 1; seed <= runs; seed++) {
      const data = world(seed);
      try { run(data); } catch (error) {
        return shrink(seed, data.checks, checks => run({ ...world(seed), checks }), error);
      }
    }
  });
}

rule('splitting, reordering and repeating files never makes a decision easier', ({ r, checks, bill }) => {
  const whole = statuses(open(bill, [file(checks)]));
  assert.deepEqual([...statuses(open(bill, [file(r.shuffle(checks))]))], [...whole], 'another order of the same checks');
  const files = parts(r, checks).map(file), split = statuses(open(bill, files)), again = statuses(open(bill, r.shuffle([...files, r.pick(files)])));
  for (const [name, item] of whole) for (const other of [split.get(name), again.get(name)]) {
    assert.deepEqual(other, item, name + ': ' + item.status + ' in one file');
    if (item.critical) assert.equal(other.status, 'Critical failure');
  }
});

rule('one more failure never earns an approval', ({ r, checks, bill }) => {
  const at = r.below(checks.length), worse = checks.map((item, i) => i === at ? spoil(item) : item);
  const page = statuses(open(bill, [file(checks)])), after = statuses(open(bill, [file(worse)]));
  for (const [name, item] of page) if (item.status !== 'Recommend') assert.notEqual(after.get(name).status, 'Recommend', name + ': ' + item.status + ' before');
  const [a] = judge.assess(checks).decisions, [b] = judge.assess(worse).decisions;
  if (a.status !== 'Recommend') assert.notEqual(b.status, 'Recommend', 'judge: ' + a.status + ' before');
});

rule('no file, order, version, copy, filter or missing usage row removes a critical failure', ({ r, checks, bill }) => {
  const at = r.below(checks.length), marked = checks.map((item, i) => i === at ? { ...item, review: { decision: 'fail', critical: true } } : item), who = marked[at].employee;
  assert.equal(judge.assess(r.shuffle(marked)).decisions[0].status, 'Critical failure');
  assert.equal(evidence(judge.assess(marked).decisions)[0].critical > 0, true);
  const rows = open(bill, r.shuffle(parts(r, marked).map(file)));
  assert.equal(statuses(rows).get(who).status, 'Critical failure');
  for (const days of [0, 1, 7]) for (const item of engine.analyze(rows, { days, today }).workloads) if (item.employee === who) assert.equal(item.status, 'Critical failure');
  // The usage of that person is not in the file. The others share the task and the model.
  const others = bill.filter(row => row.employee !== who);
  if (others.length) for (const item of statuses(open(others, [file(marked)])).values()) assert.equal(item.status, 'Critical failure');
});

rule('a label adds to the others in any order, and only a person who read the answer lifts a warning', ({ r, checks }) => {
  const labels = checks.map(item => ({ id: item.id, hash: judge.answerHash(item), choice: 'same', critical: false }));
  const bad = r.pick(checks), warning = { id: bad.id, hash: judge.answerHash(bad), choice: 'current', critical: true };
  assert.equal(judge.assess(checks, r.shuffle([...labels, warning])).decisions[0].status, 'Critical failure');
  assert.equal(judge.assess(checks, [warning]).decisions[0].status, 'Critical failure');
});

// Daily totals near every border: a drop, a thin margin, a failing start, a small saving.
function daily(r) {
  const days = 2 + r.below(4), rate = r.pick([0.9, 0.94, 0.97, 1]), last = r.pick([rate, rate, 0.8, 0.9]), price = r.pick([0.1, 0.1, 0.93]);
  const lines = Array.from({ length: days }, (_, i) => {
    const checked = r.pick([20, 50, 120, 300]), passed = Math.min(checked, Math.round(checked * (i === days - 1 ? last : rate)) + r.below(3));
    return ['2026-12-0' + (i + 1), 'A', 'T', 'Triage', 'large', 'small', 5000, 5, 5 * price, checked, passed, 0];
  });
  return { lines, rows: change => usage.parse([usage.header, ...(change?.(lines.map(line => [...line])) ?? lines).map(line => line.join())].join('\n')) };
}

rule('a failure on any day never lifts a hold or earns an approval', ({ r }) => {
  const { lines, rows } = daily(r), status = data => engine.analyze(data, { today }).workloads[0].status, before = status(rows());
  assert.notEqual(before, 'Recommend');
  for (let i = 0; i < lines.length; i++) for (const more of [1, 5]) {
    const after = status(rows(all => { all[i][10] = Math.max(0, all[i][10] - more); return all; }));
    assert.notEqual(after, 'Recommend', before + ' before ' + more + ' more failures on day ' + (i + 1) + ' of ' + JSON.stringify(lines));
  }
});

rule('answers of an older version never help the present one', ({ checks, bill }) => {
  const last = checks.reduce((found, item) => item.candidate.version && item.date >= (found?.date ?? '') ? item : found, null)?.candidate.version;
  if (!last) return;
  const present = checks.filter(item => item.candidate.version === last), [all] = judge.assess(checks).decisions, [own] = judge.assess(present).decisions;
  if (own.status !== 'Recommend') assert.notEqual(all.status, 'Recommend', own.status + ' for ' + last + ' alone');
  const page = statuses(open(bill, [file(checks)])), alone = statuses(open(bill, [file(present)]));
  for (const [name, item] of alone) if (item.status !== 'Recommend') assert.notEqual(page.get(name).status, 'Recommend');
});

rule('many good answers for others never hide a person for whom the candidate fails', ({ r, checks }) => {
  const make = (n, name, near) => Array.from({ length: n }, (_, i) => ({ ...checks[0], id: name + i, employee: name, review: undefined, candidate: { text: 'Yes', costMicros: 100 },
    messages: [{ role: 'user', content: near ? 'Where is order ' + i + '?' : name + ' asks ' + word(i) }] }));
  const [item] = judge.assess(r.shuffle([...make(1000, 'Many'), ...make(40 + r.below(20), 'One', r.next() < 0.5).map(spoil)])).decisions;
  assert.equal(item.status, 'Below quality target');
});

rule('page, headline, chart, list of decisions and report agree', ({ r, checks, bill }) => {
  for (const rows of [open(bill, [file(checks)]), daily(r).rows()]) agree(rows);
});
function agree(rows) {
  const result = engine.analyze(rows, { today });
  assert.equal(sweep(totals(result), [engine.policy.threshold], { base: engine.policy })[0].savings, result.savings);
  assert.equal(result.workloads.reduce((sum, item) => sum + item.savings, 0), result.savings);
  const sheet = usage.exportReport(result.workloads).split('\r\n').slice(1);
  for (const [i, { item, proof }] of list(result, engine.policy, detectAll(rows)).entries()) {
    assert.equal(proof.status, item.status);
    assert.equal(proof.stage === 'Ready', item.savings > 0);
    assert.ok(sheet[i].endsWith(',' + item.status));
    const report = markdown(rows, item.key, { today });
    assert.ok(report.includes(item.status));
    assert.equal(/Switch gradually to/.test(report), item.status === 'Recommend');
  }
}

rule('judge and replay give one status, and the gateway gets nothing easier', ({ checks }) => {
  const { decisions: [item] } = judge.assess(checks), text = [];
  replay.report(checks, [{ record: { task: 'Triage', model: 'large' } }], [{ name: 'small' }], engine.policy, line => text.push(line));
  assert.ok(text.some(line => line.includes(' need a grade. ' + item.status)), item.status + ' in\n' + text.join('\n'));
  const [sent] = evidence([item]);
  if (item.status !== 'Recommend') assert.notEqual(sent.hold ?? engine.verdict(sent), 'Recommend', item.status);
});

test('the search sees approvals, holds and rejections', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed++) for (const item of statuses(open(world(seed).bill, [file(world(seed).checks)])).values()) seen.add(item.status);
  for (let seed = 1; seed <= 60; seed++) seen.add(engine.analyze(daily(random(seed)).rows(), { today }).workloads[0].status);
  for (const status of ['Recommend', 'More samples needed', 'Critical failure', 'No savings', 'Totals only']) assert.ok(seen.has(status), [...seen].join());
});

// Delete chunks, then individual examples, retaining the same failing assertion.
async function shrink(seed, input, run, error) {
  const site = e => e.stack.split('\n').find(line => line.includes('evidence-rules.test.js:'));
  let small = input;
  for (let n = Math.ceil(small.length / 2); n; n >>= 1) {
    for (let i = 0; i < small.length && n < small.length;) {
      const trial = small.slice(0, i).concat(small.slice(i + n));
      try { await run(trial); } catch (e) {
        if (site(e) === site(error)) { small = trial; continue; }
      }
      i += n;
    }
  }
  throw Error('Seed ' + seed + ', smallest failing case (' + small.length + ' pairs): ' + JSON.stringify(small), { cause: error });
}

const reader = require('../src/checks');
const lines = items => items.map(item => JSON.stringify(item)).join('\n') + '\n';
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');

// Exercise the actual HTML scripts, including the label importer and download button.
function page() {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), html = read('judge.html');
  const element = () => ({ children: [], events: {}, textContent: '', addEventListener(name, fn) { this.events[name] = fn; },
    append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; },
    querySelectorAll: () => [], click() {}, setAttribute() {} });
  const ids = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, element()]));
  let saved;
  const get = id => ids.get(id), context = vm.createContext({ document: { getElementById: get, createElement: element },
    addEventListener() {}, crypto, TextEncoder, Blob, URL: { createObjectURL(blob) { saved = blob; } }, setTimeout() {} });
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  return async (pairs, labels) => {
    saved = null;
    const files = [pairs, labels].filter(a => a.length).map(items => ({ text: async () => lines(items) }));
    await get('files').events.change({ target: { files } });
    assert.match(get('source').textContent, /^Opened/);
    get('saveChecks').events.click();
    return { text: await saved.text(), rows: get('results').children.map(row => row.children.map(cell => cell.children.join(''))) };
  };
}

const day = n => '2026-12-' + String(n).padStart(2, '0');
function mixed(seed) {
  const r = random(seed), fall = seed % 4 === 0, size = fall ? 400 : r.pick([45, 60, 85, 110, 160]);
  const list = [], labels = [];
  function add(candidateModel, version, d, i, outcome) {
    const item = { id: 'p' + list.length, task: 'Sort', employee: 'P', team: d > 6 ? 'New' : 'Old', currentModel: 'big',
      candidateModel, date: day(d), messages: [{ role: 'user', content: 'Question ' + word(i) + ' about ' + list.length }],
      current: { text: 'yes', costMicros: 100 }, candidate: { text: 'yes', version, costMicros: 10 } };
    if (outcome === 'fail') item.candidate.error = 'failed';
    if (outcome === 'ungraded') item.candidate.text = 'other';
    if (outcome === 'judge') {
      item.candidate.text = 'perhaps';
      const candidate = !fall && r.next() < 0.1 ? 4 : 9;
      const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate, critical: false, reason: '' }));
      item.judge = { orders, model: 'grader', rubric: 'general-1' };
      item.review = judge.combine(orders);
      if (fall || !labels.length || r.next() < 0.75) labels.push({ id: item.id, hash: judge.answerHash(item), choice: candidate === 4 ? 'current' : 'same' });
    }
    list.push(item);
  }
  const other = r.pick([2, 3]);
  for (let i = 0; i < 45; i++) add('other', 'a', other, i, 'pass');
  for (let i = 0; i < 55; i++) add('small', 'old', 4, i, 'pass');
  for (let i = 0; i < size; i++) {
    const d = i < size - 100 ? 6 : 8;
    add('small', 'new', d, i, i < 35 ? 'judge' : fall ? i >= size - 12 ? 'fail' : 'pass' : r.pick(['pass','pass','pass','pass','pass','ungraded','fail']));
  }
  for (let i = 0; i < 6; i++) add('small', 'new', 9, i, i === 0 ? 'ungraded' : 'pass');
  if (seed % 5 === 1) list[50].review = { decision: 'fail', critical: true };
  return { list, labels };
}

test('the same single checks give one decision in every reader, including late falls', async () => {
  const browser = page(), bill = usage.parse([usage.header, '2026-12-01,P,Old,Sort,big,small,500,5,0.5,0,0,0',
    '2026-12-02,P,New,Sort,big,small,500,5,0.5,0,0,0', '2026-12-03,P,Old,Sort,big,other,500,5,0.5,0,0,0'].join('\n'));
  let holds = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const { list, labels } = mixed(seed);
    async function check(pairs) {
      const r = random(seed), found = judge.assess(pairs, labels).decisions, text = [];
      const shown = await browser(pairs, labels);
      replay.report(pairs, [{ record: { task: 'Sort', model: 'big' } }], ['small', 'other'].map(name => ({ name })), engine.policy, line => text.push(line), 'one', labels);
      const files = parts(r, pairs).map(part => judge.checksFile(r.shuffle(part), labels));
      const split = r.shuffle([...files, r.pick(files)]);
      assert.deepEqual(reader.decide(reader.parse(split.join(''))), found, 'joined files');
      const batches = [[shown.text], split].map(batch => engine.analyze(open(bill, batch), { today }).workloads);
      for (const item of found) {
        const { candidate, status } = item;
        if (item.reason === 'recent') holds++;
        assert.ok(shown.rows.some(row => row[0].endsWith('· ' + candidate) && row.at(-1).startsWith(status)), JSON.stringify(shown.rows));
        assert.ok(text.some(line => line.includes('. ' + candidate + ' — ') && line.includes('need a grade. ' + status)), text.join('\n'));
        for (const batch of batches) {
          const work = batch.filter(w => w.candidate === candidate);
          assert.ok(work.length);
          for (const w of work) assert.deepEqual([w.status, w.checked, w.passed, w.penalty], [status, item.checked, item.passed, item.penalty]);
        }
      }
    }
    try { await check(list); } catch (e) { await shrink(seed, list, check, e); }
  }
  console.log('D3 active in ' + holds + ' of ' + runs + ' worlds');
  assert.ok(holds > 0);
});

test('a failure or missing grade on either version cannot rescue a candidate', async () => {
  for (let seed = 1; seed <= runs; seed++) {
    const { list, labels } = mixed(seed);
    const check = pairs => {
      const status = items => judge.assess(items, labels).decisions.find(d => d.candidate === 'small')?.status;
      const before = status(pairs);
      if (!before || before === 'Recommend') return;
      const original = reader.parse(judge.checksFile(pairs, labels));
      for (const version of ['new', 'old']) {
        const at = pairs.findIndex(p => p.candidate.version === version && !p.review && !p.candidate.error);
        if (at < 0) continue;
        for (const fail of [true, false]) {
          const item = pairs[at], changed = { ...item, candidate: { version, costMicros: 10, text: fail ? '' : 'other', ...(fail && { error: 'failed' }) } };
          const worse = pairs.with(at, changed);
          assert.notEqual(status(worse), 'Recommend', before + ' before changed answer');
          for (const date of [item.date, day(1), day(7), day(10)]) {
            const extra = { ...changed, id: 'extra', date, messages: [{ role: 'user', content: 'Another question' }] };
            const [after] = reader.decide(original.concat(reader.parse(file([extra])))).filter(item => item.candidate === 'small');
            assert.notEqual(after.status, 'Recommend', before + ' before ' + version + ' at ' + date);
          }
        }
      }
    };
    try { check(list); } catch (e) { await shrink(seed, list, check, e); }
  }
});

const examples = (n, d = 1) => Array.from({ length: n }, (_, i) => ({
  id: d + '-' + i, date: day(d), task: 'Sort', currentModel: 'big', candidateModel: 'small', employee: 'P', team: 'T',
  messages: [{ role: 'user', content: 'Question ' + word(i) }], current: { text: 'yes', costMicros: 100 },
  candidate: { text: 'yes', costMicros: 10 }
}));

test('a fall alone is information, and a failure cannot push a bad day out of D3', () => {
  const history = (d, n, bad) => examples(n, d).map((p, i) => {
    p.messages[0].content += word(d);
    return i < bad ? spoil(p) : p;
  });
  const first = history(1, 300, 0), status = pairs => judge.assess(pairs).decisions[0].status;
  for (const extra of [0, 1]) {
    assert.equal(status([...first, ...history(2, 49 + extra, extra), ...history(3, 50, 4)]), 'Recommend');
    const pairs = [...first, ...history(2, 50, 20), ...history(3, 99 + extra, 5 + extra)];
    const [item] = judge.assess(pairs).decisions;
    assert.equal(item.status, 'Recent failures');
    assert.equal(item.hold.checked, 149 + extra);
    assert.equal(evidence([item])[0].hold, item.status);
  }
});

test('an unproven judge can stop approval even when the sure checks pass', () => {
  const [item] = reader.decide(reader.parse(fs.readFileSync(path.join(__dirname, 'checks/unproven-judge.jsonl'), 'utf8')));
  assert.equal(item.status, 'Judge not checked');
  const pairs = examples(110);
  for (const p of pairs.slice(100)) p.candidate.text = 'maybe';
  const [sent] = evidence(judge.assess(pairs).decisions);
  assert.deepEqual([sent.checked, sent.passed], [110, 100]);
});

test('a fresh grade and a second file cannot clear a critical review', async () => {
  const [pair] = examples(1), saved = [];
  pair.review = { decision: 'fail', critical: true };
  pair.candidate.text = 'sure';
  const reply = { score_a: 9, score_b: 9, critical_a: false, critical_b: false, reason: 'OK' };
  await require('../judge/run').grade([pair], async () => ({ text: JSON.stringify(reply) }), { model: 'other', save: p => saved.push(p) });
  assert.equal(saved[0].judge.orders.length, 2);
  const label = { id: pair.id, hash: judge.answerHash(pair), choice: 'same' };
  assert.equal(judge.assess(saved).decisions[0].status, 'Critical failure');
  const both = file(saved) + judge.checksFile(saved, [label]);
  assert.equal(reader.decide(reader.parse(both))[0].status, 'Critical failure');
  const bill = usage.parse(usage.header + '\n2026-12-01,P,New,Sort,big,small,500,5,0.5,1,0,1');
  assert.equal(engine.analyze(open(bill, [file(examples(60))])).workloads[0].status, 'Critical failure');
});

test('one ID keeps the worse outcome at equal rank, and a person outranks a rule', () => {
  const [, p] = reader.parse(file(examples(1)));
  const pending = { ...p, outcome: 'ungraded', basis: undefined, sure: false }, bad = { ...p, outcome: 'fail' };
  for (const [a, b, passed, left] of [[p, pending, 0, 1], [pending, bad, 0, 0], [bad, { ...p, basis: 'person' }, 1, 0]]) {
    for (const order of [[a, b], [b, a, b]]) {
      const [item] = reader.decide(reader.parse(lines([...order, { type: 'end', v: 1, checks: order.length, candidates: 0 }])));
      assert.deepEqual([item.checked, item.passed, item.pending], [1, passed, left]);
    }
  }
  assert.throws(() => reader.parse(' '.repeat(reader.limit + 1)), /32 MiB/);
});

// Read the actual files once. For these one-day trials every look has the
// same price and penalty. Cache the minimum passes for each possible look.
test('wrong approvals at 89.9% stay below 5% across days, candidates and versions', () => {
  const seed = 14052026, trials = 3000, size = 250, tables = new Map();
  function boundary(penalty) {
    if (tables.has(penalty)) return tables.get(penalty);
    const need = new Uint16Array(size + 1);
    for (let n = 1, pass = engine.policy.minimum; n <= size; n++) {
      while (pass <= n && engine.lowerBound(pass, n, penalty) < engine.policy.threshold) pass++;
      need[n] = pass;
    }
    tables.set(penalty, need);
    return need;
  }
  for (const scenario of ['questions', 'candidates', 'versions']) {
    const fixed = scenario === 'questions', records = [], looks = [], r = random(seed);
    for (let d = 1; d <= (fixed ? 5 : 8); d++) {
      const pairs = examples(fixed ? 60 : size, d);
      for (const pair of pairs) {
        if (scenario === 'versions') pair.candidate.version = 'v' + d;
        if (scenario === 'candidates') pair.candidateModel += d;
      }
      records.push(...reader.parse(file(pairs)));
      const item = reader.decide(records).find(x => x.candidate === pairs[0].candidateModel);
      const where = 'seed ' + seed + ', ' + scenario + ', prefix ' + d;
      assert.equal(item.checked, pairs.length, where);
      assert.equal(item.place, fixed ? 1 : d, where);
      if (!fixed || d === 1) looks.push({ need: boundary(item.penalty), n: item.checked });
    }
    let wrong = 0;
    for (let run = 0; run < trials; run++) {
      let approved = false;
      for (const { need, n } of looks) {
        for (let i = 1, pass = 0; i <= n; i++) {
          if (r.next() < 0.899) pass++;
          if (pass >= need[i]) approved = true;
        }
      }
      if (approved) wrong++;
    }
    const result = 'seed ' + seed + ', ' + scenario + ': ' + wrong + '/' + trials + ' wrong approvals';
    console.log(result);
    assert.ok(wrong / trials < 0.05, result);
  }
});

test('independent label files can prove the judge, and a stricter goal rechecks that proof', () => {
  const pairs = examples(150), labels = [];
  for (const [i, pair] of pairs.entries()) {
    pair.candidate.text = 'another answer';
    const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: 9, critical: false, reason: '' }));
    pair.judge = { model: 'grader', rubric: 'general-1', orders };
    pair.review = judge.combine(orders);
    if (i % 75 < 20) labels.push({ id: pair.id, choice: 'same', hash: judge.answerHash(pair) });
  }
  const files = [pairs.slice(0, 75), pairs.slice(75)].map(part => judge.checksFile(part, labels));
  for (const file of files) assert.equal(reader.decide(reader.parse(file))[0].status, 'Judge not checked');
  const bill = usage.parse(usage.header + '\n2026-12-01,P,T,Sort,big,small,500,5,0.5,0,0,0');
  const rows = open(bill, files), result = engine.analyze(rows);
  assert.equal(result.workloads[0].status, 'Recommend');
  assert.equal(engine.analyze(rows, { limits: { minimum: 40, threshold: 0.95 } }).workloads[0].status, 'Judge not checked');
  assert.deepEqual(sweep(totals(result), [0.9, 0.95]), sweep(rows, [0.9, 0.95]));
});

test('the daily chart uses the saving of the more expensive tied version', () => {
  const pairs = ['a', 'b'].flatMap(version => examples(100).map(p => ({
    ...p, id: version + p.id, candidate: { ...p.candidate, version, costMicros: version === 'a' ? 10 : 33 }
  })));
  const bill = usage.parse([usage.header, ...[1, 2, 3].map(d => day(d) + ',P,T,Sort,big,small,5,0.000005,0.000001,0,0,0')].join('\n'));
  const result = engine.analyze(open(bill, [file(pairs)]));
  assert.equal(result.workloads[0].version, 'b');
  assert.equal(result.savings, 10);
  assert.equal(result.series.reduce((sum, d) => sum + d.savings, 0), result.savings);
});

// Keep the seed and the added answers fixed while shrinking the original file.
function repeatRule(name, make, check) {
  test(name, async () => {
    for (let seed = 1; seed <= runs; seed++) {
      const original = make(random(seed));
      const run = items => check(items, random(seed));
      try { run(original); } catch (error) { await shrink(seed, original, run, error); }
    }
  });
}

const records = (n, d = 1) => examples(n, d).map((pair, i) => ({
  type: 'check', v: 1, date: pair.date, task: pair.task, current: 'big', candidate: 'small', employee: 'P', team: 'T',
  id: (d * 10000 + i).toString(16).padStart(16, '0'), family: i.toString(16).padStart(16, '0'),
  outcome: 'pass', basis: 'rule', sure: true, critical: false, costMicros: 100, candidateCostMicros: 10
}));
const resultOf = items => reader.decide(items).find(item => item.candidate === 'small');
const miss = (item, pending) => pending ? { ...item, outcome: 'ungraded', basis: undefined, sure: false } : { ...item, outcome: 'fail' };
const usageFor = (counts, person = 'P') => day(1) + ',' + person + ',T,Sort,big,small,5000,5,0.5,' + counts;

repeatRule('a failed or ungraded copy on any date cannot lift a hold', r => {
  const n = 100 + r.below(5) * 10;
  return records(400, 2).map((item, i) => i >= n ? item : { ...item, date: day(10), outcome: i <= n / 10 ? 'fail' : 'pass' });
}, (items, r) => {
  const before = resultOf(items);
  if (before.reason !== 'recent') return;
  const bad = r.pick(items.filter(item => item.outcome === 'fail'));
  for (const date of [day(1), day(1 + r.below(30))]) for (const pending of [false, true]) {
    const after = resultOf([...items, miss({ ...bad, id: 'f'.repeat(16), date }, pending)]);
    assert.notEqual(after.status, 'Recommend');
    assert.ok(after.hold.bad >= before.hold.bad);
  }
});

repeatRule('a partially failed repeat of fixed questions still counts every failure', r => {
  const n = 100 + r.below(51);
  return records(n).map((item, i) => i < 6 ? miss(item) : item);
}, (items, r) => {
  if (items.length < 100) return;
  const n = items.length;
  const bad = Math.floor(n * (1 - engine.policy.threshold) + 1e-9) + 1 + r.below(4);
  const again = r.shuffle(items).map((item, i) => ({ ...item, id: 'a' + item.id.slice(1), date: day(9), outcome: i < bad ? 'fail' : 'pass' }));
  for (const first of [items, items.map(item => ({ ...item, outcome: 'pass' }))]) {
    const before = resultOf(first), after = resultOf([...first, ...again]);
    assert.notEqual(after.status, 'Recommend', before.status + ' before the repeat');
    assert.equal(after.checked, n);
    assert.equal(after.passed, (before.passed + n - bad) / 2);
    assert.equal(after.hold.bad, bad);
  }
});

repeatRule('a failure of any candidate on any day cannot earn a recommendation', r => [
  { ...records(1, 1)[0], candidate: 'first' }, { ...records(1, 2)[0], candidate: 'second' }, ...records(68 + r.below(12), 3)
], (items, r) => {
  const before = resultOf(items);
  if (!before || before.status === 'Recommend') return;
  for (const candidate of ['second', 'small', r.pick(['new', 'first'])]) for (const date of [day(1), day(1 + r.below(5))]) {
    const after = resultOf([...items, { ...records(1, 7)[0], candidate, date, outcome: 'fail' }]);
    assert.ok(after.penalty >= before.penalty);
    assert.notEqual(after.status, 'Recommend');
  }
});

repeatRule('a rejected label cannot prove a judge or increase the share of fixed rules', r => {
  const n = 60 + r.below(20);
  return examples(n + 40).map((pair, i) => {
    if (i >= n) return pair;
    const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: i === 0 ? 4 : 9, critical: false, reason: '' }));
    return { ...pair, candidate: { text: 'maybe', costMicros: 10 }, judge: { model: 'grader', rubric: 'general-1', orders }, review: judge.combine(orders) };
  });
}, (pairs, r) => {
  const graded = pairs.filter(p => p.judge);
  if (graded.length < 31) return;
  const label = (p, choice) => ({ id: p.id, hash: judge.answerHash(p), choice });
  const labels = r.shuffle(graded.slice(1)).slice(0, 29).map(p => label(p, 'same'));
  const decide = labels => judge.assess(pairs, labels, { planned: 15 }).decisions[0];
  const before = decide(labels);
  assert.notEqual(before.status, 'Recommend');
  for (const item of [graded[0], graded.find(p => !labels.some(l => l.id === p.id) && p !== graded[0])]) {
    const more = labels.concat(label(item, 'current'));
    const after = decide(more);
    assert.notEqual(after.status, 'Recommend');
    assert.equal(after.judgeProof.labels, 29);
    assert.equal(after.sureView.passed, before.sureView.passed);
    assert.equal(judge.audit(pairs, more).usable, false);
  }
});

repeatRule('missing lines stop a file even after shuffling', r => records(1 + r.below(60)), (items, r) => {
  const file = reader.file(items).trim().split('\n');
  for (const at of [0, 1 + r.below(items.length), file.length - 1]) {
    assert.throws(() => reader.parse(r.shuffle(file.toSpliced(at, 1)).join('\n')), /incomplete/i);
  }
});

repeatRule('a proven miss in totals survives checks and changes of goal', r => records(45 + r.below(30)), (items, r) => {
  if (items.length < 40) return;
  const passed = 100 + r.below(20);
  const bill = usage.parse(usage.header + '\n' + usageFor([200, passed, 0]));
  const rows = open(bill, [items]), [item] = engine.analyze(rows).workloads;
  assert.equal(item.status, 'Totals disagree');
  const report = markdown(rows, item.key);
  assert.ok(report.includes(passed + ' of 200') && report.includes(items.length + ' of ' + items.length));
  assert.deepEqual(sweep([item], [0.4, 0.9]), sweep(rows, [0.4, 0.9]));
  assert.equal(engine.analyze(open(bill, [items.map(p => miss(p))])).workloads[0].status, 'Below quality target');
});

repeatRule('a filtered report blocks the same task without naming the other person', r => records(40 + r.below(30)), (items, r) => {
  const name = 'Private' + r.below(1000), counts = '0,0,0';
  const bill = usage.parse([usage.header, usageFor(counts), usageFor(counts, name)].join('\n'));
  const failure = { ...miss(records(1, 2)[0]), critical: true, employee: name };
  const rows = open(bill, [items.concat(failure)]), options = { employee: 'P' };
  const [item] = engine.analyze(rows, options).workloads;
  assert.equal(item.status, 'Critical failure');
  const text = markdown(rows, item.key, options);
  assert.ok(text.includes('This model made 1 serious mistake for another person.') && !text.includes(name));
});

test('a shorter group may reach 100 during the wait for consecutive passes', () => {
  const items = records(500).map((p, i) => i >= 100 ? p : { ...p, date: day(i < 95 ? 3 : 2), outcome: i < 11 ? 'fail' : 'pass' });
  const item = resultOf(items);
  assert.equal(item.hold.needed, 15);
  assert.equal(resultOf(items.concat(records(14, 4))).status, 'Recent failures');
  assert.equal(resultOf(items.concat(records(15, 4))).status, 'Recommend');
});

test('a family averages only its sure answers in the sure view', () => {
  const [a, b] = records(2), [c, d] = records(2, 2);
  const unsure = item => ({ ...item, basis: 'judge', sure: false });
  const item = resultOf([unsure(a), unsure(b), { ...miss(c), basis: 'person' }, miss(d, true), { ...records(1, 3)[0], basis: 'person' }]);
  assert.deepEqual([item.sureView.checked, item.sureView.passed], [1, 0.5]);
  assert.equal(item.checkDays.reduce((n, d) => n + d.checked, 0), 5);
  assert.equal(item.pending, 1);
  assert.ok(Math.abs(item.passed - 7 / 6) < 1e-12);
  assert.equal(engine.showCount(item.passed), 'about 1');
});

// With equally many answers per family the sum of means is simply total passes
// divided by days. Cache the support boundary, then run every possible approval
// through the engine with the actual daily counts.
test('60 fixed questions at 89.9% over 100 days and five repeats at 95%', () => {
  const seed = 31122026, r = random(seed), trials = 2000, checked = 60;
  const days = Array.from({ length: 100 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), checked, passed: 0, critical: 0
  }));
  let allowed = 0;
  const boundary = days.map((_, i) => {
    while (engine.lowerBound(checked - (allowed + 1) / (i + 1), checked) >= engine.policy.threshold) allowed++;
    return allowed;
  });
  let wrong = 0;
  for (let run = 0; run < trials; run++) {
    let failures = 0, approved = false;
    for (const [i, d] of days.entries()) {
      d.passed = 0;
      for (let q = 0; q < checked; q++) if (r.next() < 0.899) d.passed++;
      failures += checked - d.passed;
      if (failures > boundary[i] || approved) continue;
      const row = { checked, passed: checked - failures / (i + 1), checkDays: days.slice(0, i + 1), cost: 100, candidateCost: 10, critical: 0 };
      approved = engine.verdict(row) === 'Recommend';
    }
    if (approved) wrong++;
  }
  const good = Array.from({ length: 5 }, (_, i) => records(1000, i + 1).map(p => r.next() < 0.95 ? p : miss(p))).flat();
  const item = resultOf(good);
  const result = 'seed ' + seed + ', 100 days: ' + wrong + '/' + trials + ' wrong approvals, five repeats: ' + (100 * item.rate).toFixed(2) + '%';
  console.log(result);
  assert.ok(wrong / trials < 0.05, result);
  assert.ok(item.checked === 1000 && item.rate >= 0.94 && item.rate <= 0.96, result);
});

test('a rejected grade or label does not offset four grading errors among 35 accepts', () => {
  const pairs = examples(40), labels = [];
  for (const [i, p] of pairs.entries()) {
    p.candidate.text = 'maybe';
    p.judge = { model: 'grader', rubric: 'general-1' };
    if (i < 4) { p.judge.error = 'Unreadable'; continue; }
    p.judge.orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: 9, critical: false }));
    p.review = judge.combine(p.judge.orders);
    labels.push({ id: p.id, choice: i === 39 ? 'current' : 'same', hash: judge.answerHash(p) });
  }
  for (const score of [9, 4]) {
    const last = pairs.at(-1);
    for (const order of last.judge.orders) order.candidate = score;
    last.review = judge.combine(last.judge.orders);
    assert.equal(judge.audit(pairs, labels).usable, false);
    assert.equal(judge.assess(pairs, labels).decisions[0].judgeProof.usable, false);
  }
});

test('a failed candidate cannot cancel a comparison that was already planned', () => {
  const pairs = examples(45);
  const other = { ...spoil(examples(1, 2)[0]), candidateModel: 'other' };
  const before = judge.checksFile(pairs, [], { planned: 2 });
  for (const text of [before, before + file([other]), file([other]) + before]) {
    assert.equal(resultOf(reader.parse(text)).status, 'More samples needed');
  }
});

test('an earlier ungraded copy cannot increase the share of fixed rules', () => {
  const items = records(71, 2);
  for (const [i, item] of items.slice(0, 60).entries()) Object.assign(item, {
    grade: 'pass', grader: 'a'.repeat(16), basis: i < 29 ? 'person' : 'judge', sure: i < 29
  });
  items[70].id = '7c00000000000000'; // Draw between 29/60 and 29/59.
  const copy = records(1)[0];
  copy.family = items[35].family;
  for (const list of [items, items.concat(miss(copy, true)), items.concat(miss(copy))]) {
    const item = resultOf(list);
    assert.equal(item.sureView.passed, 39);
    assert.notEqual(item.status, 'Recommend');
  }
});
