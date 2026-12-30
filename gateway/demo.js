'use strict';

// Shows the whole path on this computer with invented models: no key, no cost, no network.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { configure } = require('./config');
const { createGateway } = require('./index');
const { mockProvider } = require('./mock');

const queues = ['billing', 'access', 'bug'];
// Requests that differ only in a number would count as copies of one request.
const word = number => number.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);

async function main() {
  let incident = false;
  const provider = await mockProvider(({ model, messages }) => {
    const [, kind, number] = messages[0].content.match(/^(Route|Refund) (\d+)/);
    if (incident && model === 'demo-small') return { status: 503 };
    if (kind === 'Route') return { text: JSON.stringify({ queue: queues[number % 3] }), delay: 1 };
    // The small model sometimes leaves a field out of the refund record.
    return { text: JSON.stringify(model === 'demo-small' && number % 4 === 0 ? { amount: 10 } : { amount: 10, approved: true }), delay: 1 };
  });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-demo-'));
  const secrets = { client: randomBytes(24).toString('hex'), admin: randomBytes(24).toString('hex') };
  const config = configure({ port: 0, dataDir,
    providers: { mock: { url: provider.url } },
    models: { large: { provider: 'mock', model: 'demo-large', price: { input: 3, output: 15 } },
      small: { provider: 'mock', model: 'demo-small', price: { input: 0.2, output: 1 } } },
    shadow: { sample: 1, candidates: { large: ['small'] }, storeAnswers: true },
    rollout: { requests: 25, stepSeconds: 0, latencyRatio: 0 } });
  const gateway = createGateway(config, secrets);

  try {
    const base = 'http://127.0.0.1:' + await gateway.listen();
    const call = async (url, token, body, headers = {}) => {
      const response = await fetch(base + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { authorization: 'Bearer ' + token, ...(body && { 'content-type': 'application/json' }), ...headers } });
      return { status: response.status, model: response.headers.get('x-infermizer-model'), body: await response.json() };
    };
    const admin = (url, body) => call('/api/' + url, secrets.admin, body);
    let number = 0;
    // Send requests until `stop` says so, and count who answered.
    async function traffic(kind, task, limit, stop = () => false) {
      const served = { large: 0, small: 0, failed: 0 };
      for (let sent = 0; sent < limit && !await stop(); sent += 10) {
        await Promise.all(Array.from({ length: 10 }, async () => {
          const n = ++number;
          const reply = await call('/v1/chat/completions', secrets.client, { model: 'large', messages: [{ role: 'user', content: kind + ' ' + n + ' for ' + word(n) }] },
            { 'x-infermizer-employee': 'Person ' + n % 97, 'x-infermizer-team': 'Support', 'x-infermizer-task': task });
          served[reply.status === 200 ? reply.model : 'failed']++;
        }));
      }
      return served.large + ' answered by large, ' + served.small + ' by small, ' + served.failed + ' failed';
    }
    const routing = { task: 'Ticket routing', current: 'large', candidate: 'small' };
    const active = async () => (await admin('status')).body.routes[0];

    console.log('1. Shadow traffic: users get the large model, copies go to the small one.');
    console.log('   ' + await traffic('Route', 'Ticket routing', 60));
    console.log('   ' + await traffic('Refund', 'Refund records', 60));
    await gateway.settled();
    for (const card of (await admin('scorecards')).body.scorecards) {
      console.log('   ' + card.task + ': ' + card.passed + ' of ' + card.pairs + ' pairs passed. ' + card.status + '.');
    }
    const { budget } = (await admin('status')).body;
    console.log('   Shadow spend today: $' + (budget.spentMicros / 1e6).toFixed(4) + ' of $' + budget.capMicros / 1e6 + '.');

    console.log('\n2. Promote the refund task.');
    console.log('   ' + (await admin('promote', { ...routing, task: 'Refund records' })).body.error.message + '.');

    console.log('\n3. Promote ticket routing.');
    console.log('   Accepted at ' + (await admin('promote', routing)).body.share * 100 + '%.');

    console.log('\n4. The small model breaks. Copies are off here, so only live traffic can show it.');
    incident = true;
    config.shadow.sample = 0;
    console.log('   ' + await traffic('Route', 'Ticket routing', 2000, async () => !await active()));
    console.log('   ' + (await admin('status')).body.fallbacks + ' failed calls to the small model were answered by the large one instead.');
    const last = (await admin('rollouts')).body.rollouts.at(-1);
    console.log('   ' + (last.by === 'guard' ? 'Automatic' : 'Manual') + ' ' + last.action + ': ' + last.reason);

    console.log('\n5. The small model recovers. Promote again.');
    incident = false;
    config.shadow.sample = 1;
    await admin('promote', { ...routing, override: 'The incident is over' });
    console.log('   ' + await traffic('Route', 'Ticket routing', 3000, async () => (await active()).state === 'complete'));

    console.log('\nRollout log');
    for (const entry of (await admin('rollouts')).body.rollouts) {
      console.log('   ' + entry.action.padEnd(9) + ' ' + String(Math.round(entry.share * 100)).padStart(3) + '%  ' + (entry.override ?? entry.reason ?? entry.evidence));
    }
  } finally {
    await gateway.close();
    provider.close();
    fs.rmSync(dataDir, { recursive: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
