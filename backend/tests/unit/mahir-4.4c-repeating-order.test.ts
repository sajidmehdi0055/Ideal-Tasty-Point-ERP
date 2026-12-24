import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { requestHash } from '../../src/platform/idempotency/idempotency.js';
import { mapRaisedPrefix } from '../../src/platform/pg-errors.js';
import { AppError } from '../../src/errors.js';
import {
  daysToMask, maskToDays, repeatDraftSkipSchema, repeatOrderChangeSchema, repeatOrderCreateSchema, repeatOrderListQuerySchema, repeatOrderStopSchema,
} from '../../src/inventory/domain/repeat-order.js';
import { purchaseOrderInputSchema } from '../../src/inventory/domain/purchase-order.js';
import { addUser, identityApp } from './helpers/identity-app.js';

/**
 * Mahir parity slice 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 4, 6) without a database:
 * request schemas, the weekday mask, the guards' prefixes, and over HTTP the permission order, the Idempotency-Key, the
 * agreed-rate flag (supplier.price.view) and the PO create body with repeat_draft_id.
 */
const SUPPLIER = '1e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const PACK = '2e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const ORDER = '3e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const base = { supplier_id: SUPPLIER, days: [1, 4], lines: [{ pack_variant_id: PACK, quantity: '2.5', rate: '100' }] };
const apps: FastifyInstance[] = [];
let passwordHash = '';
beforeAll(async () => { passwordHash = await hashPassword('good-password-1'); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

describe('requests (4)', () => {
  it('create / change / stop / skip: strict; days sorted, unique, 1 – 7; lines 1 – 100, packs unique, positive decimals', () => {
    const ok = (extra: object) => repeatOrderCreateSchema.safeParse({ ...base, ...extra }).success;
    expect(ok({})).toBe(true);
    expect(ok({ days: [1, 2, 3, 4, 5, 6, 7], lines: [{ pack_variant_id: PACK, quantity: '1' }] })).toBe(true);
    for (const days of [[], [0], [8], [2, 1], [1, 1], ['1'], [1.5]]) expect({ days, ok: ok({ days }) }).toEqual({ days, ok: false });
    for (const quantity of ['0', '-1', 2, '1e3']) expect(ok({ lines: [{ pack_variant_id: PACK, quantity }] })).toBe(false);
    expect(ok({ lines: [{ pack_variant_id: PACK, quantity: '1', rate: '0' }] })).toBe(false);
    expect(ok({ lines: [{ pack_variant_id: PACK, quantity: '1' }, { pack_variant_id: PACK.toUpperCase(), quantity: '2' }] })).toBe(false);
    expect(ok({ lines: Array.from({ length: 101 }, (_, i) => ({ pack_variant_id: `${PACK.slice(0, -3)}${String(i).padStart(3, '0')}`, quantity: '1' })) })).toBe(false);
    expect(ok({ lines: [] })).toBe(false);
    expect(ok({ note: 'x' })).toBe(false);
    expect(repeatOrderChangeSchema.safeParse({ expected_version: 0, days: [1], lines: base.lines }).success).toBe(false);
    expect(repeatOrderChangeSchema.safeParse({ expected_version: 2, days: [1], lines: base.lines }).success).toBe(true);
    expect(repeatOrderStopSchema.safeParse({ expected_version: 1, reason: ' ' }).success).toBe(false);
    expect(repeatOrderStopSchema.parse({ expected_version: 1, reason: ' Closed ' })).toEqual({ expected_version: 1, reason: 'Closed' });
    expect(repeatDraftSkipSchema.safeParse({ reason: 'x'.repeat(501) }).success).toBe(false);
    expect(repeatOrderListQuerySchema.parse({})).toEqual({ status: 'RUNNING' });
    expect(repeatOrderListQuerySchema.safeParse({ status: 'OPEN' }).success).toBe(false);
  });

  it('weekday mask: Pir = 1 … Itwar = 64, both ways', () => {
    expect(daysToMask([1])).toBe(1);
    expect(daysToMask([7])).toBe(64);
    expect(daysToMask([1, 3, 7])).toBe(69);
    expect(maskToDays(69)).toEqual([1, 3, 7]);
    expect(maskToDays(0)).toEqual([]);
    expect(maskToDays(daysToMask([2, 4, 5, 6]))).toEqual([2, 4, 5, 6]);
  });

  it('PO create takes an optional repeat_draft_id', () => {
    const po = { supplier_id: SUPPLIER, order_date: '2026-12-22', lines: [{ item_id: PACK, brand_id: PACK, pack_variant_id: PACK, ordered_quantity: '1' }] };
    expect(purchaseOrderInputSchema.safeParse(po).success).toBe(true);
    expect(purchaseOrderInputSchema.safeParse({ ...po, repeat_draft_id: ORDER }).success).toBe(true);
    expect(purchaseOrderInputSchema.safeParse({ ...po, repeat_draft_id: 'x' }).success).toBe(false);
  });

  it('a guard prefix becomes its API error without the raw text; anything else stays unexpected', () => {
    const raised = (message: string, code = 'P0001') => Object.assign(new Error(message), { code });
    const table = { REPEAT_ORDER_STOPPED: () => new AppError(409, 'REPEAT_ORDER_STOPPED', 'Stopped') };
    const mapped = mapRaisedPrefix(raised('REPEAT_ORDER_STOPPED: raw text'), table);
    expect(mapped).toMatchObject({ status: 409, code: 'REPEAT_ORDER_STOPPED' });
    expect(String(mapped)).not.toContain('raw text');
    for (const other of [raised('Something else'), raised('UNKNOWN_PREFIX: x'), raised('REPEAT_ORDER_STOPPED: x', '23505'), new Error('x')]) {
      expect(mapRaisedPrefix(other, table)).toBe(other);
    }
  });
});

describe('over HTTP without a database', () => {
  it('po.view reads, po.manage writes with an Idempotency-Key; the agreed rate only with supplier.price.view; draft confirm body', async () => {
    const ctx = identityApp();
    apps.push(ctx.app);
    addUser(ctx.repository, passwordHash, { username: 'owner.one' });
    addUser(ctx.repository, passwordHash, { username: 'ali.accounts', role: 'ACCOUNTANT' });
    addUser(ctx.repository, passwordHash, { username: 'cash.one', role: 'CASHIER' });
    const login = async (username: string) => {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'good-password-1' } });
      return { authorization: `Bearer ${response.json().access_token}` };
    };
    const [owner, accountant, cashier] = [await login('owner.one'), await login('ali.accounts'), await login('cash.one')];
    const repo = ctx.repositories.repeatOrderRepository;
    const URL = '/api/inventory/repeating-orders';
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, headers: Record<string, string>, payload?: object) =>
      ctx.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });

    for (const headers of [accountant, cashier]) {
      for (const url of [URL, `${URL}/open-count`, `${URL}/${ORDER}`, `${URL}/drafts/${ORDER}`]) expect((await call('GET', url, headers)).statusCode).toBe(403);
      expect((await call('POST', URL, { ...headers, 'idempotency-key': 'k1' }, base)).statusCode).toBe(403);
      expect((await call('POST', `${URL}/drafts/${ORDER}/skip`, { ...headers, 'idempotency-key': 'k1' }, {})).statusCode).toBe(403);
    }
    for (const key of [undefined, 'has space']) {
      expect((await call('POST', URL, { ...owner, ...(key ? { 'idempotency-key': key } : {}) }, base)).json()).toMatchObject({ error: 'INVALID_IDEMPOTENCY_KEY' });
    }
    expect((await call('POST', `${URL}/drafts/${ORDER}/skip`, owner, {})).json()).toMatchObject({ error: 'INVALID_IDEMPOTENCY_KEY' });
    expect((await call('POST', URL, { ...owner, 'idempotency-key': 'k1' }, { ...base, days: [] })).json().error).toBe('VALIDATION_ERROR');
    expect((await call('GET', `${URL}?status=BAD`, owner)).json().error).toBe('VALIDATION_ERROR');
    expect((await call('GET', `${URL}/not-a-uuid`, owner)).json().error).toBe('VALIDATION_ERROR');
    expect(repo.create).not.toHaveBeenCalled();

    vi.mocked(repo.create).mockResolvedValue({ id: ORDER } as never);
    expect((await call('POST', URL, { ...owner, 'idempotency-key': 'k1' }, base)).statusCode).toBe(201);
    expect(vi.mocked(repo.create).mock.calls[0]![1]).toEqual({ key: 'k1', hash: requestHash(`POST ${URL}`, base) });
    vi.mocked(repo.change).mockResolvedValue({ id: ORDER } as never);
    const change = { expected_version: 1, days: [2], lines: base.lines };
    expect((await call('PUT', `${URL}/${ORDER}`, { ...owner, 'idempotency-key': 'k2' }, change)).statusCode).toBe(200);
    expect(vi.mocked(repo.change).mock.calls[0]![2]).toEqual({ key: 'k2', hash: requestHash(`PUT ${URL}/:id`, { id: ORDER, ...change }) });
    vi.mocked(repo.stop).mockResolvedValue({ id: ORDER } as never);
    expect((await call('POST', `${URL}/${ORDER}/stop`, { ...owner, 'idempotency-key': 'k3' }, { expected_version: 2 })).statusCode).toBe(200);

    vi.mocked(repo.board).mockResolvedValue({ today: '2026-12-22', drafts: [], orders: [] });
    vi.mocked(repo.draft).mockResolvedValue({ id: ORDER } as never);
    await call('GET', URL, owner);
    expect(vi.mocked(repo.board).mock.calls.at(-1)!.slice(0, 2)).toEqual(['RUNNING', true]);
    await call('GET', `${URL}/drafts/${ORDER}`, owner);
    expect(vi.mocked(repo.draft).mock.calls.at(-1)![1]).toBe(true);

    // Confirm = the PO create path; a draft is not confirmed together with demand lines.
    const po = { supplier_id: SUPPLIER, order_date: '2026-12-22', repeat_draft_id: ORDER,
      lines: [{ item_id: PACK, brand_id: PACK, pack_variant_id: PACK, ordered_quantity: '1', demand_line_ids: [ORDER] }] };
    const refused = await call('POST', '/api/inventory/purchase-orders', owner, po);
    expect(refused.json()).toMatchObject({ error: 'INVALID_PURCHASE_ORDER' });
    expect(refused.statusCode).toBe(400);
  });
});
