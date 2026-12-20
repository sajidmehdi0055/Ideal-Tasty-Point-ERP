/**
 * npm run stock:snapshot -- [verify|build] [--branch <id>] [--from YYYY-MM-DD] [--to YYYY-MM-DD]
 *
 * Mahir 6.3 day-end stock snapshot (docs/engineering/mahir-6.3-daily-movement-contract.md 3.2, 3.4). Uses DATABASE_URL
 * (the migration-owner connection, as for `npm run migrate`).
 *   verify (default, read-only): lists every built day, location and item where the snapshot differs from the ledger;
 *          exit code 1 on any difference.
 *   build: fills every missing day up to yesterday (first install, after a rebuild); exit code 2 when it could not finish.
 * Rule for any owner-level write with a past created_at (an import or a migration): run `verify`, then `build`.
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { buildStockSnapshot, verifyStockSnapshot } from '../src/inventory/persistence/stock-snapshot.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function main(): Promise<number> {
  const [command = 'verify', ...rest] = process.argv.slice(2);
  const options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    const value = rest[i + 1];
    if (!name || !['--branch', '--from', '--to'].includes(name) || value === undefined) {
      console.error(`Unknown or incomplete option: ${name ?? ''}`);
      return 64;
    }
    options[name.slice(2)] = value;
  }
  if (!['verify', 'build'].includes(command) || (command === 'build' && (options.from || options.to))
      || [options.from, options.to].some(day => day !== undefined && !DAY.test(day))) {
    console.error('Usage: stock:snapshot -- [verify [--from YYYY-MM-DD] [--to YYYY-MM-DD] | build] [--branch <id>]');
    return 64;
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is required (the migration-owner connection).');
    return 64;
  }
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    if (command === 'build') return (await buildStockSnapshot(pool, { branch: options.branch, log: line => console.log(line) })) ? 0 : 2;
    const differences = await verifyStockSnapshot(pool, { branch: options.branch, from: options.from, to: options.to });
    for (const d of differences) console.log(`${d.branch_id} ${d.business_day} location ${d.location_id} item ${d.item_id}: snapshot ${d.snapshot}, ledger ${d.ledger}`);
    console.log(differences.length === 0 ? 'Snapshot = ledger: no difference.' : `${differences.length} difference(s): run "build" after fixing the cause.`);
    return differences.length === 0 ? 0 : 1;
  } finally {
    await pool.end();
  }
}

main().then(code => { process.exitCode = code; }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
