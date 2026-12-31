import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { effectivePermissions, type PermissionOverride } from '../../src/identity/domain/permissions.js';
import type { Role } from '../../src/identity/domain/user.js';
import { PgIdentityRepository } from '../../src/identity/persistence/pg-identity-repository.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 7.1, criterion 1 (docs/engineering/mahir-7.1-custom-roles-contract.md 2, 9): the upgrade of a
 * database with users of every role, edited role lists and overrides changes nobody's rights; re-run is a no-op;
 * grants apply; Down restores the old state exactly and is refused with a custom role.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310410_identity_custom_roles';
const EARLIER = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < MIGRATION).sort();
/** Codes that later migrations add to the built-in roles (Mahir 9.1, 9.2; DASH-1; CRM-3; Mahir 10.1: accounts.*): not part of what 7.1 must keep. */
const LATER_CODES = new Set(['complaint.view', 'complaint.manage', 'review.view', 'review.manage', 'booking.view', 'booking.manage', 'dashboard.view', 'dashboard.supplier.view', 'crm.followup.view', 'crm.followup.manage', 'staff.view', 'staff.manage']);
const isLater = (code: string) => code.startsWith('accounts.') || LATER_CODES.has(code);
const ROLES: Role[] = ['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION', 'PURCHASER'];

