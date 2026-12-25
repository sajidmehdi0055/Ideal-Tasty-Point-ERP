import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { PoolClient } from 'pg';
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
import type { StockTransfer } from '../../src/inventory/domain/stock-transfer.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { insertUserRow } from './helpers/user-row.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { removeLiveDataRowsForDownTest, removeNotificationRowsForDownTest } from './helpers/notification-rows.js';
import { removeItemCostRowsForDownTest } from './helpers/item-cost-rows.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

/** Repositories over one pool (the schema's search_path is in the pool options). */
function repositories(pool: Pool) {
  return {
    items: new PgItemRepository(pool),
    brands: new PgBrandRepository(pool),
    packs: new PgPackVariantRepository(pool),
    suppliers: new PgSupplierRepository(pool),
    locations: new PgStockLocationRepository(pool),
    stock: new PgStockRepository(pool),
    receipts: new PgGoodsReceiptRepository(pool),
    transfers: new PgStockTransferRepository(pool),
  };
}

const owner: AuthContext = withRoleDefaults({ userId: 'owner-a', role: 'OWNER', branchId: 'branch-a' });
const managerA: AuthContext = withRoleDefaults({ userId: 'manager-a', role: 'MANAGER', branchId: 'branch-a' });
const managerB: AuthContext = withRoleDefaults({ userId: 'manager-b', role: 'MANAGER', branchId: 'branch-b' });
const keeperA: AuthContext = withRoleDefaults({ userId: 'keeper-a', role: 'STORE_KEEPER', branchId: 'branch-a' });
// Mahir 4.6 (contract 8): an adjustment is a document written by a real user row; the Owner of branch-a as such a row.
const adjuster: AuthContext = { ...owner, userId: randomUUID() };
const uniq = (label: string) => `${label} ${randomUUID().slice(0, 8)}`;

