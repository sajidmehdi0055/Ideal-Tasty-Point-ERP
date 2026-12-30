/**
 * npm run demo:prices -- --owner <username>   (PKQ-326)
 *
 * Sets the guessed default prices of backend/demo-data/prices.csv on the demo
 * items without a price, through the item service, as the named active Owner.
 * Refuses unless the database name ends in _demo or _test, so never
 * erp_local. Never name a database with real data like that.
 */
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { AppError } from '../src/errors.js';
import { DemoLoadRefused } from '../src/data-import/demo-load.js';
import { loadDemoPrices } from '../src/data-import/demo-prices.js';

const USAGE = 'Usage: npm run demo:prices -- --owner <owner username>';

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
    const prices = await loadDemoPrices({
      pool, ownerUsername: args[1], dataDir: fileURLToPath(new URL('../demo-data/', import.meta.url)), log: line => console.log(line),
    });
    console.log(`Demo prices: ${prices.filter(row => row.result === 'SET').length} set, ${prices.filter(row => row.result === 'KEPT').length} kept.`);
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
