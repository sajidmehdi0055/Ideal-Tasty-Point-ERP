import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 4.3, the database (docs/engineering/mahir-4.3-purchase-demand-return-contract.md 4, 8 "Done
 * when", 9 "DB"): the upgrade from main's head with existing receipts, bills and cost rows (nothing rewritten), re-run
 * no-op, Down without 4.3 data and its refusal with it; then the table rules: counter kinds, demand lines only with
 * their demand, links and rejections, return limits, movement shape, the below-zero backstop, the Owner / Manager
 * rule, deferred sums, immutability and the runtime role's grants.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310370_inventory_purchase_demand_return';
const KG = 'a0000000-0000-4000-8000-000000000001';
const TIN = 'a0000000-0000-4000-8000-000000000009';
const GENERIC = 'b0000000-0000-4000-8000-000000000001';
/** Main's head: the number of migrations before 4.3 (the CLI's `up N` is a count). */
const MAIN_HEAD = String(readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < MIGRATION).length);
const BEFORE = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < MIGRATION).sort().at(-1)!.replace(/\.sql$/, '');

async function inTx(pool: Pool, work: (client: PoolClient) => Promise<void>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await work(client);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

describe('upgrade from main\'s head with receipts, bills and cost rows; re-run; Down (real PostgreSQL)', () => {
  const schema = `mahir43up_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const ids = { store: randomUUID(), supplier: randomUUID(), item: randomUUID(), pack: randomUUID(), receipt: randomUUID(), line: randomUUID(),
    pr: randomUUID(), mv: randomUUID(), bill: randomUUID(), user: randomUUID() };
  const latest = async () => (await admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
  const snapshot = async () => {
    const rows: Record<string, unknown> = {};
    for (const table of ['goods_receipt', 'goods_receipt_line', 'purchase_bill', 'purchase_bill_line', 'item_cost', 'stock_movement', 'inventory_doc_counter']) {
      rows[table] = (await admin.query(`SELECT * FROM ${table} ORDER BY 1`)).rows;
    }
    rows.item_cost_history = (await admin.query(`SELECT id, source, goods_receipt_line_id, quantity, line_value, avg_after FROM item_cost_history ORDER BY 1`)).rows;
    return rows;
  };
  let before: Record<string, unknown> = {};

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, MAIN_HEAD);
    expect(await latest()).toBe(BEFORE);
    await inTx(admin, async c => {
      await c.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-a', 'Store', 'STORE')`, [ids.store]);
      await c.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, 'Supplier', 'CREDIT')`, [ids.supplier]);
      await c.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, 'branch-a', 'Oil', 'RAW_MATERIAL', $2, 'Generic')`,
        [ids.item, KG]);
      await c.query(`INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor) VALUES ($1, $2, $3, $4, 10)`, [ids.pack, ids.item, GENERIC, TIN]);
      await c.query(`INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES ($1, $2, $3, current_date - 1)`, [ids.receipt, ids.supplier, ids.store]);
      await c.query(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
        VALUES ($1, $2, $3, $4, $5, 2, 500, current_date - 1)`, [ids.pr, ids.supplier, ids.item, GENERIC, ids.pack]);
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 20)`, [ids.mv, ids.item, ids.store]);
      await c.query(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor,
        base_quantity, rate, purchase_record_id, stock_movement_id) VALUES ($1, $2, 1, $3, $4, $5, 2, 10, 20, 500, $6, $7)`,
      [ids.line, ids.receipt, ids.item, GENERIC, ids.pack, ids.pr, ids.mv]);
      await c.query(`INSERT INTO inventory_doc_counter (branch_id, doc_kind, last_number) VALUES ('branch-a', 'PURCHASE_BILL', 1)`);
      await c.query(`INSERT INTO purchase_bill (id, branch_id, goods_receipt_id, supplier_id, receipt_date, bill_number, items_amount, discount_type,
        discount_value, discount_amount, tax_amount, other_charges, bill_total, amount_paid, created_by)
        VALUES ($1, 'branch-a', $2, $3, current_date - 1, 1, 1000, 'AMOUNT', 0, 0, 50, 0, 1050, 0, 'test')`, [ids.bill, ids.receipt, ids.supplier]);
      await c.query(`INSERT INTO purchase_bill_line (goods_receipt_line_id, purchase_bill_id, branch_id, line_amount, discount_share, tax_share, charges_share,
        landed_amount) VALUES ($1, $2, 'branch-a', 1000, 0, 50, 0, 1000)`, [ids.line, ids.bill]);
      const history = randomUUID();
      await c.query(`INSERT INTO item_cost_history (id, branch_id, item_id, source, goods_receipt_line_id, purchase_record_id, stock_before, avg_before, quantity,
        line_value, avg_after, actor_id) VALUES ($1, 'branch-a', $2, 'RECEIPT', $3, $4, 0, NULL, 20, 1000, 50, 'test')`, [history, ids.item, ids.line, ids.pr]);
      await c.query(`INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, 'branch-a', 50, $2)`, [ids.item, history]);
      await c.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
        VALUES ($1, 'owner43', 'Owner', 'OWNER', 'branch-a', $2, false)`, [ids.user, await hashPassword('owner-password-43')]);
    });
    before = await snapshot();
  }, 180_000);
  afterAll(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('fresh upgrade: nothing existing rewritten; the seeds; re-run is a no-op', async () => {
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    expect(await snapshot()).toEqual(before);
    expect((await admin.query(`SELECT purchase_return_line_id FROM item_cost_history`)).rows).toEqual([{ purchase_return_line_id: null }]);
    const seeds = (await admin.query(`SELECT role, permission_code FROM role_permission WHERE permission_code LIKE 'purchase.%' AND permission_code <> 'purchase.view'
      AND permission_code <> 'purchase.record' ORDER BY 1, 2`)).rows;
    expect(seeds).toEqual([{ role: 'MANAGER', permission_code: 'purchase.demand.create' }, { role: 'MANAGER', permission_code: 'purchase.demand.view' },
      { role: 'MANAGER', permission_code: 'purchase.return' }, { role: 'STORE_KEEPER', permission_code: 'purchase.demand.create' },
      { role: 'STORE_KEEPER', permission_code: 'purchase.demand.view' }]);
    const rerun = await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(rerun.stdout).toMatch(/No migrations to run/);
  });

  it('Down works without 4.3 data (the old checks back), and refuses (nothing changed) with a DM number, an override or a demand', async () => {
    // Later slices may sit on top: step back to 4.3 first, then Down 4.3 itself.
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await latest()).toBe(BEFORE);
    expect(await snapshot()).toEqual(before);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'purchase_demand%'`, [schema])).rows[0].n)).toBe(0);
    expect((await admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'inventory_doc_counter_doc_kind_check' AND connamespace = $1::regnamespace`, [schema])).rows[0].d)
      .toBe(`CHECK ((doc_kind = 'PURCHASE_BILL'::text))`);
    expect((await admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'stock_movement_check' AND connamespace = $1::regnamespace`, [schema])).rows[0].d)
      .not.toMatch(/PURCHASE_RETURN/);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM role_permission WHERE permission_code IN ('purchase.return', 'purchase.demand.view')`)).rows[0].n)).toBe(0);
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    await admin.query(`INSERT INTO inventory_doc_counter (branch_id, doc_kind, last_number) VALUES ('branch-a', 'PURCHASE_DEMAND', 1)`);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 4\.3 refused/);
    expect(await latest()).toBe(MIGRATION);
    await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'purchase.return', 'DENY', $1)`, [ids.user]);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 4\.3 refused/);
    await inTx(admin, async c => {
      const d = randomUUID();
      await c.query(`INSERT INTO purchase_demand (id, branch_id, demand_number, location_id, created_by, request_key, request_hash)
        VALUES ($1, 'branch-a', 1, $2, $3, 'k1', $4)`, [d, ids.store, ids.user, 'a'.repeat(64)]);
      await c.query(`INSERT INTO purchase_demand_line (id, purchase_demand_id, branch_id, line_no, item_id, quantity, conversion_factor, quantity_base)
        VALUES ($1, $2, 'branch-a', 1, $3, 5, 1, 5)`, [randomUUID(), d, ids.item]);
    });
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 4\.3 refused/);
    expect(Number((await admin.query(`SELECT count(*) AS n FROM purchase_demand`)).rows[0].n)).toBe(1);
  }, 120_000);
});

describe('table rules, deferred checks, immutability and grants (real PostgreSQL)', () => {
  const h = createHarness('mahir43db');
  type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  let receipt: Json = {};
  let other: Json = {};
  let supplier = '';
  let store = '';
  let kitchen = '';
  let today = '';
  let itemB = '';
  const post = async (url: string, body: unknown, who = 'Owner', headers: Record<string, string> = {}) => (await h.ok(who, 'POST', url, body, 201, headers)).json();

  /** Runs `work` in an admin transaction (rolled back unless `commit`) and returns the error message (null when none). */
  const failure = async (work: (c: PoolClient) => Promise<unknown>, commit = false) => {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      if (commit) await client.query('COMMIT');
      else await client.query('ROLLBACK');
      return null;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return (error as Error).message;
    } finally {
      client.release();
    }
  };

  /** A raw return of `packs` of the receipt's line 1 with its movement (and cost row when `cost`); overrides per row. */
  const rawReturn = async (c: PoolClient, packs: string, o: { header?: Json; line?: Json; movement?: Json; cost?: boolean; who?: string } = {}) => {
    const l = receipt.lines[0];
    const base = (await c.query(`SELECT round($1::numeric * $2::numeric, 6)::text AS b`, [packs, l.conversion_factor])).rows[0].b as string;
    const mv = { id: randomUUID(), item_id: l.item_id, location_id: store, movement_type: 'PURCHASE_RETURN', quantity_delta: `-${base}`, ...o.movement };
    await c.query(`INSERT INTO stock_movement (${Object.keys(mv).join(', ')}) VALUES (${Object.keys(mv).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(mv));
    const hd = { id: randomUUID(), branch_id: 'branch-main', return_number: 900_000 + Math.floor(Math.random() * 99_999), goods_receipt_id: receipt.id,
      purchase_bill_id: receipt.bill.id, supplier_id: supplier, location_id: store, goods_amount: '1.00', discount_amount: '0', tax_amount: '0',
      return_value: '1.00', created_by: h.users[o.who ?? 'Owner']!.id, request_key: `k${randomUUID().slice(0, 8)}`, request_hash: 'a'.repeat(64), ...o.header };
    await c.query(`INSERT INTO purchase_return (${Object.keys(hd).join(', ')}) VALUES (${Object.keys(hd).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(hd));
    const ln = { id: randomUUID(), purchase_return_id: hd.id, branch_id: 'branch-main', line_no: 1, goods_receipt_line_id: l.id, item_id: l.item_id,
      pack_quantity: packs, goods_amount: '1.00', discount_amount: '0', tax_amount: '0', return_value: '1.00', cost_value: '1', reason: 'x',
      stock_movement_id: mv.id, ...o.line };
    await c.query(`INSERT INTO purchase_return_line (${Object.keys(ln).join(', ')}) VALUES (${Object.keys(ln).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(ln));
    if (o.cost) {
      await c.query(`INSERT INTO item_cost_history (id, branch_id, item_id, source, purchase_return_line_id, stock_before, avg_before, quantity, line_value, avg_after)
        VALUES ($1, 'branch-main', $2, 'PURCHASE_RETURN', $3, 10, 100, $4, $5, 100)`, [randomUUID(), l.item_id, ln.id, `-${base}`, `-${ln.cost_value}`]);
    }
    return { header: hd.id, line: ln.id, movement: mv.id };
  };
  /** A raw demand of one line in `c`; returns its ids. */
  const rawDemand = async (c: PoolClient, extra: Json = {}, line: Json = {}) => {
    const d = { id: randomUUID(), branch_id: 'branch-main', demand_number: 900_000 + Math.floor(Math.random() * 99_999), location_id: store,
      created_by: h.users.Owner!.id, request_key: `k${randomUUID().slice(0, 8)}`, request_hash: 'a'.repeat(64), ...extra };
    await c.query(`INSERT INTO purchase_demand (${Object.keys(d).join(', ')}) VALUES (${Object.keys(d).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(d));
    const l = { id: randomUUID(), purchase_demand_id: d.id, branch_id: 'branch-main', line_no: 1, item_id: receipt.lines[0].item_id, quantity: '5',
      conversion_factor: '1', quantity_base: '5', ...line };
    await c.query(`INSERT INTO purchase_demand_line (${Object.keys(l).join(', ')}) VALUES (${Object.keys(l).map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(l));
    return { demand: d.id, line: l.id };
  };

  beforeAll(async () => {
    await h.setUp();
    await h.addUser('Keeper', 'STORE_KEEPER');
    supplier = (await post('/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
    store = (await post('/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
    kitchen = (await post('/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).id;
    today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const item = await post('/api/inventory/items', { item_name: uniq('Flour'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const brand = await post('/api/inventory/brands', { name: uniq('Brand') });
    const pack = await post('/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
    const zero = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };
    const body = { supplier_id: supplier, location_id: store, receipt_date: today, lines: [{ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id,
      pack_quantity: '10', rate: '100' }], bill: zero };
    receipt = await post('/api/inventory/receipts', body);
    other = await post('/api/inventory/receipts', body);
    itemB = (await post('/api/inventory/items', { item_name: uniq('Salt'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' })).id;
  }, 120_000);
  afterAll(async () => { await h.tearDown(); });

  it('counter kinds; demand rules: lines only with their demand, at least one line, a store location, pack factor and base', async () => {
    expect(await failure(c => c.query(`INSERT INTO inventory_doc_counter (branch_id, doc_kind, last_number) VALUES ('branch-z', 'PURCHASE_DEMAND', 1),
      ('branch-z', 'PURCHASE_RETURN', 1)`))).toBeNull();
    expect(await failure(c => c.query(`INSERT INTO inventory_doc_counter (branch_id, doc_kind, last_number) VALUES ('branch-z', 'OTHER', 1)`))).toMatch(/doc_kind_check/);
    expect(await failure(c => rawDemand(c), true)).toBeNull();
    const saved = (await h.admin.query(`SELECT id, created_role FROM purchase_demand ORDER BY created_at DESC LIMIT 1`)).rows[0];
    expect(saved.created_role).toBe('OWNER');
    expect(await failure(c => c.query(`INSERT INTO purchase_demand_line (id, purchase_demand_id, branch_id, line_no, item_id, quantity, conversion_factor, quantity_base)
      VALUES ($1, $2, 'branch-main', 2, $3, 1, 1, 1)`, [randomUUID(), saved.id, itemB]))).toMatch(/written only with their demand/);
    expect(await failure(async c => {
      await c.query(`INSERT INTO purchase_demand (id, branch_id, demand_number, location_id, created_by, request_key, request_hash)
        VALUES ($1, 'branch-main', 999999999, $2, $3, 'kx', $4)`, [randomUUID(), store, h.users.Owner!.id, 'a'.repeat(64)]);
    }, true)).toMatch(/has no line/);
    expect(await failure(c => rawDemand(c, { location_id: kitchen }))).toMatch(/store location of the branch/);
    expect(await failure(c => rawDemand(c, {}, { quantity_base: '6' }))).toMatch(/purchase_demand_line_base/);
    expect(await failure(c => rawDemand(c, {}, { pack_variant_id: receipt.lines[0].pack_variant_id, brand_id: receipt.lines[0].brand_id, conversion_factor: '2',
      quantity_base: '10' }))).toMatch(/current factor/);
    expect(await failure(c => rawDemand(c, {}, { brand_id: receipt.lines[0].brand_id }))).toMatch(/purchase_demand_line_pack_brand/);
  });

  it('links and rejections: open remainder, item, cancelled demand, branch, PO transaction; rejection stamped = open', async () => {
    const order = (await h.ok('Owner', 'POST', '/api/inventory/purchase-orders', { supplier_id: supplier, order_date: today, lines: [{
      item_id: receipt.lines[0].item_id, brand_id: receipt.lines[0].brand_id, pack_variant_id: receipt.lines[0].pack_variant_id, ordered_quantity: '5' }] })).json();
    const link = (c: PoolClient, lineId: string, extra: Json = {}) => {
      const k = { id: randomUUID(), demand_line_id: lineId, branch_id: 'branch-main', purchase_order_id: order.id, purchase_order_line_id: order.lines[0].id,
        quantity_base: '5', created_by: h.users.Owner!.id, ...extra };
      return c.query(`INSERT INTO purchase_demand_order_link (${Object.keys(k).join(', ')}) VALUES (${Object.keys(k).map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(k));
    };
    let d = { demand: '', line: '' };
    expect(await failure(async c => { d = await rawDemand(c); }, true)).toBeNull();
    // Not in the PO's creating transaction.
    expect(await failure(c => link(c, d.line))).toMatch(/written only with their purchase order/);
    // Another item / other branch (in a PO-creating transaction: the PO header written in the same transaction).
    const withPo = (work: (c: PoolClient) => Promise<unknown>) => failure(async c => {
      await c.query(`UPDATE purchase_order SET updated_at = clock_timestamp() WHERE id = $1`, [order.id]);
      await work(c);
    });
    expect(await withPo(c => link(c, d.line))).toBeNull();
    expect(await withPo(c => link(c, d.line, { branch_id: 'branch-other' }))).toMatch(/must be of the branch/);
    let e = { demand: '', line: '' };
    expect(await failure(async c => { e = await rawDemand(c, {}, { item_id: itemB }); }, true)).toBeNull();
    expect(await withPo(c => link(c, e.line))).toMatch(/DEMAND_LINE_ITEM_MISMATCH/);
    // Rejection: the quantity is stamped (the whole open remainder); then the line is closed for links and rejections.
    expect(await failure(c => c.query(`INSERT INTO purchase_demand_line_rejection (id, demand_line_id, branch_id, reason, rejected_by) VALUES ($1, $2, 'branch-main', 'No', $3)`,
      [randomUUID(), d.line, h.users.Owner!.id]), true)).toBeNull();
    expect((await h.admin.query(`SELECT rejected_quantity_base::text AS q, rejected_role FROM purchase_demand_line_rejection WHERE demand_line_id = $1`, [d.line])).rows)
      .toEqual([{ q: '5.000000', rejected_role: 'OWNER' }]);
    expect(await failure(c => c.query(`INSERT INTO purchase_demand_line_rejection (id, demand_line_id, branch_id, reason, rejected_by) VALUES ($1, $2, 'branch-main', 'No', $3)`,
      [randomUUID(), d.line, h.users.Owner!.id]))).toMatch(/DEMAND_LINE_NOT_OPEN/);
    expect(await withPo(c => link(c, d.line))).toMatch(/DEMAND_LINE_NOT_OPEN/);
    expect(await failure(c => c.query(`INSERT INTO purchase_demand_cancel (purchase_demand_id, branch_id, reason, cancelled_by) VALUES ($1, 'branch-main', 'x', $2)`,
      [d.demand, h.users.Owner!.id]))).toMatch(/DEMAND_NOT_CANCELLABLE/);
    // A cancelled demand refuses links and rejections.
    let f = { demand: '', line: '' };
    expect(await failure(async c => { f = await rawDemand(c); }, true)).toBeNull();
    expect(await failure(c => c.query(`INSERT INTO purchase_demand_cancel (purchase_demand_id, branch_id, reason, cancelled_by) VALUES ($1, 'branch-main', 'x', $2)`,
      [f.demand, h.users.Owner!.id]), true)).toBeNull();
    expect(await withPo(c => link(c, f.line))).toMatch(/DEMAND_CANCELLED/);
    expect(await failure(c => c.query(`INSERT INTO purchase_demand_line_rejection (id, demand_line_id, branch_id, reason, rejected_by) VALUES ($1, $2, 'branch-main', 'No', $3)`,
      [randomUUID(), f.line, h.users.Owner!.id]))).toMatch(/DEMAND_CANCELLED/);
  });

  it('return rules: valid commit; over received; another receipt\'s line; wrong movement; bill of another receipt; Store Keeper; deferred sums and cost row', async () => {
    expect(await failure(c => rawReturn(c, '1', { cost: true }), true)).toBeNull();
    const row = (await h.admin.query(`SELECT created_role, return_date::text AS d, base_quantity::text AS b FROM purchase_return r
      JOIN purchase_return_line l ON l.purchase_return_id = r.id WHERE r.goods_receipt_id = $1`, [receipt.id])).rows[0];
    expect(row).toEqual({ created_role: 'OWNER', d: today, b: '1.000000' });
    expect(await failure(c => rawReturn(c, '9.5'))).toMatch(/PURCHASE_RETURN_OVER_RECEIVED/);
    expect(await failure(c => rawReturn(c, '1', { line: { goods_receipt_line_id: other.lines[0].id } }))).toMatch(/receipt line must be of the return's receipt/);
    expect(await failure(c => rawReturn(c, '1', { movement: { quantity_delta: '-2' } }))).toMatch(/its own PURCHASE_RETURN/);
    expect(await failure(c => rawReturn(c, '1', { movement: { movement_type: 'ADJUSTMENT', reason: 'x' } }))).toMatch(/its own PURCHASE_RETURN/);
    expect(await failure(c => rawReturn(c, '1', { header: { purchase_bill_id: other.bill.id } }))).toMatch(/must be the receipt's bill/);
    expect(await failure(c => rawReturn(c, '1', { header: { location_id: kitchen } }))).toMatch(/must be the receipt's/);
    expect(await failure(c => rawReturn(c, '1', { who: 'Keeper' }))).toMatch(/PURCHASE_RETURN_OWNER_MANAGER_ONLY/);
    expect(await failure(c => rawReturn(c, '1', { line: { goods_amount: '1000.01', return_value: '1000.01' }, header: { goods_amount: '1000.01', return_value: '1000.01' } })))
      .toMatch(/within the bill line/);
    expect(await failure(c => rawReturn(c, '1', { line: { return_value: '2.00' } }))).toMatch(/purchase_return_line_value/);
    expect(await failure(c => rawReturn(c, '1', { header: { goods_amount: '2.00', return_value: '2.00' }, cost: true }), true)).toMatch(/add up to its amounts/);
    expect(await failure(c => rawReturn(c, '1'), true)).toMatch(/item cost row/);
    // The cost row must match its return line.
    expect(await failure(async c => {
      const r = await rawReturn(c, '1');
      await c.query(`INSERT INTO item_cost_history (id, branch_id, item_id, source, purchase_return_line_id, stock_before, avg_before, quantity, line_value, avg_after)
        VALUES ($1, 'branch-main', $2, 'PURCHASE_RETURN', $3, 10, 100, -2, -1, 100)`, [randomUUID(), receipt.lines[0].item_id, r.line]);
    })).toMatch(/must match its return line/);
    // A PURCHASE_RETURN movement without a line fails at commit.
    expect(await failure(c => c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'PURCHASE_RETURN', -1)`,
      [randomUUID(), receipt.lines[0].item_id, store]), true)).toMatch(/not linked to a purchase return line/);
  });

  it('below zero: the ledger trigger refuses a PURCHASE_RETURN under zero (backstop, D-9)', async () => {
    const balance = (await h.admin.query(`SELECT sum(quantity_delta)::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2`,
      [receipt.lines[0].item_id, store])).rows[0].b as string;
    expect(Number(balance)).toBeGreaterThan(0);
    expect(await failure(c => c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'PURCHASE_RETURN', $4)`,
      [randomUUID(), receipt.lines[0].item_id, store, `-${Number(balance) + 1}`]))).toMatch(/below zero/);
    expect(await failure(c => c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'PURCHASE_RETURN', 1)`,
      [randomUUID(), receipt.lines[0].item_id, store]))).toMatch(/stock_movement_check/);
  });

  it('immutable: no update, delete or truncate (also as the schema owner); the runtime role has no UPDATE / DELETE / TRUNCATE on any 4.3 table', async () => {
    const tables = ['purchase_demand', 'purchase_demand_line', 'purchase_demand_cancel', 'purchase_demand_line_rejection', 'purchase_demand_order_link',
      'purchase_demand_audit', 'purchase_return', 'purchase_return_line', 'purchase_return_audit'];
    // Every table holds at least one row (row triggers guard DELETE): a demand, a PO from it and a return through the API.
    const demand = await post('/api/inventory/purchase-demands', { location_id: store, lines: [{ item_id: receipt.lines[0].item_id, quantity: '3' }] }, 'Owner',
      { 'Idempotency-Key': `imm-${randomUUID()}` });
    await post('/api/inventory/purchase-orders', { supplier_id: supplier, order_date: today, lines: [{ item_id: receipt.lines[0].item_id, brand_id: receipt.lines[0].brand_id,
      pack_variant_id: receipt.lines[0].pack_variant_id, ordered_quantity: '3', demand_line_ids: [demand.lines[0].id] }] });
    await post('/api/inventory/purchase-returns', { receipt_id: other.id, lines: [{ goods_receipt_line_id: other.lines[0].id, pack_quantity: '1', reason: 'Damaged' }] },
      'Owner', { 'Idempotency-Key': `imm-${randomUUID()}` });
    for (const table of tables) {
      expect(Number((await h.admin.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n), table).toBeGreaterThan(0);
      expect(await failure(c => c.query(`DELETE FROM ${table}`)), table).toMatch(/immutable/);
      expect(await failure(c => c.query(`TRUNCATE ${table} CASCADE`)), table).toMatch(/immutable|cannot truncate/);
      await expect(h.runtime.query(`DELETE FROM ${table}`), table).rejects.toThrow(/permission denied/);
    }
    expect(await failure(c => c.query(`UPDATE purchase_return SET return_value = 0`))).toMatch(/immutable/);
    expect(await failure(c => c.query(`UPDATE purchase_demand SET note = 'x'`))).toMatch(/immutable/);
    await expect(h.runtime.query(`UPDATE purchase_return_line SET reason = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`SELECT 1 FROM purchase_demand FOR UPDATE`)).rejects.toThrow(/permission denied/);
    const grants = (await h.admin.query(`SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = $1 AND table_name = ANY($2)`,
      [h.role, tables])).rows;
    expect(grants.filter(g => g.privilege_type !== 'SELECT' && g.privilege_type !== 'INSERT')).toEqual([]);
    // Stamped columns have no grant (the trigger writes them).
    await expect(h.runtime.query(`INSERT INTO purchase_return (id, created_role) VALUES ($1, 'OWNER')`, [randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`INSERT INTO purchase_demand_line_rejection (id, rejected_quantity_base) VALUES ($1, 1)`, [randomUUID()])).rejects.toThrow(/permission denied/);
  });
});
