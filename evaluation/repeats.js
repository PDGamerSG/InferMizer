'use strict';

// How should a question count that is asked again? Four ways see the same simulated answers.
const { sequence } = require('../src/engine');

function random(seed) {
  let state = seed;
  return () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
}
const ways = { first: list => list[0], newest: list => list.at(-1), worst: list => Math.min(...list), average: list => list.reduce((sum, value) => sum + value, 0) / list.length };
const names = Object.keys(ways);

/**
 * All questions are asked once a day, with a look after each day. `fixed` is the share of questions whose
 * answer is right or wrong for good. Returns the share of runs approved at some look, and the rate seen at the end.
 */
function repeats({ questions = 60, days, rate, fixed = 0, runs = 1500, seed = 11 }) {
  const next = random(seed), approved = Object.fromEntries(names.map(name => [name, 0])), seen = { ...approved };
  for (let run = 0; run < runs; run++) {
    const list = Array.from({ length: questions }, () => ({ right: Number(next() < rate), stays: next() < fixed, answers: [] })), done = new Set();
    for (let day = 0; day < days; day++) {
      for (const item of list) item.answers.push(item.stays ? item.right : Number(next() < rate));
      for (const name of names) {
        const passed = list.reduce((sum, item) => sum + ways[name](item.answers), 0);
        if (!done.has(name) && passed > 0.9 * questions && sequence(passed, questions).low >= 0.9) done.add(name);
        if (day === days - 1) seen[name] += passed / questions / runs;
      }
    }
    for (const name of done) approved[name] += 1 / runs;
  }
  return { approved, seen };
}

/** The share of people, and of teams with at least one person, for whom a model is approved at some look. New questions each day. */
function team({ size = 10, days = 30, perDay = 20, rate = 0.899, runs = 2000, seed = 7 }) {
  const next = random(seed);
  let person = 0, anyone = 0;
  for (let run = 0; run < runs; run++) {
    let found = false;
    for (let one = 0; one < size; one++) {
      let checked = 0, passed = 0, yes = false;
      for (let day = 0; day < days && !yes; day++) {
        for (let i = 0; i < perDay; i++) passed += next() < rate;
        checked += perDay;
        yes = checked >= 40 && sequence(passed, checked).low >= 0.9;
      }
      if (yes) { person += 1 / (runs * size); found = true; }
    }
    if (found) anyone += 1 / runs;
  }
  return { person, anyone };
}

if (require.main === module) {
  const pct = value => (value * 100).toFixed(1).padStart(8) + '%', row = (title, found) => console.log(title.padEnd(62) + names.map(name => pct(found[name])).join(''));
  console.log(''.padEnd(62) + names.map(name => name.padStart(9)).join(''));
  for (const [questions, days] of [[60, 5], [60, 30], [60, 100], [200, 30]]) for (const fixed of [0, 0.5, 1])
    row(`Approved: right 89.9%, ${questions} questions, ${days} days, ${fixed * 100}% fixed`, repeats({ questions, days, rate: 0.899, fixed }).approved);
  for (const fixed of [0, 0.5, 1]) row(`Rate seen: right 95%, 300 questions, 5 days, ${fixed * 100}% fixed`, repeats({ questions: 300, days: 5, rate: 0.95, fixed, runs: 300 }).seen);
  const { person, anyone } = team({});
  console.log('Approved: right 89.9%, 20 new questions a day, 30 days. One person' + pct(person) + ', someone in a team of ten' + pct(anyone));
}

module.exports = { repeats, team, random };
