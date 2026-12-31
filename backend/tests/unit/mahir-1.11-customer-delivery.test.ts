import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { posOrderFields } from '../../src/pos/domain/order-live.js';
import { createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import type { PosOrderRow } from '../../src/pos/domain/order-types.js';
import { blacklistSchema, customerPatchSchema, customersQuerySchema } from '../../src/pos/domain/pay-schemas.js';
import { deliveryCorrectionSchema, plannedRiderSchema } from '../../src/pos/domain/rider-schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.11 without a database (docs/engineering/mahir-1.11-customer-delivery-contract.md 5): the request
 * shapes of B1 – B4 and A9, and the permissions of each route through Fastify inject with fake repositories
 * (permission first, then the request, then the repository).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const RIDER = '00000000-0000-4000-8000-00000000d001';
const AREA = '00000000-0000-4000-8000-00000000a001';
const AREA2 = '00000000-0000-4000-8000-00000000a002';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], drop: string[] = []): AuthContext => {
  const auth = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return { ...auth, permissions: new Set([...(auth.permissions ?? [])].filter(code => !drop.includes(code))) };
};

function setup(auth: AuthContext, answer: unknown = { id: ID }) {
  const calls: { method: string; args: unknown[] }[] = [];
  const fake = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return answer; }),
  });
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posRepository: unused as never,
    posOrderRepository: fake as never, posRiderRepository: fake as never, posPaymentRepository: fake as never, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

const delivery = (extra: Record<string, unknown> = {}) => ({
  pos_counter_id: ID, order_type: 'DELIVERY', menu_version: '1', expected_total: '100', customer_id: ID, delivery_address: 'House 1',
  delivery_area_id: AREA, expected_delivery_charge: '150',
  lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }], ...extra,
});

