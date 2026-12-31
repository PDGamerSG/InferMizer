// Private JSON lines. Only this module reads records or builds evidence from them.
const InferChecks = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const limit = 32 * 1024 * 1024;
  const label = (s, max = 80) => typeof s === 'string' && s.length && s.length <= max && s === s.trim() && !/[\x00-\x1f\x7f]/.test(s);
  const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
  const hex = s => typeof s === 'string' && /^[a-f0-9]{16}$/.test(s);
  const cost = n => n === null || Number.isSafeInteger(n) && n >= 0;
  const place = r => JSON.stringify([r.task, r.current]);
  const trial = r => JSON.stringify([r.candidate, r.version]);
  const key = r => JSON.stringify([r.employee, r.task, r.current, r.candidate]);
  const validModel = (r, current) => label(r.candidate) && current !== r.candidate && (r.version === undefined || label(r.version, 256));
  const fields = (r, allowed) => Object.keys(r).every(k => allowed.includes(k));
  function valid(r) {
    if (r?.v !== 1 || !label(r.task) || !label(r.current)) return false;
    if (r.type === 'candidates') return fields(r, ['type','v','task','current','tested','planned']) && Array.isArray(r.tested) && r.tested.length &&
      r.tested.every(t => fields(t, ['candidate','version','since']) && validModel(t, r.current) && date(t.since)) &&
      (r.planned === undefined || Number.isSafeInteger(r.planned) && r.planned > 0);
    return r.type === 'check' && fields(r, ['type','v','id','family','date','employee','team','task','current','candidate','version',
      'outcome','basis','sure','critical','costMicros','candidateCostMicros','grade','grader']) && hex(r.id) && hex(r.family) && date(r.date) && label(r.employee) && label(r.team) && validModel(r, r.current)
      && typeof r.critical === 'boolean' && typeof r.sure === 'boolean' && cost(r.costMicros) && cost(r.candidateCostMicros)
      && (r.critical ? r.outcome === 'fail' : true)
      && (r.outcome === 'ungraded' ? !r.sure && r.basis === undefined : ['pass','fail'].includes(r.outcome) && ['person','judge','rule'].includes(r.basis))
      && (r.grade === undefined ? r.grader === undefined : ['pass','fail','error'].includes(r.grade) && (hex(r.grader) || r.grader === 'self'));
  }

  function parse(text) {
    if (text.length > limit || new TextEncoder().encode(text).length > limit) throw Error('Checks exceed 32 MiB');
    const records = [];
    let checks = 0, expected = 0, candidates = 0, closed = false;
    for (const [i, line] of text.split('\n').entries()) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record?.type === 'end') {
          if (record.v !== 1 || !fields(record, ['type','v','checks','candidates']) ||
              ![record.checks, record.candidates].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error();
          expected += record.checks;
          candidates += record.candidates;
          closed = true;
          continue;
        }
        if (!valid(record)) throw Error();
        if (record.type === 'check') checks++;
        records.push(record);
      } catch { throw Error('Invalid check record on line ' + (i + 1)); }
    }
    if (!closed) throw Error('The file is incomplete: missing closing line. Export the checks again.');
    if (checks !== expected) throw Error('The file is incomplete: ' + checks + ' of ' + expected + ' checks.');
    if (records.length - checks !== candidates) throw Error('The file is incomplete: ' + (records.length - checks) + ' of ' + candidates + ' candidates lines.');
    if (!records.length) throw Error('No checks in file');
    return records;
  }

  const rank = r => Number(r.basis === 'person') * 4 + ['pass','ungraded','fail'].indexOf(r.outcome);
  function join(a, b) {
    if (['family','date','employee','task','current','candidate','version'].some(k => a[k] !== b[k])) throw Error('Conflicting identities for one check');
    const tie = r => JSON.stringify([r.basis, r.grader, r.grade]);
    const winner = rank(a) > rank(b) || rank(a) === rank(b) && tie(a) < tie(b) ? a : b;
    const price = (field, choose) => a[field] === null || b[field] === null ? null : choose(a[field], b[field]);
    return { ...winner, team: a.team < b.team ? a.team : b.team, critical: a.critical || b.critical,
      sure: rank(a) === rank(b) ? a.sure && b.sure : winner.sure,
      costMicros: price('costMicros', Math.min), candidateCostMicros: price('candidateCostMicros', Math.max) };
  }

  function group(map, id, make) {
    if (!map.has(id)) map.set(id, make());
    return map.get(id);
  }
  const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const chronological = (a, b) => order(a.date, b.date) || order(a.id, b.id);
  function collect(records) {
    const places = new Map(), ids = new Map();
    for (const r of records) {
      const entry = group(places, place(r), () => ({ tested: new Map(), models: new Map(), planned: 1 }));
      entry.planned = Math.max(entry.planned, r.planned ?? 1);
      for (const t of r.tested ?? [r]) {
        const since = t.since ?? t.date, id = trial(t);
        if (!entry.tested.has(id) || since < entry.tested.get(id).since) entry.tested.set(id, { candidate: t.candidate, version: t.version, since });
      }
      if (r.type === 'check') ids.set(r.id, ids.has(r.id) ? join(ids.get(r.id), r) : r);
    }
    for (const r of [...ids.values()].sort(chronological)) group(places.get(place(r)).models, r.candidate, () => []).push(r);
    return places;
  }
  /**
   * Lowest pass rate supported once the judge's own mistakes are counted. Each group holds
   * pairs with the same grade: `size` pairs, of which a person labelled `labels` and accepted
   * `passed`. Labels must be a random sample within a group. Without labels a group counts as
   * failed. Read it once enough labels exist, not after every label.
   */
  function stratifiedLower(groups) {
    const { interval } = typeof InferDrift !== "undefined" ? InferDrift : require("./drift");
    const total = groups.reduce((sum, group) => sum + group.size, 0);
    if (!total) return { rate: 0, low: 0 };
    const parts = groups.filter(group => group.size).map(({ size, passed, labels }) => ({ weight: size / total, rate: labels ? passed / labels : 0, low: labels ? interval(passed, labels).low : 0 }));
    const sum = f => parts.reduce((value, part) => value + f(part), 0);
    const rate = sum(part => part.weight * part.rate);
    const spread = Math.sqrt(sum(part => (part.weight * (part.rate - part.low)) ** 2) + 1.96 ** 2 * sum(part => part.weight * (part.rate - rate) ** 2) / total);
    return { rate, low: Math.max(0, rate - spread) };
  }

  // The grade before a person read the answer lets two files prove the same
  // judge together. Never borrow labels from another candidate or version.
  function calibrate(list) {
    if (!list.some(r => r.grader || r.basis === 'judge')) return { sure: r => r.sure };
    const graders = new Set(), examples = new Map();
    // A backdated copy without a grade must not displace a judged question.
    // Keep a false pass even when another copy also has a label.
    function priority(r) {
      if (r.grade !== 'pass' && r.grade !== 'fail') return 0;
      if (r.basis !== 'person') return 1;
      return r.grade === 'pass' && r.outcome === 'fail' ? 3 : 2;
    }
    const counts = () => ({ size: 0, labels: 0, passed: 0 });
    const groups = { pass: counts(), fail: counts(), rule: counts() };
    let errors = 0;
    for (const r of list) {
      if (r.grader) graders.add(r.grader);
      else if (r.basis === 'judge') graders.add('unknown');
      if (r.grade === 'error') errors++;
      if (r.outcome === 'ungraded') continue;
      const old = examples.get(r.family);
      if (!old || priority(r) > priority(old)) examples.set(r.family, r);
    }
    for (const r of examples.values()) {
      const part = groups[r.grade] ?? groups.rule;
      part.size++;
      if (part === groups.rule || r.basis === 'person') {
        part.labels++;
        if (r.outcome === 'pass' && r.grade !== 'fail') part.passed++;
      }
    }
    if (graders.has('unknown')) return { sure: r => r.basis === 'person' || r.basis === 'rule' && r.sure && r.outcome === 'fail' };
    const { pass, fail } = groups, labels = pass.passed, judged = pass.size + fail.size;
    // Rejections can neither qualify the judge nor dilute grading errors.
    const rejected = pass.labels - labels;
    const usable = graders.size === 1 && !graders.has('self') && labels >= 30 &&
      rejected <= 0.15 * pass.labels && errors <= 0.1 * (pass.size - rejected + errors);
    const low = stratifiedLower(Object.values(groups)).low;
    const sure = r => r.basis === 'person' || r.basis === 'rule' && (r.outcome === 'fail' ||
      judged > 0 && parseInt(r.id.slice(0, 8), 16) / 2 ** 32 < labels / judged);
    return { sure, proof: { labels, low, usable: Boolean(usable) } };
  }

  // Set the flag on export and recompute it after joining, with the same rule.
  function file(records) {
    const lines = [];
    for (const [id, { models, tested, planned }] of collect(records)) {
      const [task, current] = JSON.parse(id);
      lines.push({ type: 'candidates', v: 1, task, current, tested: [...tested.values()], ...(planned > 1 && { planned }) });
      for (const list of models.values()) {
        const versions = new Map();
        for (const r of list) group(versions, r.version, () => []).push(r);
        for (const part of versions.values()) {
          const { sure, proof } = calibrate(part);
          const proven = proof?.usable && engine.supports(proof.low, engine.policy.threshold);
          for (const r of part) lines.push({ ...r, sure: sure(r) || Boolean(proven && r.outcome !== 'ungraded') });
        }
      }
    }
    const checks = lines.filter(r => r.type === 'check').length;
    lines.push({ type: 'end', v: 1, checks, candidates: lines.length - checks });
    return lines.map(r => JSON.stringify(r)).join('\n') + '\n';
  }

  function view(list, sure, known) {
    const families = new Map(), days = new Map(), people = new Map();
    const row = { checked: 0, passed: 0, critical: 0, pending: 0, possible: 0, repeated: 0, hashes: [] };
    for (const r of list) {
      const pass = Number(!r.critical && r.outcome === 'pass' && (!known || !!r.version));
      // A fall concerns every answer on its own day, even without a grade.
      const day = group(days, r.date, () => ({ date: r.date, checked: 0, passed: 0, critical: 0 }));
      day.checked++;
      day.passed += pass;
      day.critical += Number(r.critical);
      row.critical += Number(r.critical);
      if (sure && !sure(r)) continue;
      if (r.outcome !== 'ungraded') {
        const person = group(people, r.employee, () => ({ checked: 0, passed: 0, hashes: [] }));
        person.checked++;
        person.passed += pass;
        person.hashes.push(r.id);
      }
      const family = group(families, r.family, () => ({ size: 0, passed: 0, pending: 0 }));
      family.size++;
      family.passed += pass;
      if (r.outcome === 'ungraded') {
        row.pending++;
        if (!known || r.version) family.pending++;
      }
      // An answer that a person read is other evidence than the same answer with only a grade.
      row.hashes.push(r.id + (r.basis === 'person' ? ' read' : ''));
    }
    // Each question contributes at most one pass, even across files and days.
    // Carry rounding error so a whole sum of fractions displays as a whole count.
    let error = 0;
    for (const family of families.values()) {
      row.checked++;
      const value = family.passed / family.size - error, sum = row.passed + value;
      error = (sum - row.passed) - value;
      row.passed = sum;
      row.possible += (family.passed + family.pending) / family.size;
      row.repeated += family.size - 1;
    }
    return { ...row, people: [...people.values()], checkDays: [...days.values()] };
  }

  function inputs(records, limits = engine.policy, byPerson = false) {
    const result = [];
    for (const { models, tested, planned } of collect(records).values()) {
      const trials = [...tested.values()].sort((a, b) => order(trial(a), trial(b)));
      // A failure alone cannot resolve a missing comparison and lower the penalty.
      const confirmed = [...models.values()].filter(list => list.some(r => r.outcome === 'pass')).length;
      const floor = planned > confirmed ? planned : 1;
      for (const list of models.values()) {
        const { task, current, candidate } = list[0];
        const named = list.filter(r => r.version), known = named.length > 0;
        const newest = (known ? named : list).at(-1).date;
        const active = new Set((known ? named : list).filter(r => r.date === newest).map(r => r.version));
        // A failed retry of an old version on a later day cannot retire a
        // newer test. Keep the intervening versions until a pass confirms it.
        const lastPass = (known ? named : list).findLast(r => r.outcome === 'pass');
        if (lastPass && lastPass.date < newest && named.some(r => active.has(r.version) && r.outcome === 'pass')) {
          for (const r of named) if (r.date >= lastPass.date) active.add(r.version);
        }
        const groups = new Map();
        for (const r of list) group(groups, byPerson ? r.employee : undefined, () => []).push(r);
        for (const [employee, rows] of groups) {
          const views = [];
          for (const version of [...active].sort()) {
            const part = rows.filter(r => r.version === version || !r.version || r.critical);
            const own = part.filter(r => r.version === version);
            const { sure, proof } = calibrate(own);
            const firstPass = own.find(r => r.outcome === 'pass')?.date;
            const all = view(part, null, known);
            const total = field => part.reduce((n, r) => n + r[field], 0);
            const cost = total('costMicros'), candidateCost = total('candidateCostMicros');
            if (!Number.isSafeInteger(cost + candidateCost)) throw Error('Check costs exceed supported precision');
            const input = { ...all, task, current, candidate, employee, version, newest, cost, candidateCost,
              requests: part.length, excluded: rows.length - part.length, unknown: known ? part.filter(r => !r.version).length : 0,
              unknownCost: part.some(r => r.costMicros === null || r.candidateCostMicros === null),
              tested: trials, planned: floor, firstPass, single: true };
            if (proof) input.judgeProof = proof;
            if (part.some(r => !sure(r) && r.outcome !== 'ungraded')) input.sureView = view(part, sure, known);
            views.push(input);
          }
          result.push({ ...views[0], ...(views.length > 1 && { views }) });
        }
      }
    }
    return result.sort((a, b) => order(key(a), key(b)));
  }

  function decide(records, limits = engine.policy) {
    return inputs(records, limits).map(row => {
      row.ending = engine.notices(row.current, row.candidate);
      return { ...row, ...engine.decide(row, limits) };
    });
  }
  function add(rows, incoming) {
    const old = rows.records ?? [], next = rows.slice(), usage = new Set(rows.map(key));
    const records = typeof incoming === 'string' ? parse(incoming) : incoming;
    const unique = new Map(old.map(r => [JSON.stringify(r), r]));
    const added = { rows: next, workloads: 0, checks: 0, already: 0, critical: 0, unknown: 0, estimate: 0, measured: 0 };
    const changed = new Set(), repeated = new Set();
    for (const r of records) {
      const line = JSON.stringify(r);
      if (unique.has(line)) { if (r.type === 'check') repeated.add(key(r)); continue; }
      unique.set(line, r);
      if (r.type !== 'check') continue;
      if (usage.has(key(r))) {
        changed.add(key(r));
        added.checks++;
        if (r.critical) added.critical++;
      } else {
        added.unknown++;
        if (r.critical) added.unmatched = (added.unmatched ?? 0) + 1;
      }
    }
    added.history = unique.size > old.length && !added.checks;
    added.workloads = changed.size;
    added.already = repeated.size;
    next.records = [...unique.values()];
    const evidence = workspace(next);
    for (const row of rows) if (changed.has(key(row))) {
      added.estimate += row.candidateCost;
      added.measured += price(row, evidence.get(key(row)));
    }
    return added;
  }

  function price(row, input) {
    if (!input || input.requests < 20 || input.unknownCost || !input.cost) return row.candidateCost;
    const cost = Math.round(row.cost * (input.candidateCost / input.cost));
    if (!Number.isSafeInteger(cost)) throw Error('Measured cost exceeds supported precision');
    return cost;
  }

  function workspace(rows, limits) {
    return new Map(inputs(rows.records, limits, true).map(input => [key(input), input]));
  }

  return { parse, decide, inputs, file, key, limit, stratifiedLower, add, workspace, price };

})();
if (typeof module !== 'undefined') module.exports = InferChecks;
