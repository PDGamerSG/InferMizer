'use strict';

// One invented story from the invoice to the way back. The files work on the page start.html, for a demo or a test.
// Run: node evaluation/story.js --out FOLDER [--today 2026-12-31]
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');

const items = ['blue kettle', 'tea tray', 'glass teapot', 'milk jug', 'bread bin', 'spice rack', 'egg timer', 'oven glove', 'salad bowl', 'cake stand', 'butter dish', 'soup ladle', 'coffee grinder', 'fruit basket', 'pepper mill', 'cutting board', 'wine cooler', 'toast rack'];
const problems = ['arrived with a crack', 'never arrived', 'came in the wrong colour', 'was sent twice', 'has a loose handle', 'smells of paint', 'does not fit my shelf', 'stopped working after a day', 'is smaller than in the picture', 'came without its lid'];
const names = ['Asha', 'Rohan', 'Meera', 'Kabir', 'Leela', 'Nikhil', 'Farah', 'Dev', 'Tara', 'Omar'];
const add = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const cell = value => '"' + value.replaceAll('"', '""') + '"';

// The smaller model forgets the amount in the rows named in `bad`.
function table(from, count, bad, date) {
  const rows = Array.from({ length: count }, (_, i) => {
    const n = from + i, item = items[n % items.length], problem = problems[Math.floor(n / items.length)], name = names[(n * 7) % names.length], amount = '$' + (12 + n % 40);
    return [`Hi, the ${item} from my last order ${problem}. It cost ${amount}. Can I get my money back? ${name}`,
      `Hi ${name},\n\nWe are sorry about the ${item}. We sent ${amount} back to your card today. You will see it within five days.`,
      bad.includes(i) ? `Hello ${name}, your refund for the ${item} is on its way.` : `Hello ${name}, we are sorry. Your ${amount} for the ${item} is on its way and arrives within five days.`, date];
  });
  return 'request,current_answer,smaller_answer,date\n' + rows.map(row => row.map(cell).join(',')).join('\n') + '\n';
}

/** All files and numbers of the story. The switch was 28 days before `today`. */
function story(today) {
  const switched = add(today, -28), week = (n, bad) => table(70 + (n - 1) * 25, 25, bad, add(switched, n * 7 - 2));
  return { switched, costs: { task: 'Refund replies', current: 'Large', candidate: 'Small', requests: '1400', cost: '84', candidateCost: '7' },
    invoice: ['INVENTED INVOICE. Kettle & Co does not exist.', '', 'Large model: 1,400 requests for refund replies, 5.6 million tokens in and out: $84.00', 'The same tokens at the list price of the small model: $7.00', ''].join('\n'),
    first: table(0, 70, [31], add(switched, -1)), weeks: [week(1, [4]), week(2, [18]), week(3, [2, 9, 15, 20]), week(4, [0, 3, 7, 11, 16, 22])] };
}

if (require.main === module) {
  const string = { type: 'string' }, { values } = parseArgs({ options: { out: string, today: string } }), now = new Date();
  if (!values.out) { console.error('Give a folder with --out'); process.exit(1); }
  const files = story(values.today ?? new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10));
  fs.mkdirSync(values.out, { recursive: true });
  const write = (name, text) => fs.writeFileSync(path.join(values.out, name), text);
  write('invoice.txt', files.invoice);
  write('answers-before.csv', files.first);
  files.weeks.forEach((text, i) => write('week-' + (i + 1) + '.csv', text));
  console.log('Wrote an invented invoice, the first answers and four weeks to ' + values.out + '. Day of the switch: ' + files.switched);
}
module.exports = { story };
