import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { ActivityLogRow, IdsByEntity, NamesByEntity } from '../../src/activity/domain/activity-types.js';
import { changeText, present } from '../../src/activity/domain/present.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import type { PosPaymentRepository } from '../../src/pos/application/payment-repository.js';
import { kdsTicketLiveFields, posOrderLiveFields } from '../../src/pos/domain/order-live.js';
import { addLinesSchema, createOrderSchema, orderCustomerSchema } from '../../src/pos/domain/order-schemas.js';
import { allergyPreferenceSchema, counterCustomerSchema, parsePayAndSend } from '../../src/pos/domain/pay-schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * CRM-6 without a database (docs/engineering/crm-6-counter-kitchen-contract.md 4): the request shapes, 403 before 400 on
 * the two new routes, the kitchen live row and the activity log's words.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const CUSTOMER = '00000000-0000-4000-8000-00000000c001';
const iso = '2026-12-31T09:00:00.000000Z';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], codes?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return codes ? { ...base, permissions: new Set(codes) } : base;
};

function setup(auth: AuthContext) {
  const calls: { method: string; args: unknown[] }[] = [];
  const fake = <T>() => new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return { id: ID, credit_request: null }; }),
  }) as T;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posOrderRepository: fake<PosOrderRepository>(), posPaymentRepository: fake<PosPaymentRepository>(),
    authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

const lines = [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }];
const order = (extra: Record<string, unknown>) => ({ pos_counter_id: ID, order_type: 'DINE_IN', menu_version: '1', expected_total: '100', lines, ...extra });
const addBody = (extra: Record<string, unknown>) => ({ menu_version: '1', expected_batch_total: '100', lines, ...extra });

describe('order requests (R-1, R-2, R-3)', () => {
  it('a dine-in order takes customer_id, with or without a table; a typed name or phone stays refused', () => {
    expect(createOrderSchema.parse(order({ customer_id: CUSTOMER })).customer_id).toBe(CUSTOMER);
    expect(createOrderSchema.parse(order({ customer_id: CUSTOMER, pos_table_id: ID, waiter_id: ID, covers: 2 })).customer_id).toBe(CUSTOMER);
    expect(createOrderSchema.parse(order({})).customer_id).toBeUndefined();
    for (const typed of [{ customer_name: 'Ali' }, { customer_phone: '0300 1234567' }, { customer_id: CUSTOMER, customer_phone: '0300 1234567' }, { customer_id: null }, { customer_id: 'ali' }]) {
      expect([typed, createOrderSchema.safeParse(order(typed)).success]).toEqual([typed, false]);
    }
    expect(parsePayAndSend({ ...order({ customer_id: CUSTOMER }), payment: { expected_bill_total: '100', parts: [{ method_id: ID, amount: '100', tendered: '100' }] } })
      .order.customer_id).toBe(CUSTOMER);
  });

  it('"Add items" takes customer_id (a uuid or null); still at least one line', () => {
    expect(addLinesSchema.parse(addBody({ customer_id: CUSTOMER })).customer_id).toBe(CUSTOMER);
    expect(addLinesSchema.parse(addBody({ customer_id: null })).customer_id).toBeNull();
    expect(addLinesSchema.parse(addBody({})).customer_id).toBeUndefined();
    expect(addLinesSchema.safeParse(addBody({ customer_id: 'ali' })).success).toBe(false);
    expect(addLinesSchema.safeParse({ ...addBody({ customer_id: CUSTOMER }), lines: [] }).success).toBe(false);
  });

  it('the PUT body is exactly { customer_id: uuid | null }', () => {
    expect(orderCustomerSchema.parse({ customer_id: CUSTOMER })).toEqual({ customer_id: CUSTOMER });
    expect(orderCustomerSchema.parse({ customer_id: null })).toEqual({ customer_id: null });
    for (const body of [{}, { customer_id: 'ali' }, { customer_id: CUSTOMER, waiter_id: ID }, { customer_id: CUSTOMER, customer_name: 'Ali' }]) {
      expect([body, orderCustomerSchema.safeParse(body).success]).toEqual([body, false]);
    }
  });

  it('no request takes customer_allergy (strict: 400)', () => {
    expect(createOrderSchema.safeParse(order({ customer_id: CUSTOMER, customer_allergy: 'Anda' })).success).toBe(false);
    expect(createOrderSchema.safeParse(order({ order_type: 'TAKEAWAY', customer_id: CUSTOMER, customer_allergy: null })).success).toBe(false);
    expect(addLinesSchema.safeParse(addBody({ customer_allergy: 'Anda' })).success).toBe(false);
    expect(orderCustomerSchema.safeParse({ customer_id: CUSTOMER, customer_allergy: 'Anda' }).success).toBe(false);
  });
});

