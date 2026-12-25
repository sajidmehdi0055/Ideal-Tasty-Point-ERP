import { randomUUID } from 'node:crypto';
import { brotliDecompressSync } from 'node:zlib';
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
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeNotificationRowsForDownTest } from './helpers/notification-rows.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Live data L2 added live_version to balance rows; the earlier queries do not have it. */
const withoutVersion = <T extends { live_version: string }>(row: T): Omit<T, 'live_version'> => {
  const copy: Partial<T> = { ...row };
  delete copy.live_version;
  return copy as Omit<T, 'live_version'>;
};
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

/**
 * ADR-0021 / performance audit 2026-12, batch 1: paged ledger (A1), query
 * rewrites (B1), purchases / PO / pack variant display fields and paging
 * (A2-A4), indexes migration, ETag and compression on the real stack.
 */
describe('Performance batch 1 (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `perf_b1_test_${suffix}`;
  const role = `perf_b1_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const items = new PgItemRepository(runtime);
  const brands = new PgBrandRepository(runtime);
  const packs = new PgPackVariantRepository(runtime);
  const suppliers = new PgSupplierRepository(runtime);
  const purchases = new PgPurchaseRecordRepository(runtime);
  const locations = new PgStockLocationRepository(runtime);
  const stock = new PgStockRepository(runtime);
  const transfers = new PgStockTransferRepository(runtime);
  const pos = new PgPurchaseOrderRepository(runtime);
  const owner: AuthContext = { userId: 'owner-a', role: 'OWNER', branchId: 'branch-a' };
  const ownerB: AuthContext = { userId: 'owner-b', role: 'OWNER', branchId: 'branch-b' };
  // Mahir 4.6 (contract 8): an adjustment is a document written by a real user row; the Owner of branch-a as such a row.
  const adjuster: AuthContext = { ...owner, userId: randomUUID() };
  const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;
  let tinId = '';

  function buildTestApp(auth: AuthContext) {
    return buildApp({
      repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: brands, packVariantRepository: packs,
      supplierRepository: suppliers, purchaseRecordRepository: purchases, stockLocationRepository: locations,
      stockRepository: stock, goodsReceiptRepository: new PgGoodsReceiptRepository(runtime), purchaseOrderRepository: pos,
      stockTransferRepository: transfers, authProvider: async () => withRoleDefaults(auth),
    });
  }
  async function product(name = uniq('Ghee'), auth: AuthContext = owner) {
    const item = await items.create({ item_name: name, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' }, auth);
    const brand = await brands.create({ name: uniq('Brand') }, auth);
    const pack = (await packs.create({ item_id: item.id, brand_id: brand.id, pack_uom_id: tinId, conversion_factor: '16' }, auth))!;
    return { item, brand, pack };
  }
  const store = (auth: AuthContext = owner, location_type: 'STORE' | 'KITCHEN' = 'STORE') =>
    locations.create({ name: uniq(location_type === 'STORE' ? 'Store' : 'Kitchen'), location_type }, auth);
  async function today() {
    return (await admin.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  }
  async function pageAll(app: ReturnType<typeof buildTestApp>, url: string, startCursor?: string) {
    const pages: { id: string }[][] = [];
    let cursor: string | undefined = startCursor;
    for (let guard = 0; guard < 100; guard++) {
      const separator = url.includes('?') ? '&' : '?';
      const response = await app.inject({ method: 'GET', url: cursor ? `${url}${separator}cursor=${cursor}` : url });
      expect(response.statusCode, response.body).toBe(200);
      pages.push(response.json());
      const next = response.headers['x-next-cursor'];
      expect(response.headers['x-result-truncated']).toBe(next ? 'true' : undefined);
      if (typeof next !== 'string') return pages;
      cursor = next;
    }
    throw new Error('paging did not end');
  }

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await insertUserRow(admin, adjuster.userId, 'OWNER', 'branch-a');
    tinId = (await admin.query(`SELECT id FROM uom_master WHERE name = 'TIN'`)).rows[0].id;
  });
  afterAll(async () => { await runtime.end(); await admin.end(); });

  describe('A1 stock ledger movements: keyset paging on ledger_seq, server filters, display fields', () => {
    it('pages newest first without gaps or repeats, also while new movements are added', async () => {
      const app = buildTestApp(owner);
      try {
        const { item } = await product(uniq('Paging Rice'));
        const location = await store();
        await stock.createOpening({ item_id: item.id, location_id: location.id, quantity: '5' }, owner);
        for (let i = 1; i <= 6; i++) {
          await stock.createAdjustment({ item_id: item.id, location_id: location.id, quantity_delta: String(i), reason: `Paging ${i}` }, adjuster);
        }
        const url = `/api/inventory/stock/movements?item_id=${item.id}&limit=3`;
        const first = await app.inject({ method: 'GET', url });
        expect(first.json()).toHaveLength(3);
        const firstRow = first.json()[0];
        expect(firstRow).toMatchObject({
          item_id: item.id, item_code: item.item_code, item_name: item.item_name, base_uom: 'KG',
          location_id: location.id, location_name: location.name, movement_type: 'ADJUSTMENT', reason: 'Paging 6', quantity_delta: '6.000000',
        });
        expect(firstRow.ledger_seq).toMatch(/^\d+$/);
        // A movement written after page 1 was read appears on a reload, never inside the following pages.
        await stock.createAdjustment({ item_id: item.id, location_id: location.id, quantity_delta: '1', reason: 'Late' }, adjuster);
        const rest = await pageAll(app, url, first.headers['x-next-cursor'] as string);
        const rows = [first.json(), ...rest].flat() as { id: string; ledger_seq: string; reason: string | null }[];
        expect(rows).toHaveLength(7);
        expect(new Set(rows.map(r => r.id)).size).toBe(7);
        const seqs = rows.map(r => BigInt(r.ledger_seq));
        expect([...seqs].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))).toEqual(seqs);
        expect(rows.map(r => r.reason)).not.toContain('Late');
        expect(rows.at(-1)).toMatchObject({ reason: null });
        // The default page is 100; the whole small history comes back with no cursor.
        const all = await app.inject({ method: 'GET', url: `/api/inventory/stock/movements?item_id=${item.id}` });
        expect(all.json()).toHaveLength(8);
        expect(all.headers['x-next-cursor']).toBeUndefined();
      } finally { await app.close(); }
    });

    it('filters by type, location, item search and business date on the server', async () => {
      const app = buildTestApp(owner);
      try {
        const name = uniq('Filter Saffron');
        const { item } = await product(name);
        const from = await store();
        const to = await store(owner, 'KITCHEN');
        await stock.createOpening({ item_id: item.id, location_id: from.id, quantity: '10' }, owner);
        await stock.createAdjustment({ item_id: item.id, location_id: from.id, quantity_delta: '-1', reason: 'Spilled' }, adjuster);
        await transfers.send({ from_location_id: from.id, to_location_id: to.id, lines: [{ item_id: item.id, quantity: '2' }] }, owner);
        const get = async (query: string) => {
          const response = await app.inject({ method: 'GET', url: `/api/inventory/stock/movements?${query}` });
          expect(response.statusCode, response.body).toBe(200);
          return response.json() as { movement_type: string; location_id: string; item_id: string }[];
        };
        expect((await get(`item_id=${item.id}&movement_type=ADJUSTMENT,OPENING`)).map(r => r.movement_type)).toEqual(['ADJUSTMENT', 'OPENING']);
        expect((await get(`item_id=${item.id}&location_id=${from.id}`)).map(r => r.movement_type)).toEqual(['TRANSFER_OUT', 'ADJUSTMENT', 'OPENING']);
        expect((await get(`location_id=${to.id}`))).toEqual([]);
        const bySearch = await get(`search=${encodeURIComponent(name.toLowerCase())}`);
        expect(bySearch.map(r => r.item_id)).toEqual([item.id, item.id, item.id]);
        expect(await get(`search=${encodeURIComponent(item.item_code)}&movement_type=TRANSFER_OUT`)).toHaveLength(1);
        const day = await today();
        expect(await get(`item_id=${item.id}&date_from=${day}&date_to=${day}`)).toHaveLength(3);
        expect(await get(`item_id=${item.id}&date_from=2000-01-01&date_to=2000-01-31`)).toEqual([]);
        for (const bad of ['limit=0', 'limit=501', 'cursor=not-a-cursor', `cursor=${Buffer.from('["x"]').toString('base64url')}`,
          'movement_type=SPOILAGE', 'date_from=2026-02-30', 'date_from=2026-12-09&date_to=2026-12-01', 'search=a&search=b',
          `cursor=${Buffer.from('["s","9999999999999999999"]').toString('base64url')}`,
          `cursor=${Buffer.from(`["t","2026-13-40 99:99:99+00","${randomUUID()}"]`).toString('base64url')}`]) {
          const response = await app.inject({ method: 'GET', url: `/api/inventory/stock/movements?${bad}` });
          expect({ bad, status: response.statusCode, error: response.json().error }).toEqual({ bad, status: 400, error: 'VALIDATION_ERROR' });
        }
      } finally { await app.close(); }
    });

    it('never pages into another branch', async () => {
      const { item } = await product(uniq('Branch Item'), ownerB);
      const location = await store(ownerB);
      await stock.createOpening({ item_id: item.id, location_id: location.id, quantity: '1' }, ownerB);
      const page = await stock.listMovements({ item_id: item.id, limit: 100 }, owner);
      expect(page).toEqual({ rows: [], next_cursor: null });
      expect((await stock.listMovements({ search: item.item_code, limit: 100 }, owner)).rows).toEqual([]);
    });

    it('pages rows written before ledger_seq existed after every numbered row, by time', async () => {
      const { item } = await product(uniq('Legacy Item'));
      const location = await store();
      await stock.createOpening({ item_id: item.id, location_id: location.id, quantity: '1' }, owner);
      // Simulate rows from before migration 202612090040: the stamping trigger is off for three inserts. Such rows are also
      // older than Mahir 4.6 (202612310450), whose "posting of an approved adjustment" check never ran for them: off as well.
      await admin.query('ALTER TABLE stock_movement DISABLE TRIGGER stock_movement_zz_ledger_seq');
      await admin.query('ALTER TABLE stock_movement DISABLE TRIGGER stock_movement_adjustment_linked');
      try {
        for (const [i, minutes] of [[1, 30], [2, 20], [3, 10]] as const) {
          await admin.query(
            `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at)
             VALUES ($1, $2, $3, 'ADJUSTMENT', 1, $4, now() - make_interval(days => 400, mins => $5))`,
            [randomUUID(), item.id, location.id, `Legacy ${i}`, minutes],
          );
        }
      } finally {
        await admin.query('ALTER TABLE stock_movement ENABLE TRIGGER stock_movement_zz_ledger_seq');
        await admin.query('ALTER TABLE stock_movement ENABLE TRIGGER stock_movement_adjustment_linked');
      }
      await stock.createAdjustment({ item_id: item.id, location_id: location.id, quantity_delta: '1', reason: 'New' }, adjuster);
      const app = buildTestApp(owner);
      try {
        const rows = (await pageAll(app, `/api/inventory/stock/movements?item_id=${item.id}&limit=1`)).flat() as unknown as
          { reason: string | null; ledger_seq: string | null }[];
        expect(rows.map(r => r.reason)).toEqual(['New', null, 'Legacy 3', 'Legacy 2', 'Legacy 1']);
        expect(rows.slice(2).every(r => r.ledger_seq === null)).toBe(true);
        const twoPages = await pageAll(app, `/api/inventory/stock/movements?item_id=${item.id}&limit=3`);
        expect(twoPages.map(page => page.length)).toEqual([3, 2]);
      } finally { await app.close(); }
    });
  });

  describe('E: opening and adjustment answers carry the balance after the save', () => {
    it('balance_after includes movements written by others in between (read under the pair lock)', async () => {
      const app = buildTestApp(adjuster);
      try {
        const { item } = await product(uniq('Balance After'));
        const location = await store();
        const opened = await app.inject({ method: 'POST', url: '/api/inventory/stock/opening', payload: { item_id: item.id, location_id: location.id, quantity: '5' } });
        expect(opened.json()).toMatchObject({ quantity_delta: '5.000000', balance_after: '5.000000' });
        // Someone else adds 2 meanwhile (this screen still shows 5).
        await stock.createAdjustment({ item_id: item.id, location_id: location.id, quantity_delta: '2', reason: 'Other device' }, adjuster);
        const adjusted = await app.inject({ method: 'POST', url: '/api/inventory/stock/adjustments', payload: { item_id: item.id, location_id: location.id, quantity_delta: '-1', reason: 'Spilled' } });
        expect(adjusted.statusCode, adjusted.body).toBe(201);
        expect(adjusted.json()).toMatchObject({ quantity_delta: '-1.000000', balance_after: '6.000000' });
        expect((await stock.listBalances({ item_id: item.id, location_id: location.id }, owner))[0]?.quantity).toBe('6.000000');
      } finally { await app.close(); }
    });
  });

  describe('search matches %, _ and \\ literally (purchases, purchase orders, pack variants)', () => {
    it('a search for "%" or "_" finds only names that contain that character', async () => {
      const app = buildTestApp(owner);
      try {
        const tag = randomUUID().slice(0, 6);
        const special = await product(`Lit${tag} 50% Ghee_A`);
        const plain = await product(`Lit${tag} 50 Ghee A`);
        const supSpecial = await suppliers.create({ name: `Sup${tag} 10%_off`, type: 'CASH' }, owner);
        const supPlain = await suppliers.create({ name: `Sup${tag} 10 off`, type: 'CASH' }, owner);
        for (const [p, sup] of [[special, supSpecial], [plain, supPlain]] as const) {
          const res = await app.inject({ method: 'POST', url: '/api/inventory/purchases', payload: {
            supplier_id: sup.id, item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, quantity: '1', rate: '10', purchase_date: '2026-03-01',
          } });
          expect(res.statusCode, res.body).toBe(201);
          const po = await app.inject({ method: 'POST', url: '/api/inventory/purchase-orders', payload: {
            supplier_id: sup.id, order_date: '2026-03-01', lines: [{ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, ordered_quantity: '1' }],
          } });
          expect(po.statusCode, po.body).toBe(201);
        }
        const names = async (url: string, field: string) =>
          ((await app.inject({ method: 'GET', url })).json() as Record<string, string>[]).map(row => row[field]);
        for (const term of [`${tag} 50%`, `${tag} 50% Ghee_`, `Ghee_A`]) {
          const q = encodeURIComponent(term);
          expect(await names(`/api/inventory/purchases?search=${q}`, 'item_name'), term).toEqual([special.item.item_name]);
          expect(await names(`/api/inventory/pack-variants?search=${q}`, 'item_name'), term).toEqual([special.item.item_name]);
        }
        for (const term of [`${tag} 10%`, `10%_off`, `${tag} 10%_`]) {
          expect(await names(`/api/inventory/purchase-orders?search=${encodeURIComponent(term)}`, 'supplier_name'), term).toEqual([supSpecial.name]);
        }
        // Without escaping, "%" and "_" would be wildcards and also match the plain names.
        expect(await names(`/api/inventory/purchases?search=${encodeURIComponent(`Lit${tag}`)}`, 'item_name')).toHaveLength(2);
        expect(await names(`/api/inventory/purchases?search=${encodeURIComponent('\\')}&item_id=${plain.item.id}`, 'item_name')).toEqual([]);
      } finally { await app.close(); }
    });
  });

  describe('B1 balance and minus-stock queries return exactly the rows of the earlier queries', () => {
    // The pre-B1 SQL, kept here as the reference (performance audit 3.2 Q2 / Q3).
    const OLD_BALANCES = `SELECT sm.item_id, im.item_code, im.item_name, um.name AS base_uom,
              sm.location_id, sl.name AS location_name, sum(sm.quantity_delta)::text AS quantity
       FROM stock_movement sm
       JOIN stock_location sl ON sl.id = sm.location_id
       JOIN item_master im ON im.id = sm.item_id
       JOIN uom_master um ON um.id = im.base_uom_id
       WHERE sl.branch_id = $1 AND im.branch_id = $1
         AND ($2::uuid IS NULL OR sm.item_id = $2) AND ($3::uuid IS NULL OR sm.location_id = $3)
       GROUP BY sm.item_id, im.item_code, im.item_name, um.name, sm.location_id, sl.name
       ORDER BY sl.name, im.item_name`;
    const OLD_NEGATIVE = `WITH m AS (
         SELECT sm.id, sm.item_id, sm.location_id, sm.movement_type, sm.quantity_delta, sm.created_at,
                sum(sm.quantity_delta) OVER w AS running, row_number() OVER w AS seq
         FROM stock_movement sm
         JOIN stock_location sl ON sl.id = sm.location_id
         JOIN item_master im ON im.id = sm.item_id
         WHERE sl.branch_id = $1 AND im.branch_id = $1
         WINDOW w AS (PARTITION BY sm.item_id, sm.location_id ORDER BY sm.created_at, sm.id)
       ), pair AS (
         SELECT item_id, location_id, max(seq) AS last_seq,
                COALESCE(max(seq) FILTER (WHERE running >= 0), 0) AS last_ok_seq
         FROM m GROUP BY item_id, location_id
       )
       SELECT p.item_id, im.item_code, im.item_name, um.name AS base_uom, p.location_id, sl.name AS location_name,
              last.running::text AS quantity, first_neg.created_at AS negative_since,
              last.id AS last_id, last.movement_type AS last_type, last.quantity_delta::text AS last_delta, last.created_at AS last_at
       FROM pair p
       JOIN m last ON last.item_id = p.item_id AND last.location_id = p.location_id AND last.seq = p.last_seq
       JOIN m first_neg ON first_neg.item_id = p.item_id AND first_neg.location_id = p.location_id AND first_neg.seq = p.last_ok_seq + 1
       JOIN item_master im ON im.id = p.item_id
       JOIN uom_master um ON um.id = im.base_uom_id
       JOIN stock_location sl ON sl.id = p.location_id
       WHERE last.running < 0
       ORDER BY first_neg.created_at, sl.name, im.item_name`;

    it('balances (all, per item, per location) and negative balances match, with runs that dip, recover and dip again', async () => {
      const a = await product(uniq('Cmp Oil'));
      const b = await product(uniq('Cmp Salt'));
      const from = await store();
      const kitchen = await store(owner, 'KITCHEN');
      await stock.createOpening({ item_id: a.item.id, location_id: from.id, quantity: '1' }, owner);
      await stock.createOpening({ item_id: b.item.id, location_id: from.id, quantity: '4' }, owner);
      // a: 1 -> -2 (negative) -> +5 back up -> -1 (negative again): the current run starts at the last send.
      await transfers.send({ from_location_id: from.id, to_location_id: kitchen.id, confirmNegative: true, lines: [{ item_id: a.item.id, quantity: '3' }] }, owner);
      await stock.createAdjustment({ item_id: a.item.id, location_id: from.id, quantity_delta: '5', reason: 'Found' }, adjuster);
      await transfers.send({ from_location_id: from.id, to_location_id: kitchen.id, confirmNegative: true, lines: [{ item_id: a.item.id, quantity: '4' }] }, owner);
      // b: stays positive.
      await transfers.send({ from_location_id: from.id, to_location_id: kitchen.id, lines: [{ item_id: b.item.id, quantity: '1' }] }, owner);
      // Another branch's negative pair must not appear.
      const other = await product(uniq('Other Branch'), ownerB);
      const otherFrom = await store(ownerB);
      const otherTo = await store(ownerB, 'KITCHEN');
      await stock.createOpening({ item_id: other.item.id, location_id: otherFrom.id, quantity: '1' }, ownerB);
      await transfers.send({ from_location_id: otherFrom.id, to_location_id: otherTo.id, confirmNegative: true, lines: [{ item_id: other.item.id, quantity: '2' }] }, ownerB);

      for (const [itemId, locationId] of [[null, null], [a.item.id, null], [null, from.id], [b.item.id, kitchen.id]]) {
        const old = (await admin.query(OLD_BALANCES, [owner.branchId, itemId, locationId])).rows;
        const now = await stock.listBalances({ ...(itemId ? { item_id: itemId } : {}), ...(locationId ? { location_id: locationId } : {}) }, owner);
        // Live data L2 adds live_version (the pair's highest ledger number); the other columns are unchanged.
        expect(now.map(row => withoutVersion(row))).toEqual(old);
        expect(now.every(row => /^\d+$/.test(row.live_version))).toBe(true);
      }
      const oldNegative = (await admin.query(OLD_NEGATIVE, [owner.branchId])).rows.map(
        ({ negative_since, last_id, last_type, last_delta, last_at, ...balance }) => ({
          ...balance, negative_since: negative_since.toISOString(),
          last_movement: { id: last_id, movement_type: last_type, quantity_delta: last_delta, created_at: last_at.toISOString() },
        }),
      );
      const negative = await stock.listNegativeBalances(owner);
      expect(negative.map(row => withoutVersion(row))).toEqual(oldNegative);
      const mine = negative.find(row => row.item_id === a.item.id);
      expect(mine).toMatchObject({ location_id: from.id, quantity: '-1.000000', last_movement: { movement_type: 'TRANSFER_OUT', quantity_delta: '-4.000000' } });
      expect(negative.map(row => row.item_id)).not.toContain(other.item.id);
    });
  });

  describe('A2 purchases: display fields, optional paging, server filters, summary header', () => {
    it('returns display fields on create and list, pages with a cursor, filters and sends the summary', async () => {
      const app = buildTestApp(owner);
      try {
        const p = await product(uniq('Purchase Item'));
        const sup = await suppliers.create({ name: uniq('Metro Cash'), type: 'CASH' }, owner);
        const other = await suppliers.create({ name: uniq('Other Supplier'), type: 'CREDIT' }, owner);
        const created = [];
        for (const [i, date] of ['2026-01-01', '2026-01-02', '2026-01-02', '2026-01-03'].entries()) {
          const res = await app.inject({ method: 'POST', url: '/api/inventory/purchases', payload: {
            supplier_id: i === 3 ? other.id : sup.id, item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id,
            quantity: '2', rate: String(100 + i), purchase_date: date,
          } });
          expect(res.statusCode, res.body).toBe(201);
          created.push(res.json());
        }
        expect(created[0]).toMatchObject({
          supplier_name: sup.name, item_code: p.item.item_code, item_name: p.item.item_name, base_uom: 'KG',
          brand_name: p.brand.name, pack_uom_name: 'TIN', conversion_factor: '16.000000', rate: '100.000000',
        });
        const url = `/api/inventory/purchases?item_id=${p.item.id}`;
        const whole = await app.inject({ method: 'GET', url });
        expect(whole.headers['x-next-cursor']).toBeUndefined();
        expect(whole.json().map((r: { rate: string }) => r.rate)).toEqual(['103.000000', '102.000000', '101.000000', '100.000000']);
        expect(whole.json()[0]).toEqual(created[3]);
        const paged = await pageAll(app, `${url}&limit=1`);
        expect(paged.flat().map(r => r.id)).toEqual(whole.json().map((r: { id: string }) => r.id));
        const filtered = await app.inject({ method: 'GET', url: `${url}&supplier_id=${sup.id}&date_from=2026-01-02&date_to=2026-01-02` });
        expect(filtered.json().map((r: { rate: string }) => r.rate)).toEqual(['102.000000', '101.000000']);
        const searched = await app.inject({ method: 'GET', url: `/api/inventory/purchases?search=${encodeURIComponent(other.name.toUpperCase())}` });
        expect(searched.json().map((r: { id: string }) => r.id)).toEqual([created[3].id]);
        expect((await app.inject({ method: 'GET', url: `/api/inventory/purchases?search=${encodeURIComponent(p.brand.name)}` })).json()).toHaveLength(4);
        const withSummary = await app.inject({ method: 'GET', url: '/api/inventory/purchases?limit=2&summary=true' });
        expect(withSummary.json()).toHaveLength(2);
        const summary = JSON.parse(withSummary.headers['x-purchase-summary'] as string);
        const totals = (await admin.query(`SELECT count(*)::int AS n FROM purchase_record pr JOIN item_master im ON im.id = pr.item_id WHERE im.branch_id = 'branch-a'`)).rows[0];
        expect(summary).toMatchObject({ record_count: totals.n, latest: { purchase_date: withSummary.json()[0].purchase_date, rate: withSummary.json()[0].rate } });
        expect(summary.item_count).toBeGreaterThanOrEqual(1);
        expect(summary.supplier_count).toBeGreaterThanOrEqual(2);
        expect((await app.inject({ method: 'GET', url: '/api/inventory/purchases?limit=2' })).headers['x-purchase-summary']).toBeUndefined();
        // Another branch sees none of it.
        expect((await purchases.list({ item_id: p.item.id }, ownerB)).rows).toEqual([]);
        expect(await purchases.summary(ownerB)).toEqual({ record_count: 0, item_count: 0, pack_variant_count: 0, supplier_count: 0, latest: null });
      } finally { await app.close(); }
    });
  });

  describe('A3 purchase orders: labels on the detail, paged list with filters', () => {
    it('labels every line and the supplier, and pages / filters the list', async () => {
      const app = buildTestApp(owner);
      try {
        const p = await product(uniq('PO Item'));
        const sup = await suppliers.create({ name: uniq('PO Supplier'), type: 'CREDIT' }, owner);
        const ids: string[] = [];
        for (const date of ['2026-02-01', '2026-02-02', '2026-02-03']) {
          const res = await app.inject({ method: 'POST', url: '/api/inventory/purchase-orders', payload: {
            supplier_id: sup.id, order_date: date, lines: [{ item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, ordered_quantity: '3' }],
          } });
          expect(res.statusCode, res.body).toBe(201);
          expect(res.json()).toMatchObject({ supplier_name: sup.name });
          expect(res.json().lines[0]).toMatchObject({
            item_code: p.item.item_code, item_name: p.item.item_name, base_uom: 'KG', brand_name: p.brand.name, pack_uom_name: 'TIN', conversion_factor: '16.000000',
          });
          ids.push(res.json().id);
        }
        const detail = (await app.inject({ method: 'GET', url: `/api/inventory/purchase-orders/${ids[0]}` })).json();
        expect(detail).toMatchObject({ supplier_name: sup.name, lines: [{ item_name: p.item.item_name, brand_name: p.brand.name }] });
        const cancelled = (await app.inject({ method: 'POST', url: `/api/inventory/purchase-orders/${ids[0]}/cancel`, payload: { reason: 'Not needed' } })).json();
        expect(cancelled).toMatchObject({ status: 'CANCELLED', supplier_name: sup.name, lines: [{ item_name: p.item.item_name }] });
        const url = `/api/inventory/purchase-orders?supplier_id=${sup.id}`;
        const paged = await pageAll(app, `${url}&limit=2`);
        expect(paged.map(page => page.length)).toEqual([2, 1]);
        expect(paged.flat().map(r => r.id)).toEqual([...ids].reverse());
        expect((await app.inject({ method: 'GET', url: `${url}&status=ISSUED` })).json().map((r: { id: string }) => r.id)).toEqual([ids[2], ids[1]]);
        expect((await app.inject({ method: 'GET', url: `${url}&date_from=2026-02-02&date_to=2026-02-02` })).json()).toHaveLength(1);
        const number = detail.po_number as string;
        expect((await app.inject({ method: 'GET', url: `/api/inventory/purchase-orders?search=${number}` })).json().map((r: { id: string }) => r.id)).toEqual([ids[0]]);
        const counted = await app.inject({ method: 'GET', url: `${url}&limit=1&summary=true` });
        const counts = JSON.parse(counted.headers['x-purchase-order-summary'] as string);
        const expected = (await admin.query(`SELECT status, count(*)::int AS n FROM purchase_order WHERE branch_id = 'branch-a' GROUP BY status`)).rows;
        expect(Object.keys(counts).sort()).toEqual(['CANCELLED', 'CLOSED', 'ISSUED', 'PARTIALLY_RECEIVED', 'RECEIVED']);
        for (const row of expected) expect(counts[row.status]).toBe(row.n);
        expect(await pos.statusCounts(ownerB)).toEqual({ ISSUED: 0, PARTIALLY_RECEIVED: 0, RECEIVED: 0, CLOSED: 0, CANCELLED: 0 });
        // Without limit / cursor: the whole list, no cursor header (the receive dialog relies on it).
        const whole = await app.inject({ method: 'GET', url: '/api/inventory/purchase-orders' });
        expect(whole.headers['x-next-cursor']).toBeUndefined();
        expect(whole.json().length).toBeGreaterThanOrEqual(3);
      } finally { await app.close(); }
    });
  });

  describe('A4 pack variants: display fields, optional paging and filters', () => {
    it('names item, brand and units on list, create and edit; pages and filters', async () => {
      const app = buildTestApp(owner);
      try {
        const name = uniq('Pack Item');
        const p = await product(name);
        const second = (await packs.create({ item_id: p.item.id, brand_id: p.brand.id, pack_uom_id: tinId, conversion_factor: '5' }, owner))!;
        expect(second).toMatchObject({ item_name: name, item_code: p.item.item_code, base_uom: 'KG', item_active: true, brand_name: p.brand.name, brand_active: true, pack_uom_name: 'TIN', pack_uom_active: true });
        const edited = await app.inject({ method: 'PATCH', url: `/api/inventory/pack-variants/${second.id}`, payload: { active: false } });
        expect(edited.json()).toMatchObject({ id: second.id, active: false, item_name: name, brand_name: p.brand.name });
        const url = `/api/inventory/pack-variants?item_id=${p.item.id}`;
        expect((await app.inject({ method: 'GET', url })).json().map((v: { id: string }) => v.id)).toEqual([p.pack.id, second.id]);
        expect((await pageAll(app, `${url}&limit=1`)).flat().map(v => v.id)).toEqual([p.pack.id, second.id]);
        expect((await app.inject({ method: 'GET', url: `${url}&active=true` })).json().map((v: { id: string }) => v.id)).toEqual([p.pack.id]);
        expect((await app.inject({ method: 'GET', url: `/api/inventory/pack-variants?search=${encodeURIComponent(name)}` })).json()).toHaveLength(2);
        expect((await app.inject({ method: 'GET', url: `/api/inventory/pack-variants?brand_id=${p.brand.id}&limit=500` })).json()).toHaveLength(2);
        expect((await app.inject({ method: 'GET', url: '/api/inventory/pack-variants?active=yes' })).statusCode).toBe(400);
        // An unknown cursor id is an empty page, never another branch's rows.
        const unknown = Buffer.from(JSON.stringify([randomUUID()])).toString('base64url');
        expect((await app.inject({ method: 'GET', url: `/api/inventory/pack-variants?cursor=${unknown}` })).json()).toEqual([]);
        expect(await packs.list(ownerB, { item_id: p.item.id })).toEqual([]);
        // A cursor naming another branch's pack variant is an empty page, never a position in this branch's list.
        const other = await product(uniq('Other Branch Pack'), ownerB);
        const foreign = Buffer.from(JSON.stringify([other.pack.id])).toString('base64url');
        expect((await app.inject({ method: 'GET', url: `/api/inventory/pack-variants?cursor=${foreign}` })).json()).toEqual([]);
        expect(await packs.list(owner, { after_id: other.pack.id })).toEqual([]);
      } finally { await app.close(); }
    });
  });

  describe('D / G on the real stack', () => {
    it('answers 304 for an unchanged master list and a new ETag after a change; compresses large bodies', async () => {
      const app = buildTestApp(owner);
      try {
        const first = await app.inject({ method: 'GET', url: '/api/inventory/uoms' });
        const etag = first.headers.etag as string;
        expect(etag).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
        expect(first.headers['cache-control']).toBe('private, no-cache');
        const again = await app.inject({ method: 'GET', url: '/api/inventory/uoms', headers: { 'if-none-match': etag } });
        expect(again.statusCode).toBe(304);
        expect(again.body).toBe('');
        await brands.create({ name: uniq('Fresh Brand') }, owner);
        const brandsFirst = await app.inject({ method: 'GET', url: '/api/inventory/brands' });
        await brands.create({ name: uniq('Newer Brand') }, owner);
        const brandsAfter = await app.inject({ method: 'GET', url: '/api/inventory/brands', headers: { 'if-none-match': brandsFirst.headers.etag as string } });
        expect(brandsAfter.statusCode).toBe(200);
        expect(brandsAfter.headers.etag).not.toBe(brandsFirst.headers.etag);
        const compressed = await app.inject({ method: 'GET', url: '/api/inventory/uoms', headers: { 'accept-encoding': 'gzip, deflate, br' } });
        expect(compressed.headers['content-encoding']).toBe('br');
        expect(JSON.parse(brotliDecompressSync(compressed.rawPayload).toString('utf8'))).toEqual(first.json());
        expect(compressed.headers.etag).toBe(etag);
      } finally { await app.close(); }
    });
  });

  it('the index migration rolls back (after the later P1a migration) and forward cleanly', async () => {
    const names = ['stock_movement_location_seq_idx', 'stock_movement_item_seq_idx', 'stock_movement_legacy_order_idx',
      'purchase_record_list_idx', 'purchase_record_supplier_list_idx', 'purchase_order_branch_status_list_idx'];
    const present = async () => (await admin.query(`SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2) ORDER BY 1`, [schema, names])).rows.map(r => r.indexname);
    expect(await present()).toEqual([...names].sort());
    // P1a (202612100010, newer) may hold outbox events written by the hooks here: clear them, roll it back first.
    await removeNotificationRowsForDownTest(admin);
    await runAuthoritativeMigrateDownTo(connectionString, schema, '202612090060_perf_list_indexes');
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await present()).toEqual([]);
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await present()).toEqual([...names].sort());
  }, 120_000);
});
