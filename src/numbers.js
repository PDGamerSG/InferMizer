// Numbers that differ between two answers. A wrong amount is easy to miss when the sentence around it reads well.
// This compares only what is certain. If a number can be read in two ways, it says so. It never says that numbers are equal.
const InferNumbers = (() => {
  const signs = { '$': 'USD', 'us$': 'USD', 'c$': 'CAD', 'ca$': 'CAD', 'a$': 'AUD', 'au$': 'AUD', 'nz$': 'NZD', 'hk$': 'HKD', 's$': 'SGD', 'r$': 'BRL', '¥': '¥', 'chf': 'CHF', 'zł': 'PLN', 'pln': 'PLN', '€': 'EUR', '£': 'GBP', '₹': 'INR', 'rs': 'INR', 'rs.': 'INR', 'inr': 'INR', 'usd': 'USD', 'eur': 'EUR', 'gbp': 'GBP', '%': '%' };
  const money = '(?<!\\p{L})(?:US|CA|AU|NZ|HK|[CASR])\\$|[$€£₹¥]|(?<!\\p{L})(?:Rs\\.?|INR|USD|EUR|GBP|CHF|PLN|zł)(?![\\p{L}])';
  // A sign before, digits with separators between them, and a sign or a percent mark after. A space joins groups of three.
  // Without a sign it starts after anything but a letter or an earlier part of the same number. “order-446” is no minus.
  const pattern = new RegExp('(?:(' + money + ')\\s?|(?<!\\p{L}|\\p{Nd}[.,:/-]?))([-−])?(?:(' + money + ')\\s?)?(\\p{Nd}{1,3}(?:[ \\u00a0\\u202f\\u2009\'’]\\p{Nd}{3})+(?![\\p{Nd}])(?:[.,]\\p{Nd}+)?|(?:(?<![\\p{L}\\p{Nd}.)\\]"])\\.)?\\p{Nd}+(?:[.,:/-]\\p{Nd}+)*)(?:\\s?(%|(?:' + money + ')(?!\\p{Nd})))?', 'giu');
  // INV446 and GPT4. Such a code counts only if the other text has the same letters with another number.
  const coded = /(?<=\p{L})\p{Nd}+(?:[.,:/-]\p{Nd}+)*/gu;
  // 3 million is 3,000,000. A single letter counts only right after the number, and a small m or b only for money, because “5m” is a length.
  const scales = { thousand: 1e3, k: 1e3, lakh: 1e5, lakhs: 1e5, million: 1e6, mn: 1e6, m: 1e6, crore: 1e7, crores: 1e7, billion: 1e9, bn: 1e9, b: 1e9 };
  const scaled = /^(?:([kKMBmb])|\s?(thousand|lakhs?|million|mn|crores?|billion|bn))(?!\p{L})/u, half = /^\s?([ap])\.?m(?!\p{L})/iu;
  const longest = 100000, most = 400;

  // Digits of every script become 0 to 9. In each script they stand in one row of ten.
  const plain = text => text.replace(/\p{Nd}/gu, one => { const code = one.codePointAt(0); if (code < 58) return one; let zero = code; while (code - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--; return String(code - zero); });
  const tidy = text => text.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

  /** Every way to read the digits, the likely one first. Dates, times and versions stay as they are written. */
  function readings(digits) {
    if (digits.length > 40) return [digits]; // No amount is so long.
    const joined = digits.replace(/[ \u00a0\u202f\u2009'’]/g, '').replace(/^\./, '0.'), kinds = new Set(joined.match(/[^\d]/g) ?? []), text = [joined];
    if (!kinds.size) return [tidy(joined)];
    if (/[:/-]/.test(joined)) return [joined.replace(/^0(?=\d:)/, '')];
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
    // The numbers of a list say nothing about the answer: 1, 2, 3 at the start of lines. “15. March” is no list, and
    // “1. March” neither, as long as no 1 or 2 follows.
    let due = 1, at = 0;
    const item = /^([ \t]*)(\p{Nd}{1,3})([.)])(?=\s)/gmu, whole = String(text ?? '').slice(0, longest).normalize('NFKC'), marks = [...whole.matchAll(item)].map(found => Number(plain(found[2])));
    const body = whole.replace(item, (all, space, digits, end) => { const value = marks[at++], first = value === 1 && (end === ')' || [1, 2].includes(marks[at]) || due === 2); if (!first && (value === 1 || value !== due)) return all; due = value + 1; return space; }), found = new Map();
    for (const one of body.matchAll(pattern)) {
      const [whole, first, minus, second, digits, after] = one, rest = body.slice(one.index + whole.length, one.index + whole.length + 12), size = rest.match(scaled), day = !size && rest.match(half);
      const unit = signs[(first ?? second ?? after ?? '').toLowerCase()] ?? '', written = plain(digits), times = size && !(/^[mb]$/.test(size[1]) && !unit) && scales[(size[1] ?? size[2]).toLowerCase()], plainly = readings(written).map(value => (minus ? '-' : '') + (times && /^\d+(\.\d+)?$/.test(value) ? String(Number((value * times).toPrecision(12))) : value));
      const hour = day && plainly[0].replace(/:00$/, ''), values = day ? [hour + day[1].toLowerCase() + 'm', hour] : plainly, shown = whole.trim() + ((times ? size[0] : undefined) ?? day?.[0] ?? '');
      // Without a currency, 1.10 can also be a version, and then it is not 1.1.
      // [1,2,3] is a list, and the same one as [1, 2, 3]. 5-10 is a range, and the same one as 5 to 10. A date has two hyphens.
      const several = digits.length < 40 && !times && !day && (/^\d{1,2}(,\d{1,2}){2,}$/.test(written) ? written.split(',') : written.split('-').length === 2 && written.split('-'));
      if (several) { for (const part of several) { const values = readings(part); found.set(part, { shown: part, unit, values, open: values.length > 1, written: part }); } continue; }
      found.set(shown, { shown, unit, values, open: values.length > 1 || !unit && /\.\d*0$/.test(written) && !/\.0+$/.test(written), written, day: Boolean(day) });
      if (found.size >= most) break;
    }
    return [...found.values()];
  }
  function codes(text) {
    const body = String(text ?? '').slice(0, longest).normalize('NFKC'), found = new Map();
    for (const one of body.matchAll(coded)) {
      const before = body.slice(Math.max(0, one.index - 20), one.index).match(/\p{L}+$/u)?.[0] ?? '';
      if (!before || signs[before.toLowerCase()]) continue;
      const key = before.toLowerCase();
      if (!found.has(key)) found.set(key, new Map());
      found.get(key).set(plain(one[0]), before + one[0]);
      if (found.size >= most) break;
    }
    return found;
  }

  const units = (a, b) => a === b || !a && b !== '%' || !b && a !== '%';
  const same = (a, b) => units(a.unit, b.unit) && (a.written === b.written && a.values[0] === b.values[0] || (!a.open && !b.open || a.day && b.day) && a.values[0] === b.values[0]);
  const perhaps = (a, b) => (units(a.unit, b.unit) || [a.unit, b.unit].includes('%') && [a.unit, b.unit].includes('')) && a.values.some(value => b.values.includes(value));

  /** `a` and `b` are the numbers that stand in only one of the texts, `open` the pairs that can be equal or not. */
  function compare(first, second) {
    const a = find(first), b = find(second), left = a.filter(one => !b.some(two => same(one, two))), right = b.filter(one => !a.some(two => same(one, two))), open = [];
    for (const one of left) { const two = right.find(two => perhaps(one, two)); if (two) open.push([one.shown, two.shown]); }
    const unsure = side => new Set(open.map(pair => pair[side])), one = codes(first), two = codes(second);
    const only = (own, other) => [...own].flatMap(([letters, list]) => other.has(letters) ? [...list].filter(([digits]) => !other.get(letters).has(digits)).map(([, shown]) => shown) : []);
    return { a: [...left.map(one => one.shown).filter(shown => !unsure(0).has(shown)), ...only(one, two)], b: [...right.map(one => one.shown).filter(shown => !unsure(1).has(shown)), ...only(two, one)], open };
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
