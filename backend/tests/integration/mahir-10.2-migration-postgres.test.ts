import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 10.2 (docs/engineering/mahir-10.2-opening-balances-contract.md 8 and 11 point 9): the upgrade of a
 * database whose ledger is already in use changes no row; a re-run is a no-op; the grants; Down restores the 10.1
 * schema exactly and is refused once a money mark or an opening entry exists. Later slices may follow this migration.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310710_accounts_opening_balances';
const ALL = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql')).sort();
const EARLIER = ALL.filter(name => name < MIGRATION);
const FUNCTIONS = ['acc_writers_settled', 'inventory_accounts_stock_read', 'inventory_accounts_supplier_read', 'pos_accounts_last_close_read', 'pos_accounts_opening_read'];
/** Functions of 10.1 whose text or search_path this migration changes. */
const PINNED = ['acc_actor_role', 'acc_check_entry_balanced', 'acc_guard_account', 'acc_guard_doc_counter', 'acc_guard_entry', 'acc_guard_entry_decision',
  'acc_guard_entry_file', 'acc_guard_entry_line', 'acc_guard_month', 'acc_guard_year', 'acc_hold_open_month', 'acc_lock', 'acc_needs_decision', 'acc_reject_mutation', 'acc_today'];
const HASH = 'a'.repeat(64);

describe('upgrade to opening balances, re-run, grants and Down (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir102mig_${suffix}`;
  const role = `mahir102mig_app_${suffix}`;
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
    (await admin.query(`SELECT (to_jsonb(t) - 'cut_off_at' - 'money_kind')::text AS r FROM ${table} t ORDER BY 1`)).rows.map(r => r.r)])));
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

  it('upgrade with data: no row changes, only the new objects; Down restores the 10.1 schema exactly; Up again is identical', async () => {
    expect(ALL.filter(name => name.startsWith(MIGRATION.slice(0, 12)))).toEqual([`${MIGRATION}.sql`]);
    const before = { schema: await definition(), data: await data() };
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect((await applied()).at(-1)).toBe(MIGRATION);
    const after = { schema: await definition(), data: await data() };
    expect(after.data).toEqual(before.data);
    expect(Number((await admin.query('SELECT count(*) AS n FROM acc_entry WHERE cut_off_at IS NOT NULL')).rows[0].n)).toBe(0);
    expect(Number((await admin.query('SELECT count(*) AS n FROM acc_account WHERE money_kind IS NOT NULL')).rows[0].n)).toBe(0);
    const named = (lines: string[]) => lines.map(l => l.split(/\s/).slice(0, 3).join(' ')).sort();
    expect(named(before.schema.filter(l => !after.schema.includes(l)))).toEqual([...PINNED.map(name => `f ${name} CREATE`), 'k acc_entry_line acc_entry_line_line_no_check']);
    expect(named(after.schema.filter(l => !before.schema.includes(l))).filter(l => l.startsWith('f '))).toEqual([...PINNED, ...FUNCTIONS].sort().map(name => `f ${name} CREATE`));
    // Every function of Accounts has a fixed search_path, also those of 10.1.
    const loose = (await admin.query(`SELECT proname FROM pg_proc WHERE pronamespace = $1::regnamespace AND (proname LIKE 'acc\\_%' OR proname = ANY ($2))
      AND proconfig IS DISTINCT FROM ARRAY[$3::text]`, [schema, FUNCTIONS, `search_path=${schema}, pg_temp`])).rows;
    expect(loose).toEqual([]);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect({ schema: await definition(), data: await data() }).toEqual(before);
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect({ schema: await definition(), data: await data() }).toEqual(after);
  }, 120_000);

  it('every migration, a re-run and the grants: the runtime role runs the five functions and writes the two columns, no more', async () => {
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await applied()).toHaveLength(ALL.length);
    await runAuthoritativeMigrate(connectionString, schema);
    expect((await applied()).filter(name => name === MIGRATION)).toHaveLength(1);
    expect(await applied()).toHaveLength(ALL.length);
    await expect(runtime.query('SELECT acc_writers_settled()')).rejects.toThrow(/permission denied|does not exist/);
    await applyRuntimeGrants(admin, role, schema);
    const may = async (what: string) => (await admin.query(`SELECT ${what} AS ok`, [role])).rows[0].ok as boolean;
    for (const name of FUNCTIONS) {
      const oid = (await admin.query('SELECT oid FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = $2', [schema, name])).rows[0].oid as string;
      expect([name, await may(`has_function_privilege($1, ${oid}::oid, 'EXECUTE')`)]).toEqual([name, true]);
    }
    expect(await may(`has_column_privilege($1, 'acc_entry', 'cut_off_at', 'INSERT')`)).toBe(true);
    expect(await may(`has_column_privilege($1, 'acc_entry', 'cut_off_at', 'UPDATE')`)).toBe(false);
    expect(await may(`has_column_privilege($1, 'acc_account', 'money_kind', 'UPDATE')`)).toBe(true);
    // A table of the caller's own never stands in for the real one.
    const search = (await admin.query('SELECT proname, proconfig FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = ANY ($2)', [schema, FUNCTIONS])).rows;
    for (const f of search) expect(f.proconfig).toEqual([`search_path=${schema}, pg_temp`]);
  }, 120_000);

  it('Down is refused, and changes nothing, with a money mark and with an opening entry', async () => {
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    const refused = async () => {
      const before = { schema: await definition(), data: await data(), applied: await applied() };
      const failure = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (error: Error & { stderr?: string }) => `${error.message}\n${error.stderr ?? ''}`);
      expect(failure).toContain('Rollback of slice 10.2 refused');
      expect({ schema: await definition(), data: await data(), applied: await applied() }).toEqual(before);
    };
    const bank = randomUUID();
    await admin.query(`INSERT INTO acc_account (id, branch_id, code, name, account_group, hand_allowed, money_kind, created_by) VALUES ($1, 'branch-a', '1110', 'Bank', 'ASSET', true, 'BANK', $2)`, [bank, owner]);
    await refused();
    await admin.query(`UPDATE acc_account SET money_kind = NULL, updated_by = $2 WHERE id = $1`, [bank, owner]);
    const opening = randomUUID();
    for (let attempt = 0; ; attempt += 1) {
      try {
        await transaction([[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, cut_off_at, created_by, request_key, request_hash)
          VALUES ($1, 'branch-a', 'OPENING', date_trunc('month', acc_today())::date, 'Opening', now(), $2, 'k2', $3)`, [opening, owner, HASH]],
        line(opening, 1, accounts.cash, 7, 0), line(opening, 2, accounts.capital, 0, 7)]);
        break;
      } catch (error) {
        if (attempt === 20 || !/OPENING_WRITERS_RUNNING/.test(String(error))) throw error;
        await new Promise(done => setTimeout(done, 200));
      }
    }
    await refused();
  }, 120_000);
});
