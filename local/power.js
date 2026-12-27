'use strict';

const { execFile } = require('node:child_process');

const run = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (error, output) => error ? reject(error) : resolve(output));
});

// Whole-computer power on a Mac laptop, without administrator rights. macOS adds one reading in
// milliwatts about every second, but publishes the total only once a minute.
function parseMac(text) {
  const total = /"AccumulatedSystemLoad"\s*=\s*(\d+)/.exec(text), count = /"SystemLoadAccumulatorCount"\s*=\s*(\d+)/.exec(text);
  return total && count && Number(count[1]) > 0 ? { total: Number(total[1]) / 1000, count: Number(count[1]) } : null;
}

// Graphics card power only. The rest of the computer is not included.
function parseNvidia(text) {
  const values = text.trim().split('\n').map(Number);
  const watts = values.reduce((sum, value) => sum + value, 0);
  return watts > 0 && Number.isFinite(watts) ? watts : null;
}

const sources = [
  { name: 'whole computer', platform: 'darwin', command: 'ioreg', args: ['-rn', 'AppleSmartBattery'], parse: parseMac, counter: true },
  { name: 'graphics card only', command: 'nvidia-smi', args: ['--query-gpu=power.draw', '--format=csv,noheader,nounits'], parse: parseNvidia, counter: false }
];

async function findSource(execute = run, platform = process.platform) {
  for (const { name, counter, parse, command, args, platform: only } of sources) {
    if (only && only !== platform) continue;
    const read = async () => { try { return parse(await execute(command, args)); } catch { return null; } };
    if (await read() !== null) return { name, counter, read };
  }
  return null;
}

/**
 * Average power while `work` runs again and again. A counter is read from one update to
 * another, two updates later, so every reading in the average was taken during the work.
 * Returns null if the source stops answering or does not update in time.
 */
async function underLoad(source, work, { now = () => performance.now(), seconds = 20, updates = 2, limit = 300 } = {}) {
  const began = now(), elapsed = () => (now() - began) / 1000;
  if (!source.counter) {
    const values = [];
    while (elapsed() < seconds) {
      const [watts] = await Promise.all([source.read(), work()]);
      if (watts !== null) values.push(watts);
    }
    return values.length ? { watts: values.reduce((sum, value) => sum + value, 0) / values.length, readings: values.length } : null;
  }
  let last = await source.read(), first, seen = 0;
  while (last && elapsed() < limit) {
    await work();
    const value = await source.read();
    if (!value || value.count < last.count) return null; // A restart of the counter makes the difference useless.
    if (value.count === last.count) continue;
    last = value;
    if (!first) first = value;
    else if (++seen === updates) return { watts: (last.total - first.total) / (last.count - first.count), readings: last.count - first.count };
  }
  return null;
}

module.exports = { parseMac, parseNvidia, findSource, underLoad };
