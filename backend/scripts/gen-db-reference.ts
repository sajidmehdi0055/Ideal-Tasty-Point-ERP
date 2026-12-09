/**
 * npm run db:reference              writes docs/reference/DATABASE.md, PERMISSIONS.md, ERROR-CODES.md
 * npm run db:reference -- --no-db   writes only PERMISSIONS.md and ERROR-CODES.md (no database needed)
 * npm run db:reference -- --check   writes nothing; exits 1 if a file is out of date
 *
 * DATABASE.md is read from the schema `public` of the database in
 * DATABASE_URL, which must be a freshly migrated test or demo database: the
 * script refuses (exit 2) unless its name ends in _test or _demo, and only
 * reads (inside a READ ONLY transaction, checked with SHOW transaction_read_only). Regenerate after every migration, permission or
 * error-code change; tests/unit/reference-docs.test.ts and
 * tests/integration/db-reference-postgres.test.ts fail while a file is stale.
 */
import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Pool } from 'pg';
import { assertReferenceDatabaseName, ReferenceRefused, renderDatabaseReference } from './reference/db-reference.js';
import { renderErrorCodesReference } from './reference/error-codes-reference.js';
import { renderPermissionsReference } from './reference/permissions-reference.js';

const BACKEND_DIR = fileURLToPath(new URL('..', import.meta.url));
const REFERENCE_DIR = fileURLToPath(new URL('../../docs/reference/', import.meta.url));
const USAGE = 'Usage: npm run db:reference [-- --no-db] [-- --check]';

async function renderDatabase(): Promise<string> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new ReferenceRefused('DATABASE_URL is not set. Point it at a freshly migrated database whose name ends in _test or _demo (or use --no-db).');
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    const database = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]?.name ?? '';
    assertReferenceDatabaseName(database);
    // Enforced here, not through connection options: a connection string can
    // override `options` (e.g. ?options=-c default_transaction_read_only=off).
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query('SET LOCAL search_path = public');
    const readOnly = (await client.query<{ transaction_read_only: string }>('SHOW transaction_read_only')).rows[0]?.transaction_read_only;
    if (readOnly !== 'on') throw new ReferenceRefused('Could not open a read-only transaction; nothing was read.');
    const text = await renderDatabaseReference(client, 'public');
    await client.query('COMMIT');
    return text;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--no-db' && arg !== '--check')) {
    console.error(USAGE);
    return 1;
  }
  const check = args.includes('--check');
  const files: [string, string][] = [
    ['PERMISSIONS.md', renderPermissionsReference()],
    ['ERROR-CODES.md', renderErrorCodesReference(BACKEND_DIR)],
  ];
  if (!args.includes('--no-db')) files.unshift(['DATABASE.md', await renderDatabase()]);

  let stale = 0;
  if (!check) await mkdir(REFERENCE_DIR, { recursive: true });
  for (const [name, text] of files) {
    const path = join(REFERENCE_DIR, name);
    const current = await readFile(path, 'utf8').catch(() => null);
    if (current === text) { console.log(`${name}: up to date`); continue; }
    if (check) { console.error(`${name}: out of date; run npm run db:reference`); stale += 1; continue; }
    await writeFile(path, text);
    console.log(`${name}: written`);
  }
  return stale > 0 ? 1 : 0;
}

main().then(code => { process.exitCode = code; }, (error: unknown) => {
  if (error instanceof ReferenceRefused) { console.error(error.message); process.exitCode = 2; return; }
  console.error(`Failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
