const test = require('node:test');
const assert = require('node:assert/strict');
const { decide, tally } = require('../src/compare');
const { analyze } = require('../src/engine');

const text = (a, b, review) => ({ current:{ text:a }, candidate:{ text:b }, review });
const call = (name, args) => ({ tools:[{ name, arguments:args }] });

for (const [name, pair, outcome, basis] of [
  ['ignore case and spacing', text('Hello  World', 'hello world\n'), 'pass', 'exact match'],
  ['leave reworded answers unscored', text('It is ready', 'Everything is done'), 'unscored', 'no signal'],
  ['leave two empty answers unscored', text('', ''), 'unscored', 'no signal'],
  ['fail a candidate call error', { current:{ text:'a' }, candidate:{ text:'a', error:'timeout' } }, 'fail', 'call failed'],
  ['accept reordered JSON in a code fence', text('{"a":1,"b":[" x"]}', '```json\n{"b":["x"],"a":1.0}\n```'), 'pass', 'exact match'],
  ['reject a missing JSON key', text('{"a":1,"b":2}', '{"a":1}'), 'fail', 'JSON structure'],
  ['reject a changed JSON type', text('{"a":1}', '{"a":"1"}'), 'fail', 'JSON structure'],
  ['reject prose in place of JSON', text('{"a":1}', 'a is 1'), 'fail', 'JSON structure'],
  ['reject a malformed later list item', text('[{"a":1}]', '[{"a":1},{"b":1}]'), 'fail', 'JSON structure'],
  ['leave different JSON values for review', text('{"a":1}', '{"a":2}'), 'unscored', 'no signal'],
  ['accept a review inside the tolerance', text('x', 'y', { current:9, candidate:8 }), 'pass', 'review'],
  ['reject a review outside the tolerance', text('x', 'y', { current:9, candidate:7 }), 'fail', 'review'],
  ['ignore out-of-range review scores', text('x', 'y', { current:0, candidate:99 }), 'unscored', 'no signal'],
  ['structure failure outranks a good review', text('{"a":1}', 'no', { current:5, candidate:10 }), 'fail', 'JSON structure'],
  ['reject a missing tool call', { current:call('send', {}), candidate:{ text:'Done' } }, 'fail', 'tool choice'],
  ['reject a different tool', { current:call('send', {}), candidate:call('delete', {}) }, 'fail', 'tool choice'],
  ['keep the capitals of a code', text('aB9x', 'Ab9X'), 'unscored', 'no signal'],
  ['keep the indentation of program text', text('if a:\n  b()\n  c()', 'if a:\n  b()\nc()'), 'unscored', 'no signal'],
  ['leave reworded tool text to a judge', { current:call('send', { to:'a@b.c', body:'We sent it.' }), candidate:call('send', { to:'a@b.c', body:'It is on its way.' }) }, 'unscored', 'no signal'],
  ['reject another recipient beside reworded text', { current:call('send', { to:'a@b.c', body:'We sent it.' }), candidate:call('send', { to:'x@b.c', body:'It is on its way.' }) }, 'fail', 'tool arguments'],
  ['reject different tool arguments', { current:call('send', '{"to":1}'), candidate:call('send', '{"to":2}') }, 'fail', 'tool arguments'],
  ['accept equal arguments in any key order', { current:call('send', '{"a":1,"b":2}'), candidate:call('send', { b:2, a:1 }) }, 'pass', 'exact match']
]) test(name, () => {
  const result = decide(pair);
  assert.equal(result.outcome, outcome);
  assert.equal(result.basis, basis);
});

