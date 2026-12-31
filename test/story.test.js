'use strict';

// The whole invented story on the page, as a user walks it: invoice, first decision, yes, four weeks, a fall, the way back.
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./start-page');
const { story } = require('../evaluation/story');

const find = (node, name) => node?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child, name)), undefined);
const add = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

test('from an invoice to a yes, four weeks of reading, a fall and the way back', async () => {
  const today = '2026-12-31', { costs, first, weeks, switched } = story(today), walk = page({ today: add(switched, -1) });
  const { raw, enter, open, choose, saved, setToday } = walk;
  // The reader only looks at the text. An answer without the amount is worse than one with it.
  const read = () => {
    for (let n = 0; !raw('read').hidden && n < 200; n++) {
      const [a, b] = ['a', 'b'].map(side => /\$\d/.test(raw(side).textContent));
      assert.doesNotMatch(raw('watchText').text + raw('soFar').text, /Large|Small|bad/, 'nothing names a winner while somebody reads');
      choose(a === b ? 'same' : a ? 'a' : 'b');
    }
    raw('stop').events.click();
  };
  await enter(costs);
  await open('answers', first);
  read();
  assert.match(raw('decision').text, /Switch to Small, step by step.*69 of 70/);
  assert.equal(raw('switch').hidden, false);
  assert.equal(raw('watch').hidden, true);
  find(raw('next'), 'Download one page to sign').events.click();
  assert.match(saved.at(-1), /Yes, in small steps/);
  assert.match(saved.at(-1), /70 answers, added on/);
  assert.match(saved.at(-1), /Not good<\/th><td>1: 1 rejected/);

  raw('switched').value = '2027-02-01';
  await raw('switch').events.submit({ preventDefault() {} });
  assert.match(raw('switchProblem').textContent, /not later than today/);
  setToday(switched);
  raw('switched').value = switched;
  await raw('switch').events.submit({ preventDefault() {} });
  assert.match(raw('watchText').text, /Read 25 more answers by/);

  const seen = [];
  let current = walk;
  for (const [i, table] of weeks.entries()) {
    // Each week the user opens the saved work again, on another day.
    current.raw('save').events.click();
    setToday(add(switched, (i + 1) * 7 - 1));
    await open('answers', table);
    assert.match(raw('watchText').text, /Hidden while you read/, 'week ' + (i + 1));
    read();
    seen.push(raw('watchText').text);
  }
  assert.match(seen[0], /1 of the 25 answers since the switch was bad/);
  assert.match(seen[1], /2 of the 50 answers since the switch were bad/);
  assert.match(seen[2], /Read 25 more answers now.*4 of the newest 25 answers were bad\. That can be chance or a fall/);
  assert.match(seen[3], /Go back to Large.*10 of the newest 50 answers were bad\. That is too many/);
  assert.match(raw('next').text, /You switched on .*step 5/);

  current.raw('save').events.click();
  const back = page({ today });
  await back.open('saved', saved.at(-1));
  assert.match(back.raw('watchText').text, /Go back to Large/, 'the saved work remembers the switch');
  // More good answers do not take the warning away. Only a person who has moved the requests back does.
  const good = 'request,current_answer,smaller_answer\n' + Array.from({ length: 145 }, (_, i) => `Another ${'abcdefghij'[i % 10]}${'klmnopqrst'[Math.floor(i / 10) % 10]}${'uv'[Math.floor(i / 100)]} question,It is $5,Yes it is $5`).join('\n');
  await back.open('answers', good);
  assert.match(back.raw('watchText').text, /Go back to Large/, 'also while somebody reads');
  for (let n = 0; !back.raw('read').hidden && n < 200; n++) back.choose('same');
  back.raw('stop').events.click();
  assert.match(back.raw('watchText').text, /Go back to Large/);
  find(back.raw('next'), 'Download one page to sign').events.click();
  assert.match(back.saved.at(-1), /Go back to the current model/);
  back.raw('returned').events.click();
  assert.equal(back.raw('watch').hidden, true);
});

test('the files of the story say that they are invented', () => {
  assert.match(story('2026-12-31').invoice, /^INVENTED/);
});

