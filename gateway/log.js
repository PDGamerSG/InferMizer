'use strict';

const fs = require('node:fs');

// One task has one name here. See `fold` in src/engine.js for what counts as the same name.
const { fold } = require('../src/engine');
// An older version could write two spellings of one task to the log. Their checks, blocks and switches were counted
// apart, and nobody can join them safely afterwards.
function oneName(items) {
  const first = new Map();
  for (const { task } of items) {
    const old = first.get(fold(task));
    if (old !== undefined && old !== task) throw new Error('The log holds two names for one task: “' + old + '” and “' + task + '”. Keep this folder, set another dataDir, '
      + 'and send new checks there. Send critical failures again too, because the new folder does not know them.');
    first.set(fold(task), task);
  }
}
const workload = ({ task, current, candidate }) => JSON.stringify([task, current, candidate]);
const recent = 500; // Compared answers per workload that can be read again after a kill.
const visible = entry => ['promote', 'advance', 'complete', 'roll back', 'refuse', 'clear'].includes(entry.action);

function state() {
  return { active: new Map(), evidence: new Map(), checks: new Map(), resets: new Map(), windows: new Map(), sequence: 0,
    statements: new Map(), versions: new Map(), costs: new Map(), copies: new Map(), history: [], legacy: new Map(), lines: 0, unnumbered: 0, sealed: false };
}

// The same changes run on receipt and on restart. Keep only the latest state of each workload.
// A report adds just its own fingerprints. Rewriting every earlier one would make the log grow quadratically.
function apply(s, entry) {
  const { action, id, item, route } = entry;
  // The team storage knows only the visible ones. A statement is shown here and stays here.
  if (visible(entry) || action === 'statement') {
    const { route, item, remember, n, before, ...publicEntry } = entry;
    s.history.push(publicEntry);
    if (s.history.length > 200) s.history.shift();
  }
  if (action === 'import') {
    for (const old of entry.evidence) {
      s.evidence.set(workload(old), { ...old, seen: [...old.seen] });
      s.sequence = Math.max(s.sequence, old.sequence ?? 0, old.blocked ?? 0);
    }
    s.legacy.clear();
  }
  if (item) {
    const key = workload(item), seen = s.evidence.get(key)?.seen ?? [];
    if (item.epoch && item.epoch !== s.evidence.get(key)?.epoch) {
      const days = s.resets.get(key) ?? [];
      if (days.at(-1) !== item.through) days.push(item.through);
      s.resets.set(key, days);
    }
    // The counters are saved once a second. These facts bring them up to date after a kill.
    if (!item.copy) s.copies.delete(key);
    else if (item.copy !== s.evidence.get(key)?.copy) {
      const list = s.copies.get(key) ?? [];
      list.push({ copy: item.copy, facts: entry.facts });
      if (list.length > recent) list.shift();
      s.copies.set(key, list);
    }
    seen.push(...(entry.remember ?? []));
    s.evidence.set(key, { ...item, seen });
    s.sequence = Math.max(s.sequence, item.sequence ?? 0);
  }
  if (route) {
    s.active.set(id, { ...route });
    s.sequence = Math.max(s.sequence, route.override ?? 0);
    if (action === 'advance') s.windows.delete(id);
  }
  if (action === 'roll back') {
    s.active.delete(id);
    s.checks.delete(id);
    s.windows.delete(id);
  }
  if (action === 'check' && s.active.has(id)) {
    const list = s.checks.get(id) ?? [];
    list.push(entry.outcome);
    if (list.length > 200) list.shift();
    s.checks.set(id, list);
  }
  if (action === 'result' && s.active.has(id)) {
    const window = s.windows.get(id) ?? { candidate: [], current: [] };
    const list = window[entry.side];
    list.push(entry.result);
    if (list.length > entry.size) list.shift();
    s.windows.set(id, window);
  }
  if (action === 'version') {
    if (s.versions.has(entry.name)) {
      for (const [key, row] of s.costs) if (row.current === entry.name || row.candidate === entry.name) s.costs.delete(key);
    }
    s.versions.set(entry.name, entry);
  }
  // The newest statement of each kind of writer. Only its own time decides, so the order of the lines does not matter.
  if (action === 'statement') {
    const key = workload(entry), { task, current, candidate, writer, says, reason, made, sequence } = entry, all = s.statements.get(key) ?? new Map(), old = all.get(writer);
    if (!old || made > old.made || made === old.made && says === 'no') all.set(writer, { task, current, candidate, writer, says, reason, made, sequence });
    s.statements.set(key, all);
    s.sequence = Math.max(s.sequence, sequence);
  }
  // A person lifted every no. What was said before does not come back when it is sent again.
  if (action === 'clear') for (const one of s.statements.get(workload(entry))?.values() ?? []) if (one.says === 'no') one.says = 'cleared';
  if (action === 'budget') s.budget = entry.value;
  if (action === 'cost') {
    if (entry.event) s.costs.set(workload(entry), entry);
    else s.costs.delete(workload(entry));
  }
  if (!entry.format && !item && ['critical', 'clear', 'roll back'].includes(action) &&
      (action !== 'roll back' || entry.by !== 'operator')) {
    const key = workload(entry), old = s.legacy.get(key) ?? {};
    s.legacy.set(key, { ...old, ...entry, blocked: action === 'critical' ? entry.sequence || 1 : action === 'clear' ? undefined : old.blocked });
  }
  s.modern ||= Boolean(entry.format || item || route || action === 'import');
}

