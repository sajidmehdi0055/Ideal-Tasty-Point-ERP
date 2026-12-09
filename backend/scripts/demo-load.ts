/**
 * npm run demo:load -- --owner <username>   (ADR-0017 D-02)
 *
 * Loads backend/demo-data/*.csv into the database in DATABASE_URL through the
 * import service, as the named active Owner (recorded in every audit row and
 * import_batch row). Refuses unless the database name ends in _demo or _test,
 * so it can never touch erp_local or a database with real data.
 */
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { AppError } from '../src/errors.js';
import { DemoLoadRefused, loadDemoData } from '../src/data-import/demo-load.js';

const USAGE = 'Usage: npm run demo:load -- --owner <owner username>';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--owner' || !args[1]) {
    console.error(USAGE);
    return 1;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is not set. Point it at a database whose name ends in _demo or _test.');
    return 1;
  }
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await loadDemoData({
      pool, ownerUsername: args[1], dataDir: fileURLToPath(new URL('../demo-data/', import.meta.url)), log: line => console.log(line),
    });
    console.log('Demo data loaded.');
    return 0;
  } catch (error) {
    if (error instanceof DemoLoadRefused) { console.error(error.message); return 2; }
    if (error instanceof AppError) { console.error(`Failed: ${error.code}: ${error.message}`); return 1; }
    throw error;
  } finally {
    await pool.end();
  }
}

main().then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(`Failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
