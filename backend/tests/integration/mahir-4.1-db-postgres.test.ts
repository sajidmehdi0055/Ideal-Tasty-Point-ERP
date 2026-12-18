import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { insertOwnerOnOldSchema } from './helpers/old-schema-owner.js';

/**
 * Mahir parity slice 4.1, the database (docs/engineering/mahir-4.1-prices-levels-contract.md 4, 8 "Done when", 9 "DB"):
 * the upgrade from main's head (202612270010) over receipts, standalone purchase records, negative and zero stock and
 * opening-only items (START rows by the D-4 rule), re-run no-op, Down without 4.1 data and its refusal with each kind
 * of 4.1 data; then the table rules and the runtime role's grants.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const KG = 'a0000000-0000-4000-8000-000000000001';
const TIN = 'a0000000-0000-4000-8000-000000000009';
const GENERIC = 'b0000000-0000-4000-8000-000000000001';
/** Main's head (202612270010_pos_order_drafts): the number of migrations before 4.1 (the CLI's `up N` is a count). */
const MAIN_HEAD = String(readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < '202612310040').length);

describe('upgrade from main\'s head, START rows, re-run, Down (real PostgreSQL)', () => {
  const schema = `mahir41up_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const role = `mahir41up_app_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const ids = { store: randomUUID(), supplier: randomUUID(), i1: randomUUID(), i2: randomUUID(), i3: randomUUID(), i4: randomUUID(), i5: randomUUID(),
    p1: randomUUID(), p2: randomUUID(), p3: randomUUID(), p4: randomUUID(), line1: randomUUID(), pr1: randomUUID() };
  const q = (sql: string, params: unknown[] = []) => admin.query(sql, params);
  const n = async (sql: string, params: unknown[] = []) => Number((await q(sql, params)).rows[0].n);

  async function tx(work: (client: PoolClient) => Promise<void>, replica = false) {
    const client = await admin.connect();
    try {
      await client.query('BEGIN');
      if (replica) await client.query('SET LOCAL session_replication_role = replica');
      await work(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  const startRows = async () => (await q(
    `SELECT h.item_id::text, h.avg_after::text, h.stock_before::text, h.purchase_record_id::text, c.avg_cost::text AS current
     FROM item_cost_history h JOIN item_cost c ON c.last_history_id = h.id WHERE h.source = 'START' ORDER BY h.item_id`)).rows;
  // Later slices (e.g. Mahir 3.3) are rolled back first so each Down targets 4.1 itself.
  const downTo41 = () => runAuthoritativeMigrateDownTo(connectionString, schema, '202612310040_inventory_prices_levels');
  const downRefused = async (pattern: RegExp) => {
    await downTo41();
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(pattern);
    expect(await n(`SELECT count(*) AS n FROM pgmigrations WHERE name = '202612310040_inventory_prices_levels'`)).toBe(1);
  };

  beforeAll(async () => {
    await q(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, MAIN_HEAD);
    await tx(async c => {
      await c.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-a', 'Store', 'STORE')`, [ids.store]);
      await c.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, 'Supplier', 'CREDIT')`, [ids.supplier]);
      for (const [i, item] of [ids.i1, ids.i2, ids.i3, ids.i4, ids.i5].entries()) {
        await c.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, 'branch-a', $2, 'RAW_MATERIAL', $3, 'Generic')`,
          [item, `Item ${i + 1}`, KG]);
      }
      const pack = (id: string, item: string, factor: string) => c.query(
        `INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor) VALUES ($1, $2, $3, $4, $5)`, [id, item, GENERIC, TIN, factor]);
      await pack(ids.p1, ids.i1, '10');
      await pack(ids.p2, ids.i2, '4');
      await pack(ids.p3, ids.i3, '3');
      await pack(ids.p4, ids.i4, '2');
      // I1: a receipt line (factor 10 snapshot), then the pack factor changed to 20: START keeps 500 / 10.
      const receipt = randomUUID();
      const movement = randomUUID();
      await c.query(`INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES ($1, $2, $3, current_date)`, [receipt, ids.supplier, ids.store]);
      await c.query(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
        VALUES ($1, $2, $3, $4, $5, 1, 500, current_date)`, [ids.pr1, ids.supplier, ids.i1, GENERIC, ids.p1]);
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 10)`, [movement, ids.i1, ids.store]);
      await c.query(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor,
        base_quantity, rate, purchase_record_id, stock_movement_id) VALUES ($1, $2, 1, $3, $4, $5, 1, 10, 10, 500, $6, $7)`,
      [ids.line1, receipt, ids.i1, GENERIC, ids.p1, ids.pr1, movement]);
      await c.query(`UPDATE pack_variant SET conversion_factor = 20 WHERE id = $1`, [ids.p1]);
      // I1: 4 kg sent to a kitchen, not yet received (in transit): the store has 6, the branch still owns 10.
      const kitchen = randomUUID();
      const transfer = randomUUID();
      const out = randomUUID();
      await c.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-a', 'Kitchen', 'KITCHEN')`, [kitchen]);
      await c.query(`INSERT INTO stock_transfer (id, from_location_id, to_location_id) VALUES ($1, $2, $3)`, [transfer, ids.store, kitchen]);
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'TRANSFER_OUT', -4)`, [out, ids.i1, ids.store]);
      await c.query(`INSERT INTO stock_transfer_line (id, stock_transfer_id, line_no, item_id, sent_quantity, out_movement_id) VALUES ($1, $2, 1, $3, 4, $4)`,
        [randomUUID(), transfer, ids.i1, out]);
      // I2: standalone records only; latest by purchase_date, then created_at: 160 / 4 = 40.
      const record = (item: string, pack: string, rate: string, date: string) => c.query(
        `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
         VALUES ($1, $2, $3, $4, $5, 1, $6, $7::date)`, [randomUUID(), ids.supplier, item, GENERIC, pack, rate, date]);
      await record(ids.i2, ids.p2, '120', '2026-12-10');
      await record(ids.i2, ids.p2, '200', '2026-12-09');
      await record(ids.i2, ids.p2, '160', '2026-12-10');
      // I3: a purchase record (90 / 3 = 30) and opening stock 5; I4: a record (50 / 2 = 25), no stock; I5: opening only.
      await record(ids.i3, ids.p3, '90', '2026-12-08');
      await record(ids.i4, ids.p4, '50', '2026-12-08');
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'OPENING', 5)`, [randomUUID(), ids.i3, ids.store]);
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'OPENING', 7)`, [randomUUID(), ids.i5, ids.store]);
    });
    // I3 below zero (as a sale or a transfer would leave it): written past the ledger checks, disposable schema only.
    await tx(async c => {
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, 'ADJUSTMENT', -8, 'Test')`,
        [randomUUID(), ids.i3, ids.store]);
    }, true);
  }, 120_000);
  afterAll(async () => {
    await q(`DROP SCHEMA ${schema} CASCADE`);
    await q(`DROP OWNED BY ${role}`).catch(() => undefined);
    await q(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('applies over existing data: START rows by the D-4 rule, current rows match; re-run is a no-op; grants apply', async () => {
    await runAuthoritativeMigrate(connectionString, schema);
    const expected = [
      [ids.i1, '50.000000', '10.000000', ids.pr1], // 6 in the store + 4 in transit
      [ids.i2, '40.000000', '0.000000', null],
      [ids.i3, '30.000000', '-3.000000', null],
      [ids.i4, '25.000000', '0.000000', null],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const rows = await startRows();
    expect(rows.map(r => [r.item_id, r.avg_after, r.stock_before, r.item_id === ids.i1 ? r.purchase_record_id : null])).toEqual(expected);
    expect(rows.every(r => r.current === r.avg_after && r.purchase_record_id !== null)).toBe(true);
    expect(await n(`SELECT count(*) AS n FROM item_cost WHERE item_id = $1`, [ids.i5])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM item_master WHERE category_id IS NOT NULL OR default_price IS NOT NULL OR alert_qty IS NOT NULL`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM role_permission WHERE role = 'MANAGER' AND permission_code IN ('item.cost.view', 'stock.level.alert')`)).toBe(2);
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await startRows()).toEqual(rows);
    await q(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
  }, 120_000);

  it('Down works without 4.1 data (START rows are derived) and Up gives the same averages', async () => {
    const before = (await startRows()).map(r => [r.item_id, r.avg_after, r.stock_before]);
    await downTo41();
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await n(`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'item_c%'`, [schema])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'item_master'
      AND column_name IN ('category_id', 'default_price', 'alert_qty', 'reorder_qty', 'max_qty')`, [schema])).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM role_permission WHERE permission_code IN ('item.cost.view', 'stock.level.alert')`)).toBe(0);
    await runAuthoritativeMigrate(connectionString, schema);
    await applyRuntimeGrants(admin, role, schema);
    expect((await startRows()).map(r => [r.item_id, r.avg_after, r.stock_before])).toEqual(before);
  }, 120_000);

  it('Down refuses (and changes nothing) with each kind of 4.1 data', async () => {
    const category = randomUUID();
    await q(`INSERT INTO item_category (id, branch_id, name) VALUES ($1, 'branch-a', 'Dairy')`, [category]);
    await downRefused(/item categories exist/);
    await tx(c => c.query('DELETE FROM item_category WHERE id = $1', [category]).then(() => undefined), true);

    await q(`UPDATE item_master SET reorder_qty = 3 WHERE id = $1`, [ids.i5]);
    await downRefused(/category, default price or stock level/);
    await q(`UPDATE item_master SET reorder_qty = NULL WHERE id = $1`, [ids.i5]);

    const history = randomUUID();
    await q(`INSERT INTO item_cost_history (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id, avg_after)
      VALUES ($1, 'branch-a', $2, 'RECEIPT', $3, $4, 55)`, [history, ids.i1, ids.line1, ids.pr1]);
    await downRefused(/written by receipts/);
    await tx(c => c.query('DELETE FROM item_cost_history WHERE id = $1', [history]).then(() => undefined), true);

    const { id: owner } = await insertOwnerOnOldSchema(admin, 'branch-a', 'down-owner-password-1');
    await q(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'stock.level.alert', 'GRANT', $1)`, [owner]);
    await downRefused(/per-user overrides of 4.1 permissions/);
    await q('DELETE FROM user_permission_override WHERE user_id = $1', [owner]);

    await q(`INSERT INTO outbox_event (id, event_type, home_node, branch_id, entity_type, entity_id, location_id, facts, dedupe_key, actor_id, entity_seq)
      VALUES ($1, 'stock.below_alert', 'main', 'branch-a', 'STOCK_POSITION', $2, $3, '{}'::jsonb, $4, NULL, nextval('outbox_entity_seq'))`,
    [randomUUID(), ids.i1, ids.store, `low:${ids.i1}:1`]);
    await downRefused(/stock-low notifications exist/);
    await tx(c => c.query(`DELETE FROM outbox_event WHERE event_type = 'stock.below_alert'`).then(() => undefined), true);

    await downTo41();
    await runAuthoritativeMigrateDown(connectionString, schema);
    await runAuthoritativeMigrate(connectionString, schema);
  }, 180_000);
});

describe('4.1 table rules and runtime grants (real PostgreSQL)', () => {
  const h = createHarness('mahir41db');
  let itemA = '';
  let itemB = '';
  let line = '';
  let record = '';
  const asRuntime = (sql: string, params: unknown[] = []) => h.runtime.query(sql, params);
  const asOwner = (sql: string, params: unknown[] = []) => h.admin.query(sql, params);

  beforeAll(async () => {
    await h.setUp();
    const item = async (branch: string) => {
      const id = randomUUID();
      await asOwner(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, 'Milk', 'RAW_MATERIAL', $3, 'G')`,
        [id, branch, KG]);
      return id;
    };
    itemA = await item('branch-main');
    itemB = await item('branch-b');
    const supplier = (await h.ok('Owner', 'POST', '/api/inventory/suppliers', { name: 'Rules supplier', type: 'CASH' })).json().id;
    const store = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: 'Rules store', location_type: 'STORE' })).json().id;
    const pack = (await h.ok('Owner', 'POST', '/api/inventory/pack-variants', { item_id: itemA, brand_id: GENERIC, pack_uom_id: TIN, conversion_factor: '2' })).json().id;
    const receipt = (await h.ok('Owner', 'POST', '/api/inventory/receipts', { supplier_id: supplier, location_id: store,
      receipt_date: (await asOwner(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d,
      lines: [{ item_id: itemA, brand_id: GENERIC, pack_variant_id: pack, pack_quantity: '1', rate: '10' }] })).json();
    line = receipt.lines[0].id;
    record = receipt.lines[0].purchase_record_id;
  }, 120_000);
  afterAll(async () => { await h.tearDown(); });

  it('category names: 1–60 characters, trimmed, no control characters; unique per branch in any case; other branch free; never deleted', async () => {
    for (const bad of ['', ' Dairy', 'Dairy ', 'x'.repeat(61), 'Da\u0007iry']) {
      await expect(asRuntime(`INSERT INTO item_category (id, branch_id, name) VALUES ($1, 'branch-main', $2)`, [randomUUID(), bad])).rejects.toThrow(/check/);
    }
    const dairy = randomUUID();
    await asRuntime(`INSERT INTO item_category (id, branch_id, name) VALUES ($1, 'branch-main', 'Dairy')`, [dairy]);
    await expect(asRuntime(`INSERT INTO item_category (id, branch_id, name) VALUES ($1, 'branch-main', 'DAIRY')`, [randomUUID()])).rejects.toThrow(/item_category_name_unique/);
    await asRuntime(`INSERT INTO item_category (id, branch_id, name) VALUES ($1, 'branch-b', 'dairy')`, [randomUUID()]);
    await expect(asRuntime('DELETE FROM item_category WHERE id = $1', [dairy])).rejects.toThrow(/permission denied/);
    await expect(asOwner('DELETE FROM item_category WHERE id = $1', [dairy])).rejects.toThrow(/immutable/);
    await expect(asRuntime(`UPDATE item_category SET branch_id = 'branch-b' WHERE id = $1`, [dairy])).rejects.toThrow(/permission denied/);
    await expect(asOwner(`UPDATE item_category SET branch_id = 'branch-b' WHERE id = $1`, [dairy])).rejects.toThrow(/immutable/);
    // An item of another branch cannot take this category (composite FK).
    await expect(asRuntime('UPDATE item_master SET category_id = $1 WHERE id = $2', [dairy, itemB])).rejects.toThrow(/item_master_category_same_branch/);
    await asRuntime('UPDATE item_master SET category_id = $1 WHERE id = $2', [dairy, itemA]);
  });

  it('levels: not negative, max not below reorder or alert; the default price above 0', async () => {
    await expect(asRuntime('UPDATE item_master SET alert_qty = -1 WHERE id = $1', [itemA])).rejects.toThrow(/item_master_alert_qty_check/);
    await expect(asRuntime('UPDATE item_master SET reorder_qty = 10, max_qty = 5 WHERE id = $1', [itemA])).rejects.toThrow(/item_master_levels_order/);
    await expect(asRuntime('UPDATE item_master SET alert_qty = 10, max_qty = 9 WHERE id = $1', [itemA])).rejects.toThrow(/item_master_levels_order/);
    await expect(asRuntime('UPDATE item_master SET default_price = 0 WHERE id = $1', [itemA])).rejects.toThrow(/item_master_default_price_positive/);
    await asRuntime('UPDATE item_master SET alert_qty = 0, reorder_qty = 10, max_qty = 10, default_price = 1 WHERE id = $1', [itemA]);
  });

  it('cost rows: current needs its matching history row; history is immutable; RECEIPT needs its line, START a purchase record', async () => {
    const current = (await asOwner('SELECT last_history_id FROM item_cost WHERE item_id = $1', [itemA])).rows[0].last_history_id as string;
    await expect(asRuntime('UPDATE item_cost SET avg_cost = 99 WHERE item_id = $1', [itemA])).rejects.toThrow(/must match its latest history row/);
    await expect(asRuntime(`INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, 'branch-b', 5, $2)`, [itemB, current]))
      .rejects.toThrow(/must match its latest history row|duplicate key/);
    await expect(asRuntime(`UPDATE item_cost SET branch_id = 'branch-b' WHERE item_id = $1`, [itemA])).rejects.toThrow(/permission denied/);
    await expect(asOwner(`UPDATE item_cost SET branch_id = 'branch-b' WHERE item_id = $1`, [itemA])).rejects.toThrow(/immutable|foreign key/);
    await expect(asRuntime('DELETE FROM item_cost WHERE item_id = $1', [itemA])).rejects.toThrow(/permission denied/);
    await expect(asOwner('DELETE FROM item_cost WHERE item_id = $1', [itemA])).rejects.toThrow(/immutable/);
    await expect(asOwner('UPDATE item_cost_history SET avg_after = 1 WHERE id = $1', [current])).rejects.toThrow(/immutable/);
    await expect(asOwner('DELETE FROM item_cost_history WHERE id = $1', [current])).rejects.toThrow(/immutable/);
    await expect(asOwner('TRUNCATE item_cost_history CASCADE')).rejects.toThrow(/immutable/);
    await expect(asRuntime(`INSERT INTO item_cost_history (id, branch_id, item_id, source, avg_after) VALUES ($1, 'branch-main', $2, 'RECEIPT', 1)`,
      [randomUUID(), itemA])).rejects.toThrow(/item_cost_history_receipt_line|must match its receipt line/);
    await expect(asRuntime(`INSERT INTO item_cost_history (id, branch_id, item_id, source, avg_after) VALUES ($1, 'branch-main', $2, 'START', 1)`,
      [randomUUID(), itemA])).rejects.toThrow(/item_cost_history_start_record/);
    // A RECEIPT row of another item than its line, or a second row of the same line.
    await expect(asRuntime(`INSERT INTO item_cost_history (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id, avg_after)
      VALUES ($1, 'branch-b', $2, 'RECEIPT', $3, $4, 1)`, [randomUUID(), itemB, line, record])).rejects.toThrow(/must match its receipt line/);
    await expect(asRuntime(`INSERT INTO item_cost_history (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id, avg_after)
      VALUES ($1, 'branch-main', $2, 'RECEIPT', $3, $4, 1)`, [randomUUID(), itemA, line, record])).rejects.toThrow(/duplicate key/);
    // A history row of another branch for the item (composite FK).
    await expect(asRuntime(`INSERT INTO item_cost_history (id, branch_id, item_id, source, purchase_record_id, avg_after) VALUES ($1, 'branch-b', $2, 'START', $3, 1)`,
      [randomUUID(), itemA, record])).rejects.toThrow(/item_cost_history_item/);
  });

  it('stock-alert state: branch fixed, never deleted', async () => {
    await asRuntime(`INSERT INTO item_stock_alert (item_id, branch_id, below_alert) VALUES ($1, 'branch-b', false)`, [itemB]);
    await expect(asRuntime(`UPDATE item_stock_alert SET branch_id = 'branch-main' WHERE item_id = $1`, [itemB])).rejects.toThrow(/permission denied/);
    await expect(asOwner(`UPDATE item_stock_alert SET item_id = $2 WHERE item_id = $1`, [itemB, itemA])).rejects.toThrow(/immutable/);
    await expect(asRuntime('DELETE FROM item_stock_alert WHERE item_id = $1', [itemB])).rejects.toThrow(/permission denied/);
    await expect(asOwner('DELETE FROM item_stock_alert WHERE item_id = $1', [itemB])).rejects.toThrow(/immutable/);
    await asRuntime('UPDATE item_stock_alert SET below_alert = true, changed_at = clock_timestamp() WHERE item_id = $1', [itemB]);
  });
});
