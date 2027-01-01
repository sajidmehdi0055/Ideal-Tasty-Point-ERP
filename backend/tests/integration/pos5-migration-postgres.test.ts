import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * POS-5 migration after the merge with main (pos-5-contract.md 16 item 1, 21.9): renumbered 202612200010 (21.10), above
 * RCP-1 (202612160030), PUR-1 (202612170010) and PUR-2 (202612190010). On a database with every migration: Down removes
 * only POS-5's values from the shared lists (RCP-1's, PUR-1's and PUR-2's stay), Up / Down / Up leave the schema byte for byte the same.
 * POS-6 (202612210010) follows it, then 202612220010_remove_purchaser (owner 2026-12-15); the test first steps back over the
 * removal (its Down recreates PUR-1 / PUR-2 empty), then re-applies only POS-5 / POS-6 with counted Ups.
 */
const MIGRATION = '202612200010_pos_discounts_cancels_refunds';
/** POS-6 (pos-6-contract.md 12.1 D-4) lands on top of POS-5. */
const POS6 = '202612210010_inventory_stock_from_sales';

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
  it("POS-5's values survive POS-6 Up / Down; Down removes only its own values (RCP-1, PUR-1 and PUR-2 values stay); Up / Down / Up identical", async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `pos5mig_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const def = async (table: string, constraint: string) => (await admin.query<{ d: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2`, [table, constraint])).rows[0]?.d ?? '';
    const lists = async () => ({
      outbox: await def('outbox_event', 'outbox_event_entity_type_check'),
      notification: await def('notification', 'notification_entity_type_check'),
      action: await def('notification_action', 'notification_action_entity_type_check'),
      dataChange: await def('data_change', 'data_change_entity_type_check'),
      role: await def('app_user', 'app_user_role_check'),
    });
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema);
      const latest = (await admin.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 70')).rows.map(r => r.name);
      expect(latest).toEqual(['202612310960_accounts_late_opening_stock', '202612310950_pos_rider_return', '202612310930_activity_follow_up_calls', '202612310900_staff_record', '202612310870_activity_hide_customer_days', '202612310860_inventory_average_rate_source', '202612310850_pos_due_orders', '202612310830_accounts_purchase_stock_entries', '202612310820_pos_tax_by_payment_method', '202612310800_pos_customer_special_days', '202612310790_activity_log_read', '202612310770_inventory_supplier_payment_parts', '202612310760_pos_follow_up_call', '202612310755_pos_discount_amount_search_path', '202612310750_accounts_counter_entries', '202612310740_pos_customer_lists', '202612310735_identity_store_keeper_item_create', '202612310730_platform_sync_heartbeat', '202612310720_accounts_opening_balances', '202612310710_menu_item_preparation_time', '202612310700_pos_discount_counts_before_payment', '202612310690_pos_delivery_time_limit', '202612310680_inventory_kitchen_levels', '202612310670_identity_session_expired_reason', '202612310660_pos_customer_groups_levels', '202612310650_identity_dashboard_permissions', '202612310630_inventory_food_cost_target', '202612310620_inventory_closing_reconciliation', '202612310610_pos_halls_bookings', '202612310600_pos_complaints_reviews', '202612310500_accounts_ledger_core', '202612310450_inventory_stock_adjustment', '202612310440_inventory_stock_day_snapshot', '202612310430_inventory_station_stock_categories', '202612310420_inventory_repeating_order', '202612310410_identity_custom_roles', '202612310400_inventory_supplier_price_list', '202612310390_inventory_supplier_ledger', '202612310370_inventory_purchase_demand_return', '202612310360_menu_price_group_addons', '202612310340_pos_customer_delivery', '202612310320_menu_price_groups', '202612310300_inventory_purchase_bill', '202612310270_menu_import_kinds', '202612310250_menu_bulk_edit', '202612310230_pos_expenses_handover', '202612310200_inventory_expiry_label', '202612310160_menu_change_undo', '202612310150_pos_bank_methods', '202612310140_inventory_production', '202612310110_menu_food_timing', '202612310100_pos_counter_discount_approval', '202612310090_inventory_recipe_tools', '202612310070_inventory_wastage', '202612310060_deal_cancel_addons', '202612310050_addon_group_rules', '202612310040_inventory_prices_levels', '202612310020_inventory_batch_recipes', '202612310010_deal_option_extra', '202612300020_pos_market_delivery_unpaid_send', '202612300010_pos_rider_delivered', '202612290010_inventory_recipe_line_order_types', '202612280010_menu_variants', '202612270010_pos_order_drafts', '202612260010_pos_remarks', '202612250010_pos_waiter_covers', '202612240010_pos_order_types_reference',
        '202612230010_pos_customer_address_book', '202612220010_remove_purchaser', POS6]);
      await runAuthoritativeMigrateDownTo(connectionString, schema, POS6);
      const full = await fingerprint(admin, schema);
      const up = await lists();
      // D-4: POS-6 Down / Up leaves every POS-5 value of the shared lists as it was.
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await lists()).toEqual(up);
      await runAuthoritativeMigrate(connectionString, schema, '1');
      expect(await fingerprint(admin, schema)).toEqual(full);
      for (const value of ['RECIPE_CHANGE', 'PURCHASE_ORDER', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT', 'POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']) {
        expect([up.outbox, up.notification, up.action].every(d => d.includes(`'${value}'`))).toBe(true);
      }
      expect(['PURCHASER_PO', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT', 'PURCHASER_MATCH', 'KDS_SPARE'].every(v => up.dataChange.includes(`'${v}'`))).toBe(true);
      expect(up.role).toContain(`'PURCHASER'`);

      // Down (the helper keeps this a Down of POS-5 itself even if a later slice lands on top).
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
      await runAuthoritativeMigrateDown(connectionString, schema);
      const down = await lists();
      for (const d of [down.outbox, down.notification, down.action]) {
        for (const kept of ['RECIPE_CHANGE', 'PURCHASE_ORDER', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT', 'POS_CREDIT_REQUEST', 'POS_RIDER_HANDOVER']) expect(d).toContain(`'${kept}'`);
        for (const gone of ['POS_APPROVAL_REQUEST', 'POS_BUSINESS_DAY', 'POS_RIDER_WRITEOFF', 'POS_REFUND']) expect(d).not.toContain(`'${gone}'`);
      }
      expect(down.dataChange).toContain(`'PURCHASER_PO'`);
      expect(down.dataChange).toContain(`'PURCHASER_PURCHASE'`);
      expect(down.dataChange).toContain(`'PURCHASER_ACCOUNT'`);
      expect(down.dataChange).toContain(`'PURCHASER_MATCH'`);
      expect(down.dataChange).not.toContain(`'KDS_SPARE'`);
      expect(down.role).toBe(up.role);
      expect((await admin.query(`SELECT to_regclass('pos_discount') AS t`)).rows[0].t).toBeNull();
      expect(Number((await admin.query(`SELECT count(*) AS n FROM role_permission WHERE permission_code LIKE ANY (ARRAY['pos.discount.%', 'pos.cancel.%',
        'pos.refund.%', 'pos.report.view', 'pos.rider.writeoff', 'pos.writeoff.alert'])`)).rows[0].n)).toBe(0);
      expect(Number((await admin.query(`SELECT count(*) AS n FROM role_permission WHERE role = 'PURCHASER'`)).rows[0].n)).toBe(6);
      const withoutPos5 = await fingerprint(admin, schema);

      // Counted Ups re-apply POS-5 and POS-6 only; the Purchaser removal stays rolled back.
      await runAuthoritativeMigrate(connectionString, schema, '2');
      expect(await fingerprint(admin, schema)).toEqual(full);
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await fingerprint(admin, schema)).toEqual(withoutPos5);
      await runAuthoritativeMigrate(connectionString, schema, '2');
      expect(await fingerprint(admin, schema)).toEqual(full);
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 300_000);
});
