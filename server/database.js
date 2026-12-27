'use strict';

const { Pool, TypeOverrides } = require('pg');

const types = new TypeOverrides();
// Counts and USD micros fit a JavaScript number. Refuse a value that would lose precision.
types.setTypeParser(20, text => {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error('Number too large');
  return value;
});

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Connect as the app role. Refuses a role that could ignore the separation of tenants. */
async function connect(url, { max = 5 } = {}) {
  const pool = new Pool({ connectionString: url, max, types });
  // An idle connection can break at any time. The pool replaces it.
  pool.on('error', () => {});
  try {
    const { rows: [role] } = await pool.query(`SELECT rolsuper OR rolbypassrls OR EXISTS (SELECT FROM pg_tables WHERE tablename = 'usage_daily'
      AND pg_has_role(current_user, tableowner, 'MEMBER')) AS unsafe FROM pg_roles WHERE rolname = current_user`);
    if (role.unsafe) throw new Error('This database role can read every tenant. Use the role infermizer_app');
  } catch (error) { await pool.end(); throw error; }

  /**
   * Run `work` in one transaction for one tenant. The setting ends with the transaction, so
   * it is safe with a pooler that hands the same connection to another tenant afterwards.
   */
  async function withTenant(tenant, work) {
    if (!uuid.test(tenant)) throw new Error('Invalid tenant ID');
    const client = await pool.connect();
    let broken;
    // The pool does not watch a connection in use. Losing it must fail this request, not the program.
    const lost = error => { broken = error; };
    client.on('error', lost);
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(failure => { broken = failure; });
      throw error;
    } finally { client.off('error', lost); client.release(broken); }
  }

  return { pool, withTenant, close: () => pool.end() };
}

module.exports = { connect, uuid };
