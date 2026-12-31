import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';

/**
 * Mahir parity slice 4.2, the database (docs/engineering/mahir-4.2-purchase-bill-contract.md 4, 8 "Done when",
 * 9 "DB"): the upgrade from main's head with existing receipts (no bill rows, old receipts readable, a new receipt
 * without a bill refused at commit), re-run no-op, Down without 4.2 data and its refusal with it; then every check of
 * the bill tables, the generated columns, the deferred checks, immutability, the runtime role's grants and the file cap.
 */
const connectionString = process.env.TEST_DATABASE_URL!;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const MIGRATION = '202612310300_inventory_purchase_bill';
const KG = 'a0000000-0000-4000-8000-000000000001';
const TIN = 'a0000000-0000-4000-8000-000000000009';
const GENERIC = 'b0000000-0000-4000-8000-000000000001';
/** Main's head: the number of migrations before 4.2 (the CLI's `up N` is a count). */
const MAIN_HEAD = String(readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < MIGRATION).length);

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

describe('upgrade from main\'s head with existing receipts, re-run, Down (real PostgreSQL)', () => {
  const schema = `mahir42up_${randomUUID().replaceAll('-', '')}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 3 });
  const ids = { store: randomUUID(), supplier: randomUUID(), item: randomUUID(), pack: randomUUID(), receipt: randomUUID(), line: randomUUID(),
    pr: randomUUID(), mv: randomUUID() };
  const n = async (sql: string, params: unknown[] = []) => Number((await admin.query(sql, params)).rows[0].n);
  const latest = async () => (await admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
  /** A receipt with one line written by raw SQL (as before 4.2), optionally in an open transaction. */
  const rawReceipt = async (c: PoolClient, receipt = randomUUID()) => {
    const line = randomUUID();
    const pr = randomUUID();
    const mv = randomUUID();
    await c.query(`INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES ($1, $2, $3, current_date - 1)`, [receipt, ids.supplier, ids.store]);
    await c.query(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
      VALUES ($1, $2, $3, $4, $5, 2, 500, current_date - 1)`, [pr, ids.supplier, ids.item, GENERIC, ids.pack]);
    await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 20)`, [mv, ids.item, ids.store]);
    await c.query(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor,
      base_quantity, rate, purchase_record_id, stock_movement_id) VALUES ($1, $2, 1, $3, $4, $5, 2, 10, 20, 500, $6, $7)`,
    [line, receipt, ids.item, GENERIC, ids.pack, pr, mv]);
    return { receipt, line };
  };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema, MAIN_HEAD);
    expect(await latest()).toBe('202612310270_menu_import_kinds');
    await inTx(admin, async c => {
      await c.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-a', 'Store', 'STORE')`, [ids.store]);
      await c.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, 'Supplier', 'CREDIT')`, [ids.supplier]);
      await c.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, 'branch-a', 'Oil', 'RAW_MATERIAL', $2, 'Generic')`,
        [ids.item, KG]);
      await c.query(`INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor) VALUES ($1, $2, $3, $4, 10)`, [ids.pack, ids.item, GENERIC, TIN]);
      await rawReceipt(c, ids.receipt);
    });
  }, 180_000);
  afterAll(async () => {
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it('fresh upgrade: no bill rows, the old receipt is readable without a bill; re-run is a no-op', async () => {
    // Up to 4.2 itself: later slices (e.g. 1.11) sit on top and are not part of this upgrade.
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    expect(await n('SELECT count(*) AS n FROM purchase_bill')).toBe(0);
    expect(await n('SELECT count(*) AS n FROM inventory_doc_counter')).toBe(0);
    const rerun = await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    expect(rerun.stdout).toMatch(/No migrations to run/);
    // Today's code reads the newest schema (Mahir 4.3 returned packs): read the old receipt there, then back to 4.2.
    await runAuthoritativeMigrate(connectionString, schema);
    const owner = { userId: randomUUID(), role: 'OWNER' as const, branchId: 'branch-a' };
    const old = await new PgGoodsReceiptRepository(admin).get(ids.receipt, owner);
    expect(old).not.toBeNull();
    expect('bill' in old!).toBe(false);
    expect(old!.lines[0]).toMatchObject({ amount: '1000.000000' });
    expect('bill_shares' in old!.lines[0]!).toBe(false);
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
  }, 120_000);

  it('a new receipt without a bill (raw SQL) fails the deferred check at commit', async () => {
    await expect(inTx(admin, async c => { await rawReceipt(c); })).rejects.toThrow(/has no purchase bill/);
    expect(await n('SELECT count(*) AS n FROM goods_receipt')).toBe(1);
  });

  it('Down works without 4.2 data, and refuses (nothing changed) with a bill or a used counter', async () => {
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await latest()).toBe('202612310270_menu_import_kinds');
    expect(await n(`SELECT count(*) AS n FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'purchase_bill%'`, [schema])).toBe(0);
    await runAuthoritativeMigrate(connectionString, schema, MIGRATION);
    // A used counter alone (as left by a bill's transaction) refuses.
    await admin.query(`INSERT INTO inventory_doc_counter (branch_id, doc_kind, last_number) VALUES ('branch-a', 'PURCHASE_BILL', 1)`);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 4\.2 refused: GR numbers/);
    // A bill refuses.
    await inTx(admin, async c => {
      const { receipt, line } = await rawReceipt(c);
      const bill = randomUUID();
      await c.query(`INSERT INTO purchase_bill (id, branch_id, goods_receipt_id, supplier_id, receipt_date, bill_number, items_amount, discount_type,
        discount_value, discount_amount, tax_amount, other_charges, bill_total, amount_paid, created_by)
        VALUES ($1, 'branch-a', $2, $3, current_date - 1, 1, 1000, 'AMOUNT', 0, 0, 0, 0, 1000, 0, 'test')`, [bill, receipt, ids.supplier]);
      await c.query(`INSERT INTO purchase_bill_line (goods_receipt_line_id, purchase_bill_id, branch_id, line_amount, discount_share, tax_share, charges_share,
        landed_amount) VALUES ($1, $2, 'branch-a', 1000, 0, 0, 0, 1000)`, [line, bill]);
    });
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 4\.2 refused: purchase bills exist/);
    expect(await latest()).toBe(MIGRATION);
    expect(await n('SELECT count(*) AS n FROM purchase_bill')).toBe(1);
  });
});

