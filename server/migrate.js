'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { invite, lockOut } = require('./accounts');

const folder = path.join(__dirname, 'migrations');
const role = 'infermizer_app';

/**
 * Apply new migrations through the direct database address, one transaction each. Then set
 * the app role's password to the one in `appUrl`, so both sides always agree.
 */
async function migrate(adminUrl, appUrl) {
  const app = new URL(appUrl);
  if (decodeURIComponent(app.username) !== role || !app.password) throw new Error('DATABASE_URL must use the role ' + role + ' and a password');
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  const applied = [];
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('infermizer migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, hash text NOT NULL, at timestamptz NOT NULL DEFAULT now())');
    const { rows } = await client.query('SELECT name, hash FROM schema_migrations');
    const known = new Map(rows.map(row => [row.name, row.hash]));
    for (const name of fs.readdirSync(folder).filter(file => file.endsWith('.sql')).sort()) {
      const sql = fs.readFileSync(path.join(folder, name), 'utf8');
      const hash = createHash('sha256').update(sql).digest('hex');
      if (known.has(name)) {
        if (known.get(name) !== hash) throw new Error('Migration ' + name + ' changed after it was applied. Add a new file instead');
        continue;
      }
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, hash) VALUES ($1, $2)', [name, hash]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      applied.push(name);
    }
    const { rows: [statement] } = await client.query('SELECT format($1, $2::text) AS text', ['ALTER ROLE ' + role + ' LOGIN PASSWORD %L', decodeURIComponent(app.password)]);
    await client.query(statement.text);
  } finally { await client.end(); }
  return applied;
}

// The table owner is bound by the tenant rule as well, unless its role can bypass it.
async function asOwner(adminUrl, tenant, work) {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    await work(client);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { await client.end(); }
}

/** Create a tenant with its first owner. The app role cannot do this. */
async function createTenant(adminUrl, name, owner) {
  const id = randomUUID();
  await asOwner(adminUrl, id, async client => {
    await client.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [id, name]);
    await client.query("INSERT INTO members (tenant_id, user_id, role) VALUES ($1, $2, 'owner')", [id, owner]);
    await client.query("INSERT INTO audit_log (tenant_id, actor, action) VALUES ($1, $2, 'create tenant')", [id, owner]);
  });
  return id;
}

/** Add a member or change a role. */
const setMember = (adminUrl, tenant, user, level) => asOwner(adminUrl, tenant, async client => {
  await client.query(`INSERT INTO members (tenant_id, user_id, role) VALUES ($1, $2, $3)
    ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [tenant, user, level]);
  await client.query("INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, 'database owner', 'set member', $2)", [tenant, { user, role: level }]);
});

/** A private link for a member, made by whoever runs the database. It signs out the devices of this member. */
async function inviteMember(adminUrl, tenant, user) {
  let link;
  await asOwner(adminUrl, tenant, async client => {
    if (!(await client.query('SELECT 1 FROM members WHERE tenant_id = $1 AND user_id = $2', [tenant, user])).rowCount) throw new Error('This person is not a member');
    await lockOut(client, tenant, user);
    link = await invite(client, tenant, user, 'database owner');
    await client.query("INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, 'database owner', 'reset access', $2)", [tenant, { user }]);
  });
  return link;
}

module.exports = { migrate, createTenant, setMember, inviteMember };
