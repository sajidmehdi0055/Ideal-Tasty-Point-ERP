import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { defaultRolePermissions, effectivePermissions } from '../../src/identity/domain/permissions.js';
import type { PurchaseDemandRepository } from '../../src/inventory/application/purchase-demand-repository.js';
import type { PurchaseReturnRepository } from '../../src/inventory/application/purchase-return-repository.js';
import {
  demandNumberOf, formatDemandNumber, purchaseDemandInputSchema, type PurchaseDemandView,
} from '../../src/inventory/domain/purchase-demand.js';
import {
  formatReturnNumber, purchaseReturnInputSchema, returnNumberOf, type PurchaseReturnDraft, type PurchaseReturnView,
} from '../../src/inventory/domain/purchase-return.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';
import { addUser, identityApp } from './helpers/identity-app.js';

/**
 * Mahir parity slice 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md 5), without a database:
 * input schemas, permissions (PKQ-140 demand codes; PKQ-145 / O-14 purchase.return Owner and Manager only), the
 * Idempotency-Key, key stripping by permission, summary headers and the MANAGER_ONLY_PERMISSION refusal.
 */
const ids = {
  location: 'a1a1a1a1-1111-4111-8111-111111111111', item: '11111111-1111-4111-8111-111111111111', item2: '22222222-2222-4222-8222-222222222222',
  demand: 'd1d1d1d1-1111-4111-8111-111111111111', demandLine: 'd2d2d2d2-1111-4111-8111-111111111111',
  receipt: 'f1f1f1f1-1111-4111-8111-111111111111', grl: 'f2f2f2f2-1111-4111-8111-111111111111', grl2: 'f3f3f3f3-1111-4111-8111-111111111111',
  ret: 'e1e1e1e1-1111-4111-8111-111111111111',
};

const demandView: PurchaseDemandView = {
  id: ids.demand, demand_number: 'DM-000001', status: 'OPEN', location: { id: ids.location, name: 'Store' }, needed_by: null, note: null,
  created_by: 'keeper-1', created_by_name: 'Keeper', created_role: 'STORE_KEEPER', created_at: '2026-12-01T00:00:00Z', cancel: null,
  lines: [{
    id: ids.demandLine, line_no: 1, item: { id: ids.item, item_code: 'ITM-1', item_name: 'Oil', base_uom: 'KG' }, brand: null, pack: null, quantity: '5.000000',
    unit_label: 'KG', conversion_factor: '1.000000', quantity_base: '5.000000', note: null, ordered_base: '0.000000', rejected_base: '0.000000',
    open_base: '5.000000', open_packs: null, rejections: [], links: [],
    levels: { store_stock: '1.000000', reorder_qty: '4.000000', suggested_qty: '3.000000' },
    last_supplier: { id: 's1', name: 'Metro' }, last_pack: null, last_rate: '100.000000',
  }],
};

const draft: PurchaseReturnDraft = {
  receipt: { id: ids.receipt, gr_number: 'GR-000001', receipt_date: '2026-12-01', supplier: { id: 's1', name: 'Metro' }, location: { id: ids.location, name: 'Store' },
    supplier_bill_no: null, bill_total: '200.00', amount_paid: '0.00', net_balance: '200.00' },
  lines: [{ goods_receipt_line_id: ids.grl, line_no: 1, item: { id: ids.item, item_code: 'ITM-1', item_name: 'Oil', base_uom: 'KG' }, brand: { id: 'b1', name: 'X' },
    pack: { id: 'p1', pack_uom_name: 'TIN', conversion_factor: '1.000000' }, pack_quantity: '2.000000', base_quantity: '2.000000', returned_pack_quantity: '0.000000',
    returnable_pack_quantity: '2.000000', location_balance_base: '2.000000',
    per_pack: { rate: '100.00', discount: '0.00', tax: '0.00', charges_not_refunded: '0.00', return_value: '100.00' }, landed_unit_cost: '100.000000' }],
};