describe('request shapes (strict)', () => {
  it('B2: set needs a reason (3 … 200, trimmed); remove takes nothing else', () => {
    expect(blacklistSchema.parse({ blacklisted: true, reason: '  Fake orders ' })).toEqual({ blacklisted: true, reason: 'Fake orders' });
    expect(blacklistSchema.parse({ blacklisted: false })).toEqual({ blacklisted: false });
    for (const bad of [{ blacklisted: true }, { blacklisted: true, reason: 'ab' }, { blacklisted: true, reason: 'x'.repeat(201) },
      { blacklisted: false, reason: 'Fake orders' }, { blacklisted: 'yes' }, {}, { blacklisted: true, reason: 'Fake', note: 'x' }]) {
      expect({ bad, ok: blacklistSchema.safeParse(bad).success }).toEqual({ bad, ok: false });
    }
  });

  it('A7: blacklisted true needs blacklist_reason; false removes', () => {
    expect(customerPatchSchema.parse({ blacklisted: true, blacklist_reason: 'Fake orders' })).toEqual({ blacklisted: true, blacklist_reason: 'Fake orders' });
    expect(customerPatchSchema.parse({ blacklisted: false })).toEqual({ blacklisted: false });
    expect(customerPatchSchema.safeParse({ blacklisted: true }).success).toBe(false);
    expect(customerPatchSchema.safeParse({ blacklist_reason: 'Fake orders' }).success).toBe(false);
  });

  it('B1: the list takes blacklisted (true / false)', () => {
    expect(customersQuerySchema.parse({ blacklisted: 'true' })).toMatchObject({ blacklisted: true });
    expect(customersQuerySchema.parse({ blacklisted: 'false', search: 'Ali' })).toMatchObject({ blacklisted: false, search: 'Ali' });
    expect(customersQuerySchema.safeParse({ blacklisted: 'yes' }).success).toBe(false);
  });

  it('A9: planned_rider_id on a delivery-like order only', () => {
    expect(createOrderSchema.parse(delivery({ planned_rider_id: RIDER })).planned_rider_id).toBe(RIDER);
    expect(createOrderSchema.safeParse(delivery({ order_type: 'MARKET_DELIVERY', planned_rider_id: RIDER })).success).toBe(true);
    const takeaway = { pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100',
      lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }] };
    expect(createOrderSchema.safeParse({ ...takeaway, planned_rider_id: RIDER }).success).toBe(false);
    expect(createOrderSchema.safeParse(delivery({ planned_rider_id: 'x' })).success).toBe(false);
  });

  it('B3: rider_id and expected_rider_id, each a uuid or null', () => {
    expect(plannedRiderSchema.parse({ rider_id: RIDER, expected_rider_id: null })).toEqual({ rider_id: RIDER, expected_rider_id: null });
    expect(plannedRiderSchema.parse({ rider_id: null, expected_rider_id: RIDER })).toEqual({ rider_id: null, expected_rider_id: RIDER });
    for (const bad of [{ rider_id: RIDER }, { expected_rider_id: null }, { rider_id: 'x', expected_rider_id: null }, { rider_id: null, expected_rider_id: null, x: 1 }]) {
      expect({ bad, ok: plannedRiderSchema.safeParse(bad).success }).toEqual({ bad, ok: false });
    }
  });

  it('B4: area, address (1 … 300), reason (3 … 200), the shown values; the new area charge required when the area changes', () => {
    const body = { delivery_area_id: AREA2, delivery_address: ' House 2 ', reason: 'Wrong area',
      expected: { delivery_area_id: AREA, delivery_address: 'House 1', delivery_charge: '150' }, expected_new_area_charge: '250' };
    expect(deliveryCorrectionSchema.parse(body)).toEqual({ ...body, delivery_address: 'House 2', expected: { ...body.expected, delivery_charge: '150.00' },
      expected_new_area_charge: '250.00' });
    const { expected_new_area_charge: _n, ...withoutCharge } = body;
    void _n;
    expect(deliveryCorrectionSchema.safeParse(withoutCharge).success).toBe(false);
    expect(deliveryCorrectionSchema.safeParse({ ...withoutCharge, delivery_area_id: AREA }).success).toBe(true);
    for (const bad of [{ reason: 'ab' }, { delivery_address: '' }, { delivery_address: 'x'.repeat(301) }, { expected: { delivery_area_id: AREA } },
      { delivery_area_id: 'x' }, { extra: 1 }]) {
      expect({ bad, ok: deliveryCorrectionSchema.safeParse({ ...body, ...bad }).success }).toEqual({ bad, ok: false });
    }
  });

  it('the POS_ORDER live row carries planned_rider_id (no name, no money)', () => {
    const row: PosOrderRow = {
      id: ID, order_number: 1, business_day_id: ID, token_no: 3, order_type: 'DELIVERY', table_name: null, customer_name: 'Ali', counter_name: 'POS 1',
      kitchen_status: 'IN_KITCHEN', tickets_total: 1, tickets_ready: 0, items_total: '100.00', grand_total: '100.00', created_at: '2026-12-19T10:00:00.000000Z',
      ready_at: null, done_at: null, payment_state: 'UNPAID', rider_id: null, pending_approval: null, order_reference: null, customer_id: ID,
      waiter_id: null, waiter_name: null, covers: null, planned_rider_id: RIDER, in_due_since: null, live_version: '1',
    };
    expect(posOrderFields(row)).toMatchObject({ planned_rider_id: RIDER });
    expect(posOrderFields({ ...row, planned_rider_id: null })).toMatchObject({ planned_rider_id: null });
  });
});

