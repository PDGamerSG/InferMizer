const InferUsage = (() => {
  const header = 'date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical';
  const several = header + ',compared'; // For checks of several candidates, of which the file holds one.
  const versioned = several + ',version';
  const limit = 8 * 1024 * 1024;

  function split(line) {
    // Deliberately accept only single-line fields. Support CSV quotes and escaped quotes.
    const fields = [];
    let value = '', quoted = false, closed = false;
    for (let i=0; i<line.length; i++) {
      const c = line[i];
      if (quoted) {
        if (c !== '"') value += c;
        else if (line[i+1] === '"') { value += '"'; i++; }
        else { closed = true; quoted = false; }
      } else if (c === ',') {
        fields.push(value.trim());
        value = '';
        closed = false;
      } else if (closed || (c === '"' && value)) throw Error('Malformed quotes');
      else if (c === '"') quoted = true;
      else value += c;
    }
    if (quoted) throw Error('Unclosed quote');
    return fields.concat(value.trim());
  }

  function number(text, money = false) {
    const pattern = money ? /^\d{1,9}(\.\d{1,6})?$/ : /^\d{1,9}$/;
    if (!pattern.test(text)) throw Error(money ? 'Invalid USD amount' : 'Invalid count');
    return money ? Math.round(Number(text)*1e6) : Number(text);
  }

  function parse(text) {
    if (text.length > limit) throw Error('File exceeds 8 MiB');
    const lines = text.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
    const first = split(lines.shift()).join(','), width = first === versioned ? 14 : first === several ? 13 : 12;
    if (![header, several, versioned].includes(first)) throw Error('Use the column order in the template');
    if (!lines.length || lines.length>50000) throw Error('Include 1 to 50,000 daily records');
    const seen = new Set(), teams = new Map(), spell = (typeof InferEngine !== 'undefined' ? InferEngine : require('./engine')).names();
    let total = 0;
    return lines.map((line,i) => {
      try {
        const fields = split(line);
        if (fields.length !== width) throw Error('Expected ' + width + ' columns');
        const [date,,team,,,,n,costUSD,altUSD,s,p,f,m = '1',version] = fields, raw = [fields[1], fields[3], fields[4], fields[5]];
        if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
            new Date(date).toISOString().slice(0,10)!==date) throw Error('Invalid calendar date');
        for (const label of [team, ...raw]) {
          if (!label || label.length>80 || /^[=+@-]|[\x00-\x1f\x7f]/.test(label)) throw Error('Invalid label');
        }
        // Two spellings of one name are one name. The first one in the file is kept.
        const [employee, task, current, candidate] = [spell.person(raw[0]), spell.task(raw[1]), spell.model(raw[2]), spell.model(raw[3])];
        if (version && (version.length > 256 || /^[=+@-]|[\x00-\x1f\x7f]/.test(version))) throw Error('Invalid candidate version');
        if (current===candidate) throw Error('Choose two different models');
        const personDay = JSON.stringify([employee, date]);
        if (teams.has(personDay) && teams.get(personDay)!==team) throw Error('Use one team per employee on each day');
        teams.set(personDay,team);
        const key = JSON.stringify([date,employee,task,current]);
        if (seen.has(key)) {
          const other = raw.findIndex((name, at) => name !== [employee, task, current, candidate][at]);
          throw Error(other < 0 ? 'Duplicate daily workload' : '“' + raw[other] + '” and “' + [employee, task, current, candidate][other] + '” are the same name. Add these two rows of one day together');
        }
        seen.add(key);
        const [requests,checked,passed,critical,compared]=[n,s,p,f,m].map(x=>number(x));
        if (compared < 1 || compared > 100) throw Error('Invalid number of compared models');
        if (!requests || checked>requests || passed+critical>checked) throw Error('Inconsistent request or evaluation counts');
        const cost = number(costUSD,true), candidateCost = number(altUSD,true);
        total += cost + candidateCost;
        if (!Number.isSafeInteger(total)) throw Error('Amounts exceed supported precision');
        return { date,employee,team,task,current,candidate,requests,cost,candidateCost,checked,passed,critical,totalsOnly:true,...(compared > 1 && { compared }),...(version && { version }) };
      } catch (err) { throw Error('Row '+(i+2)+' — '+err.message); }
    });
  }

  // Keep checks by their own date. Only the spend and request counts belong to usage days.
  function addChecks(rows, checks) {
    if (typeof checks === 'string' || checks[0]?.type) {
      const reader = typeof InferChecks !== 'undefined' ? InferChecks : require('./checks');
      return reader.add(rows, checks);
    }
    const spell = (typeof InferEngine !== 'undefined' ? InferEngine : require('./engine')).names();
    const named = row => ({ ...row, employee: spell.person(row.employee), task: spell.task(row.task), current: spell.model(row.current), candidate: spell.model(row.candidate) });
    rows.forEach(named); // The names of the usage file come first.
    checks = checks.map(named);
    const key = row => JSON.stringify([row.employee, row.task, row.current, row.candidate]);
    const next = rows.map(row => ({ ...row })), groups = new Map(), found = new Map();
    if (rows.records) next.records = rows.records;
    for (const row of next) groups.has(key(row)) ? groups.get(key(row)).push(row) : groups.set(key(row), [row]);
    const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
    const saved = day => day.checkDays ?? (day.checked || day.version ? [day] : []);
    const version = engine.versions([...rows.flatMap(saved), ...checks]);
    for (const row of checks) if (row.checked || row.version) {
      if (!found.has(key(row))) found.set(key(row), []);
      found.get(key(row)).push(row);
    }
    const result = { rows: next, workloads: 0, checks: 0, already: 0, critical: 0, unknown: 0, estimate: 0, measured: 0 };
    const sum = (list, field) => list.reduce((total, row) => total + row[field], 0);
    const unmatched = new Map((rows[0]?.unmatched ?? []).map(row => [key(row) + row.date, row]));
    for (const [id, list] of found) {
      if (groups.has(id)) continue;
      result.unknown += sum(list, 'checked');
      for (const row of list) if (row.critical) {
        const old = unmatched.get(id + row.date);
        if (!old || old.critical < row.critical) unmatched.set(id + row.date, row);
        result.unmatched = (result.unmatched ?? 0) + row.critical;
      }
    }
    if (unmatched.size && next.length) next[0].unmatched = [...unmatched.values()];
    for (const [id, days] of groups) {
      const list = found.get(id) ?? [];
      if (!list.length && !days.some(day => day.checkDays)) continue;
      days.sort((a, b) => a.date.localeCompare(b.date));
      const daily = new Map(), slot = day => JSON.stringify([day.date, day.version]);
      for (const day of days) {
        const { date, checked, passed, critical, compared, version, candidate } = day;
        for (const item of day.checkDays ?? (checked || version ? [{ date, checked, passed, critical, compared, version, candidate }] : [])) daily.set(slot(item), item);
      }
      let added = false, repeated = false;
      for (const item of list) {
        const old = daily.get(slot(item));
        if (!old) {
          daily.set(slot(item), item);
          result.checks += item.checked;
          result.critical += item.critical;
          added = true;
          continue;
        }
        // Overlapping daily totals cannot establish that any extra passes
        // are independent. Merge with min/max, never with the last file.
        const passed = Math.min(old.passed, item.passed), critical = Math.max(old.critical, item.critical);
        const checked = passed + Math.max(old.checked - old.passed, item.checked - item.passed);
        const compared = Math.max(old.compared ?? 1, item.compared ?? 1);
        const ratio = row => row.cost ? row.candidateCost / row.cost : Infinity;
        const dearer = old.requests && (ratio(item) > ratio(old) || ratio(item) === ratio(old) &&
          (item.cost > old.cost || item.cost === old.cost && item.requests > old.requests));
        const overlap = old.overlap || Boolean(old.requests && ['requests','cost','candidateCost','checked','passed','critical'].some(k => item[k] !== old[k]));
        if (checked === old.checked && passed === old.passed && critical === old.critical && compared === (old.compared ?? 1) && !dearer && overlap === Boolean(old.overlap)) {
          repeated = true;
          continue;
        }
        daily.set(slot(item), { ...(dearer ? item : old), checked, passed, critical, compared, overlap });
        result.critical += critical - old.critical;
        result.revised = (result.revised ?? 0) + 1;
      }
      if (repeated) result.already++;
      if (added) result.workloads++;
      const ordered = [...daily.values()].sort((a, b) => slot(a).localeCompare(slot(b)));
      const priced = ordered.filter(item => item.requests && version(item) === 'current'), paid = sum(priced, 'cost');
      const ratio = paid && sum(priced, 'requests') >= 20 ? sum(priced, 'candidateCost') / paid : null;
      for (const day of days) {
        day.checked = day.passed = day.critical = 0;
        day.checkDays = [];
        day.estimate ??= day.candidateCost;
        day.candidateCost = ratio === null ? day.estimate : Math.round(day.cost * ratio);
        if (!Number.isSafeInteger(day.candidateCost)) throw Error('Measured cost exceeds supported precision');
        if (list.length && ratio !== null && (added || !repeated)) {
          result.estimate += day.estimate;
          result.measured += day.candidateCost;
        }
      }
      let index = 0;
      for (const item of ordered) {
        while (days[index + 1]?.date <= item.date) index++;
        const day = days[index];
        day.checkDays.push(item);
        day.checked += version(item) === 'older' ? item.critical : item.checked;
        day.passed += version(item) === 'current' ? item.passed : 0;
        day.critical += item.critical;
        if (item.compared > 1) day.compared = Math.max(day.compared ?? 1, item.compared);
      }
    }
    return result;
  }

  function csv(lines) {
    return lines.map(fields => fields.map(field => {
      const value = String(field);
      return /[",\n\r]/.test(value) ? '"'+value.replaceAll('"','""')+'"' : value;
    }).join(',')).join('\r\n');
  }

  function exportReport(workloads) {
    const usd = n => (n/1e6).toFixed(6);
    return csv([['employee','team','task','current','candidate','requests','checked','passed',
      'critical','current_usd','candidate_usd','potential_savings_usd','decision'],
      ...workloads.map(x=>[x.employee,x.team,x.task,x.current,x.candidate,x.requests,x.checked,
        Number.isInteger(x.passed) ? x.passed : 'about ' + Math.floor(x.passed),x.critical,usd(x.cost),usd(x.candidateCost),usd(x.savings),x.status])]);
  }

  function demoCSV() {
    const profiles = [
      ['Maya Chen','Engineering','Code documentation','GPT-4.1','GPT-4.1 mini',29,0.22,0.99],
      ['Arjun Patel','Support','Ticket classification','Large model','Small model',25,0.29,0.98],
      ['Sofia Rivera','Marketing','Email drafting','Gemini Pro','Gemini Flash',22,0.25,0.99],
      ['Noah Kim','Product','Meeting summaries','GPT-4.1','GPT-4.1 mini',20,0.3,0.97],
      ['Priya Shah','Finance','Invoice extraction','Large model','Small model',15,0.21,0.98],
      ['Lena Park','Operations','Translation','Gemini Pro','Gemini Flash',12,0.32,0.99],
      ['James Wilson','Support','FAQ replies','GPT-4.1 mini','GPT-4.1 nano',8,0.28,0.98],
      ['Maya Chen','Engineering','Debugging','GPT-4.1','GPT-4.1 mini',27,0.3,0.74],
      ['Priya Shah','Finance','Variance analysis','Large model','Small model',16,0.29,0.99],
      ['Zoe Brooks','Design','Research synthesis','Gemini Pro','Gemini Flash',12,0.3,0.84],
      ['Arjun Patel','Support','Escalations','GPT-4.1 mini','GPT-4.1 nano',12,0.25,0.78],
      ['Eli Torres','Engineering','Test generation','GPT-4.1','GPT-4.1 mini',14,0.42,1],
      ['Ava Cole','Sales','Proposal writing','Large model','Small model',9,1.06,0.97]
    ];
    let seed = 42;
    const rand = () => (seed = Math.imul(1664525,seed)+1013904223>>>0)/4294967296;
    const lines = [header.split(',')];
    for (let d=0;d<90;d++) {
      const date = new Date(Date.UTC(2026,11,27-89+d));
      const volume = (0.58+d/125)*(0.78+rand()*0.47)*([0,6].includes(date.getUTCDay())?0.68:1);
      for (const [employee,team,task,current,candidate,rate,ratio,pass] of profiles) {
        const spend = rate*volume*(0.65+rand()*0.7);
        const checked = task==='Test generation' ? Number(d%3===0) : 10+Math.floor(rand()*10);
        let passed = 0;
        for (let j=0;j<checked;j++) passed += Number(rand()<pass);
        const critical = Number(task==='Variance analysis' && d%7===4);
        lines.push([date.toISOString().slice(0,10),employee,team,task,current,candidate,
          Math.ceil(spend*25),spend.toFixed(4),(spend*ratio).toFixed(4),checked,Math.min(checked-critical,passed),critical]);
      }
    }
    return csv(lines);
  }
  /** How many people in a usage file have a name and not a code such as p-3f9a62c1d07be845. */
  const names = text => new Set(parse(text).map(row => row.employee).filter(person => !/^p-[0-9a-f]{16}$/.test(person))).size;
  return { names, parse, addChecks, demoCSV, exportReport, header, limit };
})();
if (typeof module !== 'undefined') module.exports = InferUsage;
