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
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { insertUserRow } from './helpers/user-row.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

describe('ADR-0016: fixed brand names, inactive masters blocked in new records (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `adr16_test_${suffix}`;
  const role = `adr16_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 8 });
  const items = new PgItemRepository(runtime);
  const uoms = new PgUomRepository(runtime);
  const brands = new PgBrandRepository(runtime);
  const packs = new PgPackVariantRepository(runtime);
  const suppliers = new PgSupplierRepository(runtime);
  const purchases = new PgPurchaseRecordRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const receipts = new PgGoodsReceiptRepository(runtime);
  const orders = new PgPurchaseOrderRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const owner: AuthContext = withRoleDefaults({ userId: 'owner-a', role: 'OWNER', branchId: 'branch-a' });
  // Mahir 4.6 (contract 8): an adjustment is a document written by a real user row; the Owner of branch-a as such a row.
  const adjuster: AuthContext = { ...owner, userId: randomUUID() };
  const app = buildApp({
    repository: items, uomRepository: uoms, brandRepository: brands, packVariantRepository: packs, supplierRepository: suppliers,
    purchaseRecordRepository: purchases, stockLocationRepository: locations, stockRepository: stock, goodsReceiptRepository: receipts,
    purchaseOrderRepository: orders, stockTransferRepository: transfers, authProvider: async request => (request.headers['x-test-as'] === 'adjuster' ? adjuster : owner),
  });
  const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
  const count = async (table: string) => Number((await admin.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
  let date = '';

  /** Item + brand + its own pack unit + pack variant, all active. */
  async function product() {
    const item = await items.create({ item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
    const brand = await brands.create({ name: uniq('Brand') }, owner);
    const unit = await uoms.create({ name: uniq('Tin'), unit_type: 'PACKAGING' }, owner);
    const pack = (await packs.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: unit.id, conversion_factor: '10' }, owner))!;
    return { item, brand, unit, pack };
  }
  type Product = Awaited<ReturnType<typeof product>>;
  const purchase = (p: Product, supplierId: string) => ({
    supplier_id: supplierId, item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, quantity: '2', rate: '100', purchase_date: date,
  });
  const line = (p: Product) => ({ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id });

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await insertUserRow(admin, adjuster.userId, 'OWNER', 'branch-a');
    date = (await admin.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date - 1, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  });
  afterAll(async () => { await app.close(); await runtime.end(); await admin.end(); });

  describe('D-01 brand names are fixed', () => {
    it('refuses a different name (also only a different case), keeps the stored name and writes no audit row', async () => {
      const brand = await brands.create({ name: uniq('Fixed') }, owner);
      const auditBefore = await count('brand_audit');
      for (const name of ['Something Else', brand.name.toUpperCase()]) {
        const response = await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${brand.id}`, payload: { name } });
        expect(response.statusCode).toBe(409);
        expect(response.json().error).toBe('BRAND_NAME_LOCKED');
      }
      const bundled = await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${brand.id}`, payload: { name: 'Other', active: false } });
      expect(bundled.statusCode).toBe(409);
      const row = (await admin.query('SELECT name, active FROM brand_master WHERE id = $1', [brand.id])).rows[0];
      expect(row).toEqual({ name: brand.name, active: true });
      expect(await count('brand_audit')).toBe(auditBefore);
      await expect(brands.update(brand.id, { name: 'Direct' }, owner)).rejects.toMatchObject({ status: 409, code: 'BRAND_NAME_LOCKED' });
    });

    it('accepts the same name (no change) and still changes active status', async () => {
      const brand = await brands.create({ name: uniq('Same') }, owner);
      const same = await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${brand.id}`, payload: { name: brand.name } });
      expect(same.statusCode).toBe(200);
      const off = await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${brand.id}`, payload: { active: false } });
      expect(off.json()).toMatchObject({ name: brand.name, active: false });
      expect((await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${brand.id}`, payload: { name: brand.name, active: true } })).statusCode).toBe(200);
    });

    it('applies to "Generic / No Brand" too', async () => {
      const generic = (await admin.query(`SELECT id FROM brand_master WHERE name = 'Generic / No Brand'`)).rows[0].id;
      const response = await app.inject({ method: 'PATCH', url: `/api/inventory/brands/${generic}`, payload: { name: 'No Brand' } });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('BRAND_NAME_LOCKED');
    });
  });

  describe('D-02 new purchase records', () => {
    it.each([
      ['supplier', 'SUPPLIER_INACTIVE'],
      ['item', 'ITEM_INACTIVE'],
      ['pack variant', 'PACK_VARIANT_INACTIVE'],
      ['brand', 'BRAND_INACTIVE'],
      ['pack unit', 'UOM_INACTIVE'],
    ])('refuses an inactive %s with 409 %s and writes nothing', async (what, code) => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CASH' }, owner);
      if (what === 'supplier') await suppliers.update(supplier.id, { active: false }, owner);
      // Items have no deactivate endpoint yet; the migration owner sets the flag directly.
      if (what === 'item') await admin.query('UPDATE item_master SET active = false WHERE id = $1', [p.item.id]);
      if (what === 'pack variant') await packs.update(p.pack.id, { active: false }, owner);
      if (what === 'brand') await brands.update(p.brand.id, { active: false }, owner);
      if (what === 'pack unit') await uoms.update(p.unit.id, { active: false }, owner);
      const before = await count('purchase_record');
      const response = await app.inject({ method: 'POST', url: '/api/inventory/purchases', payload: purchase(p, supplier.id) });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe(code);
      expect(await count('purchase_record')).toBe(before);
    });

    it('still records a purchase when everything is active', async () => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CASH' }, owner);
      expect((await app.inject({ method: 'POST', url: '/api/inventory/purchases', payload: purchase(p, supplier.id) })).statusCode).toBe(201);
    });
  });

  describe('D-02 new pack variants', () => {
    it.each([
      ['item', 'ITEM_INACTIVE'],
      ['brand', 'BRAND_INACTIVE'],
      ['pack unit', 'UOM_INACTIVE'],
    ])('refuses an inactive %s with 409 %s', async (what, code) => {
      const p = await product();
      const brand = await brands.create({ name: uniq('New Brand') }, owner);
      const unit = await uoms.create({ name: uniq('Box'), unit_type: 'PACKAGING' }, owner);
      if (what === 'item') await admin.query('UPDATE item_master SET active = false WHERE id = $1', [p.item.id]);
      if (what === 'brand') await brands.update(brand.id, { active: false }, owner);
      if (what === 'pack unit') await uoms.update(unit.id, { active: false }, owner);
      const before = await count('pack_variant');
      const response = await app.inject({
        method: 'POST', url: '/api/inventory/pack-variants',
        payload: { item_id: p.item.id, brand_id: brand.id, pack_uom_id: unit.id, conversion_factor: '5' },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe(code);
      expect(await count('pack_variant')).toBe(before);
    });
  });

  describe('D-02 purchase orders and goods receipts (brand and pack unit added)', () => {
    it.each([['brand', 'BRAND_INACTIVE'], ['pack unit', 'UOM_INACTIVE']])('PO create refuses an inactive %s', async (what, code) => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CREDIT' }, owner);
      if (what === 'brand') await brands.update(p.brand.id, { active: false }, owner);
      else await uoms.update(p.unit.id, { active: false }, owner);
      await expect(orders.create({ supplier_id: supplier.id, order_date: date, lines: [{ ...line(p), ordered_quantity: '3' }] }, owner))
        .rejects.toMatchObject({ status: 409, code });
    });

    it('PO edit refuses new lines with an inactive brand', async () => {
      const p = await product(); const q = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CREDIT' }, owner);
      const po = (await orders.create({ supplier_id: supplier.id, order_date: date, lines: [{ ...line(p), ordered_quantity: '3' }] }, owner))!;
      await brands.update(q.brand.id, { active: false }, owner);
      await expect(orders.update(po.id, { lines: [{ ...line(q), ordered_quantity: '1' }] }, owner)).rejects.toMatchObject({ status: 409, code: 'BRAND_INACTIVE' });
    });

    it.each([['brand', 'BRAND_INACTIVE'], ['pack unit', 'UOM_INACTIVE']])('direct receipt refuses an inactive %s', async (what, code) => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CREDIT' }, owner);
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      if (what === 'brand') await brands.update(p.brand.id, { active: false }, owner);
      else await uoms.update(p.unit.id, { active: false }, owner);
      const before = await count('goods_receipt');
      const response = await app.inject({
        method: 'POST', url: '/api/inventory/receipts',
        payload: { supplier_id: supplier.id, location_id: store.id, receipt_date: date, lines: [{ ...line(p), pack_quantity: '1', rate: '50' }] },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe(code);
      expect(await count('goods_receipt')).toBe(before);
    });

    it('a receipt against a PO refuses a brand deactivated after ordering', async () => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CREDIT' }, owner);
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      const po = (await orders.create({ supplier_id: supplier.id, order_date: date, lines: [{ ...line(p), ordered_quantity: '3' }] }, owner))!;
      await brands.update(p.brand.id, { active: false }, owner);
      await expect(receipts.create({
        supplier_id: supplier.id, location_id: store.id, receipt_date: date, purchase_order_id: po.id,
        lines: [{ ...line(p), pack_quantity: '1', rate: '50', purchase_order_line_id: po.lines[0]!.id }],
      }, owner)).rejects.toMatchObject({ status: 409, code: 'BRAND_INACTIVE' });
    });
  });

  describe('D-02 an item deactivated while a new record is being written', () => {
    /**
     * Holds an uncommitted deactivation of the item, starts `write`, proves the
     * write waits on that row lock (its FOR SHARE), then commits the
     * deactivation. Without FOR SHARE the write would read the old, still
     * active row and succeed alongside the deactivation.
     */
    async function raceDeactivation<T>(itemId: string, write: () => Promise<T>): Promise<PromiseSettledResult<T>> {
      const deactivator = await admin.connect();
      let committed = false;
      try {
        await deactivator.query('BEGIN');
        await deactivator.query('UPDATE item_master SET active = false WHERE id = $1', [itemId]);
        const pid = (await deactivator.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        let settled = false;
        const pending = Promise.allSettled([write()]).then(([result]) => { settled = true; return result!; });
        let waiting = false;
        for (let tries = 0; tries < 250 && !waiting && !settled; tries += 1) {
          await new Promise(resolve => setTimeout(resolve, 20));
          waiting = (await admin.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid])).rows[0]!.n > 0;
        }
        expect(waiting, 'the write must wait for the uncommitted item deactivation').toBe(true);
        await deactivator.query('COMMIT');
        committed = true;
        return await pending;
      } finally {
        if (!committed) await deactivator.query('ROLLBACK');
        deactivator.release();
      }
    }
    const refused = (result: PromiseSettledResult<unknown>) => {
      expect(result.status).toBe('rejected');
      expect((result as PromiseRejectedResult).reason).toMatchObject({ status: 409, code: 'ITEM_INACTIVE' });
    };

    it('a direct goods receipt waits and is then refused', async () => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CREDIT' }, owner);
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      const before = await count('goods_receipt');
      refused(await raceDeactivation(p.item.id, () => receipts.create({
        supplier_id: supplier.id, location_id: store.id, receipt_date: date, lines: [{ ...line(p), pack_quantity: '1', rate: '50' }],
      }, owner)));
      expect(await count('goods_receipt')).toBe(before);
    });

    it('a purchase order waits and is then refused', async () => {
      const p = await product();
      const supplier = await suppliers.create({ name: uniq('Supplier'), type: 'CREDIT' }, owner);
      const before = await count('purchase_order');
      refused(await raceDeactivation(p.item.id, () =>
        orders.create({ supplier_id: supplier.id, order_date: date, lines: [{ ...line(p), ordered_quantity: '3' }] }, owner)));
      expect(await count('purchase_order')).toBe(before);
    });

    it('opening stock waits and is then refused', async () => {
      const p = await product();
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      const before = await count('stock_movement');
      refused(await raceDeactivation(p.item.id, () => stock.createOpening({ item_id: p.item.id, location_id: store.id, quantity: '1' }, owner)));
      expect(await count('stock_movement')).toBe(before);
    });

    it('a stock transfer send waits and is then refused', async () => {
      const p = await product();
      const from = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      const to = await locations.create({ name: uniq('Kitchen'), location_type: 'STORE' }, owner);
      await stock.createOpening({ item_id: p.item.id, location_id: from.id, quantity: '5' }, owner);
      const before = await count('stock_transfer');
      refused(await raceDeactivation(p.item.id, () =>
        transfers.send({ from_location_id: from.id, to_location_id: to.id, lines: [{ item_id: p.item.id, quantity: '1' }] }, owner)));
      expect(await count('stock_transfer')).toBe(before);
    });
  });

  describe('D-02 opening stock (already enforced, kept)', () => {
    it('refuses an inactive item or location', async () => {
      const p = await product();
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      await admin.query('UPDATE item_master SET active = false WHERE id = $1', [p.item.id]);
      const item = await app.inject({ method: 'POST', url: '/api/inventory/stock/opening', payload: { item_id: p.item.id, location_id: store.id, quantity: '1' } });
      expect(item.statusCode).toBe(409);
      expect(item.json().error).toBe('ITEM_INACTIVE');
      const q = await product();
      await locations.update(store.id, { active: false }, owner);
      const location = await app.inject({ method: 'POST', url: '/api/inventory/stock/opening', payload: { item_id: q.item.id, location_id: store.id, quantity: '1' } });
      expect(location.statusCode).toBe(409);
      expect(location.json().error).toBe('LOCATION_INACTIVE');
    });
  });

  describe('D-02 stock adjustments (already enforced, kept)', () => {
    const adjust = (itemId: string, locationId: string, delta: string) => app.inject({
      method: 'POST', url: '/api/inventory/stock/adjustments', headers: { 'x-test-as': 'adjuster' },
      payload: { item_id: itemId, location_id: locationId, quantity_delta: delta, reason: 'Recount' },
    });

    it('refuses an inactive item and writes nothing', async () => {
      const p = await product();
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      await stock.createOpening({ item_id: p.item.id, location_id: store.id, quantity: '5' }, owner);
      // Items have no deactivate action in the app yet (Phase 4D, B-08), so the row is changed directly.
      await admin.query('UPDATE item_master SET active = false WHERE id = $1', [p.item.id]);
      const before = await count('stock_movement');
      const response = await adjust(p.item.id, store.id, '-1');
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('ITEM_INACTIVE');
      expect(await count('stock_movement')).toBe(before);
    });

    it('refuses an inactive location and writes nothing', async () => {
      const p = await product();
      const store = await locations.create({ name: uniq('Store'), location_type: 'STORE' }, owner);
      await stock.createOpening({ item_id: p.item.id, location_id: store.id, quantity: '1' }, owner);
      // A location holding stock cannot be deactivated, so its balance is brought to zero first.
      expect((await adjust(p.item.id, store.id, '-1')).statusCode).toBe(201);
      await locations.update(store.id, { active: false }, owner);
      const before = await count('stock_movement');
      const response = await adjust(p.item.id, store.id, '1');
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe('LOCATION_INACTIVE');
      expect(await count('stock_movement')).toBe(before);
    });
  });
});
