// The guided page start.html: a cost, one task, answers that a person reads, and the decision.
// Everything here is pure. src/start-ui.js draws it.
const InferStart = (() => {
  const load = (name, file) => typeof name !== 'undefined' ? name : require(file);
  const engine = load(typeof InferEngine !== 'undefined' ? InferEngine : undefined, './engine');
  const judge = load(typeof InferJudge !== 'undefined' ? InferJudge : undefined, './judge');
  const usage = load(typeof InferUsage !== 'undefined' ? InferUsage : undefined, './usage');
  const compare = load(typeof InferCompare !== 'undefined' ? InferCompare : undefined, './compare');
  const limit = 16 * 1024 * 1024;
  const template = 'request,current_answer,smaller_answer,person,date\n'
    + '"Where is order 5100?","It left our warehouse today and arrives on Friday.","Order 5100 is on its way. It arrives on Friday.",,\n';
  const names = { request: 'request', prompt: 'request', question: 'request', current_answer: 'current', current: 'current',
    smaller_answer: 'candidate', candidate_answer: 'candidate', candidate: 'candidate', person: 'person', employee: 'person', date: 'date' };
  const same = (a, b) => a.task === b.task && (a.current ?? a.currentModel) === (b.current ?? b.currentModel) && (a.candidate?.text === undefined ? a.candidate : a.candidateModel) === b.candidate;
  const sum = (list, field) => list.reduce((total, row) => total + row[field], 0);

  // A spreadsheet export. A quoted field can hold several lines, commas and doubled quotes.
  function table(text) {
    const source = text.replace(/^\uFEFF/, ''), head = source.slice(0, source.search(/\r?\n|$/));
    const comma = [',', ';', '\t'].reduce((best, c) => head.split(c).length > head.split(best).length ? c : best);
    const rows = [[]];
    let value = '', quoted = false;
    const next = () => { rows.at(-1).push(value.trim()); value = ''; };
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (quoted) {
        if (c !== '"') value += c;
        else if (source[i + 1] === '"') { value += '"'; i++; }
        else quoted = false;
      } else if (c === '"' && !value.trim()) { value = ''; quoted = true; }
      else if (c === comma) next();
      else if (c === '\n') { next(); rows.push([]); }
      else if (c !== '\r') value += c;
    }
    if (quoted) throw Error('A quote in the file never ends');
    next();
    return rows.filter(row => row.some(Boolean));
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

  /** One task that somebody types, as a row of a usage file. The money is for all requests together. */
  function typed({ task, current, candidate, requests, cost, candidateCost }, date) {
    const cell = value => '"' + String(value).trim().replaceAll('"', '""') + '"';
    return usage.parse(usage.header + '\n' + [date, 'Team', 'Team', cell(task), cell(current), cell(candidate), requests, cost, candidateCost, 0, 0, 0].join(','));
  }

  const people = item => item.people.length > 4 ? item.people.slice(0, 4).join(', ') + ' and ' + (item.people.length - 4) + ' more' : item.people.join(', ');

  /** Answer pairs for one task, from a spreadsheet or from the pairs file of the gateway. */
  function answers(text, item, date) {
    if (text.length > limit) throw Error('The file is larger than 16 MB');
    if (text.trimStart().startsWith('{')) {
      const pairs = judge.parsePairs(text).filter(pair => same(pair, item));
      if (!pairs.length) throw Error('The file has no answers for ' + item.task + ' from ' + item.current + ' and ' + item.candidate);
      // This page decides from what a person reads. Grades of a judge belong to the judge page.
      return pairs.map(({ judge: _, review, ...pair }) => pair);
    }
    const [head = [], ...lines] = table(text), columns = head.map(name => names[name.toLowerCase().trim().replace(/[ -]+/g, '_')]);
    const missing = ['request', 'current', 'candidate'].filter(name => !columns.includes(name));
    if (missing.length) throw Error('The first line needs the columns request, current_answer and smaller_answer');
    if (!lines.length) throw Error('The file has no answers');
    const seen = new Map(), cost = { current: Math.floor(item.cost / item.requests), candidate: Math.ceil(item.candidateCost / item.requests) };
    return lines.map((line, i) => {
      const cell = Object.fromEntries(columns.map((name, at) => [name, line[at] ?? ''])), fail = why => { throw Error('Row ' + (i + 2) + ': ' + why); };
      if (!cell.request) fail('the request is empty');
      if (!cell.current) fail('the answer of ' + item.current + ' is empty');
      const person = cell.person || (item.people.length === 1 ? item.people[0] : '');
      if (!person) fail('add a column person, because several people do this task: ' + people(item));
      if (!item.people.includes(person)) fail('"' + person.slice(0, 80) + '" does not do this task in your usage file. It names ' + people(item));
      const when = cell.date || date;
      if (!/^\d{4}-\d\d-\d\d$/.test(when) || !Number.isFinite(Date.parse(when)) || new Date(when).toISOString().slice(0, 10) !== when) fail('write the date as 2026-12-31');
      const pair = { date: when, employee: person, team: item.rows.find(row => row.employee === person).team, task: item.task, currentModel: item.current, candidateModel: item.candidate,
        messages: [{ role: 'user', content: cell.request }], current: { text: cell.current, costMicros: cost.current }, candidate: { text: cell.candidate, costMicros: cost.candidate } };
      // The same line in two exports is one answer. The same line twice in one file is two.
      const mark = judge.answerHash(pair) + when + person, count = (seen.get(mark) ?? 0) + 1;
      seen.set(mark, count);
      return { id: 'read-' + judge.answerHash(pair) + '-' + when + '-' + person + '-' + count, ...pair };
    });
  }

  // A fixed but arbitrary order. The answers read so far are then a fair sample of the file.
  const order = pairs => [...pairs].sort((a, b) => judge.answerHash(a) < judge.answerHash(b) ? -1 : judge.answerHash(a) > judge.answerHash(b) ? 1 : a.id < b.id ? -1 : 1);
  const swapped = pair => parseInt(judge.answerHash(pair).slice(-1), 16) % 2 === 1;
  // An equal answer passes and a failed call fails without a reader.
  const settled = pair => compare.decide(pair).outcome !== 'unscored';

  /** The answers that count so far: everything in the fixed order before the first unread one. */
  function progress(pairs, labels) {
    const read = new Set(judge.matchingLabels(pairs, labels).map(label => label.id)), list = order(pairs);
    const at = list.findIndex(pair => !read.has(pair.id) && !settled(pair)), taken = at < 0 ? list : list.slice(0, at);
    return { taken, next: list[at], read: taken.filter(pair => read.has(pair.id)).length, settled: taken.filter(pair => !read.has(pair.id)).length,
      left: at < 0 ? 0 : list.slice(at).filter(pair => !read.has(pair.id) && !settled(pair)).length };
  }

  /** The fewest further good answers that could lead to an approval, or null when 500 are not enough. */
  function shortest(item, limits) {
    for (let more = 1; more <= 500; more++) {
      const checked = item.checked + more, passed = item.passed + more;
      if (checked >= limits.minimum && engine.sequence(passed, checked, 0.05 / (item.penalty ?? 1)).low >= limits.threshold) return more;
    }
    return null;
  }

  /**
   * The decision for the task over all people. It uses the rule of the judge page and the gateway. What the
   * usage file already knows still counts: compared candidates, critical failures, falls and newer versions.
   */
  function decide(rows, item, pairs, labels, limits = engine.policy) {
    const { taken, next, ...counts } = progress(pairs, labels);
    const base = { task: item.task, current: item.current, candidate: item.candidate, cost: item.cost, candidateCost: item.candidateCost, requests: item.requests,
      employee: item.people.join(', '), team: '', ending: engine.notices(item.current, item.candidate) };
    const file = taken.length ? judge.checksFile(taken, labels) : undefined;
    const joined = file ? usage.addChecks(rows, file).rows : rows, mine = engine.analyze(joined, { limits }).workloads.filter(row => same(row, item));
    const own = file && judge.assess(taken, labels).decisions.find(row => same(row, item));
    let result = { ...base, checked: 0, passed: 0, critical: 0 };
    if (own) {
      const most = mine.reduce((best, row) => (row.tested?.length ?? 0) > (best.tested?.length ?? 0) ? row : best, own);
      result = { ...own, ...base, tested: most.tested, planned: Math.max(...mine.map(row => row.planned ?? 1), own.planned ?? 1) };
    }
    Object.assign(result, engine.decide(result, limits));
    const block = mine.find(row => row.status === 'Critical failure') ?? mine.find(row => row.status === 'Totals disagree');
    if (block && result.status !== 'Critical failure') result = { ...block, ...base };
    return { item: result, file, next, ...counts, shortest: result.status === 'More samples needed' ? shortest(result, limits) : null };
  }

  return { template, table, tasks, typed, answers, order, swapped, progress, decide, limit };
})();
if (typeof module !== 'undefined') module.exports = InferStart;