const returnView: PurchaseReturnView = {
  id: ids.ret, return_number: 'RT-000001', return_date: '2026-12-02', receipt: { id: ids.receipt, gr_number: 'GR-000001', receipt_date: '2026-12-01', supplier_bill_no: null },
  supplier: { id: 's1', name: 'Metro' }, location: { id: ids.location, name: 'Store' },
  lines: [{ id: 'rl1', line_no: 1, goods_receipt_line_id: ids.grl, item: { id: ids.item, item_code: 'ITM-1', item_name: 'Oil', base_uom: 'KG' }, brand: { id: 'b1', name: 'X' },
    pack: { id: 'p1', pack_uom_name: 'TIN', conversion_factor: '1.000000' }, pack_quantity: '1.000000', base_quantity: '1.000000', goods_amount: '100.00',
    discount_amount: '0.00', tax_amount: '0.00', return_value: '100.00', reason: 'Damaged', cost: { cost_value: '100.000000', avg_before: '100.000000', avg_after: '100.000000' } }],
  goods_amount: '100.00', discount_amount: '0.00', tax_amount: '0.00', return_value: '100.00', bill_net_balance_after: '100.00', created_by_name: 'Manager',
  created_role: 'MANAGER', created_at: '2026-12-02T00:00:00Z',
};

const unused = {
  repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() },
  uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() },
  stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() },
  goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() },
  purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() },
  stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() },
};

const owner: AuthContext = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-1' });
const manager: AuthContext = withRoleDefaults({ userId: 'manager-1', role: 'MANAGER', branchId: 'branch-1' });
const keeper: AuthContext = { userId: 'keeper-1', role: 'STORE_KEEPER', branchId: 'branch-1', permissions: new Set(defaultRolePermissions('STORE_KEEPER')) };
const custom = (codes: string[], role = 'STORE_KEEPER'): AuthContext => ({ userId: 'u-1', role, branchId: 'branch-1', permissions: new Set(codes) });

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function setup(auth: AuthContext) {
  const demands = {
    create: vi.fn<PurchaseDemandRepository['create']>().mockResolvedValue(demandView),
    list: vi.fn<PurchaseDemandRepository['list']>().mockResolvedValue({ rows: [], next_cursor: null }),
    summary: vi.fn<PurchaseDemandRepository['summary']>().mockResolvedValue({ open: 2, partly_ordered: 1 }),
    get: vi.fn<PurchaseDemandRepository['get']>().mockResolvedValue(demandView),
    cancel: vi.fn<PurchaseDemandRepository['cancel']>().mockResolvedValue(demandView),
    reject: vi.fn<PurchaseDemandRepository['reject']>().mockResolvedValue(demandView),
    itemLevels: vi.fn<PurchaseDemandRepository['itemLevels']>().mockResolvedValue([]),
  } satisfies PurchaseDemandRepository;
  const returns = {
    draft: vi.fn<PurchaseReturnRepository['draft']>().mockResolvedValue(draft),
    create: vi.fn<PurchaseReturnRepository['create']>().mockResolvedValue(returnView),
    list: vi.fn<PurchaseReturnRepository['list']>().mockResolvedValue({ rows: [], next_cursor: null }),
    summary: vi.fn<PurchaseReturnRepository['summary']>().mockResolvedValue({ month_total: '300.00' }),
    get: vi.fn<PurchaseReturnRepository['get']>().mockResolvedValue(returnView),
  } satisfies PurchaseReturnRepository;
  const app = buildApp({ ...unused, purchaseDemandRepository: demands, purchaseReturnRepository: returns, authProvider: async () => auth });
  apps.push(app);
  return { app, demands, returns };
}

const KEY = { 'idempotency-key': 'key-4-3' };
const demandBody = { location_id: ids.location, lines: [{ item_id: ids.item, quantity: '5' }] };
const returnBody = { receipt_id: ids.receipt, lines: [{ goods_receipt_line_id: ids.grl, pack_quantity: '1', reason: 'Damaged' }] };

