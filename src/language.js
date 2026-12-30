// Keeps results for different scripts apart. A model can pass in English and fail in Hindi,
// and one combined pass rate would hide that.
const InferLanguage = (() => {
  const inPage = typeof InferEngine !== 'undefined';
  const engine = inPage ? InferEngine : require('./engine');
  const compare = inPage ? InferCompare : require('./compare');
  const names = ['Latin', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Arabic', 'Cyrillic', 'Han', 'Hangul', 'Hiragana', 'Katakana', 'Thai'];
  const patterns = names.map(name => [name, new RegExp('\\p{Script=' + name + '}', 'gu')]);

  /**
   * The script of most letters. Indian-language requests often include English product names
   * and code, so any other script wins over Latin once it holds a fifth of the letters.
   */
  function script(text) {
    const counts = patterns.map(([name, pattern]) => [name, (String(text ?? '').match(pattern) || []).length]);
    const total = counts.reduce((sum, [, n]) => sum + n, 0);
    if (!total) return 'Unknown';
    const [name, n] = counts.slice(1).sort((a, b) => b[1] - a[1])[0];
    return n >= total / 5 ? name : 'Latin';
  }

  // The newest user message shows which language the person works in.
  function requestScript(pair) {
    const content = (pair.messages || []).findLast(message => message.role === 'user')?.content;
    return script(typeof content === 'string' ? content : JSON.stringify(content ?? ''));
  }

  /**
   * Results per task and script. State is "supported" when that script alone meets the policy,
   * "failing" when it clearly does not, and "unproven" otherwise.
   */
  function byScript(pairs, limits = engine.policy) {
    const groups = new Map();
    for (const pair of pairs) {
      const { outcome, critical } = compare.decide(pair);
      if (outcome === 'unscored') continue;
      const name = requestScript(pair), key = JSON.stringify([pair.task, pair.currentModel, pair.candidateModel, name]);
      if (!groups.has(key)) groups.set(key, { task: pair.task, current: pair.currentModel, candidate: pair.candidateModel, script: name, checked: 0, passed: 0, critical: 0 });
      const group = groups.get(key);
      group.checked++;
      if (outcome === 'pass') group.passed++;
      if (critical) group.critical++;
    }
    const candidates = new Map();
    for (const { task, current, candidate } of groups.values()) {
      const key = JSON.stringify([task, current]);
      candidates.set(key, (candidates.get(key) ?? new Set()).add(candidate));
    }
    return [...groups.values()].map(group => {
      const { low, high } = engine.sequence(group.passed, group.checked, 0.05 / candidates.get(JSON.stringify([group.task, group.current])).size);
      const state = group.critical || high < limits.threshold ? 'failing'
        : group.checked >= limits.minimum && low >= limits.threshold ? 'supported' : 'unproven';
      return { ...group, bound: low, state };
    });
  }
  return { script, requestScript, byScript };
})();
if (typeof module !== 'undefined') module.exports = InferLanguage;
