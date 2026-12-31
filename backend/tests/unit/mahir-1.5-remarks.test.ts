import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { kdsTicketLiveFields, posOrderLiveFields } from '../../src/pos/domain/order-live.js';
import { addLinesSchema, createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import { setupCreateSchema, setupPatchSchema } from '../../src/pos/domain/schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 1.5 without a database (docs/engineering/mahir-1.5-remarks-contract.md 5): the ready-note setup
 * schemas (note text 1 … 40, Urdu text optional), the two order remarks on create (140, one plain line, blank -> null;
 * refused on "Add items"), the live shapes (KDS card: kitchen remark only; board row: neither) and the ready-note routes
 * through Fastify inject with fake repositories (permission pos.setup, no DELETE).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const NOTE = '00000000-0000-4000-8000-00000000b001';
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
  const row = {
    id: NOTE, name: 'Kam mirch', name_ur: 'کم مرچ', sort_order: 0, active: true, created_at: '2026-12-18T10:00:00.000000Z', updated_at: '2026-12-18T10:00:00.000000Z',
  };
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
  pos_counter_id: ID, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100',
  lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }], ...extra,
});
const issuesOf = (schema: typeof createOrderSchema | typeof addLinesSchema, body: unknown) => {
  const result = schema.safeParse(body);
  return result.success ? [] : result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
};

describe('ready-note setup schemas (5.1, D-3)', () => {
  it('note text 1 … 40 trimmed; Urdu text optional (≤ 40, empty -> null); strict; a patch needs one field', () => {
    expect(setupCreateSchema('READY_NOTE').parse({ name: '  Kam mirch  ', name_ur: ' کم مرچ ', sort_order: 2 }))
      .toEqual({ name: 'Kam mirch', name_ur: 'کم مرچ', sort_order: 2 });
    expect(setupCreateSchema('READY_NOTE').parse({ name: 'No onion', name_ur: '' })).toEqual({ name: 'No onion', name_ur: null });
    expect(setupCreateSchema('READY_NOTE').parse({ name: 'No onion' })).toEqual({ name: 'No onion' });
    expect(setupCreateSchema('READY_NOTE').safeParse({ name: 'x'.repeat(41) }).success).toBe(false);
    expect(setupCreateSchema('READY_NOTE').safeParse({ name: 'x', name_ur: 'ک'.repeat(41) }).success).toBe(false);
    expect(setupCreateSchema('READY_NOTE').safeParse({ name: '' }).success).toBe(false);
    expect(setupCreateSchema('READY_NOTE').safeParse({ name: 'x', price: '10' }).success).toBe(false);
    expect(setupPatchSchema('READY_NOTE').safeParse({}).success).toBe(false);
    expect(setupPatchSchema('READY_NOTE').parse({ name_ur: '' })).toEqual({ name_ur: null });
    expect(setupPatchSchema('READY_NOTE').parse({ active: false })).toEqual({ active: false });
    expect(setupPatchSchema('READY_NOTE').safeParse({ stock_location_id: ID }).success).toBe(false);
  });

  it('the other setup kinds still refuse name_ur', () => {
    for (const kind of ['DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER'] as const) {
      expect({ kind, ok: setupCreateSchema(kind).safeParse({ name: 'A', name_ur: 'ا' }).success }).toEqual({ kind, ok: false });
      expect({ kind, ok: setupPatchSchema(kind).safeParse({ name_ur: 'ا' }).success }).toEqual({ kind, ok: false });
    }
  });
});

describe('order remarks on create (5.2, D-6 – D-8, D-11)', () => {
  it('any type; trimmed; blank -> null; 140 accepted; 141, a new line or a control character refused on its path', () => {
    expect(createOrderSchema.parse(order({ kitchen_remark: '  Kam mirch, No onion ', bill_remark: ' Office party ' })))
      .toMatchObject({ kitchen_remark: 'Kam mirch, No onion', bill_remark: 'Office party' });
    expect(createOrderSchema.parse(order({ kitchen_remark: '   ', bill_remark: null }))).toMatchObject({ kitchen_remark: null, bill_remark: null });
    expect(createOrderSchema.parse(order({ kitchen_remark: 'x'.repeat(140) })).kitchen_remark).toHaveLength(140);
    for (const field of ['kitchen_remark', 'bill_remark']) {
      for (const value of ['x'.repeat(141), 'a\nb', 'a\u0007b', 'a\u202eb']) {
        expect({ field, value, issues: issuesOf(createOrderSchema, order({ [field]: value })) })
          .toEqual({ field, value, issues: [expect.stringMatching(new RegExp(`^${field}: `))] });
      }
      expect(issuesOf(createOrderSchema, order({ [field]: 12 }))).toEqual([expect.stringMatching(new RegExp(`^${field}: `))]);
    }
    const dine = { order_type: 'DINE_IN', pos_table_id: ID };
    expect(issuesOf(createOrderSchema, order({ ...dine, kitchen_remark: 'Jaldi', bill_remark: 'Table 4 party' }))).toEqual([]);
  });

  it('"Add items" refuses both keys (strict schema): remarks never change after send', () => {
    const add = { menu_version: '1', expected_batch_total: '100', lines: [{ kind: 'ITEM', size_id: ID, quantity: 1, expected_line_total: '100' }] };
    expect(issuesOf(addLinesSchema, add)).toEqual([]);
    expect(issuesOf(addLinesSchema, { ...add, kitchen_remark: 'Jaldi' })).not.toEqual([]);
    expect(issuesOf(addLinesSchema, { ...add, bill_remark: null })).not.toEqual([]);
  });
});

