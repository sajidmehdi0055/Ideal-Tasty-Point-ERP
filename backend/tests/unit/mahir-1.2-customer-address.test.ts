import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { COUNTER_CUSTOMER_ADD } from '../../src/pos/application/customer-service.js';
import type { PosPaymentRepository } from '../../src/pos/application/payment-repository.js';
import { createOrderSchema, requireDeliveryCustomer } from '../../src/pos/domain/order-schemas.js';
import { counterCustomerSchema, customerCreateSchema, customerPatchSchema, parsePayAndSend } from '../../src/pos/domain/pay-schemas.js';
import { AppError } from '../../src/errors.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.2 without a database (docs/engineering/mahir-1.2-customer-address-contract.md 3 – 5):
 * request shapes, permissions (Q-1 option a) and the delivery-customer rule, through Fastify inject with a fake repository.
 */
const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
const ADDRESS = '00000000-0000-4000-8000-00000000a001';
const ID = '00000000-0000-4000-8000-000000000001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], codes?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return codes ? { ...base, permissions: new Set(codes) } : base;
};

function setup(auth: AuthContext) {
  const calls: { method: string; args: unknown[] }[] = [];
  const answer = { id: CUSTOMER };
  // Every repository method records its call and answers a stub; unused ones are never reached.
  const repository = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return answer; }),
  }) as PosPaymentRepository;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posPaymentRepository: repository, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

