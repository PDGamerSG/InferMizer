// Turns pairs of answers (current model, candidate model) into the quality counts the
// engine needs. Runs locally: no answer text leaves the page or appears in the output.
const InferCompare = (() => {
  const defaults = Object.freeze({ tolerance: 1 });

  // Canonical JSON text: sorted keys and trimmed strings, so equal values compare equal.
  function canonical(value) {
    if (typeof value === 'string') return JSON.stringify(value.trim());
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort()
        .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    }
    return JSON.stringify(value) ?? 'null';
  }

  // Objects and arrays only. A Markdown code fence around the document is tolerated.
  function parseDocument(text) {
    const body = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    if (!/^[{[]/.test(body)) return undefined;
    try { return JSON.parse(body); } catch { return undefined; }
  }

  const kind = value => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

  // Same keys and value kinds. Every element of a list must match the shape of the first.
  function sameShape(a, b) {
    if (kind(a) !== kind(b)) return false;
    if (kind(a) === 'array') {
      return !a.length || b.every(item => sameShape(a[0], item));
    }
    if (kind(a) !== 'object') return true;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length &&
      keys.every(key => Object.hasOwn(b, key) && sameShape(a[key], b[key]));
  }

  function argumentsText(value) {
    if (typeof value !== 'string') return canonical(value ?? {});
    try { return canonical(JSON.parse(value)); } catch { return value.trim(); }
  }

  // Order is ignored because parallel tool calls have no guaranteed order.
  const signature = (calls, full) => calls
    .map(call => call.name + (full ? '\n' + argumentsText(call.arguments) : '')).sort().join('\n\n');

  function toolDifference(current, candidate) {
    const a = current.tools || [], b = candidate.tools || [];
    if (!a.length && !b.length) return '';
    if (!b.length) return 'missing';
    if (!a.length) return 'extra';
    if (signature(a, false) !== signature(b, false)) return 'different tool';
    return signature(a, true) === signature(b, true) ? '' : 'different arguments';
  }

  const normalize = text => String(text ?? '').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
  const validScore = n => typeof n === 'number' && n >= 1 && n <= 10;

  /**
   * Decide one pair. Signals apply in a fixed order, from hard failures to judgement:
   * a failed call, a different tool, a broken JSON structure, then a person's decision,
   * then the review scores, then an exact match, then tool arguments. Word overlap is never used, because two
   * correct answers can share few words. A pair without a usable signal is unscored.
   */
  function decide(pair, { tolerance = defaults.tolerance } = {}) {
    const { current = {}, candidate = {}, review } = pair;
    const critical = review?.critical === true;
    const result = (outcome, basis) => ({ outcome: critical ? 'fail' : outcome, basis, critical });
    if (candidate.error) return result('fail', 'call failed');
    const tools = toolDifference(current, candidate);
    if (tools && tools !== 'different arguments') return result('fail', 'tool choice');
    const expected = parseDocument(current.text);
    const actual = expected === undefined ? undefined : parseDocument(candidate.text);
    if (expected !== undefined && (actual === undefined || !sameShape(expected, actual))) {
      return result('fail', 'JSON structure');
    }
    if (['pass', 'fail'].includes(review?.decision)) return result(review.decision, 'person');
    if (validScore(review?.current) && validScore(review?.candidate)) {
      return result(review.current - review.candidate <= tolerance ? 'pass' : 'fail', 'review');
    }
    if (critical) return result('fail', 'review');
    const hasAnswer = normalize(current.text) || current.tools?.length;
    const sameText = expected === undefined
      ? normalize(current.text) === normalize(candidate.text)
      : canonical(expected) === canonical(actual);
    if (hasAnswer && sameText && !tools) return result('pass', 'exact match');
    if (tools) return result('fail', 'tool arguments');
    return result('unscored', 'no signal');
  }

  /**
   * Count outcomes per day, person, task and model pair. Unscored pairs are reported but
   * never counted as checked, so they cannot raise or lower the measured quality.
   */
  function tally(pairs, options) {
    const groups = new Map();
    for (const pair of pairs) {
      const { date, employee, team, task, currentModel, candidateModel } = pair;
      const key = JSON.stringify([date, employee, team, task, currentModel, candidateModel]);
      if (!groups.has(key)) groups.set(key, { date, employee, team, task, current: currentModel,
        candidate: candidateModel, checked: 0, passed: 0, critical: 0, unscored: 0, reasons: {} });
      const group = groups.get(key);
      const { outcome, basis, critical } = decide(pair, options);
      if (outcome === 'unscored') { group.unscored++; continue; }
      group.checked++;
      if (outcome === 'pass') group.passed++;
      else group.reasons[basis] = (group.reasons[basis] || 0) + 1;
      if (critical) group.critical++;
    }
    return [...groups.values()];
  }

  return { decide, tally, toolDifference, sameShape, parseDocument, defaults };
})();
if (typeof module !== 'undefined') module.exports = InferCompare;