describe('ADR-0018 negative stock on transfers (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `inv_neg_test_${suffix}`;
  const role = `inv_neg_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const runtime = new Pool({ connectionString, options: `-c search_path=${schema} -c role=${role}`, max: 12 });
  const { items, brands, packs, suppliers, locations, stock, receipts, transfers } = repositories(runtime);

  function buildTestApp(auth: AuthContext) {
    return buildApp({
      repository: items, uomRepository: new PgUomRepository(runtime), brandRepository: brands, packVariantRepository: packs,
      supplierRepository: suppliers, purchaseRecordRepository: new PgPurchaseRecordRepository(runtime), stockLocationRepository: locations,
      stockRepository: stock, goodsReceiptRepository: receipts, purchaseOrderRepository: new PgPurchaseOrderRepository(runtime),
      stockTransferRepository: transfers, authProvider: async () => withRoleDefaults(auth),
    });
  }
  const item = (auth: AuthContext = owner) =>
    items.create({ item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, auth);
  const loc = (type: 'STORE' | 'KITCHEN' = 'STORE', auth: AuthContext = owner) => locations.create({ name: uniq(type), location_type: type }, auth);
  async function stocked(qty = '4', auth: AuthContext = owner) {
    const i = await item(auth);
    const from = await loc('STORE', auth);
    const to = await loc('KITCHEN', auth);
    await stock.createOpening({ item_id: i.id, location_id: from.id, quantity: qty }, auth);
    return { i, from, to };
  }
  const send = (from: string, to: string, itemId: string, quantity: string, confirmNegative?: boolean, auth: AuthContext = owner) =>
    transfers.send({ from_location_id: from, to_location_id: to, lines: [{ item_id: itemId, quantity }], ...(confirmNegative === undefined ? {} : { confirmNegative }) }, auth);
  async function balance(itemId: string, locationId: string) {
    return (await stock.listBalances({ item_id: itemId, location_id: locationId }, owner))[0]?.quantity;
  }
  const count = async (table: string, where = 'true', params: unknown[] = []) =>
    Number((await admin.query(`SELECT count(*) FROM ${table} WHERE ${where}`, params)).rows[0].count);
  const auditOf = async (transferId: string, action: string) =>
    (await admin.query('SELECT * FROM stock_transfer_audit WHERE stock_transfer_id=$1 AND action=$2', [transferId, action])).rows;
  const inTx = async (work: (c: PoolClient) => Promise<void>) => {
    const c = await admin.connect();
    try { await c.query('BEGIN'); await work(c); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  };

  beforeAll(async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
    await insertUserRow(admin, adjuster.userId, 'OWNER', 'branch-a');
  });
  afterAll(async () => { await runtime.end(); await admin.end(); });

  it('send into minus: 409 STOCK_WILL_GO_NEGATIVE with the line details and nothing written; confirmNegative saves and is audited (D-01, D-02)', async () => {
    const { i, from, to } = await stocked('4');
    const app = buildTestApp(managerA);
    try {
      const before = [await count('stock_transfer'), await count('stock_movement'), await count('stock_transfer_audit')];
      const payload = { from_location_id: from.id, to_location_id: to.id, lines: [{ item_id: i.id, quantity: '10' }] };
      const warned = await app.inject({ method: 'POST', url: '/api/inventory/transfers', payload });
      expect(warned.statusCode).toBe(409);
      expect(warned.json()).toEqual({
        error: 'STOCK_WILL_GO_NEGATIVE', message: expect.stringContaining(`Stock at ${from.name} will go below zero`),
        lines: [{ line_no: 1, item_id: i.id, item_code: i.item_code, item_name: i.item_name, base_uom: 'KG', location_id: from.id,
          location_name: from.name, current_balance: '4.000000', balance_after: '-6.000000' }],
      });
      const declined = await app.inject({ method: 'POST', url: '/api/inventory/transfers', payload: { ...payload, confirmNegative: false } });
      expect(declined.json().error).toBe('STOCK_WILL_GO_NEGATIVE');
      expect([await count('stock_transfer'), await count('stock_movement'), await count('stock_transfer_audit')]).toEqual(before);

      const saved = await app.inject({ method: 'POST', url: '/api/inventory/transfers', payload: { ...payload, confirmNegative: true } });
      expect(saved.statusCode).toBe(201);
      const t: StockTransfer = saved.json();
      expect(t.lines[0]).toMatchObject({ sent_quantity: '10.000000', excess_quantity: null, excess_movement_id: null });
      expect(await balance(i.id, from.id)).toBe('-6.000000');
      const [audit] = await auditOf(t.id, 'CREATE');
      expect(audit.after_data.negative_stock_confirmation).toEqual({
        confirmed_by: 'manager-a', confirmed_role: 'MANAGER',
        lines: [expect.objectContaining({ item_id: i.id, location_id: from.id, current_balance: '4.000000', balance_after: '-6.000000' })],
      });
      // A send that stays at zero or above needs no confirmation and records none.
      const other = await stocked('5');
      const plain = (await send(other.from.id, other.to.id, other.i.id, '5'))!;
      expect((await auditOf(plain.id, 'CREATE'))[0].after_data.negative_stock_confirmation).toBeUndefined();
      expect(await balance(other.i.id, other.from.id)).toBe('0.000000');
    } finally { await app.close(); }
  });

  it('NO_STOCK_RECORD when the item has no ledger entry at the source, even with confirmNegative (D-01, opening first)', async () => {
    const { from, to } = await stocked('4');
    const fresh = await item();
    const app = buildTestApp(owner);
    try {
      const res = await app.inject({ method: 'POST', url: '/api/inventory/transfers', payload: {
        from_location_id: from.id, to_location_id: to.id, confirmNegative: true, lines: [{ item_id: fresh.id, quantity: '1' }],
      } });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'NO_STOCK_RECORD', message: 'lines[0]: Enter opening stock for this item at this location first' });
    } finally { await app.close(); }
    expect(await balance(fresh.id, from.id)).toBeUndefined();
    // Opening stock is still possible afterwards (nothing was written before it).
    await expect(stock.createOpening({ item_id: fresh.id, location_id: from.id, quantity: '2' }, owner)).resolves.toMatchObject({ movement_type: 'OPENING' });
  });

  it('receive more than sent: TRANSFER_IN for the full quantity, TRANSFER_EXCESS_OUT at the source, reason kept, warning before minus (D-01, D-02)', async () => {
    const { i, from, to } = await stocked('4');
    const t = (await send(from.id, to.id, i.id, '4'))!;
    expect(await balance(i.id, from.id)).toBe('0.000000');
    const lineId = t.lines[0]!.id;
    await expect(transfers.receive(t.id, { lines: [{ line_id: lineId, received_quantity: '6' }] }, owner))
      .rejects.toMatchObject({ status: 400, code: 'VARIANCE_REASON_REQUIRED' });
    const body = { lines: [{ line_id: lineId, received_quantity: '6', variance_reason: 'Two extra bags in the van' }] };
    const movementsBefore = await count('stock_movement');
    await expect(transfers.receive(t.id, body, managerA)).rejects.toMatchObject({
      status: 409, code: 'STOCK_WILL_GO_NEGATIVE',
      details: { lines: [expect.objectContaining({ line_no: 1, location_id: from.id, current_balance: '0.000000', balance_after: '-2.000000' })] },
    });
    expect(await count('stock_movement')).toBe(movementsBefore);
    expect((await admin.query('SELECT status FROM stock_transfer WHERE id=$1', [t.id])).rows[0].status).toBe('SENT');

    const r = (await transfers.receive(t.id, { ...body, confirmNegative: true }, managerA))!;
    expect(r.status).toBe('RECEIVED');
    expect(r.lines[0]).toMatchObject({
      received_quantity: '6.000000', variance_quantity: '0.000000', excess_quantity: '2.000000', variance_reason: 'Two extra bags in the van',
    });
    const inMv = (await admin.query('SELECT * FROM stock_movement WHERE id=$1', [r.lines[0]!.in_movement_id])).rows[0];
    expect(inMv).toMatchObject({ movement_type: 'TRANSFER_IN', location_id: to.id, quantity_delta: '6.000000' });
    const exMv = (await admin.query('SELECT * FROM stock_movement WHERE id=$1', [r.lines[0]!.excess_movement_id])).rows[0];
    expect(exMv).toMatchObject({ movement_type: 'TRANSFER_EXCESS_OUT', item_id: i.id, location_id: from.id, quantity_delta: '-2.000000', reason: null });
    expect(await count('stock_movement_audit', 'stock_movement_id=$1', [exMv.id])).toBe(1);
    expect(await balance(i.id, to.id)).toBe('6.000000');
    expect(await balance(i.id, from.id)).toBe('-2.000000');
    const [audit] = await auditOf(t.id, 'RECEIVE');
    expect(audit.after_data.negative_stock_confirmation).toMatchObject({ confirmed_by: 'manager-a', lines: [{ balance_after: '-2.000000' }] });
    expect(audit.after_data.lines[0].excess_quantity).toBe('2.000000');

    // Excess that the source can cover needs no confirmation.
    const s2 = await stocked('10');
    const t2 = (await send(s2.from.id, s2.to.id, s2.i.id, '3'))!;
    const r2 = (await transfers.receive(t2.id, { lines: [{ line_id: t2.lines[0]!.id, received_quantity: '4.5', variance_reason: 'Counted again' }] }, owner))!;
    expect(r2.lines[0]).toMatchObject({ excess_quantity: '1.500000', variance_quantity: '0.000000' });
    expect(await balance(s2.i.id, s2.from.id)).toBe('5.500000');
    expect((await auditOf(t2.id, 'RECEIVE'))[0].after_data.negative_stock_confirmation).toBeUndefined();
    // The movements list shows the new type.
    const app = buildTestApp(owner);
    try {
      const mv = await app.inject({ method: 'GET', url: `/api/inventory/stock/movements?item_id=${s2.i.id}&location_id=${s2.from.id}` });
      expect(mv.json().map((m: { movement_type: string }) => m.movement_type)).toEqual(['TRANSFER_EXCESS_OUT', 'TRANSFER_OUT', 'OPENING']);
    } finally { await app.close(); }
  });

  it('a later receipt / adjustment / transfer in brings a negative balance back; adjustments still cannot go below zero or lower a negative balance', async () => {
    const { i, from, to } = await stocked('2');
    await send(from.id, to.id, i.id, '5', true);
    expect(await balance(i.id, from.id)).toBe('-3.000000');
    // Negative adjustment: refused (would lower a negative balance), at the API and in the trigger.
    await expect(stock.createAdjustment({ item_id: i.id, location_id: from.id, quantity_delta: '-0.000001', reason: 'x' }, adjuster))
      .rejects.toMatchObject({ status: 409, code: 'NEGATIVE_BALANCE' });
    // Positive adjustment: allowed even though the result is still below zero.
    await expect(stock.createAdjustment({ item_id: i.id, location_id: from.id, quantity_delta: '1', reason: 'Found one bag' }, adjuster))
      .resolves.toMatchObject({ movement_type: 'ADJUSTMENT' });
    expect(await balance(i.id, from.id)).toBe('-2.000000');
    // Opening stays the one first entry: it cannot be used to fill the gap.
    await expect(stock.createOpening({ item_id: i.id, location_id: from.id, quantity: '5' }, owner))
      .rejects.toMatchObject({ status: 409, code: 'OPENING_ALREADY_EXISTS' });
    // Goods receipt entered later: balance comes back automatically.
    const brand = await brands.create({ name: uniq('Brand') }, owner);
    const tin = (await admin.query(`SELECT id FROM uom_master WHERE name='TIN'`)).rows[0].id as string;
    const pack = (await packs.create({ item_id: i.id, brand_id: brand.id, pack_uom_id: tin, conversion_factor: '1.5' }, owner))!;
    const sup = await suppliers.create({ name: uniq('Al-Rehman Traders'), type: 'CREDIT' }, owner);
    const today = (await admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
    await receipts.create({ supplier_id: sup.id, location_id: from.id, receipt_date: today,
      lines: [{ item_id: i.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: '1', rate: '1500' }] }, owner);
    expect(await balance(i.id, from.id)).toBe('-0.500000');
    // A transfer in from another location brings it above zero.
    const other = await loc('STORE');
    await stock.createOpening({ item_id: i.id, location_id: other.id, quantity: '3' }, owner);
    const back = (await send(other.id, from.id, i.id, '3'))!;
    await transfers.receive(back.id, { lines: [{ line_id: back.lines[0]!.id, received_quantity: '3' }] }, owner);
    expect(await balance(i.id, from.id)).toBe('2.500000');
    await expect(stock.createAdjustment({ item_id: i.id, location_id: from.id, quantity_delta: '-2.500001', reason: 'x' }, adjuster))
      .rejects.toMatchObject({ code: 'NEGATIVE_BALANCE' });
    // Cancel of a confirmed minus send returns the stock (unchanged rule).
    const s = await stocked('1');
    const t = (await send(s.from.id, s.to.id, s.i.id, '4', true))!;
    expect(await balance(s.i.id, s.from.id)).toBe('-3.000000');
    await transfers.cancel(t.id, 'Wrong kitchen', owner);
    expect(await balance(s.i.id, s.from.id)).toBe('1.000000');
  });

  it('a location with a negative balance still holds stock and cannot be deactivated (D-01)', async () => {
    const { i, from, to } = await stocked('1');
    const t = (await send(from.id, to.id, i.id, '3', true))!;
    await transfers.receive(t.id, { lines: [{ line_id: t.lines[0]!.id, received_quantity: '3' }] }, owner);
    expect(await balance(i.id, from.id)).toBe('-2.000000');
    await expect(locations.update(from.id, { active: false }, owner)).rejects.toMatchObject({ status: 409, code: 'LOCATION_HAS_STOCK' });
  });

  it('database trigger is the final guard: only TRANSFER_OUT / TRANSFER_EXCESS_OUT may end below zero (direct SQL, schema owner)', async () => {
    const { i, from, to } = await stocked('1');
    const t = (await send(from.id, to.id, i.id, '3', true))!;
    expect(await balance(i.id, from.id)).toBe('-2.000000');
    const insert = (c: Pool | PoolClient, type: string, delta: string, locationId = from.id, reason: string | null = null, itemId = i.id) =>
      c.query('INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [randomUUID(), itemId, locationId, type, delta, reason]).then(r => r.rows[0].id as string);
    // Other outgoing movements: cannot lower a negative balance, nor end below zero from a positive one.
    await expect(insert(admin, 'ADJUSTMENT', '-1', from.id, 'x')).rejects.toThrow(/below zero/);
    const kitchen = await loc('KITCHEN');
    await stock.createOpening({ item_id: i.id, location_id: kitchen.id, quantity: '1' }, owner);
    await expect(insert(admin, 'ADJUSTMENT', '-1.000001', kitchen.id, 'x')).rejects.toThrow(/below zero/);
    // Positive movements are always allowed (an ADJUSTMENT +, a RECEIPT row by the owner). Mahir 4.6: an ADJUSTMENT row is
    // written only as the posting of a stock adjustment document, so this one goes through the adjustment (same ledger trigger).
    await stock.createAdjustment({ item_id: i.id, location_id: from.id, quantity_delta: '0.5', reason: 'found' }, adjuster);
    expect(await balance(i.id, from.id)).toBe('-1.500000');
    // Transfer movements need an earlier entry, and must be linked at commit.
    const fresh = await item();
    await expect(inTx(async c => { await insert(c, 'TRANSFER_OUT', '-1', from.id, null, fresh.id); }))
      .rejects.toThrow(/already has a stock entry/);
    await expect(inTx(async c => { await insert(c, 'TRANSFER_EXCESS_OUT', '-1', from.id, null, fresh.id); }))
      .rejects.toThrow(/already has a stock entry/);
    await expect(inTx(async c => { await insert(c, 'TRANSFER_EXCESS_OUT', '-1'); }))
      .rejects.toThrow(/TRANSFER_EXCESS_OUT movement .* is not linked to a transfer settlement/);
    await expect(insert(admin, 'TRANSFER_EXCESS_OUT', '1')).rejects.toThrow(/check constraint/);
    await expect(insert(admin, 'TRANSFER_EXCESS_OUT', '-1', from.id, 'reason')).rejects.toThrow(/check constraint/);
    // Settlement backstops for excess.
    const lineId = t.lines[0]!.id;
    const settle = (c: PoolClient, received: string, variance: string, reason: string | null, inId: string, excess: string | null, exId: string | null) =>
      c.query(`INSERT INTO stock_transfer_settlement (id, stock_transfer_line_id, kind, received_quantity, variance_quantity, variance_reason, movement_id, excess_quantity, excess_movement_id)
               VALUES ($1, $2, 'RECEIVE', $3, $4, $5, $6, $7, $8)`, [randomUUID(), lineId, received, variance, reason, inId, excess, exId]);
    const finish = (c: PoolClient) => c.query(`UPDATE stock_transfer SET status='RECEIVED' WHERE id=$1`, [t.id]);
    // Excess movement at the wrong location / of the wrong size.
    await expect(inTx(async c => {
      const inId = await insert(c, 'TRANSFER_IN', '4', to.id);
      const exId = await insert(c, 'TRANSFER_EXCESS_OUT', '-1', kitchen.id);
      await settle(c, '4', '0', 'extra', inId, '1', exId); await finish(c);
    })).rejects.toThrow(/own TRANSFER_EXCESS_OUT movement/);
    await expect(inTx(async c => {
      const inId = await insert(c, 'TRANSFER_IN', '4', to.id);
      const exId = await insert(c, 'TRANSFER_EXCESS_OUT', '-2');
      await settle(c, '4', '0', 'extra', inId, '1', exId); await finish(c);
    })).rejects.toThrow(/own TRANSFER_EXCESS_OUT movement/);
    // Received must add up; excess without a reason or together with a shortage is refused.
    await expect(inTx(async c => {
      const inId = await insert(c, 'TRANSFER_IN', '5', to.id);
      const exId = await insert(c, 'TRANSFER_EXCESS_OUT', '-1');
      await settle(c, '5', '0', 'extra', inId, '1', exId); await finish(c);
    })).rejects.toThrow(/sent - variance \+ excess/);
    await expect(inTx(async c => {
      const inId = await insert(c, 'TRANSFER_IN', '4', to.id);
      const exId = await insert(c, 'TRANSFER_EXCESS_OUT', '-1');
      await settle(c, '4', '0', null, inId, '1', exId); await finish(c);
    })).rejects.toThrow(/check constraint/);
    await expect(inTx(async c => {
      const inId = await insert(c, 'TRANSFER_IN', '4', to.id);
      await settle(c, '4', '0', 'extra', inId, '1', null); await finish(c);
    })).rejects.toThrow(/check constraint/);
    // The runtime role cannot write excess rows outside the API's shape either (no UPDATE on settlements).
    await expect(runtime.query('UPDATE stock_transfer_settlement SET excess_quantity = 1')).rejects.toThrow(/permission denied/);
    expect((await admin.query('SELECT status FROM stock_transfer WHERE id=$1', [t.id])).rows[0].status).toBe('SENT');
  });

  it('concurrency: two confirmed sends from the same balance both succeed, each warning computed under the lock; receive-with-excess vs send never deadlocks', async () => {
    const { i, from, to } = await stocked('4');
    const results = await Promise.all([send(from.id, to.id, i.id, '3', true), send(from.id, to.id, i.id, '3', true)]);
    expect(await balance(i.id, from.id)).toBe('-2.000000');
    const confirmations = (await Promise.all(results.map(async t => (await auditOf(t!.id, 'CREATE'))[0].after_data.negative_stock_confirmation)))
      .filter(Boolean);
    expect(confirmations).toHaveLength(1);
    expect(confirmations[0].lines[0]).toMatchObject({ current_balance: '1.000000', balance_after: '-2.000000' });

    // Unconfirmed parallel sends from 4: one succeeds, the other is warned against the balance left by the first.
    const s = await stocked('4');
    const raced = await Promise.allSettled([send(s.from.id, s.to.id, s.i.id, '3'), send(s.from.id, s.to.id, s.i.id, '3')]);
    expect(raced.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect((raced.find(r => r.status === 'rejected') as PromiseRejectedResult).reason)
      .toMatchObject({ code: 'STOCK_WILL_GO_NEGATIVE', details: { lines: [expect.objectContaining({ current_balance: '1.000000' })] } });

    // Receive with excess (locks item@destination and item@source) racing sends in both directions.
    for (let round = 0; round < 4; round++) {
      const r = await stocked('10');
      const pending = (await send(r.from.id, r.to.id, r.i.id, '2'))!;
      await stock.createOpening({ item_id: r.i.id, location_id: r.to.id, quantity: '1' }, owner).catch(() => undefined);
      const outcome = await Promise.allSettled([
        transfers.receive(pending.id, { confirmNegative: true, lines: [{ line_id: pending.lines[0]!.id, received_quantity: '3', variance_reason: 'extra' }] }, owner),
        send(r.from.id, r.to.id, r.i.id, '1', true),
        send(r.to.id, r.from.id, r.i.id, '1', true),
      ]);
      for (const o of outcome) {
        if (o.status === 'rejected') expect(String((o.reason as Error).message)).not.toMatch(/deadlock/);
      }
      expect(outcome[0].status).toBe('fulfilled');
    }
  });

  it('GET /api/stock/negative-balances: branch-scoped, with since-when and last movement; Store Keeper refused (D-03)', async () => {
    const { i, from, to } = await stocked('1');
    const first = (await send(from.id, to.id, i.id, '2', true))!;
    const firstOut = (await admin.query('SELECT created_at FROM stock_movement WHERE id=$1', [first.lines[0]!.out_movement_id])).rows[0].created_at as Date;
    await send(from.id, to.id, i.id, '1', true);
    // A second pair that went negative, came back to zero, then negative again: since = the latest run.
    const s = await stocked('1');
    await send(s.from.id, s.to.id, s.i.id, '2', true);
    await stock.createAdjustment({ item_id: s.i.id, location_id: s.from.id, quantity_delta: '1', reason: 'found' }, adjuster);
    const again = (await send(s.from.id, s.to.id, s.i.id, '0.5', true))!;
    const againOut = (await admin.query('SELECT id, created_at FROM stock_movement WHERE id=$1', [again.lines[0]!.out_movement_id])).rows[0];
    // Branch B has its own negative pair that must not leak.
    const b = await stocked('1', managerB);
    await send(b.from.id, b.to.id, b.i.id, '2', true, managerB);

    const app = buildTestApp(managerA);
    try {
      const res = await app.inject({ method: 'GET', url: '/api/stock/negative-balances' });
      expect(res.statusCode).toBe(200);
      const list = res.json() as { item_id: string; location_id: string; quantity: string; negative_since: string; last_movement: { id: string; movement_type: string; quantity_delta: string } }[];
      expect(list.some(row => row.item_id === b.i.id)).toBe(false);
      const one = list.find(row => row.item_id === i.id && row.location_id === from.id)!;
      expect(one).toMatchObject({ item_code: i.item_code, item_name: i.item_name, base_uom: 'KG', location_name: from.name, quantity: '-2.000000',
        negative_since: firstOut.toISOString(), last_movement: { movement_type: 'TRANSFER_OUT', quantity_delta: '-1.000000' } });
      const two = list.find(row => row.item_id === s.i.id)!;
      expect(two).toMatchObject({ quantity: '-0.500000', negative_since: (againOut.created_at as Date).toISOString(), last_movement: { id: againOut.id } });
      expect(list.some(row => row.item_id === i.id && row.location_id === to.id)).toBe(false);
      expect(list.every(row => row.quantity.startsWith('-'))).toBe(true);
    } finally { await app.close(); }
    const managerBApp = buildTestApp(managerB);
    try {
      const res = await managerBApp.inject({ method: 'GET', url: '/api/stock/negative-balances' });
      expect(res.json().map((row: { item_id: string }) => row.item_id)).toEqual([b.i.id]);
    } finally { await managerBApp.close(); }
    const keeperApp = buildTestApp(keeperA);
    try {
      const res = await keeperApp.inject({ method: 'GET', url: '/api/stock/negative-balances' });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('FORBIDDEN');
    } finally { await keeperApp.close(); }
  });

  it('the stock.negative.view permission is seeded for MANAGER and the code format accepts it', async () => {
    const rows = (await admin.query(`SELECT role FROM role_permission WHERE permission_code = 'stock.negative.view'`)).rows;
    expect(rows).toEqual([{ role: 'MANAGER' }]);
    await expect(admin.query(`INSERT INTO role_permission (role, permission_code) VALUES ('STORE_KEEPER', 'stock..view')`)).rejects.toThrow(/check constraint/);
  });

  it('migration Down refuses while ADR-0018 data exists (excess rows, negative balances) and changes nothing', async () => {
    // This schema has TRANSFER_EXCESS_OUT rows and negative balances by now.
    // The later ADR-0019 migrations (no data of their own here) roll back first.
    // P1a (newer) holds outbox events written by the producer hooks here; remove them so its Down passes and this one is tested.
    await removeNotificationRowsForDownTest(admin);
    // Mahir 4.1 (newer) holds average cost rows of the receipts made here; remove them so its Down passes.
    await removeItemCostRowsForDownTest(admin);
    await runAuthoritativeMigrateDownTo(connectionString, schema, '202612090010_inventory_negative_stock_transfers');
    expect(await count('pgmigrations', `name = '202612090050_inventory_kitchen_demand'`)).toBe(0);
    expect(await count('pgmigrations', `name = '202612090020_identity_kitchen_role'`)).toBe(0);
    await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/TRANSFER_EXCESS_OUT stock movements exist/);
    expect(await count('pgmigrations', `name = '202612090010_inventory_negative_stock_transfers'`)).toBe(1);
    expect(await count('role_permission', `permission_code = 'stock.negative.view'`)).toBe(1);
    await runAuthoritativeMigrate(connectionString, schema);
    // Re-applied migrations recreate objects (e.g. the S2 item_master.needs_kitchen_approval column, the S3 ledger
    // sequence): re-run the grants, as the README upgrade steps say.
    await applyRuntimeGrants(admin, role, schema);
    const { i, from, to } = await stocked('1');
    await expect(send(from.id, to.id, i.id, '2', true)).resolves.toMatchObject({ status: 'SENT' });
  }, 120_000);
});

describe('ADR-0018 migration Down on other data (real PostgreSQL)', () => {
  const created: string[] = [];
  const admins: Pool[] = [];
  async function freshSchema() {
    const schema = `inv_neg_down_${randomUUID().replaceAll('-', '')}`;
    const bootstrap = new Pool({ connectionString });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    await bootstrap.end();
    created.push(schema);
    // Up to the head, so the current repositories can write the data; the
    // newer ADR-0019 S2 and S1 migrations (no demand / Kitchen data) are
    // rolled back by downToAdr18 before the ADR-0018 Down under test.
    await runAuthoritativeMigrate(connectionString!, schema);
    const pool = new Pool({ connectionString, options: `-c search_path=${schema}` });
    admins.push(pool);
    return { schema, pool, repos: repositories(pool) };
  }
  afterAll(async () => { await Promise.all(admins.map(pool => pool.end())); });
  /** Rolls back the ADR-0019 slices (S3, S2, S1; all newer than ADR-0018), leaving ADR-0018 as the latest migration. */
  async function downToAdr18(schema: string) {
    await runAuthoritativeMigrateDownTo(connectionString!, schema, '202612090010_inventory_negative_stock_transfers');
  }

  it('refuses while a balance is below zero, even without excess rows', async () => {
    const { schema, pool, repos } = await freshSchema();
    const i = await repos.items.create({ item_name: 'Ghee', primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
    const from = await repos.locations.create({ name: 'Main Store', location_type: 'STORE' }, owner);
    const to = await repos.locations.create({ name: 'Upper Kitchen', location_type: 'KITCHEN' }, owner);
    await repos.stock.createOpening({ item_id: i.id, location_id: from.id, quantity: '1' }, owner);
    await repos.transfers.send({ from_location_id: from.id, to_location_id: to.id, confirmNegative: true, lines: [{ item_id: i.id, quantity: '2' }] }, owner);
    // P1a (newer) holds outbox events written by the producer hooks here; remove them so its Down passes and this one is tested.
    await removeNotificationRowsForDownTest(pool);
    await downToAdr18(schema);
    await expect(runAuthoritativeMigrateDown(connectionString!, schema)).rejects.toThrow(/below zero/);
    expect(Number((await pool.query(`SELECT count(*) FROM pgmigrations WHERE name = '202612090010_inventory_negative_stock_transfers'`)).rows[0].count)).toBe(1);
  }, 120_000);

  it('without ADR-0018 data, Down restores the previous rules and Up applies again', async () => {
    const { schema, pool, repos } = await freshSchema();
    const i = await repos.items.create({ item_name: 'Rice', primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand' }, owner);
    const from = await repos.locations.create({ name: 'Main Store', location_type: 'STORE' }, owner);
    await repos.stock.createOpening({ item_id: i.id, location_id: from.id, quantity: '1' }, owner);
    // L1 live data (newer) holds the opening's stock position; remove it so its Down passes and this one is tested.
    await removeLiveDataRowsForDownTest(pool);
    await downToAdr18(schema);
    await runAuthoritativeMigrateDown(connectionString!, schema);
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE permission_code = 'stock.negative.view'`)).rows[0].count)).toBe(0);
    expect((await pool.query(`SELECT count(*) FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'excess_quantity'`, [schema])).rows[0].count).toBe('0');
    // Old rule back: a positive TRANSFER_OUT-free ledger, and going below zero is refused for every type.
    await expect(pool.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'TRANSFER_EXCESS_OUT', -1)`,
      [randomUUID(), i.id, from.id])).rejects.toThrow(/check constraint/);
    await runAuthoritativeMigrate(connectionString!, schema);
    expect(Number((await pool.query(`SELECT count(*) FROM role_permission WHERE permission_code = 'stock.negative.view'`)).rows[0].count)).toBe(1);
  }, 120_000);
});
