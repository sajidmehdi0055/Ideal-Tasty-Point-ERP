import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/errors.js';
import type { SessionView, UserSessionRow } from '../../src/identity/application/user-service.js';
import { signAccessToken } from '../../src/identity/crypto/jwt.js';
import { hashRefreshToken, newRefreshToken } from '../../src/identity/crypto/tokens.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { createHarness, PASSWORD, sleep, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 7.4 part 2, expired logins are marked ended (docs/engineering/mahir-7.4b-expired-logins-contract.md
 * 5, criteria 1 to 7) on real PostgreSQL as the runtime role with the shipped grants, through the real login.
 */
const h = createHarness('mahir74b', { quickTestLogin: true });
/** The same value as the harness gives the app (a test constant). */
const JWT_SECRET = 'pos2-integration-secret-0123456789abcdefghijklmn';
const MIGRATION = '202612310670_identity_session_expired_reason';
const WAVES = Number(process.env.LOCK_ORDER_WAVES ?? 10);
const PEOPLE = 6;
const people = Array.from({ length: PEOPLE }, (_, i) => `Till${i}`);

/** What the server could not answer: the PostgreSQL code (40P01 = deadlock) or the error's name. */
const serverErrors: string[] = [];
h.app.addHook('onError', async (_request, _reply, error) => {
  if (error instanceof AppError || error.name === 'ZodError') return;
  serverErrors.push(String((error as { code?: unknown }).code ?? error.name));
});

type Expiry = 'live' | 'idle' | 'absolute';
interface Login { sessionId: string; refresh: string; token: string }
/** A login of `who` written by the schema owner, live or already run out, with its cookie and access token. */
async function newLogin(who: string, expiry: Expiry = 'live'): Promise<Login> {
  const sessionId = randomUUID();
  const refresh = newRefreshToken();
  await h.admin.query(
    `INSERT INTO user_session (id, user_id, refresh_token_hash, idle_expires_at, absolute_expires_at)
     VALUES ($1, $2, $3, now() + $4::interval, now() + $5::interval)`,
    // The table keeps idle <= absolute: a login past its absolute end is past its idle end too.
    [sessionId, h.users[who]!.id, hashRefreshToken(refresh), expiry === 'live' ? '1 hour' : '-2 minutes', expiry === 'absolute' ? '-1 minute' : '1 day']);
  return { sessionId, refresh, token: signAccessToken({ sub: h.users[who]!.id, sid: sessionId }, JWT_SECRET, new Date(), 900) };
}
/** A phone that receives alerts on this login (what the subscribe route stores). */
const alerts = (sessionId: string) => h.admin.query(
  `INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret, device_label, lock_screen_ack_at)
   SELECT $1, user_id, id, $2, $3, $4, 'Phone', now() FROM user_session WHERE id = $5`,
  [randomUUID(), `https://push.stub.test/${randomUUID()}`, 'B'.repeat(87), 'A'.repeat(22), sessionId]);
const deviceOff = (sessionId: string) => h.admin.query(
  `UPDATE push_subscription SET disabled_at = clock_timestamp(), disabled_reason = 'USER_TURNED_OFF' WHERE session_id = $1`, [sessionId]);
const row = async (sessionId: string) => (await h.admin.query(
  'SELECT to_jsonb(s) AS s FROM user_session s WHERE id = $1', [sessionId])).rows[0].s as Record<string, unknown>;
const reason = async (sessionId: string) => (await row(sessionId)).revoked_reason;
const login = (who: string, password = PASSWORD) =>
  h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: h.users[who]!.username, password } });
const totals = async () => ({
  sessions: await h.count('SELECT count(*) AS n FROM user_session'),
  audit: await h.count('SELECT count(*) AS n FROM identity_audit'),
});

beforeAll(async () => {
  await h.setUp();
  const department = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Pizza') })).json().id as string;
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Other', 'CASHIER');
  await h.addUser('Screen', 'STATION', { department });
  for (const who of people) await h.addUser(who, 'CASHIER');
}, 180_000);
afterAll(() => h.tearDown());

