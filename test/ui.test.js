const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { usd, percent, plural, slug, day } = require('../src/ui');

const root = join(__dirname, '..');

test('formats money, rates, counts, stages and dates', () => {
  assert.equal(usd(12_345_678), '$12.35');
  assert.equal(usd(1_234_000_000), '$1,234');
  assert.equal(usd(0), '$0.00');
  assert.equal(usd(1_392), '$0.0014', 'a small cost is not free');
  assert.equal(usd(5_000), '$0.01');
  assert.equal(percent(0.9, 0), '90%');
  assert.equal(percent(0.9666, 1), '96.7%');
  assert.equal(plural(1, 'check'), '1 check');
  assert.equal(plural(1200, 'check'), '1,200 checks');
  assert.equal(slug('Not ready'), 'not-ready');
  assert.equal(day('2026-12-27'), '27 Dec');
});

for (const page of readdirSync(root).filter(name => name.endsWith('.html'))) {
  test(page + ' follows the content security policy and links to real files', () => {
    const html = readFileSync(join(root, page), 'utf8');
    assert.doesNotMatch(html, /\sstyle=|\son[a-z]+=|<style/i);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/i);
    for (const [, target] of html.matchAll(/(?:src|href)="([^"#]+)[^"]*"/g)) {
      if (/^(https:|api\/)/.test(target)) continue; // The demo server answers api/ addresses.
      assert.doesNotThrow(() => readFileSync(join(root, target.split('?')[0])), target + ' is missing');
    }
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  });
}

test('form fields are drawn in one place', () => {
  const styles = readdirSync(join(root, 'src')).filter(name => name.endsWith('.css'));
  for (const name of styles) {
    const css = readFileSync(join(root, 'src', name), 'utf8');
    assert.doesNotMatch(css, /accent-color|list-style-position/, name + ' leaves a field to the browser');
    if (name !== 'theme.css') assert.doesNotMatch(css, /appearance:/, name + ' draws its own field');
    for (const [, target] of css.matchAll(/url\("([^"]+)"\)/g)) {
      assert.doesNotMatch(target, /^(data|https?):/, 'the security policy blocks ' + target);
      assert.doesNotThrow(() => readFileSync(join(root, 'src', target)), target + ' is missing');
    }
  }
});
