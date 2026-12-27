const test = require('node:test');
const assert = require('node:assert/strict');
const { script, byScript } = require('../src/language');

for (const [text, name] of [['Reply to Asha', 'Latin'], ['आशा को जवाब लिखो', 'Devanagari'], ['invoice INV-22 का PDF आशा को आज भेज दो', 'Devanagari'],
  ['Please greet आशा in this long English request about the quarterly budget', 'Latin'], ['வணக்கம்', 'Tamil'], ['ନମସ୍କାର', 'Oriya'], ['123 !?', 'Unknown'], [undefined, 'Unknown']]) {
  test('script of ' + text, () => assert.equal(script(text), name));
}
const pairs = (n, text, pass, extra = {}) => Array.from({ length:n }, (_, i) => ({ task:'Replies', currentModel:'a', candidateModel:'b', messages:[{ role:'user', content:text }],
  current:{ text:'x' + i }, candidate:{ text:'y' + i }, review:{ current:9, candidate:i < pass ? 9 : 2, ...extra } }));
test('good English results do not hide failing Hindi results', () => {
  const [english, hindi] = byScript([...pairs(200, 'Write a reply', 200), ...pairs(20, 'जवाब लिखो', 10)]);
  assert.deepEqual([english.script, english.state], ['Latin', 'supported']);
  assert.deepEqual([hindi.script, hindi.state, hindi.checked, hindi.passed], ['Devanagari', 'failing', 20, 10]);
});
test('a few good answers are not proof', () => assert.equal(byScript(pairs(10, 'जवाब लिखो', 10))[0].state, 'unproven'));
test('one critical failure is enough to fail', () => assert.equal(byScript([...pairs(100, 'hi', 100), ...pairs(1, 'hi', 0, { critical:true })])[0].state, 'failing'));
