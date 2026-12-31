'use strict';

// Grade a fixed batch, then reveal the person's labels in random order.
const checks = require('../src/checks');
const engine = require('../src/engine');
const { interval } = require('../src/drift');

function random(seed) {
  let state = seed;
  return () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
}

const wilson = (passed, total) => total ? interval(passed, total).low : 0;
const goal = engine.policy.threshold;

function trial(answers, tested) {
  const { candidate, since: date } = tested.at(-1);
  const { penalty } = engine.standing(tested, candidate);
  const records = Array.from({ length: answers }, (_, i) => {
    const id = i.toString(16).padStart(16, '0');
    return { type: 'check', v: 1, id, family: id, date, task: 'Reply', current: 'Large', candidate,
      employee: 'A', team: 'T', costMicros: 10, candidateCostMicros: 1, critical: false,
      grader: 'a'.repeat(16), grade: 'pass', outcome: 'pass', basis: 'judge', sure: false };
  });
  records.push({ type: 'candidates', v: 1, task: 'Reply', current: 'Large', tested });

  // Skip looks where neither rule can pass. Reuse bounds for the same counts.
  // All questions are distinct, with one person and one day, so equal counts
  // also give the same decision. Check each possible approval on real records.
  const bounds = [], decisions = new Map();
  function low(passed, total) {
    const row = bounds[total] ??= [];
    return row[passed] ??= engine.lowerBound(passed, total, penalty);
  }

  const right = new Uint8Array(answers);
  return (next, rate, passBad, rejectGood, result) => {
    const pass = { size: 0, labels: 0, passed: 0 }, fail = { ...pass };
    for (let i = 0; i < answers; i++) {
      right[i] = next() < rate;
      const accepted = next() < (right[i] ? 1 - rejectGood : passBad);
      const record = records[i];
      record.basis = 'judge';
      record.sure = false;
      record.outcome = record.grade = accepted ? 'pass' : 'fail';
      if (accepted) pass.size++; else fail.size++;
    }
    let all = pass.size, good = 0;
    for (let i = 0; i < answers && !(result.old && result.now); i++) {
      const record = records[i], accepted = record.grade === 'pass', labels = i + 1;
      record.basis = 'person';
      record.sure = true;
      record.outcome = right[i] ? 'pass' : 'fail';
      good += right[i];
      all += right[i] - accepted;
      if (accepted) { pass.labels++; pass.passed += right[i]; }
      else fail.labels++; // A judge rejection never helps qualify the judge.
      if (labels < 30 || labels % 5 || low(all, answers) < goal) continue;

      const sure = labels >= engine.policy.minimum && low(good, labels) >= goal;
      const groups = [pass, fail];
      const old = !result.old && engine.stratifiedLower(groups, 1, wilson).low >= goal;
      if (!sure && !old && (result.now || engine.stratifiedLower(groups, penalty, low).low < goal)) continue;

      const key = [pass.size, pass.labels, pass.passed, labels, good].join(',');
      if (!decisions.has(key)) {
        const [item] = checks.decide(records);
        // Before, the same decision could count all grades once Wilson cleared
        // the goal. Otherwise both the full batch and the sure checks had to pass.
        const proven = item.judgeProof.usable && engine.stratifiedLower(item.judgeProof.groups, 1, wilson).low >= goal;
        const before = engine.decide({ ...item, judgeProof: undefined, sureView: proven ? undefined : item.sureView });
        decisions.set(key, { old: before.status === 'Recommend', now: item.status === 'Recommend' });
      }
      const found = decisions.get(key);
      result.now ||= found.now;
      result.old ||= found.old;
    }
  };
}

// A run counts once if any candidate was approved at any look.
function labels({ rate, passBad, rejectGood = 0, answers, candidates = 1, runs = 1000, seed = 11 }) {
  const next = random(seed), tested = [];
  const trials = Array.from({ length: candidates }, (_, i) => {
    tested.push({ candidate: 'Small ' + i, since: '2026-12-' + String(i + 1).padStart(2, '0') });
    return trial(answers, tested.slice());
  });
  let old = 0, now = 0;
  for (let run = 0; run < runs; run++) {
    const result = { old: false, now: false };
    for (const check of trials) check(next, rate, passBad, rejectGood, result);
    old += result.old;
    now += result.now;
  }
  return { old: old / runs, now: now / runs };
}

if (require.main === module) {
  const pct = value => (100 * value).toFixed(1) + '%';
  console.log('| Right | Bad passed | 300, 0% | 1,000, 0% | 300, 5% | 1,000, 5% |');
  console.log('|---|---|---|---|---|---|');
  function row(rate, passBad, candidates = 1) {
    const cells = [];
    for (const rejectGood of [0, 0.05]) for (const answers of [300, 1000]) {
      const { old, now } = labels({ rate, passBad, rejectGood, answers, candidates });
      cells.push(pct(old) + ' / ' + pct(now));
    }
    console.log('| ' + [pct(rate) + (candidates > 1 ? ' each of five' : ''), pct(passBad), ...cells].join(' | ') + ' |');
  }
  for (const rate of [0.899, 0.88, 0.95, 0.98]) for (const passBad of [1, 0.5, 0.3, 0]) row(rate, passBad);
  row(0.899, 1, 5);
  const repeat = labels({ rate: 0.899, passBad: 0.5, answers: 1000, runs: 20000, seed: 31122026 });
  console.log('20,000 runs at 89.9%, half the bad answers passed, 1,000 answers, no good ones rejected', repeat);
}

module.exports = { labels };
