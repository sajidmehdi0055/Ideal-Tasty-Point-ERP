import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosOrderRepository } from '../../src/pos/application/order-repository.js';
import { cancellationsQuerySchema, orderFiltersSchema, ordersQuerySchema } from '../../src/pos/domain/order-schemas.js';
import type { PosOrderListRow } from '../../src/pos/domain/order-types.js';
import type { DayReport } from '../../src/pos/domain/report-types.js';
import { ORDER_CSV_COLUMNS, ordersCsv, reportCsv } from '../../src/pos/domain/report-csv.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity 2.2 / 2.3 without a database (docs/engineering/mahir-2-order-lists-contract.md 4): the widened list
 * query (strict, ranges, list parameters), the CSV builder (columns, formula-safe cells, customer view) and the read
 * routes through Fastify inject with a fake repository (permissions first, then the request).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const ctx = (role: AuthContext['role'], drop: string[] = []): AuthContext => {
  const auth = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return { ...auth, permissions: new Set([...(auth.permissions ?? [])].filter(code => !drop.includes(code))) };
};

function setup(auth: AuthContext, answer: unknown = { rows: [], next_cursor: null }) {
  const calls: { method: string; args: unknown[] }[] = [];
  const fake = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => { calls.push({ method, args }); return answer; }),
  }) as PosOrderRepository;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posOrderRepository: fake, posRepository: unused as never, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

const FROM = '2026-12-01T00:00:00+05:00';
const issues = (result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
  result.success ? [] : result.error!.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);

