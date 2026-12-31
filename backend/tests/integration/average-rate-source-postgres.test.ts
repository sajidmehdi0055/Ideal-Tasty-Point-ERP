import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * PKQ-313 (docs/engineering/fix-average-cost-and-item-list-contract.md 3): migration 202612310860 on real PostgreSQL.
 * Stored lines stay byte for byte as they were; AVERAGE and DEFAULT become possible; Down is exact while no line has
 * them and is refused afterwards. The rows are written without triggers and foreign keys (this disposable schema
 * only): the CHECK is what is tested; the real write paths are tested by the wastage and production suites.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310860_inventory_average_rate_source';
const BEFORE = '202612310755_pos_discount_amount_search_path';
const schema = `avgsrc_${randomUUID().slice(0, 8)}`;
const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });

async function raw<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
const wastage = (rate: string | null, source: string | null, cost: string | null) => raw(c => c.query(
  `INSERT INTO wastage_line (id, branch_id, wastage_id, line_no, item_id, quantity_base, base_uom_id, rate, rate_source, cost, stock_movement_id)
   VALUES ($1, 'branch-main', $2, 1, $3, 2, $4, $5, $6, $7, $8)`,
  [randomUUID(), randomUUID(), randomUUID(), randomUUID(), rate, source, cost, randomUUID()]));
const production = (rate: string | null, source: string | null, cost: string | null) => raw(c => c.query(
  `INSERT INTO production_batch_line (id, branch_id, batch_id, revision, line_no, item_id, quantity, conversion_factor, quantity_base, base_uom_id,
     rate, rate_source, cost, stock_movement_id) VALUES ($1, 'branch-main', $2, 0, 1, $3, 2, 1, 2, $4, $5, $6, $7, $8)`,
  [randomUUID(), randomUUID(), randomUUID(), randomUUID(), rate, source, cost, randomUUID()]));
/** Every stored line with its physical place: a rewritten row would get another ctid or xmin. */
const stored = async () => (await admin.query(
  `SELECT 'W' AS t, l.ctid::text, l.xmin::text, l::text AS line FROM wastage_line l
   UNION ALL SELECT 'P', l.ctid::text, l.xmin::text, l::text FROM production_batch_line l ORDER BY 1, 2`)).rows;
const constraints = async () => (await admin.query(
  `SELECT r.relname, c.conname, pg_get_constraintdef(c.oid) AS def, c.convalidated FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
   WHERE r.relnamespace = $1::regnamespace AND r.relname IN ('wastage_line', 'production_batch_line') ORDER BY 1, 2`, [schema])).rows;
const applied = async () => (await admin.query('SELECT count(*)::int AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).rows[0].n as number;

beforeAll(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await runAuthoritativeMigrate(connectionString, schema);
  // Later slices, if any, are rolled back first: every single Down below is this migration's own.
  await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
  await runAuthoritativeMigrateDown(connectionString, schema);
}, 180_000);
afterAll(async () => {
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

describe('migration 202612310860: AVERAGE and DEFAULT as a stored rate source', () => {
  it('upgrade keeps old lines byte for byte, re-run is a no-op, Down with only old lines is exact', async () => {
    expect((await admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name).toBe(BEFORE);
    for (const add of [wastage, production]) {
      await add('150.333333', 'PURCHASE', '300.67');
      await add('73.300000', 'BATCH_RECIPE', '146.60');
      await add(null, null, null);
      await expect(add('130', 'AVERAGE', '260')).rejects.toThrow(/rate_source_check/);
    }
    const before = { rows: await stored(), constraints: await constraints() };
    expect(before.rows).toHaveLength(6);

    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(await applied()).toBe(1);
    expect(await stored()).toEqual(before.rows);
    const after = await constraints();
    expect(after.map(c => c.conname)).toEqual(before.constraints.map(c => c.conname));
    expect(after.every(c => c.convalidated)).toBe(true);
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(await applied()).toBe(1);

    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await applied()).toBe(0);
    expect(await constraints()).toEqual(before.constraints);
    expect(await stored()).toEqual(before.rows);
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(await constraints()).toEqual(after);
  }, 120_000);

  it.each([['wastage_line', wastage], ['production_batch_line', production]] as const)(
    '%s: the new sources are stored, any other is refused, and Down is refused with nothing lost', async (table, add) => {
      await expect(add('1', 'NEWEST', '2')).rejects.toThrow(/rate_source_check/);
      for (const source of ['AVERAGE', 'DEFAULT']) {
        await add('130', source, '260');
        const before = { rows: await stored(), constraints: await constraints() };
        await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of the average rate source refused/);
        expect(await applied()).toBe(1);
        expect(await stored()).toEqual(before.rows);
        expect(await constraints()).toEqual(before.constraints);
        // Test only: the row goes again, so that each table and each source is proven to refuse by itself.
        await raw(c => c.query(`DELETE FROM ${table} WHERE rate_source = $1`, [source]));
      }
    }, 120_000);
});
