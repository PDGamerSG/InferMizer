'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { study, twoSteps } = require('./monitor');

test('reading more at the first doubt finds a fall sooner and sends a good model back less often', () => {
  const steady = twoSteps({ rate: () => 0.95, runs: 600 }), fall = twoSteps({ rate: () => 0.85, runs: 600 }), few = twoSteps({ rate: () => 0.85, perWeek: 10, runs: 600 });
  assert.ok(steady.two.all < 0.07 && steady.page.all > 0.12, JSON.stringify(steady));
  assert.ok(steady.extra < 3, steady.extra);
  assert.ok(fall.two.middle <= 2 && fall.page.middle >= 3 && fall.two.four > 0.9, JSON.stringify(fall));
  assert.ok(few.two.middle <= 3 && few.page.middle >= 8, JSON.stringify(few));
});
test('the rule of the gateway today is fast and often wrong about a steady model', () => {
  const steady = study({ runs: 400, weeks: 4, names: ['today', 'sum 3'] });
  assert.ok(steady.today.four > 0.4 && steady['sum 3'].four < 0.09, JSON.stringify(steady));
});
