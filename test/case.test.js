const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const real = require('../src/case');
const { parse, header } = require('../src/usage');
const { analyze } = require('../src/engine');

const text = name => readFileSync(join(__dirname, '..', name), 'utf8');

test('the evidence opens in the workspace and is rejected there', () => {
  const [item] = analyze(parse(real.csv(header))).workloads;
  assert.deepEqual([item.checked, item.passed, item.critical, item.status, item.savings], [48, 44, 2, 'Critical failure', 0]);
});
test('every mistake is a ticket of the test file, with its right answer', () => {
  const tickets = new Map(text('local/tasks/ticket-routing.jsonl').trim().split('\n').map(line => JSON.parse(line)).map(item => [item.id, item]));
  assert.equal(tickets.size, real.run.tickets);
  assert.equal(real.mistakes.length, real.run.tickets - real.run.passed);
  for (const { id, ticket, right, given, critical } of real.mistakes) {
    const item = tickets.get(id);
    assert.ok(item.prompt.endsWith('Ticket: ' + ticket), id);
    assert.deepEqual([item.expected.queue, Boolean(item.critical)], [right, critical]);
    assert.ok(item.schema.properties.queue.enum.includes(given) && given !== right);
  }
});
test('the page states the same numbers and both critical mistakes', () => {
  const html = text('index.html'), cheaper = Math.round((1 - real.candidateCost / real.cost) * 100);
  assert.ok(html.includes(cheaper + '% cheaper, and rejected'));
  const hero = html.slice(html.indexOf('hero-result'), html.indexOf('hero-note'));
  assert.ok(hero.includes(real.run.tickets + ' support tickets for ' + cheaper + '% less') && hero.includes(real.run.passed + ' of ' + real.run.tickets + ' right'));
  assert.equal(real.mistakes.filter(item => item.critical).length, 2, 'the first screen says two');
  assert.ok(html.includes(real.run.passed + ' of ' + real.run.tickets));
  for (const { ticket, right, given } of real.mistakes.filter(item => item.critical)) {
    assert.ok(html.includes(ticket));
    assert.match(html, new RegExp('Right queue</dt><dd>' + right + '</dd></div>\\s*<div><dt>The model chose</dt><dd class="wrong">' + given, 'i'));
  }
  assert.ok(html.includes('$' + (real.cost / real.run.tickets / 1000).toFixed(2)) && html.includes('$' + (real.run.localPerThousand / 1e6).toFixed(3)));
});
