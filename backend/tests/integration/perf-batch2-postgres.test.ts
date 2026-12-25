import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { PgItemRepository } from '../../src/inventory/persistence/pg-item-repository.js';
import { PgUomRepository } from '../../src/inventory/persistence/pg-uom-repository.js';
import { PgBrandRepository } from '../../src/inventory/persistence/pg-brand-repository.js';
import { PgPackVariantRepository } from '../../src/inventory/persistence/pg-pack-variant-repository.js';
import { PgSupplierRepository } from '../../src/inventory/persistence/pg-supplier-repository.js';
import { PgPurchaseRecordRepository } from '../../src/inventory/persistence/pg-purchase-record-repository.js';
import { PgStockLocationRepository } from '../../src/inventory/persistence/pg-stock-location-repository.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { PgGoodsReceiptRepository } from '../../src/inventory/persistence/pg-goods-receipt-repository.js';
import { PgPurchaseOrderRepository } from '../../src/inventory/persistence/pg-purchase-order-repository.js';
import { PgStockTransferRepository } from '../../src/inventory/persistence/pg-stock-transfer-repository.js';
import { PgRequisitionRepository } from '../../src/inventory/persistence/pg-requisition-repository.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeLiveDataRowsForDownTest } from './helpers/notification-rows.js';
import { removeItemCostRowsForDownTest } from './helpers/item-cost-rows.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

const BRANCH = 'branch-main';
const BATCH2_MIGRATION = '202612100020_perf_batch2_indexes_demand_progress';

/**
 * ADR-0021 / performance audit 2026-12, batch 2: receipts (A5), transfers (A6)
 * and demands (A7) with names, server paging, filters and tab counts; the
 * demand progress view reading only the lines asked for.
 */
