'use strict';

const { randomUUID } = require('node:crypto');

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
 * Add JSON lines to a file. A crash or a full disk can leave half a line at the end. It is
 * removed first, or the next entry would be joined to it and lost as well.
 */
function journal(file, existing = false, needsNewline = false) {
  let clean = false;
  function repair() {
    let handle;
    try { handle = fs.openSync(file, 'r+'); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    try {
      const { size } = fs.fstatSync(handle), block = Buffer.alloc(65536);
      let end = size, keep = 0;
      while (end > 0 && !keep) {
        const from = Math.max(0, end - block.length), read = fs.readSync(handle, block, 0, end - from, from);
        keep = block.subarray(0, read).lastIndexOf(10) + 1;
        if (keep) keep += from;
        end = from;
      }
      if (keep < size) fs.ftruncateSync(handle, keep);
    } finally { fs.closeSync(handle); }
  }
  return value => {
    if (needsNewline) {
      fs.appendFileSync(file, '\n', { flag: fs.constants.O_APPEND | fs.constants.O_WRONLY });
      needsNewline = false;
    } else if (!clean) repair();
    clean = false;
    const flag = existing ? fs.constants.O_APPEND | fs.constants.O_WRONLY : 'a';
    fs.appendFileSync(file, JSON.stringify(value) + '\n', { mode: 0o600, flag });
    existing = true;
    clean = true;
  };
}

/** Remove stored pairs from before `day`. They are in date order, so only the start of the file goes. */
function forget(file, day) {
  let input;
  try { input = fs.openSync(file, 'r'); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  try {
    const block = Buffer.alloc(1 << 20);
    let line = [], offset = 0, first = -1;
    while (first < 0) {
      const read = fs.readSync(input, block, 0, block.length, offset);
      if (!read) break;
      for (let start = 0; start < read;) {
        const at = block.indexOf(10, start), end = at < 0 || at >= read ? read : at + 1;
        line.push(Buffer.from(block.subarray(start, end)));
        start = end;
        if (at < 0 || at >= read) continue;
        const bytes = Buffer.concat(line);
        let date;
        try { ({ date } = JSON.parse(bytes)); } catch { /* A damaged line has no date and goes too. */ }
        if (date >= day) { first = offset + end - bytes.length; break; }
        line = [];
      }
      offset += read;
    }
    if (first === 0) return false;
    const output = fs.openSync(file + '.tmp', 'w', 0o600);
    try {
      for (let at = first; first > 0;) {
        const read = fs.readSync(input, block, 0, block.length, at);
        if (!read) break;
        fs.writeSync(output, block, 0, read);
        at += read;
      }
    } finally { fs.closeSync(output); }
    fs.renameSync(file + '.tmp', file);
    return true;
  } finally { fs.closeSync(input); }
}

/**
 * Spend cap for shadow calls per UTC day, in USD micros. The highest likely cost is set
 * aside and saved before each call, so calls running together cannot pass the cap and a
 * crash cannot forget money already spent.
 */
function budget(file, cap, now = () => new Date(), { latest, write = writeFile, report = () => {} } = {}) {
  const today = () => now().toISOString().slice(0, 10);
  const saved = latest ?? readFile(file, { day: '', spent: 0 });
  if (typeof saved.day !== 'string' || !Number.isSafeInteger(saved.spent) || saved.spent < 0) throw new Error('Damaged file: ' + file);
  let { day, spent } = saved, held = 0;
  // A clock that moves back must not give the same day a second budget.
  const roll = () => { if (day < today()) { day = today(); spent = 0; held = 0; } };
  const save = () => write(file, { day, spent: spent + held, event: randomUUID() });
  const status = () => { roll(); return { day, spentMicros: spent, reservedMicros: held, capMicros: cap }; };
  return {
    reserve(amount) {
      roll();
      if (spent + held + amount > cap) {
        // A temporary reservation by another worker may still be released.
        if (spent + amount > cap) report(status(), true);
        return null;
      }
      held += amount;
      try { save(); } catch (error) { held -= amount; throw error; }
      return { day, amount };
    },
    // `actual` is null when the cost is unknown. The whole reserved amount then counts as spent.
    settle(ticket, actual) {
      roll();
      if (ticket.day !== day) return;
      held -= ticket.amount;
      spent += actual ?? ticket.amount;
      if (spent >= cap) report(status());
      save();
    },
    status
  };
}

module.exports = { budget, readFile, writeFile, journal, forget };
