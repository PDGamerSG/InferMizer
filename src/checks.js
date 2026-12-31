// Private JSON lines. Only this module reads records or builds evidence from them.
const InferChecks = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const limit = 32 * 1024 * 1024;
  const label = (s, max = 80) => typeof s === 'string' && s.length && s.length <= max && s === s.trim() && !/[\x00-\x1f\x7f]/.test(s);
  const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
  const instant = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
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
    if (r.type === 'decision') return fields(r, ['type','v','task','current','candidate','status','reason','veto','writer','made']) && validModel(r, r.current) && label(r.status) &&
      (r.reason === undefined || label(r.reason, 1000)) && (r.veto === undefined || r.veto === true && r.status !== 'Recommend') &&
      (r.writer === undefined ? r.made === undefined : label(r.writer, 40) && instant(r.made));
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
    let checks = 0, expected = 0, candidates = 0, decisions = 0, stated = 0, closed = false;
    for (const [i, line] of text.split('\n').entries()) {
      if (!line.trim()) continue;
      try {
        const record = JSON.parse(line);
        if (record?.type === 'end') {
          if (record.v !== 1 || !fields(record, ['type','v','checks','candidates','decisions']) ||
              ![record.checks, record.candidates, record.decisions ?? 0].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error();
          expected += record.checks;
          candidates += record.candidates;
          stated += record.decisions ?? 0;
          closed = true;
          continue;
        }
        if (!valid(record)) throw Error();
        if (record.type === 'check') checks++;
        if (record.type === 'decision') decisions++;
        records.push(record);
      } catch { throw Error('Invalid check record on line ' + (i + 1)); }
    }
    if (!closed) throw Error('The file is incomplete: missing closing line. Export the checks again.');
    if (checks !== expected) throw Error('The file is incomplete: ' + checks + ' of ' + expected + ' checks.');
    if (decisions !== stated) throw Error('The file is incomplete: ' + decisions + ' of ' + stated + ' decisions.');
    if (records.length - checks - decisions !== candidates) throw Error('The file is incomplete: ' + (records.length - checks - decisions) + ' of ' + candidates + ' candidates lines.');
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
      if (r.type === 'decision') continue;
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
    const sure = r => r.basis === 'person' || r.basis === 'rule' && (r.outcome === 'fail' ||
      judged > 0 && parseInt(r.id.slice(0, 8), 16) / 2 ** 32 < labels / judged);
    return { sure, proof: { labels, groups: Object.values(groups), usable } };
  }

  function comparison({ models, tested, planned }) {
    // A failure alone cannot resolve a missing comparison and lower the penalty.
    const confirmed = [...models.values()].filter(list => list.some(r => r.outcome === 'pass')).length;
    return { tested: [...tested.values()].sort((a, b) => order(trial(a), trial(b))), planned: planned > confirmed ? planned : 1 };
  }

  // Set the flag on export and recompute it after joining, with the same rule.
  const pairKey = r => JSON.stringify([r.task, r.current, r.candidate]);
  // A serious mistake first, then what only the writer knows, then every other no. A missing price is not a no.
  const strictness = r => r.veto ? r.status === 'Critical failure' ? 4 : 3 : r.status === 'Recommend' ? 0 : r.status === 'Cost unknown' ? 1 : 2;
  /**
   * The checks as text, with the decision about each candidate. `stricter` holds decisions of the writer, as { task, current,
   * candidate, status, reason, veto }. `veto` marks what the checks cannot show, such as a mistake in the usage file or a
   * language that fails. Every reader applies a veto. `by` is { writer, made }: the kind of writer and the time of the export,
   * so that a gateway knows which of two files is newer. With `false` the file holds no decision.
   */
  function file(records, stricter = [], by = {}) {
    const lines = [];
    for (const [id, { models, tested, planned }] of collect(records)) {
      const [task, current] = JSON.parse(id);
      const trials = comparison({ models, tested, planned });
      lines.push({ type: 'candidates', v: 1, task, current, tested: [...tested.values()], ...(planned > 1 && { planned }) });
      for (const list of models.values()) {
        const versions = new Map();
        for (const r of list) group(versions, r.version, () => []).push(r);
        for (const part of versions.values()) {
          const { sure, proof } = calibrate(part);
          const { candidate, version } = part[0];
          const firstPass = part.find(r => r.outcome === 'pass')?.date;
          const proven = proof?.usable && engine.judgeSupport(proof, { ...trials, candidate, version, firstPass, single: true }).proven;
          for (const r of part) lines.push({ ...r, sure: sure(r) || Boolean(proven && r.outcome !== 'ungraded') });
        }
      }
    }
    const checks = lines.filter(r => r.type === 'check').length, candidates = lines.length - checks, known = new Map();
    if (by) {
      const spell = engine.names(), found = decide(lines), given = respell([...found, ...records.filter(r => r.veto), ...stricter], spell).slice(found.length);
      for (const { task, current, candidate, status } of found) known.set(pairKey({ task, current, candidate }), { type: 'decision', v: 1, task, current, candidate, status, ...by });
      for (const one of given) {
        const line = known.get(pairKey(one)), { status, reason, veto } = one;
        if (!line || status === 'Recommend' || strictness(line) > strictness(one)) continue;
        Object.assign(line, { status, reason: undefined, veto: undefined, ...(reason && { reason: reason.replace(/\s+/g, ' ').trim().slice(0, 1000).trim() }), ...(veto && { veto }) });
      }
      lines.push(...known.values());
    }
    lines.push({ type: 'end', v: 1, checks, candidates, ...(known.size && { decisions: known.size }) });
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

  // One name has one spelling before anything is counted. `spell` can already know the names of a usage file.
  function respell(records, spell = engine.names()) {
    return records.map(r => {
      const next = { ...r, task: spell.task(r.task), current: spell.model(r.current) };
      if (r.tested) next.tested = r.tested.map(t => ({ ...t, candidate: spell.model(t.candidate) }));
      if (r.candidate) next.candidate = spell.model(r.candidate);
      if (r.employee) next.employee = spell.person(r.employee);
      return next;
    });
  }

  /** Give checks without a version the one that a person named for them. */
  const assume = (records, version) => records.map(r => r.type === 'check' && !r.version ? { ...r, version } : r);

  function inputs(records, limits = engine.policy, byPerson = false) {
    const result = [], spelled = respell(records), vetoes = new Map();
    // A no that the checks cannot show. The order of files does not matter, so a serious one wins.
    for (const r of spelled) if (r.veto && vetoes.get(pairKey(r))?.status !== 'Critical failure') vetoes.set(pairKey(r), { status: r.status, reason: r.reason });
    // The writer still waits for something, such as unread answers, or went back after a switch. A newer file of the same
    // kind of writer ends this.
    const last = new Map();
    for (const r of spelled) if (r.type === 'decision') { const id = JSON.stringify([pairKey(r), r.writer]); if (!last.has(id) || (r.made ?? '') >= (last.get(id).made ?? '')) last.set(id, r); }
    for (const status of ['Go back', 'On hold']) for (const r of last.values()) if (r.status === status && !vetoes.has(pairKey(r))) vetoes.set(pairKey(r), { status, reason: r.reason });
    for (const { models, tested, planned } of collect(spelled).values()) {
      const trials = comparison({ models, tested, planned });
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
              ...trials, firstPass, single: true };
            if (proof) input.judgeProof = proof;
            if (part.some(r => !sure(r) && r.outcome !== 'ungraded')) input.sureView = view(part, sure, known);
            views.push(input);
          }
          const veto = vetoes.get(pairKey({ task, current, candidate }));
          result.push({ ...views[0], ...(views.length > 1 && { views }), ...(veto && { veto }) });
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
    const spell = engine.names();
    for (const r of [...rows, ...old]) { spell.task(r.task); spell.model(r.current); if (r.candidate) spell.model(r.candidate); if (r.employee) spell.person(r.employee); }
    const records = respell(typeof incoming === 'string' ? parse(incoming) : incoming, spell);
    // Two lines can only be equal if they have the same id, so most lines need no comparison.
    const lines = new Map(), kept = [];
    const seen = r => {
      const id = r.id ?? '', same = lines.get(id);
      if (!same) { lines.set(id, [r]); kept.push(r); return false; }
      const text = JSON.stringify(r);
      if (same.some(other => JSON.stringify(other) === text)) return true;
      same.push(r);
      kept.push(r);
      return false;
    };
    old.forEach(seen);
    const added = { rows: next, workloads: 0, checks: 0, already: 0, critical: 0, unknown: 0, estimate: 0, measured: 0 };
    const changed = new Set(), repeated = new Set();
    for (const r of records) {
      if (seen(r)) { if (r.type === 'check') repeated.add(key(r)); continue; }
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
    added.history = kept.length > old.length && !added.checks;
    added.workloads = changed.size;
    added.already = repeated.size;
    next.records = kept;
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

  // Adding a file and drawing the page ask for the same result. The records of a workspace never change in place.
  const known = new WeakMap();
  function workspace(rows, limits = engine.policy) {
    const id = JSON.stringify(limits), results = known.get(rows.records) ?? new Map();
    known.set(rows.records, results);
    if (!results.has(id)) results.set(id, new Map(inputs(rows.records, limits, true).map(input => [key(input), input])));
    return results.get(id);
  }

  /** What the writer decided for each task and pair of models. In joined files the strictest one counts. */
  function decisions(records) {
    const known = new Map();
    for (const r of respell(records)) if (r.type === 'decision' && !(strictness(known.get(pairKey(r)) ?? {}) > strictness(r) && known.has(pairKey(r)))) known.set(pairKey(r), r);
    return [...known.values()];
  }

  // What stops a switch. Every other status that is not a yes means “not yet”.
  const noes = ['Critical failure', 'Below quality target', 'Recent failures', 'Totals disagree', 'No savings', 'Model ending', 'Go back'];
  /**
   * One statement for each task, pair of models and kind of writer: { says, reason, serious, writer, made }. `says` is yes, no
   * or not yet. Only a plain yes of the writer that the checks confirm is a yes. A no of either is a no. Files of several
   * writers can be joined, so each one keeps its own time.
   */
  function statements(records) {
    const lines = respell(records).filter(r => r.type === 'decision');
    // The decision of one writer may not speak for another. So the checks answer without any of these lines.
    const priced = row => ({ ...row, unknownCost: false, cost: 1e6, candidateCost: 0, ...(row.views && { views: row.views.map(priced) }) });
    return decide(records.filter(r => r.type !== 'decision')).flatMap(row => {
      const { task, current, candidate } = row, own = lines.filter(r => pairKey(r) === pairKey(row)), writers = [...new Set(own.map(r => r.writer))];
      // A missing price can hide a fall. Then the checks answer as if the switch paid.
      const alone = row.status === 'Cost unknown' ? engine.decide(priced(row)) : row;
      return (writers.length ? writers : [undefined]).map(writer => {
        const made = own.filter(r => r.writer === writer).map(r => r.made ?? '').sort().at(-1) || undefined;
        const all = [...own.filter(r => r.writer === writer && (r.made ?? undefined) === made), { status: alone.status, checks: true }].sort((a, b) => strictness(b) - strictness(a));
        const no = all.find(r => noes.includes(r.status)), wait = all.find(r => r.status !== 'Recommend'), found = no ?? wait;
        return { task, current, candidate, writer, made, serious: row.critical > 0 || all.some(r => r.status === 'Critical failure'), says: no ? 'no' : wait ? 'not yet' : 'yes',
          ...(found && { reason: (found.reason ?? (found.checks ? 'The checks say: ' : '') + found.status + '.').slice(0, 500).trim() }) };
      });
    });
  }

  return { noes, statements, decisions, parse, decide, inputs, file, key, limit, stratifiedLower: engine.stratifiedLower, add, workspace, price, assume };

})();
if (typeof module !== 'undefined') module.exports = InferChecks;