describe('B2 PUT /api/pos/customers/:id/blacklist (D-6, PENDING PKQ-150)', () => {
  const put = (app: FastifyInstance, payload: unknown) => app.inject({ method: 'PUT', url: `/api/pos/customers/${ID}/blacklist`, payload: payload as object });

  it('Amendment 1 (E-1): a Cashier\'s set waits for a Manager / Owner (202, requestBlacklist); removing is 403; a missing reason is 400', async () => {
    const { app, calls } = setup(ctx('CASHIER'), { approval_request: { id: ID }, customer: { id: ID } });
    const asked = await put(app, { blacklisted: true, reason: 'Fake orders' });
    expect([asked.statusCode, asked.json()]).toEqual([202, { approval_request: { id: ID }, customer: { id: ID } }]);
    expect((await put(app, { blacklisted: false })).statusCode).toBe(403);
    expect((await put(app, { blacklisted: true })).statusCode).toBe(400);
    expect(calls).toEqual([{ method: 'requestBlacklist', args: [ID, 'Fake orders', expect.anything()] }]);
  });

  it('Amendment 1 (E-3 b): a Cashier with an approver is checked by Identity first (no verifier here -> 503, nothing written); a bad approver 400', async () => {
    const { app, calls } = setup(ctx('CASHIER'));
    const checked = await put(app, { blacklisted: true, reason: 'Fake orders', approver: { username: 'manager.one', password: 'secret-pass-1' } });
    expect([checked.statusCode, checked.json().error]).toEqual([503, 'APPROVER_CHECK_UNAVAILABLE']);
    expect((await put(app, { blacklisted: true, reason: 'Fake orders', approver: { username: 'manager.one', password: 'x', extra: 1 } })).statusCode).toBe(400);
    expect((await put(app, { blacklisted: false, approver: { username: 'manager.one', password: 'secret-pass-1' } })).statusCode).toBe(400);
    expect(calls).toEqual([]);
  });

  it('a Manager sets (200, the customer itself) and removes; with an approver 400 APPROVER_NOT_NEEDED (E-4)', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    const set = await put(app, { blacklisted: true, reason: 'Fake orders' });
    expect([set.statusCode, set.json()]).toEqual([200, { id: ID }]);
    expect((await put(app, { blacklisted: false })).statusCode).toBe(200);
    const extra = await put(app, { blacklisted: true, reason: 'Fake orders', approver: { username: 'cashier.one', password: 'secret-pass-1' } });
    expect([extra.statusCode, extra.json().error]).toEqual([400, 'APPROVER_NOT_NEEDED']);
    expect(calls.map(c => [c.method, c.args[1]])).toEqual([['setBlacklist', { blacklisted: true, reason: 'Fake orders' }], ['setBlacklist', { blacklisted: false }]]);
  });

  it('Amendment 1 (E-5): A2 passes REQUEST for a Cashier and DIRECT for a Manager', async () => {
    const body = { name: 'Ali', phone: '0300 1234567', blacklisted: true, blacklist_reason: 'Fake orders' };
    for (const [role, mode] of [['CASHIER', 'REQUEST'], ['MANAGER', 'DIRECT']] as const) {
      const { app, calls } = setup(ctx(role));
      expect((await app.inject({ method: 'POST', url: '/api/pos/customers/counter', payload: body })).statusCode).toBe(201);
      expect(calls).toEqual([{ method: 'createCounterCustomer', args: [expect.objectContaining({ blacklisted: true }), expect.anything(), mode] }]);
    }
  });

  it('only customer.view (no pos.order.create, no customer.credit.manage): 403 before the body; a bad id is 404', async () => {
    const { app, calls } = setup(ctx('CASHIER', ['pos.order.create']));
    expect((await put(app, { blacklisted: true, reason: 'Fake orders' })).statusCode).toBe(403);
    expect((await put(app, {})).statusCode).toBe(403);
    const cashier = setup(ctx('CASHIER', ['customer.view']));
    expect((await put(cashier.app, { blacklisted: true, reason: 'Fake orders' })).statusCode).toBe(403);
    const manager = setup(ctx('MANAGER'));
    expect((await manager.app.inject({ method: 'PUT', url: '/api/pos/customers/x/blacklist', payload: { blacklisted: false } })).statusCode).toBe(404);
    expect([...calls, ...cashier.calls, ...manager.calls]).toEqual([]);
  });

  it('B1: the list passes blacklisted to the repository (customer.view)', async () => {
    const { app, calls } = setup(ctx('CASHIER'), { rows: [], next_cursor: null });
    expect((await app.inject({ method: 'GET', url: '/api/pos/customers?blacklisted=true&search=Ali' })).statusCode).toBe(200);
    expect(calls[0]).toMatchObject({ method: 'listCustomers', args: [{ blacklisted: true, search: 'Ali' }, expect.anything(), false, false] });
  });
});

