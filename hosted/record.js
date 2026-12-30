'use strict';

// Plays the demo once and saves six moments for the live page, which shows them when no demo server answers.
// Run `node hosted/record.js` after a change to the demo or to the data it returns.
const fs = require('node:fs');
const path = require('node:path');
const { createDemo } = require('./demo');

const later = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const task = 'Ticket routing';
const round = value => typeof value === 'number' && !Number.isInteger(value) ? Number(value.toFixed(4)) : value;

async function record() {
  const demo = await createDemo(), frames = [];
  const find = async () => (await demo.state()).tasks.find(item => item.task === task);
  const save = async (title, text) => frames.push({ title, text, state: JSON.parse(JSON.stringify(await demo.state(), (key, value) => round(value))) });
  const until = async ready => {
    const start = Date.now();
    while (!await ready()) {
      if (Date.now() - start > 90000) throw new Error('The demo did not reach the next step within 90 seconds');
      await demo.tick();
      await later(200);
    }
  };
  const act = async (action, name = task) => demo.act({ action, task: name });
  try {
    await until(async () => (await find()).status === 'Recommend');
    await save('Collect evidence', 'Users get the current model. Copies of their requests test the smaller model. Ticket routing has enough evidence for a switch.');
    if ((await act('promote', 'Refund records')).ok) throw new Error('The refund task must be refused. Record again');
    await save('Refuse a switch', 'Somebody tried to switch the refund task. The gateway refused, because too many answers failed.');
    if (!(await act('promote')).ok) throw new Error('The ticket task must be accepted. Record again');
    await until(async () => (await find()).route?.live.candidate.requests >= 5);
    await save('Move 10%', 'One in ten ticket requests now goes to the smaller model. The gateway watches errors and speed at each step.');
    await until(async () => { const { route } = await find(); if (!route) throw new Error('The switch ended early. Record again'); return route.state === 'complete'; });
    await save('Move everything', 'Every step was healthy, so all ticket requests moved over.');
    await act('break');
    await save('Break the smaller model', 'Every call to the smaller model now fails. The current model answers instead, so users still get answers.');
    await until(async () => !(await find()).route);
    await save('Take it back', 'The gateway noticed the failures and moved all traffic back. Ticket routing needs new checks before another switch.');
  } finally { await demo.close(); }
  return { date: new Date().toISOString().slice(0, 10), frames };
}

const text = run => '// Written by hosted/record.js. The gateway is real. The models, requests and prices are invented.\nconst InferRecorded = ' +
  JSON.stringify(run) + ';\nif (typeof module !== \'undefined\') module.exports = InferRecorded;\n';

if (require.main === module) record().then(run => {
  fs.writeFileSync(process.argv[2] ?? path.join(__dirname, '../src/live-recorded.js'), text(run));
  console.log(run.frames.map(frame => frame.title).join(', '));
}).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { record };
