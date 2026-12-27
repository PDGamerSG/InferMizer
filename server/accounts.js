'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } = require('@simplewebauthn/server');
const { uuid } = require('./database');

const hash = token => createHash('sha256').update(token).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const bytes = id => Buffer.from(id.replaceAll('-', ''), 'hex');
const text = part => part.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const roles = ['viewer', 'admin', 'owner'];
const algorithms = [-8, -7, -257]; // Ed25519, ES256 and RS256. Every common device has one of them.
const limits = { invite: '48 hours', session: '12 hours', idle: '2 hours', challenge: 5 * 60e3, waiting: 10000 };

// Every reason for a failed sign-in looks the same from outside.
class SignIn extends Error { constructor(message = 'This passkey is not known here') { super(message); } }

/** A link's or cookie's value: the tenant and a random secret. */
function split(value) {
  if (typeof value !== 'string') return null;
  const [tenant, token, ...rest] = value.split('.');
  return uuid.test(tenant) && /^[A-Za-z0-9_-]{43}$/.test(token ?? '') && !rest.length ? { tenant, token } : null;
}

const member = name => {
  if (typeof name !== 'string' || !/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,80}$/u.test(name) || name !== name.trim()) throw new Error('A user name needs 1 to 80 characters');
  return name;
};
const level = role => { if (!roles.includes(role)) throw new Error('Choose the role viewer, admin or owner'); return role; };

// The two functions below also run with the owner role, which row security may not hold back.
// So they always name the tenant.

/** One new link for a member. Older unused links stop working. */
async function invite(client, tenant, user, by) {
  const token = secret();
  await client.query('DELETE FROM invites WHERE tenant_id = $1 AND user_id = $2', [tenant, user]);
  await client.query(`INSERT INTO invites (tenant_id, token_hash, user_id, created_by, expires_at) VALUES ($1, $2, $3, $4, now() + interval '${limits.invite}')`, [tenant, hash(token), user, by]);
  return tenant + '.' + token;
}
/**
 * For a lost device: its passkeys and every open session end at once. The first line makes two
 * resets wait for each other. Links go first: that waits for somebody who is using one right
 * now, so their new passkey is seen and deleted as well.
 */
async function lockOut(client, tenant, user) {
  await client.query('SELECT 1 FROM members WHERE tenant_id = $1 AND user_id = $2 FOR NO KEY UPDATE', [tenant, user]);
  for (const table of ['invites', 'passkeys', 'sessions']) await client.query(`DELETE FROM ${table} WHERE tenant_id = $1 AND user_id = $2`, [tenant, user]);
}

