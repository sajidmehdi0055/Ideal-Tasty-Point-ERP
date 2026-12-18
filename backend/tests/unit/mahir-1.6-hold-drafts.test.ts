import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { acceptedTopics, canSeeChange, type LiveChange } from '../../src/platform/live/visibility.js';
import type { PosDraftRepository } from '../../src/pos/application/draft-repository.js';
import { draftHoldSchema, draftListQuerySchema, draftSnapshotOf } from '../../src/pos/domain/draft-schemas.js';
import type { PosDraft } from '../../src/pos/domain/draft-types.js';

/**
 * Mahir parity slice 1.6 without a database (docs/engineering/mahir-1.6-hold-drafts-contract.md 5): the hold body
 * (strict, plain text, line order and limits, the normalised snapshot), the list query, the four routes through
 * Fastify inject with a fake repository (permissions, Idempotency-Key, replay header, ids), and the POS_DRAFT live
 * visibility (never a STATION, only pos.order.create).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const COUNTER = '00000000-0000-4000-8000-00000000c001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], permissions: string[]): AuthContext =>
  ({ userId: 'u-1', role, branchId: 'branch-1', permissions: new Set(permissions) } as AuthContext);
const CASHIER = ctx('CASHIER', ['pos.order.create', 'pos.order.view']);
const MANAGER = ctx('MANAGER', ['pos.order.create', 'pos.order.view', 'pos.shift.manage']);

const line = (extra: Record<string, unknown> = {}) => ({
  line_kind: 'ITEM', menu_item_id: ID, menu_item_size_id: ID, deal_part_id: null, item_name: 'Zinger', size_name: 'Regular', quantity: 2,
  unit_price: '450', addons: [], instruction: null, ...extra,
});
const deal = { ...line({ line_kind: 'DEAL', menu_item_size_id: null, size_name: null, quantity: 1 }) };
const part = (extra: Record<string, unknown> = {}) => line({ line_kind: 'DEAL_PART', deal_part_id: ID, quantity: 1, unit_price: '0', ...extra });
const hold = (extra: Record<string, unknown> = {}) => ({ pos_counter_id: COUNTER, order_type: 'TAKEAWAY', lines: [line()], ...extra });
const issuesOf = (body: unknown) => {
  const result = draftHoldSchema.safeParse(body);
  return result.success ? [] : result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
};

const DRAFT: PosDraft = {
  id: ID, pos_counter_id: COUNTER, counter_name: 'Counter 1', status: 'OPEN', created_by_name: 'Ali', created_at: '2026-12-18T10:00:00.000000Z',
  ended_by_name: null, ended_at: null, snapshot: draftSnapshotOf(draftHoldSchema.parse(hold())),
};

function setup(auth: AuthContext, replay = false) {
  const calls: { method: string; args: unknown[] }[] = [];
  const repository: PosDraftRepository = {
    hold: vi.fn(async (...args: unknown[]) => { calls.push({ method: 'hold', args }); return { draft: DRAFT, replay }; }),
    list: vi.fn(async (...args: unknown[]) => { calls.push({ method: 'list', args }); return [DRAFT]; }),
    end: vi.fn(async (...args: unknown[]) => { calls.push({ method: 'end', args }); return { ...DRAFT, status: 'RESUMED' as const }; }),
  };
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posDraftRepository: repository, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

describe('hold body (5.1)', () => {
  it('a half-filled cart passes; the snapshot has every field (null when not given), no pos_counter_id, v 1, money to two decimals', () => {
    const parsed = draftHoldSchema.parse(hold({ customer_name: '  Sara ', customer_phone: '0300', kitchen_remark: '   ', covers: 4,
      lines: [line({ unit_price: '450.5', instruction: ' Kam mirch ', addons: [{ addon_id: ID, name: 'Cheese', unit_price: '50' }] }), deal, part(), part()] }));
    const snapshot = draftSnapshotOf(parsed);
    expect(snapshot).toEqual({
      v: 1, order_type: 'TAKEAWAY', customer_id: null, customer_name: 'Sara', customer_phone: '0300', delivery_address_id: null, delivery_address: null,
      delivery_area_id: null, pos_table_id: null, waiter_id: null, covers: 4, order_reference: null, kitchen_remark: null, bill_remark: null,
      lines: [
        { ...line(), unit_price: '450.50', instruction: 'Kam mirch', addons: [{ addon_id: ID, name: 'Cheese', unit_price: '50.00' }] },
        { ...deal, unit_price: '450.00' }, { ...part(), unit_price: '0.00' }, { ...part(), unit_price: '0.00' },
      ],
    });
    expect(snapshot).not.toHaveProperty('pos_counter_id');
    // Absent addons / size name / ids become [] / null.
    const { addons: _a, size_name: _s, deal_part_id: _d, ...bare } = line();
    void _a; void _s; void _d;
    expect(draftHoldSchema.parse(hold({ lines: [bare] })).lines[0]).toMatchObject({ addons: [], size_name: null, deal_part_id: null });
  });

  it('refuses: no lines, 51 items, 201 lines, a deal part first or after an item, ids per kind, quantity, money, text, unknown fields', () => {
    expect(issuesOf(hold({ lines: [] }))).toHaveLength(1);
    expect(issuesOf(hold({ lines: Array.from({ length: 51 }, () => line()) }))).toEqual(['lines: At most 50 items or deals in a held order']);
    expect(issuesOf(hold({ lines: Array.from({ length: 50 }, () => line()) }))).toEqual([]);
    expect(issuesOf(hold({ lines: [deal, ...Array.from({ length: 200 }, () => part())] })))
      .toEqual(['lines: At most 200 lines in a held order (deal parts included)']);
    expect(issuesOf(hold({ lines: [deal, ...Array.from({ length: 199 }, () => part())] }))).toEqual([]);
    expect(issuesOf(hold({ lines: Array.from({ length: 251 }, () => line()) }))[0]).toMatch(/^lines: /);
    expect(issuesOf(hold({ lines: [part(), deal] }))).toEqual(['lines.0.line_kind: The first line is not a deal part']);
    expect(issuesOf(hold({ lines: [line(), part()] }))).toEqual(['lines.1.line_kind: A deal part follows its deal']);
    expect(issuesOf(hold({ lines: [line({ menu_item_size_id: null })] }))).toEqual(['lines.0.menu_item_size_id: Only a deal line has no size']);
    expect(issuesOf(hold({ lines: [deal, part({ deal_part_id: null })] }))).toEqual(['lines.1.deal_part_id: A deal part names its part']);
    expect(issuesOf(hold({ lines: [line({ deal_part_id: ID })] }))).toEqual(['lines.0.deal_part_id: Only a deal part names a part']);
    expect(issuesOf(hold({ lines: [line({ quantity: 100 })] }))).toEqual(['lines.0.quantity: Quantity: a whole number 1 … 99']);
    expect(issuesOf(hold({ lines: [deal, part({ quantity: 999 })] }))).toEqual([]);
    for (const bad of [{ quantity: 0 }, { quantity: 1.5 }, { unit_price: '-1' }, { unit_price: '1.234' }, { unit_price: 450 }, { item_name: ' ' },
      { item_name: 'x'.repeat(121) }, { size_name: 'x'.repeat(41) }, { instruction: 'a\u200bb' }, { instruction: 'x'.repeat(141) }, { menu_item_id: 'x' },
      { addons: Array.from({ length: 11 }, () => ({ addon_id: ID, name: 'C', unit_price: '1' })) }, { addons: [{ addon_id: ID, name: '', unit_price: '1' }] },
      { line_total: '1' }]) {
      expect({ bad, ok: issuesOf(hold({ lines: [line(bad)] })).length > 0 }).toEqual({ bad, ok: true });
    }
    for (const bad of [{ customer_name: 'x'.repeat(61) }, { customer_phone: 'x'.repeat(41) }, { delivery_address: 'a\u0007' }, { covers: 0 }, { covers: 100 },
      { order_reference: 'x'.repeat(31) }, { bill_remark: 'x'.repeat(141) }, { order_type: 'DRAFT' }, { pos_counter_id: null }, { customer_id: 'x' },
      { discount: { kind: 'AMOUNT' } }, { delivery_charge_change: {} }, { payment: {} }]) {
      expect({ bad, ok: issuesOf(hold(bad)).length > 0 }).toEqual({ bad, ok: true });
    }
  });

  it('list query: exactly one of pos_counter_id or all=true', () => {
    expect(draftListQuerySchema.safeParse({ pos_counter_id: COUNTER }).success).toBe(true);
    expect(draftListQuerySchema.safeParse({ all: 'true' }).success).toBe(true);
    for (const query of [{}, { pos_counter_id: COUNTER, all: 'true' }, { all: 'false' }, { all: true }, { pos_counter_id: 'x' }, { limit: '5' }]) {
      expect({ query, ok: draftListQuerySchema.safeParse(query).success }).toEqual({ query, ok: false });
    }
  });
});

describe('routes (5.1 – 5.3) with a fake repository', () => {
  it('hold: 201 with the draft, the replay header on a replay; Idempotency-Key required; the repository gets the counter, snapshot and hash', async () => {
    const { app, calls } = setup(CASHIER);
    const response = await app.inject({ method: 'POST', url: '/api/pos/drafts', payload: hold(), headers: { 'idempotency-key': 'k-1' } });
    expect([response.statusCode, response.headers['idempotent-replay']]).toEqual([201, undefined]);
    expect(response.json()).toEqual(DRAFT);
    const [counter, snapshot, retry] = calls[0]!.args as [string, unknown, { key: string; hash: string }];
    expect([counter, snapshot, retry.key]).toEqual([COUNTER, DRAFT.snapshot, 'k-1']);
    expect(retry.hash).toMatch(/^[0-9a-f]{64}$/);
    const missing = await app.inject({ method: 'POST', url: '/api/pos/drafts', payload: hold() });
    expect([missing.statusCode, missing.json().error]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    const bad = await app.inject({ method: 'POST', url: '/api/pos/drafts', payload: hold({ lines: [] }), headers: { 'idempotency-key': 'k-2' } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(calls).toHaveLength(1);
    const replayed = await setup(CASHIER, true).app.inject({ method: 'POST', url: '/api/pos/drafts', payload: hold(), headers: { 'idempotency-key': 'k-1' } });
    expect([replayed.statusCode, replayed.headers['idempotent-replay']]).toEqual([201, 'true']);
  });

  it('list: own counter for pos.order.create; all=true only for pos.shift.manage (Cashier 403 before the query is read); answer { items }', async () => {
    const cashier = setup(CASHIER);
    const own = await cashier.app.inject({ method: 'GET', url: `/api/pos/drafts?pos_counter_id=${COUNTER}` });
    expect([own.statusCode, own.json()]).toEqual([200, { items: [DRAFT] }]);
    expect(cashier.calls[0]!.args[0]).toEqual({ counterId: COUNTER });
    for (const url of ['/api/pos/drafts?all=true', `/api/pos/drafts?all=true&pos_counter_id=${COUNTER}`]) {
      const response = await cashier.app.inject({ method: 'GET', url });
      expect([response.statusCode, response.json().error]).toEqual([403, 'FORBIDDEN']);
    }
    const manager = setup(MANAGER);
    expect((await manager.app.inject({ method: 'GET', url: '/api/pos/drafts?all=true' })).statusCode).toBe(200);
    expect(manager.calls[0]!.args[0]).toEqual({ all: true });
    for (const url of ['/api/pos/drafts', `/api/pos/drafts?all=true&pos_counter_id=${COUNTER}`, '/api/pos/drafts?all=1']) {
      const response = await manager.app.inject({ method: 'GET', url });
      expect([url, response.statusCode, response.json().error]).toEqual([url, 400, 'VALIDATION_ERROR']);
    }
    const none = setup(ctx('CASHIER', ['pos.order.view']));
    expect((await none.app.inject({ method: 'GET', url: `/api/pos/drafts?pos_counter_id=${COUNTER}` })).statusCode).toBe(403);
  });

  it('resume / discard: pos.order.create; a malformed id 404 without a read; strict body; the asked end state reaches the repository', async () => {
    const { app, calls } = setup(CASHIER);
    for (const [action, to] of [['resume', 'RESUMED'], ['discard', 'DISCARDED']] as const) {
      const response = await app.inject({ method: 'POST', url: `/api/pos/drafts/${ID}/${action}`, payload: { pos_counter_id: COUNTER } });
      expect(response.statusCode).toBe(200);
      expect(calls.at(-1)!.args.slice(0, 3)).toEqual([ID, COUNTER, to]);
    }
    const count = calls.length;
    const malformed = await app.inject({ method: 'POST', url: '/api/pos/drafts/nope/resume', payload: { pos_counter_id: COUNTER } });
    expect([malformed.statusCode, malformed.json().error]).toEqual([404, 'POS_DRAFT_NOT_FOUND']);
    for (const payload of [{}, { pos_counter_id: COUNTER, status: 'OPEN' }, { pos_counter_id: 'x' }]) {
      expect((await app.inject({ method: 'POST', url: `/api/pos/drafts/${ID}/discard`, payload })).statusCode).toBe(400);
    }
    expect(calls).toHaveLength(count);
    const none = setup(ctx('MANAGER', ['pos.shift.manage']));
    const refused = await none.app.inject({ method: 'POST', url: `/api/pos/drafts/${ID}/resume`, payload: { pos_counter_id: COUNTER } });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    expect((await app.inject({ method: 'DELETE', url: `/api/pos/drafts/${ID}` })).statusCode).toBe(404);
  });
});

describe('POS_DRAFT live visibility (5.5)', () => {
  const change: LiveChange = {
    branch_id: 'branch-1', type: 'POS_DRAFT', id: COUNTER, location_ids: [], view_permission: 'pos.order.create', version: '7', seq: 1, op: 'UPSERT',
    fields: { pos_counter_id: COUNTER, open_count: 1, live_version: '7' }, department_id: null,
  };
  it('a pos.order.create holder of the branch gets it; another branch, no permission, a STATION or a Kitchen user never', () => {
    expect(acceptedTopics('POS_DRAFT,POS_ORDER', CASHIER)).toEqual(['POS_ORDER', 'POS_DRAFT']);
    expect(canSeeChange(CASHIER, null, change)).toBe(true);
    expect(canSeeChange({ ...CASHIER, branchId: 'branch-2' }, null, change)).toBe(false);
    const viewer = ctx('CASHIER', ['pos.order.view']);
    expect(acceptedTopics('POS_DRAFT', viewer)).toEqual([]);
    expect(canSeeChange(viewer, null, change)).toBe(false);
    const station = { ...ctx('STATION', ['pos.order.create', 'kds.ticket.view']), posDepartmentId: ID } as AuthContext;
    expect(acceptedTopics('POS_DRAFT,KDS_TICKET', station)).toEqual(['KDS_TICKET']);
    expect(canSeeChange(station, null, change)).toBe(false);
    const kitchen = ctx('KITCHEN', ['pos.order.create']);
    expect(canSeeChange(kitchen, [ID], change)).toBe(false);
  });
});