describe('table rules, deferred checks, immutability and grants (real PostgreSQL)', () => {
  const h = createHarness('mahir42db');
  const TIN_ID = TIN;
  let receipt: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  let supplier = '';
  let store = '';
  let today = '';
  const post = async (url: string, body: unknown) => (await h.ok('Owner', 'POST', url, body)).json();

  /** Runs `work` in a rolled-back admin transaction and returns the error message (null when none). */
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
  /** A receipt (raw SQL, one line 2 packs × 500) and its bill row with the given overrides, in `c`. */
  const billRow = async (c: PoolClient, bill: Record<string, unknown> = {}, line: Record<string, unknown> = {}, parts = true) => {
    const gr = randomUUID();
    const grLine = randomUUID();
    const pr = randomUUID();
    const mv = randomUUID();
    const l = receipt.lines[0];
    await c.query(`INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES ($1, $2, $3, $4)`, [gr, supplier, store, today]);
    await c.query(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
      VALUES ($1, $2, $3, $4, $5, 2, 500, $6)`, [pr, supplier, l.item_id, l.brand_id, l.pack_variant_id, today]);
    await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 2)`, [mv, l.item_id, store]);
    await c.query(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor,
      base_quantity, rate, purchase_record_id, stock_movement_id) VALUES ($1, $2, 1, $3, $4, $5, 2, 1, 2, 500, $6, $7)`,
    [grLine, gr, l.item_id, l.brand_id, l.pack_variant_id, pr, mv]);
    const b = { id: randomUUID(), branch_id: 'branch-main', goods_receipt_id: gr, supplier_id: supplier, receipt_date: today,
      bill_number: 900_000 + Math.floor(Math.random() * 99_999), items_amount: '1000', discount_type: 'AMOUNT', discount_value: '0', discount_amount: '0',
      tax_amount: '0', other_charges: '0', bill_total: '1000', amount_paid: '0', created_by: 'test', ...bill };
    const cols = Object.keys(b);
    await c.query(`INSERT INTO purchase_bill (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(b));
    // Slice 10.4a: how a bill was paid stands in its parts, written with it.
    if (Number(b.amount_paid) > 0 && parts) {
      await c.query(`INSERT INTO supplier_payment_part (id, branch_id, purchase_bill_id, part_no, amount, method, cash_from) VALUES ($1, $2, $3, 1, $4, 'CASH', 'OFFICE')`,
        [randomUUID(), b.branch_id, b.id, b.amount_paid]);
    }
    const bl = { goods_receipt_line_id: grLine, purchase_bill_id: b.id, branch_id: b.branch_id, line_amount: '1000', discount_share: '0', tax_share: '0',
      charges_share: '0', landed_amount: '1000', ...line };
    const lcols = Object.keys(bl);
    await c.query(`INSERT INTO purchase_bill_line (${lcols.join(', ')}) VALUES (${lcols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(bl));
    return { bill: b.id, gr, grLine };
  };

  beforeAll(async () => {
    await h.setUp();
    await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
    supplier = (await post('/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
    store = (await post('/api/inventory/locations', { name: uniq('Store'), location_type: 'STORE' })).id;
    today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const item = await post('/api/inventory/items', { item_name: uniq('Flour'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const brand = await post('/api/inventory/brands', { name: uniq('Brand') });
    const pack = await post('/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN_ID, conversion_factor: '1' });
    receipt = await post('/api/inventory/receipts', { supplier_id: supplier, location_id: store, receipt_date: today,
      lines: [{ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: '2', rate: '500' }],
      bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '300', payments: [{ amount: '300', method: 'CASH', cash_from: 'COUNTER' }] } });
  }, 120_000);
  afterAll(async () => { await h.tearDown(); });

  it('a valid raw bill commits; generated balance and status', async () => {
    expect(await failure(c => billRow(c, { amount_paid: '400' }), true)).toBeNull();
    const rows = (await h.admin.query(`SELECT balance::text, payment_status FROM purchase_bill WHERE amount_paid = 400`)).rows;
    expect(rows).toEqual([{ balance: '600.00', payment_status: 'PARTLY' }]);
    expect((await h.admin.query(`SELECT balance::text, payment_status FROM purchase_bill WHERE goods_receipt_id = $1`, [receipt.id])).rows[0])
      .toEqual({ balance: '700.00', payment_status: 'PARTLY' });
    expect(await failure(c => c.query(`INSERT INTO purchase_bill (id, balance) VALUES ($1, 5)`, [randomUUID()]))).toMatch(/balance/);
  });

  it('bill checks: percent > 100, discount >= items, paid > total, method with 0 / without payment, total formula', async () => {
    expect(await failure(c => billRow(c, { discount_type: 'PERCENT', discount_value: '100.5', discount_amount: '0' }))).toMatch(/purchase_bill_percent_max/);
    expect(await failure(c => billRow(c, { discount_value: '1000', discount_amount: '1000', bill_total: '0.01', other_charges: '0.01' })))
      .toMatch(/purchase_bill_discount_below_items/);
    expect(await failure(c => billRow(c, { amount_paid: '1000.01' }))).toMatch(/purchase_bill_paid_within_total/);
    expect(await failure(c => billRow(c, { payment_method: 'CASH' }))).toMatch(/purchase_bill_method_with_payment/);
    expect(await failure(c => billRow(c, { amount_paid: '10' }, {}, false), true)).toMatch(/PAYMENT_PARTS_NOT_EQUAL/);
    expect(await failure(c => billRow(c, { amount_paid: '10', payment_method: 'CASH' }, {}, false), true)).toMatch(/PAYMENT_PARTS_REQUIRED/);
    expect(await failure(c => billRow(c, { bill_total: '1000.01' }))).toMatch(/purchase_bill_total/);
    expect(await failure(c => billRow(c, { discount_value: '5', discount_amount: '4', bill_total: '996' }))).toMatch(/purchase_bill_amount_discount/);
    expect(await failure(c => billRow(c, { payment_method: 'UPI', amount_paid: '1' }))).toMatch(/payment_method_check/);
  });

  it('line check: landed = amount − discount share + charges share, > 0', async () => {
    expect(await failure(c => billRow(c, {}, { landed_amount: '1001' }))).toMatch(/purchase_bill_line_landed/);
    expect(await failure(c => billRow(c, { tax_amount: '5', bill_total: '1005' }, { tax_share: '5', landed_amount: '1005' })))
      .toMatch(/purchase_bill_line_landed/);
  });

  it('the bill must be the receipt\'s branch and supplier; a line of another receipt is refused', async () => {
    expect(await failure(c => billRow(c, { branch_id: 'branch-other' }))).toMatch(/branch must be the branch of the receipt/);
    const other = (await post('/api/inventory/suppliers', { name: uniq('Other'), type: 'CREDIT' })).id;
    expect(await failure(c => billRow(c, { supplier_id: other }))).toMatch(/supplier and date must be the receipt/);
    expect(await failure(c => billRow(c, { receipt_date: '2020-01-01' }))).toMatch(/supplier and date must be the receipt/);
    expect(await failure(c => billRow(c, {}, { goods_receipt_line_id: receipt.lines[0].id }))).toMatch(/must belong to the bill's receipt/);
  });

  it('deferred checks at commit: a missing bill line, wrong sums, a line amount that is not pack × rate', async () => {
    const missing = await failure(async c => {
      const { gr } = await billRow(c);
      // A second receipt line without a bill line.
      const l = receipt.lines[0];
      const pr = randomUUID();
      const mv = randomUUID();
      await c.query(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date) VALUES ($1, $2, $3, $4, $5, 1, 1, $6)`,
        [pr, supplier, l.item_id, l.brand_id, l.pack_variant_id, today]);
      await c.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 1)`, [mv, l.item_id, store]);
      await c.query(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor,
        base_quantity, rate, purchase_record_id, stock_movement_id) VALUES ($1, $2, 2, $3, $4, $5, 1, 1, 1, 1, $6, $7)`,
      [randomUUID(), gr, l.item_id, l.brand_id, l.pack_variant_id, pr, mv]);
    }, true);
    expect(missing).toMatch(/every receipt line needs one bill line|has no purchase bill line/);
    expect(await failure(c => billRow(c, { discount_value: '10', discount_amount: '10', bill_total: '990' }, { discount_share: '9', landed_amount: '991' }), true))
      .toMatch(/do not add up/);
    expect(await failure(c => billRow(c, { items_amount: '999', bill_total: '999' }, { line_amount: '999', landed_amount: '999' }), true))
      .toMatch(/every receipt line needs one bill line with its amount/);
  });

  it('immutable: no update, delete or truncate (also as the schema owner); the runtime role has no DELETE or bill UPDATE grant', async () => {
    const bill = receipt.bill.id as string;
    expect(await failure(c => c.query(`UPDATE purchase_bill SET amount_paid = 0, payment_method = NULL WHERE id = $1`, [bill]))).toMatch(/immutable/);
    expect(await failure(c => c.query(`DELETE FROM purchase_bill WHERE id = $1`, [bill]))).toMatch(/immutable/);
    expect(await failure(c => c.query(`UPDATE purchase_bill_line SET tax_share = 0 WHERE purchase_bill_id = $1`, [bill]))).toMatch(/immutable/);
    expect(await failure(c => c.query(`DELETE FROM inventory_doc_counter`))).toMatch(/immutable/);
    expect(await failure(c => c.query(`TRUNCATE purchase_bill_file`))).toMatch(/immutable|cannot truncate/);
    expect(await failure(c => c.query(`UPDATE inventory_doc_counter SET last_number = last_number + 2`))).toMatch(/grows by one/);
    expect(await failure(c => c.query(`INSERT INTO inventory_doc_counter (branch_id, doc_kind, last_number) VALUES ('branch-x', 'PURCHASE_BILL', 5)`))).toMatch(/start at 1/);
    for (const sql of [`DELETE FROM purchase_bill`, `DELETE FROM purchase_bill_line`, `DELETE FROM purchase_bill_file`, `DELETE FROM inventory_doc_counter`,
      `UPDATE purchase_bill SET created_by = 'x'`, `UPDATE purchase_bill_line SET tax_share = 0`, `UPDATE purchase_bill_file SET request_key = 'x'`,
      `UPDATE inventory_doc_counter SET branch_id = 'x'`]) {
      await expect(h.runtime.query(sql), sql).rejects.toThrow(/permission denied/);
    }
    const grants = (await h.admin.query(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = $1
         AND table_name IN ('purchase_bill', 'purchase_bill_line', 'purchase_bill_file', 'inventory_doc_counter') ORDER BY 1, 2`, [h.role])).rows;
    expect(grants.filter(g => g.privilege_type === 'DELETE' || g.privilege_type === 'TRUNCATE')).toEqual([]);
  });

  it('files: at most 5 per bill, branch of the bill, path pattern and type extension', async () => {
    const bill = receipt.bill.id as string;
    const file = (id = randomUUID(), extra: Record<string, unknown> = {}) => {
      const row = { id, branch_id: 'branch-main', purchase_bill_id: bill, media_type: 'image/jpeg', size_bytes: 10, original_size_bytes: 12,
        sha256: 'a'.repeat(64), storage_path: `2026/12/${id}.jpg`, uploaded_by: 'test', request_key: `k-${id.slice(0, 8)}`, ...extra };
      const cols = Object.keys(row);
      return h.admin.query(`INSERT INTO purchase_bill_file (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    const id = randomUUID();
    await expect(file(id, { storage_path: `2026/12/${id}.png` })).rejects.toThrow(/extension_is_type/);
    await expect(file(id, { storage_path: `../${id}.jpg` })).rejects.toThrow(/storage_path_check/);
    await expect(file(id, { storage_path: `2026/12/${randomUUID()}.jpg` })).rejects.toThrow(/path_is_id/);
    await expect(file(id, { branch_id: 'branch-other' })).rejects.toThrow(/branch must be the bill/);
    await expect(file(id, { size_bytes: 13 })).rejects.toThrow(/not_larger/);
    await expect(file(id, { media_type: 'image/gif', storage_path: `2026/12/${id}.gif` })).rejects.toThrow(/check/);
    const pdf = randomUUID();
    await file(pdf, { media_type: 'application/pdf', storage_path: `2026/12/${pdf}.pdf`, size_bytes: 12 });
    for (let i = 0; i < 4; i += 1) await file();
    await expect(file()).rejects.toThrow(/at most 5 files/);
    expect(await h.count('SELECT count(*) AS n FROM purchase_bill_file WHERE purchase_bill_id = $1', [bill])).toBe(5);
    expect(await failure(c => c.query(`DELETE FROM purchase_bill_file WHERE id = $1`, [pdf]))).toMatch(/immutable/);
  });
});