function accounts(database, { origin, now = Date.now }) {
  const rpID = new URL(origin).hostname, rpName = 'InferMizer';
  const waiting = new Map(); // Challenges that were sent out. Each can be used once.
  const audit = (client, tenant, actor, action, detail = {}) => client.query('INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES ($1, $2, $3, $4)', [tenant, actor, action, detail]);

  function remember(challenge, purpose) {
    for (const [id, item] of waiting) { if (item.until > now() && waiting.size < limits.waiting) break; waiting.delete(id); }
    const id = secret();
    waiting.set(id, { challenge, purpose, until: now() + limits.challenge });
    return id;
  }
  function recall(id, purpose) {
    const item = waiting.get(id);
    waiting.delete(id);
    if (!item || item.until <= now() || item.purpose !== purpose) throw new SignIn('This took too long. Try again');
    return item.challenge;
  }

  async function open(client, tenant, user, action) {
    const token = secret();
    await client.query("DELETE FROM sessions WHERE expires_at <= now()");
    await client.query(`INSERT INTO sessions (tenant_id, token_hash, user_id, expires_at) VALUES ($1, $2, $3, now() + interval '${limits.session}')`, [tenant, hash(token), user]);
    await audit(client, tenant, user, action);
    return tenant + '.' + token;
  }

  const findInvite = async (client, token) => (await client.query(`SELECT i.user_id AS user, m.handle, t.name AS tenant FROM invites i JOIN members m ON m.user_id = i.user_id, tenants t
    WHERE i.token_hash = $1 AND i.expires_at > now()`, [hash(token)])).rows[0];
  const expired = () => new SignIn('This link is not valid any more. Ask an owner for a new one');

  async function joinOptions(link) {
    const { tenant, token } = split(link) ?? (() => { throw expired(); })();
    const found = await database.withTenant(tenant, client => findInvite(client, token));
    if (!found) throw expired();
    const options = await generateRegistrationOptions({ rpName, rpID, userName: found.user + ' at ' + found.tenant, userDisplayName: found.user, userID: new Uint8Array(Buffer.concat([bytes(tenant), bytes(found.handle)])),
      attestationType: 'none', supportedAlgorithmIDs: algorithms, authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
    return { options, user: found.user, tenant: found.tenant, challenge: remember(options.challenge, 'join ' + hash(token)) };
  }

  async function join(link, response, challenge) {
    const { tenant, token } = split(link) ?? (() => { throw expired(); })();
    const expectedChallenge = recall(challenge, 'join ' + hash(token));
    const { verified, registrationInfo } = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, supportedAlgorithmIDs: algorithms, requireUserVerification: true }).catch(() => ({}));
    if (!verified) throw new SignIn('The passkey could not be checked. Try again');
    const { id, publicKey, counter, transports = [] } = registrationInfo.credential;
    return database.withTenant(tenant, async client => {
      // Deleting the link first makes it work once, also when two people use it at the same moment.
      const { rows: [used] } = await client.query('DELETE FROM invites WHERE token_hash = $1 AND expires_at > now() RETURNING user_id AS user', [hash(token)]);
      if (!used) throw expired();
      await client.query('INSERT INTO passkeys (tenant_id, id, user_id, public_key, counter, transports, used_at) VALUES ($1, $2, $3, $4, $5, $6, now())', [tenant, id, used.user, Buffer.from(publicKey), counter, transports]);
      return open(client, tenant, used.user, 'add passkey');
    });
  }

  async function signInOptions() {
    const options = await generateAuthenticationOptions({ rpID, allowCredentials: [], userVerification: 'required' });
    return { options, challenge: remember(options.challenge, 'sign in') };
  }

  async function signIn(response, challenge) {
    const expectedChallenge = recall(challenge, 'sign in');
    const owner = Buffer.from(String(response?.response?.userHandle ?? ''), 'base64url');
    if (owner.length !== 32 || typeof response.id !== 'string') throw new SignIn();
    const tenant = text(owner.subarray(0, 16)), handle = text(owner.subarray(16));
    return database.withTenant(tenant, async client => {
      const { rows: [key] } = await client.query(`SELECT p.id, p.user_id AS user, p.public_key, p.counter, p.transports FROM passkeys p JOIN members m ON m.user_id = p.user_id
        WHERE p.id = $1 AND m.handle = $2 FOR UPDATE OF p`, [response.id, handle]);
      if (!key) throw new SignIn();
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({ response, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter, transports: key.transports } }).catch(() => ({}));
      if (!verified) throw new SignIn();
      await client.query('UPDATE passkeys SET counter = $2, used_at = now() WHERE id = $1', [key.id, authenticationInfo.newCounter]);
      return open(client, tenant, key.user, 'sign in');
    });
  }

  /** Who sends this cookie? The role is read each time, so a change works at once. */
  async function session(cookie) {
    const value = split(cookie);
    if (!value) return null;
    return database.withTenant(value.tenant, async client => {
      const { rows: [row] } = await client.query(`SELECT s.user_id AS user, m.role, t.name AS company, s.seen_at < now() - interval '1 minute' AS old FROM sessions s JOIN members m ON m.user_id = s.user_id, tenants t
        WHERE s.token_hash = $1 AND s.expires_at > now() AND s.seen_at > now() - interval '${limits.idle}'`, [hash(value.token)]);
      if (!row) return null;
      if (row.old) await client.query('UPDATE sessions SET seen_at = now() WHERE token_hash = $1', [hash(value.token)]);
      return { tenant: value.tenant, user: row.user, role: row.role, company: row.company };
    });
  }

  async function signOut(cookie) {
    const value = split(cookie);
    if (value) await database.withTenant(value.tenant, client => client.query('DELETE FROM sessions WHERE token_hash = $1', [hash(value.token)]));
  }

  return { joinOptions, join, signInOptions, signIn, session, signOut };
}

