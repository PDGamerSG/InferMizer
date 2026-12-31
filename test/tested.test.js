'use strict';

// The page tested.html repeats numbers from the guides. This test fails when one of them changes in one place only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..'), read = name => readFileSync(join(root, name), 'utf8');
const html = read('tested.html'), readme = read('README.md'), benchmark = read('docs/benchmark.md');
const words = text => text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const part = id => html.match(new RegExp(`<section[^>]* id="${id}"[\\s\\S]*?</section>`))[0];

// What the page says, and where the same numbers stand.
const claims = [
  [/The (5)% limit for wrong approvals holds for one task/, readme, /The (5)% limit for wrong approvals holds for one task/],
  [/wrong approval in about (20)% of runs/, readme, /wrong approval in about (\d+)% of runs/],
  [/agrees with (30) of your labels/, readme, /agrees with (\d+) of your labels/],
  [/Without any bad answer, a yes takes (40) checks/, readme, /Without any bad answer it takes (\d+)/],
  [/With one bad answer in (20), it takes more than (100)/, readme, /With one bad answer in (\d+) it takes more than (\d+)/],
  [/got (44) of (48) tickets right at (93)% lower cost/, readme, /got (\d+) of (\d+) tickets right at (\d+)% lower cost/],
  [/office tasks with (150) requests each/, readme, /office tasks with (\d+) requests each/],
  [/right in (95)% of the meeting requests/, readme, /right in (\d+)% of the meeting requests/],
  [/return requests: (105) of (150) right/, readme, /return requests: (\d+) of (\d+) right/],
  [/Replaying (48) recorded requests took (19) seconds/, readme, /Replaying (\d+) recorded requests took (\d+) seconds/],
  [/right (88)% of the time through in (0\.9)% of cases/, readme, /right (\d+)% of the time through in ([\d.]+)% of cases/],
  [/right (88)% of the time through in (0\.9)\d*% of cases/, benchmark, /At \*\*(\d+)% accuracy\*\*, InferMizer approves \*\*(\d\.\d)\d%\*\*/],
  [/several candidates stays under (5)% wrong approvals/, readme, /several candidates stays under (\d+)% wrong approvals/],
  [/comes in (0\.21)% of runs of a good model/, readme, /comes in ([\d.]+)% of runs of a good model/],
];

test('numbers on the page are the same as in the README and the benchmark', () => {
  const page = words(html), numbers = match => match.slice(1);
  for (const [here, source, there] of claims) {
    assert.match(page, here);
    assert.match(source, there);
    assert.deepEqual(numbers(page.match(here)), numbers(source.match(there)), String(here));
  }
  assert.equal(page.match(/Node\.js (\d+) or newer/)[1], readme.match(/Node\.js (\d+) or newer/)[1]);
  assert.match(page, /simulated team of ten people/);
  assert.match(readme, /simulated team of ten people/);
});

test('a new number in the lists of limits and results needs a source here', () => {
  let rest = words(part('open') + part('kinds'));
  for (const [here] of claims) rest = rest.replace(here, '');
  assert.doesNotMatch(rest, /\d/);
});

test('the counted faults add up to the sum on the page', () => {
  const cells = [...part('rounds').matchAll(/<\/th><td>([^<]+)<\/td>/g)].map(match => match[1]);
  assert.ok(cells.every(cell => /^\d+$/.test(cell) || cell === 'Not counted'), cells.join());
  const add = list => list.reduce((all, one) => all + (Number(one) || 0), 0), sum = add(cells);
  assert.equal(sum, Number(words(html).match(/add up to (\d+)/)[1]));
  // A row with several reviews names the count of each.
  for (const [, what, count] of part('rounds').matchAll(/<th scope="row">([^<]*reviews \([^<]+)<\/th><td>(\d+)/g)) assert.equal(add(what.match(/\(([^)]+)\)/)[1].match(/\d+/g)), Number(count), what);
  // The list above the table has one line for each group, with the same name and sum.
  const groups = [...part('rounds').matchAll(/<tbody>[^]*?<\/tbody>/g)].map(([body]) => [body.match(/colspan="3">([^<]+)/)[1], add([...body.matchAll(/<\/th><td>(\d+)/g)].map(match => match[1]))]);
  const lines = [...part('rounds').matchAll(/<li><strong>(.+?), (?:(\d+) faults|not counted)/g)].map(match => [match[1], Number(match[2] ?? 0)]);
  assert.deepEqual(lines, groups);
});

test('every place gives the same number of faults, and the counted rows support it', () => {
  const sum = Number(words(html).match(/add up to (\d+)/)[1]), said = /more than (\S+) (?:such )?faults/g;
  for (const [name, text] of [['tested.html', words(html)], ['README.md', readme], ['docs/fault-kinds.md', read('docs/fault-kinds.md')], ['docs/benchmark.md', benchmark]]) {
    assert.deepEqual([...text.matchAll(said)].map(match => match[1]), ['100'], name);
  }
  assert.ok(sum > 100);
});

test('a finding is listed as open only until its repair is here', () => {
  const open = !existsSync(join(root, 'src/numbers.js'));
  for (const [name, text] of [['tested.html', words(html)], ['README.md', readme]]) assert.equal(/does not point out numbers that differ/.test(text), open, name + ': see docs/tested-next.md');
});

test('links to guides and commands name real files and headings', () => {
  const links = [...html.matchAll(/https:\/\/github\.com\/PDGamerSG\/InferMizer\/blob\/main\/([^"#]+)(?:#([^"]+))?"/g)];
  assert.ok(links.length > 4);
  for (const [, file, anchor] of links) {
    assert.ok(existsSync(join(root, file)), file);
    const headings = [...read(file).matchAll(/^#+ (.+)$/gm)].map(match => match[1].toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').replaceAll(' ', '-'));
    if (anchor) assert.ok(headings.includes(anchor), file + '#' + anchor);
  }
  const files = [...part('check').matchAll(/node (?:--test )?([a-z][\w/.-]+\.js)/g)].map(match => match[1]);
  assert.ok(files.length > 7);
  for (const file of files) assert.ok(existsSync(join(root, file)), file);
});

// Remove this test when the owner decides to publish the page.
test('no other page links to this page yet', () => {
  for (const page of ['index', 'start', 'app', 'compare', 'pairs', 'judge', 'live', 'setup']) assert.doesNotMatch(read(page + '.html'), /tested\.html/, page);
});