describe('schemas and numbers', () => {
  it('demand and return bodies are strict with decimal-string quantities', () => {
    expect(purchaseDemandInputSchema.safeParse(demandBody).success).toBe(true);
    for (const bad of [{ ...demandBody, lines: [] }, { ...demandBody, lines: [{ item_id: ids.item, quantity: 5 }] },
      { ...demandBody, lines: [{ item_id: ids.item, quantity: '0' }] }, { ...demandBody, extra: 1 }, { lines: demandBody.lines }]) {
      expect(purchaseDemandInputSchema.safeParse(bad).success).toBe(false);
    }
    expect(purchaseReturnInputSchema.safeParse(returnBody).success).toBe(true);
    for (const bad of [{ ...returnBody, lines: [] }, { ...returnBody, lines: [{ ...returnBody.lines[0], reason: '' }] },
      { ...returnBody, lines: [{ ...returnBody.lines[0], pack_quantity: '-1' }] }, { ...returnBody, supplier_id: ids.item }]) {
      expect(purchaseReturnInputSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('DM- and RT- numbers format and parse', () => {
    expect(formatDemandNumber(12)).toBe('DM-000012');
    expect(demandNumberOf('dm-000012')).toBe('12');
    expect(demandNumberOf('12')).toBe('12');
    expect(demandNumberOf('DM-x')).toBeNull();
    expect(formatReturnNumber(7)).toBe('RT-000007');
    expect(returnNumberOf('rt7')).toBe('7');
    expect(returnNumberOf('7')).toBeNull();
  });
});

describe('purchase demands API', () => {
  it('Store Keeper defaults can write a demand; the Idempotency-Key is required; the same item twice is 400 DUPLICATE_ITEM', async () => {
    const { app, demands } = setup(keeper);
    const missing = await app.inject({ method: 'POST', url: '/api/inventory/purchase-demands', payload: demandBody });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const twice = await app.inject({ method: 'POST', url: '/api/inventory/purchase-demands', headers: KEY,
      payload: { ...demandBody, lines: [{ item_id: ids.item, quantity: '1' }, { item_id: ids.item, quantity: '2' }] } });
    expect(twice.statusCode).toBe(400);
    expect(twice.json()).toMatchObject({ error: 'INVALID_DEMAND', reason: 'DUPLICATE_ITEM', line_index: 1 });
    expect(demands.create).not.toHaveBeenCalled();
    const ok = await app.inject({ method: 'POST', url: '/api/inventory/purchase-demands', headers: KEY, payload: demandBody });
    expect(ok.statusCode).toBe(201);
    expect(demands.create).toHaveBeenCalledWith(expect.objectContaining({ location_id: ids.location }), keeper, 'key-4-3', expect.stringMatching(/^[0-9a-f]{64}$/));
    // Keeper defaults: levels yes (purchase.demand.create), no last supplier / pack (po.view) and no last rate (purchase.view).
    const line = ok.json().lines[0];
    expect(line.levels).toBeDefined();
    expect(line).not.toHaveProperty('last_supplier');
    expect(line).not.toHaveProperty('last_pack');
    expect(line).not.toHaveProperty('last_rate');
  });

  it('without purchase.demand.create: 403; a missing location or item: 404', async () => {
    expect((await setup(custom(['purchase.demand.view'])).app.inject({ method: 'POST', url: '/api/inventory/purchase-demands', headers: KEY, payload: demandBody }))
      .statusCode).toBe(403);
    const { app, demands } = setup(owner);
    demands.create.mockResolvedValueOnce(null);
    expect((await app.inject({ method: 'POST', url: '/api/inventory/purchase-demands', headers: KEY, payload: demandBody })).statusCode).toBe(404);
  });

  it('list needs purchase.demand.view and always sends X-Purchase-Demand-Summary; the Owner sees every field', async () => {
    expect((await setup(custom(['item.view'])).app.inject({ method: 'GET', url: '/api/inventory/purchase-demands' })).statusCode).toBe(403);
    const { app } = setup(owner);
    const list = await app.inject({ method: 'GET', url: '/api/inventory/purchase-demands?status=REJECTED,CLOSED' });
    expect(list.statusCode).toBe(200);
    expect(JSON.parse(String(list.headers['x-purchase-demand-summary']))).toEqual({ open: 2, partly_ordered: 1 });
    expect((await app.inject({ method: 'GET', url: '/api/inventory/purchase-demands?status=NOPE' })).statusCode).toBe(400);
    const one = await app.inject({ method: 'GET', url: `/api/inventory/purchase-demands/${ids.demand}` });
    expect(one.json().lines[0]).toMatchObject({ last_supplier: { name: 'Metro' }, last_rate: '100.000000', levels: { suggested_qty: '3.000000' } });
    expect((await app.inject({ method: 'GET', url: '/api/inventory/purchase-demands/not-a-uuid' })).json().error).toBe('PURCHASE_DEMAND_NOT_FOUND');
  });

  it('a viewer without stock.view / purchase.demand.create sees no levels and cannot call item-levels', async () => {
    const { app } = setup(custom(['purchase.demand.view', 'item.view']));
    const one = await app.inject({ method: 'GET', url: `/api/inventory/purchase-demands/${ids.demand}` });
    expect(one.json().lines[0]).not.toHaveProperty('levels');
    const levels = await app.inject({ method: 'GET', url: `/api/inventory/purchase-demands/item-levels?item_ids=${ids.item}` });
    expect(levels.statusCode).toBe(403);
  });

  it('item-levels: de-duplicated ids to the repository', async () => {
    const { app, demands } = setup(keeper);
    const levels = await app.inject({ method: 'GET', url: `/api/inventory/purchase-demands/item-levels?item_ids=${ids.item},${ids.item.toUpperCase()},${ids.item2}` });
    expect(levels.statusCode).toBe(200);
    expect(demands.itemLevels).toHaveBeenCalledWith([ids.item, ids.item2], keeper);
  });

  it('cancel: the writer own (anyDemand false), po.manage any (anyDemand true), a reason is required; reject needs po.manage', async () => {
    const k = setup(keeper);
    expect((await k.app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/cancel`, payload: {} })).statusCode).toBe(400);
    expect((await k.app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/cancel`, payload: { reason: 'Not needed' } })).statusCode).toBe(200);
    expect(k.demands.cancel).toHaveBeenCalledWith(ids.demand, 'Not needed', keeper, false);
    const rejected = await k.app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/lines/${ids.demandLine}/reject`, payload: { reason: 'No' } });
    expect(rejected.statusCode).toBe(403);
    expect(k.demands.reject).not.toHaveBeenCalled();
    expect((await setup(custom(['purchase.demand.view'])).app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/cancel`,
      payload: { reason: 'x' } })).statusCode).toBe(403);
    const m = setup(manager);
    expect((await m.app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/cancel`, payload: { reason: 'x' } })).statusCode).toBe(200);
    expect(m.demands.cancel).toHaveBeenCalledWith(ids.demand, 'x', manager, true);
    expect((await m.app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/lines/${ids.demandLine}/reject`, payload: { reason: 'No' } }))
      .statusCode).toBe(200);
    expect(m.demands.reject).toHaveBeenCalledWith(ids.demand, ids.demandLine, 'No', manager);
    expect((await m.app.inject({ method: 'POST', url: `/api/inventory/purchase-demands/${ids.demand}/lines/x/reject`, payload: { reason: 'No' } })).json().error)
      .toBe('DEMAND_LINE_NOT_FOUND');
  });
});