describe('upgrade to custom roles, re-run and Down (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir71up_${suffix}`;
  const role = `mahir71up_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const users = new Map<string, Role>();
  let owner = '';

  /** Effective rights as the old program computed them: role_permission by the login's role, plus Allow / Block. */
  const oldRights = async () => {
    const stored = (await admin.query<{ role: string; permission_code: string }>('SELECT role, permission_code FROM role_permission')).rows;
    const overrides = (await admin.query<PermissionOverride & { user_id: string }>('SELECT user_id, permission_code AS code, effect FROM user_permission_override')).rows;
    return Object.fromEntries([...users].map(([id, r]) => [id, effectivePermissions(r, stored.filter(s => s.role === r).map(s => s.permission_code),
      overrides.filter(o => o.user_id === id))]));
  };
  /** The definition of every function, table column, constraint, index and trigger of the schema. */
  const definition = async () => (await admin.query<{ line: string }>(`
    SELECT 'f ' || p.proname || ' ' || pg_get_functiondef(p.oid) AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
    UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
    UNION ALL SELECT 'i ' || indexdef FROM pg_indexes WHERE schemaname = $1::regnamespace::regnamespace::text
    UNION ALL SELECT 't ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
    ORDER BY 1`, [schema])).rows.map(r => r.line);
  const userRows = async () => (await admin.query(`SELECT to_jsonb(u) - 'custom_role_id' AS u FROM app_user u ORDER BY id`)).rows;

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, String(EARLIER.length));
    const kitchen = randomUUID();
    const department = randomUUID();
    const hash = await hashPassword(randomUUID());
    await admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-a', 'Kitchen', 'KITCHEN')`, [kitchen]);
    // Without its trigger that asks for a new menu version: only the department screen's link matters here.
    await admin.query('ALTER TABLE pos_department DISABLE TRIGGER USER');
    await admin.query(`INSERT INTO pos_department (id, branch_id, name) VALUES ($1, 'branch-a', 'Pizza')`, [department]);
    await admin.query('ALTER TABLE pos_department ENABLE TRIGGER USER');
    for (const r of ROLES) {
      for (const n of [1, 2]) {
        const id = randomUUID();
        users.set(id, r);
        owner ||= id;
        await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, pos_department_id, password_hash, must_change_password, active)
          VALUES ($1, $2, $2, $3, 'branch-a', $4, $5, $7, false, $6)`,
        [id, `${r.toLowerCase()}.${n}`, r, r === 'KITCHEN' ? kitchen : null, r === 'STATION' ? department : null, n === 1, hash]);
        if (n === 2 && r !== 'OWNER') {
          await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, $3, 'GRANT', $2), ($1, $4, 'DENY', $2)`,
            [id, owner, ...(r === 'STATION' ? ['kds.ticket.view', 'kds.ticket.ready'] : ['supplier.view', 'item.view'])]);
        }
      }
    }
    await admin.query(`DELETE FROM role_permission WHERE role = 'MANAGER' AND permission_code LIKE 'stock.%'`);
    const log = (at: string, details: object) => admin.query(
      `INSERT INTO identity_audit (id, event_type, actor_user_id, actor_role, actor_branch_id, details) VALUES ($1, 'PERMISSIONS_CHANGED', $2, 'OWNER', 'branch-a', $3::jsonb)`,
      [randomUUID(), owner, JSON.stringify({ ...details, note: at })]);
    await log('first', { scope: 'ROLE', role: 'MANAGER', added: [], removed: ['stock.adjust'] });
    await log('last', { scope: 'ROLE', role: 'MANAGER', added: [], removed: ['stock.view'] });
    await log('retired role', { scope: 'ROLE', role: 'PURCHASER', added: [], removed: [] });
    await log('a person', { scope: 'USER', role: 'CASHIER', added: [], removed: [] });
  }, 180_000);
  afterAll(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('nobody\'s rights or rows change; "last changed" comes from the security log; re-run is a no-op; Down restores; Up again; Down refused with a role', async () => {
    const [rights, people, before] = [await oldRights(), await userRows(), await definition()];
    expect(rights[[...users].find(([, r]) => r === 'STORE_KEEPER')![0]]!.length).toBeGreaterThan(0);

    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect(await userRows()).toEqual(people);
    // Right after this upgrade alone, before any later slice's seed: the stored rights are exactly the old ones.
    expect(await oldRights()).toEqual(rights);
    expect((await admin.query('SELECT count(*)::int AS n FROM app_user WHERE custom_role_id IS NOT NULL')).rows).toEqual([{ n: 0 }]);
    // The new program, as the runtime role with the shipped grants.
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 2 });
    try {
      const repository = new PgIdentityRepository(runtime);
      const now: Record<string, string[]> = {};
      for (const [id, r] of users) {
        const grants = await repository.findPermissionGrants({ id, role: r, custom_role_id: null });
        // Codes a later slice seeds are not this upgrade's (Mahir 9.1 complaint.* and review.*; Mahir 9.2 booking.*; Mahir 10.1, migration 202612310500: accounts.*).
        now[id] = effectivePermissions(r, grants.rolePermissions, grants.overrides).filter(code => !isLater(code));
      }
      // Mahir 4.6 (migration 202612310450, later than custom roles; contract 6, 8) seeds stock.adjust.request for Manager,
      // Store Keeper and Kitchen. Apart from that one code nobody's rights changed, and the new program gives exactly what
      // the old formula gives on the stored rows. Codes that later slices seed (isLater) are left out on both sides, as above.
      const withoutLater = (all: Record<string, string[]>) =>
        Object.fromEntries(Object.entries(all).map(([id, codes]) => [id, codes.filter(code => !isLater(code))]));
      const withAdjustmentSeed = withoutLater(await oldRights());
      // Mahir 4.7 (migration 202612310620, contract D-9, PKQ-206) seeds count.view and count.enter for Kitchen only.
      const kitchenCount = ['count.view', 'count.enter'];
      // PKQ-325 (migration 202612310735) seeds item.create for the Store Keeper only.
      const apartFromIt = (all: Record<string, string[]>) =>
        Object.fromEntries(Object.entries(all).map(([id, codes]) => [id, codes.filter(code =>
          code !== 'stock.adjust.request' && !(users.get(id) === 'KITCHEN' && kitchenCount.includes(code)) &&
          !(users.get(id) === 'STORE_KEEPER' && code === 'item.create'))]));
      expect(apartFromIt(withAdjustmentSeed)).toEqual(apartFromIt(withoutLater(rights)));
      const gained = [...users].filter(([id]) => withAdjustmentSeed[id]!.includes('stock.adjust.request') && !rights[id]!.includes('stock.adjust.request'));
      expect([...new Set(gained.map(([, r]) => r))].sort()).toEqual(['KITCHEN', 'MANAGER', 'STORE_KEEPER']);
      const gainedCount = [...users].filter(([id]) => kitchenCount.some(code => withAdjustmentSeed[id]!.includes(code) && !rights[id]!.includes(code)));
      expect([...new Set(gainedCount.map(([, r]) => r))]).toEqual(['KITCHEN']);
      expect(now).toEqual(withAdjustmentSeed);
    } finally {
      await runtime.end();
    }
    const seeded = (await admin.query(`SELECT c.role, c.changed_by, a.details->>'note' AS note FROM role_permission_change c
      JOIN identity_audit a ON a.occurred_at = c.changed_at ORDER BY 1`)).rows;
    expect(seeded).toEqual([{ role: 'MANAGER', changed_by: owner, note: 'last' }]);

    const after = await definition();
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await definition()).toEqual(after);

    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await definition()).toEqual(before);
    expect(await userRows()).toEqual(people);

    await runAuthoritativeMigrate(connectionString, schema);
    expect(await definition()).toEqual(after);
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await admin.query(`INSERT INTO custom_role (id, name, base_role, active, created_by, updated_by) VALUES ($1, 'Old', 'CASHIER', false, $2, $2)`, [randomUUID(), owner]);
    const kept = await definition();
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of custom roles refused/);
    expect(await definition()).toEqual(kept);
  }, 180_000);
});