test('the page: a cost above today, a date before the switch, and step 4 after a switch', async () => {
  const today = '2026-12-31', { costs, first, weeks } = story(today), read = at => { for (let n = 0; !at.raw('read').hidden && n < 300; n++) { const [a, b] = ['a', 'b'].map(side => /\$\d/.test(at.raw(side).textContent)); at.choose(a === b ? 'same' : a ? 'a' : 'b'); } at.raw('stop').events.click(); };
  const begin = async () => { const at = page({ today }); await at.enter(costs); await at.open('answers', first); read(at); at.raw('switched').value = '2026-12-03'; await at.raw('switch').events.submit({ preventDefault() {} }); return at; };
  const at = await begin();
  assert.match(at.raw('decision').text, /^The switch may go on/);
  await at.enter({ ...costs, candidateCost: '90' });
  assert.match(at.raw('watchText').text, /Go back to Large, or correct the costs/);
  assert.match(at.raw('decision').text, /^Go back to Large, or correct the costs/);
  assert.equal(at.raw('returned').hidden, false);
  // A typing error in the cost leaves no mark behind.
  await at.enter(costs);
  assert.match(at.raw('decision').text, /^The switch may go on/);
  // The same bad answers weigh the same with an old date, with today's date and without one.
  const bad = Array.from({ length: 4 }, (_, i) => weeks[i]).map(text => { let n = 0; return text.replace(/Your \$\d+ for/g, m => n++ < 7 ? 'Your refund for' : m); }), said = [];
  for (const date of ['2026-11-01', today, '']) {
    const one = await begin();
    for (const text of bad) { await one.open('answers', text.replaceAll(/\d{4}-\d\d-\d\d/g, date)); read(one); }
    said.push(one.raw('watchText').text.replace(/Found on.*/, ''));
    assert.match(one.raw('decision').text, /^Go back to Large/);
    assert.doesNotMatch(one.raw('decision').text, /Keep Large for now/);
  }
  assert.match(said[0], /Go back to Large/);
  assert.equal(new Set(said).size, 1, said.join('\n'));
});

test('the page: unread answers of the old table, a cost typed wrong, a missing version and the checklist', async () => {
  const today = '2026-12-31', { costs, first, weeks } = story(today), amount = at => ['a', 'b'].map(side => /\$\d/.test(at.raw(side).textContent));
  const read = (at, max = 300) => { for (let n = 0; !at.raw('read').hidden && n < max; n++) { const [a, b] = amount(at); at.choose(a === b ? 'same' : a ? 'a' : 'b'); } at.raw('stop').events.click(); };
  const begin = async (table, max, format) => { const at = page({ today }); await at.enter(costs); await at.open('answers', table); read(at, max); assert.match(at.raw('decision').text, /Switch to Small/, format); at.raw('switched').value = '2026-12-03'; await at.raw('switch').events.submit({ preventDefault() {} }); return at; };
  // Sixty of seventy are read, all good. The other ten are bad and are read after the switch.
  const good = first.replace(/Hello (\w+), your refund for the/g, 'Hello $1, your $20 refund for the'), early = await begin(good, 60);
  early.raw('more').events.click();
  for (let n = 0; n < 9; n++) { const [a] = ['a', 'b'].map(side => /We sent/.test(early.raw(side).textContent)); early.choose(a ? 'a' : 'b'); }
  early.raw('stop').events.click();
  assert.match(early.raw('watchText').text, /Look closer|Go back/);
  assert.match(early.raw('watchText').text, /9 of the newest/);
  // The work can be saved and opened again with the same answer.
  early.raw('save').events.click();
  const again = page({ today });
  await again.open('saved', early.saved.at(-1));
  assert.equal(again.raw('watchText').text, early.raw('watchText').text);

  const at = await begin(first);
  assert.match(at.raw('next').text, /Switch without the gateway: a checklist/, 'the later items are still needed');
  await at.enter({ ...costs, candidateCost: '83.5' });
  assert.match(at.raw('watchText').text, /Go back to Large, or correct the costs/);
  await at.enter(costs);
  assert.doesNotMatch(at.raw('watchText').text, /Go back/);

  // Approved as v1. Later answers name no version.
  const lines = (table, version, from) => table.trim().split('\n').slice(1).map((line, i) => { const [request, current, smaller] = JSON.parse('[' + line.replaceAll('\n', '\\n') + ']'); return { id: from + i, date: today, employee: 'Team', team: 'Team', task: costs.task, currentModel: 'Large', candidateModel: 'Small', messages: [{ role: 'user', content: request }], current: { text: current, costMicros: 60000 }, candidate: { text: smaller, costMicros: 5000, ...(version && { version }) } }; });
  const flat = table => table.replace(/\n\n/g, ' '), pairs = (...parts) => parts.flat().map(pair => JSON.stringify(pair)).join('\n');
  const one = lines(flat(first), 'v1', 'one'), next = lines(flat(weeks[0]).replace(/your refund for/g, 'your $20 for'), undefined, 'two');
  for (const same of [true, false]) {
    const open = await begin(pairs(one), 300, 'v1');
    await open.open('answers', pairs(one, next));
    read(open);
    assert.equal(open.raw('version').hidden, false);
    assert.match(open.raw('watchText').text, /Answer the question in step 3 first/);
    assert.doesNotMatch(open.raw('watchText').text, /were bad/);
    // The page to sign says the same as the screen.
    find(open.raw('next'), 'Download one page to sign').events.click();
    assert.match(open.saved.at(-1), /One question is open: is it still the same version\?/);
    assert.doesNotMatch(open.saved.at(-1), /Go back to the current model|were worse than today/);
    open.raw(same ? 'sameVersion' : 'otherVersion').events.click();
    if (same) assert.match(open.raw('watchText').text, /0 of the 25 answers since the switch were bad/);
    else assert.match(open.raw('watchText').text, /Go back to Large.*an unknown version.*approval was for version v1/);
  }
});

