/**
 * npm run stock:snapshot -- [verify|build|rebuild] [--branch <id>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--database-name <name>]
 *
 * Mahir 6.3 day-end stock snapshot (docs/engineering/mahir-6.3-daily-movement-contract.md 3.2, 3.4). Uses DATABASE_URL
 * (the migration-owner connection, as for `npm run migrate`). Runs only on a database whose name ends in _test or _demo,
 * unless --database-name gives the connected database's exact name (a real install is named on purpose).
 *   verify (default, read-only): lists every built day, location and item where the snapshot differs from the ledger;
 *          exit code 1 on any difference, with the rebuild command to run.
 *   build: fills every missing day up to yesterday (first install); exit code 2 when it could not finish.
 *   rebuild --from YYYY-MM-DD: drops the snapshot days from that day and builds them again from the ledger (the repair
 *          after a difference); exit code 2 when it could not finish.
 * Rule for any owner-level write with a past created_at (an import or a migration): run `verify`, then on a difference
 * `rebuild --from <the first differing day>`.
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { buildStockSnapshot, databaseRefusal, rebuildStockSnapshot, verifyStockSnapshot } from '../src/inventory/persistence/stock-snapshot.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const USAGE = 'Usage: stock:snapshot -- [verify [--from YYYY-MM-DD] [--to YYYY-MM-DD] | build | rebuild --from YYYY-MM-DD] [--branch <id>] [--database-name <name>]';

async function main(): Promise<number> {
  const [command = 'verify', ...rest] = process.argv.slice(2);
  const options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    const value = rest[i + 1];
    if (!name || !['--branch', '--from', '--to', '--database-name'].includes(name) || value === undefined) {
      console.error(`Unknown or incomplete option: ${name ?? ''}\n${USAGE}`);
      return 64;
    }
    options[name.slice(2)] = value;
  }
  const badDays = [options.from, options.to].some(day => day !== undefined && !DAY.test(day));
  const badShape = (command === 'build' && (options.from || options.to)) || (command === 'rebuild' && (!options.from || options.to));
  if (!['verify', 'build', 'rebuild'].includes(command) || badDays || badShape) {
    console.error(USAGE);
    return 64;
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required (the migration-owner connection).');
    return 64;
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    const database = (await pool.query<{ name: string }>('SELECT current_database() AS name')).rows[0]!.name;
    const refusal = databaseRefusal(database, options['database-name']);
    if (refusal) {
      console.error(refusal);
      return 65;
    }
    const log = (line: string) => console.log(line);
    if (command === 'build') return (await buildStockSnapshot(pool, { branch: options.branch, log })) ? 0 : 2;
    if (command === 'rebuild') return (await rebuildStockSnapshot(pool, { branch: options.branch, from: options.from!, log })) ? 0 : 2;
    const differences = await verifyStockSnapshot(pool, { branch: options.branch, from: options.from, to: options.to });
    for (const d of differences) console.log(`${d.branch_id} ${d.business_day} location ${d.location_id} item ${d.item_id}: snapshot ${d.snapshot}, ledger ${d.ledger}`);
    if (differences.length === 0) {
      console.log('Snapshot = ledger: no difference.');
      return 0;
    }
    console.log(`${differences.length} difference(s). Repair: npm run stock:snapshot -- rebuild --from ${differences.map(d => d.business_day).sort()[0]}`
      + `${options.branch ? ` --branch ${options.branch}` : ''}${options['database-name'] ? ` --database-name ${database}` : ''}`);
    return 1;
  } finally {
    await pool.end();
  }
}

main().then(code => { process.exitCode = code; }, (error: unknown) => {
  // The error text only (never the connection URL).
  console.error(error instanceof Error ? error.message : 'stock:snapshot failed');
  process.exitCode = 1;
});
