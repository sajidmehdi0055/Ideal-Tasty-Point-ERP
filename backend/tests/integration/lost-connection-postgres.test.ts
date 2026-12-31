import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { withRetriedTransaction, withTransaction } from '../../src/inventory/persistence/transaction.js';
import { generateVapidKeys } from '../../src/notifications/push/vapid.js';
import { inTransaction } from '../../src/platform/db/pg-transaction.js';
import { noUncaughtErrors } from '../helpers/uncaught.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { ownCluster, PG_BIN_DIR, type OwnCluster } from './helpers/own-cluster.js';
import { buildServer, startServer, type Running } from './helpers/spawned-server.js';

/**
 * docs/engineering/fix-lost-database-connection.md: a lost PostgreSQL connection fails the work that used it and never ends
 * the process. Exact moments (same packet, each statement) are in tests/unit/lost-connection.test.ts.
 */
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const PASSWORD = 'lost-connection-password-1';
const BUILD_DIR = resolve(`.tmp-server-build-${randomUUID().slice(0, 8)}`);
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

/** The same database with a search path and a name to find (and end) the connections by. */
const urlFor = (base: string, schema: string, name: string) => {
  const url = new URL(base);
  url.searchParams.set('options', `-c search_path=${schema}`);
  url.searchParams.set('application_name', name);
  return url.toString();
};

/** Ends every connection called `name`, again and again at random moments, until stopped; answers how many it ended. */
function killer(admin: Pool, name: string, everyMs: number) {
  let on = true;
  const seen = { kills: 0 };
  const running = (async () => {
    while (on) {
      seen.kills += (await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [name])).rowCount ?? 0;
      await sleep(Math.random() * everyMs);
    }
  })();
  return { seen, stop: async () => { on = false; await running; } };
}

