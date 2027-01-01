import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Pool } from 'pg';

const execFileAsync = promisify(execFile);
/** The CLI prints every migration's SQL: the whole set is over the 1 MiB default of execFile (Mahir 4.3). */
const MAX_BUFFER = 64 * 1024 * 1024;
const MIGRATE_BIN = resolve('node_modules/node-pg-migrate/bin/node-pg-migrate.js');

export interface MigrateCliResult { stdout: string; stderr: string }

/**
 * Spawns the real node-pg-migrate CLI binary with the exact same arguments
 * backend/package.json's "migrate" script uses (up -m migrations
 * --no-single-transaction) -- a real child process, not the programmatic
 * runner() API -- so tests can never silently drift from what `npm run
 * migrate` actually does. This is the single source of truth for migration
 * execution behavior in tests; see also `npm run migrate`/`migrate:check`.
 *
 * `upTo`, when given, limits how far to migrate (node-pg-migrate's own `up
 * [migrationName]` positional argument). Tests use this only to establish a
 * realistic starting precondition (e.g. "as if only S-01 had ever been
 * applied") -- never to artificially split the actual S-02 migrations being
 * tested into separate invocations.
 *
 * `migrationsDir` (default `migrations`) lets an upgrade test first apply
 * another branch's set of migration files (e.g. main's), exactly as that
 * branch's `npm run migrate` would, before the real directory is applied.
 */
export async function runAuthoritativeMigrate(
  connectionString: string, schema: string, upTo?: string, migrationsDir = 'migrations',
): Promise<MigrateCliResult> {
  const args = ['up', ...(upTo ? [upTo] : []), '-m', migrationsDir, '--no-single-transaction',
    '--schema', schema, '--migrations-schema', schema];
  return execFileAsync(process.execPath, [MIGRATE_BIN, ...args], {
    cwd: resolve('.'),
    env: { ...process.env, DATABASE_URL: connectionString },
    maxBuffer: MAX_BUFFER,
  });
}

/**
 * Rolls back the latest migration with the same CLI and arguments as
 * runAuthoritativeMigrate (`down` = one migration). Used to prove a Down
 * migration refuses while its data exists, and restores the schema otherwise.
 */
export async function runAuthoritativeMigrateDown(connectionString: string, schema: string): Promise<MigrateCliResult> {
  const args = ['down', '-m', 'migrations', '--no-single-transaction', '--schema', schema, '--migrations-schema', schema];
  return execFileAsync(process.execPath, [MIGRATE_BIN, ...args], {
    cwd: resolve('.'),
    env: { ...process.env, DATABASE_URL: connectionString },
    maxBuffer: MAX_BUFFER,
  });
}

const RIDER_RETURN = '202612310920_pos_rider_return';
/** UI Counter 8: a second hand-over to a rider writes his return, so older slices' tests hold that data without meaning to; its Down refuses it. */
async function forgetRiderReturns(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('UPDATE pos_rider_handover SET returned_at = NULL, returned_by = NULL WHERE returned_by IS NOT NULL');
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

/**
 * Rolls back, one at a time, every migration applied after `name`, so the
 * next `runAuthoritativeMigrateDown` targets `name` itself. Later migrations
 * must have no data of their own (their Down refuses otherwise). Keeps a
 * test of an older migration's Down independent of how many slices follow it.
 */
export async function runAuthoritativeMigrateDownTo(connectionString: string, schema: string, name: string): Promise<void> {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
  try {
    for (;;) {
      const latest = (await pool.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0];
      if (!latest || latest.name === name) return;
      if (latest.name === RIDER_RETURN) await forgetRiderReturns(pool);
      await runAuthoritativeMigrateDown(connectionString, schema);
    }
  } finally {
    await pool.end();
  }
}
