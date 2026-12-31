import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { buildServer, startServer, type Running } from './helpers/spawned-server.js';

/**
 * QA (P1a): the API must exit cleanly on SIGTERM / SIGINT with an open
 * notification stream, in both worker modes, for the built server and for
 * `tsx src/server.ts` (ordered shutdown in src/server.ts: close the server and
 * the streams, stop the worker, release the LISTEN connection, end the pool).
 */
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const PASSWORD = 'shutdown-password-1';
const BUILD_DIR = resolve(`.tmp-server-build-${randomUUID().slice(0, 8)}`);

describe('API shutdown with live notifications (real PostgreSQL, spawned server)', () => {
  const schema = `shutdown_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
  const url = new URL(connectionString);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const databaseUrl = url.toString();
  const username = `owner.${randomUUID().slice(0, 6)}`;

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
       VALUES ($1, $2, 'Owner', 'OWNER', 'branch-main', $3, false)`,
      [randomUUID(), username, await hashPassword(PASSWORD)],
    );
    await buildServer(BUILD_DIR);
  }, 120_000);
  afterAll(async () => {
    rmSync(BUILD_DIR, { recursive: true, force: true });
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  const start = (kind: 'built' | 'tsx', worker: 'on' | 'off'): Promise<Running> => startServer(
    kind === 'built' ? [resolve(BUILD_DIR, 'server.js')] : [resolve('node_modules/tsx/dist/cli.mjs'), 'src/server.ts'],
    { DATABASE_URL: databaseUrl, NOTIFICATION_WORKER: worker },
  );

  for (const kind of ['built', 'tsx'] as const) {
    for (const worker of ['on', 'off'] as const) {
      for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        it(`${kind} server, NOTIFICATION_WORKER=${worker}: ${signal} with an open stream exits within a few seconds with code 0`, async () => {
          const server = await start(kind, worker);
          const base = `http://127.0.0.1:${server.port}`;
          const login = await fetch(`${base}/api/auth/login`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORD }),
          });
          const { access_token: token } = await login.json() as { access_token: string };
          const stream = await fetch(`${base}/api/notifications/stream`, { headers: { authorization: `Bearer ${token}` } });
          expect(stream.status).toBe(200);
          const reader = stream.body!.getReader();
          expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: hello');
          const t0 = performance.now();
          server.child.kill(signal);
          const result = await Promise.race([
            server.exited,
            new Promise<'timeout'>(r => setTimeout(() => r('timeout'), 8000)),
          ]);
          if (result === 'timeout') server.child.kill('SIGKILL');
          expect(result).toEqual({ code: 0, signal: null });
          expect(performance.now() - t0).toBeLessThan(5000);
          // The stream was ended by the server, not left hanging.
          await expect((async () => { for (;;) { if ((await reader.read()).done) return 'ended'; } })().catch(() => 'ended')).resolves.toBe('ended');
        }, 60_000);
      }
    }
  }
});
