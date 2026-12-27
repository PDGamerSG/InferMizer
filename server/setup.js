'use strict';

// Guided first setup: prepares the database and hands over the two secrets for the web server.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { parseArgs } = require('node:util');
const { Client } = require('pg');
const { migrate, createTenant, inviteMember } = require('./migrate');
const { connect } = require('./database');
const { siteAddress } = require('./web');
const { askHidden } = require('../gateway/check');

const help = `Usage: node server/setup.js --company NAME --owner NAME --origin ADDRESS [--out FILE]

  --company   Name of the company
  --owner     User name of the first owner
  --origin    Final address of the team page, such as https://team.example.com. Passkeys work only
              on this address, so a later change means new links for everybody
  --out       New file for the settings (default local-data/team.env)

Asks for the direct address of an empty Postgres database with its owner role. That address is not
saved. The other secrets go into the file and, on a Mac, to the clipboard. None is shown.
`;

/** The two addresses made from the owner's: direct for the setup, and pooled for the app role. */
function addresses(text, password) {
  let admin;
  try { admin = new URL(text); } catch { throw new Error('That is not a database address. It begins with postgresql://'); }
  if (!['postgres:', 'postgresql:'].includes(admin.protocol) || !admin.username || !admin.password || admin.pathname.length < 2) throw new Error('The address needs a user, a password and a database name');
  if (decodeURIComponent(admin.username) === 'infermizer_app') throw new Error('Use the owner role of the database, not infermizer_app');
  const neon = /\.neon\.tech$/.test(admin.hostname), local = ['localhost', '127.0.0.1'].includes(admin.hostname);
  if (neon) admin.hostname = admin.hostname.replace(/^([^.]+?)-pooler\./, '$1.');
  admin.search = local ? '' : '?sslmode=verify-full';
  const app = new URL(admin);
  app.username = 'infermizer_app';
  app.password = password;
  if (neon) app.hostname = app.hostname.replace(/^([^.]+)\./, '$1-pooler.');
  return { admin: admin.href, app: app.href };
}

/** Does a company exist already? A role that cannot see all rows counts every prepared database as used. */
async function used(url) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    if (!(await client.query("SELECT to_regclass('public.members') AS name")).rows[0].name) return false;
    return (await client.query('SELECT EXISTS (SELECT FROM members) OR NOT (rolbypassrls OR rolsuper) AS used FROM pg_roles WHERE rolname = current_user')).rows[0].used;
  } finally { await client.end(); }
}

function copy(text) {
  return process.platform === 'darwin' && spawnSync('pbcopy', { input: text }).status === 0;
}
const enter = question => new Promise(resolve => {
  process.stderr.write(question);
  process.stdin.setEncoding('utf8').resume().once('data', () => { process.stdin.pause(); resolve(); });
});

async function main(args, { ask = askHidden, print = console.log, clip = process.stdin.isTTY ? copy : () => false, wait = enter } = {}) {
  const string = { type: 'string' }, { values } = parseArgs({ args, options: { help: { type: 'boolean' }, company: string, owner: string, origin: string, out: string } });
  if (values.help || !args.length) return print(help);
  if (!values.company || !values.owner || !values.origin) throw new Error('Give --company, --owner and --origin');
  const origin = siteAddress(values.origin), file = path.resolve(values.out ?? 'local-data/team.env');
  if (fs.existsSync(file)) throw new Error(file + ' exists already. A second setup would make a second company. Move the file away if you want that');
  const { admin, app } = addresses(await ask('Direct database address of the owner role (not shown, not saved): '), randomBytes(24).toString('hex'));
  const key = randomBytes(32).toString('hex');

  // A second run would give the app role a new password and cut off a server that uses the old one.
  if (await used(admin)) throw new Error('This database is set up already. The setup is only for an empty one');
  print('Creating the tables.');
  await migrate(admin, app);
  await (await connect(app)).close();
  print('The app role can connect' + (new URL(app).hostname.includes('-pooler.') ? ' through the pooler.' : '.'));
  const tenant = await createTenant(admin, values.company, values.owner);
  const settings = { DATABASE_URL: app, INFERMIZER_PSEUDONYM_KEY: key, INFERMIZER_WEB_ORIGIN: origin, INFERMIZER_TENANT: tenant, INFERMIZER_USER: values.owner };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Object.entries(settings).map(([name, value]) => name + "='" + value.replaceAll("'", "'\\''") + "'\n").join(''), { flag: 'wx', mode: 0o600 });
  print('Settings saved in ' + file + '. Keep a copy in a password manager: without INFERMIZER_PSEUDONYM_KEY, nobody can match people to their codes again.');
  const link = origin + '/join.html#' + await inviteMember(admin, tenant, values.owner);

  for (const [name, value, use] of [['DATABASE_URL', app, 'Paste it as DATABASE_URL in the settings of your web server.'], ['INFERMIZER_PSEUDONYM_KEY', key, 'Paste it as INFERMIZER_PSEUDONYM_KEY.'], ['your sign-in link', link, 'Open it when the server runs. It works once, for 48 hours.']]) {
    if (!clip(value)) {
      if (value === link) { fs.appendFileSync(file, "# Sign-in link of the first owner. It works once, for 48 hours.\n# " + link + '\n'); print('The sign-in link is at the end of that file.'); }
      continue;
    }
    await wait('Copied ' + name + '. ' + use + ' Then press Enter. ');
  }
  clip('');
  print('Done.');
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  // Database messages can repeat an address, so only their code is shown.
  console.error(error.severity ? 'Database error ' + error.code : error.code ? 'Could not connect: ' + error.code : error.message);
  process.exitCode = 1;
});
module.exports = { main, addresses };
