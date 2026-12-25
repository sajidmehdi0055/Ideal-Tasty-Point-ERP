import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir 6.3 migration (docs/engineering/mahir-6.3-daily-movement-contract.md 6, 7 test 9) on a disposable schema: up from
 * the previous head with ledger rows, the snapshot built, re-run no-op, runtime-grants.sql applies; Down with snapshot rows
 * present succeeds and leaves the ledger untouched; up again gives the same schema (pg_dump --schema-only, without
 * privileges and owners, which the grants script and the test role add).
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310440_inventory_stock_day_snapshot';
const KG = 'a0000000-0000-4000-8000-000000000001';
const PREVIOUS = String(readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < MIGRATION).length);
const execFileAsync = promisify(execFile);

describe('6.3 migration up / down / up (real PostgreSQL)', () => {
  const schema = `mahir63mig_${randomUUID().replaceAll('-', '')}`;
  const role = `mahir63mig_app_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const location = randomUUID();
  const item = randomUUID();
  const ledger = async () => (await admin.query('SELECT * FROM stock_movement ORDER BY id')).rows;
  /** The schema's DDL, without privileges / owners and without pg_dump's random \restrict key lines. */
  const dump = async () => (await execFileAsync('pg_dump', ['--schema-only', '--no-privileges', '--no-owner', '-n', schema, connectionString], { maxBuffer: 64 * 1024 * 1024 }))
    .stdout.split('\n').filter(line => !line.startsWith('\\restrict') && !line.startsWith('\\unrestrict')).join('\n');
  let before: unknown[] = [];
  let previousDump = '';

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, PREVIOUS);
    previousDump = await dump();
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-a', 'Store', 'STORE')`, [location]);
      await client.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, 'branch-a', 'Oil', 'RAW_MATERIAL', $2, 'Generic')`, [item, KG]);
      await client.query('SET LOCAL session_replication_role = replica');
      for (const [offset, delta] of [[-5, '10'], [-3, '-2.5'], [-1, '4']] as const) {
        await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
          VALUES ($1, $2, $3, 'ADJUSTMENT', $4, 'Ginti', now() - make_interval(days => $5), nextval('stock_movement_ledger_seq'))`, [randomUUID(), item, location, delta, -offset]);
      }
      await client.query('COMMIT');
    } finally { client.release(); }
    before = await ledger();
  }, 300_000);
  afterAll(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('up: additive (ledger unchanged), the snapshot builds, re-run is a no-op', async () => {
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect((await admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name).toBe(MIGRATION);
    expect(await ledger()).toEqual(before);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    let built = 0;
    for (let attempt = 0; attempt < 60 && built === 0; attempt += 1) {
      built = (await admin.query(`SELECT built_days FROM inventory_stock_snapshot_refresh('branch-a', 366)`)).rows[0].built_days;
      if (built === 0) await new Promise(r => setTimeout(r, 500));
    }
    expect(built).toBeGreaterThanOrEqual(4);
    expect(Number((await admin.query('SELECT count(*) AS n FROM stock_day_snapshot')).rows[0].n)).toBeGreaterThan(0);
    expect((await admin.query(`SELECT * FROM inventory_stock_snapshot_diff('branch-a', '-infinity', 'infinity')`)).rows).toEqual([]);
    expect((await runAuthoritativeMigrate(connectionString, schema, MIGRATION)).stdout).toMatch(/No migrations to run/);
  });

  it('down with snapshot rows present succeeds, leaves the ledger untouched; up again: the same schema; runtime-grants.sql applies', async () => {
    const upDump = await dump();
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await ledger()).toEqual(before);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM pg_tables WHERE schemaname = $1 AND tablename IN ('stock_snapshot_day', 'stock_day_snapshot')`, [schema])).rows[0].n)).toBe(0);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname LIKE 'inventory_stock_snapshot%'`, [schema])).rows[0].n)).toBe(0);
    expect(await dump()).toBe(previousDump);
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(await dump()).toBe(upDump);
    expect(await ledger()).toEqual(before);
    // runtime-grants.sql names tables of later slices too: every migration first.
    await runAuthoritativeMigrate(connectionString, schema);
    await applyRuntimeGrants(admin, role, schema);
    expect((await admin.query(`SELECT has_function_privilege($1, 'inventory_stock_snapshot_refresh(text, integer)', 'EXECUTE') AS ok`, [role])).rows[0].ok).toBe(true);
  });
});