describe('Counter customer routes: permissions (contract 5, Q-1 option a)', () => {
  it('the Counter add needs pos.order.create + customer.view, kept in one constant', () => {
    expect(COUNTER_CUSTOMER_ADD).toEqual(['pos.order.create', 'customer.view']);
  });

  it('a Cashier (starting rights) may search, add a customer and an address, see addresses and history; not edit an address', async () => {
    const { app, calls } = setup(ctx('CASHIER'));
    const cases: [string, string, unknown, number][] = [
      ['GET', '/api/pos/customers/lookup?q=0300', undefined, 200],
      ['POST', '/api/pos/customers/counter', { name: 'Ali', phone: '0300 1234567' }, 201],
      ['GET', `/api/pos/customers/${CUSTOMER}/addresses`, undefined, 200],
      ['POST', `/api/pos/customers/${CUSTOMER}/addresses`, { label: 'GHAR', address_text: 'House 1' }, 201],
      ['GET', `/api/pos/customers/${CUSTOMER}/history`, undefined, 200],
      ['PATCH', `/api/pos/customers/${CUSTOMER}/addresses/${ADDRESS}`, { active: false }, 403],
    ];
    for (const [method, url, payload, status] of cases) {
      const response = await app.inject({ method: method as 'GET', url, ...(payload ? { payload: payload as object } : {}) });
      expect({ url, method, status: response.statusCode }).toEqual({ url, method, status });
    }
    expect(calls.map(c => c.method)).toEqual(['lookupCustomers', 'createCounterCustomer', 'addresses', 'addAddress', 'customerHistory']);
    // The Counter create never carries a credit field to the repository.
    expect(calls[1]!.args[0]).toEqual({ name: 'Ali', phone: '0300 1234567' });
  });

  it('without pos.order.create: 403 on the Counter add and address add; without pos.order.view: 403 on the history', async () => {
    const { app, calls } = setup(ctx('CASHIER', ['customer.view']));
    expect((await app.inject({ method: 'POST', url: '/api/pos/customers/counter', payload: { name: 'Ali', phone: '0300 1234567' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/pos/customers/${CUSTOMER}/addresses`, payload: { label: 'GHAR', address_text: 'x' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/pos/customers/${CUSTOMER}/history` })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/pos/customers/lookup?q=Ali' })).statusCode).toBe(200);
    expect(calls.map(c => c.method)).toEqual(['lookupCustomers']);
    const none = setup(ctx('CASHIER', ['pos.order.create', 'pos.order.view']));
    expect((await none.app.inject({ method: 'GET', url: '/api/pos/customers/lookup?q=Ali' })).statusCode).toBe(403);
    expect((await none.app.inject({ method: 'POST', url: '/api/pos/customers/counter', payload: { name: 'Ali', phone: '0300 1234567' } })).statusCode).toBe(403);
  });

  it('an address edit needs customer.credit.manage (Manager); a malformed id is 404', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    expect((await app.inject({ method: 'PATCH', url: `/api/pos/customers/${CUSTOMER}/addresses/${ADDRESS}`, payload: { active: false } })).statusCode).toBe(200);
    expect(calls[0]).toMatchObject({ method: 'updateAddress', args: [CUSTOMER, ADDRESS, { active: false }, { branchId: 'branch-1' }] });
    const bad = await app.inject({ method: 'PATCH', url: `/api/pos/customers/${CUSTOMER}/addresses/x`, payload: { active: false } });
    expect([bad.statusCode, bad.json().error]).toEqual([404, 'ADDRESS_NOT_FOUND']);
    expect((await app.inject({ method: 'GET', url: '/api/pos/customers/nope/history' })).json().error).toBe('CUSTOMER_NOT_FOUND');
  });
});

describe('Counter customer requests (contract 4)', () => {
  it('A2 is strict: credit keys and active are refused (400); unknown labels, long texts refused', async () => {
    const { app, calls } = setup(ctx('OWNER'));
    for (const extra of [{ credit_allowed: true }, { credit_limit: '100' }, { active: false }, { outstanding: '1' }]) {
      const response = await app.inject({ method: 'POST', url: '/api/pos/customers/counter', payload: { name: 'Ali', phone: '0300 1234567', ...extra } });
      expect({ extra, status: response.statusCode, error: response.json().error }).toEqual({ extra, status: 400, error: 'VALIDATION_ERROR' });
    }
    for (const address of [{ label: 'HOME', address_text: 'x' }, { label: 'GHAR', address_text: 'x'.repeat(201) }, { label: 'GHAR' },
      { label: 'GHAR', address_text: 'x', landmark: 'y'.repeat(81) }, { label: 'GHAR', address_text: 'x', delivery_area_id: 'area' }]) {
      const response = await app.inject({ method: 'POST', url: '/api/pos/customers/counter', payload: { name: 'Ali', phone: '0300 1234567', address } });
      expect({ address, status: response.statusCode }).toEqual({ address, status: 400 });
    }
    expect(calls).toEqual([]);
  });

  it('A1: q 2 … 60 characters, limit 1 … 10 (default 8)', async () => {
    const { app, calls } = setup(ctx('OWNER'));
    for (const query of ['q=a', `q=${'a'.repeat(61)}`, 'q=ab&limit=11', 'q=ab&limit=0', 'q=ab&limit=1e1', '', 'q=ab&x=1']) {
      expect({ query, status: (await app.inject({ method: 'GET', url: `/api/pos/customers/lookup?${query}` })).statusCode }).toEqual({ query, status: 400 });
    }
    await app.inject({ method: 'GET', url: '/api/pos/customers/lookup?q=%2B92%20300' });
    await app.inject({ method: 'GET', url: '/api/pos/customers/lookup?q=Ali&limit=10' });
    expect(calls.map(c => c.args[0])).toEqual([{ q: '+92 300', limit: 8 }, { q: 'Ali', limit: 10 }]);
  });

  it('profile fields: type, phones, email, date of birth, city, NTN, blacklist; empty optional text is null', () => {
    const base = { name: 'Ali', phone: '0300 1234567' };
    expect(counterCustomerSchema.parse({ ...base, customer_type: 'BUSINESS', alt_phone: '0321-1234567', landline: '', email: ' a@b.pk ',
      date_of_birth: '1990-02-28', city: ' Karachi ', ntn: '1234567-8', blacklisted: true, blacklist_reason: ' Fake orders ', note: 'Late payer' }))
      .toEqual({ ...base, customer_type: 'BUSINESS', alt_phone: '0321-1234567', landline: null, email: 'a@b.pk', date_of_birth: '1990-02-28',
        city: 'Karachi', ntn: '1234567-8', blacklisted: true, blacklist_reason: 'Fake orders', note: 'Late payer' });
    const bad = [{ customer_type: 'SHOP' }, { alt_phone: '12' }, { email: 'a@@b' }, { email: 'ab' }, { email: 'a b@c' }, { date_of_birth: '1899-12-31' },
      { date_of_birth: '2990-01-01' }, { date_of_birth: '1990-02-30' }, { ntn: '12 34' }, { ntn: 'x'.repeat(21) }, { city: 'c'.repeat(61) },
      { blacklisted: 'yes' },
      // Mahir 1.11 (A2 / A7 / A8): blacklisted needs its reason (3 … 200); a reason goes only with blacklisted: true.
      { blacklisted: true }, { blacklisted: true, blacklist_reason: 'ab' }, { blacklisted: true, blacklist_reason: 'x'.repeat(201) },
      { blacklisted: false, blacklist_reason: 'Fake orders' }, { blacklist_reason: 'Fake orders' }];
    for (const extra of bad) expect({ extra, ok: counterCustomerSchema.safeParse({ ...base, ...extra }).success }).toEqual({ extra, ok: false });
    // A7 / A8 take the same fields; a PATCH clears an optional field with null.
    expect(customerCreateSchema.parse({ ...base, credit_allowed: false, credit_limit: '0', city: 'Lahore' }).city).toBe('Lahore');
    expect(customerPatchSchema.parse({ email: null, blacklisted: false })).toEqual({ email: null, blacklisted: false });
    expect(customerPatchSchema.safeParse({ ntn: 'bad ntn' }).success).toBe(false);
  });
});

describe('order customer (contract 3 A9)', () => {
  const order = (extra: Record<string, unknown>) => ({
    pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100',
    lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }], ...extra,
  });
  const delivery = { order_type: 'DELIVERY', delivery_address: 'House 1', delivery_area_id: ID, expected_delivery_charge: '0' };

  it('delivery without customer_id: 422 CUSTOMER_REQUIRED (also through Pay & Send); with it, no typed name or phone', () => {
    const parsed = createOrderSchema.parse(order({ ...delivery, customer_name: 'Sara', customer_phone: '0300 1234567' }));
    let error: unknown = null;
    try { requireDeliveryCustomer(parsed); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ status: 422, code: 'CUSTOMER_REQUIRED' });
    expect(() => parsePayAndSend({ ...order(delivery), payment: { expected_bill_total: '100', parts: [] } })).toThrow(AppError);
    expect(requireDeliveryCustomer(createOrderSchema.parse(order({ ...delivery, customer_id: CUSTOMER }))).customer_id).toBe(CUSTOMER);
    for (const extra of [{ customer_name: 'Sara' }, { customer_phone: '0300 1234567' }]) {
      expect(createOrderSchema.safeParse(order({ ...delivery, customer_id: CUSTOMER, ...extra })).success).toBe(false);
    }
    expect(createOrderSchema.safeParse(order({ order_type: 'DELIVERY', customer_id: CUSTOMER, delivery_area_id: ID, expected_delivery_charge: '0' })).success).toBe(false);
  });

  // CRM-6 (R-1): a dine-in order may name a saved customer; a typed name or phone stays a 400 there.
  it('takeaway: customer optional; dine-in: a saved customer only, never a typed name or phone (400)', () => {
    expect(requireDeliveryCustomer(createOrderSchema.parse(order({}))).customer_id).toBeUndefined();
    expect(createOrderSchema.parse(order({ customer_id: CUSTOMER })).customer_id).toBe(CUSTOMER);
    expect(createOrderSchema.parse(order({ customer_name: 'Walk-in' })).customer_name).toBe('Walk-in');
    expect(createOrderSchema.parse(order({ order_type: 'DINE_IN', pos_table_id: ID, customer_id: CUSTOMER })).customer_id).toBe(CUSTOMER);
    for (const typed of [{ customer_name: 'Walk-in' }, { customer_phone: '0300 1234567' }, { customer_id: CUSTOMER, customer_name: 'Walk-in' }]) {
      expect(createOrderSchema.safeParse(order({ order_type: 'DINE_IN', pos_table_id: ID, ...typed })).success).toBe(false);
    }
  });
});