describe('ordersQuerySchema (contract 4: widened, strict)', () => {
  it('keeps the POS-2 query: state required without a range; day_id, search, limit, cursor as before; view defaults to board', () => {
    expect(ordersQuerySchema.parse({ state: 'DONE' })).toEqual({ state: 'DONE', view: 'board', limit: 100 });
    expect(ordersQuerySchema.parse({ state: 'IN_KITCHEN', day_id: ID, search: ' zeenat ', limit: '5' }))
      .toEqual({ state: 'IN_KITCHEN', day_id: ID, search: 'zeenat', view: 'board', limit: 5 });
    expect(issues(ordersQuerySchema.safeParse({}))).toEqual(['state: Send state, or from and to']);
    expect(ordersQuerySchema.safeParse({ state: 'PAID' }).success).toBe(false);
  });

  it('unknown keys are refused (strict)', () => {
    expect(ordersQuerySchema.safeParse({ state: 'DONE', branch_id: 'x' }).success).toBe(false);
    expect(orderFiltersSchema.safeParse({ state: 'DONE', limit: '5' }).success).toBe(false);
    expect(cancellationsQuerySchema.safeParse({ state: 'DONE' }).success).toBe(false);
  });

  it('from / to: together, from before to, at most 31 days; with a range the state may be left out', () => {
    expect(ordersQuerySchema.parse({ from: FROM, to: '2027-01-01T00:00:00+05:00' })).toMatchObject({ from: FROM, view: 'board' });
    expect(issues(ordersQuerySchema.safeParse({ from: FROM, to: '2027-01-01T00:00:01+05:00' }))).toEqual(['to: from must be before to, at most 31 days apart']);
    expect(issues(ordersQuerySchema.safeParse({ from: FROM, to: FROM }))).toEqual(['to: from must be before to, at most 31 days apart']);
    expect(issues(ordersQuerySchema.safeParse({ from: FROM, to: '2026-11-30T00:00:00Z' }))).toEqual(['to: from must be before to, at most 31 days apart']);
    expect(issues(ordersQuerySchema.safeParse({ state: 'DONE', from: FROM }))).toEqual(['to: Send from and to together']);
    expect(issues(ordersQuerySchema.safeParse({ state: 'DONE', to: FROM }))).toEqual(['from: Send from and to together']);
    expect(ordersQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-02' }).success).toBe(false);
    expect(issues(cancellationsQuerySchema.safeParse({ from: FROM, to: '2027-02-01T00:00:00Z' }))).toEqual(['to: from must be before to, at most 31 days apart']);
  });

  it('order_type / payment_state: a comma list or a repeated parameter of the existing values, each once', () => {
    expect(ordersQuerySchema.parse({ state: 'DONE', order_type: 'DELIVERY,MARKET_DELIVERY' }).order_type).toEqual(['DELIVERY', 'MARKET_DELIVERY']);
    expect(ordersQuerySchema.parse({ state: 'DONE', order_type: ['DINE_IN', 'TAKEAWAY'] }).order_type).toEqual(['DINE_IN', 'TAKEAWAY']);
    expect(ordersQuerySchema.parse({ state: 'DONE', payment_state: 'UNPAID,WITH_RIDER' }).payment_state).toEqual(['UNPAID', 'WITH_RIDER']);
    for (const bad of ['THIRD_PARTY', 'DELIVERY,DELIVERY', '', ['DINE_IN', 'NOPE']]) {
      expect(ordersQuerySchema.safeParse({ state: 'DONE', order_type: bad }).success).toBe(false);
    }
    expect(ordersQuerySchema.safeParse({ state: 'DONE', payment_state: 'REFUNDED' }).success).toBe(false);
  });

  it('ids are uuids; token / bill / order numbers whole numbers; texts trimmed and bounded', () => {
    expect(ordersQuerySchema.parse({ state: 'DONE', token: ' 12 ', bill_no: '7', order_no: '1001', customer: ' 0300 ', reference: 'LEA-1' }))
      .toMatchObject({ token: 12, bill_no: { mark: null, number: '7' }, order_no: 1001, customer: '0300', reference: 'LEA-1' });
    for (const key of ['method', 'shift_id', 'item_id', 'table_id', 'waiter_id', 'rider_id', 'received_by', 'placed_by', 'area_id', 'day_id']) {
      expect(ordersQuerySchema.safeParse({ state: 'DONE', [key]: 'not-a-uuid' }).success, key).toBe(false);
    }
    for (const key of ['token', 'bill_no', 'order_no']) expect(ordersQuerySchema.safeParse({ state: 'DONE', [key]: '1.5' }).success, key).toBe(false);
    expect(ordersQuerySchema.safeParse({ state: 'DONE', customer: 'x'.repeat(61) }).success).toBe(false);
    expect(ordersQuerySchema.safeParse({ state: 'DONE', reference: '   ' }).success).toBe(false);
    expect(ordersQuerySchema.safeParse({ state: 'DONE', view: 'all' }).success).toBe(false);
  });
});

const listRow = (extra: Partial<PosOrderListRow> = {}): PosOrderListRow => ({
  id: ID, order_number: 1001, business_day_id: ID, token_no: 3, order_type: 'TAKEAWAY', table_name: null, customer_name: 'Sara', counter_name: 'Counter 1',
  kitchen_status: 'DONE', tickets_total: 1, tickets_ready: 1, items_total: '850.00', created_at: '2026-12-18T10:00:00.000000Z', ready_at: null,
  done_at: '2026-12-18T10:10:00.000000Z', payment_state: 'PAID', rider_id: null, pending_approval: null, order_reference: null, customer_id: null,
  waiter_id: null, waiter_name: null, covers: null, planned_rider_id: null, in_due_since: null, live_version: '3', pos_table_id: null, placed_by: ID, placed_by_name: 'Ali', bill_id: ID,
  bill_number: 55, paid_at: '2026-12-18T10:05:00.000000Z', shift_id: ID, received_by: ID, received_by_name: 'Ali', payment_methods: ['Cash', 'Card'],
  rider_name: null, delivery_area_id: null, area_name: null, area_name_ur: null, subtotal: '850.00', cancelled_total: '0.00', discount_total: '0.00',
  tax_amount: '0.00', delivery_charge: '0.00', grand_total: '850.00', paid: '850.00', due: '0.00', digital_total: null, bill_label: '55', ...extra,
});

describe('ordersCsv (report-csv.ts rules)', () => {
  it('BOM, fixed header, CRLF; money plain; formula cells prefixed; quotes doubled; customer only with customer.view', () => {
    const csv = ordersCsv([listRow({ customer_name: '=HYPERLINK("x")', order_reference: '+92 300', waiter_name: 'A, "B"' })], true);
    expect(csv.startsWith('\ufeff')).toBe(true);
    const [header, line = '', end] = csv.slice(1).split('\r\n');
    expect(header).toBe(ORDER_CSV_COLUMNS.join(','));
    expect(ORDER_CSV_COLUMNS).toHaveLength(28); // Mahir 11.3: + bill_label
    expect(end).toBe('');
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).toContain(`'+92 300`);
    expect(line).toContain(`"A, ""B"""`);
    expect(line).toContain('Cash; Card');
    expect(line.endsWith(',850.00,0.00,0.00,0.00,0.00,850.00,850.00,0.00,55')).toBe(true);
    expect(ordersCsv([listRow()], false).split('\r\n')[1]).not.toContain('Sara');
    expect(ordersCsv([], true)).toBe(`\ufeff${ORDER_CSV_COLUMNS.join(',')}\r\n`);
  });

  it('times are Karachi time, also after midnight; an unpaid order has an empty paid time', () => {
    const times = (row: Partial<PosOrderListRow>) => ordersCsv([listRow(row)], true).split('\r\n')[1]!.split(',').slice(7, 9);
    expect(times({ created_at: '2026-12-30T18:59:59.9Z', paid_at: '2026-12-30T21:26:05.123456Z' })).toEqual(['2026-12-30 23:59:59', '2026-12-31 02:26:05']);
    expect(times({ created_at: '2026-12-30T19:00:00Z', paid_at: null })).toEqual(['2026-12-31 00:00:00', '']);
  });

  it('the day report: every time of its sections in Karachi time, the printed unpaid bill too', () => {
    const at = '2026-12-30T21:26:05.123456Z';
    const printed = { printed_at: at, total: '100.00' };
    const one = { created_at: at, changed_at: at, at, unpaid_bill_printed: printed, lines: [], parts: [], rider: { name: 'R' } };
    const report = { money: { shifts: [{ reviewed_at: at }, { reviewed_at: null }] }, stock_links: { first_links: [one], link_changes: [one], item_moves: [one] },
      actions: { discounts: [one], cancellations: [one], delivery_charge_changes: [one], refunds: [one], spares: [one], rider_writeoffs: [one], approvals: [{ ...one, kind: 'REFUND' }] } } as unknown as DayReport;
    const rows = (section: 'shifts' | 'actions') => reportCsv(report, section, true).trimEnd().split('\r\n').slice(1).map(line => line.split(','));
    expect(rows('shifts').map(x => x[18])).toEqual(['2026-12-31 02:26:05', '']);
    expect(rows('actions').map(x => x[9])).toEqual(Array.from({ length: 10 }, () => '2026-12-31 02:26:05'));
    expect(rows('actions').map(x => x[10]).filter(Boolean)).toEqual(Array.from({ length: 3 }, () => '2026-12-31 02:26:05 100.00'));
  });
});

