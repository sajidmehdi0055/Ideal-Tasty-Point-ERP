import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { kdsTicketLiveFields, posOrderFields, posOrderLiveFields } from '../../src/pos/domain/order-live.js';
import { addLinesSchema, createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import type { PosOrderRow } from '../../src/pos/domain/order-types.js';
import { setupCreateSchema, setupPatchSchema } from '../../src/pos/domain/schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.4 without a database (docs/engineering/mahir-1.4-waiter-covers-contract.md 5): the create and
 * add-items schemas (table optional on Dine-in, waiter and covers dine-in only, covers 1 … 99), the waiter setup
 * schemas, the live shapes, and the waiter routes through Fastify inject with fake repositories (permission pos.setup).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const WAITER = '00000000-0000-4000-8000-00000000a001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role']): AuthContext => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);

function setup(auth: AuthContext) {
  const calls: { method: string; args: unknown[] }[] = [];
  const fake = <T>(answer: unknown) => new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
      calls.push({ method, args });
      return answer;
    }),
  }) as T;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const row = { id: WAITER, name: 'Ali', sort_order: 0, active: true, created_at: '2026-12-17T10:00:00.000000Z', updated_at: '2026-12-17T10:00:00.000000Z' };
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posOrderRepository: fake<PosOrderRepository>({}),
    posRepository: fake<PosRepository>({ value: row, menuVersion: null }), authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

const order = (extra: Record<string, unknown>) => ({
  pos_counter_id: ID, order_type: 'DINE_IN', menu_version: '1', expected_total: '100',
  lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }], ...extra,
});
const issuesOf = (schema: typeof createOrderSchema | typeof addLinesSchema, body: unknown) => {
  const result = schema.safeParse(body);
  return result.success ? [] : result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
};
const addBody = (extra: Record<string, unknown>) => ({
  menu_version: '1', expected_batch_total: '100', lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }], ...extra,
});

describe('order create schema (5.2, B-1, D-1, D-3, D-5)', () => {
  it('Dine-in without a table, with or without a waiter and covers, passes', () => {
    expect(issuesOf(createOrderSchema, order({}))).toEqual([]);
    expect(issuesOf(createOrderSchema, order({ pos_table_id: null, waiter_id: null, covers: null }))).toEqual([]);
    expect(issuesOf(createOrderSchema, order({ pos_table_id: ID, waiter_id: WAITER, covers: 4 }))).toEqual([]);
    expect(createOrderSchema.parse(order({ waiter_id: WAITER, covers: 99 }))).toMatchObject({ waiter_id: WAITER, covers: 99 });
  });

  it('covers 0, 100, 2.5 or text: 400 on covers', () => {
    for (const covers of [0, 100, 2.5, -1, '4']) {
      expect({ covers, issues: issuesOf(createOrderSchema, order({ covers })) }).toEqual({ covers, issues: [expect.stringMatching(/^covers: /)] });
    }
  });

  it('a waiter or covers on any other type: 400 "Only a dine-in order has a waiter and covers"', () => {
    for (const type of ['TAKEAWAY', 'CAR_SERVICE']) {
      expect(issuesOf(createOrderSchema, order({ order_type: type, order_reference: 'LEA-1', waiter_id: WAITER, covers: 2 })))
        .toEqual(['waiter_id: Only a dine-in order has a waiter and covers', 'covers: Only a dine-in order has a waiter and covers']);
    }
    const delivery = { order_type: 'DELIVERY', customer_id: ID, delivery_address: 'House 1', delivery_area_id: ID, expected_delivery_charge: '0' };
    expect(issuesOf(createOrderSchema, order({ ...delivery, covers: 3 }))).toEqual(['covers: Only a dine-in order has a waiter and covers']);
    expect(issuesOf(createOrderSchema, order({ ...delivery, order_type: 'MARKET_DELIVERY', waiter_id: WAITER })))
      .toEqual(['waiter_id: Only a dine-in order has a waiter and covers']);
    // null on another type is "none": allowed.
    expect(issuesOf(createOrderSchema, order({ order_type: 'TAKEAWAY', waiter_id: null, covers: null }))).toEqual([]);
  });

  it('a waiter id that is not a uuid: 400', () => {
    expect(issuesOf(createOrderSchema, order({ waiter_id: 'ali' }))).toEqual([expect.stringMatching(/^waiter_id: /)]);
  });
});

describe('add items schema (5.3, D-6)', () => {
  it('waiter and covers optional; null clears; covers 1 … 99 whole numbers', () => {
    expect(issuesOf(addLinesSchema, addBody({}))).toEqual([]);
    expect(issuesOf(addLinesSchema, addBody({ waiter_id: null, covers: null }))).toEqual([]);
    expect(addLinesSchema.parse(addBody({ waiter_id: WAITER, covers: 6 }))).toMatchObject({ waiter_id: WAITER, covers: 6 });
    for (const covers of [0, 100, 1.5]) expect(issuesOf(addLinesSchema, addBody({ covers }))).toEqual([expect.stringMatching(/^covers: /)]);
    expect(issuesOf(addLinesSchema, addBody({ table_id: ID }))).not.toEqual([]);
  });
});