describe('purchase returns API', () => {
  it('Owner and Manager defaults may return; a Store Keeper (defaults) gets 403 and nothing is written', async () => {
    for (const auth of [owner, manager]) {
      const { app, returns } = setup(auth);
      const saved = await app.inject({ method: 'POST', url: '/api/inventory/purchase-returns', headers: KEY, payload: returnBody });
      expect(saved.statusCode).toBe(201);
      expect(saved.json().lines[0].cost).toBeDefined();
      expect(returns.create).toHaveBeenCalledWith(returnBody, auth, 'key-4-3', expect.stringMatching(/^[0-9a-f]{64}$/));
    }
    const k = setup(keeper);
    expect((await k.app.inject({ method: 'POST', url: '/api/inventory/purchase-returns', headers: KEY, payload: returnBody })).statusCode).toBe(403);
    expect((await k.app.inject({ method: 'GET', url: `/api/inventory/purchase-returns/draft?receipt_id=${ids.receipt}` })).statusCode).toBe(403);
    expect(k.returns.create).not.toHaveBeenCalled();
  });

  it('Idempotency-Key required; the same receipt line twice: 400 DUPLICATE_LINE; a missing receipt: 404 GOODS_RECEIPT_NOT_FOUND', async () => {
    const { app, returns } = setup(owner);
    expect((await app.inject({ method: 'POST', url: '/api/inventory/purchase-returns', payload: returnBody })).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const twice = await app.inject({ method: 'POST', url: '/api/inventory/purchase-returns', headers: KEY,
      payload: { ...returnBody, lines: [returnBody.lines[0], { ...returnBody.lines[0], goods_receipt_line_id: ids.grl.toUpperCase() }] } });
    expect(twice.statusCode).toBe(400);
    expect(twice.json()).toMatchObject({ error: 'INVALID_RETURN', reason: 'DUPLICATE_LINE', line_index: 1 });
    expect(returns.create).not.toHaveBeenCalled();
    returns.create.mockResolvedValueOnce(null);
    expect((await app.inject({ method: 'POST', url: '/api/inventory/purchase-returns', headers: KEY, payload: returnBody })).json().error)
      .toBe('GOODS_RECEIPT_NOT_FOUND');
    returns.draft.mockResolvedValueOnce(null);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/purchase-returns/draft?receipt_id=${ids.receipt}` })).statusCode).toBe(404);
  });

  it('cost figures only with item.cost.view (draft and detail)', async () => {
    const { app } = setup(custom(['purchase.return', 'receipt.view', 'purchase.view'], 'MANAGER'));
    const d = await app.inject({ method: 'GET', url: `/api/inventory/purchase-returns/draft?receipt_id=${ids.receipt}` });
    expect(d.statusCode).toBe(200);
    expect(d.json().lines[0]).not.toHaveProperty('landed_unit_cost');
    const one = await app.inject({ method: 'GET', url: `/api/inventory/purchase-returns/${ids.ret}` });
    expect(one.json().lines[0]).not.toHaveProperty('cost');
    expect((await app.inject({ method: 'GET', url: '/api/inventory/purchase-returns/bad' })).json().error).toBe('PURCHASE_RETURN_NOT_FOUND');
  });

  it('list needs receipt.view + purchase.view; summary=true adds X-Purchase-Return-Summary', async () => {
    expect((await setup(custom(['receipt.view'])).app.inject({ method: 'GET', url: '/api/inventory/purchase-returns' })).statusCode).toBe(403);
    const { app, returns } = setup(custom(['receipt.view', 'purchase.view']));
    const plain = await app.inject({ method: 'GET', url: '/api/inventory/purchase-returns' });
    expect(plain.statusCode).toBe(200);
    expect(plain.headers['x-purchase-return-summary']).toBeUndefined();
    const withSummary = await app.inject({ method: 'GET', url: '/api/inventory/purchase-returns?summary=true&date_from=2026-12-01' });
    expect(JSON.parse(String(withSummary.headers['x-purchase-return-summary']))).toEqual({ month_total: '300.00' });
    expect(returns.summary).toHaveBeenCalledWith({ date_from: '2026-12-01' }, expect.anything());
    expect((await app.inject({ method: 'GET', url: '/api/inventory/purchase-returns?date_from=2026-12-02&date_to=2026-12-01' })).statusCode).toBe(400);
  });
});

describe('purchase.return: Owner and Manager only (PKQ-145, O-14)', () => {
  let passwordHash: string;
  beforeAll(async () => { passwordHash = await hashPassword('good-password-1'); });

  it('effective permissions never hold purchase.return for a role other than Owner / Manager', () => {
    expect(effectivePermissions('MANAGER', defaultRolePermissions('MANAGER'), [])).toContain('purchase.return');
    expect(effectivePermissions('OWNER', [], [])).toContain('purchase.return');
    expect(effectivePermissions('STORE_KEEPER', defaultRolePermissions('MANAGER'), [{ code: 'purchase.return', effect: 'GRANT' }])).not.toContain('purchase.return');
    expect(defaultRolePermissions('STORE_KEEPER')).toEqual(expect.arrayContaining(['purchase.demand.view', 'purchase.demand.create']));
    expect(defaultRolePermissions('STORE_KEEPER')).not.toContain('purchase.return');
  });

  it('the matrix and user overrides refuse purchase.return for other roles: 400 MANAGER_ONLY_PERMISSION; a DENY is allowed', async () => {
    const ctx = identityApp();
    apps.push(ctx.app);
    addUser(ctx.repository, passwordHash, { username: 'owner.one' });
    const keeperUser = addUser(ctx.repository, passwordHash, { username: 'keeper.one', role: 'STORE_KEEPER' });
    const managerUser = addUser(ctx.repository, passwordHash, { username: 'manager.one', role: 'MANAGER' });
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'owner.one', password: 'good-password-1' } });
    const headers = { authorization: `Bearer ${login.json().access_token}` };
    const matrix = await ctx.app.inject({ method: 'GET', url: '/api/permissions', headers });
    const keeperCodes: string[] = matrix.json().roles.STORE_KEEPER;
    const role = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers,
      payload: { permissions: [...keeperCodes, 'receipt.view', 'purchase.view', 'purchase.return'] } });
    expect(role.statusCode).toBe(400);
    expect(role.json()).toMatchObject({ error: 'MANAGER_ONLY_PERMISSION', codes: ['purchase.return'] });
    const grant = await ctx.app.inject({ method: 'PUT', url: `/api/users/${keeperUser.id}/permissions`, headers,
      payload: { overrides: [{ code: 'purchase.return', effect: 'GRANT' }] } });
    expect(grant.statusCode).toBe(400);
    expect(grant.json().error).toBe('MANAGER_ONLY_PERMISSION');
    const deny = await ctx.app.inject({ method: 'PUT', url: `/api/users/${managerUser.id}/permissions`, headers,
      payload: { overrides: [{ code: 'purchase.return', effect: 'DENY' }] } });
    expect(deny.statusCode).toBe(200);
    expect(deny.json().effective).not.toContain('purchase.return');
  });
});
