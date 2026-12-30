import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 10 and 11 point 12): the upgrade of a
 * database whose ledger is in use changes no row; a re-run is a no-op; the grants; Down restores the 10.2 schema exactly and
 * is refused once an automatic or sorting entry, a skipped day or a link exists. Later slices may follow this migration.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310750_accounts_counter_entries';
const ALL = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql')).sort();
const EARLIER = ALL.filter(name => name < MIGRATION);
const FUNCTIONS = ['acc_books_start', 'acc_link_fits', 'acc_pending_days', 'acc_post_counter_day', 'pos_accounts_days_read'];
/** New too, but not for the runtime role (a trigger function and what the posting function calls inside). */
const INNER = ['acc_counter_day_lines', 'acc_guard_link', 'pos_accounts_day_read'];
/** Functions of 10.1 / 10.2 with parts of this migration. */
const CHANGED = ['acc_guard_entry', 'acc_guard_entry_line', 'acc_guard_month', 'acc_write_audit'];
const HASH = 'a'.repeat(64);

describe('upgrade to the entries from the counter, re-run, grants and Down (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir103mig_${suffix}`;
  const role = `mahir103mig_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 3 });
  const owner = randomUUID();
  const accounts = { cash: randomUUID(), capital: randomUUID() };

  const definition = async () => (await admin.query<{ line: string }>(`
    SELECT 'f ' || p.proname || ' ' || pg_get_functiondef(p.oid) || COALESCE(p.proacl::text, '') AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
    UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
    UNION ALL SELECT 'i ' || indexdef FROM pg_indexes WHERE schemaname = $2
    UNION ALL SELECT 't ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
    UNION ALL SELECT 'v ' || viewname || ' ' || definition FROM pg_views WHERE schemaname = $2
    ORDER BY 1`, [schema, schema])).rows.map(r => r.line);
  const applied = async () => (await admin.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY id')).rows.map(r => r.name);
  const TABLES = ['acc_account', 'acc_year', 'acc_month', 'acc_doc_counter', 'acc_entry', 'acc_entry_line', 'acc_audit', 'app_user', 'role_permission'];
  const data = async () => Object.fromEntries(await Promise.all(TABLES.map(async table => [table,
    (await admin.query(`SELECT to_jsonb(t)::text AS r FROM ${table} t ORDER BY 1`)).rows.map(r => r.r)])));
  const transaction = async (statements: [string, unknown[]][]) => {
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      for (const [sql, params] of statements) await client.query(sql, params);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  };
  const line = (entry: string, no: number, account: string, debit: number, credit: number): [string, unknown[]] =>
    [`INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit) VALUES (gen_random_uuid(), 'branch-a', $1, $2, $3, $4, $5)`, [entry, no, account, debit, credit]];

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, String(EARLIER.length));
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password) VALUES ($1, 'owner.a', 'Owner', 'OWNER', 'branch-a', $2, false)`,
      [owner, await hashPassword(randomUUID())]);
    // A ledger in use: two accounts, a year from last month, one entry.
    await admin.query(`INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, created_by)
      VALUES ($1, 'branch-a', '1020', 'Office cash', 'ASSET', 'OFFICE_CASH', true, $3), ($2, 'branch-a', '3010', 'Capital', 'OWNER', 'OWNER_CAPITAL', true, $3)`, [accounts.cash, accounts.capital, owner]);
    await admin.query(`INSERT INTO acc_year (id, branch_id, name, start_date, end_date, created_by)
      VALUES (gen_random_uuid(), 'branch-a', 'Y1', date_trunc('month', acc_today())::date, (date_trunc('month', acc_today()) + interval '2 months - 1 day')::date, $1)`, [owner]);
    const entry = randomUUID();
    await transaction([[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash) VALUES ($1, 'branch-a', 'JOURNAL', acc_today(), 'Before', $2, 'k1', $3)`, [entry, owner, HASH]],
      line(entry, 1, accounts.cash, 5, 0), line(entry, 2, accounts.capital, 0, 5)]);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
  }, 180_000);
  afterAll(async () => {
    await runtime.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`);
    await admin.query(`DROP ROLE ${role}`);
    await admin.end();
  });

  it('upgrade with data: no row changes, only the new objects; Down restores the 10.2 schema exactly; Up again is identical', async () => {
    expect(ALL.filter(name => name.startsWith(MIGRATION.slice(0, 12)))).toEqual([`${MIGRATION}.sql`]);
    const before = { schema: await definition(), data: await data() };
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect((await applied()).at(-1)).toBe(MIGRATION);
    const after = { schema: await definition(), data: await data() };
    expect(after.data).toEqual(before.data);
    const named = (lines: string[]) => lines.map(l => l.split(/\s/).slice(0, 3).join(' ')).sort();
    expect(named(before.schema.filter(l => !after.schema.includes(l)))).toEqual([...CHANGED.map(name => `f ${name} CREATE`), 'k acc_audit acc_audit_action_check', 'k acc_audit acc_audit_before']);
    expect(named(after.schema.filter(l => !before.schema.includes(l))).filter(l => l.startsWith('f '))).toEqual([...CHANGED, ...FUNCTIONS, ...INNER].sort().map(name => `f ${name} CREATE`));
    // Every function of Accounts has a fixed search_path.
    const loose = (await admin.query(`SELECT proname FROM pg_proc WHERE pronamespace = $1::regnamespace AND (proname LIKE 'acc\\_%' OR proname = ANY ($2))
      AND proconfig IS DISTINCT FROM ARRAY[$3::text]`, [schema, [...FUNCTIONS, ...INNER], `search_path=${schema}, pg_temp`])).rows;
    expect(loose).toEqual([]);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect({ schema: await definition(), data: await data() }).toEqual(before);
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect({ schema: await definition(), data: await data() }).toEqual(after);
  }, 120_000);

  it('every migration, a re-run and the grants: the runtime role runs the five functions, writes no source, rule or skip, and deletes no link', async () => {
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await applied()).toHaveLength(ALL.length);
    await runAuthoritativeMigrate(connectionString, schema);
    expect((await applied()).filter(name => name === MIGRATION)).toHaveLength(1);
    expect(await applied()).toHaveLength(ALL.length);
    await applyRuntimeGrants(admin, role, schema);
    const may = async (what: string) => (await admin.query(`SELECT ${what} AS ok`, [role])).rows[0].ok as boolean;
    for (const name of FUNCTIONS) {
      const oid = (await admin.query('SELECT oid FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = $2', [schema, name])).rows[0].oid as string;
      expect([name, await may(`has_function_privilege($1, ${oid}::oid, 'EXECUTE')`)]).toEqual([name, true]);
    }
    for (const name of ['acc_counter_day_lines', 'pos_accounts_day_read']) {
      const oid = (await admin.query('SELECT oid FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = $2', [schema, name])).rows[0].oid as string;
      expect([name, await may(`has_function_privilege($1, ${oid}::oid, 'EXECUTE')`)]).toEqual([name, false]);
    }
    for (const [table, column] of [['acc_entry', 'source_kind'], ['acc_entry', 'source_id'], ['acc_entry_line', 'rule'], ['acc_source_skip', 'reason']]) {
      expect([table, column, await may(`has_column_privilege($1, '${table}', '${column}', 'INSERT')`)]).toEqual([table, column, false]);
    }
    for (const right of ['DELETE', 'TRUNCATE']) expect(await may(`has_table_privilege($1, 'acc_link', '${right}')`)).toBe(false);
    // A table of the caller's own never stands in for the real one.
    const search = (await admin.query('SELECT proname, proconfig FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = ANY ($2)', [schema, FUNCTIONS])).rows;
    for (const f of search) expect(f.proconfig).toEqual([`search_path=${schema}, pg_temp`]);
  }, 120_000);

  it('Down is refused, and changes nothing, with a skipped day, an automatic entry, a sorting entry or a link', async () => {
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    /** Past the guards, as the schema owner: only that such a row exists matters here. */
    const planted = async (sql: string, params: unknown[]) => {
      const client = await admin.connect();
      try {
        await client.query('SET session_replication_role = replica');
        await client.query(sql, params);
      } finally {
        await client.query('SET session_replication_role = origin');
        client.release();
      }
    };
    const refused = async () => {
      const before = { schema: await definition(), data: await data(), applied: await applied() };
      const failure = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (error: Error & { stderr?: string }) => `${error.message}\n${error.stderr ?? ''}`);
      expect(failure).toContain('Rollback of slice 10.3 refused');
      expect({ schema: await definition(), data: await data(), applied: await applied() }).toEqual(before);
    };
    const entry = (kind: string) => planted(`INSERT INTO acc_entry (id, branch_id, series, entry_number, kind, entry_date, event_date, narration, needs_decision, created_by, created_role, request_key, request_hash,
        source_kind, source_id, source_step, rule_version, created_tx)
      SELECT gen_random_uuid(), 'branch-a', CASE $1::text WHEN 'AUTO' THEN 'AE' ELSE 'JV' END, 900, $1, acc_today(), acc_today(), 'x', false, u.id, u.role, u.key, u.hash, s.kind, s.id, s.step, s.version, pg_current_xact_id()
      FROM (SELECT $2::uuid AS id, 'OWNER' AS role, 'k900' AS key, $3::text AS hash WHERE $1::text = 'SORT' UNION ALL SELECT NULL, NULL, NULL, NULL WHERE $1::text = 'AUTO') u
      CROSS JOIN (SELECT 'POS_DAY' AS kind, gen_random_uuid() AS id, 'CLOSE' AS step, 1 AS version WHERE $1::text = 'AUTO' UNION ALL SELECT NULL, NULL, NULL, NULL WHERE $1::text = 'SORT') s`, [kind, owner, HASH]);
    await planted(`INSERT INTO acc_source_skip (branch_id, source_kind, source_id, source_step, reason) VALUES ('branch-a', 'POS_DAY', gen_random_uuid(), 'CLOSE', 'x')`, []);
    await refused();
    await planted('DELETE FROM acc_source_skip', []);
    for (const kind of ['AUTO', 'SORT']) {
      await entry(kind);
      await refused();
      await planted('DELETE FROM acc_entry WHERE entry_number = 900', []);
    }
    await planted(`INSERT INTO acc_link (id, branch_id, expense_head_id, account_id, updated_by) VALUES (gen_random_uuid(), 'branch-a', gen_random_uuid(), NULL, $1)`, [owner]);
    await refused();
    await planted('DELETE FROM acc_link', []);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await applied()).not.toContain(MIGRATION);
  }, 180_000);
});
