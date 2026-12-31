'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const usage = require('../src/usage');

const row = (person, day = '01') => `\n2026-12-${day},${person},Support,Reply,Large,Small,100,9,1,0,0,0`, code = 'p-3f9a62c1d07be845';
test('a usage file with one name in it is no file of codes', () => {
  assert.equal(usage.names(usage.header + row(code)), 0);
  assert.equal(usage.names(usage.header + row(code) + row('Asha Rao', '02') + row('Asha Rao', '03') + row('Omar', '04')), 2);
  for (const near of ['p-3f9a62c1d07be84', 'P-3F9A62C1D07BE845', 'p-3f9a62c1d07be8455', 'p-3f9a62c1d07be84g']) assert.equal(usage.names(usage.header + row(near)), 1, near);
  // A file that cannot be read may hold names in another place.
  assert.throws(() => usage.names('name,cost\nAsha,3'), /column order/);
});
test('the team page checks the file before anything is sent', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'server/web/team.js'), 'utf8'), at = script.indexOf("$('file').addEventListener"), part = script.slice(at, script.indexOf("$('more')", at));
  assert.ok(part.indexOf('InferUsage.names(text)') > 0 && part.indexOf('InferUsage.names(text)') < part.indexOf("call('import'"));
  assert.match(part, /Nothing was sent/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server/web/team.html'), 'utf8'), /src="src\/usage\.js"[^]*src="team\.js"/);
});
