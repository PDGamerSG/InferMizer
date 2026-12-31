'use strict';

// One random test for each kind of fault that came back in the reviews. See docs/fault-kinds.md. All data is invented.
// A failure prints its seed. Set SEED to that number to run only this case, or RUNS for more cases.
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./start-page');
const checks = require('../src/checks');
const engine = require('../src/engine');
const judge = require('../src/judge');
const start = require('../src/start');
const usage = require('../src/usage');

const runs = Number(process.env.RUNS ?? 40), only = process.env.SEED && Number(process.env.SEED);
function random(seed) {
  let state = seed * 7919;
  const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const below = n => Math.floor(next() * n);
  const r = { next, below, pick: list => list[below(list.length)], chance: p => next() < p };
  r.shuffle = list => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = below(i + 1); [out[i], out[j]] = [out[j], out[i]]; } return out; };
  return r;
}
const each = (name, work, count = runs) => test(name, async () => {
  for (const seed of only ? [only] : Array.from({ length: count }, (_, i) => i + 1)) {
    try { await work(random(seed)); } catch (error) { error.message = 'SEED=' + seed + ' ' + error.message; throw error; }
  }
});
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]), day = n => new Date(Date.parse('2026-12-01') + n * 86400000).toISOString().slice(0, 10);

// Answers for one task: up to three candidates that start on different days, two people, versions, near copies and mistakes.
function answers(r) {
  const list = [], candidates = r.shuffle(['small', 'tiny', 'mini']).slice(0, 1 + r.below(3)), versions = r.chance(0.3);
  for (const [n, candidateModel] of candidates.entries()) {
    const size = r.pick([20, 45, 60, 80, 140]), bad = r.pick([0, 0, 0.02, 0.05, 0.3]), serious = r.chance(0.15) ? r.below(size) : -1;
    for (let i = 0; i < size; i++) {
      const wrong = i === serious || r.chance(bad), question = r.chance(0.05) ? 'Same question ' + r.below(3) : 'Ask ' + word(i) + ' of ' + candidateModel;
      list.push({ id: candidateModel + i, date: day(n * r.below(3) * 3 + r.below(3)), employee: r.pick(['Ana', 'Ben']), team: 'Team', task: 'Triage', currentModel: 'Large', candidateModel,
        messages: [{ role: 'user', content: question }], current: { text: 'Yes', costMicros: 1000 }, candidate: { text: wrong ? 'No' : 'Yes', costMicros: 100, ...(versions && { version: r.pick(['v1', 'v2']) }) },
        ...(wrong && { review: { decision: 'fail', ...(i === serious && { critical: true }) } }) });
    }
  }
  return list;
}
const short = item => [engine.fold(item.candidate), item.status, item.checked, Math.round(item.passed * 1000), item.critical, item.compared, Math.round((item.penalty ?? 0) * 1000)].join(' ');
const outcome = decisions => decisions.map(short).sort();

each('names: another spelling never changes a decision', r => {
  const spell = name => r.pick([name, name.toLowerCase(), name.toUpperCase(), name.replace(/[A-Za-z]/, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0))]);
  const list = answers(r), mixed = list.map(pair => ({ ...pair, task: spell(pair.task), currentModel: spell(pair.currentModel), candidateModel: spell(pair.candidateModel), employee: spell(pair.employee) }));
  assert.deepEqual(outcome(judge.assess(mixed).decisions), outcome(judge.assess(list).decisions));
});

const bill = list => usage.parse(usage.header + [...new Map(list.map(pair => [pair.employee + pair.candidateModel, pair])).values()].map((pair, i) => `\n${day(i - 20)},${pair.employee},Team,Triage,Large,${pair.candidateModel},5000,50,5,0,0,0`).join(''));
const workspace = rows => engine.analyze(rows, { today: '2026-12-31' }).workloads.map(item => item.employee + ' ' + short(item)).sort();
// The lines as they are. `checks.file` would judge each part again.
const file = lines => [...lines, { type: 'end', v: 1, checks: lines.filter(line => line.type === 'check').length, candidates: lines.filter(line => line.type === 'candidates').length, decisions: lines.filter(line => line.type === 'decision').length }].map(line => JSON.stringify(line)).join('\n') + '\n';
each('several files: how the checks are split, repeated and sorted never changes a decision', r => {
  const list = answers(r), rows = bill(list), lines = checks.parse(judge.checksFile(list));
  // An older export can hold another result for the same answer. The stricter one must win, whichever file comes last.
  for (const line of [...lines]) if (line.type === 'check' && r.chance(0.1)) lines.push({ ...line, outcome: 'pass', critical: false, basis: 'judge', sure: false, grade: 'pass', grader: 'a'.repeat(16) });
  const whole = workspace(usage.addChecks(rows, file(lines)).rows), parts = [[], [], []];
  for (const line of lines) { parts[r.below(3)].push(line); if (r.chance(0.2)) parts[r.below(3)].push(line); }
  let joined = rows;
  for (const part of r.shuffle(parts)) if (part.length) joined = usage.addChecks(joined, file(r.shuffle(part))).rows;
  assert.deepEqual(workspace(joined), whole);
});

each('order: the order of the lines never changes a decision or the reading order', r => {
  const list = answers(r), mixed = r.shuffle(list);
  assert.deepEqual(outcome(judge.assess(mixed).decisions), outcome(judge.assess(list).decisions));
  assert.deepEqual(start.order(mixed).map(pair => pair.id), start.order(list).map(pair => pair.id));
});

