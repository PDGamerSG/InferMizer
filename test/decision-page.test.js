'use strict';

// The page for the responsible person. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { page } = require('../src/decision-page');
const { decide, policy } = require('../src/engine');
const { explain } = require('../src/explain');
const { usd } = require('../src/ui');

function make({ checked = 60, bad = [], equal = 20, broken = 0, critical = 0, ...more } = {}) {
  const row = { task: 'Refund replies', current: 'Large', candidate: 'Small', cost: 40e6, candidateCost: 5e6, requests: 2000, checked, passed: checked - bad.length - broken, critical };
  const item = { ...row, ...decide(row, policy) };
  return page({ item, words: explain(item, policy), read: checked - equal - broken, equal, broken, bad, dates: ['2026-12-03', '2026-12-01'], today: '2026-12-31', ...more }, usd);
}
const text = html => html.replace(/<style>.*?<\/style>/s, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const wrong = (n, serious = false) => Array.from({ length: n }, (_, i) => ({ serious: serious && !i, request: 'Refund ' + i, current: 'Yes', candidate: 'No' }));

test('yes, no and not yet each say what a signature means', () => {
  assert.match(text(make()), /Yes, in small steps.*What a signature means You allow the smaller model to take over this task in small steps\. Everything goes back to the current model after one serious mistake, or if more than 10 of the newest 100.*Share of requests to move first/);
  assert.match(text(make()), /Serious mistakes 0\./);
  const no = text(make({ bad: wrong(1, true), critical: 1 }));
  assert.match(no, /> ?|No The smaller model made 1 serious mistake/);
  assert.match(no, /You keep the current model for this task/);
  assert.doesNotMatch(no, /could be up to|You allow/);
  const wait = text(make({ checked: 30, equal: 10, shortest: 10 }));
  assert.match(wait, /Not yet 0 of 30 answers were worse than today.*could be up to 1[0-9] of 100.*At best 10 more good answers are enough/);
});

test('a no for another reason than quality gives that reason', () => {
  const row = { task: 'T', current: 'Large', candidate: 'Small', cost: 5e6, candidateCost: 9e6, requests: 100, checked: 60, passed: 60, critical: 0 }, item = { ...row, ...decide(row, policy) }, words = explain(item, policy);
  const found = text(page({ item, words, read: 40, equal: 20, bad: [], dates: ['2026-12-01'], today: '2026-12-31' }, usd));
  assert.ok(found.includes(words.reason.replace(/\s+/g, ' ')), words.reason);
  assert.doesNotMatch(found, /could be up to/);
});

test('the counts add up', () => {
  const found = text(make({ checked: 60, equal: 20, broken: 2, bad: wrong(3) }));
  assert.match(found, /Same requests to both 60, added from 1 December 2026 to 3 December 2026/);
  assert.match(found, /Good 55: 20 the same from both models, 35 read by a person/);
  assert.match(found, /Not good 5: 3 read by a person and rejected, 2 without an answer/);
});

test('private text cannot break the page, and it stands alone', () => {
  const html = make({ bad: [{ serious: false, request: '<img src=x onerror=alert(1)>', current: '"a" & b', candidate: "</blockquote><script>x</script>" }] });
  assert.doesNotMatch(html, /<img|<script|https?:|<link|src=x[^&]*>(?!&)/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Share this page only with people who may read them/);
});

test('an instruction that every request repeats is shown once', () => {
  const rule = 'Apply these rules in order.\n1. The item arrived damaged: refund.\n2. More than 30 days since delivery: refuse.\n\n';
  const html = make({ bad: ['one', 'two', 'three'].map(name => ({ serious: false, request: rule + 'Message ' + name, current: 'refund', candidate: 'refuse' })) });
  assert.equal(html.split('arrived damaged').length, 2);
  for (const name of ['one', 'two', 'three']) assert.ok(html.includes('Message ' + name));
});

test('it shows at most five cases and says how many there are', () => {
  const html = make({ checked: 100, equal: 20, bad: wrong(30) });
  assert.equal(html.split('class="case"').length - 1, 5);
  assert.match(html, /Rejected answers: 5 of 30/);
});
