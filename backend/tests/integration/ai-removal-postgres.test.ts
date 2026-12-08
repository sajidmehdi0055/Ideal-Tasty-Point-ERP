import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const BEFORE_REMOVAL = '202610030001_inventory_receipt_idempotency';
/** node-pg-migrate `up N`: run only the first N migrations, i.e. everything before the removal. */
const COUNT_BEFORE_REMOVAL = '10';
const AI_REMOVAL = '202612090001_remove_ai_audit_log';

describe('AI-REMOVE-001 migration (real PostgreSQL)', () => {
  const pools: Pool[] = [];
  function schemaPool(schema: string): Pool {
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    pools.push(pool);
    return pool;
  }
  const aiObjects = async (admin: Pool) => (await admin.query(
    `SELECT to_regclass('ai_audit_log') AS audit_table, to_regproc('ai_reject_audit_mutation') AS guard_function`,
  )).rows[0];
  const applied = async (admin: Pool) => (await admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map(r => r.name as string);

  afterAll(async () => { await Promise.all(pools.map(pool => pool.end())); });

  it('a full migration leaves no AI table or function and the runtime grants still apply', async () => {
    const suffix = randomUUID().replaceAll('-', '');
    const schema = `ai_removal_test_${suffix}`;
    const role = `ai_removal_app_${suffix}`;
    const admin = schemaPool(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);

    expect(await aiObjects(admin)).toEqual({ audit_table: null, guard_function: null });
    expect((await applied(admin)).at(-1)).toBe(AI_REMOVAL);

    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await expect(applyRuntimeGrants(admin, role, schema)).resolves.toBeUndefined();
  });

  it('removes an empty ai_audit_log from a database that already had the AI layer', async () => {
    const schema = `ai_removal_test_${randomUUID().replaceAll('-', '')}`;
    const admin = schemaPool(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, COUNT_BEFORE_REMOVAL);
    expect((await applied(admin)).at(-1)).toBe(BEFORE_REMOVAL);
    expect((await aiObjects(admin)).audit_table).not.toBeNull();
    const itemsBefore = (await admin.query('SELECT count(*)::int AS n FROM uom_master')).rows[0].n;

    await runAuthoritativeMigrate(connectionString, schema);

    expect(await aiObjects(admin)).toEqual({ audit_table: null, guard_function: null });
    expect((await applied(admin)).at(-1)).toBe(AI_REMOVAL);
    // Inventory data is untouched (seeded UOMs are still there).
    expect((await admin.query('SELECT count(*)::int AS n FROM uom_master')).rows[0].n).toBe(itemsBefore);
  });

  it('refuses to drop a non-empty ai_audit_log, keeps its rows, and passes after the documented manual step', async () => {
    const schema = `ai_removal_test_${randomUUID().replaceAll('-', '')}`;
    const admin = schemaPool(schema);
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, COUNT_BEFORE_REMOVAL);
    expect((await applied(admin)).at(-1)).toBe(BEFORE_REMOVAL);
    await admin.query(
      `INSERT INTO ai_audit_log (id, request_id, branch_id, actor_id, actor_role, event_type, prompt_version, outcome, duration_ms)
       VALUES ($1, $2, 'branch-a', 'owner-a', 'OWNER', 'CHAT', 'erp-ai-v1', 'SUCCESS', 5)`,
      [randomUUID(), randomUUID()],
    );

    await expect(runAuthoritativeMigrate(connectionString, schema)).rejects.toThrow(/ai_audit_log is not empty/);
    expect((await admin.query('SELECT count(*)::int AS n FROM ai_audit_log')).rows[0].n).toBe(1);
    expect(await applied(admin)).not.toContain(AI_REMOVAL);

    // ADR-0013 manual step: after exporting the rows, an owner/admin drops the table by hand.
    await admin.query('DROP TABLE ai_audit_log');
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await aiObjects(admin)).toEqual({ audit_table: null, guard_function: null });
    expect((await applied(admin)).at(-1)).toBe(AI_REMOVAL);
  });
});