each('later starts: choosing one candidate hides nothing, and an earlier try never makes a yes easier', r => {
  const list = answers(r), all = judge.assess(list).decisions;
  for (const item of all) {
    const [chosen] = judge.assess(judge.select(list, item.candidate)).decisions;
    // A first candidate pays for the others too when it is chosen alone. That is stricter, never easier.
    assert.ok(chosen.penalty >= item.penalty && (item.status === 'Recommend' || chosen.status !== 'Recommend'), short(chosen) + ' instead of ' + short(item));
    if (item.place > 1) assert.equal(short(chosen), short(item));
    const first = { ...list[0], id: 'earlier', candidateModel: 'other', date: day(-30), candidate: { text: 'Yes', costMicros: 100 }, review: undefined };
    const after = judge.assess([...list, first]).decisions.find(one => one.candidate === item.candidate);
    assert.ok(after.penalty >= item.penalty, after.penalty + ' < ' + item.penalty);
    assert.ok(item.status === 'Recommend' || after.status !== 'Recommend');
  }
});

each('a text that decides for itself: the weekly check never says done without a yes, and never hides bad answers', r => {
  const { watch } = require('../src/watch'), versions = r.chance(0.3), answers = [];
  const weeks = 1 + r.below(6), switched = { date: '2026-12-01', batch: 1, version: versions ? 'v1' : undefined };
  const add = (n, batch, date, bad) => { for (let i = 0; i < n; i++) answers.push({ date, batch, question: 'q' + answers.length, serious: false, kind: r.chance(bad) ? 'rejected' : 'good' }); };
  add(r.pick([40, 60, 100, 200]), 1, '2026-11-30', r.pick([0, 0.03]));
  for (let week = 0; week < weeks; week++) add(r.below(40), week + 2, day(week * 7 + r.below(9) - 1), r.pick([0, 0.05, 0.2, 0.4]));
  const dates = [...new Set(answers.map(one => one.date))].sort(), count = list => [list.length, list.filter(one => one.kind === 'good').length], [checked, passed] = count(answers);
  const row = { task: 'T', current: 'Large', candidate: 'Small', cost: 1e6, candidateCost: 1e5, requests: 1000, checked, passed, critical: r.chance(0.1) ? 1 : 0, version: versions ? r.pick(['v1', 'v2']) : undefined,
    checkDays: dates.map(date => { const [n, good] = count(answers.filter(one => one.date === date)); return { date, checked: n, passed: good }; }) };
  const item = { ...row, ...engine.decide(row, engine.policy) }, found = watch({ item, answers, switched, today: day(weeks * 7) }), fresh = answers.filter(one => one.batch > 1), wrong = fresh.filter(one => one.kind === 'rejected').length;
  // What stops at once: a serious mistake, another version, a proven miss. And the running sum says the same as the engine.
  const { sum } = engine.fallSum([...new Set(fresh.map(one => one.batch))].map(batch => { const [n, good] = count(fresh.filter(one => one.batch === batch)); return { good, bad: n - good }; }));
  if (item.critical || item.version !== switched.version || item.high < 0.9 || sum >= engine.watching.clear) assert.equal(found.state, 'back');
  else assert.equal(found.state === 'closer', sum >= engine.watching.doubt, sum + ' ' + found.state);
  if (['back', 'closer'].includes(found.state)) assert.doesNotMatch(found.text, /still holds/);
  if (fresh.length && !['back', 'closer'].includes(found.state)) assert.ok(found.text.startsWith(wrong + ' of the '), found.text);
  if (['closer', 'back'].includes(found.state)) assert.match(found.title, /more answers now|Read on next week|nobody has read the 25 answers|Go back/);
});

// A person on the page First decision. Now and then the work is saved and opened on a new page, with the same result.
const decision = at => at.get('decision').hidden ? '' : at.raw('decision').text;
each('state in two places: saved work, new costs and new tables keep every mistake', async r => {
  const fields = { task: 'Triage', current: 'Large', candidate: 'Small', requests: '2000', cost: '40', candidateCost: '5' };
  let at = page(), number = 0;
  const failed = new Set();
  const table = () => 'request,current_answer,smaller_answer\n' + Array.from({ length: 5 + r.below(40) }, () => { const n = word(++number); return `Ask ${n},Yes ${n},${r.chance(0.2) ? 'Yes' : 'Sure'} ${n}`; }).join('\n');
  let candidate = 'Small';
  await at.enter(fields);
  await at.open('answers', table());
  for (let step = 0; step < 25; step++) {
    const what = r.below(8);
    if (what < 4) for (let i = 0; i < 1 + r.below(12); i++) {
      if (!at.raw('more').hidden) at.raw('more').events.click();
      if (at.raw('read').hidden) break;
      const serious = r.chance(0.02), side = at.raw('a').textContent.startsWith('Sure') ? 'seriousA' : 'seriousB';
      at.raw(side).checked = serious;
      if (serious) failed.add(engine.fold(candidate));
      at.choose('same');
    } else if (what === 4) await at.open('answers', table());
    else if (what === 5) {
      const before = decision(at), count = at.raw('count').textContent;
      at.raw('save').events.click();
      const next = page();
      await next.open('saved', at.saved.at(-1));
      assert.equal(decision(next), before);
      assert.equal(next.raw('count').textContent, count);
      at = next;
    } else if (what === 6) await at.enter({ ...fields, candidate, cost: String(30 + r.below(20)) });
    else {
      candidate = r.pick(['Small', 'small', 'Tiny', 'Small, new instruction']);
      await at.enter({ ...fields, candidate });
      if (at.raw('count').textContent === '') await at.open('answers', table());
    }
    if (failed.has(engine.fold(candidate))) assert.match(decision(at), /serious mistake/, 'after ' + step + ' steps');
  }
}, Math.ceil(runs / 3)); // Each case runs the whole page several times.
