import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderDatabaseReference } from '../../scripts/reference/db-reference.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const execFileAsync = promisify(execFile);
const STALE = 'docs/reference/DATABASE.md is out of date: run `npm run db:reference` in backend/ against a freshly migrated *_test database and commit the result';
const committed = () => readFileSync(resolve('../docs/reference/DATABASE.md'), 'utf8');

describe('docs/reference/DATABASE.md matches the migrated schema (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const schema = `dbref_${suffix}`;
  const guardName = `itp_refguard_${suffix}`;
  const urlFor = (database: string) => { const url = new URL(connectionString); url.pathname = `/${database}`; return url.toString(); };
  const admin = new Pool({ connectionString, max: 1 });
  const reader = new Pool({ connectionString, max: 1, options: `-c search_path=${schema} -c default_transaction_read_only=on` });

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE DATABASE ${guardName}`);
  }, 120_000);
  afterAll(async () => {
    await reader.end();
    // Only the schema and database this test created a moment ago (random names) are removed.
    if (schema.includes(suffix)) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    if (guardName.includes(suffix)) await admin.query(`DROP DATABASE IF EXISTS ${guardName}`);
    await admin.end();
  });

  it('the generator output for a freshly migrated schema equals the committed file', async () => {
    const text = await renderDatabaseReference(reader, schema);
    expect(text, STALE).toBe(committed());
    expect(text).not.toContain(schema);
    expect(await renderDatabaseReference(reader, schema)).toBe(text);
  });

  it('names the last migration and covers columns, keys, partial indexes and triggers', async () => {
    const text = committed();
    const last = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql')).sort().at(-1)?.replace(/\.sql$/, '');
    expect(text).toContain(`Generated from migrations up to \`${last}\``);
    expect(text).toContain('### item_master');
    expect(text).toContain('`app_user_kitchen_location_id_fkey`: `FOREIGN KEY (kitchen_location_id) REFERENCES stock_location(id) ON DELETE RESTRICT`');
    expect(text).toMatch(/\| `app_user_kitchen_location_idx` \| index, partial \| `USING btree \(kitchen_location_id\) WHERE \(kitchen_location_id IS NOT NULL\)` \|/);
    expect(text).toMatch(/\| `uom_master_name_unique` \| unique \|/);
    expect(text).toContain('| `app_user_no_delete` | `BEFORE DELETE FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation()` |');
    expect(text).not.toContain('### pgmigrations');
  });

  it('npm run db:reference refuses a database whose name does not end in _test or _demo, and writes nothing', async () => {
    const before = committed();
    const run = execFileAsync(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'scripts/gen-db-reference.ts'], {
      cwd: resolve('.'), env: { ...process.env, DATABASE_URL: urlFor(guardName) },
    });
    await expect(run).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining(`Refused: the database "${guardName}" does not end in _test or _demo`) });
    expect(committed()).toBe(before);
  });
});
