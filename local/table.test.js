'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { table } = require('./table');
const start = require('../src/start');
const usage = require('../src/usage');

const results = path.join(__dirname, 'results'), study = JSON.parse(fs.readFileSync(path.join(results, 'office-2026-12-31.json'), 'utf8'));

test('the published table comes from the saved study and opens in First decision', () => {
  const text = table(study, 'Return requests', 'granite4:micro');
  assert.equal(text, fs.readFileSync(path.join(results, 'first-decision-returns.csv'), 'utf8'));
  const [item] = start.tasks(usage.parse(start.typed({ task: 'Return requests', current: 'Known answers', candidate: 'granite4:micro', requests: 1000, cost: 0.5193, candidateCost: 0.0272 }, '2026-12-31')));
  const { settled, left } = start.progress(start.answers(text, item, '2026-12-31'), []);
  assert.equal(start.answers(text, item, '2026-12-31').length, 150);
  assert.equal(left, 45);
  assert.ok(settled > 0);
  assert.throws(() => table(study, 'Return requests', 'other'), /No model other.*granite4:micro/);
});
