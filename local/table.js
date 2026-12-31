'use strict';

// Turns a saved study into the table that the page First decision opens: the request, the known right
// answer in place of today's answer, and the answer of the small model.
// Run: node local/table.js --result local/results/office-2026-12-31.json --task "Return requests" --model granite4:micro > table.csv
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { build } = require('./office');

function table(result, task, model) {
  const run = result.results.find(one => one.model === model);
  if (!run) throw new Error('No model ' + model + '. The file has ' + result.results.map(one => one.model).join(', '));
  const given = new Map(run.answers.map(answer => [answer.id, answer.text])), items = build().filter(item => item.task === task && given.has(item.id));
  if (!items.length) throw new Error('No answers for the task ' + task);
  const cell = value => '"' + value.replaceAll('"', '""') + '"';
  return 'request,current_answer,smaller_answer\n' + items.map(item => [item.prompt, JSON.stringify(item.expected), given.get(item.id)].map(cell).join(',')).join('\n') + '\n';
}

if (require.main === module) {
  const string = { type: 'string' }, { values } = parseArgs({ options: { result: string, task: string, model: string } });
  try { process.stdout.write(table(JSON.parse(fs.readFileSync(values.result, 'utf8')), values.task, values.model)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { table };