describe('PUT /api/pos/orders/:id/customer', () => {
  it('needs pos.order.create: 403 before a wrong body\'s 400; a malformed id is an unknown order', async () => {
    const denied = setup(ctx('CASHIER', ['pos.order.view', 'customer.view']));
    const refused = await denied.app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/customer`, payload: { nonsense: true } });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    const { app, calls } = setup(ctx('CASHIER'));
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/customer`, payload: { nonsense: true } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/customer`, payload: {} })).statusCode).toBe(400);
    const unknown = await app.inject({ method: 'PUT', url: '/api/pos/orders/nope/customer', payload: { customer_id: null } });
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, 'POS_ORDER_NOT_FOUND']);
    expect(calls).toEqual([]);
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/customer`, payload: { customer_id: CUSTOMER } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `/api/pos/orders/${ID}/customer`, payload: { customer_id: null } })).statusCode).toBe(200);
    expect(calls.map(call => [call.method, ...call.args.slice(0, 2)])).toEqual([['setOrderCustomer', ID, CUSTOMER], ['setOrderCustomer', ID, null]]);
  });
});

describe('PATCH /api/pos/customers/:id/allergy-preference (R-7)', () => {
  const url = `/api/pos/customers/${CUSTOMER}/allergy-preference`;

  it('takes allergy and preference only, at least one; null clears; the limits of CRM-2', () => {
    expect(allergyPreferenceSchema.parse({ allergy: ' Anda ' })).toEqual({ allergy: 'Anda' });
    expect(allergyPreferenceSchema.parse({ preference: 'Kam mirch', allergy: null })).toEqual({ preference: 'Kam mirch', allergy: null });
    expect(allergyPreferenceSchema.parse({ allergy: 'x'.repeat(100), preference: 'y'.repeat(200) })).toBeTruthy();
    for (const body of [{}, { allergy: 'x'.repeat(101) }, { preference: 'y'.repeat(201) }, { allergy: 'a\u0007b' }, { allergy: 'Anda', name: 'Ali' }, { phone: '0300 1234567' },
      { preference: 'x', credit_allowed: true }, { allergy: 'x', credit_limit: '5' }, { allergy: 'x', active: false }, { allergy: 'x', blacklisted: true }, { allergy: 'x', note: 'abc' }]) {
      expect([body, allergyPreferenceSchema.safeParse(body).success]).toEqual([body, false]);
    }
  });

  it('a Cashier may; without customer.view or pos.order.create 403 before the body; the customer record itself stays with customer.credit.manage', async () => {
    for (const codes of [['pos.order.create'], ['customer.view'], ['customer.view', 'pos.order.view']]) {
      const { app, calls } = setup(ctx('CASHIER', codes));
      const response = await app.inject({ method: 'PATCH', url, payload: { name: 'Ali' } });
      expect([codes, response.statusCode, response.json().error]).toEqual([codes, 403, 'FORBIDDEN']);
      expect(calls).toEqual([]);
    }
    const { app, calls } = setup(ctx('CASHIER'));
    expect((await app.inject({ method: 'PATCH', url, payload: { name: 'Ali' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/pos/customers/nope/allergy-preference', payload: { allergy: 'Anda' } })).json().error).toBe('CUSTOMER_NOT_FOUND');
    expect(calls).toEqual([]);
    expect((await app.inject({ method: 'PATCH', url, payload: { allergy: 'Anda', preference: null } })).statusCode).toBe(200);
    expect(calls.map(call => [call.method, ...call.args.slice(0, 2)])).toEqual([['setAllergyPreference', CUSTOMER, { allergy: 'Anda', preference: null }]]);
    const edit = await app.inject({ method: 'PATCH', url: `/api/pos/customers/${CUSTOMER}`, payload: { allergy: 'Anda' } });
    expect([edit.statusCode, edit.json().error]).toEqual([403, 'FORBIDDEN']);
  });

  it('the Counter\'s new-customer form takes the two texts (R-6), still no credit field', () => {
    expect(counterCustomerSchema.parse({ name: 'Ali', phone: '0300 1234567', allergy: 'Anda', preference: 'Kam mirch' })).toMatchObject({ allergy: 'Anda', preference: 'Kam mirch' });
    expect(counterCustomerSchema.safeParse({ name: 'Ali', phone: '0300 1234567', allergy: 'x'.repeat(101) }).success).toBe(false);
    expect(counterCustomerSchema.safeParse({ name: 'Ali', phone: '0300 1234567', preference: 'a\u0000b' }).success).toBe(false);
    expect(counterCustomerSchema.safeParse({ name: 'Ali', phone: '0300 1234567', allergy: 'Anda', credit_allowed: true }).success).toBe(false);
  });
});

describe('live rows (R-4)', () => {
  const card = {
    id: ID, order_id: ID, order_number: 1, token_no: 23, order_type: 'DINE_IN', order_reference: null, table_name: 'T4', waiter_name: null, covers: null,
    kitchen_remark: null, customer_name: 'Imran Ali', taken_by_name: 'Ayesha', customer_allergy: 'Mungphali', department_id: ID, department_name: 'BBQ', batch_no: 1,
    status: 'NEW', order_done: false, sent_at: iso, ready_at: null, cancel_alert: false, lines: [],
  };

  it('KDS_TICKET carries customer_allergy (≤ 100, nullable, required); never a phone, an address, a preference or money', () => {
    expect(kdsTicketLiveFields.safeParse(card).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, customer_allergy: null }).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, customer_allergy: 'x'.repeat(100) }).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, customer_allergy: 'x'.repeat(101) }).success).toBe(false);
    expect(kdsTicketLiveFields.safeParse({ ...card, customer_allergy: undefined }).success).toBe(false);
    for (const extra of [{ customer_phone: '0300' }, { delivery_address: 'X' }, { preference: 'Kam mirch' }, { customer_preference: 'Kam mirch' }, { customer_id: ID }, { total: '100.00' }]) {
      expect([extra, kdsTicketLiveFields.safeParse({ ...card, ...extra }).success]).toEqual([extra, false]);
    }
  });

  it('POS_ORDER is unchanged: no allergy on the board row', () => {
    const row = {
      id: ID, order_number: 1, business_day_id: ID, token_no: null, order_type: 'DINE_IN', table_name: 'T4', customer_name: 'Imran Ali', counter_name: 'POS 1',
      kitchen_status: 'IN_KITCHEN', tickets_total: 1, tickets_ready: 0, items_total: '100.00', grand_total: '100.00', created_at: iso, ready_at: null, done_at: null,
      payment_state: 'UNPAID', rider_id: null, pending_approval: null, order_reference: null, customer_id: CUSTOMER, waiter_id: null, waiter_name: null, covers: null,
      planned_rider_id: null,
    };
    expect(posOrderLiveFields.safeParse(row).success).toBe(true);
    expect(posOrderLiveFields.safeParse({ ...row, customer_allergy: 'Mungphali' }).success).toBe(false);
  });
});

