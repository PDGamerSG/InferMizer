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
  assert.match(seen[2], /6 of the 75 answers since the switch were bad\. Your goal allows 10 of 100.*less certain/);
  assert.match(seen[3], /Go back to Large.*12 of the newest 100 answers were bad, and your goal allows 10/);
  assert.match(raw('next').text, /You switched on .*Step 5/);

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
