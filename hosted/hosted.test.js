'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createServer, limiter } = require('./index');

const later = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

test('serve only the public pages, with their security headers', async () => {
  const demo = { state: async () => ({}), act: async () => ({ ok: true }), pairs: () => [{ id: 'a' }, { id: 'b' }], close() {} };
  const app = await createServer({ demo, now: () => 0, origins: ['https://site.example'] });
  const base = 'http://127.0.0.1:' + await app.listen();
  try {
    for (const url of ['/', '/app.html', '/src/engine.js', '/assets/icon.svg', '/healthz']) assert.equal((await fetch(base + url)).status, 200, url);
    for (const url of ['/gateway/index.js', '/package.json', '/src', '/hosted/index.js', '/..%2fpackage.json', '/render.yaml', '/api/status', '/__proto__']) assert.equal((await fetch(base + url)).status, 404, url);
    const policy = async url => (await fetch(base + url)).headers.get('content-security-policy');
    assert.doesNotMatch(await policy('/app.html'), /connect-src/);
    assert.match(await policy('/live.html'), /connect-src 'self'/);
    assert.equal(await (await fetch(base + '/api/live/pairs')).text(), '{"id":"a"}\n{"id":"b"}');

    const act = (body, headers) => fetch(base + '/api/live/act', { method: 'POST', body, headers }).then(response => response.status);
    assert.equal(await act('{"action":"break"}'), 200);
    assert.equal(await act('{"action":"break"}', { origin: base }), 200);
    assert.equal(await act('{"action":"break"}', { origin: 'https://site.example' }), 200);
    assert.equal(await act('{"action":"break"}', { origin: 'https://other.example' }), 403);
    assert.equal(await act('not json'), 400);
    assert.equal(await act('null'), 400);
    assert.equal(await act('x'.repeat(2000)), 413);
    let last;
    for (let i = 0; i < 40; i++) last = await act('{}');
    assert.equal(last, 429);
  } finally { await app.close(); }
});

test('the limits apply per address and in total, and end after a minute', () => {
  let time = 0;
  const allow = limiter(3, 2, () => time);
  assert.deepEqual(['a', 'a', 'a', 'b', 'c'].map(allow), [true, true, false, true, false]);
  time = 60000;
  assert.equal(allow('a'), true);
});

test('the demo limits each person, and one invented address after another still meets a limit', async () => {
  const demo = { state: async () => ({}), act: async () => ({ ok: true }), pairs: () => [], close() {} }, app = await createServer({ demo, now: () => 0, addressHeader: 'cf-connecting-ip' });
  const base = 'http://127.0.0.1:' + await app.listen(), act = (person, address) => fetch(base + '/api/live/act', { method: 'POST', body: '{}', headers: { 'x-forwarded-for': person + ', 10.9.9.9', 'cf-connecting-ip': address } }).then(response => response.status);
  try {
    const last = async (count, person, address) => { let status; for (let i = 0; i < count; i++) status = await act(person(i), address); return status; };
    assert.equal(await last(31, () => '198.51.100.1', '203.0.113.1'), 429);
    assert.equal(await act('198.51.100.2', '203.0.113.1'), 200, 'another person behind the same site');
    assert.equal(await last(101, i => '198.51.' + i + '.7', '203.0.113.2'), 429);
    assert.equal(await act('198.51.100.3', '203.0.113.3'), 200);
  } finally { await app.close(); }
  await assert.rejects(createServer({ demo, now: () => 0, addressHeader: 'x-real-ip' }), /ADDRESS_HEADER/);
});

test('all addresses of one IPv6 network share a limit', () => {
  const { network } = require('./limiter');
  for (const same of [['2001:db8:1:2::1', '2001:0db8:1:2:ffff:1:2:3', '2001:DB8:1:2::'], ['::1', '0:0:0:0::9'], ['10.0.0.1', '::ffff:10.0.0.1'], ['2001:db8::1', '2001:db8:0:0:5::']]) assert.equal(new Set(same.map(network)).size, 1, same[0]);
  assert.notEqual(network('2001:db8:1:2::1'), network('2001:db8:1:3::1'));
  const allow = limiter(Infinity, 2, () => 0);
  assert.deepEqual(['2001:db8::1', '2001:db8::2', '2001:db8::3', '2001:db9::1'].map(allow), [true, true, false, true]);
});

test('requests that no program expects do not stop the demo', { timeout: 20000 }, async () => {
  const app = await createServer(), port = await app.listen();
  try {
    // A host probes every open port, also the ones that only the demo uses itself.
    for (const target of [app.demo.ports.provider, app.demo.ports.gateway, port]) {
      for (const options of [{ method: 'HEAD' }, {}, { method: 'POST', body: '' }, { method: 'POST', body: '{}' }, { method: 'POST', body: 'null' }]) {
        assert.ok((await fetch('http://127.0.0.1:' + target + '/', options)).status >= 200);
      }
      const socket = net.connect(target, '127.0.0.1');
      socket.on('error', () => {}).resume(); // An unread reply would keep it open.
      socket.end('no http\r\n\r\n');
      await new Promise(resolve => socket.once('close', resolve));
    }
    assert.equal((await fetch('http://127.0.0.1:' + port + '/healthz')).status, 200);
    assert.equal((await app.demo.state()).tasks.length, 3);
  } finally { await app.close(); }
});

test('a visitor sees a refusal, a switch and an automatic rollback', { timeout: 60000 }, async () => {
  const app = await createServer();
  try {
    const { demo } = app;
    const find = async name => (await demo.state()).tasks.find(item => item.task === name);
    const first = (await demo.state()).tasks;
    assert.deepEqual([first[0].checked, first[0].status, first[2].checked], [120, 'Recommend', 120]);
    // The gateway spares copies after a clear miss. If good answers follow, it starts the evidence again.
    assert.ok(first[1].checked <= 120 && first[1].status !== 'Recommend', first[1].checked + ' checks, ' + first[1].status);
    assert.equal((await demo.act({ action: 'break' })).ok, false, 'nothing live can fail yet');
    assert.match((await demo.act({ action: 'promote', task: 'Refund records' })).error, /Not enough evidence/);
    for (const bad of [{ action: 'promote', task: 'constructor' }, { action: 'erase', task: 'Ticket routing' }, {}]) assert.equal((await demo.act(bad)).ok, false);

    assert.equal((await demo.act({ action: 'promote', task: 'Ticket routing' })).ok, true);
    assert.equal((await find('Ticket routing')).route.share, 0.1);
    assert.equal((await demo.act({ action: 'break' })).ok, true);
    while ((await find('Ticket routing')).route) { await demo.tick(); await later(50); }
    const { log, tasks, failed } = await demo.state(), item = tasks.find(row => row.task === 'Ticket routing');
    assert.deepEqual([log[0].action, log[0].by, failed], ['roll back', 'guard', 0]);
    assert.deepEqual([item.checked, item.passed, item.status], [0, 0, 'More samples needed']);
    assert.match(item.reason, /rollback.*new checks/i);
    assert.match((await demo.act({ action: 'promote', task: item.task })).error, /new checks/i);
    assert.equal((await demo.act({ action: 'repair' })).ok, true);
    assert.equal((await demo.state()).incident, 0);
    assert.ok(demo.pairs().some(pair => pair.review && pair.judge.model === 'sample-judge'));
  } finally { await app.close(); }
});
