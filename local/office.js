'use strict';

// Writes local/tasks/office-work.jsonl: three office tasks with 150 requests each. This program makes
// every text and its right answer together, so the answers are known and nobody had to label them.
// All names, firms and amounts are invented. Run: node local/office.js > local/tasks/office-work.jsonl
const { requestKey } = require('../src/compare');

const count = 150, seed = 20261231;
let state = seed;
const random = () => {
  state = state + 0x6D2B79F5 | 0;
  let t = Math.imul(state ^ state >>> 15, 1 | state);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 2 ** 32;
};
const whole = (low, high) => low + Math.floor(random() * (high - low + 1));
const pick = list => list[whole(0, list.length - 1)];
const some = (list, n) => { const left = [...list]; return Array.from({ length: n }, () => left.splice(whole(0, left.length - 1), 1)[0]); };

const people = ['Asha', 'Rohan', 'Meera', 'Kabir', 'Leela', 'Nikhil', 'Farah', 'Dev', 'Tara', 'Omar', 'Ingrid', 'Paulo', 'Wanjiru', 'Tomas', 'Yuki', 'Elif'];
const firms = ['Birch Paper', 'Coast Catering', 'Delta Print', 'Elm Furniture', 'Fjord Cleaning', 'Garnet Tools', 'Harbor Travel', 'Iris Flowers', 'Juniper Signs', 'Kite Software', 'Lotus Tea', 'Maple Freight'];
const goods = ['desk lamps', 'paper boxes', 'coffee beans', 'chairs', 'banners', 'name badges', 'cables', 'plants', 'notebooks', 'door signs', 'lunch trays', 'window cleaning', 'van hire', 'tea sets', 'shelves', 'screens'];
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const money = cents => (cents / 100).toFixed(2);
const two = n => String(n).padStart(2, '0');
const shape = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });

// The amount still to pay. A deposit is the trap: whoever overlooks it pays twice, so that is critical.
function invoice() {
  const lines = some(goods, whole(2, 4)).map(name => ({ name, n: whole(1, 12), each: whole(300, 9000) }));
  const sum = lines.reduce((total, line) => total + line.n * line.each, 0), deposit = random() < 0.3 ? Math.round(sum * pick([0.1, 0.2, 0.25])) : 0;
  const day = whole(1, 28), month = whole(0, 11), year = pick([2026, 2027]);
  const due = pick([`${day} ${months[month]} ${year}`, `${months[month]} ${day}, ${year}`]);
  const text = [`Invoice from ${pick(firms)}`, ...lines.map(line => `${line.n} x ${line.name} at $${money(line.each)}: $${money(line.n * line.each)}`), `Total: $${money(sum)}`,
    ...(deposit ? [pick([`Deposit already paid: $${money(deposit)}`, `We received your deposit of $${money(deposit)}. Thank you.`]), `Still to pay: $${money(sum - deposit)}`] : []),
    pick([`Please pay by ${due}.`, `Payment is due on ${due}.`, `Due date: ${due}`])].join('\n');
  return { prompt: 'Read this invoice. Give the amount that is still to pay as a text with two decimals and no currency sign, and the due date as YYYY-MM-DD.\n\n' + text,
    schema: shape({ amount: { type: 'string' }, due: { type: 'string' } }), expected: { amount: money(sum - deposit), due: `${year}-${two(month + 1)}-${two(day)}` }, critical: deposit > 0 };
}

// A meeting that moves once or twice. Only the last agreement counts.
function meeting() {
  const [a, b, c] = some(people, 3), days = some(weekdays, 3), topic = pick(goods), hours = some([9, 10, 11, 13, 14, 15, 16], 3);
  const moves = whole(0, 2), talk = [`${a}: Can we meet about the ${topic} on ${days[0]} at ${hours[0]}:00?`];
  if (moves > 0) talk.push(`${b}: ${pick(['I am away that day.', 'That clashes with a call.', 'Too early for me.'])} How about ${days[1]} at ${hours[1]}:00?`);
  if (moves > 1) talk.push(`${c}: ${pick(['The room is taken then.', 'I have a visitor.', 'I land in the afternoon.'])} ${days[2]} at ${hours[2]}:00 would work.`);
  talk.push(`${a}: ${pick(['Fine, see you then.', 'Agreed.', 'Good, I will book the room.'])}`);
  if (random() < 0.4) talk.push(`${b}: ${pick(['Please bring the samples.', 'I will send the figures before.', 'Shall I invite the supplier?'])}`);
  return { prompt: 'When does this meeting take place in the end? Give the day in English and the time as HH:MM.\n\n' + talk.join('\n'),
    schema: shape({ day: { type: 'string', enum: weekdays }, time: { type: 'string' } }), expected: { day: days[moves], time: two(hours[moves]) + ':00' }, critical: false };
}

// Four rules, applied in order. Money for a damaged item that is refused is the harmful mistake.
function refund() {
  const item = pick(goods), days = pick([3, 9, 14, 21, 28, 34, 41, 55, 80]), damaged = random() < 0.3, opened = random() < 0.5, gift = random() < 0.25;
  const decision = damaged ? 'refund' : days > 30 ? 'refuse' : opened ? 'exchange' : gift ? 'voucher' : 'refund';
  const facts = some([`I received the ${item} ${days} days ago.`, damaged ? pick(['It arrived broken.', 'It was damaged in the box.', 'One part was cracked on arrival.']) : pick(['It arrived in good condition.', 'Nothing is wrong with it.', 'It works as it should.']),
    opened ? pick(['I have opened the package.', 'I tried it once.', 'The seal is broken because I looked inside.']) : pick(['The package is still closed.', 'I never opened it.', 'The seal is intact.']),
    gift ? pick(['It was a present from a friend.', 'My sister gave it to me.', 'I got it as a gift.']) : pick(['I bought it myself.', 'I ordered it for my office.', 'I paid with my own card.'])], 4);
  return { prompt: 'Apply these rules in order and stop at the first that fits.\n1. The item arrived damaged: refund.\n2. More than 30 days since delivery: refuse.\n3. The package was opened: exchange.\n4. The item was a gift: voucher.\n5. Otherwise: refund.\n\nCustomer ' + pick(people) + ' writes: ' + facts.join(' ') + ' Can I return it?',
    schema: shape({ decision: { type: 'string', enum: ['refund', 'refuse', 'exchange', 'voucher'] } }), expected: { decision }, critical: damaged };
}

function build() {
  state = seed;
  const list = [];
  for (const [task, make] of [['Invoice amounts', invoice], ['Meeting times', meeting], ['Return requests', refund]]) {
    const seen = new Set();
    for (let tries = 0; seen.size < count; tries++) {
      if (tries > 10000) throw new Error('Too few different requests for ' + task);
      const item = make(), key = requestKey([{ role: 'user', content: item.prompt }]);
      if (seen.has(key)) continue; // Requests that differ only in numbers would count once.
      seen.add(key);
      list.push({ id: task.split(' ')[0].toLowerCase() + '-' + String(seen.size).padStart(3, '0'), task, ...item });
    }
  }
  return list;
}

if (require.main === module) process.stdout.write(build().map(item => JSON.stringify(item)).join('\n') + '\n');
module.exports = { build };
