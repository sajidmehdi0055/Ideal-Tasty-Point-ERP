import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import { kdsTicketLiveFields, posOrderLiveFields } from '../../src/pos/domain/order-live.js';
import { createOrderSchema, requireDeliveryCustomer, settingsSchema } from '../../src/pos/domain/order-schemas.js';
import { assertMarketDeliveryPlan, DELIVERY_LIKE_TYPES, isDeliveryLike, ORDER_TYPES } from '../../src/pos/domain/order-types.js';
import { parsePayAndSend } from '../../src/pos/domain/pay-schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.3 without a database (docs/engineering/mahir-1.3-order-types-contract.md 4 – 7): the one order
 * type list and delivery-like helper, the Market Delivery plan rule, the create schema for the new types and the
 * reference, the settings body, and the routes through Fastify inject with a fake repository.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
const OTHER = '00000000-0000-4000-8000-00000000c002';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], codes?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return codes ? { ...base, permissions: new Set(codes) } : base;
};

function setup(auth: AuthContext) {
  const calls: { method: string; args: unknown[] }[] = [];
  const repository = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
      calls.push({ method, args });
      return { late_after_minutes: 15, car_service_enabled: true };
    }),
  }) as PosOrderRepository;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posOrderRepository: repository, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

const order = (extra: Record<string, unknown>) => ({
  pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100',
  lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }], ...extra,
});
const market = { order_type: 'MARKET_DELIVERY', customer_id: CUSTOMER, delivery_address: 'Shop 4', delivery_area_id: ID, expected_delivery_charge: '50' };
const car = (reference: unknown) => order({ order_type: 'CAR_SERVICE', order_reference: reference });
const issuesOf = (body: unknown) => {
  const result = createOrderSchema.safeParse(body);
  return result.success ? [] : result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
};
const thrown = (work: () => unknown) => {
  try { work(); } catch (error) { return error; }
  return null;
};

describe('one order type list, one delivery-like helper (contract 4)', () => {
  it('five types; Delivery and Market Delivery are delivery-like, nothing else', () => {
    expect(ORDER_TYPES).toEqual(['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE']);
    expect(DELIVERY_LIKE_TYPES).toEqual(['DELIVERY', 'MARKET_DELIVERY']);
    expect(ORDER_TYPES.filter(type => isDeliveryLike(type))).toEqual(['DELIVERY', 'MARKET_DELIVERY']);
    expect(isDeliveryLike('delivery')).toBe(false);
  });

  it('the live rows take the list and the reference; an unknown type is refused', () => {
    const row = {
      id: ID, order_number: 1, business_day_id: ID, token_no: 3, order_type: 'CAR_SERVICE', table_name: null, customer_name: null, counter_name: 'POS 1',
      kitchen_status: 'IN_KITCHEN', tickets_total: 1, tickets_ready: 0, items_total: '100.00', grand_total: '100.00', created_at: '2026-12-17T10:00:00.000000Z', ready_at: null,
      done_at: null, payment_state: 'PAID', rider_id: null, pending_approval: null, order_reference: 'LEA-1234', customer_id: null,
      // Mahir 1.4 (5.4): the row also carries the waiter and covers (null off Dine-in).
      waiter_id: null, waiter_name: null, covers: null, planned_rider_id: null, in_due_since: null,
    };
    expect(posOrderLiveFields.safeParse(row).success).toBe(true);
    expect(posOrderLiveFields.safeParse({ ...row, order_type: 'MARKET_DELIVERY', customer_id: CUSTOMER }).success).toBe(true);
    expect(posOrderLiveFields.safeParse({ ...row, order_type: 'THIRD_PARTY' }).success).toBe(false);
    expect(posOrderLiveFields.safeParse({ ...row, order_reference: 'x'.repeat(31) }).success).toBe(false);
    const { order_reference: _reference, ...withoutReference } = row;
    void _reference;
    expect(posOrderLiveFields.safeParse(withoutReference).success).toBe(false);
    expect(kdsTicketLiveFields.shape.order_type.options).toEqual([...ORDER_TYPES]);
    expect(kdsTicketLiveFields.shape.order_reference.safeParse('LEA-1234').success).toBe(true);
  });
});

