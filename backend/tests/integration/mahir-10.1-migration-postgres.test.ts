import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 10.1, criterion 11 (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 9): the upgrade of a
 * database at main's highest migration, with users, role lists and overrides, changes nothing but the new objects and
 * the three seeded codes; a re-run is a no-op; the runtime grants apply and give no more than the contract says;
 * Down restores the old schema exactly and is refused once the ledger holds anything.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310500_accounts_ledger_core';
const ALL = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql')).sort();
const EARLIER = ALL.filter(name => name < MIGRATION);
const SEEDED = [['ACCOUNTANT', 'accounts.entry.record'], ['ACCOUNTANT', 'accounts.ledger.view'], ['MANAGER', 'accounts.entry.record']];

describe('upgrade to the ledger core, re-run, grants and Down (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir101mig_${suffix}`;
  const role = `mahir101mig_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 3 });
  let owner = '';

  /** The definition of every function, table column, constraint, index, trigger and view of the schema. */
  const definition = async () => (await admin.query<{ line: string }>(`
    SELECT 'f ' || p.proname || ' ' || pg_get_functiondef(p.oid) AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
    UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
    UNION ALL SELECT 'i ' || indexdef FROM pg_indexes WHERE schemaname = $2
    UNION ALL SELECT 't ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
    UNION ALL SELECT 'v ' || viewname || ' ' || definition FROM pg_views WHERE schemaname = $2
    ORDER BY 1`, [schema, schema])).rows.map(r => r.line);
  const rolePermissions = async () => (await admin.query<{ role: string; permission_code: string }>(
    'SELECT role, permission_code FROM role_permission ORDER BY role, permission_code')).rows.map(r => `${r.role} ${r.permission_code}`);
  const applied = async () => (await admin.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY id')).rows.map(r => r.name);
  const other = async () => (await admin.query(`SELECT (SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM app_user u) AS users,
    (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.user_id, o.permission_code) FROM user_permission_override o) AS overrides`)).rows[0];
  const setUpLedger = async () => {
    await admin.query(`INSERT INTO acc_account (id, branch_id, code, name, account_group, hand_allowed, created_by) VALUES ($1, 'branch-a', '1020', 'Office cash', 'ASSET', true, $2)`,
      [randomUUID(), owner]);
  };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, String(EARLIER.length));
    const hash = await hashPassword(randomUUID());
    for (const [index, userRole] of ['OWNER', 'MANAGER', 'ACCOUNTANT', 'CASHIER'].entries()) {
      const id = randomUUID();
      owner ||= id;
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password) VALUES ($1, $2, $2, $3, 'branch-a', $4, false)`,
        [id, `user.${index}`, userRole, hash]);
      if (userRole === 'CASHIER') {
        await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'supplier.view', 'GRANT', $2)`, [id, owner]);
      }
    }
    // An edited role list: the upgrade must not give back what the Owner took away.
    await admin.query(`DELETE FROM role_permission WHERE role = 'MANAGER' AND permission_code LIKE 'stock.%'`);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
  }, 180_000);
  afterAll(async () => {
    await runtime.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  });

  it('the migration is there once, after earlier ones (later slices may follow it)', () => {
    expect(ALL.filter(name => name.startsWith(MIGRATION.slice(0, 12)))).toEqual([`${MIGRATION}.sql`]);
    expect(EARLIER.length).toBeGreaterThan(0);
  });

  it('upgrade: only the new objects and the three starting codes; re-run is a no-op; Down restores the old schema exactly; Up again is identical', async () => {
    expect(await applied()).toHaveLength(EARLIER.length);
    const before = { schema: await definition(), codes: await rolePermissions(), other: await other() };
    expect(before.schema.some(line => /\bacc_/.test(line))).toBe(false);

    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect((await applied()).at(-1)).toBe(MIGRATION);
    expect(await applied()).toHaveLength(EARLIER.length + 1);
    const after = { schema: await definition(), codes: await rolePermissions(), other: await other() };
    // Nothing that existed changed: every old line is still there, and every new line is an Accounts object.
    const added = after.schema.filter(line => !before.schema.includes(line));
    expect(before.schema.filter(line => !after.schema.includes(line))).toEqual([]);
    expect(added.filter(line => !/\bacc_/.test(line))).toEqual([]);
    expect(added.length).toBeGreaterThan(100);
    expect(after.other).toEqual(before.other);
    expect(after.codes.filter(code => !before.codes.includes(code))).toEqual(SEEDED.map(([r, code]) => `${r} ${code}`));
    expect(before.codes.filter(code => !after.codes.includes(code))).toEqual([]);
    // No chart, year or entry is created by the migration: the Owner sets the accounts up per branch.
    for (const table of ['acc_account', 'acc_year', 'acc_month', 'acc_doc_counter', 'acc_entry', 'acc_entry_line', 'acc_entry_decision', 'acc_entry_file', 'acc_source_skip', 'acc_audit']) {
      expect({ table, rows: Number((await admin.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n) }).toEqual({ table, rows: 0 });
    }

    // The re-run (every migration; this one is not run again) is checked in the grants test below, because later
    // slices' migrations now follow this one.
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect({ schema: await definition(), codes: await rolePermissions(), other: await other() }).toEqual(before);
    expect(await applied()).toHaveLength(EARLIER.length);
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect({ schema: await definition(), codes: await rolePermissions(), other: await other() }).toEqual(after);
  }, 240_000);

  it('the runtime grants apply and give exactly the rights of the contract', async () => {
    // runtime-grants.sql names tables of later slices too: every migration first; this one is recorded once.
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await applied()).toHaveLength(ALL.length);
    expect((await applied()).filter(name => name === MIGRATION)).toHaveLength(1);
    await applyRuntimeGrants(admin, role, schema);
    const granted = (await admin.query<{ table_name: string; privilege_type: string; columns: string }>(`
      SELECT table_name, privilege_type, '*' AS columns FROM information_schema.table_privileges WHERE grantee = $1 AND table_schema = $2 AND table_name LIKE 'acc\\_%'
      UNION ALL SELECT table_name, privilege_type, string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.column_privileges p
        WHERE grantee = $1 AND table_schema = $2 AND table_name LIKE 'acc\\_%' AND NOT EXISTS (SELECT 1 FROM information_schema.table_privileges t
          WHERE t.grantee = p.grantee AND t.table_schema = p.table_schema AND t.table_name = p.table_name AND t.privilege_type = p.privilege_type)
        GROUP BY table_name, privilege_type
      ORDER BY 1, 2`, [role, schema])).rows.map(r => `${r.table_name} ${r.privilege_type} ${r.columns}`);
    expect(granted).toEqual([
      'acc_account INSERT account_group,branch_id,code,created_by,hand_allowed,id,money_kind,name,party_kind,system_key',
      'acc_account SELECT *',
      'acc_account UPDATE account_group,active,code,money_kind,name,updated_by',
      'acc_doc_counter INSERT branch_id,last_number,series',
      'acc_doc_counter SELECT *',
      'acc_doc_counter UPDATE last_number',
      'acc_entry INSERT branch_id,created_by,cut_off_at,entry_date,id,kind,narration,reference,request_hash,request_key,reverses_entry_id',
      'acc_entry SELECT *',
      'acc_entry_decision INSERT branch_id,created_by,decision,entry_id,id,reason,request_hash,request_key',
      'acc_entry_decision SELECT *',
      'acc_entry_file INSERT branch_id,entry_id,id,media_type,original_size_bytes,request_key,sha256,size_bytes,storage_path,uploaded_by',
      'acc_entry_file SELECT *',
      'acc_entry_line INSERT account_id,branch_id,credit,customer_id,debit,entry_id,id,line_no,remark,rider_id,settles_line_id,staff_id,supplier_id',
      'acc_entry_line SELECT *',
      'acc_entry_state SELECT *',
      'acc_ledger_line SELECT *',
      'acc_link INSERT account_id,branch_id,expense_head_id,id,method_kind,payment_method_id,updated_by',
      'acc_link SELECT *',
      'acc_link UPDATE account_id,updated_by',
      'acc_month SELECT *',
      'acc_month UPDATE changed_by,reason,status',
      'acc_month_close SELECT *',
      'acc_purchase_tax_setting INSERT branch_id,claimed_back,created_by,id',
      'acc_purchase_tax_setting SELECT *',
      'acc_source_skip SELECT *',
      'acc_to_sort_line SELECT *',
      'acc_year INSERT branch_id,created_by,end_date,id,name,start_date',
      'acc_year SELECT *',
    ]);
    // What the grants mean in practice: the runtime role reads the views and cannot touch the audit or the skips.
    expect((await runtime.query('SELECT count(*)::int AS n FROM acc_ledger_line')).rows[0].n).toBe(0);
    expect((await runtime.query('SELECT count(*)::int AS n FROM acc_entry_state')).rows[0].n).toBe(0);
    await expect(runtime.query('SELECT 1 FROM acc_audit')).rejects.toThrow(/permission denied/);
    // Mahir 10.3: the skips are read, still never written.
    await expect(runtime.query(`INSERT INTO acc_source_skip (branch_id, source_kind, source_id, source_step, reason) VALUES ('b', 'POS_DAY', gen_random_uuid(), 'CLOSE', 'x')`)).rejects.toThrow(/permission denied/);
    await expect(runtime.query('SELECT acc_write_audit()')).rejects.toThrow(/permission denied|trigger/);
    await expect(runtime.query('SELECT acc_create_months()')).rejects.toThrow(/permission denied|trigger/);
    expect((await runtime.query(`SELECT acc_needs_decision('MANAGER') AS waits`)).rows[0].waits).toBe(true);
  });

  it('Down is refused, and changes nothing, once the ledger holds anything or an accounts code was given to a person or a custom role', async () => {
    // Later slices are rolled back first (they hold no data here): this Down test is of 10.1 itself.
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    const state = async () => ({ schema: await definition(), codes: await rolePermissions(), applied: await applied() });
    const refused = async () => {
      const before = await state();
      const failure = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (error: Error & { stderr?: string }) => `${error.message}\n${error.stderr ?? ''}`);
      expect(failure).toContain('Rollback of slice 10.1 refused');
      expect(await state()).toEqual(before);
    };
    const cashier = (await admin.query(`SELECT id FROM app_user WHERE role = 'CASHIER'`)).rows[0].id;
    await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'accounts.entry.record', 'GRANT', $2)`, [cashier, owner]);
    await refused();
    await admin.query(`DELETE FROM user_permission_override WHERE permission_code = 'accounts.entry.record'`);

    const customRole = randomUUID();
    await admin.query(`INSERT INTO custom_role (id, name, base_role, created_by, updated_by) VALUES ($1, 'Munshi', 'CASHIER', $2, $2)`, [customRole, owner]);
    await admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'accounts.ledger.view', $2)`, [customRole, owner]);
    await refused();
    await admin.query(`DELETE FROM custom_role_permission WHERE custom_role_id = $1`, [customRole]);

    await setUpLedger();
    await refused();
    expect(Number((await admin.query('SELECT count(*) AS n FROM acc_account')).rows[0].n)).toBe(1);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM acc_audit WHERE action = 'ACCOUNT_CREATE'`)).rows[0].n)).toBe(1);
  }, 180_000);
});
