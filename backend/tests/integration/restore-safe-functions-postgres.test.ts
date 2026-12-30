import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

/**
 * pg_restore and the live copy (ADR-0028) write rows with an empty search_path. A function used by a CHECK, an index, a
 * default or a generated column runs then, so it must find what it calls (migration 202612310755).
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

describe('functions that run while a backup is restored (real PostgreSQL)', () => {
  const schema = `restoresafe_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 1 });
  const bare = new Pool({ connectionString, options: '-c search_path=', max: 1 });

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
  }, 180_000);
  afterAll(async () => {
    await bare.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('the money of a discount is the same with an empty search_path', async () => {
    const read = (pool: Pool, name: string) => pool.query(`SELECT ${name}(1000.05, 'PERCENT', 12.5) AS percent, ${name}(100, 'AMOUNT', 150) AS amount`);
    const here = (await read(admin, 'pos_discount_amount')).rows[0];
    expect((await read(bare, `${schema}.pos_discount_amount`)).rows[0]).toEqual(here);
    expect(here).toEqual({ percent: '125.01', amount: '100.00' });
  });

  it('no function of a constraint, index or default calls one of ours by a bare name without a fixed search_path', async () => {
    const { rows } = await admin.query<{ name: string }>(
      `WITH ours AS (SELECT p.oid, p.proname, p.prosrc, p.proconfig FROM pg_proc p WHERE p.pronamespace = $1::regnamespace)
       SELECT DISTINCT f.proname AS name FROM pg_depend d JOIN ours f ON f.oid = d.refobjid
        WHERE d.refclassid = 'pg_proc'::regclass AND d.classid IN ('pg_constraint'::regclass, 'pg_attrdef'::regclass, 'pg_class'::regclass)
          AND NOT EXISTS (SELECT 1 FROM unnest(f.proconfig) AS c(v) WHERE c.v LIKE 'search_path=%')
          AND EXISTS (SELECT 1 FROM ours g WHERE g.oid <> f.oid AND f.prosrc ~ ('\\m' || g.proname || '\\M'))`, [schema]);
    expect(rows).toEqual([]);
  });
});