describe('B3 PUT /api/pos/orders/:id/planned-rider and B4 PUT /api/pos/orders/:id/delivery', () => {
  const plan = { rider_id: RIDER, expected_rider_id: null };
  const correction = { delivery_area_id: AREA2, delivery_address: 'House 2', reason: 'Wrong area',
    expected: { delivery_area_id: AREA, delivery_address: 'House 1', delivery_charge: '150' }, expected_new_area_charge: '250' };

  it('B3 needs pos.delivery.handover (Cashier yes); 400 on a bad body; 404 on a bad id', async () => {
    const { app, calls } = setup(ctx('CASHIER'));
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/planned-rider`, payload: plan })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/planned-rider`, payload: { rider_id: RIDER } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/pos/orders/x/planned-rider', payload: plan })).statusCode).toBe(404);
    expect(calls).toEqual([{ method: 'setPlannedRider', args: [ID, plan, expect.anything()] }]);
    const without = setup(ctx('CASHIER', ['pos.delivery.handover']));
    expect((await without.app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/planned-rider`, payload: plan })).statusCode).toBe(403);
    expect(without.calls).toEqual([]);
  });

  it('B4 needs pos.delivery.charge.edit (Cashier yes); 400 without the new area charge', async () => {
    const answer = { order: { id: ID, credit_request: null, rider_handover: null, approval_request: null }, correction: null, delivery_charge: '250.00' };
    const { app, calls } = setup(ctx('CASHIER'), answer);
    const ok = await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/delivery`, payload: correction });
    expect([ok.statusCode, ok.json()]).toEqual([200, answer]);
    const { expected_new_area_charge: _c, ...missing } = correction;
    void _c;
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/delivery`, payload: missing })).statusCode).toBe(400);
    expect(calls.map(c => c.method)).toEqual(['correctDelivery']);
    const without = setup(ctx('CASHIER', ['pos.delivery.charge.edit']));
    expect((await without.app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/delivery`, payload: correction })).statusCode).toBe(403);
    expect(without.calls).toEqual([]);
  });

  it('A9: an order or Pay & Send with planned_rider_id needs pos.delivery.handover (403 before the repository)', async () => {
    const payment = { payment: { expected_bill_total: '250', parts: [] } };
    const without = setup(ctx('CASHIER', ['pos.delivery.handover']));
    for (const [url, body] of [['/api/pos/orders', delivery({ planned_rider_id: RIDER })],
      ['/api/pos/orders/pay-and-send', { ...delivery({ planned_rider_id: RIDER }), ...payment }]] as const) {
      const response = await without.app.inject({ method: 'POST', url, headers: { 'idempotency-key': 'k-111' }, payload: body });
      expect({ url, status: response.statusCode, error: response.json().error }).toEqual({ url, status: 403, error: 'FORBIDDEN' });
    }
    expect(without.calls).toEqual([]);
    const { app, calls } = setup(ctx('CASHIER'));
    await app.inject({ method: 'POST', url: '/api/pos/orders', headers: { 'idempotency-key': 'k-111' }, payload: delivery({ planned_rider_id: RIDER }) });
    expect(calls[0]?.method).toBe('createOrder');
    expect(calls[0]?.args[0]).toMatchObject({ planned_rider_id: RIDER });
  });
});
