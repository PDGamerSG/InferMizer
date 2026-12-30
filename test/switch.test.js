const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, judge, describe, example, rough, money, view } = require('../src/switch');
const { defaults } = require('../src/rollout');

const at = { step: 0, verdict: 'Recommend', drift: 'Steady' };
const small = (requests, errors, p95 = '') => ({ 'candidate.requests': requests, 'candidate.errors': errors, 'candidate.p95': p95 });
const large = (requests, errors, p95 = '') => ({ 'current.requests': requests, 'current.errors': errors, 'current.p95': p95 });

test('reads typed numbers and keeps empty apart from zero', () => {
  for (const [text, value] of [['1200', 1200], [' 1,200 ', 1200], ['1 200', 1200], ['12,345,678', 12345678], ['0', 0], ['', null], ['  ', null]]) {
    assert.equal(parse(text, 'requests').value, value, text);
  }
  assert.equal(parse('900.5 ms', 'p95').value, 900.5);
});
test('explains numbers that cannot be used', () => {
  for (const [text, field, message] of [
    ['-3', 'requests', /0 or more/], ['12.5', 'requests', /whole number/], ['1,5', 'p95', /milliseconds/],
    ['many', 'errors', /digits/], ['1e3', 'requests', /digits/], ['99999999999999999999', 'requests', /too large/], ['0', 'p95', /above 0/]
  ]) assert.match(parse(text, field).problem, message, text);
});
test('puts a problem on its own field', () => {
  const { problems, advice } = judge({ ...small('50', '51'), ...large('x', '1') }, at);
  assert.deepEqual(Object.keys(problems), ['candidate.errors', 'current.requests']);
  assert.match(problems['candidate.errors'], /More errors than requests. Use 50 or fewer/);
  assert.equal(advice, undefined);
});
test('asks for missing numbers instead of assuming zero', () => {
  assert.match(judge({}, at).ask, /Enter the requests and errors/);
  assert.match(judge(small('60', ''), at).ask, /errors of the smaller model. Enter 0/);
  assert.match(judge(large('60', '1'), at).ask, /requests of the smaller model/);
  assert.match(judge({ ...small('60', '1'), ...large('', '', '900') }, at).ask, /requests of the current model/);
});
test('passes the step, verdict and drift to the guard', () => {
  assert.equal(judge(small('60', '0'), at).advice.action, 'advance');
  assert.equal(judge(small('60', '0'), { ...at, step: 3 }).advice.action, 'complete');
  assert.equal(judge(small('60', '0'), { ...at, drift: 'Worse' }).advice.action, 'advance');
  assert.equal(judge(small('60', '30'), at).advice.share, 0);
});
test('says when response times were not compared', () => {
  assert.match(judge(small('60', '0', '900'), at).gap, /fewer than 50 requests/);
  assert.match(judge({ ...small('60', '0', '900'), ...large('540', '5') }, at).gap, /Add p95/);
  assert.equal(judge({ ...small('60', '0', '900'), ...large('540', '5', '1100') }, at).gap, '');
  assert.equal(judge(small('10', '0'), at).gap, '', 'only matters when the advice is to go on');
});
test('gives each action its own words', () => {
  const words = [['advance', 0.25], ['hold', 0.1], ['roll back', 0], ['complete', 1]].map(([action, share]) => describe({ action, share }));
  for (const key of ['badge', 'tone', 'title', 'next']) assert.equal(new Set(words.map(word => word[key])).size, 4, key);
  assert.match(words[0].title, /25%/);
});
test('the example fits every step and shows a healthy one', () => {
  defaults.steps.forEach((share, step) => {
    const values = example(share), requests = Number(values['candidate.requests']);
    assert.equal(requests / (requests + Number(values['current.requests'] || 0)), share);
    assert.equal(judge(values, { ...at, step }).advice.action, share === 1 ? 'complete' : 'advance');
  });
});
test('small daily figures never read as zero', () => {
  assert.deepEqual([1234.4, 14.7, 4.57, 3, 0.02].map(rough), ['1,234', '15', '4.6', '3', 'Under 0.1']);
  assert.deepEqual([195554, 3000].map(money), ['$0.20', 'Under $0.01']);
});
test('a workload without a recommendation has no view', () => {
  assert.equal(view({ item: { status: 'Below quality target' }, days: 30, drift: 'Steady' }), null);
});
