'use strict';

const fs = require('node:fs');
const path = require('node:path');

function writeFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

function readFile(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
  try { return JSON.parse(text); } catch { throw new Error('Damaged file: ' + file + '. Move it away to start again'); }
}

/**
 * Spend cap for shadow calls per UTC day, in USD micros. The highest likely cost is set
 * aside and saved before each call, so calls running together cannot pass the cap and a
 * crash cannot forget money already spent.
 */
function budget(file, cap, now = () => new Date()) {
  const today = () => now().toISOString().slice(0, 10);
  const saved = readFile(file, { day: '', spent: 0 });
  if (typeof saved.day !== 'string' || !Number.isSafeInteger(saved.spent) || saved.spent < 0) throw new Error('Damaged file: ' + file);
  let { day, spent } = saved, held = 0;
  const roll = () => { if (day !== today()) { day = today(); spent = 0; held = 0; } };
  const save = () => writeFile(file, { day, spent: spent + held });
  return {
    reserve(amount) {
      roll();
      if (spent + held + amount > cap) return null;
      held += amount;
      save();
      return { day, amount };
    },
    // `actual` is null when the cost is unknown. The whole reserved amount then counts as spent.
    settle(ticket, actual) {
      roll();
      if (ticket.day !== day) return;
      held -= ticket.amount;
      spent += actual ?? ticket.amount;
      save();
    },
    status() { roll(); return { day, spentMicros: spent, reservedMicros: held, capMicros: cap }; }
  };
}

module.exports = { budget, readFile, writeFile };