describe('Performance batch 2 (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `perf_b2_test_${suffix}`;
  const role = `perf_b2_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const items = new PgItemRepository(runtime);
  const brands = new PgBrandRepository(runtime);
  const packs = new PgPackVariantRepository(runtime);
  const suppliers = new PgSupplierRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const receipts = new PgGoodsReceiptRepository(runtime);
  const requisitions = new PgRequisitionRepository(runtime);
  const owner: AuthContext = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: BRANCH });
  const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
  const place = { store: '', store2: '', kitchen: '', kitchen2: '' };
  let tinId = '';
  let cook: AuthContext;

  const app = buildApp({
    repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: brands, packVariantRepository: packs,
    supplierRepository: suppliers, purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
    stockRepository: stock, goodsReceiptRepository: receipts, purchaseOrderRepository: new PgPurchaseOrderRepository(runtime),
    stockTransferRepository: transfers, requisitionRepository: requisitions,
    authProvider: async request => (request.headers['x-test-as'] === 'cook' ? cook : owner),
  });
  const get = async (url: string, as = 'owner') => {
    const response = await app.inject({ method: 'GET', url, headers: { 'x-test-as': as } });
    expect(response.statusCode, response.body).toBe(200);
    return response;
  };
  async function pageAll(url: string) {
    const rows: { id: string }[] = [];
    let cursor = '';
    for (let guard = 0; guard < 50; guard++) {
      const response = await get(cursor ? `${url}&cursor=${cursor}` : url);
      rows.push(...(response.json() as { id: string }[]));
      cursor = (response.headers['x-next-cursor'] as string | undefined) ?? '';
      if (!cursor) return rows;
    }
    throw new Error('paging did not end');
  }
  async function product(name = uniq('Item')) {
    const item = await items.create({ item_name: name, primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
    const brand = await brands.create({ name: uniq('Brand') }, owner);
    const pack = (await packs.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tinId, conversion_factor: '16' }, owner))!;
    await stock.createOpening({ item_id: item.id, location_id: place.store, quantity: '1000' }, owner);
    return { item, brand, pack };
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    tinId = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id;
    place.store = (await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner)).id;
    place.store2 = (await locations.create({ name: uniq('Dry Store'), location_type: 'STORE' }, owner)).id;
    place.kitchen = (await locations.create({ name: uniq('Upper Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    place.kitchen2 = (await locations.create({ name: uniq('Lower Kitchen'), location_type: 'KITCHEN' }, owner)).id;
    cook = withRoleDefaults({ userId: 'cook-1', role: 'KITCHEN', branchId: BRANCH, kitchenLocationId: place.kitchen });
  });
  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  describe('A5 receipts', () => {
    it('names supplier, location and line items on create and detail; pages and filters the list', async () => {
      const p = await product(uniq('Receipt Item'));
      const sup = await suppliers.create({ name: uniq('Rec Supplier'), type: 'CASH' }, owner);
      const ids: string[] = [];
      for (const [i, date] of ['2026-04-01', '2026-04-02', '2026-04-02'].entries()) {
        const created = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: {
          supplier_id: sup.id, location_id: place.store2, receipt_date: date, supplier_bill_no: `BILL-${i}-${sup.id.slice(0, 4)}`,
          lines: [{ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, pack_quantity: '2', rate: '10' }],
        } });
        expect(created.statusCode, created.body).toBe(201);
        expect(created.json()).toMatchObject({ supplier_name: sup.name, po_number: null });
        expect(created.json().lines[0]).toMatchObject({
          item_code: p.item.item_code, item_name: p.item.item_name, base_uom: 'KG', brand_name: p.brand.name, pack_uom_name: 'TIN',
        });
        ids.push(created.json().id);
      }
      const detail = (await get(`/api/inventory/receipts/${ids[0]}`)).json();
      expect(detail).toMatchObject({ supplier_name: sup.name, lines: [{ item_name: p.item.item_name }] });
      const audit = (await admin.query('SELECT after_data FROM goods_receipt_audit WHERE goods_receipt_id = $1', [ids[0]])).rows[0];
      expect(audit.after_data).not.toHaveProperty('supplier_name');
      const url = `/api/inventory/receipts?supplier_id=${sup.id}`;
      expect((await pageAll(`${url}&limit=2`)).map(r => r.id)).toEqual([ids[2], ids[1], ids[0]]);
      expect((await get(`${url}&date_from=2026-04-02&date_to=2026-04-02`)).json()).toHaveLength(2);
      expect((await get(`/api/inventory/receipts?search=${encodeURIComponent(`BILL-1-${sup.id.slice(0, 4)}`)}`)).json().map((r: { id: string }) => r.id)).toEqual([ids[1]]);
      // Without limit / cursor: every receipt, no cursor header.
      expect((await get('/api/inventory/receipts')).headers['x-next-cursor']).toBeUndefined();
      expect((await app.inject({ method: 'GET', url: '/api/inventory/receipts?limit=0' })).statusCode).toBe(400);
      // origin: all three are direct.
      expect((await get(`${url}&origin=direct`)).json()).toHaveLength(3);
      expect((await get(`${url}&origin=po`)).json()).toHaveLength(0);
      // summary=true: tile numbers for the whole branch, whatever the filters.
      const withSummary = await get(`${url}&limit=1&summary=true`);
      expect(withSummary.json()).toHaveLength(1);
      const counts = JSON.parse(String(withSummary.headers['x-receipt-summary']));
      const truth = (await admin.query(
        `SELECT count(*)::int AS total, count(gr.purchase_order_id)::int AS against_po, count(DISTINCT gr.supplier_id)::int AS suppliers
         FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id WHERE sl.branch_id = $1`, [BRANCH],
      )).rows[0];
      expect(counts).toMatchObject(truth);
      expect(counts.latest).toEqual(expect.objectContaining({ receipt_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }));
      expect((await get(url)).headers['x-receipt-summary']).toBeUndefined();
    });
  });

  describe('summary headers with non-Latin-1 names (security review 2026-12-10)', () => {
    it('X-…-Summary headers are ASCII-only JSON; an Urdu supplier name comes back intact', async () => {
      const ascii = /^[\x20-\x7e]*$/;
      const urdu = `دال والا ٹریڈرز ${uniq('')}`;
      const p = await product(uniq('Urdu Receipt Item'));
      const sup = await suppliers.create({ name: urdu, type: 'CASH' }, owner);
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
      const created = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: {
        supplier_id: sup.id, location_id: place.store2, receipt_date: today,
        lines: [{ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, pack_quantity: '1', rate: '10' }],
      } });
      expect(created.statusCode, created.body).toBe(201);
      const receipts = await get('/api/inventory/receipts?limit=1&summary=true');
      const header = String(receipts.headers['x-receipt-summary']);
      expect(header).toMatch(ascii);
      expect(JSON.parse(header).latest).toEqual({ receipt_date: today, supplier_name: urdu });
      const term = encodeURIComponent('دال والا');
      expect((await get(`/api/inventory/receipts?search=${term}&summary=true`)).json().map((r: { id: string }) => r.id)).toContain(created.json().id);
      for (const [url, name] of [
        [`/api/inventory/transfers?search=${term}&summary=true`, 'x-transfer-summary'],
        [`/api/inventory/requisitions?search=${term}&summary=true`, 'x-requisition-summary'],
        [`/api/inventory/purchases?search=${term}&limit=5&summary=true`, 'x-purchase-summary'],
        [`/api/inventory/purchase-orders?search=${term}&limit=5&summary=true`, 'x-purchase-order-summary'],
      ] as const) {
        const value = String((await get(url)).headers[name]);
        expect(value, url).toMatch(ascii);
        expect(() => JSON.parse(value), url).not.toThrow();
      }
    });
  });

  describe('A6 transfers', () => {
    it('names locations and items on send / receive / cancel / detail; pages, filters, searches and counts', async () => {
      const p = await product(uniq('Transfer Item'));
      const sent = await app.inject({ method: 'POST', url: '/api/inventory/transfers', payload: {
        from_location_id: place.store, to_location_id: place.kitchen, lines: [{ item_id: p.item.id, quantity: '2' }],
      } });
      expect(sent.statusCode, sent.body).toBe(201);
      const transfer = sent.json();
      expect(transfer).toMatchObject({ status: 'SENT', from_location_name: expect.stringContaining('Store'), to_location_name: expect.stringContaining('Upper Kitchen') });
      expect(transfer.lines[0]).toMatchObject({ item_code: p.item.item_code, item_name: p.item.item_name, base_uom: 'KG' });
      const audit = (await admin.query(`SELECT after_data FROM stock_transfer_audit WHERE stock_transfer_id = $1`, [transfer.id])).rows[0];
      expect(audit.after_data).not.toHaveProperty('from_location_name');
      const received = await app.inject({ method: 'POST', url: `/api/inventory/transfers/${transfer.id}/receive`, payload: {
        lines: [{ line_id: transfer.lines[0].id, received_quantity: '2' }],
      } });
      expect(received.json()).toMatchObject({ status: 'RECEIVED', to_location_name: transfer.to_location_name, lines: [{ item_name: p.item.item_name }] });
      const second = (await app.inject({ method: 'POST', url: '/api/inventory/transfers', payload: {
        from_location_id: place.store, to_location_id: place.kitchen2, lines: [{ item_id: p.item.id, quantity: '1' }],
      } })).json();
      const cancelled = await app.inject({ method: 'POST', url: `/api/inventory/transfers/${second.id}/cancel`, payload: { reason: 'Wrong kitchen' } });
      expect(cancelled.json()).toMatchObject({ status: 'CANCELLED', from_location_name: transfer.from_location_name, lines: [{ item_code: p.item.item_code }] });
      expect((await get(`/api/inventory/transfers/${second.id}`)).json()).toMatchObject({ to_location_name: expect.stringContaining('Lower Kitchen') });

      const all = (await get('/api/inventory/transfers')).json() as { id: string }[];
      expect((await pageAll('/api/inventory/transfers?limit=1')).map(t => t.id)).toEqual(all.map(t => t.id));
      expect((await get('/api/inventory/transfers?status=CANCELLED')).json().map((t: { id: string }) => t.id)).toContain(second.id);
      expect((await get(`/api/inventory/transfers?search=${transfer.transfer_number}`)).json().map((t: { id: string }) => t.id)).toEqual([transfer.id]);
      expect((await get('/api/inventory/transfers?origin=demand')).json()).toEqual([]);
      expect((await get('/api/inventory/transfers?origin=direct')).json()).toHaveLength(all.length);
      const counted = await get('/api/inventory/transfers?status=SENT&limit=1&summary=true');
      const counts = JSON.parse(counted.headers['x-transfer-summary'] as string);
      expect(Object.keys(counts).sort()).toEqual(['CANCELLED', 'RECEIVED', 'SENT', 'received_today']);
      expect(counts.CANCELLED).toBeGreaterThanOrEqual(1);
      // A Kitchen user counts only transfers into or out of their kitchen set.
      const cookCounts = JSON.parse((await get('/api/inventory/transfers?limit=1&summary=true', 'cook')).headers['x-transfer-summary'] as string);
      expect(cookCounts.CANCELLED).toBe(0);
      expect(cookCounts.RECEIVED).toBeGreaterThanOrEqual(1);
      for (const bad of ['origin=other', 'limit=501', `cursor=${Buffer.from('["x"]').toString('base64url')}`]) {
        expect((await app.inject({ method: 'GET', url: `/api/inventory/transfers?${bad}` })).statusCode, bad).toBe(400);
      }
    });
  });

  describe('A7 demands and the progress view', () => {
    it('pages, searches and counts demands; a send answers with the labelled transfer', async () => {
      const a = await product(uniq('Demand A'));
      const b = await product(uniq('Demand B'));
      const made = [];
      for (let i = 0; i < 3; i++) {
        made.push((await requisitions.create({ kitchen_location_id: place.kitchen, lines: [{ item_id: a.item.id, quantity: '3' }, { item_id: b.item.id, quantity: '1' }] }, owner))!);
      }
      const sentOut = await app.inject({ method: 'POST', url: `/api/inventory/requisitions/${made[0]!.id}/send`, payload: {
        from_location_id: place.store, lines: [{ line_id: made[0]!.lines[0]!.id, quantity: '1' }],
      } });
      expect(sentOut.statusCode, sentOut.body).toBe(201);
      expect(sentOut.json().transfer).toMatchObject({ to_location_name: expect.stringContaining('Upper Kitchen'), lines: [{ item_name: a.item.item_name }] });
      expect((await get('/api/inventory/transfers?origin=demand')).json().map((t: { id: string }) => t.id)).toEqual([sentOut.json().transfer.id]);

      const all = (await get('/api/inventory/requisitions')).json() as { id: string }[];
      expect((await pageAll('/api/inventory/requisitions?limit=2')).map(r => r.id)).toEqual(all.map(r => r.id));
      const number = made[1]!.requisition_number;
      expect((await get(`/api/inventory/requisitions?search=${number}`)).json().map((r: { id: string }) => r.id)).toEqual([made[1]!.id]);
      const ready = (await get('/api/inventory/requisitions?can_send=true&limit=50')).json() as { id: string; lines_ready: number; line_count: number }[];
      expect(ready.map(r => r.id)).toEqual(expect.arrayContaining(made.map(r => r.id)));
      expect(ready.every(r => r.lines_ready > 0 && r.line_count === 2)).toBe(true);
      const counted = await get('/api/inventory/requisitions?limit=1&summary=true');
      const counts = JSON.parse(counted.headers['x-requisition-summary'] as string);
      expect(counts).toMatchObject({ waiting_approval: 0 });
      expect(counts.open).toBeGreaterThanOrEqual(3);
      expect(counts.can_send).toBeGreaterThanOrEqual(3);
      expect(counts.total).toBe(all.length);
      expect(JSON.parse((await get('/api/inventory/requisitions?limit=1&summary=true', 'cook')).headers['x-requisition-summary'] as string).total)
        .toBe(all.length);
    });

    it('waiting_approval lists and counts only open demands: a cancelled demand with a waiting line is left out', async () => {
      const item = await items.create({ item_name: uniq('Approval Item'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg',
        brand: 'Generic / No Brand', needs_kitchen_approval: true }, owner);
      const open = (await requisitions.create({ kitchen_location_id: place.kitchen, lines: [{ item_id: item.id, quantity: '2' }] }, owner))!;
      const gone = (await requisitions.create({ kitchen_location_id: place.kitchen, lines: [{ item_id: item.id, quantity: '2' }] }, owner))!;
      const waiting = async () => {
        const answer = await get('/api/inventory/requisitions?waiting_approval=true&limit=500&summary=true');
        return { ids: (answer.json() as { id: string }[]).map(r => r.id), count: JSON.parse(String(answer.headers['x-requisition-summary'])).waiting_approval };
      };
      const before = await waiting();
      expect(before.ids).toEqual(expect.arrayContaining([open.id, gone.id]));
      await requisitions.cancel(gone.id, 'made twice', owner, false);
      // The line itself is still WAITING (nobody decided it); only the demand's status changed.
      expect((await admin.query(`SELECT approval_state FROM stock_requisition_line_progress WHERE stock_requisition_id = $1`, [gone.id])).rows)
        .toEqual([{ approval_state: 'WAITING' }]);
      const after = await waiting();
      expect(after.ids).toContain(open.id);
      expect(after.ids).not.toContain(gone.id);
      expect(after.count).toBe(before.count - 1);
      expect(after.count).toBe(after.ids.length);
    });

    it('X-Receipt-Summary this_month follows the Asia/Karachi month, not UTC', async () => {
      const p = await product(uniq('Month Item'));
      const sup = await suppliers.create({ name: uniq('Month Supplier'), type: 'CASH' }, owner);
      for (const date of ['2026-11-30', '2026-12-01']) {
        const created = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: {
          supplier_id: sup.id, location_id: place.store2, receipt_date: date,
          lines: [{ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, pack_quantity: '1', rate: '10' }],
        } });
        expect(created.statusCode, created.body).toBe(201);
      }
      const since = async (day: string) => Number((await admin.query(
        `SELECT count(*) FROM goods_receipt gr JOIN stock_location sl ON sl.id = gr.location_id WHERE sl.branch_id = $1 AND gr.receipt_date >= $2::date`,
        [BRANCH, day])).rows[0].count);
      // 2026-11-30T19:30Z is 1 December 00:30 in Karachi (UTC+5): December already.
      expect((await receipts.counts(owner, new Date('2026-11-30T19:30:00Z'))).this_month).toBe(await since('2026-12-01'));
      // 2026-11-30T18:30Z is 30 November 23:30 in Karachi: still November.
      expect((await receipts.counts(owner, new Date('2026-11-30T18:30:00Z'))).this_month).toBe(await since('2026-11-01'));
      expect(await since('2026-11-01')).toBeGreaterThan(await since('2026-12-01'));
    });

    it('the rewritten progress view returns exactly the rows of the 0050 definition', async () => {
      const source = (await import('node:fs')).readFileSync('migrations/202612090050_inventory_kitchen_demand.sql', 'utf8');
      const original = source.slice(source.indexOf('CREATE VIEW stock_requisition_line_progress AS'), source.indexOf('-- Demand status derived from its lines'))
        .replace('CREATE VIEW stock_requisition_line_progress AS', 'CREATE TEMP VIEW progress_0050 AS');
      const client = await admin.connect();
      try {
        await client.query(original);
        const diff = await client.query(`SELECT count(*)::int AS n FROM (
          (SELECT * FROM stock_requisition_line_progress EXCEPT ALL SELECT * FROM progress_0050)
          UNION ALL (SELECT * FROM progress_0050 EXCEPT ALL SELECT * FROM stock_requisition_line_progress)) d`);
        expect(diff.rows[0].n).toBe(0);
        expect((await client.query('SELECT count(*)::int AS n FROM progress_0050')).rows[0].n).toBeGreaterThan(0);
      } finally { client.release(); }
    });
  });

  it('the batch-2 migration rolls back (view restored) and forward cleanly', async () => {
    const names = ['stock_transfer_list_idx', 'stock_transfer_status_list_idx', 'goods_receipt_list_idx', 'stock_requisition_list_idx'];
    const present = async () => (await admin.query(`SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2) ORDER BY 1`, [schema, names])).rows.map(r => r.indexname);
    const viewSql = async () => (await admin.query(`SELECT pg_get_viewdef('stock_requisition_line_progress'::regclass) AS d`)).rows[0].d as string;
    expect(await present()).toEqual([...names].sort());
    expect(await viewSql()).toMatch(/cl\.stock_requisition_line_id = l\.id/);
    // L1 live data (newer) holds rows written by the producers here: clear them so its Down passes.
    await removeLiveDataRowsForDownTest(admin);
    // Mahir 4.1 (newer) holds average cost rows of the receipts made here: clear them so its Down passes.
    await removeItemCostRowsForDownTest(admin);
    await runAuthoritativeMigrateDownTo(connectionString, schema, BATCH2_MIGRATION);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await present()).toEqual([]);
    expect(await viewSql()).not.toMatch(/cl\.stock_requisition_line_id = l\.id/);
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await present()).toEqual([...names].sort());
  }, 120_000);
});
