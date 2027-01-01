import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { bucketOf, dueAging, dueGroups, dueGroupsQuerySchema, dueSummary, type DueItem } from '../../src/pos/domain/due-orders.js';
import { viewHistoryEvent, type OrderHistoryRow } from '../../src/pos/domain/order-history.js';
import { dispatcherQuerySchema } from '../../src/pos/domain/rider-schemas.js';
import type { Dispatcher } from '../../src/pos/domain/rider-types.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity Phase 2 Part B without a database: 2.8 Delivered / Dispatcher, 2.5 Due orders, 2.4 Item history.
 * The query schemas, the pure due sums and the history view rule, and the routes through Fastify inject with fake
 * repositories (permission first, then the request).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const ctx = (role: AuthContext['role'], drop: string[] = []): AuthContext => {
  const auth = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return { ...auth, permissions: new Set([...(auth.permissions ?? [])].filter(code => !drop.includes(code))) };
};

function setup(auth: AuthContext, answer: unknown) {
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

const item = (over: Partial<DueItem>): DueItem => ({
  kind: 'UNPAID_ORDER', order_id: ID, order_number: 1, order_type: 'TAKEAWAY', customer_id: null, customer_name: null, customer_phone: null,
  customer_type: null, credit_limit: null, at: '2026-12-01T00:00:00.000000Z', days: 0, amount: '100.00', ...over,
});

describe('query schemas (strict)', () => {
  it('dispatcher: optional day_id only', () => {
    expect(dispatcherQuerySchema.parse({})).toEqual({});
    expect(dispatcherQuerySchema.parse({ day_id: ID })).toEqual({ day_id: ID });
    expect(dispatcherQuerySchema.safeParse({ day_id: 'x' }).success).toBe(false);
    expect(dispatcherQuerySchema.safeParse({ branch_id: 'b' }).success).toBe(false);
  });
  it('due orders: group customer (default) | order_type | customer_type', () => {
    expect(dueGroupsQuerySchema.parse({})).toEqual({ group: 'customer' });
    expect(dueGroupsQuerySchema.parse({ group: 'customer_type' })).toEqual({ group: 'customer_type' });
    expect(dueGroupsQuerySchema.safeParse({ group: 'category' }).success).toBe(false);
    expect(dueGroupsQuerySchema.safeParse({ group: 'customer', limit: '5' }).success).toBe(false);
  });
});

describe('due sums (pure)', () => {
  const C1 = '00000000-0000-4000-8000-0000000000c1';
  const C2 = '00000000-0000-4000-8000-0000000000c2';
  const items = [
    item({ order_number: 1, days: 0, amount: '100.00' }),
    item({ kind: 'CREDIT_BILL', order_number: 2, order_type: 'DELIVERY', customer_id: C1, customer_name: 'Faisal', customer_type: 'BUSINESS',
      credit_limit: '5000.00', days: 8, amount: '250.50' }),
    item({ kind: 'CREDIT_BILL', order_number: 3, order_type: 'TAKEAWAY', customer_id: C1, customer_name: 'Faisal', customer_type: 'BUSINESS',
      credit_limit: '5000.00', days: 31, amount: '49.50' }),
    item({ kind: 'OPENING_BALANCE', order_id: null, order_number: null, order_type: null, customer_id: C2, customer_name: 'Hina',
      customer_type: 'INDIVIDUAL', credit_limit: '1000.00', days: 61, amount: '1000.00', at: '2026-10-01T00:00:00.000000Z' }),
  ];
  it('buckets: 0–7, 8–30, 31–60, 60+ (61 days and more)', () => {
    expect([0, 7, 8, 30, 31, 60, 61, 400].map(bucketOf)).toEqual(['0-7', '0-7', '8-30', '8-30', '31-60', '31-60', '60+', '60+']);
  });
  it('summary: counts, distinct customers, older than 30, the oldest', () => {
    expect(dueSummary(items, 'T')).toEqual({
      orders_due: 4, customers_due: 2, amount_due: '1400.00', older_than_30_amount: '1049.50', older_than_30_count: 2,
      oldest: { kind: 'OPENING_BALANCE', order_number: null, days: 61, customer_name: 'Hina' }, server_time: 'T',
    });
    expect(dueSummary([], 'T')).toMatchObject({ orders_due: 0, amount_due: '0.00', oldest: null });
  });
  it('aging and every grouping add up to the summary', () => {
    const aging = dueAging(items, 'T');
    expect(aging.buckets.map(b => [b.key, b.amount, b.count])).toEqual([['0-7', '100.00', 1], ['8-30', '250.50', 1], ['31-60', '49.50', 1], ['60+', '1000.00', 1]]);
    expect(aging.total).toBe('1400.00');
    for (const group of ['customer', 'order_type', 'customer_type'] as const) {
      const rows = dueGroups(items, group, 'T').rows;
      const cents = rows.reduce((sum, row) => sum + Math.round(Number(row.amount_due) * 100), 0);
      expect([group, cents, rows.reduce((n, row) => n + row.orders, 0)]).toEqual([group, 140000, 4]);
    }
    const byCustomer = dueGroups(items, 'customer', 'T').rows;
    expect(byCustomer.map(r => [r.key, r.label, r.amount_due, r.orders, r.oldest_days, r.credit_limit])).toEqual([
      [C2, 'Hina', '1000.00', 1, 61, '1000.00'], [C1, 'Faisal', '300.00', 2, 31, '5000.00'], [null, null, '100.00', 1, 0, null]]);
    expect(byCustomer[1]!.aging).toEqual({ '0-7': '0.00', '8-30': '250.50', '31-60': '49.50', '60+': '0.00' });
    expect(byCustomer.map(r => [r.credit_due, r.unpaid_orders])).toEqual([['1000.00', []], ['300.00', []], ['0.00', []]]);
    const open = { token_no: 5, table_name: null, payment_state: 'UNPAID' as const, pending_approval: null, rider_id: null, business_day_id: ID, in_due_since: null, due_by_name: null };
    const mixed = dueGroups([...items, item({ order_number: 9, customer_id: C1, customer_name: 'Faisal', amount: '1100.00', open })], 'customer', 'T').rows[0]!;
    expect(mixed).toMatchObject({ key: C1, amount_due: '1400.00', credit_due: '300.00',
      unpaid_orders: [{ id: ID, order_number: 9, order_type: 'TAKEAWAY', customer_id: C1, due: '1100.00', ...open }] });
    expect(dueGroups(items, 'order_type', 'T').rows[0]).not.toHaveProperty('unpaid_orders');
    expect(dueGroups(items, 'order_type', 'T').rows.map(r => [r.key, r.amount_due])).toEqual([[null, '1000.00'], ['DELIVERY', '250.50'], ['TAKEAWAY', '149.50']]);
  });
});

describe('history view rule (pure)', () => {
  const row = (guard: string | null): OrderHistoryRow => ({
    at: 't', kind: 'RIDER_HANDOVER', by_name: 'A', counter_name: null, department_name: null, details: { slip_number: 1 },
    hidden: { rider_name: 'Imran' }, guard,
  });
  const viewer = { seesRiders: false, seesCredit: false, userId: 'u-1', can: () => false };
  it('hidden details only with the matching view; guard and hidden never leave', () => {
    expect(viewHistoryEvent(row('RIDER'), viewer)).toEqual({ at: 't', kind: 'RIDER_HANDOVER', by_name: 'A', counter_name: null, department_name: null,
      details: { slip_number: 1 } });
    expect(viewHistoryEvent(row('RIDER'), { ...viewer, seesRiders: true }).details).toEqual({ slip_number: 1, rider_name: 'Imran' });
    expect(viewHistoryEvent(row('CREDIT'), { ...viewer, seesRiders: true }).details).toEqual({ slip_number: 1 });
    expect(viewHistoryEvent(row('APPROVAL:REFUND:u-2'), viewer).details).toEqual({ slip_number: 1 });
    expect(viewHistoryEvent(row('APPROVAL:REFUND:u-1'), viewer).details).toMatchObject({ rider_name: 'Imran' });
    expect(viewHistoryEvent(row('APPROVAL:REFUND:u-2'), { ...viewer, can: code => code === 'pos.refund.approve' }).details).toMatchObject({ rider_name: 'Imran' });
  });
});

describe('routes: permission first, then the request', () => {
  const dispatcher: Dispatcher = {
    business_day_id: ID, business_date: '2026-12-18', day_open: true, avg_delivery_minutes: null, delivered_count: 0, riders_out: 1, riders_back: 0,
    server_time: 't', riders: [{ rider: { id: ID, name: 'Imran', phone: '0300', active: true }, state: 'OUT', trips: 1, avg_round_trip_minutes: null,
      orders_due: '0.00', change_out: '0.00', outstanding: '0.00', orders: [{ customer_name: 'Sara', customer_phone: '0300 7', delivery_address: 'H 1' } as never] }],
  };

  it('POST /api/pos/rider-handovers/:id/delivered: pos.delivery.handover, then Idempotency-Key, then an empty body', async () => {
    const denied = setup(ctx('CASHIER', ['pos.delivery.handover']), { handover: {}, replay: false });
    const refused = await denied.app.inject({ method: 'POST', url: `/api/pos/rider-handovers/${ID}/delivered`, payload: {}, headers: { 'idempotency-key': 'k1' } });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    const { app, calls } = setup(ctx('CASHIER'), { handover: { id: ID }, replay: true });
    const noKey = await app.inject({ method: 'POST', url: `/api/pos/rider-handovers/${ID}/delivered`, payload: {} });
    expect([noKey.statusCode, noKey.json().error]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    const body = await app.inject({ method: 'POST', url: `/api/pos/rider-handovers/${ID}/delivered`, payload: { at: 'now' }, headers: { 'idempotency-key': 'k1' } });
    expect([body.statusCode, body.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const bad = await app.inject({ method: 'POST', url: '/api/pos/rider-handovers/nope/delivered', payload: {}, headers: { 'idempotency-key': 'k1' } });
    expect([bad.statusCode, bad.json().error]).toEqual([404, 'RIDER_HANDOVER_NOT_FOUND']);
    const ok = await app.inject({ method: 'POST', url: `/api/pos/rider-handovers/${ID}/delivered`, payload: {}, headers: { 'idempotency-key': 'k1' } });
    expect([ok.statusCode, ok.json(), ok.headers['idempotent-replay']]).toEqual([200, { handover: { id: ID } }, 'true']);
    expect(calls.map(c => c.method)).toEqual(['markDelivered']);
  });

  it('GET /api/pos/dispatcher: pos.rider.view; the customer only with customer.view', async () => {
    const denied = setup(ctx('CASHIER', ['pos.rider.view']), dispatcher);
    expect((await denied.app.inject({ method: 'GET', url: '/api/pos/dispatcher' })).statusCode).toBe(403);
    const full = await setup(ctx('CASHIER'), dispatcher).app.inject({ method: 'GET', url: `/api/pos/dispatcher?day_id=${ID}` });
    expect(full.json().riders[0].orders[0]).toEqual({ customer_name: 'Sara', customer_phone: '0300 7', delivery_address: 'H 1' });
    const blind = await setup(ctx('CASHIER', ['customer.view']), dispatcher).app.inject({ method: 'GET', url: '/api/pos/dispatcher' });
    expect(blind.json().riders[0].orders[0]).toEqual({ customer_name: null, customer_phone: null, delivery_address: null });
    expect((await setup(ctx('CASHIER'), dispatcher).app.inject({ method: 'GET', url: '/api/pos/dispatcher?day_id=x' })).statusCode).toBe(400);
  });

  it('due orders: customer.view and pos.order.view, strict queries', async () => {
    const answer = { items: [item({})], server_time: 't' };
    for (const drop of ['customer.view', 'pos.order.view']) {
      const { app } = setup(ctx('CASHIER', [drop]), answer);
      for (const url of ['/api/pos/due-orders/summary', '/api/pos/due-orders', '/api/pos/due-orders/aging']) {
        expect([drop, url, (await app.inject({ method: 'GET', url })).statusCode]).toEqual([drop, url, 403]);
      }
    }
    const { app } = setup(ctx('CASHIER'), answer);
    expect((await app.inject({ method: 'GET', url: '/api/pos/due-orders/summary' })).json()).toMatchObject({ orders_due: 1, amount_due: '100.00' });
    expect((await app.inject({ method: 'GET', url: '/api/pos/due-orders?group=order_type' })).json().rows[0]).toMatchObject({ key: 'TAKEAWAY' });
    expect((await app.inject({ method: 'GET', url: '/api/pos/due-orders/aging' })).json().buckets).toHaveLength(4);
    expect((await app.inject({ method: 'GET', url: '/api/pos/due-orders?group=x' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/pos/due-orders/summary?x=1' })).statusCode).toBe(400);
  });

  it('GET /api/pos/orders/:id/history: pos.order.view; unknown -> 404; hidden details by the caller', async () => {
    const rows: OrderHistoryRow[] = [{ at: 't', kind: 'RIDER_HANDOVER', by_name: 'A', counter_name: null, department_name: null, details: {},
      hidden: { rider_name: 'Imran' }, guard: 'RIDER' }];
    expect((await setup(ctx('CASHIER', ['pos.order.view']), null).app.inject({ method: 'GET', url: `/api/pos/orders/${ID}/history` })).statusCode).toBe(403);
    const missing = await setup(ctx('CASHIER'), null).app.inject({ method: 'GET', url: `/api/pos/orders/${ID}/history` });
    expect([missing.statusCode, missing.json().error]).toEqual([404, 'POS_ORDER_NOT_FOUND']);
    const answer = { order_number: 7, events: rows, server_time: 't' };
    const seen = await setup(ctx('CASHIER'), answer).app.inject({ method: 'GET', url: `/api/pos/orders/${ID}/history` });
    expect(seen.json()).toEqual({ order_id: ID, order_number: 7, server_time: 't',
      events: [{ at: 't', kind: 'RIDER_HANDOVER', by_name: 'A', counter_name: null, department_name: null, details: { rider_name: 'Imran' } }] });
    const blind = await setup(ctx('CASHIER', ['pos.rider.view']), answer).app.inject({ method: 'GET', url: `/api/pos/orders/${ID}/history` });
    expect(blind.json().events[0].details).toEqual({});
  });
});