describe('live shapes (5.3, 5.4)', () => {
  const iso = '2026-12-18T10:00:00.123456Z';
  const card = {
    id: ID, order_id: ID, order_number: 1, token_no: 23, order_type: 'TAKEAWAY', order_reference: null, table_name: null, waiter_name: null, covers: null,
    kitchen_remark: 'Kam mirch', customer_name: 'Walk-in', taken_by_name: 'Ayesha', customer_allergy: null, department_id: ID, department_name: 'Pizza', batch_no: 1, status: 'NEW', order_done: false, sent_at: iso, ready_at: null,
    cancel_alert: false, lines: [],
  };

  it('KDS_TICKET carries kitchen_remark (≤ 140, nullable), never bill_remark', () => {
    expect(kdsTicketLiveFields.safeParse(card).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, kitchen_remark: null }).success).toBe(true);
    expect(kdsTicketLiveFields.safeParse({ ...card, kitchen_remark: 'x'.repeat(141) }).success).toBe(false);
    expect(kdsTicketLiveFields.safeParse({ ...card, bill_remark: 'Party' }).success).toBe(false);
    const { kitchen_remark: _k, ...without } = card;
    void _k;
    expect(kdsTicketLiveFields.safeParse(without).success).toBe(false);
  });

  it('the POS_ORDER board row has neither remark', () => {
    expect(Object.keys(posOrderLiveFields.shape)).not.toContain('kitchen_remark');
    expect(Object.keys(posOrderLiveFields.shape)).not.toContain('bill_remark');
  });
});

describe('ready-note routes (5.1, D-2): pos.setup only; no DELETE', () => {
  it('Manager lists, adds and edits ready notes through the generic setup repository (kind READY_NOTE)', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    const created = await app.inject({ method: 'POST', url: '/api/pos/ready-notes', payload: { name: ' Kam mirch ', name_ur: 'کم مرچ' } });
    expect(created.statusCode).toBe(201);
    expect(Object.keys(created.json())).toEqual(['id', 'name', 'name_ur', 'sort_order', 'active', 'created_at', 'updated_at']);
    expect((await app.inject({ method: 'PATCH', url: `/api/pos/ready-notes/${NOTE}`, payload: { name_ur: '' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/pos/ready-notes?active=true&search=mirch' })).statusCode).toBe(200);
    expect(calls.map(call => [call.method, call.args[0]])).toEqual([['createSetup', 'READY_NOTE'], ['updateSetup', 'READY_NOTE'], ['listSetup', 'READY_NOTE']]);
    expect(calls[0]!.args[1]).toEqual({ name: 'Kam mirch', name_ur: 'کم مرچ' });
    expect(calls[1]!.args[2]).toEqual({ name_ur: null });
    const bad = await app.inject({ method: 'POST', url: '/api/pos/ready-notes', payload: { name: 'x'.repeat(41) } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await app.inject({ method: 'DELETE', url: `/api/pos/ready-notes/${NOTE}` })).statusCode).toBe(404);
  });

  it('Cashier: 403 on list, add and edit; nothing reaches the repository', async () => {
    const { app, calls } = setup(ctx('CASHIER'));
    for (const [method, url, payload] of [['GET', '/api/pos/ready-notes', undefined], ['POST', '/api/pos/ready-notes', { name: 'Kam mirch' }],
      ['PATCH', `/api/pos/ready-notes/${NOTE}`, { active: false }]] as const) {
      const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      expect([method, response.statusCode, response.json().error]).toEqual([method, 403, 'FORBIDDEN']);
    }
    expect(calls).toEqual([]);
  });
});