describe('waiter setup schemas (5.1)', () => {
  it('name 1 … 40, trimmed; strict; a patch needs one field', () => {
    expect(setupCreateSchema('WAITER').parse({ name: '  Ali  ', sort_order: 2 })).toEqual({ name: 'Ali', sort_order: 2 });
    expect(setupCreateSchema('WAITER').safeParse({ name: 'x'.repeat(41) }).success).toBe(false);
    expect(setupCreateSchema('WAITER').safeParse({ name: '' }).success).toBe(false);
    expect(setupCreateSchema('WAITER').safeParse({ name: 'Ali', phone: '0300' }).success).toBe(false);
    expect(setupPatchSchema('WAITER').safeParse({}).success).toBe(false);
    expect(setupPatchSchema('WAITER').parse({ active: false })).toEqual({ active: false });
    expect(setupPatchSchema('WAITER').safeParse({ stock_location_id: ID }).success).toBe(false);
  });
});

describe('live shapes (5.4)', () => {
  const iso = '2026-12-17T10:00:00.123456Z';
  const row: PosOrderRow = {
    id: ID, order_number: 1, business_day_id: ID, token_no: 23, order_type: 'DINE_IN', table_name: null, customer_name: null, counter_name: 'POS 1',
    kitchen_status: 'IN_KITCHEN', tickets_total: 1, tickets_ready: 0, items_total: '100.00', grand_total: '100.00', created_at: iso, ready_at: null, done_at: null,
    payment_state: 'UNPAID', rider_id: null, pending_approval: null, order_reference: null, customer_id: null,
    waiter_id: WAITER, waiter_name: 'Ali', covers: 4, planned_rider_id: null, live_version: '1',
  };

  it('POS_ORDER carries waiter_id, waiter_name and covers; covers out of range or a name over 40 are refused', () => {
    expect(posOrderFields(row)).toMatchObject({ waiter_id: WAITER, waiter_name: 'Ali', covers: 4, token_no: 23, table_name: null });
    const { live_version: _v, ...fields } = row;
    void _v;
    expect(posOrderLiveFields.safeParse({ ...fields, covers: 0 }).success).toBe(false);
    expect(posOrderLiveFields.safeParse({ ...fields, covers: 100 }).success).toBe(false);
    expect(posOrderLiveFields.safeParse({ ...fields, waiter_name: 'x'.repeat(41) }).success).toBe(false);
    expect(posOrderLiveFields.safeParse({ ...fields, waiter_id: 'ali' }).success).toBe(false);
    expect(posOrderLiveFields.safeParse({ ...fields, waiter_id: null, waiter_name: null, covers: null }).success).toBe(true);
    const { covers: _c, ...withoutCovers } = fields;
    void _c;
    expect(posOrderLiveFields.safeParse(withoutCovers).success).toBe(false);
  });

  it('KDS_TICKET carries waiter_name and covers (no waiter id, no money)', () => {
    const card = {
      id: ID, order_id: ID, order_number: 1, token_no: 23, order_type: 'DINE_IN', order_reference: null, table_name: null, waiter_name: 'Ali', covers: 4, kitchen_remark: null, customer_name: null, taken_by_name: 'Ayesha', customer_allergy: null,
      department_id: ID, department_name: 'Pizza', batch_no: 1, status: 'NEW', order_done: false, sent_at: iso, ready_at: null, cancel_alert: false, lines: [],
    };
    expect(kdsTicketLiveFields.safeParse(card).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, waiter_id: WAITER }).success).toBe(false);
    expect(kdsTicketLiveFields.safeParse({ ...card, covers: 100 }).success).toBe(false);
  });
});

describe('waiter routes (5.1, D-10): pos.setup only; no DELETE', () => {
  it('Manager lists, adds and edits waiters through the generic setup repository (kind WAITER)', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    expect((await app.inject({ method: 'POST', url: '/api/pos/waiters', payload: { name: ' Ali ' } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'PATCH', url: `/api/pos/waiters/${WAITER}`, payload: { active: false } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/pos/waiters?active=true' })).statusCode).toBe(200);
    expect(calls.map(call => [call.method, call.args[0]])).toEqual([['createSetup', 'WAITER'], ['updateSetup', 'WAITER'], ['listSetup', 'WAITER']]);
    expect(calls[0]!.args[1]).toEqual({ name: 'Ali' });
    const bad = await app.inject({ method: 'POST', url: '/api/pos/waiters', payload: { name: 'x'.repeat(41) } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await app.inject({ method: 'DELETE', url: `/api/pos/waiters/${WAITER}` })).statusCode).toBe(404);
  });

  it('Cashier: 403 on list, add and edit; nothing reaches the repository', async () => {
    const { app, calls } = setup(ctx('CASHIER'));
    for (const [method, url, payload] of [['GET', '/api/pos/waiters', undefined], ['POST', '/api/pos/waiters', { name: 'Ali' }],
      ['PATCH', `/api/pos/waiters/${WAITER}`, { active: false }]] as const) {
      const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      expect([method, response.statusCode, response.json().error]).toEqual([method, 403, 'FORBIDDEN']);
    }
    expect(calls).toEqual([]);
  });
});
