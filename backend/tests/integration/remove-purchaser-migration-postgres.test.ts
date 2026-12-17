import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * 202612220010_remove_purchaser (owner decision 2026-12-15: the Purchaser module and its tables go). On a database with
 * every migration: Up drops every PUR-1 / PUR-2 table, column, function and grant, keeps the shared value lists, the
 * Purchaser users, item_master.name_ur and history; Down recreates the PUR-1 / PUR-2 objects empty; Up / Down / Up
 * leave the schema byte for byte the same. Rows written while PUR-1 / PUR-2 existed are removed by Up (purchaser
 * data, live rows, grants), except the user and other modules' rows.
 */
const MIGRATION = '202612220010_remove_purchaser';
const HASH = 'scrypt$16384$8$1$c2FsdHNhbHRzYWx0c2FsdA==$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g=';

async function fingerprint(admin: Pool, schema: string): Promise<string[]> {
  return (await admin.query(`
    SELECT 'F ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_functiondef(p.oid) AS d
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
    UNION ALL SELECT 'C ' || r.relname || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
      FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1
    UNION ALL SELECT 'T ' || pg_get_triggerdef(t.oid)
      FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1 AND NOT t.tgisinternal
    UNION ALL SELECT 'I ' || indexdef FROM pg_indexes WHERE schemaname = $1
    UNION ALL SELECT 'V ' || table_name FROM information_schema.views WHERE table_schema = $1
    UNION ALL SELECT 'S ' || sequence_name FROM information_schema.sequences WHERE sequence_schema = $1
    UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '')
      FROM information_schema.columns WHERE table_schema = $1
    UNION ALL SELECT 'P ' || role || ' ' || permission_code FROM role_permission
    ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
}

describe(`${MIGRATION} on a database with every migration`, () => {
  it('Up drops the Purchaser objects and keeps the shared lists; Down recreates them empty; Up / Down / Up identical', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `rmpur_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const one = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows[0];
    const count = async (sql: string, params: unknown[] = []) => Number((await one(sql, params)).n);
    const purchaserObjects = async () => ({
      tables: await count(`SELECT count(*) AS n FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'purchaser\\_%'`, [schema]),
      sequences: await count(`SELECT count(*) AS n FROM pg_sequences WHERE schemaname = $1 AND sequencename LIKE 'purchaser\\_%'`, [schema]),
      functions: await count(`SELECT count(*) AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
        AND (p.proname LIKE 'purchaser\\_%' OR p.proname IN ('inventory_po_line_received', 'inventory_po_line_details',
             'inventory_validate_po_assignment', 'platform_guard_data_change_user'))`, [schema]),
      columns: await count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND (
        (table_name = 'purchase_order' AND column_name IN ('assigned_purchaser_id', 'assigned_at', 'assigned_by', 'live_version'))
        OR (table_name = 'data_change' AND column_name = 'user_id'))`, [schema]),
      grants: await count(`SELECT count(*) AS n FROM role_permission WHERE role = 'PURCHASER' OR permission_code = 'po.assign'
        OR permission_code LIKE 'purchaser.%'`),
    });
    const def = async (table: string, constraint: string) => (await one(
      `SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2`, [table, constraint]))?.d ?? '';
    // Every migration, then back to this one: later migrations (no data of their own) do not change what is compared here.
    const upToMigration = async () => {
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await upToMigration();
      const latest = (await one('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).name;
      expect(latest).toBe(MIGRATION);
      const full = await fingerprint(admin, schema);
      expect(await purchaserObjects()).toEqual({ tables: 0, sequences: 0, functions: 0, columns: 0, grants: 0 });
      // The no-delete trigger that Up switches off for its one DELETE is back on.
      expect(await one(`SELECT t.tgenabled AS e FROM pg_trigger t WHERE t.tgrelid = 'data_change'::regclass AND t.tgname = 'data_change_no_delete'`))
        .toEqual({ e: 'O' });
      // Kept: the value lists (only ever widened), the item's Urdu name, the PO guard without the live_version block.
      expect(await def('app_user', 'app_user_role_check')).toContain(`'PURCHASER'`);
      expect(await def('data_change', 'data_change_entity_type_check')).toContain(`'PURCHASER_PO'`);
      expect(await def('outbox_event', 'outbox_event_entity_type_check')).toContain(`'PURCHASER_ACCOUNT'`);
      expect(await def('purchase_order_audit', 'purchase_order_audit_action_check')).toContain(`'ASSIGN'`);
      expect(await count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'item_master'
        AND column_name = 'name_ur'`, [schema])).toBe(1);
      const guard = (await one(`SELECT pg_get_functiondef('inventory_guard_purchase_order_update'::regproc) AS d`)).d as string;
      expect(guard).not.toContain('live_version');
      expect(guard).toContain('Purchase order identity, branch and creation time are immutable');

      // Down: PUR-1 / PUR-2 recreated empty, with their starting grants.
      await runAuthoritativeMigrateDown(connectionString, schema);
      const before = await purchaserObjects();
      expect(before.tables).toBe(11);
      expect(before.columns).toBe(5);
      expect(await count(`SELECT count(*) AS n FROM role_permission WHERE role = 'PURCHASER'`)).toBe(6);
      expect(await count(`SELECT count(*) AS n FROM role_permission WHERE role = 'CASHIER' AND permission_code = 'purchaser.advance.drawer'`)).toBe(1);
      const withoutRemoval = await fingerprint(admin, schema);

      // Rows from the PUR-1 / PUR-2 time: a Purchaser user with his account and its live row, a Manager's override
      // of a purchaser code, and a Manager's override of an ordinary code.
      const purchaser = randomUUID();
      const manager = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES
        ($1, $3, 'Old Purchaser', 'PURCHASER', 'b1', $5), ($2, $4, 'Some Manager', 'MANAGER', 'b1', $5)`,
      [purchaser, manager, `pur.${purchaser.slice(0, 8)}`, `mgr.${manager.slice(0, 8)}`, HASH]);
      await admin.query(`INSERT INTO purchaser_account (purchaser_id, branch_id) VALUES ($1, 'b1')`, [purchaser]);
      await admin.query(`INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op,
        fields, home_node, user_id) VALUES ('b1', 'PURCHASER_ACCOUNT', $1::uuid::text, $1::uuid, '{}', 'purchaser.account.view_all', 1, 1, 'UPSERT', $2, 'main', $1::uuid)`,
      [purchaser, JSON.stringify({ purchaser_id: purchaser, purchaser_name: 'Old Purchaser', entry_count: 0, last_entry_at: null, live_version: '1' })]);
      await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES
        ($1, 'purchaser.po.view', 'GRANT', $1), ($1, 'item.view', 'DENY', $1)`, [manager]);

      await upToMigration();
      expect(await purchaserObjects()).toEqual({ tables: 0, sequences: 0, functions: 0, columns: 0, grants: 0 });
      expect(await one('SELECT role, active FROM app_user WHERE id = $1', [purchaser])).toEqual({ role: 'PURCHASER', active: true });
      expect(await count(`SELECT count(*) AS n FROM data_change WHERE entity_type LIKE 'PURCHASER\\_%'`)).toBe(0);
      expect((await admin.query('SELECT permission_code, effect FROM user_permission_override WHERE user_id = $1', [manager])).rows)
        .toEqual([{ permission_code: 'item.view', effect: 'DENY' }]);
      expect(await one(`SELECT t.tgenabled AS e FROM pg_trigger t WHERE t.tgrelid = 'data_change'::regclass AND t.tgname = 'data_change_no_delete'`))
        .toEqual({ e: 'O' });
      await admin.query('DELETE FROM user_permission_override WHERE user_id = $1', [manager]);
      expect(await fingerprint(admin, schema)).toEqual(full);

      // Up / Down / Up on the same schema.
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await fingerprint(admin, schema)).toEqual(withoutRemoval);
      await upToMigration();
      expect(await fingerprint(admin, schema)).toEqual(full);

      // Older slices still step back over it (their Downs need the PUR objects the Down recreates). PUR-1's own Down
      // refuses while a Purchaser user exists (ADR-0014), so this stops at PUR-2.
      await runAuthoritativeMigrateDownTo(connectionString, schema, '202612190010_purchaser_pur2');
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await count(`SELECT count(*) AS n FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'purchaser\\_%'`, [schema])).toBe(6);
      await upToMigration();
      expect(await fingerprint(admin, schema)).toEqual(full);
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 600_000);
});