test('a critical review always fails, even with equal text or high scores', () => {
  for (const review of [{ critical:true }, { critical:true, current:5, candidate:10 }]) {
    const result = decide(text('same', 'same', review));
    assert.equal(result.outcome, 'fail');
    assert.equal(result.critical, true);
  }
});
test('tolerance is configurable', () => {
  assert.equal(decide(text('x', 'y', { current:9, candidate:7 }), { tolerance:2 }).outcome, 'pass');
  assert.equal(decide(text('x', 'y', { current:9, candidate:8 }), { tolerance:0 }).outcome, 'fail');
});
test('parallel tool calls match in any order but repeated calls must match in number', () => {
  const tools = (...names) => ({ tools:names.map(name => ({ name, arguments:'{}' })) });
  assert.equal(decide({ current:tools('a','b'), candidate:tools('b','a') }).outcome, 'pass');
  assert.equal(decide({ current:tools('a','a','b'), candidate:tools('a','b','b') }).outcome, 'fail');
});

const info = { date:'2026-12-27', employee:'Ana', team:'Sales', task:'Email', currentModel:'Big', candidateModel:'Small' };
test('tally separates people, excludes unscored pairs and keeps no answer text', () => {
  const rows = tally([
    { ...info, ...text('private', 'private') },
    { ...info, ...text('private', 'secret') },
    { ...info, ...text('{"a":1}', 'secret') },
    { ...info, employee:'Bea', ...text('private', 'secret', { critical:true }) }
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { date:'2026-12-27', employee:'Ana', team:'Sales', task:'Email',
    current:'Big', candidate:'Small', checked:2, passed:1, critical:0, unscored:1, repeated:0, reasons:{ 'JSON structure':1 } });
  assert.equal(rows[1].critical, 1);
  assert.ok(!/private|secret/.test(JSON.stringify(rows)));
});
test('a repeated request counts once, but its critical failure still counts', () => {
  const ask = content => ({ ...info, messages:[{ role:'user', content }], ...text('ok', 'OK') });
  const [row] = tally([ask('a'), ask('a'), ask('b'), { ...ask('a'), review:{ critical:true } }]);
  assert.deepEqual([row.checked, row.passed, row.critical, row.repeated], [3, 2, 1, 1]);
});
test('the same comparisons need individual checks to earn savings', () => {
  const pairs = Array.from({ length:40 }, (_, i) => ({ ...info, id:String(i),
    messages:[{ role:'user', content:'Request ' + String.fromCharCode(0x4e00 + i) }],
    current:{ text:'ok', costMicros:9 }, candidate:{ text:'OK', costMicros:1 } }));
  const rows = [{ ...tally(pairs)[0], requests:400, cost:900, candidateCost:100 }];
  assert.equal(analyze(rows).savings, 0);
  const file = require('../src/judge').checksFile(pairs);
  assert.equal(analyze(require('../src/usage').addChecks(rows, file).rows).savings, 800);
});

test('near copies of a request count once, unless the number is the point', () => {
  const { requestKey, tally } = require('../src/compare');
  const pair = (text, good = true) => ({ date: '2026-12-01', employee: 'A', team: 'T', task: 'Triage', currentModel: 'large', candidateModel: 'small',
    messages: [{ role: 'user', content: text }], current: { text: 'yes' }, candidate: good ? { text: 'yes' } : { text: '', error: 'timeout' } });
  const copies = Array.from({ length: 6 }, (_, i) => pair(`Ticket ${700 + i} of 2026-12-${10 + i}: I was charged $${i}.50 twice`, i < 5));
  const list = [...copies, pair('Reset my password'), pair('reset  my\npassword'), pair('Cancel my plan', false)];
  const [one] = tally(list), [each] = tally(list, { copies: 'each' });
  assert.deepEqual([one.checked, one.passed, one.repeated], [3, 2, 6]);
  assert.deepEqual([each.checked, each.passed, each.repeated], [8, 6, 1]);
  assert.notEqual(requestKey([{ role: 'user', content: 'Move ten items' }]), requestKey([{ role: 'user', content: 'Move two items' }]), 'words are not masked');
  const [critical] = tally([pair('Case 1'), { ...pair('Case 2'), review: { critical: true } }]);
  assert.deepEqual([critical.checked, critical.critical], [2, 1], 'a critical failure always counts');
});