describe('transactions whose connections are ended at random moments (real PostgreSQL)', () => {
  noUncaughtErrors();
  const schema = `lost_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query('CREATE TABLE pair (id integer NOT NULL, half integer NOT NULL, PRIMARY KEY (id, half))');
  });
  afterAll(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  const runners: Record<string, <T>(pool: Pool, work: (client: PoolClient) => Promise<T>) => Promise<T>> = {
    inTransaction: (pool, work) => inTransaction(pool, 'BEGIN', work), withTransaction, withRetriedTransaction,
  };
  for (const [runner, run] of Object.entries(runners)) {
    it(`${runner}: 300 connections ended; the process lives, nothing is half written, no success without its rows`, async () => {
      await admin.query('TRUNCATE pair');
      const name = `lost-${randomUUID().slice(0, 12)}`;
      const pool = new Pool({ connectionString: urlFor(connectionString, schema, name), max: 4 });
      pool.on('error', () => {});
      const kill = killer(admin, name, 8);
      const answers = new Map<number, 'saved' | 'refused' | 'lost'>();
      const lostIn: Record<string, number> = {};
      let next = 0;
      const until = Date.now() + 90_000;
      const caller = async () => {
        while (kill.seen.kills < 300 && Date.now() < until) {
          const id = next += 1;
          let phase = 'connect or BEGIN';
          await run(pool, async client => {
            phase = 'work';
            await client.query('INSERT INTO pair VALUES ($1, 1)', [id]);
            if (id % 4 === 0) await sleep(1);
            await client.query('INSERT INTO pair VALUES ($1, 2)', [id]);
            phase = id % 3 === 0 ? 'ROLLBACK' : 'COMMIT';
            if (id % 3 === 0) throw new Error('refused');
          }).then(() => answers.set(id, 'saved'), (error: unknown) => {
            const refused = error instanceof Error && error.message === 'refused';
            answers.set(id, refused ? 'refused' : 'lost');
            if (!refused) lostIn[phase] = (lostIn[phase] ?? 0) + 1;
          });
          if (id % 5 === 0) await sleep(Math.random() * 4); // idle in the pool now and then
        }
      };
      await Promise.all([1, 2, 3, 4].map(caller));
      await kill.stop();
      // The pool is whole again: every place gives a working connection.
      await Promise.all([1, 2, 3, 4].map(() => run(pool, client => client.query('SELECT pg_sleep(0.05)'))));
      await pool.end();
      expect(kill.seen.kills).toBeGreaterThanOrEqual(300);
      const rows = new Map((await admin.query<{ id: number; halves: number }>('SELECT id, count(*)::int AS halves FROM pair GROUP BY id')).rows
        .map(row => [row.id, row.halves]));
      for (const [id, answer] of answers) {
        const halves = rows.get(id) ?? 0;
        if (answer === 'saved') expect([id, halves]).toEqual([id, 2]);
        else if (answer === 'refused' || id % 3 === 0) expect([id, halves]).toEqual([id, 0]);
        else expect([0, 2]).toContain(halves); // 2 = saved, but the answer of COMMIT was lost: the caller has an error
      }
      const count = (what: string) => [...answers.values()].filter(answer => answer === what).length;
      console.log(`${runner}: ${kill.seen.kills} ended, ${count('saved')} saved, ${count('refused')} refused, ${count('lost')} lost`, lostIn);
      expect(count('saved')).toBeGreaterThan(0);
      expect(count('lost')).toBeGreaterThan(0);
    }, 120_000);
  }
});

/** A running API on `base` with an Owner, a phone whose push address is not allowed (nothing leaves the machine) and an open stream. */
async function api(base: string) {
  const schema = `lost_api_${randomUUID().replaceAll('-', '')}`;
  const name = `api-${randomUUID().slice(0, 12)}`;
  const username = `owner.${randomUUID().slice(0, 6)}`;
  const admin = new Pool({ connectionString: base, options: `-c search_path=${schema}`, max: 3 });
  admin.on('error', () => {});
  await admin.query(`CREATE SCHEMA ${schema}`);
  await runAuthoritativeMigrate(base, schema);
  const userId = randomUUID();
  await admin.query(
    `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
     VALUES ($1, $2, 'Owner', 'OWNER', 'branch-main', $3, false)`, [userId, username, await hashPassword(PASSWORD)]);
  const vapid = generateVapidKeys();
  const server: Running = await startServer([resolve(BUILD_DIR, 'server.js')], {
    DATABASE_URL: urlFor(base, schema, name), VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:test@example.com', PUSH_DELAY_SECONDS: '0',
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const login = await fetch(`${origin}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }),
  });
  const headers = { authorization: `Bearer ${(await login.json() as { access_token: string }).access_token}`, 'content-type': 'application/json' };
  const session = (await admin.query<{ id: string }>('SELECT id FROM user_session WHERE user_id = $1', [userId])).rows[0]!.id;
  await admin.query(
    `INSERT INTO push_subscription (id, user_id, session_id, endpoint, p256dh, auth_secret) VALUES ($1, $2, $3, 'https://phone.invalid/x', $4, $5)`,
    [randomUUID(), userId, session, 'B'.repeat(87), 'A'.repeat(22)]);
  const call = async (path: string, body?: object) => {
    const response = await fetch(`${origin}${path}`, { headers, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  /** One business event, as a stock count hands it over; answers its id. */
  const event = async () => {
    const id = randomUUID();
    await admin.query(
      `WITH e AS (INSERT INTO outbox_event (id, event_type, home_node, branch_id, entity_type, entity_id, facts, dedupe_key, entity_seq)
         VALUES ($1, 'count.submitted', 'main', 'branch-main', 'COUNT', $1, $2::jsonb, $3, nextval('outbox_entity_seq')) RETURNING 1)
       SELECT pg_notify('outbox', '') FROM e`,
      [id, JSON.stringify({ count_id: id, count_number: 'CNT-000001', location_name: 'Store', round: 1, line_count: 1, submitted_by_name: null }), id]);
    return id;
  };
  /** Per event: its notifications and what became of their pushes (FAILED = the push worker took it and refused the address). */
  const outcome = async (ids: string[]) => (await admin.query<{ notifications: number; pushes: string | null }>(
    `SELECT count(DISTINCT n.id)::int AS notifications, string_agg(d.status, ',') AS pushes
     FROM unnest($1::uuid[]) x(id) LEFT JOIN notification n ON n.entity_id = x.id LEFT JOIN push_delivery d ON d.notification_id = n.id
     GROUP BY x.id`, [ids])).rows;
  const done = (ids: string[], timeout: number) => vi.waitFor(async () => {
    expect(await outcome(ids)).toEqual(ids.map(() => ({ notifications: 1, pushes: 'FAILED' })));
  }, { timeout, interval: 100 });
  const health = async () => ((await call('/api/health/details')).body.worker as { listener_connected: boolean });
  const healthy = (timeout: number) => vi.waitFor(async () => {
    expect((await call('/api/health')).status).toBe(200);
    expect(await health()).toMatchObject({ running: true, listener_connected: true });
  }, { timeout, interval: 100 });
  const alive = () => { expect({ code: server.child.exitCode, signal: server.child.signalCode, output: '' })
    .toEqual({ code: null, signal: null, output: server.child.exitCode === null ? '' : server.output().slice(-1500) }); };
  const close = async () => {
    server.child.kill('SIGTERM');
    const hard = setTimeout(() => server.child.kill('SIGKILL'), 12_000);
    const result = await server.exited;
    clearTimeout(hard);
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    return result;
  };
  return { admin, name, server, call, event, done, healthy, alive, close };
}

describe('the running API (src/server.ts, built) loses its database', () => {
  beforeAll(async () => { await buildServer(BUILD_DIR); }, 120_000);
  afterAll(() => { rmSync(BUILD_DIR, { recursive: true, force: true }); });

  it('every idle connection ended: it stays up, logs only the code, answers, and listener and workers come back', async () => {
    const a = await api(connectionString);
    let stopped: unknown;
    try {
      await a.healthy(10_000);
      await a.done([await a.event()], 15_000);
      await a.admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [a.name]);
      await sleep(300);
      a.alive();
      expect((await a.call('/api/inventory/brands', { name: 'After the loss' })).status).toBe(201);
      await a.healthy(15_000);
      await a.done([await a.event()], 15_000);
      expect(a.server.output()).toMatch(/"code":"57P01","msg":"DATABASE_CONNECTION_LOST"/);
      expect(a.server.output()).not.toMatch(/postgres(ql)?:\/\/|search_path|terminating connection/);
    } finally {
      stopped = await a.close();
    }
    expect(stopped).toEqual({ code: 0, signal: null });
  }, 120_000);

  it('connections ended for 10 s while people work: it stays up, no false success, every event handled once', async () => {
    const a = await api(connectionString);
    let stopped: unknown;
    const kill = killer(a.admin, a.name, 60);
    try {
      const until = Date.now() + 10_000;
      const saved: string[] = [];
      const events: string[] = [];
      const statuses: Record<number, number> = {};
      const person = async (n: number) => {
        for (let i = 0; Date.now() < until; i += 1) {
          const name = `Brand ${n}-${i}`;
          const written = await a.call('/api/inventory/brands', { name });
          if (written.status === 201) saved.push(name);
          const read = await a.call(i % 2 === 0 ? '/api/dashboard' : '/api/notifications');
          for (const status of [written.status, read.status]) statuses[status] = (statuses[status] ?? 0) + 1;
          if (i % 10 === 0) events.push(await a.event());
        }
      };
      await Promise.all([1, 2, 3, 4].map(person));
      await kill.stop();
      a.alive();
      console.log(`API: ${kill.seen.kills} connections ended, answers`, statuses, `${events.length} events`);
      expect(kill.seen.kills).toBeGreaterThan(50);
      expect(statuses[500]).toBeGreaterThan(0);
      const names = new Set((await a.admin.query<{ name: string }>('SELECT name FROM brand_master')).rows.map(row => row.name));
      expect(saved.length).toBeGreaterThan(0);
      expect(saved.filter(name => !names.has(name))).toEqual([]);
      await a.healthy(45_000);
      // An event whose attempt failed waits up to its next try; nothing is handled twice.
      await a.admin.query('UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE processed_at IS NULL');
      await a.done(events, 60_000);
    } finally {
      await kill.stop();
      stopped = await a.close();
    }
    expect(stopped).toEqual({ code: 0, signal: null });
  }, 180_000);

  // Needs initdb and pg_ctl (PG_BIN_DIR); without them this test is NOT RUN, which is not a pass.
  it.skipIf(!PG_BIN_DIR)('PostgreSQL itself is stopped and started, twice: 503 meanwhile, then everything works again', async () => {
    const cluster: OwnCluster = await ownCluster();
    try {
      const a = await api(cluster.connectionString);
      let stopped: unknown;
      try {
        await a.healthy(10_000);
        for (const mode of ['fast', 'immediate'] as const) {
          await a.done([await a.event()], 15_000);
          await cluster.stop(mode);
          expect((await a.call('/api/health')).status).toBe(503);
          expect((await a.call('/api/inventory/brands', { name: `During ${mode}` })).status).toBe(500);
          await sleep(1500);
          a.alive();
          await cluster.start();
          expect((await a.call('/api/inventory/brands', { name: `After ${mode}` })).status).toBe(201);
          await a.healthy(45_000);
          await a.done([await a.event()], 15_000);
        }
        const { rows } = await a.admin.query('SELECT name FROM brand_master ORDER BY name');
        expect(rows.map(row => row.name as string).filter(name => /^(After|During) /.test(name))).toEqual(['After fast', 'After immediate']);
      } finally {
        stopped = await a.close();
      }
      expect(stopped).toEqual({ code: 0, signal: null });
    } finally {
      await cluster.remove();
    }
  }, 240_000);
});