/** Member management for one signed-in person. `team` is that person's store. */
function people(team, actor) {
  // Locks the owners, so two owners cannot remove each other at the same moment.
  async function keepOwner(client, user) {
    const { rows } = await client.query("SELECT user_id FROM members WHERE role = 'owner' FOR UPDATE");
    if (rows.length === 1 && rows[0].user_id === user) throw new Error('This is the last owner. Make somebody else an owner first');
  }
  const known = async (client, user) => {
    // The database would accept the number 1001 for the name "1001", and the rules here would not see that they are the same.
    if (typeof user !== 'string' || !(await client.query('SELECT 1 FROM members WHERE user_id = $1', [user])).rowCount) throw new Error('This person is not a member');
  };
  // Keeps the actor's role until the end, so an owner who is being removed cannot make one more link.
  async function stillOwner(client) {
    const { rows: [me] } = await client.query('SELECT role FROM members WHERE user_id = $1 FOR SHARE', [actor]);
    if (me?.role !== 'owner') throw new Error('This member may not do that');
  }
  const endLinksOf = (client, user) => client.query('DELETE FROM invites WHERE created_by = $1', [user]);
  return {
    list: () => team.inside('admin', async client => (await client.query(`SELECT m.user_id AS user, m.role, (SELECT count(*) FROM passkeys p WHERE p.user_id = m.user_id) AS passkeys,
        (SELECT max(p.used_at) FROM passkeys p WHERE p.user_id = m.user_id) AS used, (SELECT max(i.expires_at) FROM invites i WHERE i.user_id = m.user_id AND i.expires_at > now()) AS invited
      FROM members m ORDER BY m.user_id`)).rows),
    add: (user, role) => team.inside('owner', async client => {
      await stillOwner(client);
      const { rowCount } = await client.query('INSERT INTO members (tenant_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [team.tenant, member(user), level(role)]);
      if (!rowCount) throw new Error('This person is a member already');
      await team.audit(client, 'add member', { user, role });
      return invite(client, team.tenant, user, actor);
    }),
    renew: user => team.inside('owner', async client => {
      await stillOwner(client);
      await known(client, user);
      if (user === actor) throw new Error('Ask another owner to reset your own access');
      await lockOut(client, team.tenant, user);
      await endLinksOf(client, user);
      await team.audit(client, 'reset access', { user });
      return invite(client, team.tenant, user, actor);
    }),
    setRole: (user, role) => team.inside('owner', async client => {
      await known(client, user);
      if (level(role) !== 'owner') await keepOwner(client, user);
      await client.query('UPDATE members SET role = $2 WHERE user_id = $1', [user, role]);
      if (role !== 'owner') await endLinksOf(client, user);
      await team.audit(client, 'change role', { user, role });
    }),
    remove: user => team.inside('owner', async client => {
      await known(client, user);
      await keepOwner(client, user);
      await client.query('DELETE FROM members WHERE user_id = $1', [user]);
      await endLinksOf(client, user);
      await team.audit(client, 'remove member', { user });
    }),
    activity: () => team.inside('owner', async client => (await client.query('SELECT at, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT 200')).rows)
  };
}

module.exports = { accounts, people, invite, lockOut, split, SignIn };