describe('Market Delivery plan (contract 6.1, 6.2, 7.1; PKQ-104, Q-1 default)', () => {
  const part = (kind: string, customer: string | null = null) => ({ method: { kind }, customer_id: customer });
  const md = { order_type: 'MARKET_DELIVERY' as const, customer_id: CUSTOMER };

  it('one CREDIT part for the order\'s own customer passes (none only for a bill of 0, checked by the bill total)', () => {
    expect(() => assertMarketDeliveryPlan(md, [part('CREDIT', CUSTOMER)])).not.toThrow();
    expect(() => assertMarketDeliveryPlan(md, [])).not.toThrow();
  });

  it.each([
    ['cash', [part('CASH')]], ['card', [part('CARD')]], ['online', [part('ONLINE')]],
    ['credit for another customer', [part('CREDIT', OTHER)]], ['credit + cash', [part('CREDIT', CUSTOMER), part('CASH')]],
  ])('%s: 422 MARKET_DELIVERY_CREDIT_ONLY', (_label, parts) => {
    const error = thrown(() => assertMarketDeliveryPlan(md, parts));
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 422, code: 'MARKET_DELIVERY_CREDIT_ONLY' });
  });

  it('other types are not touched (cash on Delivery, Takeaway, Car Service)', () => {
    for (const type of ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'CAR_SERVICE'] as const) {
      expect(() => assertMarketDeliveryPlan({ order_type: type, customer_id: CUSTOMER }, [part('CASH'), part('CARD')])).not.toThrow();
    }
  });

  // Mahir 1.7 (contract 13 Q-2, PKQ-113) replaced D-6: the plain send of a Market Delivery order is no longer refused.
  it('a Market Delivery order without bill (plain send) parses with its customer; Pay & Send parses it', () => {
    expect(requireDeliveryCustomer(createOrderSchema.parse(order(market))).order_type).toBe('MARKET_DELIVERY');
    expect(parsePayAndSend({ ...order(market), payment: { expected_bill_total: '150', parts: [] } }).order.order_type).toBe('MARKET_DELIVERY');
  });
});

describe('create order body for the new types (contract 6.1, D-2, D-7, D-9)', () => {
  it('Market Delivery is delivery-like: address, area and shown charge required; customer required (422)', () => {
    expect(issuesOf(order(market))).toEqual([]);
    expect(issuesOf(order({ ...market, delivery_address: undefined }))).toEqual(['delivery_address: A delivery order needs the delivery address']);
    expect(issuesOf(order({ ...market, delivery_area_id: undefined, expected_delivery_charge: undefined }))).toEqual([
      'delivery_area_id: A delivery order needs its delivery area', 'expected_delivery_charge: Send the delivery charge the screen showed',
    ]);
    expect(issuesOf(order({ ...market, pos_table_id: ID }))).toEqual(['pos_table_id: Only a dine-in order has a table']);
    const parsed = createOrderSchema.parse(order({ ...market, customer_id: undefined, customer_name: 'Shop', customer_phone: '0300 1234567' }));
    expect(thrown(() => requireDeliveryCustomer(parsed))).toMatchObject({ status: 422, code: 'CUSTOMER_REQUIRED' });
    expect(createOrderSchema.parse(order({ ...market, delivery_charge_change: { delivery_charge: '0', reason: 'Regular shop' } })).delivery_charge_change)
      .toEqual({ delivery_charge: '0.00', reason: 'Regular shop' });
  });

  it('Car Service is takeaway-like: no table, address, area or charge; customer optional; the car number required', () => {
    expect(issuesOf(car('LEA-1234'))).toEqual([]);
    expect(createOrderSchema.parse(car(' LEA-1234 ')).order_reference).toBe('LEA-1234');
    expect(issuesOf(car(undefined))).toEqual(['order_reference: Car Service needs the car number']);
    expect(issuesOf(car('   '))).toEqual(['order_reference: Car Service needs the car number']);
    expect(issuesOf(car(null))).toEqual(['order_reference: Car Service needs the car number']);
    expect(issuesOf({ ...car('LEA-1'), delivery_address: 'House 1' })).toEqual(['delivery_address: A takeaway order has no delivery address']);
    expect(issuesOf({ ...car('LEA-1'), pos_table_id: ID })).toEqual(['pos_table_id: Only a dine-in order has a table']);
    expect(issuesOf({ ...car('LEA-1'), delivery_area_id: ID, expected_delivery_charge: '50' })).toEqual([
      'delivery_area_id: Only a delivery order has a delivery area and charge', 'expected_delivery_charge: Only a delivery order has a delivery area and charge',
    ]);
    expect(createOrderSchema.parse({ ...car('LEA-1'), customer_id: CUSTOMER }).customer_id).toBe(CUSTOMER);
    expect(requireDeliveryCustomer(createOrderSchema.parse(car('LEA-1'))).customer_id).toBeUndefined();
  });

  it('the reference: any type, 1 … 30 characters, one line; empty -> null', () => {
    expect(createOrderSchema.parse(order({ order_reference: 'Token 7' })).order_reference).toBe('Token 7');
    expect(createOrderSchema.parse(order({ order_reference: '' })).order_reference).toBeNull();
    expect(createOrderSchema.parse(order({ order_reference: 'ر'.repeat(30) })).order_reference).toBe('ر'.repeat(30));
    expect(createOrderSchema.parse(order({ order_type: 'DINE_IN', pos_table_id: ID, order_reference: 'Table guest' })).order_reference).toBe('Table guest');
    expect(createOrderSchema.parse(order({ ...market, order_reference: 'PO 55' })).order_reference).toBe('PO 55');
    for (const bad of ['x'.repeat(31), 'LEA\n1234', 'LEA\u00001', 'A\tB', 42]) {
      expect({ bad, ok: createOrderSchema.safeParse(order({ order_reference: bad })).success }).toEqual({ bad, ok: false });
    }
  });

  it('an unknown type is refused (no third-party types, PKQ-98)', () => {
    expect(createOrderSchema.safeParse(order({ order_type: 'FOODPANDA' })).success).toBe(false);
  });
});

