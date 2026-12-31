// Numbers that differ between two answers. A wrong amount is easy to miss when the sentence around it reads well.
// This compares only what is certain. If a number can be read in two ways, it says so. It never says that numbers are equal.
const InferNumbers = (() => {
  const signs = { '$': 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', 'rs': 'INR', 'rs.': 'INR', 'inr': 'INR', 'usd': 'USD', 'eur': 'EUR', 'gbp': 'GBP', '%': '%' };
  const money = '[$€£₹]|\\b(?:Rs\\.?|INR|USD|EUR|GBP)(?![\\p{L}])';
  // A sign before, digits with separators between them, and a sign or a percent mark after. A space joins groups of three.
  const pattern = new RegExp('(?<![\\p{L}\\p{Nd}.,:/-])(?:(' + money + ')\\s?)?([-−])?(?:(' + money + ')\\s?)?(\\p{Nd}{1,3}(?:[ \\u00a0\\u202f\\u2009\'’]\\p{Nd}{3})+(?![\\p{Nd}])(?:[.,]\\p{Nd}+)?|\\p{Nd}+(?:[.,:/-]\\p{Nd}+)*)(?:\\s?(%|' + money + '))?', 'giu');
  const longest = 100000, most = 400;

  // Digits of every script become 0 to 9. In each script they stand in one row of ten.
  const plain = text => text.replace(/\p{Nd}/gu, one => { const code = one.codePointAt(0); if (code < 58) return one; let zero = code; while (code - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--; return String(code - zero); });
  const tidy = text => text.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

  /** Every way to read the digits, the likely one first. Dates, times and versions stay as they are written. */
  function readings(digits) {
    if (digits.length > 40) return [digits]; // No amount is so long.
    const joined = digits.replace(/[ \u00a0\u202f\u2009'’]/g, ''), kinds = new Set(joined.match(/[^\d]/g) ?? []), text = [joined];
    if (!kinds.size) return [tidy(joined)];
    if (/[:/-]/.test(joined)) return text;
    const parts = joined.split(/[.,]/), last = parts.at(-1), grouped = list => list[0].length <= 3 && list.slice(1).every((part, i) => part.length === (i === list.length - 2 ? 3 : list[1].length)) && [2, 3].includes(list[1]?.length ?? 3);
    if (kinds.size === 2) {
      // 1.234,50 and 1,234.50. The last separator is the point.
      const mark = joined.match(/[.,](?=\d*$)/)[0], front = parts.slice(0, -1);
      return joined.split(mark).length === 2 && grouped(front) ? [tidy(front.join('') + '.' + last)] : text;
    }
    if (parts.length > 2) return grouped(parts) ? [tidy(parts.join(''))] : text;
    const point = tidy(parts[0] + '.' + last);
    if (last.length !== 3 || parts[0].length > 3 || /^0/.test(parts[0])) return [point];
    // 1,000 is a thousand nearly everywhere. 1.000 can be a thousand or one.
    return kinds.has(',') ? [tidy(parts.join(''))] : [tidy(parts.join('')), point];
  }

  function find(text) {
    // The numbers of a list say nothing about the answer: 1, 2, 3 at the start of lines. “15. March” is no list.
    let due = 1;
    const body = String(text ?? '').slice(0, longest).normalize('NFKC').replace(/^([ \t]*)(\p{Nd}{1,3})[.)](?=\s)/gmu, (whole, space, digits) => { const value = Number(plain(digits)); if (value !== 1 && value !== due) return whole; due = value + 1; return space; }), found = new Map();
    for (const [whole, first, minus, second, digits, after] of body.matchAll(pattern)) {
      const unit = signs[(first ?? second ?? after ?? '').toLowerCase()] ?? '', written = plain(digits), values = readings(written).map(value => (minus ? '-' : '') + value), shown = whole.trim();
      // Without a currency, 1.10 can also be a version, and then it is not 1.1.
      found.set(shown, { shown, unit, values, open: values.length > 1 || !unit && /\.\d*0$/.test(written) && !/\.0+$/.test(written), written });
      if (found.size >= most) break;
    }
    return [...found.values()];
  }

  const units = (a, b) => a === b || !a && b !== '%' || !b && a !== '%';
  const same = (a, b) => units(a.unit, b.unit) && (a.written === b.written && a.values[0] === b.values[0] || !a.open && !b.open && a.values[0] === b.values[0]);
  const perhaps = (a, b) => (units(a.unit, b.unit) || [a.unit, b.unit].includes('%') && [a.unit, b.unit].includes('')) && a.values.some(value => b.values.includes(value));

  /** `a` and `b` are the numbers that stand in only one of the texts, `open` the pairs that can be equal or not. */
  function compare(first, second) {
    const a = find(first), b = find(second), left = a.filter(one => !b.some(two => same(one, two))), right = b.filter(one => !a.some(two => same(one, two))), open = [];
    for (const one of left) { const two = right.find(two => perhaps(one, two)); if (two) open.push([one.shown, two.shown]); }
    const unsure = side => new Set(open.map(pair => pair[side]));
    return { a: left.map(one => one.shown).filter(shown => !unsure(0).has(shown)), b: right.map(one => one.shown).filter(shown => !unsure(1).has(shown)), open };
  }
  const some = list => list.length ? list.slice(0, 6).join(', ') + (list.length > 6 ? ' and more' : '') : 'nothing';
  /** The note in words, or an empty text. `one` and `two` name the two sides. */
  function words({ a, b, open }, one, two) {
    return [a.length || b.length ? 'Only in ' + one + ': ' + some(a) + '. Only in ' + two + ': ' + some(b) + '.' : '',
      open.length ? 'These may differ: ' + open.slice(0, 6).map(([x, y]) => x + ' in ' + one + ' and ' + y + ' in ' + two).join('; ') + '.' : ''].filter(Boolean).join(' ');
  }
  return { compare, words };
})();
if (typeof module !== 'undefined') module.exports = InferNumbers;
