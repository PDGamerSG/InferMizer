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

const runs = 60 * Number(process.env.RUNS ?? 1), today = '2026-12-31';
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
const file = pairs => usage.parse(judge.csv(judge.exportRows(pairs, []), usage.header));
const open = (bill, files) => files.reduce((rows, part) => usage.addChecks(rows, part).rows, bill);
const statuses = rows => new Map(engine.analyze(rows, { today }).workloads.map(item => [item.employee, item]));
const parts = (r, items) => { const n = 1 + r.below(4), files = Array.from({ length: n }, () => []); for (const item of items) files[r.below(n)].push(item); return files.filter(part => part.length); };
const spoil = item => ({ ...item, candidate: { ...item.candidate, text: '', error: 'Call failed' } });

function rule(name, run) {
  test(name, () => {
    for (let seed = 1; seed <= runs; seed++) {
      try { run(world(seed)); } catch (error) { error.message = 'Seed ' + seed + ': ' + error.message; throw error; }
    }
  });
}

rule('splitting, reordering and repeating files never makes a decision easier', ({ r, checks, bill }) => {
  const whole = statuses(open(bill, [file(checks)]));
  assert.deepEqual([...statuses(open(bill, [file(r.shuffle(checks))]))], [...whole], 'another order of the same checks');
  const files = parts(r, checks).map(file), split = statuses(open(bill, files)), again = statuses(open(bill, r.shuffle([...files, r.pick(files)])));
  for (const [name, item] of whole) for (const other of [split.get(name), again.get(name)]) {
    if (item.status !== 'Recommend') assert.notEqual(other.status, 'Recommend', name + ': ' + item.status + ' in one file');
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
  assert.equal(evidence(judge.exportRows(marked, []))[0].critical > 0, true);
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
  if (before === 'Recommend') return;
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
  const { decisions: [item], rows } = judge.assess(checks), text = [];
  replay.report(checks, [{ record: { task: 'Triage', model: 'large' } }], [{ name: 'small' }], engine.policy, line => text.push(line));
  assert.ok(text.some(line => line.includes(' need a grade. ' + item.status)), item.status + ' in\n' + text.join('\n'));
  const [sent] = evidence(rows);
  if (item.status !== 'Recommend') assert.notEqual(engine.verdict(sent), 'Recommend', item.status);
});

test('the search sees approvals, holds and rejections', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed++) for (const item of statuses(open(world(seed).bill, [file(world(seed).checks)])).values()) seen.add(item.status);
  for (let seed = 1; seed <= 60; seed++) seen.add(engine.analyze(daily(random(seed)).rows(), { today }).workloads[0].status);
  for (const status of ['Recommend', 'More samples needed', 'Critical failure', 'No savings', 'Quality fell', 'Review recent failures']) assert.ok(seen.has(status), [...seen].join());
});
