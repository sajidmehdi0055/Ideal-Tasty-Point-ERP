import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { encodeCursor } from '../../src/inventory/domain/paging.js';
import { customersCsv } from '../../src/pos/domain/customer-csv.js';
import { customerGroupSchema, levelCreateSchema, levelPatchSchema } from '../../src/pos/domain/customer-label-schemas.js';
import { customersExportSchema, customersQuerySchema } from '../../src/pos/domain/pay-schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 9.4 without a database (docs/engineering/mahir-9.4-groups-levels-contract.md 5, 6): request shapes, the
 * file, and the permission of each route through Fastify inject with a fake repository.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function setup(role: AuthContext['role'], answer: unknown, extra: string[] = []) {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  const auth = { ...base, permissions: new Set([...(base.permissions ?? []), ...extra]) };
  const calls: { method: string; args: unknown[] }[] = [];
  const fake = new Proxy({}, { get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return answer; }) }) as never;
  const app = buildApp({
    repository: fake, uomRepository: fake, brandRepository: fake, packVariantRepository: fake, supplierRepository: fake, purchaseRecordRepository: fake,
    stockLocationRepository: fake, stockRepository: fake, goodsReceiptRepository: fake, purchaseOrderRepository: fake, stockTransferRepository: fake,
    posRepository: fake, posPaymentRepository: fake, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}
const level = { name: 'Gold', colour: 'AMBER', rank: 2, min_spend: '20000', min_orders: 15, window_days: 30, hold_days: 30 };

describe('request shapes (strict)', () => {
  it('a level: every field, at least one condition; a change: at least one field', () => {
    expect(levelCreateSchema.parse(level)).toEqual({ ...level, min_spend: '20000.00' });
    expect(levelCreateSchema.safeParse({ ...level, min_spend: '0' }).success).toBe(true);
    expect(levelCreateSchema.safeParse({ ...level, min_orders: 0 }).success).toBe(true);
    for (const bad of [{ min_spend: '0', min_orders: 0 }, { colour: 'RED' }, { rank: 0 }, { rank: 100 }, { min_spend: '-1' }, { min_spend: 20000 }, { min_spend: '1.234' }, { min_orders: 1.5 },
      { window_days: 0 }, { hold_days: 366 }, { name: ' ' }, { name: 'x'.repeat(41) }, { active: true }, { extra: 1 }, { hold_days: undefined }]) {
      expect([bad, levelCreateSchema.safeParse({ ...level, ...bad }).success]).toEqual([bad, false]);
    }
    expect(levelPatchSchema.parse({ active: false })).toEqual({ active: false });
    for (const bad of [{}, { rank: 0 }, { id: ID }]) expect([bad, levelPatchSchema.safeParse(bad).success]).toEqual([bad, false]);
  });

  it('the group of customers: 1 to 200, each once, a group or null', () => {
    expect(customerGroupSchema.parse({ customer_ids: [ID, ID2, ID], group_id: null })).toEqual({ customer_ids: [ID, ID2], group_id: null });
    for (const bad of [{ customer_ids: [], group_id: null }, { customer_ids: [ID] }, { customer_ids: Array(201).fill(ID), group_id: null }, { customer_ids: ['x'], group_id: null },
      { customer_ids: [ID], group_id: 'none' }]) expect(customerGroupSchema.safeParse(bad).success).toBe(false);
  });

  it('the list: known filters and sorts; the cursor belongs to its sort; the file takes no page', () => {
    expect(customersQuerySchema.parse({})).toEqual({ sort: 'name', limit: 100 });
    expect(customersQuerySchema.parse({ group: 'none', level: ID, who: 'NOT_SEEN_30', sort: 'orders', figures: 'true' }))
      .toEqual({ group: 'none', level: ID, who: 'NOT_SEEN_30', sort: 'orders', figures: true, limit: 100 });
    for (const bad of [{ group: 'x' }, { level: '' }, { who: 'ALL' }, { sort: 'phone' }, { figures: 'yes' }]) expect(customersQuerySchema.safeParse(bad).success).toBe(false);
    const cursors = { name: encodeCursor(['ali', ID]), spend: encodeCursor(['spend', '100.50', ID]), orders: encodeCursor(['orders', '3', ID]) };
    for (const [of, cursor] of Object.entries(cursors)) {
      for (const sort of ['name', 'spend', 'orders']) expect([of, sort, customersQuerySchema.safeParse({ sort, cursor }).success]).toEqual([of, sort, of === sort]);
    }
    for (const forged of [['spend', 'x', ID], ['orders', '1.5', ID], ['orders', 3, ID], ['spend', '1'.repeat(30), ID]]) {
      expect(customersQuerySchema.safeParse({ sort: forged[0], cursor: encodeCursor(forged as string[]) }).success).toBe(false);
    }
    expect(customersExportSchema.parse({ sort: 'spend', figures: 'true' })).toEqual({ sort: 'spend', figures: true });
    for (const bad of [{ limit: '5' }, { cursor: cursors.name }]) expect(customersExportSchema.safeParse(bad).success).toBe(false);
  });
});

it('the file: formula cells are safe, empty cells stay empty', () => {
  const row = { name: '=1+1', phone: '+92 300 1234567', customer_type: 'BUSINESS' as const, group_name: '@home', level_name: null, order_count: 0, spend: '0.00', last_order_at: null,
    created_at: '2026-12-30T21:26:00.000000Z', active: false };
  expect(customersCsv([row]).split('\r\n')).toEqual(['\ufeffname,phone,type,group,level,orders,spend,last_order,customer_since,active',
    `'=1+1,'+92 300 1234567,BUSINESS,'@home,,0,0.00,,2026-12-31 02:26:00,false`, '']); // the restaurant's time, not UTC (bug list 8)
  expect(customersCsv([{ ...row, last_order_at: '2026-12-31T18:59:59.000000Z' }])).toContain(',2026-12-31 23:59:59,2026-12-31 02:26:00,');
});

describe('rights (contract 5): permission first, then the request, then the repository', () => {
  const routes = [
    ['GET', '/api/pos/customer-levels', undefined, 'pos.setup'], ['POST', '/api/pos/customer-levels', level, 'pos.setup'],
    ['PATCH', `/api/pos/customer-levels/${ID}`, { rank: 3 }, 'pos.setup'], ['GET', '/api/pos/customer-groups', undefined, 'pos.setup'],
    ['POST', '/api/pos/customer-groups', { name: 'Office' }, 'pos.setup'], ['PATCH', `/api/pos/customer-groups/${ID}`, { active: false }, 'pos.setup'],
    ['GET', '/api/pos/customer-labels', undefined, 'customer.view'], ['GET', '/api/pos/customers?sort=orders', undefined, 'customer.view'],
    ['GET', '/api/pos/customers?sort=spend', undefined, 'customer.credit.manage'], ['POST', '/api/pos/customers/group', { customer_ids: [ID], group_id: null }, 'customer.credit.manage'],
    ['GET', '/api/pos/customers.csv', undefined, 'customer.export'],
  ] as const;

  it.each(routes)('%s %s needs its right', async (method, url, payload, code) => {
    const answer = url.endsWith('.csv') ? [] : { rows: [], next_cursor: null };
    const allowed = { 'pos.setup': ['OWNER', 'MANAGER'], 'customer.view': ['OWNER', 'MANAGER', 'CASHIER'], 'customer.credit.manage': ['OWNER', 'MANAGER'], 'customer.export': ['OWNER'] }[code] as string[];
    for (const role of ['OWNER', 'MANAGER', 'CASHIER', 'KITCHEN', 'STATION'] as const) {
      const { app, calls } = setup(role, answer);
      const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      expect([role, response.statusCode < 300, calls.length]).toEqual([role, allowed.includes(role), allowed.includes(role) ? 1 : 0]);
      if (!allowed.includes(role)) expect([role, response.statusCode]).toEqual([role, 403]);
    }
  });

  it('only a holder of customer.credit.manage has the spend asked for', async () => {
    for (const [role, sees] of [['MANAGER', true], ['CASHIER', false]] as const) {
      const { app, calls } = setup(role, { rows: [], next_cursor: null });
      await app.inject({ method: 'GET', url: '/api/pos/customers?figures=true' });
      await app.inject({ method: 'GET', url: `/api/pos/customers/${ID}` });
      expect(calls.map(call => [call.method, call.args.at(-1)])).toEqual([['listCustomers', sees], ['customer', sees]]);
    }
  });

  it('a malformed id is 404, a bad body 400, and neither reaches the repository', async () => {
    const { app, calls } = setup('OWNER', {});
    expect((await app.inject({ method: 'PATCH', url: '/api/pos/customer-levels/x', payload: { rank: 3 } })).json().error).toBe('CUSTOMER_LEVEL_NOT_FOUND');
    for (const [method, url, payload] of [['POST', '/api/pos/customer-levels', { ...level, active: true }], ['POST', '/api/pos/customers/group', { customer_ids: [] }],
      ['PATCH', `/api/pos/customer-groups/${ID}`, {}]] as const) {
      expect([url, (await app.inject({ method, url, payload })).statusCode]).toEqual([url, 400]);
    }
    expect(calls).toEqual([]);
  });
});