// Old routes and positive results lack the full identity. Keep blocks, spent starts and seen reports.
function imported(s, saved = {}) {
  const evidence = new Map((saved.evidence ?? []).map(item => [workload(item), item]));
  for (const item of saved.routes ?? []) if (!evidence.has(workload(item))) evidence.set(workload(item), item);
  for (const [key, record] of s.legacy) {
    const old = evidence.get(key);
    const cleared = record.action === 'clear' && record.sequence >= (old?.blocked ?? 0);
    evidence.set(key, { ...old, ...record, critical: cleared ? 0 : old?.critical, starts: Math.max(old?.starts ?? 0, record.starts ?? 0),
      blocked: record.blocked || (cleared ? undefined : old?.blocked),
      seen: [...(old?.seen ?? []), ...(record.seen ?? [])] });
  }
  return [...evidence.values()].map(old => {
    const { task, current, candidate, since, compared, sequence, blocked, critical, starts = 0 } = old;
    const seen = new Set(old.seen);
    for (const batch of [old, old.discarded]) if (batch?.checked !== undefined) {
      seen.add(batch.checked + '/' + batch.passed);
      if (batch.digest) seen.add(batch.digest);
    }
    return { task, current, candidate, since, compared, sequence, blocked: blocked || (critical ? 1 : undefined),
      starts: starts + 1, seen: [...seen], forgotten: 'Old evidence lacks the model settings. Send new checks' };
  });
}

// Read one block at a time. Only an unfinished last line can be lost in a crash.
function readLog(file) {
  const s = state();
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (error) { if (error.code === 'ENOENT') return s; throw error; }
  const buffer = Buffer.alloc(1 << 20), decoder = new TextDecoder('utf-8', { fatal: true });
  let tail = Buffer.alloc(0), line = 0;
  function accept(entry) {
    // Every line has the number of the line before plus one. So a missing beginning, a missing line,
    // a copied line and a second writer all show. Only lines from before the numbers may lack one.
    if (s.lines ? entry.n !== s.lines + 1 : entry.n !== undefined && entry.n !== 1) throw new Error('order');
    // One numbered line says how many lines without a number came before, so nobody can cut them away unnoticed.
    if (entry.n && entry.before !== undefined) {
      if (entry.before !== s.unnumbered) throw new Error('order');
      s.sealed = true;
    }
    if (entry.n) s.lines = entry.n; else s.unnumbered++;
    if (entry.format !== undefined && entry.format !== 1) throw new Error();
    if (!visible(entry) && !['critical', 'import', 'evidence', 'repeat', 'decline', 'reset', 'expire', 'price', 'copy',
      'version', 'budget', 'cost', 'check', 'result', 'request', 'resume'].includes(entry.action)) throw new Error();
    if ((visible(entry) || entry.action === 'critical') && ![entry.task, entry.current, entry.candidate].every(value => typeof value === 'string' && value)) throw new Error();
    if (entry.format && ['critical', 'clear', 'evidence', 'repeat', 'decline', 'reset', 'expire', 'price', 'copy'].includes(entry.action) && !entry.item) throw new Error();
    apply(s, entry);
  }
  try {
    for (;;) {
      const n = fs.readSync(fd, buffer);
      if (!n) break;
      const bytes = tail.length ? Buffer.concat([tail, buffer.subarray(0, n)]) : buffer.subarray(0, n);
      let start = 0, end;
      while ((end = bytes.indexOf(10, start)) !== -1) {
        line++;
        accept(JSON.parse(decoder.decode(bytes.subarray(start, end))));
        start = end + 1;
      }
      tail = Buffer.from(bytes.subarray(start));
    }
    if (tail.length) {
      line++;
      let entry;
      try { entry = JSON.parse(decoder.decode(tail)); }
      catch (error) {
        if (!tail.toString().trimStart().startsWith('{')) throw error;
        return s;
      }
      accept(entry);
      s.needsNewline = true;
    }
    if (!line) throw new Error('empty');
  } catch (cause) {
    const why = cause.message === 'order' ? 'Lines are missing, repeated or from another gateway.' : cause.message === 'empty' ? 'The file is empty.' : 'The line is damaged.';
    throw new Error('Cannot read rollouts.jsonl at line ' + (line || 1) + '. ' + why + ' Restore the log before starting.', { cause });
  }
  finally { fs.closeSync(fd); }
  return s;
}

module.exports = { state, workload, visible, apply, imported, readLog, fold, oneName };
