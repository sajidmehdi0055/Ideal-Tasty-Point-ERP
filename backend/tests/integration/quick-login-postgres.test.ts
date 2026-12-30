import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

/**
 * TEST COPY quick login (identity/quick-login.ts) against the real server
 * (`tsx src/server.ts`) and real PostgreSQL: the start-up guards refuse a
 * set TEST_QUICK_LOGIN outside the laptop test copy; with the flag unset the
 * routes do not exist; on a _test database, loopback HOST and NODE_ID
 * laptop-test the buttons' list and the sign-in work and are audited.
 */
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

interface Outcome { kind: 'listening'; child: ChildProcess; port: number; output: () => string }
type Exited = { kind: 'exited'; code: number | null; output: string };

describe('TEST_QUICK_LOGIN (spawned server, real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const testName = `itp_quick_${suffix}_test`;
  const realName = `itp_quick_${suffix}_real`;
  const urlFor = (database: string) => { const url = new URL(connectionString); url.pathname = `/${database}`; return url.toString(); };
  const server = new Pool({ connectionString, max: 1 });
  let db: Pool;
  const running: ChildProcess[] = [];
  const ids = { owner: randomUUID(), manager: randomUUID(), retired: randomUUID() };

  beforeAll(async () => {
    await server.query(`CREATE DATABASE ${testName}`);
    await server.query(`CREATE DATABASE ${realName}`);
    await runAuthoritativeMigrate(urlFor(testName), 'public');
    db = new Pool({ connectionString: urlFor(testName), max: 2 });
    const hash = await hashPassword(`pw-${randomUUID()}`);
    await db.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password, active)
       VALUES ($1, 'quick.owner', 'Quick Owner', 'OWNER', 'branch-main', $4, false, true),
              ($2, 'quick.manager', 'Quick Manager', 'MANAGER', 'branch-main', $4, true, true),
              ($3, 'quick.retired', 'Retired Cashier', 'CASHIER', 'branch-main', $4, true, false)`,
      [ids.owner, ids.manager, ids.retired, hash],
    );
  }, 120_000);

  afterAll(async () => {
    for (const child of running) if (child.exitCode === null) child.kill('SIGKILL');
    await db?.end();
    // Only the two databases this test created (random names) are removed.
    for (const name of [testName, realName]) {
      if (name.includes(suffix)) await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
    await server.end();
  });

  async function start(env: Record<string, string>): Promise<Outcome | Exited> {
    const port = 20000 + Math.floor(Math.random() * 10000);
    const child = spawn(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], {
      cwd: resolve('.'),
      env: {
        PATH: process.env.PATH ?? '', DOTENV_CONFIG_PATH: '/nonexistent', DATABASE_URL: urlFor(testName), PORT: String(port),
        NOTIFICATION_WORKER: 'off', AUTH_JWT_SECRET: `quick-test-${randomUUID()}-${randomUUID()}`, ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.push(child);
    let output = '';
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`server neither started nor exited: ${output.slice(-500)}`)), 30_000);
      child.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('Server listening')) { clearTimeout(timer); done({ kind: 'listening', child, port, output: () => output }); }
      });
      child.stderr!.on('data', (chunk: Buffer) => { output += chunk.toString(); });
      child.once('exit', code => { clearTimeout(timer); setTimeout(() => done({ kind: 'exited', code, output }), 50); });
    });
  }

  const ON = { TEST_QUICK_LOGIN: 'on', HOST: '127.0.0.1', NODE_ID: 'laptop-test' };

  it.each([
    ['a database not ending in _test or _demo', { real: 'yes' }, 'does not end in _test or _demo'],
    ['a LAN HOST', { HOST: '0.0.0.0' }, 'HOST must be 127.0.0.1, ::1 or localhost'],
    ['another NODE_ID', { NODE_ID: 'main' }, 'NODE_ID must be "laptop-test"'],
    ['a flag other than "on"', { TEST_QUICK_LOGIN: 'yes' }, 'TEST_QUICK_LOGIN must be exactly "on"'],
  ] as [string, Record<string, string>, string][])('refuses to start with the flag set on %s', async (_case, overrides, message) => {
    const { real, ...rest } = overrides;
    const outcome = await start({ ...ON, ...rest, ...(real ? { DATABASE_URL: urlFor(realName) } : {}) });
    expect(outcome.kind).toBe('exited');
    const exited = outcome as Exited;
    expect(exited.code).toBe(1);
    expect(exited.output).toContain(message);
    expect(exited.output).toContain('The API was not started.');
  }, 60_000);

  it('TEST_OWNER_LOGIN: refuses a real database and a copy; on a test database the buttons wait for the Owner', async () => {
    for (const [env, message] of [[{ DATABASE_URL: urlFor(realName) }, 'does not end in _test or _demo'], [{ TEST_QUICK_LOGIN: 'on' }, 'only one of them'],
      [{ SYNC_ROLE: 'copy' }, 'live copy']] as [Record<string, string>, string][]) {
      const outcome = await start({ TEST_OWNER_LOGIN: 'on', HOST: '127.0.0.1', NODE_ID: 'main', ...env });
      expect([outcome.kind, (outcome as Exited).output]).toEqual(['exited', expect.stringContaining(message)]);
    }
    const { child, port, output } = await start({ TEST_OWNER_LOGIN: 'on', HOST: '127.0.0.1', NODE_ID: 'main' }) as Outcome;
    try {
      expect(output()).toContain('TEST login buttons are ACTIVE');
      expect((await fetch(`http://127.0.0.1:${port}/api/auth/quick-login/users`)).status).toBe(404);
    } finally {
      child.kill('SIGTERM');
    }
  }, 90_000);

  it('without the flag the quick-login routes do not exist (404)', async () => {
    const outcome = await start({ HOST: '127.0.0.1', NODE_ID: 'laptop-test' });
    expect(outcome.kind).toBe('listening');
    const { child, port, output } = outcome as Outcome;
    try {
      expect((await fetch(`http://127.0.0.1:${port}/api/auth/quick-login/users`)).status).toBe(404);
      const post = await fetch(`http://127.0.0.1:${port}/api/auth/quick-login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_id: ids.owner }),
      });
      expect(post.status).toBe(404);
      expect(output()).not.toContain('quick login is ACTIVE');
    } finally {
      child.kill('SIGTERM');
    }
  }, 60_000);

  it('on the test copy: WARN at start, lists active users, signs in without a password, audits, refuses inactive', async () => {
    const outcome = await start(ON);
    expect(outcome.kind).toBe('listening');
    const { child, port, output } = outcome as Outcome;
    const base = `http://127.0.0.1:${port}`;
    try {
      expect(output()).toMatch(/"level":40.*TEST_QUICK_LOGIN=on: TEST COPY quick login is ACTIVE/);
      const list = await fetch(`${base}/api/auth/quick-login/users`);
      expect(list.status).toBe(200);
      const { users } = await list.json() as { users: Record<string, unknown>[] };
      expect(users.map(user => user.id).sort()).toEqual([ids.owner, ids.manager].sort());
      for (const user of users) expect(Object.keys(user).sort()).toEqual(['display_name', 'id', 'role', 'username']);

      const signIn = (userId: string) => fetch(`${base}/api/auth/quick-login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user_id: userId }),
      });
      const response = await signIn(ids.manager);
      expect(response.status).toBe(200);
      const body = await response.json() as { access_token: string; user: { id: string; must_change_password: boolean } };
      expect(body.user).toMatchObject({ id: ids.manager, must_change_password: false });
      expect(response.headers.get('set-cookie')).toMatch(/^itp_refresh=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\/api\/auth; Max-Age=\d+$/);
      const suppliers = await fetch(`${base}/api/inventory/suppliers`, { headers: { authorization: `Bearer ${body.access_token}` } });
      expect(suppliers.status).toBe(200);

      const audit = await db.query<{ event_type: string; actor_user_id: string; details: Record<string, unknown> }>(
        `SELECT event_type, actor_user_id, details FROM identity_audit WHERE target_user_id = $1 ORDER BY occurred_at`, [ids.manager],
      );
      expect(audit.rows).toEqual([{ event_type: 'LOGIN_SUCCEEDED', actor_user_id: ids.manager, details: { session_id: expect.any(String), quick_test_login: true } }]);
      const session = await db.query('SELECT user_id, revoked_at FROM user_session WHERE id = $1', [audit.rows[0]!.details.session_id]);
      expect(session.rows).toEqual([{ user_id: ids.manager, revoked_at: null }]);
      // The stored first-password-change flag is untouched.
      expect((await db.query('SELECT must_change_password FROM app_user WHERE id = $1', [ids.manager])).rows[0].must_change_password).toBe(true);

      const retired = await signIn(ids.retired);
      expect(retired.status).toBe(401);
      expect(retired.headers.get('set-cookie')).toBeNull();
      const failed = await db.query<{ event_type: string; details: Record<string, unknown> }>(
        `SELECT event_type, details FROM identity_audit WHERE target_user_id = $1`, [ids.retired],
      );
      expect(failed.rows).toEqual([{ event_type: 'LOGIN_FAILED', details: { reason: 'INACTIVE', source: 'quick-test-login', quick_test_login: true } }]);
    } finally {
      child.kill('SIGTERM');
    }
  }, 60_000);
});
