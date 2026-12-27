const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { usd, percent, plural, slug, day } = require('../src/ui');

const root = join(__dirname, '..');

test('formats money, rates, counts, stages and dates', () => {
  assert.equal(usd(12_345_678), '$12.35');
  assert.equal(usd(1_234_000_000), '$1,234');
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
