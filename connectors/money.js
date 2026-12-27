'use strict';

const digits = 12;
// All sums use whole picodollars (USD / 10^12), so adding many small amounts loses nothing.
const usd = 10n ** 12n;

/** Turn a decimal text or number of USD into picodollars. `shift` 2 reads cents. */
function money(value, shift = 0) {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,3}))?$/i.exec(String(value));
  if (!match) throw new Error('Invalid amount');
  const [, sign, whole, part = '', exponent = '0'] = match;
  const places = digits - shift + Number(exponent) - part.length, number = BigInt(whole + part);
  const result = places >= 0 ? number * 10n ** BigInt(places) : divide(number, 10n ** BigInt(-places));
  return sign ? -result : result;
}

// Half rounds up. Both values are zero or more.
const divide = (value, by) => (value + by / 2n) / by;

/** USD text with six decimal places, which is what the importer reads. */
function text(pico) {
  const micros = divide(pico, 10n ** 6n);
  return micros / 1000000n + '.' + String(micros % 1000000n).padStart(6, '0');
}

module.exports = { money, text, usd };