describe('routes (permission first, then the request)', () => {
  it('GET /api/pos/orders: the parsed query reaches the repository; a STATION 403; a bad range 400', async () => {
    const { app, calls } = setup(ctx('CASHIER'));
    const ok = await app.inject({ method: 'GET', url: `/api/pos/orders?from=${encodeURIComponent(FROM)}&to=2026-12-02T00:00:00Z&order_type=DELIVERY&order_type=DINE_IN&view=full` });
    expect(ok.statusCode).toBe(200);
    expect(calls[0]?.method).toBe('listOrders');
    expect(calls[0]?.args[0]).toMatchObject({ from: FROM, order_type: ['DELIVERY', 'DINE_IN'], view: 'full', limit: 100 });
    const bad = await app.inject({ method: 'GET', url: `/api/pos/orders?from=${encodeURIComponent(FROM)}&to=2027-02-02T00:00:00Z` });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const station = setup(ctx('STATION'));
    for (const url of ['/api/pos/orders?state=DONE', '/api/pos/orders/summary?state=DONE', '/api/pos/orders/cancellations', '/api/pos/orders/export.csv?state=DONE']) {
      const response = await station.app.inject({ method: 'GET', url });
      expect([url, response.statusCode]).toEqual([url, 403]);
    }
    expect(station.calls).toEqual([]);
  });

  it('a list row loses the rider name without pos.rider.view', async () => {
    const answer = { rows: [listRow({ rider_id: ID, rider_name: 'Imran' })], next_cursor: null };
    const seen = await setup(ctx('CASHIER'), answer).app.inject({ method: 'GET', url: '/api/pos/orders?state=DONE&view=full' });
    expect(seen.json()[0]).toMatchObject({ rider_id: ID, rider_name: 'Imran' });
    const hidden = await setup(ctx('CASHIER', ['pos.rider.view']), answer).app.inject({ method: 'GET', url: '/api/pos/orders?state=DONE&view=full' });
    expect(hidden.json()[0]).toMatchObject({ rider_id: ID, rider_name: null });
  });

  it('summary and cancellations: pos.order.view; strict queries', async () => {
    const { app, calls } = setup(ctx('CASHIER'), { count: 0 });
    expect((await app.inject({ method: 'GET', url: '/api/pos/orders/summary?state=DONE&payment_state=PAID' })).statusCode).toBe(200);
    expect(calls[0]?.method).toBe('orderSummary');
    expect(calls[0]?.args[0]).toEqual({ state: 'DONE', payment_state: ['PAID'] });
    expect((await app.inject({ method: 'GET', url: '/api/pos/orders/summary?state=DONE&limit=5' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/pos/orders/cancellations?day_id=${ID}` })).statusCode).toBe(200);
    expect(calls[1]?.method).toBe('listCancellations');
    expect(calls[1]?.args[0]).toEqual({ day_id: ID, limit: 100 });
    expect((await app.inject({ method: 'GET', url: '/api/pos/orders/cancellations?day_id=x' })).statusCode).toBe(400);
  });

  it('export.csv: pos.report.view (a Cashier 403, before the request is read); more than 5000 rows 400 ORDER_EXPORT_TOO_LARGE', async () => {
    const cashier = setup(ctx('CASHIER'));
    const refused = await cashier.app.inject({ method: 'GET', url: '/api/pos/orders/export.csv?nope=1' });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(cashier.calls).toEqual([]);
    const manager = setup(ctx('MANAGER'), [listRow()]);
    const csv = await manager.app.inject({ method: 'GET', url: '/api/pos/orders/export.csv?state=DONE' });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toBe('attachment; filename="orders.csv"');
    expect(manager.calls[0]?.method).toBe('exportOrders');
    expect(manager.calls[0]?.args.slice(0, 2)).toEqual([{ state: 'DONE' }, 5000]);
    const big = setup(ctx('MANAGER'), Array.from({ length: 5001 }, () => listRow()));
    const tooBig = await big.app.inject({ method: 'GET', url: '/api/pos/orders/export.csv?state=DONE' });
    expect([tooBig.statusCode, tooBig.json().error]).toEqual([400, 'ORDER_EXPORT_TOO_LARGE']);
  });
});
