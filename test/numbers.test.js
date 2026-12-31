'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, words } = require('../src/numbers');

const kind = (a, b) => { const found = compare(a, b); return found.a.length || found.b.length ? 'differs' : found.open.length ? 'may differ' : 'no note'; };
test('pairs of numbers and what the page says about them', () => {
  for (const [a, b, expected] of [
    ['We sent $4460.', 'We sent $446.', 'differs'], ['$4,460.50', '$446', 'differs'], ['It costs $20', 'It costs a lot', 'differs'], ['$446', '€446', 'differs'], ['Rs 500', '$500', 'differs'], ['-5 degrees', '5 degrees', 'differs'], ['−5', '5', 'differs'],
    ['12:30', '12:45', 'differs'], ['3/5/2026', '5/3/2026', 'differs'], ['03.05.2026', '05.03.2026', 'differs'], ['version 1.10.2', 'version 1.1.2', 'differs'], ['order 5142', 'order 5124', 'differs'], ['15. March', '16. March', 'differs'], ['10.000 €', '10 €', 'may differ'], ['10.10.', '10.1.', 'may differ'], ['5%', '5 days', 'may differ'], ['10-15 days', '10-20 days', 'differs'], ['₹1,00,000', '₹1,000,000', 'differs'],
    ['Total:446', 'Total:4460', 'differs'], ['{"amount":446}', '{"amount":4460}', 'differs'], ['order-446', 'order-4460', 'differs'], ['order-446', 'order 446', 'no note'], ['paid/446', 'paid/4460', 'differs'], ['Done.446 sent', 'Done.4460 sent', 'differs'], ['INV446', 'INV4460', 'differs'], ['Q3:446', 'Q3:4460', 'differs'], ['Q3-$446', 'Q3-$4460', 'differs'],
    ['US$446', '€446', 'differs'], ['US$446', '$446', 'no note'], ['US$446', '446 USD', 'no note'], ['C$446', '$446', 'differs'], ['costs$446', 'costs $446', 'no note'], ['Order 446 $20', 'Order 446 $200', 'differs'], ['Order 446 $20', 'Order 446, €20', 'differs'],
    ['[1,2,3]', '[1, 2, 3]', 'no note'], ['[1,2,3]', '[1, 2, 4]', 'differs'], ['5–10 days', '5-10 days', 'no note'], ['5 – 10 days', '5-10 days', 'no note'], ['5–10 days', '5 to 10 days', 'no note'], ['5-10 days', '5 to 10 days', 'no note'], ['5-10 days', '5-12 days', 'differs'], ['9:00–17:00', '9:00 to 17:00', 'no note'], ['9:00-17:00', '09:00 to 17:00', 'no note'], ['$20-30', '$20 to $30', 'no note'], ['$20–30', '$20 to $30', 'no note'], ['20-30%', '20% to 30%', 'no note'], ['Order 12 – 3 items', 'Order 12: 3 items', 'no note'], ['2026-12-31', '2026-12-30', 'differs'], ['10k run', '10K run', 'no note'], ['$3m', '$3M', 'no note'], ['5m rope', '5 m rope', 'no note'], ['5–10 days', '5–12 days', 'differs'], ['9:00', '09:00', 'no note'], ['¥100', '$100', 'differs'], ['R$100', '$100', 'differs'], ['CHF 100', 'EUR 100', 'differs'], ['100 zł', '100 €', 'differs'],
    ['$3M', '$3B', 'differs'], ['3 million', '3 billion', 'differs'], ['3 million', '3,000,000', 'no note'], ['$2.5M', '$2,500,000', 'no note'], ['₹2 lakh', '₹2,00,000', 'no note'], ['5 m', '5 km', 'no note'], ['5 bags', '5 mats', 'no note'], ['9am', '9pm', 'may differ'], ['9 am', '9am', 'no note'], ['9:00 am', '9am', 'no note'],
    ['1. March', 'on 1 March', 'no note'], ['1. March', '2. March', 'differs'], ['.5 kg', '0.5 kg', 'no note'], ['$.50', '$0.50', 'no note'], ['.500 kg', '500 kg', 'differs'], ['GPT4', 'GPT5', 'differs'], ['a-5', 'a 5', 'no note'], ['(-5)', '(5)', 'differs'],
    ['1.000 €', '1 €', 'may differ'], ['4.460 €', '4.46 €', 'may differ'], ['1.000 €', '1000 €', 'may differ'], ['version 1.10', 'version 1.1', 'may differ'], ['5%', '5', 'may differ'],
    ['₹1,00,000', '₹100000', 'no note'], ['₹12,34,567.50', '₹1234567.5', 'no note'], ['1 000 km', '1000 km', 'no note'], ['1\u00a0000 €', '1000 €', 'no note'], ["1'000", '1000', 'no note'], ['0,5', '0.5', 'no note'], ['1,000 units', '1000 units', 'no note'], ['1.234,50 €', '€1,234.50', 'no note'],
    ['$20.00', '$20', 'no note'], ['It costs $20.00.', 'It costs $20', 'no note'], ['5 %', '5%', 'no note'], ['$446', '446', 'no note'], ['Rs. 500', '₹500', 'no note'], ['٣ days', '3 days', 'no note'], ['१२ दिन', '12 दिन', 'no note'], ['１２ days', '12 days', 'no note'],
    ['1. Wait\n2. Go', '- Wait\n- Go', 'no note'], ['1) Wait', 'Wait', 'no note'], ['1. A\n2. B\n3. C', 'A, B, C', 'no note'], ['1. A\n\n1. B', 'A B', 'no note'], ['none', 'nothing', 'no note'], ['', '', 'no note'], ['1.000 €', '1.000 €', 'no note'], ['A4 paper, GPT4', 'paper', 'no note'], ['-5', '-5', 'no note']
  ]) {
    assert.equal(kind(a, b), expected, a + ' | ' + b);
    assert.equal(kind(b, a), expected, 'the other way: ' + b + ' | ' + a);
  }
});
test('the note names both sides, never says that numbers are equal, and is short', () => {
  assert.equal(words(compare('$4460 and 1.000 €', '$446 and 1 €'), 'A', 'B'), 'Only in A: $4460. Only in B: $446. These may differ: 1.000 € in A and 1 € in B.');
  assert.equal(words(compare('5', '5'), 'A', 'B'), '');
  assert.ok(words(compare(Array.from({ length: 200 }, (_, i) => 'x ' + (i + 1000)).join(' '), ''), 'A', 'B').length < 120);
});
test('long and strange text stays fast', () => {
  for (const text of ['1'.repeat(200000), '1,'.repeat(100000), '1 000 '.repeat(50000), '$ '.repeat(100000), '-'.repeat(100000), '٣'.repeat(100000), '0.' + '0'.repeat(90000) + '1', Array.from({ length: 5000 }, (_, i) => '$' + (i * 7 + 0.5)).join(' '), Array.from({ length: 60000 }, (_, i) => i).join(' ')]) {
    // The best of three, because other work on the computer can slow down one of them. Endless work is slow every time.
    const times = [1, 2, 3].map(() => { const began = performance.now(); compare(text, text + ' 7'); return performance.now() - began; });
    assert.ok(Math.min(...times) < 400, text.slice(0, 10) + ' took ' + Math.min(...times));
  }
});