describe('the activity log (AC-5): the customer by name, the allergy never', () => {
  const NAMES: Record<string, Record<string, Record<string, string | null>>> = {
    person: { [ID]: { name: 'Cashier 1' } }, customer: { [CUSTOMER]: { name: 'Ahmed' }, [ID]: { name: 'Bilal' } }, order: { [ID]: { name: '1042' } },
  };
  const load = async (ids: IdsByEntity): Promise<NamesByEntity> =>
    Object.fromEntries(Object.entries(ids).map(([entity, list]) => [entity, new Map(list.flatMap(one => (NAMES[entity]?.[one] ? [[one, NAMES[entity][one]] as const] : [])))]));
  const HIDDEN = '(hidden)'; // what activity_hide leaves of a value that is not null
  const row = (action: string, before_data: unknown, after_data: unknown): ActivityLogRow => ({
    source: 'pos_order_audit', id: ID, at: iso, at_text: '2026-12-31 09:00:00+00', section: 'ORDERS', kind: 'CHANGE', important: false,
    actor_id: ID, actor_role: 'CASHIER', entity_type: 'ORDER', action, entity_id: ID, before_data, after_data, ip: null,
  });
  const shown = async (action: string, before: unknown, after: unknown) => {
    const answer = (await present([row(action, before, after)], load))[0]!;
    return { text: answer.text, order: answer.order_number, changes: answer.changes.map(changeText) };
  };

  it('SET_CUSTOMER: set, changed and removed', async () => {
    const set = await shown('SET_CUSTOMER', { customer_id: null, allergy: null }, { customer_id: CUSTOMER, allergy: HIDDEN });
    expect(set).toMatchObject({ text: 'ne order #1042 ka customer badla', order: '1042' });
    expect(set.changes).toHaveLength(2);
    expect(set.changes[0]).toContain('Ahmed');
    expect(set.changes[1]).toMatch(/^Allergy/);
    const changed = await shown('SET_CUSTOMER', { customer_id: CUSTOMER, allergy: HIDDEN }, { customer_id: ID, allergy: HIDDEN });
    expect(changed.changes).toHaveLength(2);
    expect(changed.changes[0]).toContain('Ahmed');
    expect(changed.changes[0]).toContain('Bilal');
    const removed = await shown('SET_CUSTOMER', { customer_id: CUSTOMER, allergy: null }, { customer_id: null, allergy: null });
    expect(removed.changes).toHaveLength(1);
    expect(removed.changes[0]).toContain('Ahmed');
    expect(JSON.stringify([set, changed, removed])).not.toMatch(/Mungphali/);
  });

  it('ADD_LINES: the customer and the allergy only when they changed', async () => {
    const plain = await shown('ADD_LINES', { items_total: '300.00', last_batch_no: 1 }, { items_total: '600.00', last_batch_no: 2, lines: [] });
    expect(plain.changes.join('|')).not.toMatch(/Customer|Allergy/);
    const both = await shown('ADD_LINES', { items_total: '300.00', last_batch_no: 1, customer_id: null, allergy: null },
      { items_total: '600.00', last_batch_no: 2, lines: [], customer_id: CUSTOMER, allergy: HIDDEN });
    expect(both.changes.some(text => text.includes('Ahmed'))).toBe(true);
    expect(both.changes.some(text => /^Allergy/.test(text))).toBe(true);
    const allergy = await shown('ADD_LINES', { items_total: '300.00', last_batch_no: 1, allergy: HIDDEN }, { items_total: '600.00', last_batch_no: 2, lines: [], allergy: HIDDEN });
    expect(allergy.changes.some(text => /^Allergy/.test(text))).toBe(true);
    expect(allergy.changes.join('|')).not.toMatch(/Customer/);
  });
});
