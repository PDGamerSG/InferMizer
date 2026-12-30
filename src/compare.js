// Turns pairs of answers (current model, candidate model) into the quality counts the
// engine needs. Runs locally: no answer text leaves the page or appears in the output.
const InferCompare = (() => {
  const defaults = Object.freeze({ tolerance: 1 });

  // Keep the digits of numbers that JSON.parse could round. In older browsers
  // without token source, require identical input for documents with numbers.
  class Digits {
    constructor(text) { this.text = text; }
  }
  const preserve = body => (key, value, context) => {
    if (typeof value !== 'number') return value;
    if (!context?.source) return new Digits(body);
    const text = context.source;
    return !Number.isFinite(value) || /[eE]/.test(text) || text.replace(/\D/g, '').length > 15 ? new Digits(text) : value;
  };

  // Canonical JSON text: sorted keys and trimmed strings, so equal values compare equal.
  function canonical(value) {
    if (value instanceof Digits) return value.text;
    if (typeof value === 'string') return JSON.stringify(value.trim());
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort()
        .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    }
    return JSON.stringify(value) ?? 'null';
  }

  // Objects and arrays only. A Markdown code fence around the document is tolerated.
  function parseDocument(text, exact = false) {
    const body = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    if (!/^[{[]/.test(body)) return undefined;
    try { return JSON.parse(body, exact ? preserve(body) : undefined); } catch (error) {
      if (error instanceof RangeError) throw error;
      return undefined;
    }
  }

  const kind = value => value instanceof Digits ? 'number' : value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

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

  // With `loose`, each text of several words becomes one mark. Two good messages rarely use the same words.
  const mask = value => value instanceof Digits ? value : typeof value === 'string' ? /\S\s+\S/.test(value) ? '(text)' : value
    : Array.isArray(value) ? value.map(mask)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mask(item)])) : value;

  function argumentsText(value, loose) {
    let parsed = value ?? {};
    if (typeof value === 'string') try { parsed = JSON.parse(value, preserve(value)); } catch { return value.trim(); }
    return canonical(loose ? mask(parsed) : parsed);
  }

  // Order is ignored because parallel tool calls have no guaranteed order.
  const signature = (calls, full, loose) => calls
    .map(call => call.name + (full ? '\n' + argumentsText(call.arguments, loose) : '')).sort().join('\n\n');

  function toolDifference(current, candidate) {
    const a = current.tools || [], b = candidate.tools || [];
    if (!a.length && !b.length) return '';
    if (!b.length) return 'missing';
    if (!a.length) return 'extra';
    if (signature(a, false) !== signature(b, false)) return 'different tool';
    if (signature(a, true) === signature(b, true)) return '';
    return signature(a, true, true) === signature(b, true, true) ? 'different wording' : 'different arguments';
  }

  // Capitals matter in codes such as aB9x, and indentation matters in program text.
  function normalize(value) {
    const text = String(value ?? '');
    if (/\n[ \t]+\S/.test(text)) return text.split('\n').map(line => line.trimEnd()).join('\n').trim();
    return text.split(/\s+/).filter(Boolean).map(word => /\d/.test(word) ? word : word.toLowerCase()).join(' ');
  }
  const empty = answer => !String(answer.text ?? '').trim() && !answer.tools?.length;
  const validScore = n => typeof n === 'number' && n >= 1 && n <= 10;
  const passes = (grade, tolerance = defaults.tolerance) => !grade.critical && !grade.missing?.length &&
    grade.current - grade.candidate <= (grade.tolerance ?? tolerance);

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
    if (tools && !['different arguments', 'different wording'].includes(tools)) return result('fail', 'tool choice');
    if (empty(candidate) && empty(current)) return result('unscored', 'no signal');
    const expected = parseDocument(current.text, true);
    const actual = expected === undefined ? undefined : parseDocument(candidate.text, true);
    if (expected !== undefined && (actual === undefined || !sameShape(expected, actual))) {
      return result('fail', 'JSON structure');
    }
    if (['pass', 'fail'].includes(review?.decision)) return result(review.decision, 'person');
    if (validScore(review?.current) && validScore(review?.candidate)) {
      return result(passes(review, tolerance) ? 'pass' : 'fail', 'review');
    }
    if (critical) return result('fail', 'review');
    const hasAnswer = normalize(current.text) || current.tools?.length;
    const sameText = expected === undefined
      ? normalize(current.text) === normalize(candidate.text)
      : canonical(expected) === canonical(actual);
    if (hasAnswer && sameText && !tools) return result('pass', 'exact match');
    if (tools === 'different arguments') return result('fail', 'tool arguments');
    // An answer that a judge could not grade may be bad for that very reason, so it never disappears.
    if (pair.judge?.error) return result('fail', 'not graded');
    return result('unscored', 'no signal');
  }

  /**
   * Count outcomes per day, person, task and model pair. Unscored pairs are reported but
   * never counted as checked, so they cannot raise or lower the measured quality. Near
   * copies of a request count once per task, see `requestKey`. A critical failure always counts.
   */
  function tally(pairs, options) {
    const groups = new Map(), asked = new Set();
    for (const pair of pairs) {
      const { date, employee, team, task, currentModel, candidateModel } = pair;
      const key = JSON.stringify([date, employee, team, task, currentModel, candidateModel]);
      if (!groups.has(key)) groups.set(key, { date, employee, team, task, current: currentModel,
        candidate: candidateModel, checked: 0, passed: 0, critical: 0, unscored: 0, repeated: 0, reasons: {} });
      const group = groups.get(key);
      const { outcome, basis, critical } = decide(pair, options);
      // `unresolved` marks a pair that must not count yet, whatever a rule or a judge says.
      if (outcome === 'unscored' || (pair.unresolved && !critical)) { group.unscored++; continue; }
      if (pair.messages?.length) {
        const request = JSON.stringify([task, currentModel, candidateModel, requestKey(pair.messages, options?.copies)]);
        if (asked.has(request) && !critical) { group.repeated++; continue; }
        asked.add(request);
      }
      group.checked++;
      if (outcome === 'pass') group.passed++;
      else group.reasons[basis] = (group.reasons[basis] || 0) + 1;
      if (critical) group.critical++;
    }
    return [...groups.values()];
  }

  /**
   * Requests with the same key count as one unit of evidence. Spaces, capitals and numbers do not
   * make a request new: a ticket text with another ID or date tends to pass or fail like the first
   * one, and the rule needs units that pass or fail on their own. Only the first of a group counts.
   * It is chosen before anybody knows its result. `copies: 'each'` is for tasks where the number is
   * the point, such as a conversion of amounts.
   */
  function requestKey(messages, copies = 'one') {
    const text = JSON.stringify(messages).toLowerCase().replace(/(\\[nrt]|\s)+/g, ' ');
    return copies === 'each' ? text : text.replace(/\d+([.,:/-]\d+)*/g, '0');
  }

  return { requestKey, empty, decide, passes, tally, toolDifference, sameShape, parseDocument, defaults };
})();
if (typeof module !== 'undefined') module.exports = InferCompare;