test('the page: unread answers keep the week open, and an old doubt says that nobody has read', async () => {
  const today = '2026-12-31', { costs, first, weeks } = story(today), at = page({ today: '2026-12-03' });
  const read = (max = 300) => { for (let n = 0; !at.raw('read').hidden && n < max; n++) { const [a, b] = ['a', 'b'].map(side => /\$\d/.test(at.raw(side).textContent)); at.choose(a === b ? 'same' : a ? 'a' : 'b'); } at.raw('stop').events.click(); };
  await at.enter(costs);
  await at.open('answers', first);
  read();
  at.raw('switched').value = '2026-12-03';
  await at.raw('switch').events.submit({ preventDefault() {} });
  at.setToday('2026-12-04');
  const plain = text => text.replaceAll(/\d{4}-\d\d-\d\d/g, '2026-12-04');
  // 28 answers, and the reader stops with three unread.
  await at.open('answers', plain(weeks[0]).trimEnd() + '\n' + plain(weeks[1]).split(/\n(?="Hi)/).slice(1, 4).join('\n') + '\n');
  read(25);
  assert.match(at.raw('watchText').text, /^3 opened answers are still unread/);
  assert.doesNotMatch(at.raw('watchText').text, /Read for this week/);
  at.raw('more').events.click();
  read();
  assert.match(at.raw('watchText').text, /^Read for this week/);
  // A doubt, and nobody reads on.
  await at.open('answers', plain(weeks[2]).replace(/Your \$\d+ for/, 'Your refund for'));
  read();
  assert.match(at.raw('watchText').text, /^Read 25 more answers now/);
  find(at.raw('next'), 'Download one page to sign').events.click();
  assert.match(at.saved.at(-1), /More answers must be read now.*within a week\. If nobody can do that, the requests go back/s);
  at.raw('save').events.click();
  const later = page({ today: '2026-12-11' });
  await later.open('saved', at.saved.at(-1));
  assert.match(later.raw('watchText').text, /^Since 2026-12-04 nobody has read the 25 answers asked for/);
  assert.match(later.raw('decision').text, /^Since 2026-12-04 nobody has read/);
  assert.match(later.raw('watchText').text, /If nobody can read now, go back to Large/);
  find(later.raw('next'), 'Download one page to sign').events.click();
  assert.match(later.saved.at(-1), /Nobody has read the answers that were asked for since 4 December 2026/);
  assert.doesNotMatch(later.saved.at(-1), /The switch may go on|You allow it to go on/);
});
