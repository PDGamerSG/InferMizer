const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../src/compare');
const examples = require('../src/compare-examples');
const { steps, trace, explain, lineDiff, jsonDiff, toolDocument } = require('../src/compare-ui');

const pair = (a, b, extra = {}) => ({ current:{ text:a, tools:extra.a }, candidate:{ text:b, tools:extra.b, error:extra.error }, review:extra.review });
const states = (p, options) => trace(p, decide(p, options)).map(step => step.state);
const tool = (name, args) => [{ name, arguments:args }];

test('each example shows the decision its label promises', () => {
  assert.deepEqual(examples.map(example => {
    const { outcome, basis, critical } = decide(example);
    return [example.label, outcome, basis, critical];
  }), [
    ['Broken JSON', 'fail', 'JSON structure', false],
    ['Reordered JSON', 'pass', 'exact match', false],
    ['Same text', 'pass', 'exact match', false],
    ['Reviewed prose', 'pass', 'review', false],
    ['Critical failure', 'fail', 'review', true],
    ['Wrong tool', 'fail', 'tool choice', false],
    ['Wrong arguments', 'fail', 'tool arguments', false]
  ]);
});

const everyBasis = [
  pair('a', 'a', { error:true }), pair('', '', { a:tool('x') }), pair('{"a":1}', 'a'), pair('a', 'b', { review:{ current:9, candidate:5 } }),
  pair('a', 'a'), pair('', '', { a:tool('x', '1'), b:tool('x', '2') }), pair('a', 'b')
];
test('every basis has a step, a reason and a next action', () => {
  everyBasis.forEach((p, i) => {
    const result = decide(p), words = explain(p, result);
    assert.equal(result.basis, steps[i].basis);
    assert.deepEqual(trace(p, result).map(step => step.decided), steps.map((_, j) => j === i));
    for (const text of [words.title, words.reason, words.next, words.counts]) assert.ok(text && !/undefined|NaN/.test(text), text);
  });
});
test('steps before the decision passed or did not apply, later steps were not reached', () => {
  assert.deepEqual(states(pair('a', 'b')), ['Passed', 'Did not apply', 'Did not apply', 'Did not apply', 'No match', 'Did not apply', 'Ends here']);
  assert.deepEqual(states(pair('{"a":1}', '{"a":2}', { a:tool('x'), b:tool('x') })), ['Passed', 'Passed', 'Passed', 'Did not apply', 'No match', 'Passed', 'Ends here']);
  assert.deepEqual(states(pair('{"a":1}', '{}')).slice(2), ['Decided: fail', ...Array(4).fill('Not reached')]);
});
test('the reason follows the tolerance, critical marks and missing input', () => {
  const reviewed = pair('a', 'b', { review:{ current:9, candidate:8 } });
  const say = (p, options) => explain(p, decide(p, options), options);
  assert.match(say(reviewed).reason, /gap of 1, so this is close enough/);
  assert.match(say(reviewed, { tolerance:0 }).reason, /no gap, so this is too far behind/);
  assert.match(say(pair('a', 'b', { review:{ critical:true } })).counts, /blocks the whole workload/);
  assert.match(say(pair('{"a":1}', 'x', { review:{ critical:true } })).reason, /also marked as a critical failure/);
  assert.match(say(pair('a', 'b', { review:{ current:9 } })).reason, /only one of them has a score/);
  assert.match(say(pair(' ', '')).reason, /Both answers are empty/);
  assert.match(say(pair('a', '')).reason, /smaller model's answer is empty/);
  assert.match(say(pair('', '', { a:tool('x'), b:[...tool('x'), ...tool('x')] })).reason, /not the same number of times/);
});

const lines = (a, b, limit) => lineDiff(a, b, limit).rows.map(row => row.change[0] + ':' + row.text);
test('line differences keep shared lines and ignore capitals and spacing', () => {
  assert.deepEqual(lines('one\ntwo\nthree', 'One\r\n2\nthree  \nfour'), ['s:one', 'm:two', 'e:2', 's:three', 'e:four']);
  assert.deepEqual(lines('', ''), []);
  assert.deepEqual(lines('', 'a'), ['e:a']);
});
test('line differences are capped and report what was left out', () => {
  const long = Array.from({ length:50000 }, (_, i) => 'line ' + i).join('\n');
  const result = lineDiff(long, long.replaceAll('line', 'row'));
  assert.equal(result.rows.length, 800);
  assert.equal(result.hidden, 49600);
});

test('key differences name missing, extra, changed and retyped keys', () => {
  const { rows, same, hidden } = jsonDiff(
    { a:1, gone:null, deep:{ list:[{ n:1 }, { n:2 }] }, kind:1, text:' x' },
    { text:'x', a:2, deep:{ list:[{ n:1 }, { n:'2' }, 3] }, kind:[1], more:true });
  assert.deepEqual(rows, [
    { path:'a', change:'value', before:1, after:2 },
    { path:'gone', change:'missing', before:null },
    { path:'deep.list[1].n', change:'type', before:2, after:'2' },
    { path:'deep.list[2]', change:'extra', after:3 },
    { path:'kind', change:'type', before:1, after:[1] },
    { path:'more', change:'extra', after:true }
  ]);
  assert.equal(same, 2);
  assert.equal(hidden, 0);
});
test('key differences ignore key order and are capped', () => {
  assert.deepEqual(jsonDiff({ a:1, b:2 }, { b:2, a:1 }), { rows:[], same:2, hidden:0 });
  const wide = Object.fromEntries(Array.from({ length:300 }, (_, i) => ['k' + i, i]));
  const result = jsonDiff(wide, {});
  assert.equal(result.rows.length, 200);
  assert.equal(result.hidden, 100);
});
test('tool calls compare by name in any order and keep invalid JSON as text', () => {
  const calls = [...tool('b', '{"x":1}'), ...tool('a', '{broken'), ...tool('b', '{"x":0}'), ...tool('c')];
  assert.deepEqual(toolDocument(calls), { a:'{broken', b:{ x:0 }, 'b (call 2)':{ x:1 }, c:{} });
  assert.deepEqual(jsonDiff(toolDocument(calls), toolDocument([...calls].reverse())).rows, []);
});