describe('marking at a successful login (Mahir 7.4 part 2)', () => {
  it('marks only this person\'s run-out logins without an active device, and the lists stay the same (criteria 1 to 4)', async () => {
    const idle = await newLogin('Manager', 'idle');
    const absolute = await newLogin('Manager', 'absolute');
    const phone = await newLogin('Manager', 'absolute');
    await h.admin.query(`UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = now() WHERE id = $1`, [phone.sessionId]);
    const off = await newLogin('Manager', 'idle');
    await alerts(off.sessionId);
    await deviceOff(off.sessionId);
    const withAlerts = await newLogin('Manager', 'idle');
    await alerts(withAlerts.sessionId);
    const live = await newLogin('Manager');
    const ended = await newLogin('Manager', 'idle');
    await h.admin.query(`UPDATE user_session SET revoked_at = now(), revoked_reason = 'REVOKED_BY_OWNER' WHERE id = $1`, [ended.sessionId]);
    const someoneElse = await newLogin('Other', 'idle');
    const marked = [idle, absolute, phone, off];
    const untouched = [withAlerts, live, ended, someoneElse];
    const before = await Promise.all([...marked, ...untouched].map(l => row(l.sessionId)));

    const lists = async () => ({
      one: (await h.ok('Owner', 'GET', `/api/users/${h.users.Manager!.id}/sessions`)).json() as SessionView[],
      all: ((await h.ok('Owner', 'GET', '/api/users/sessions')).json().sessions as UserSessionRow[]).filter(r => r.user.id === h.users.Manager!.id),
    });
    const listed = await lists();

    // A wrong password marks nothing.
    expect((await login('Manager', 'not-the-password-1')).statusCode).toBe(401);
    expect(await Promise.all([...marked, ...untouched].map(l => row(l.sessionId)))).toEqual(before);

    const audits = await h.count('SELECT count(*) AS n FROM identity_audit');
    const answer = await login('Manager');
    expect(answer.statusCode).toBe(200);
    expect(Object.keys(answer.json()).sort()).toEqual(['access_token', 'expires_in', 'user']);
    const added = (await h.admin.query('SELECT event_type FROM identity_audit ORDER BY occurred_at DESC, id LIMIT $1',
      [await h.count('SELECT count(*) AS n FROM identity_audit') - audits])).rows;
    expect(added).toEqual([{ event_type: 'LOGIN_SUCCEEDED' }]);

    for (const [i, l] of marked.entries()) {
      const now = await row(l.sessionId);
      expect(now.revoked_reason).toBe('EXPIRED');
      // Nothing else changes: the expiry times stay as the record of when it ran out.
      expect({ ...now, revoked_at: null, revoked_reason: null }).toEqual(before[i]);
    }
    expect(await Promise.all(untouched.map(l => row(l.sessionId)))).toEqual(before.slice(marked.length));
    expect(await h.count('SELECT count(*) AS n FROM push_subscription WHERE session_id = $1 AND disabled_at IS NULL', [withAlerts.sessionId])).toBe(1);

    const sid = JSON.parse(Buffer.from(String(answer.json().access_token).split('.')[1]!, 'base64url').toString()).sid as string;
    const after = await lists();
    expect(after.one.filter(s => s.id !== sid)).toEqual(listed.one);
    expect(after.all.filter(s => s.id !== sid)).toEqual(listed.all);
    expect(after.one.map(s => s.id)).toContain(sid);

    // The device goes off: the next login (quick login, the same path) marks that one too.
    await deviceOff(withAlerts.sessionId);
    const quick = await h.app.inject({ method: 'POST', url: '/api/auth/quick-login', payload: { user_id: h.users.Manager!.id } });
    expect(quick.statusCode, quick.body).toBe(200);
    expect(await reason(withAlerts.sessionId)).toBe('EXPIRED');
    expect(await reason(live.sessionId)).toBeNull();
  });

  it('never marks a department screen login; its replacement is as before (criterion 1)', async () => {
    const sid = JSON.parse(Buffer.from(h.users.Screen!.token.split('.')[1]!, 'base64url').toString()).sid as string;
    expect((await login('Screen')).statusCode).toBe(200);
    expect(await reason(sid)).toBe('REPLACED_BY_LOGIN');
    expect(await h.count(`SELECT count(*) AS n FROM user_session WHERE revoked_reason = 'EXPIRED' AND session_class = 'STATION_SCREEN'`)).toBe(0);
  });

  it('a failed login transaction leaves nothing marked (criterion 4)', async () => {
    const old = await newLogin('Other', 'idle');
    await h.admin.query(`CREATE FUNCTION fail_login() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced'; END $$;
      CREATE TRIGGER fail_login BEFORE INSERT ON identity_audit FOR EACH ROW WHEN (NEW.event_type = 'LOGIN_SUCCEEDED') EXECUTE FUNCTION fail_login()`);
    try {
      serverErrors.length = 0;
      const sessions = await h.count('SELECT count(*) AS n FROM user_session');
      expect((await login('Other')).statusCode).toBe(500);
      expect(serverErrors).toEqual(['P0001']);
      expect(await reason(old.sessionId)).toBeNull();
      expect(await h.count('SELECT count(*) AS n FROM user_session')).toBe(sessions);
    } finally {
      await h.admin.query('DROP TRIGGER fail_login ON identity_audit; DROP FUNCTION fail_login()');
    }
    expect((await login('Other')).statusCode).toBe(200);
    expect(await reason(old.sessionId)).toBe('EXPIRED');
  });

  it('a marked login is refused as before: no reuse alarm, no row added or deleted (criterion 5)', async () => {
    const old = await newLogin('Other', 'idle');
    const ask = async () => {
      const refresh = await h.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: `itp_refresh=${old.refresh}` } });
      const me = await h.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${old.token}` } });
      return [refresh.statusCode, refresh.json(), me.statusCode, me.json()];
    };
    const unmarked = await ask();
    expect([unmarked[0], unmarked[2]]).toEqual([401, 401]);
    expect((await login('Other')).statusCode).toBe(200);
    expect(await reason(old.sessionId)).toBe('EXPIRED');
    const before = await totals();
    expect(await ask()).toEqual(unmarked);
    expect(await totals()).toEqual(before);
    const single = await h.call('Owner', 'POST', `/api/users/${h.users.Other!.id}/sessions/${old.sessionId}/revoke`);
    expect([single.statusCode, single.json().error]).toEqual([404, 'SESSION_NOT_FOUND']);
  });

  it('waits for an uncommitted expiry slide of a run-out login, then leaves it open', async () => {
    const old = await newLogin('Other', 'idle');
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      // What a refresh that started just before the expiry does, still uncommitted.
      await client.query(`UPDATE user_session SET idle_expires_at = now() + interval '1 hour' WHERE id = $1`, [old.sessionId]);
      const answer = login('Other');
      let waits = 0;
      for (let i = 0; i < 1000 && waits === 0; i += 1) {
        await sleep(5);
        waits = await h.count(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      }
      expect(waits).toBe(1);
      await client.query('COMMIT');
      expect((await answer).statusCode).toBe(200);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await reason(old.sessionId)).toBeNull();
  });

  it(`parallel logins of one person, and login against logout, refresh and sign-out-all: ${WAVES} waves, no deadlock, no 5xx (criterion 6)`, async () => {
    serverErrors.length = 0;
    const seen: number[] = [];
    for (let wave = 0; wave < WAVES; wave += 1) {
      const sets = await Promise.all(people.map(async who => ({
        who, run: [await newLogin(who, 'idle'), await newLogin(who, 'absolute')], live: await newLogin(who),
      })));
      const answers = await Promise.all(sets.flatMap(({ who, run, live }, i) => {
        const cookie = { cookie: `itp_refresh=${[live, run[0]!][wave % 2]!.refresh}` };
        const against = [
          () => login(who),
          () => h.app.inject({ method: 'POST', url: '/api/auth/logout', headers: cookie }),
          () => h.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: cookie }),
          () => h.call('Owner', 'POST', `/api/users/${h.users[who]!.id}/revoke-sessions`, {}),
        ][(wave + i) % 4]!;
        return [login(who), against()];
      }));
      seen.push(...answers.map(a => a.statusCode));
      // Each run-out login ended exactly once, whoever came first.
      expect(await h.count('SELECT count(*) AS n FROM user_session WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL',
        [sets.flatMap(s => s.run.map(l => l.sessionId))])).toBe(0);
    }
    expect(serverErrors).toEqual([]);
    // 401: a refresh of a run-out or ended login.
    expect(seen.filter(code => ![200, 204, 401].includes(code))).toEqual([]);
  }, 300_000);
});

describe(`migration ${MIGRATION} (criterion 7)`, () => {
  const connectionString = process.env.TEST_DATABASE_URL!;
  const schema = `mahir74bm_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
  const check = async () => (await admin.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE connamespace = $1::regnamespace AND conname = 'user_session_revoked_reason_check'`,
    [schema])).rows[0]!.def;
  const rows = async () => (await admin.query('SELECT to_jsonb(s) AS s FROM user_session s ORDER BY id')).rows;

  beforeAll(async () => { await admin.query(`CREATE SCHEMA ${schema}`); });
  afterAll(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('fresh run, no-op re-run, upgrade leaves expired rows alone, Down restores, Down refused with an EXPIRED row', async () => {
    await runAuthoritativeMigrate(connectionString, schema);
    const up = await check();
    expect(up).toContain("'EXPIRED'");
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await check()).toBe(up);

    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await runAuthoritativeMigrateDown(connectionString, schema);
    const down = await check();
    expect(down).toBe(up.replace(", 'EXPIRED'::text", ''));

    const user = randomUUID();
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
      VALUES ($1, 'old.cashier', 'Old', 'CASHIER', 'branch-a', 'scrypt$16384$8$1$c2FsdA==$aGFzaA==', false)`, [user]);
    await admin.query(`INSERT INTO user_session (id, user_id, refresh_token_hash, idle_expires_at, absolute_expires_at)
      VALUES ($1, $2, $3, now() - interval '1 day', now() - interval '1 hour')`, [randomUUID(), user, hashRefreshToken(newRefreshToken())]);
    const before = await rows();
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await rows()).toEqual(before);

    await admin.query(`UPDATE user_session SET revoked_at = now(), revoked_reason = 'EXPIRED'`);
    const marked = await rows();
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of expired login marking refused/);
    expect(await check()).toBe(up);
    expect(await rows()).toEqual(marked);
  }, 180_000);
});
