// The guided page start.html: a cost, one task, answers that a person reads, and the decision.
// Everything here is pure. src/start-ui.js draws it.
const InferStart = (() => {
  const load = (name, file) => typeof name !== 'undefined' ? name : require(file);
  const engine = load(typeof InferEngine !== 'undefined' ? InferEngine : undefined, './engine');
  const judge = load(typeof InferJudge !== 'undefined' ? InferJudge : undefined, './judge');
  const usage = load(typeof InferUsage !== 'undefined' ? InferUsage : undefined, './usage');
  const compare = load(typeof InferCompare !== 'undefined' ? InferCompare : undefined, './compare');
  const { explain } = load(typeof InferExplain !== 'undefined' ? InferExplain : undefined, './explain');
  const checks = load(typeof InferChecks !== 'undefined' ? InferChecks : undefined, './checks');
  const compared = load(typeof InferNumbers !== 'undefined' ? InferNumbers : undefined, './numbers');
  const limit = 16 * 1024 * 1024;
  const { fold } = engine;
  const template = 'request,current_answer,smaller_answer,person,date\n'
    + '"Where is order 5100?","It left our warehouse today and arrives on Friday.","Order 5100 is on its way. It arrives on Friday.",,\n';
  const names = { request: 'request', prompt: 'request', question: 'request', current_answer: 'current', current: 'current',
    smaller_answer: 'candidate', candidate_answer: 'candidate', candidate: 'candidate', person: 'person', employee: 'person', date: 'date' };
  const same = (a, b) => fold(a.task) === fold(b.task) && fold(a.currentModel ?? a.current) === fold(b.current) && fold(a.candidateModel ?? a.candidate) === fold(b.candidate);
  const sum = (list, field) => list.reduce((total, row) => total + row[field], 0);

  // A spreadsheet export. A quoted field can hold several lines, commas and doubled quotes.
  function table(text) {
    const full = text.replace(/^\uFEFF/, ''), blank = full.match(/^(?:[ \t]*(?:\r\n|\r|\n))+/)?.[0] ?? '', source = full.slice(blank.length).replace(/^sep=[,;\t]\r?\n/i, '');
    const head = source.split(/[\r\n]/, 1)[0].replace(/"[^"]*"/g, '');
    const comma = [',', ';', '\t'].reduce((best, c) => head.split(c).length > head.split(best).length ? c : best);
    // Empty rows count too, because a spreadsheet numbers them.
    const rows = [[]], above = (blank.match(/\r\n|\r|\n/g) ?? []).length;
    let value = '', quoted = false, closed = false;
    const next = () => { rows.at(-1).push(value.trim()); value = ''; closed = false; };
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (quoted) {
        if (c !== '"') value += c;
        else if (source[i + 1] === '"') { value += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (c === comma) next();
      else if (c === '\n' || c === '\r') {
        next();
        rows.push([]);
        if (c === '\r' && source[i + 1] === '\n') i++;
      } else if (closed && c.trim() || c === '"' && value.trim()) throw Error('Check the quotes in row ' + (rows.length + above));
      else if (c === '"') { value = ''; quoted = true; }
      else value += c;
    }
    if (quoted) throw Error('A quote in the file never ends');
    next();
    return rows.map((row, i) => ({ row, number: i + 1 + above })).filter(({ row }) => row.some(Boolean));
  }

  /** Tasks of a usage file, with the most to save first. One task can have several people. */
  function tasks(rows) {
    const found = new Map();
    for (const row of rows) {
      const key = JSON.stringify([row.task, row.current, row.candidate]), item = found.get(key);
      if (item) { item.rows.push(row); continue; }
      found.set(key, { task: row.task, current: row.current, candidate: row.candidate, rows: [row] });
    }
    return [...found.values()].map(item => ({ ...item, people: [...new Set(item.rows.map(row => row.employee))].sort(),
      requests: sum(item.rows, 'requests'), cost: sum(item.rows, 'cost'), candidateCost: sum(item.rows, 'candidateCost') }))
      .sort((a, b) => (b.cost - b.candidateCost) - (a.cost - a.candidateCost) || (a.task < b.task ? -1 : 1));
  }

  /**
   * One task that somebody types, as the text of a usage file. The numbers are for one month, so they are spread
   * evenly over the 30 days that end at `date`.
   */
  function typed({ task, current, candidate, requests, cost, candidateCost }, date) {
    const cell = value => '"' + String(value).trim().replaceAll('"', '""') + '"';
    const number = (value, name, field) => {
      const raw = String(value).trim().replace(/^\$/, ''), wrong = message => { throw Object.assign(Error(message), { field: field ?? 'requests' }); };
      if (field && /[^\d.,\s-]/.test(raw)) wrong('Write ' + name + ' in US dollars, as a number without another sign');
      if (field && /^\d+,\d{1,2}$/.test(raw)) wrong('Use a point for cents in ' + name + ', such as 40.50');
      const text = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw) ? raw.replaceAll(',', '') : raw;
      if (!(field ? /^\d{1,9}(\.\d{1,6})?$/ : /^[1-9]\d{0,8}$/).test(text)) throw Object.assign(Error('Write ' + name + ' as a ' + (field ? 'number, such as 40 or 2.50' : 'whole number, such as 2000')), { field: field ?? 'requests' });
      return text;
    };
    for (const [field, value, name] of [['task', task, 'the task'], ['current', current, 'the model you use today'], ['candidate', candidate, 'the smaller model']]) {
      if (!String(value).trim()) throw Object.assign(Error('Enter ' + name), { field });
      if (/^[=+@-]/.test(String(value).trim())) throw Object.assign(Error('Start ' + name + ' with a letter or a number'), { field });
    }
    if (String(current).trim() === String(candidate).trim()) throw Object.assign(Error('Enter two different models'), { field: 'candidate' });
    const total = Number(number(requests, 'the requests')), money = [[cost, 'the cost today', 'cost'], [candidateCost, 'the cost with the smaller model', 'candidateCost']].map(values => Math.round(Number(number(...values)) * 1e6));
    const days = Math.min(30, total), share = (amount, i) => Math.floor(amount * (i + 1) / days) - Math.floor(amount * i / days), usd = micros => Math.floor(micros / 1e6) + '.' + String(micros % 1e6).padStart(6, '0');
    return usage.header + Array.from({ length: days }, (_, i) => '\n' + [new Date(Date.parse(date) - (days - 1 - i) * 86400000).toISOString().slice(0, 10), 'All people', 'One team',
      cell(task), cell(current), cell(candidate), share(total, i), ...money.map(amount => usd(share(amount, i))), 0, 0, 0].join(',')).join('');
  }

  const people = item => item.people.length > 4 ? item.people.slice(0, 4).join(', ') + ' and ' + (item.people.length - 4) + ' more' : item.people.join(', ');

  // Ignore judge grades here, but never erase a warning about harm.
  const ungraded = ({ judge: _, review, ...pair }) => review?.critical ? { ...pair, review: { critical: true } } : pair;

  /** Answer pairs for one task, from a spreadsheet or from the pairs file of the gateway. */
  function answers(text, item, date) {
    if (text.length > limit) throw Error('The file is larger than 16 MB');
    if (text.trimStart().startsWith('{')) {
      const pairs = judge.select(judge.parsePairs(text.trimStart()).map(pair => {
        // The page uses the spelling of the usage file. A mistake under another spelling must not drop out.
        const known = (name, list) => list.find(one => fold(one) === fold(name)) ?? name;
        return { ...pair, task: known(pair.task, [item.task]), currentModel: known(pair.currentModel, [item.current]), candidateModel: known(pair.candidateModel, [item.candidate]), employee: known(pair.employee, item.people) };
      }).filter(pair => pair.task === item.task && pair.currentModel === item.current), item.candidate);
      if (!pairs.length) throw Error('The file has no answers for ' + item.task + ' from ' + item.current + ' and ' + item.candidate);
      // This page decides from what a person reads. Grades of a judge belong to the judge page.
      return pairs.map(ungraded);
    }
    if (text.startsWith('PK') || text.includes('\u0000')) throw Error('This looks like an Excel or Numbers file. Save the table as CSV and open that file');
    const [{ row: head } = { row: [] }, ...lines] = table(text), columns = head.map(name => names[name.toLowerCase().trim().replace(/[ -]+/g, '_')]);
    const known = columns.filter(name => typeof name === 'string');
    if (new Set(known).size !== known.length) throw Error('Use each answer table column only once');
    const missing = ['request', 'current', 'candidate'].filter(name => !columns.includes(name));
    if (missing.length) throw Error('The first line needs the columns request, current_answer and smaller_answer');
    if (!lines.length) throw Error('The file has no answers');
    const seen = new Map();
    return price(lines.map(({ row: line, number }) => {
      const cell = Object.fromEntries(columns.map((name, at) => [name, line[at] ?? ''])), fail = why => { throw Error('Row ' + number + ': ' + why); };
      if (line.length > head.length || line.length <= columns.indexOf('candidate')) fail('check the number of columns');
      if (!cell.request) fail('the request is empty');
      if (!cell.current) fail('the answer of ' + item.current + ' is empty');
      const person = cell.person ? item.people.find(name => fold(name) === fold(cell.person)) ?? cell.person : item.people.length === 1 ? item.people[0] : '';
      if (!person) fail('add a column person, because several people do this task: ' + people(item));
      if (!item.people.includes(person)) fail('"' + person.slice(0, 80) + '" does not do this task in your usage file. It names ' + people(item));
      const when = cell.date || date;
      if (!/^\d{4}-\d\d-\d\d$/.test(when) || !Number.isFinite(Date.parse(when)) || new Date(when).toISOString().slice(0, 10) !== when) fail('write the date as 2026-12-31');
      if (when > date) fail('the date ' + when + ' is in the future');
      const pair = { date: when, employee: person, team: item.rows.find(row => row.employee === person).team, task: item.task, currentModel: item.current, candidateModel: item.candidate,
        messages: [{ role: 'user', content: cell.request }], current: { text: cell.current }, candidate: { text: cell.candidate, ...(!cell.candidate && { error: 'Empty answer' }) } };
      // The same line in two exports is one answer. The same line twice in one file is two.
      const mark = [judge.answerHash(pair), cell.date, person].join(' '), count = (seen.get(mark) ?? 0) + 1;
      seen.set(mark, count);
      return { id: 'read ' + mark + ' ' + count, ...pair };
    }), item);
  }

  /**
   * Answers from a spreadsheet have no measured cost, so each gets its share of the task. Costs can be corrected later, and
   * then every answer changes with them. The shares follow the reading order, because one share of a small cost is less than
   * a micro-dollar. A few answers together still show which model costs less.
   */
  function price(pairs, item) {
    const read = order(pairs).filter(pair => pair.id.startsWith('read ')), shares = new Map(), all = Math.max(1, item.requests);
    const share = (amount, i) => Math.floor(amount * (i + 1) / all) - Math.floor(amount * i / all);
    read.forEach((pair, i) => shares.set(pair, [share(item.cost, i), share(item.candidateCost, i)]));
    const right = pair => { const found = shares.get(pair); return !found || pair.current.costMicros === found[0] && pair.candidate.costMicros === found[1]; };
    if (pairs.every(right)) return pairs;
    return pairs.map(pair => right(pair) ? pair : { ...pair, current: { ...pair.current, costMicros: shares.get(pair)[0] }, candidate: { ...pair.candidate, costMicros: shares.get(pair)[1] } });
  }

  /**
   * Pairs of a newer table. What a person read stays, also when the new table no longer has it. Otherwise somebody
   * could replace the bad answers and turn a no into a yes. New answers come after the old ones in the reading order.
   */
  function renew(old, labels, next, opened) {
    const known = new Map(old.map(pair => [pair.id, pair])), here = new Set(next.map(pair => pair.id)), read = new Set(judge.matchingLabels(old, labels).map(label => label.id));
    for (const pair of next) {
      const prior = known.get(pair.id);
      if (!prior) continue;
      if (judge.answerHash(prior) !== judge.answerHash(pair) || prior.employee !== pair.employee || prior.date !== pair.date && !pair.id.startsWith('read ') ||
          prior.candidate.cut !== pair.candidate.cut || prior.current.cut !== pair.current.cut) throw Error('An answer changed under the same id. Give the new pair a different id');
      const updated = { ...prior, current: pair.current, candidate: pair.candidate };
      if (pair.review?.critical) updated.review = pair.review;
      if (pair.compared) updated.compared = Math.max(prior.compared ?? 1, pair.compared);
      if (pair.tested) updated.tested = [...new Map([...(prior.tested ?? []), ...pair.tested].map(one => [JSON.stringify(one), one])).values()];
      known.set(pair.id, updated);
    }
    // Everything stays up to the question on screen, which nobody can skip. After it, unread answers go, equal ones too.
    // Keeping only the equal ones would add good answers and drop the hard ones.
    const { taken, next: shown } = progress(old, labels), reached = new Set([...taken, shown]);
    const kept = old.filter(pair => !here.has(pair.id) && (reached.has(pair) || read.has(pair.id) || pair.candidate.version || pair.tested || pair.compared)), batch = 1 + Math.max(0, ...old.map(pair => pair.batch ?? 1));
    return { pairs: [...kept, ...next.map(pair => known.get(pair.id) ?? { ...pair, batch, ...(opened && { opened }) })], kept: kept.length };
  }

  const day = text => typeof text === 'string' && /^\d{4}-\d\d-\d\d$/.test(text) && Number.isFinite(Date.parse(text));
  // One file holds the whole state, so that a person can go on another day.
  function pack({ csv, item, pairs, labels, earlier = [], kept = 0, example = false, switched, assumed, returned }) {
    return { csv, earlier, switched, assumed, returned, task: item.task, current: item.current, candidate: item.candidate, pairs, labels, kept, example };
  }
  function save(state, others = []) {
    // Many tasks can come from one usage file. It is stored once.
    const files = [...new Set([state.csv, ...others.map(work => work.csv)])];
    const data = { type: 'infermizer-first-decision', v: 2, ...pack(state), files: files.slice(1), works: others.map(work => ({ ...pack(work), csv: files.indexOf(work.csv) })) };
    return JSON.stringify({ ...data, checksum: judge.hash(JSON.stringify(data)) });
  }
  function open(text) {
    let state;
    try { state = JSON.parse(text); } catch { /* The next line explains it. */ }
    if (state?.type !== 'infermizer-first-decision' || ![1, 2].includes(state.v) || typeof state.csv !== 'string' || !Array.isArray(state.pairs) || !Array.isArray(state.labels) || !Array.isArray(state.earlier ?? []) || !(state.earlier ?? []).every(one => typeof one?.candidate === 'string' && /^\d{4}-\d\d-\d\d$/.test(one.since))) throw Error('This is not a file that this page saved');
    const { checksum, ...data } = state;
    if (state.v === 2 ? checksum !== judge.hash(JSON.stringify(data)) : checksum !== undefined) throw Error('The saved file changed or is incomplete. Open the original file');
    const files = [state.csv, ...(state.files ?? [])], parsed = new Map();
    const works = (state.works ?? []).map(work => unpack({ ...work, csv: files[work.csv] }, parsed));
    return { ...unpack(state), works };
  }
  function unpack(state, parsed = new Map()) {
    if (typeof state.csv !== 'string') throw Error('The saved file misses a usage file');
    if (!parsed.has(state.csv)) parsed.set(state.csv, usage.parse(state.csv));
    const rows = parsed.get(state.csv), item = tasks(rows).find(found => same(state, found));
    if (!item) throw Error('The saved task is not in its usage data');
    const lines = list => list.map(value => JSON.stringify(value)).join('\n');
    const pairs = state.pairs.length ? judge.parsePairs(lines(state.pairs)).map(ungraded) : [];
    if (!pairs.every(pair => same(pair, item))) throw Error('The saved answers belong to another task');
    if (pairs.some(pair => pair.batch !== undefined && (!Number.isSafeInteger(pair.batch) || pair.batch < 1))) throw Error('Invalid reading order');
    if (pairs.some(pair => pair.opened !== undefined && !day(pair.opened))) throw Error('Invalid day of a table');
    const labels = judge.matchingLabels(pairs, judge.parseLabels(lines(state.labels)));
    if (labels.length !== state.labels.length || state.labels.some(one => typeof one.critical !== 'boolean' || !one.hash)) throw Error('A saved label does not match its answer');
    const read = new Set(labels.map(one => one.id));
    for (const pair of order(pairs)) {
      if (!read.delete(pair.id) && !settled(pair)) break;
    }
    if (read.size) throw Error('Saved labels skip an answer in the reading order');
    if (state.switched !== undefined && !(day(state.switched?.date) && Number.isSafeInteger(state.switched.batch) && (state.switched.read === undefined || Number.isSafeInteger(state.switched.read) && state.switched.read >= 0) && (state.switched.back === undefined || typeof state.switched.back.title === 'string' && typeof state.switched.back.text === 'string') && [state.switched.doubt, state.switched.last].every(one => one === undefined || day(one)))) throw Error('The saved switch is not complete');
    if (state.returned !== undefined && !(day(state.returned?.date) && [state.returned.batch, state.returned.times].every(n => Number.isSafeInteger(n) && n > 0))) throw Error('The saved way back is not complete');
    const example = state.v === 1 ? item.task === 'Short team texts' && pairs.some(pair => pair.id.startsWith('sample-')) : state.example;
    return { csv: state.csv, rows, item, pairs, earlier: state.earlier ?? [], labels, kept: state.kept ?? 0, example, switched: state.switched, returned: state.returned, assumed: typeof state.assumed === 'string' || state.assumed === false ? state.assumed : undefined };
  }

  // A fixed but arbitrary order in each table. The answers read so far are then a fair sample of it.
  const order = pairs => pairs.map(pair => ({ pair, hash: judge.answerHash(pair) }))
    .sort((a, b) => (a.pair.batch ?? 1) - (b.pair.batch ?? 1) || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : a.pair.id < b.pair.id ? -1 : 1))
    .map(one => one.pair);
  /** The one version that some answers have while others have none, if there is such a one. */
  function mixedVersion(pairs) {
    const versions = new Set(pairs.map(pair => pair.candidate.version || undefined));
    return versions.size === 2 && versions.has(undefined) ? [...versions].find(Boolean) : undefined;
  }
  /** How many different questions a table asks. Rows that differ only in numbers, spaces or capitals ask the same one. */
  const questions = pairs => new Set(pairs.map(pair => pair.messages?.length ? compare.family(pair.messages) : pair.id)).size;
  const swapped = pair => parseInt(judge.answerHash(pair).slice(-1), 16) % 2 === 1;
  // An equal answer passes and a failed call fails without a reader.
  const settled = pair => compare.decide(pair).outcome !== 'unscored';

  // The page replaces the whole list on each import. Between clicks only labels change.
  const prepare = pairs => ({ list: order(pairs).map(pair => ({ pair, outcome: compare.decide(pair).outcome })),
    matched: new WeakSet(), records: new Map() });

  function matching(pairs, labels, prepared) {
    if (!prepared) return judge.matchingLabels(pairs, labels);
    const fresh = labels.filter(label => !prepared.matched.has(label));
    for (const label of judge.matchingLabels(pairs, fresh)) prepared.matched.add(label);
    return labels.filter(label => prepared.matched.has(label));
  }

  /** Only the fixed order can add passes. A known failure counts even beyond a gap. */
  function progress(pairs, labels, prepared) {
    const read = new Map(matching(pairs, labels, prepared).map(label => [label.id, label])), taken = [];
    let next, left = 0, count = 0, broken = 0;
    for (const { pair, outcome } of (prepared ?? prepare(pairs)).list) {
      const label = read.get(pair.id);
      if (label) {
        if (!next || label.critical || label.choice === 'current') { taken.push(pair); count++; }
      } else {
        if (outcome === 'unscored') { next ??= pair; left++; }
        else if (!next || outcome === 'fail') { taken.push(pair); if (outcome === 'fail') broken++; }
      }
    }
    return { taken, next, read: count, settled: taken.length - count, broken, left };
  }

  // Trials belong to the task, even when another person tried a model or the
  // gateway put its comparison list on a pair we have not reached yet.
  function trials(rows, item, pairs, earlier, assumed) {
    const tested = new Map();
    let planned = 1, first = pairs[0].date;
    function add(candidate, version, since) {
      const key = JSON.stringify([candidate, version]);
      if (!tested.has(key) || since < tested.get(key).since) tested.set(key, { candidate, version, since });
    }
    for (const pair of pairs) {
      if (pair.date < first) first = pair.date;
      add(item.candidate, pair.candidate.version || assumed, pair.date);
      planned = Math.max(planned, pair.compared ?? 1);
      for (const one of pair.tested ?? []) add(one.candidate, one.version, one.since);
    }
    // The reader knows the order even if the spreadsheet dates tie or go backwards.
    const before = new Date(Date.parse(first) - 86400000).toISOString().slice(0, 10);
    for (const one of earlier) add(one.candidate, one.version, one.since < first ? one.since : before);
    for (const row of rows) {
      if (row.task !== item.task || row.current !== item.current) continue;
      planned = Math.max(planned, row.compared ?? 1);
      if (row.checked && (row.candidate !== item.candidate || row.version)) add(row.candidate, row.version, row.date);
    }
    return { tested: [...tested.values()], planned };
  }

  // Totals can stop a switch for the task or for one person. Never add them to
  // the supporting checks. Keep an older version's critical failures as well.
  function vetoes(item, pairs, input, limits) {
    const named = [...item.rows, ...pairs].filter(row => row.candidateModel ? row.candidate.version : row.version);
    const latest = named.reduce((day, row) => row.date > day ? row.date : day, '');
    const versions = new Set(named.filter(row => row.date === latest).map(row => row.candidateModel ? row.candidate.version : row.version));
    const active = (input.views ?? [input]).map(view => view.version);
    const newer = [...versions].find(version => !active.includes(version));
    const critical = sum(item.rows, 'critical');
    if (newer) return { critical, dailyTotals: { checked: 0, passed: 0, newer } };
    const groups = new Map();
    for (const row of item.rows) {
      if (!row.checked || row.version && !versions.has(row.version)) continue;
      const day = versions.size && !row.version ? { ...row, passed: 0 } : row;
      for (const key of [undefined, row.employee]) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(day);
      }
    }
    for (const checkDays of groups.values()) {
      const dailyTotals = { checked: sum(checkDays, 'checked'), passed: sum(checkDays, 'passed'), checkDays, totalsOnly: true };
      const verdict = engine.decide(dailyTotals, limits);
      if (verdict.hold || verdict.status === 'Below quality target') return { critical, dailyTotals };
    }
    return { critical };
  }

  // A click changes one check. Reuse the others until a new table is opened.
  // Always rebuild the task decision from all the checks, including repeats.
  function records(taken, labels, planned, prepared) {
    if (!prepared) return checks.parse(judge.checksFile(taken, labels, { planned, bare: true }));
    const byId = new Map(labels.map(label => [label.id, label]));
    return taken.flatMap((pair, index) => {
      const label = byId.get(pair.id), cached = prepared.records.get(pair);
      if (cached && cached.label === label) return cached.lines;
      const lines = checks.parse(judge.checksFile([pair], label ? [label] : [], { planned, bare: true }));
      if (index) prepared.records.set(pair, { label, lines });
      return lines;
    });
  }

  /** What each counted answer was, once. A warning of the gateway and a rejection are one bad answer. */
  const tally = (taken, given, late, assumed) => taken.map(pair => {
    const label = given.get(pair.id), serious = Boolean(pair.review?.critical || label?.critical);
    const kind = serious || label?.choice === 'current' ? 'rejected' : label ? 'good' : compare.decide(pair).outcome === 'fail' ? 'failed' : 'equal';
    return { date: pair.date, batch: pair.batch ?? 1, version: pair.candidate.version || assumed, ...(late.has(pair.id) && { late: true }), ...(pair.opened && { opened: pair.opened }), kind, serious, question: compare.family(pair.messages?.length ? pair.messages : [{ role: 'user', content: pair.id }]) };
  });

  // Answers opened after a switch are news, also with an old date beside them. Without this, an old date would hide them
  // behind the good answers from before.
  const dated = new WeakMap();
  function fresh(pair, switched, late) {
    if (!switched || (pair.batch ?? 1) <= switched.batch && !late.has(pair.id) || pair.date >= switched.date) return pair;
    if (!dated.has(pair)) dated.set(pair, { ...pair, date: pair.opened > switched.date ? pair.opened : switched.date });
    return dated.get(pair);
  }

  /**
   * A fall after a switch is not made good by the many good answers from before it. So another yes needs its evidence from
   * the tables after the way back alone, from new questions with new dates. A bad answer counts in any case. Each further try has a smaller share of the allowed chance of a wrong yes.
   */
  const again = new WeakMap();
  const asks = pair => pair.messages?.length ? compare.family(pair.messages) : pair.id;
  function retried(rows, item, pairs, labels, limits, earlier, assumed, { batch, times, date }) {
    let known = again.get(pairs);
    if (known?.batch !== batch) {
      const later = pairs.filter(pair => (pair.batch ?? 1) > batch), asked = new Set(pairs.filter(pair => (pair.batch ?? 1) <= batch).map(asks));
      again.set(pairs, known = { batch, later, old: new Set(later.filter(pair => pair.date < date || asked.has(asks(pair)))) });
    }
    const bad = new Set(labels.filter(label => label.critical || label.choice === 'current').map(label => label.id)), counts = pair => !known.old.has(pair) || bad.has(pair.id) || pair.review?.critical || compare.decide(pair).outcome === 'fail';
    const size = known.old.size && [...known.old].filter(counts).length;
    if (known.size !== size) { const list = known.later.filter(counts); Object.assign(known, { size, list, prepared: prepare(list) }); }
    const { list, prepared } = known, strict = { ...limits, alpha: (limits.alpha ?? 0.05) / (times + 1) }, ids = new Set(list.map(pair => pair.id));
    if (!list.length) return false;
    // The words know only the usual share, so the decision itself has to be a yes too.
    const result = decide(rows, item, list, labels.filter(label => ids.has(label.id)), strict, earlier, prepared, assumed);
    return result.item.status === 'Recommend' && say(result, limits).tone === 'go';
  }

  /** Decide once for all people, with the same single checks as the judge. */
  function decide(rows, item, pairs, labels, limits = engine.policy, earlier = [], prepared, assumed, switched, returned) {
    const { taken: found, next, ...counts } = progress(pairs, labels, prepared), late = new Set(switched?.read === undefined ? [] : labels.slice(switched.read).map(label => label.id)), taken = found.map(pair => fresh(pair, switched, late));
    const base = { task: item.task, current: item.current, candidate: item.candidate, cost: item.cost, candidateCost: item.candidateCost, requests: item.requests,
      employee: item.people.join(', '), team: '', ending: engine.notices(item.current, item.candidate) };
    const warnings = new Set(taken.filter(pair => pair.review?.critical).map(pair => pair.id));
    if (warnings.size) labels = labels.map(label => warnings.has(label.id) ? { ...label, critical: true } : label);
    const given = new Map(matching(pairs, labels, prepared).map(label => [label.id, label]));
    let data, input = { checked: 0, passed: 0, critical: 0 };
    if (taken.length) {
      const { tested, planned } = trials(rows, item, pairs, earlier, assumed);
      taken[0] = { ...taken[0], tested };
      data = records(taken, labels, planned, prepared);
      // A person said that the answers without a version came from this one.
      if (assumed) data = checks.assume(data, assumed);
      [input] = checks.inputs(data, limits);
    }
    const { critical, dailyTotals } = vetoes(item, pairs, input, limits);
    const measured = taken.some(pair => !pair.id.startsWith('read '));
    const priced = view => ({ ...view, ...base, dailyTotals, totalsCritical: critical, critical: Math.max(view.critical, critical),
      candidateCost: measured ? checks.price(item, view) : item.candidateCost });
    const result = priced(input);
    if (input.views) result.views = input.views.map(priced);
    Object.assign(result, engine.decide(result, limits));
    const waiting = returned && result.status === 'Recommend' && !retried(rows, item, pairs, labels, limits, earlier, assumed, returned) ? returned.date : undefined;
    const simple = result.status === 'More samples needed' && !measured && !result.repeated &&
      new Set(pairs.map(pair => compare.family(pair.messages))).size === pairs.length;
    // The file says what this page says, with a no from the usage file and with answers that must still be read.
    const file = (words = say({ item: result, waiting, returned: returned?.date, ...counts }, limits), made) => data && checks.file(data, [
      ...(words.tone === 'go' ? [] : [{ status: words.tone === 'stop' ? checks.noes.includes(result.status) ? result.status : 'Go back' : ['Recommend', 'Cost unknown'].includes(result.status) ? 'On hold' : result.status, reason: words.decision + '. ' + words.reason }]),
      ...(dailyTotals ? [{ status: 'Totals disagree', veto: true, reason: 'The usage file and the single checks disagree.' }] : []),
      ...(critical ? [{ status: 'Critical failure', veto: true, reason: 'The usage file records ' + critical + ' serious mistake' + (critical === 1 ? '' : 's') + ' for this task.' }] : [])
    ].map(one => ({ task: item.task, current: item.current, candidate: item.candidate, ...one })), made && { writer: 'First decision', made });
    return { item: result, waiting, returned: returned?.date, export: file, get file() { return file(); }, next, ...counts, get answers() { return tally(found, given, late, assumed); }, shortest: simple && !returned ? engine.fewest(result, limits) : null };
  }

  const first = 10;
  /**
   * The decision in words. Equal answers need no reader, so a table can look good before anybody read a line.
   * As long as answers that differ are waiting, a person reads some of them first. This can only delay a yes.
   */
  function say({ item, read, left, settled, waiting, returned }, limits = engine.policy) {
    const text = explain(item, limits);
    if (item.totalsCritical) text.reason = 'The usage file records ' + item.totalsCritical + ' serious mistake' + (item.totalsCritical === 1 ? '' : 's') + ' for this task.' + (item.critical > item.totalsCritical ? ' The reader marked ' + item.critical + ' here.' : '');
    if (waiting && text.tone === 'go') return { ...text, tone: 'wait', decision: 'Not yet', reason: item.candidate + ' got worse after the switch, and the requests went back. The answers from before the way back on ' + waiting + ' do not count for another yes, and old questions do not either.',
      changes: 'Find the cause first. Then read new answers in step 3. They alone must support a yes, and a second try needs more of them.' };
    if (returned && text.tone === 'wait') text.changes = 'More good answers to new requests. The answers from before the way back on ' + returned + ' do not count for another yes.';
    const more = Math.min(first - read, left);
    if (text.tone !== 'go' || more <= 0) return text;
    return { ...text, tone: 'wait', decision: 'Read ' + (more === 1 ? 'one more answer' : more + ' more answers') + ' first', reason: settled + ' of the ' + item.checked + ' answers so far are good because both models said the same. '
      + left + ' that differ are still unread, and a mistake would be there.', changes: 'Read on in step 3.' };
  }

  /** Answers that a person accepted although their numbers are not the ones of today's answer. */
  function doubtful(pairs, labels, prepared) {
    const known = new Map(matching(pairs, labels, prepared).map(label => [label.id, label]));
    return pairs.filter(pair => known.has(pair.id) && known.get(pair.id).choice !== 'current' && !known.get(pair.id).critical)
      .map(pair => ({ request: request(pair), current: words(pair.current), candidate: words(pair.candidate), note: compared.words(compared.compare(words(pair.current), words(pair.candidate)), 'today’s answer', 'the new one') }))
      .filter(one => one.note);
  }

  /** For a chat window. The table fits the one that this page opens. */
  const prompt = `Below are requests, one per line. Answer each one as if it was the only one, in the way you would answer a real customer or colleague. Do not compare them and do not leave one out.

Give me a table in CSV with the columns request, smaller_answer. Copy each request exactly. Put every field in double quotes, and write a double quote inside a field as two.

Requests:`;

  /** What to ask a colleague for, when the cost or the answers are missing. */
  const wanted = `Can a smaller AI model do one of our tasks? Please send me:

1. The task, the model we use for it, and a smaller model to test.
2. How many requests this task had last month, and what they cost. The usage page of our provider shows both for each model. If several tasks share a model, estimate the part of this task.
3. What the same requests would cost with the smaller model. Multiply the tokens on the invoice by its price list.
4. A table with about 60 real requests, and never fewer than 40, taken at random from different days. Do not leave out the hard ones. The columns are request, current_answer and smaller_answer. Give both models the same instruction.

Remove names, bank details and other private data first, and ask before you give company text to another model.`;

  // The spaces in a JSON answer can give away the model, so both sides are written in one way.
  function tidy(text) {
    if (!/^\s*[{[]/.test(text ?? '')) return text;
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  }
  const words = answer => [tidy(answer.text), ...(answer.tools || []).map(call => 'Tool call: ' + call.name + ' ' + (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments)))]
    .filter(Boolean).join('\n') || '(empty answer)';
  const request = pair => (pair.messages || []).map(({ content }) => typeof content === 'string' ? content : JSON.stringify(content)).join('\n\n') || '(not stored)';

  /** The answers of the smaller model that a person rejected, serious mistakes first. */
  function rejected(pairs, labels, prepared) {
    const known = new Map(matching(pairs, labels, prepared).map(label => [label.id, label]));
    const serious = pair => pair.review?.critical || known.get(pair.id)?.critical === true;
    const bad = pair => serious(pair) || known.get(pair.id)?.choice === 'current';
    return (prepared ? prepared.list.map(one => one.pair).filter(bad) : order(pairs.filter(bad)))
      .map(pair => ({ serious: serious(pair), request: request(pair), current: words(pair.current), candidate: words(pair.candidate) }))
      .sort((a, b) => b.serious - a.serious);
  }

  /** One page for the person who is responsible for the task. `text` is the decision in words from src/explain.js. */
  function report({ item, read, settled }, text, { pairs, labels, earlier = [], kept = 0 }, usd) {
    const bad = rejected(pairs, labels), doubt = doubtful(pairs, labels), safe = value => String(value).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/([\\`*_[\]|#])/g, '\\$1');
    const quote = value => value.split('\n').map(line => '> ' + safe(line)).join('\n'), dates = pairs.map(pair => pair.date).sort();
    return ['# ' + safe(item.task) + ': can ' + safe(item.candidate) + ' replace ' + safe(item.current) + '?', '', '**' + safe(text.decision) + '.** ' + safe(text.reason), '',
      ...(text.changes ? ['- What would change it: ' + safe(text.changes)] : []), '- Cost of ' + item.requests.toLocaleString('en-US') + ' requests: ' + usd(item.cost) + ' with ' + safe(item.current) + ', ' + usd(item.candidateCost) + ' with ' + safe(item.candidate),
      '- Somebody typed these costs or took them from a usage file. The saving is only as right as they are.', '- Read by a person: ' + read + '. Decided by a fixed rule, because both answers were equal, or one was missing or had a wrong form: ' + settled, '- Answers added: ' + dates[0] + (dates[0] === dates.at(-1) ? '' : ' to ' + dates.at(-1)),
      ...(kept ? ['- ' + kept + ' answers are no longer in the newest table. They stay in the reading list.'] : []),
      ...(earlier.length ? ['- Tried before for this task: ' + earlier.map(one => safe(one.candidate + (one.version ? ' (' + one.version + ')' : ''))).join(', ') + '. Each further try needs stronger evidence.'] : []), '',
      'The person did not see which model wrote which answer. “Good enough” means at least as good as the answer of ' + safe(item.current) + '. InferMizer is a prototype. A person must decide.', '',
      ...(doubt.length ? ['## Accepted answers with other numbers (' + doubt.length + ')', '', 'Look at these again before anybody signs.', '',
        ...doubt.slice(0, 50).flatMap((one, i) => ['### ' + (i + 1) + '. ' + safe(one.note), '', 'Request:', '', quote(one.request), '', safe(item.current) + ':', '', quote(one.current), '', safe(item.candidate) + ':', '', quote(one.candidate), '']), ...(doubt.length > 50 ? ['And ' + (doubt.length - 50) + ' more.', ''] : [])] : []),
      '## Rejected answers of ' + safe(item.candidate) + ' (' + bad.length + ')', '', ...(bad.length ? [] : ['None.', '']),
      ...bad.slice(0, 50).flatMap((one, i) => ['### ' + (i + 1) + '. ' + (one.serious ? 'Serious mistake' : 'Worse than today'), '', 'Request:', '', quote(one.request), '', safe(item.current) + ':', '', quote(one.current), '', safe(item.candidate) + ':', '', quote(one.candidate), '']),
      ...(bad.length > 50 ? ['And ' + (bad.length - 50) + ' more.', ''] : [])].join('\n');
  }

  /** For a switch in the provider's settings or in the own code. This page cannot see such a switch. */
  const checklist = ({ current, candidate, task }) => [
    'Before you start, write down three names: who may order the way back, who does it, and where people report a bad answer.',
    'Find the place where the model name for “' + task + '” is set. Your provider may use longer names than ' + current + ' and ' + candidate + '. Note the old name, and how long a change takes to work.',
    'Make sure that both models get the same instruction and the same settings, such as the length limit. If a call to ' + candidate + ' fails, the request must go to ' + current + '.',
    'In a copy of your system, away from real requests, send every tenth request to ' + candidate + '. A developer can do that with one line of code. If that is not possible, plan to move one team or one day a week. Keep a note of which model gave each answer.',
    'Try the way back in the same copy: undo the share, and check that ' + current + ' answers every request again.',
    'Now start the share for real requests, and read the first answers of ' + candidate + ' on the same day.',
    'Write the date and the share where the next person will look for them. Enter the date below, so that the weekly check can count from it.',
    'Each week, take 25 requests of this task at random, from all of them and not only from the share that moved. Ask the model that did not answer each one, so that you have both answers. Use the empty table of step 3. Its columns are request, current_answer, smaller_answer and date.',
    'After one serious mistake, go back on the same day. Then correct the answers that people already received.',
    'Go to half and then to all requests only after a full week in which step 5 asked for no extra answers and did not say “Go back”.'];

  return { price, doubtful, prompt, checklist, say, wanted, words, request, rejected, report, template, table, tasks, typed, answers, renew, save, open, order, questions, mixedVersion, fold, prepare, swapped, progress, decide, limit };
})();
if (typeof module !== 'undefined') module.exports = InferStart;
