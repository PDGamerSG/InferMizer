const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { wordDiff, read, reason, filter, speedText, costText, messages } = require('../src/pairs');
const { summarize } = require('../src/performance');
const { parsePairs } = require('../src/judge');
const sample = require('../src/pairs-sample');

const side = (result, name) => result.parts.map(part => part[name]).join('');
const only = (result, change) => result.parts.filter(part => part.change === change).map(part => (part.before || part.after).trim());
const pair = (current, candidate, extra) => ({ id:'1', date:'2026-12-27', employee:'u', team:'t', task:'T', currentModel:'big', candidateModel:'small', current, candidate, ...extra });

test('a small edit inside a long line is the only difference', () => {
  const line = 'The refund of $47 for order 5162 arrives on Friday. '.repeat(50), result = wordDiff(line + 'Total: 1,240.50', line.replace('Friday', 'Monday') + 'Total: 1,240.55');
  assert.deepEqual(only(result, 'missing'), ['Friday', '1,240.50']);
  assert.deepEqual(only(result, 'extra'), ['Monday', '1,240.55']);
  assert.equal(result.limited, false);
});
test('the parts always add up to both answers', () => {
  const texts = ['', ' ', '\n a', 'a', 'a b  c\n', "Don't stop, 3.5 or 3.6?", '退款已批准。', '退款未批准。', 'नमस्ते दुनिया', '<b>x</b> 👍🏽 \ud800', 'c b a'];
  for (const a of texts) for (const b of texts) for (const options of [{}, { cells:0 }, { characters:0 }]) {
    const result = wordDiff(a, b, options);
    assert.deepEqual([side(result, 'before'), side(result, 'after')], [a, b]);
  }
  assert.deepEqual(wordDiff(undefined, null).parts, []);
});
test('spacing is no difference, but capitals, accents and single characters are', () => {
  assert.deepEqual(wordDiff(' one two\n', 'one\n\ntwo').parts.map(part => part.change), ['same']);
  assert.deepEqual(only(wordDiff('code aB9', 'code Ab9'), 'missing'), ['aB9']);
  assert.deepEqual(only(wordDiff('退款已批准', '退款未批准'), 'extra'), ['未']);
});
test('a comparison that is too large becomes one change and stays fast', () => {
  const words = (n, word) => Array.from({ length:n }, (_, i) => word + i).join(' '), start = performance.now();
  const result = wordDiff('Same start ' + words(20000, 'a') + ' same end', 'Same start ' + words(20000, 'b') + ' same end');
  assert.equal(result.limited, true);
  assert.deepEqual(result.parts.map(part => part.change), ['same', 'missing', 'extra', 'same']);
  assert.equal(wordDiff('x'.repeat(5e6), 'y'.repeat(5e6)).limited, true);
  assert.equal(wordDiff(words(2000, 'a'), words(2000, 'b')).limited, false);
  assert.ok(performance.now() - start < 2000);
});

const speed = (differences, options) => speedText(summarize(differences.map(value => pair({ milliseconds:5000 }, { milliseconds:5000 + value }, options)))[0]);
const many = (value, step = 1) => Array.from({ length:40 }, (_, i) => value + (i - 20) * step);
test('speed is described with its interval, and without a claim when zero is possible', () => {
  assert.deepEqual(speed(many(-420, 5)), { title:'About 420 ms faster', note:'Between 390 and 460 ms, from 40 requests.' });
  assert.match(speed(many(1500, 20)).title, /^About 1\.\d\d s slower$/);
  assert.equal(speed(many(0, 10)).title, 'No clear difference in speed');
  assert.match(speed(many(0, 10)).note, /ms faster and .* ms slower/);
  assert.equal(speed(Array(20).fill(0)).note, 'Both models took the same time.');
  assert.match(speed([-400, -400]).note, /Only 2 requests have times/);
  assert.equal(speedText(summarize([pair({}, {})])[0]).title, 'Speed not known');
});
test('cost is described for cheaper, dearer, free and unknown models', () => {
  const cost = (a, b) => costText(summarize([pair({ costMicros:a }, { costMicros:b })])[0]);
  assert.deepEqual(cost(9000, 900), { title:'90% cheaper', note:'$9.00 to $0.90 per 1,000 requests.' });
  assert.equal(cost(100, 150).title, '50% more expensive');
  assert.equal(cost(100, 100).title, 'About the same cost');
  assert.equal(cost(0, 0).title, 'Both are free');
  assert.equal(cost(0, 5).title, 'Costs more');
  assert.equal(cost(null, 5).title, 'Cost not known');
  assert.match(cost(2, 1).note, /\$0\.002 to \$0\.001/);
});

test('every result has a reason, also with missing fields', () => {
  const tool = value => [{ name:'send', arguments:value }], deep = '['.repeat(20000) + ']'.repeat(20000);
  for (const [current, candidate, extra, expected] of [
    [{}, {}, {}, /Both answers are empty/],
    [{ text:'a' }, { error:true }, {}, /returned an error/],
    [{ error:'Timed out' }, { text:'a' }, {}, /current model's call failed/],
    [{ text:'a' }, { text:'b' }, { review:{ decision:'fail', critical:true } }, /A person rejected.*serious mistake/],
    [{ text:'a' }, { text:'b' }, { judge:{ error:'x' } }, /could not grade/],
    [{ text:null, tools:tool('{"body":"We sent it."}') }, { tools:tool({ body:'It is on its way.' }) }, {}, /worded a text differently/],
    [{ text:[{ type:'text', text:'a' }] }, { text:'a', tools:'none' }, {}, /same words/],
    [{ text:deep }, { text:deep }, {}, /./]
  ]) assert.match(reason(read(pair(current, candidate, extra))), expected);
});
test('messages can hold parts, tool calls or nothing', () => {
  assert.deepEqual(messages({}), []);
  assert.deepEqual(messages({ messages:[null, { role:'user', content:[{ type:'text', text:'Look' }, { type:'image_url' }] }, { role:'assistant', content:null, tool_calls:[{ function:{ name:'f', arguments:'{}' } }] }, { content:{ a:1 } }] }),
    [{ role:'user', text:'Look\n[image_url]' }, { role:'assistant', text:'Tool call: f {}' }, { role:'message', text:'{"a":1}' }]);
});
test('filters combine, and each count keeps the other filters', () => {
  const entries = [['A', 'x', 'x'], ['A', 'x', 'Yes'], ['B', 'x', 'yes']].map(([task, a, b], i) => read(pair({ text:a }, { text:b }, { id:String(i), task })));
  const { list, tasks, results } = filter(entries, { task:'A', outcome:'unscored', query:' YES ' });
  assert.deepEqual(list.map(entry => entry.id), ['1']);
  assert.deepEqual([...tasks], [['A', 1], ['B', 1]]);
  assert.deepEqual(results, { '':1, pass:0, fail:0, unscored:1 });
  assert.equal(filter(entries).list.length, 3);
});
test('the sample reads like a stored file and shows every result', () => {
  const pairs = parsePairs(sample.pairs().map(item => JSON.stringify(item)).join('\n'));
  assert.deepEqual(new Set(pairs.map(item => read(item).result.outcome)), new Set(['pass', 'fail', 'unscored']));
  assert.ok(summarize(pairs).some(item => item.change.low === null));
});
test('the page loads each script after the ones it needs', () => {
  const html = readFileSync(join(__dirname, '..', 'pairs.html'), 'utf8'), at = name => html.indexOf('src/' + name + '.js"');
  for (const name of ['ui', 'compare', 'compare-ui', 'performance']) assert.ok(at(name) > 0 && at(name) < at('pairs'), name);
});