describe('routes (contract 6.1, 6.3)', () => {
  // Mahir 1.7 (contract 13 Q-2, PKQ-113) replaced D-6: a Market Delivery order is sent unpaid through the repository;
  // without its customer it is still 422 CUSTOMER_REQUIRED before the repository.
  it('POST /api/pos/orders with Market Delivery: reaches the repository; without a customer 422 before it', async () => {
    const { app, calls } = setup(ctx('OWNER'));
    const noCustomer = await app.inject({ method: 'POST', url: '/api/pos/orders', headers: { 'idempotency-key': 'k-md-0' },
      payload: order({ ...market, customer_id: undefined, customer_name: 'Shop', customer_phone: '0300 1234567' }) });
    expect([noCustomer.statusCode, noCustomer.json().error]).toEqual([422, 'CUSTOMER_REQUIRED']);
    expect(calls).toEqual([]);
    await app.inject({ method: 'POST', url: '/api/pos/orders', headers: { 'idempotency-key': 'k-md-1' }, payload: order(market) });
    expect(calls.map(c => [c.method, (c.args[0] as { order_type: string }).order_type])).toEqual([['createOrder', 'MARKET_DELIVERY']]);
    calls.splice(0);
    const carNoRef = await app.inject({ method: 'POST', url: '/api/pos/orders', headers: { 'idempotency-key': 'k-car-1' }, payload: car(undefined) });
    expect([carNoRef.statusCode, carNoRef.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(calls).toEqual([]);
  });

  it('PATCH /api/pos/settings: pos.setup; one or both keys; strict; the changed keys reach the repository', async () => {
    const manager = setup(ctx('MANAGER'));
    const ok = await manager.app.inject({ method: 'PATCH', url: '/api/pos/settings', payload: { car_service_enabled: true } });
    expect([ok.statusCode, ok.json()]).toEqual([200, { late_after_minutes: 15, car_service_enabled: true }]);
    await manager.app.inject({ method: 'PATCH', url: '/api/pos/settings', payload: { late_after_minutes: 20, car_service_enabled: false } });
    await manager.app.inject({ method: 'PATCH', url: '/api/pos/settings', payload: { late_after_minutes: 25 } });
    expect(manager.calls.map(c => c.args[0])).toEqual([{ car_service_enabled: true }, { late_after_minutes: 20, car_service_enabled: false },
      { late_after_minutes: 25 }]);
    for (const body of [{}, { car_service_enabled: 'yes' }, { car_service_enabled: true, tax: 1 }, { late_after_minutes: 0 }]) {
      const response = await manager.app.inject({ method: 'PATCH', url: '/api/pos/settings', payload: body });
      expect({ body, status: response.statusCode }).toEqual({ body, status: 400 });
    }
    expect(manager.calls).toHaveLength(3);
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.app.inject({ method: 'PATCH', url: '/api/pos/settings', payload: { car_service_enabled: true } })).statusCode).toBe(403);
    expect(cashier.calls).toEqual([]);
    expect(settingsSchema.safeParse({ car_service_enabled: true }).success).toBe(true);
  });
});

describe('slice 1.3 review MINORs', () => {
  it('two CREDIT parts for the order\'s own customer are refused (one part only)', () => {
    const part = { method: { kind: 'CREDIT' }, customer_id: CUSTOMER };
    expect(() => assertMarketDeliveryPlan({ order_type: 'MARKET_DELIVERY', customer_id: CUSTOMER }, [part, part])).toThrow();
  });

  it('CREDIT_NOT_ALLOWED keeps the customer row only for a caller with the credit view (customer.view)', async () => {
    const { withCreditView } = await import('../../src/pos/application/credit-view.js');
    const refuse = () => { throw new AppError(409, 'CREDIT_NOT_ALLOWED', 'no credit', { customer: { id: CUSTOMER, credit_limit: '5000.00' } }); };
    const viewer = withRoleDefaults({ userId: 'm-1', role: 'MANAGER', branchId: 'b-1' }) as AuthContext;
    const blind: AuthContext = { ...viewer, permissions: new Set([...(viewer.permissions ?? [])].filter(code => code !== 'customer.view')) } as AuthContext;
    await expect(withCreditView(viewer, async () => refuse())).rejects.toMatchObject({ details: { customer: { id: CUSTOMER } } });
    const error = await withCreditView(blind, async () => refuse()).catch((caught: unknown) => caught as AppError);
    expect(error.code).toBe('CREDIT_NOT_ALLOWED');
    expect(error.details).not.toHaveProperty('customer');
  });
});
