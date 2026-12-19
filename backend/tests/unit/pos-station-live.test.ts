import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import type { NotificationRepository } from '../../src/notifications/application/ports.js';
import { NotificationStreamHub, type LiveDataSource } from '../../src/notifications/application/stream-hub.js';
import { acceptedTopics, canSeeChange, type LiveChange } from '../../src/platform/live/visibility.js';
import { money } from '../../src/pos/domain/bill-math.js';
import { buildCart, type MenuSnapshot } from '../../src/pos/domain/cart.js';
import { jsonbTextBytes } from '../../src/pos/domain/order-live.js';
import { canonicalJson, requestHash } from '../../src/platform/idempotency/idempotency.js';

/** POS-2 live data (pos-2-contract.md 9.2, 9.4) and the pure cart rules (3.2 – 3.4, 8.2). */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DEPT_A = id(1);
const DEPT_B = id(2);
const ctx = (role: string, permissions: string[], extra: Partial<AuthContext> = {}): AuthContext =>
  ({ userId: id(90), role, branchId: 'b1', permissions: new Set(permissions), ...extra });
const ticket = (n: number, department: string | null, over: Partial<LiveChange> = {}): LiveChange => ({
  branch_id: 'b1', type: 'KDS_TICKET', id: id(100 + n), location_ids: [], view_permission: 'kds.ticket.view', version: String(n), seq: n,
  op: 'UPSERT', fields: { id: id(100 + n) }, department_id: department, ...over,
});
const order = (n: number): LiveChange => ({
  branch_id: 'b1', type: 'POS_ORDER', id: id(200 + n), location_ids: [], view_permission: 'pos.order.view', version: String(n), seq: n,
  op: 'UPSERT', fields: { id: id(200 + n) }, department_id: null,
});
function frames(body: string) {
  return body.split('\n\n').filter(Boolean).filter(f => !f.startsWith(':')).map(frame => {
    const fields = Object.fromEntries(frame.split('\n').map(l => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)]));
    return { id: fields.id, event: fields.event, data: JSON.parse(fields.data ?? '{}') };
  });
}

describe('who receives what (9.2)', () => {
  const station = ctx('STATION', ['kds.ticket.view', 'kds.ticket.ready'], { posDepartmentId: DEPT_A });
  it('a STATION: only KDS_TICKET of its own department and branch, with the view permission; fails closed', () => {
    expect(canSeeChange(station, null, ticket(1, DEPT_A))).toBe(true);
    expect(canSeeChange(station, null, ticket(1, DEPT_B))).toBe(false);
    expect(canSeeChange(station, null, ticket(1, DEPT_A, { branch_id: 'b2' }))).toBe(false);
    expect(canSeeChange(station, null, order(1))).toBe(false);
    expect(canSeeChange(station, null, { ...ticket(1, null), type: 'BULK', op: 'BULK' })).toBe(false);
    expect(canSeeChange({ ...station, posDepartmentId: null }, null, ticket(1, DEPT_A))).toBe(false);
    expect(canSeeChange({ ...station, permissions: new Set(['kds.ticket.ready']) }, null, ticket(1, DEPT_A))).toBe(false);
  });

  it('a Manager sees every department; a Kitchen user never (no location); a Cashier is never offered KDS_TICKET', () => {
    const manager = ctx('MANAGER', ['kds.ticket.view', 'pos.order.view']);
    expect(canSeeChange(manager, null, ticket(1, DEPT_A))).toBe(true);
    expect(canSeeChange(manager, null, ticket(2, DEPT_B))).toBe(true);
    expect(canSeeChange(ctx('KITCHEN', ['kds.ticket.view', 'pos.order.view'], { kitchenLocationId: id(9) }), [id(9)], ticket(1, DEPT_A))).toBe(false);
    expect(acceptedTopics('KDS_TICKET,POS_ORDER,MENU', ctx('CASHIER', ['pos.order.view', 'menu.view']))).toEqual(['MENU', 'POS_ORDER']);
    expect(acceptedTopics('KDS_TICKET,POS_ORDER,MENU,TRANSFER', { ...station, permissions: new Set(['kds.ticket.view', 'menu.view', 'transfer.view']) }))
      .toEqual(['KDS_TICKET']);
  });
});

describe('the STATION stream: KDS_TICKET only, no notifications (9.2, security review MINOR 7)', () => {
  function hubApp(context: AuthContext, rows: LiveChange[]) {
    const repository: NotificationRepository = {
      list: vi.fn(), get: vi.fn(), markRead: vi.fn(), markDelivered: vi.fn(), recordAction: vi.fn(),
      summary: vi.fn(async () => ({ lastSeq: 7, unreadCount: 2, actionCount: 1 })), changesSince: vi.fn(async () => []),
    };
    const source: LiveDataSource = {
      lastSeq: vi.fn(async () => rows.at(-1)?.seq ?? 0),
      changesSince: vi.fn(async (_b, seq: number, limit: number) => rows.filter(r => r.seq > seq).slice(0, limit)),
      kitchenSet: vi.fn(async () => null),
    };
    const refused = vi.fn(async () => undefined);
    const hub = new NotificationStreamHub(repository, {
      open: async () => ({ context, sessionId: id(77), expiresAt: new Date(Date.now() + 40) }), recheck: async () => context,
    }, { node: 'main', pingMs: 60_000, pollMs: 60_000, recheckMs: 60_000 }, source, refused);
    const app = Fastify();
    app.get('/stream', (request, reply) => hub.handle(request, reply));
    return { app, hub, repository, refused };
  }
  const station = ctx('STATION', ['kds.ticket.view', 'kds.ticket.ready'], { posDepartmentId: DEPT_A });

  it('hello with zeros (no summary read), only its department\'s tickets, notification seq 0 in ids, no notification pump', async () => {
    const { app, hub, repository } = hubApp(station, [ticket(1, DEPT_A), ticket(2, DEPT_B), order(3), ticket(4, DEPT_A)]);
    const response = await app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'KDS_TICKET,POS_ORDER', 'last-event-id': 'v2:main:5:0' } });
    const got = frames(response.body);
    expect(got[0]).toEqual({ id: undefined, event: 'hello', data: { node: 'main', last_seq: 0, unread_count: 0, action_count: 0, data_seq: 4, topics: ['KDS_TICKET'] } });
    // A Last-Event-ID with another notification seq is not a reason for a notification reset.
    expect(got.some(f => f.event === 'reset')).toBe(false);
    expect(got.filter(f => f.event === 'data').map(f => [f.id, f.data.id])).toEqual([['v2:main:0:1', id(101)], ['v2:main:0:4', id(104)]]);
    hub.notifyUser(station.userId);
    hub.notifyAll();
    expect(repository.summary).not.toHaveBeenCalled();
    expect(repository.changesSince).not.toHaveBeenCalled();
    await app.close();
  });

  it('refused at open with 403 STATION_NOT_ALLOWED (and logged) without KDS_TICKET or without kds.ticket.view', async () => {
    for (const [context, topics] of [[station, 'POS_ORDER'], [station, undefined], [{ ...station, permissions: new Set(['kds.ticket.ready']) }, 'KDS_TICKET']] as const) {
      const { app, refused, repository } = hubApp(context as AuthContext, []);
      const response = await app.inject({ method: 'GET', url: '/stream', headers: topics ? { 'x-live-topics': topics } : {} });
      expect(response.statusCode).toBe(403);
      expect(refused).toHaveBeenCalledTimes(1);
      expect(repository.summary).not.toHaveBeenCalled();
      await app.close();
    }
    const { hub, refused } = hubApp(station, []);
    const request = { headers: { 'x-live-topics': 'MENU' }, raw: {} } as never;
    await expect(hub.handle(request, {} as never)).rejects.toMatchObject({ status: 403, code: 'STATION_NOT_ALLOWED' });
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it('a Manager stream is unchanged: summary read, notifications pumped', async () => {
    const manager = ctx('MANAGER', ['kds.ticket.view']);
    const { app, repository } = hubApp(manager, [ticket(1, DEPT_A), ticket(2, DEPT_B)]);
    const got = frames((await app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'KDS_TICKET', 'last-event-id': 'v2:main:7:0' } })).body);
    expect(got[0]!.data).toMatchObject({ last_seq: 7, unread_count: 2, action_count: 1 });
    expect(got.filter(f => f.event === 'data').map(f => f.data.id)).toEqual([id(101), id(102)]);
    expect(repository.summary).toHaveBeenCalled();
    expect(repository.changesSince).toHaveBeenCalled();
    await app.close();
  });
});

describe('live row size and request hash (9.4, 6.1)', () => {
  it('jsonbTextBytes measures what PostgreSQL prints for a jsonb (a space after every ":" and ",")', () => {
    expect(jsonbTextBytes({ a: 1, b: [1, 2], c: { d: 'ن' } })).toBe('{"a": 1, "b": [1, 2], "c": {"d": "ن"}}'.length + 1);
    expect(jsonbTextBytes({})).toBe(2);
    expect(jsonbTextBytes([])).toBe(2);
    expect(jsonbTextBytes(null)).toBe(4);
  });

  it('the request hash is over canonical JSON (keys sorted) of the route and the body', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    expect(requestHash('CREATE', { b: 1, a: 2 })).toBe(requestHash('CREATE', { a: 2, b: 1 }));
    expect(requestHash('CREATE', { a: 1 })).not.toBe(requestHash('ADD_LINES:x', { a: 1 }));
    expect(requestHash('CREATE', { a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('cart rules (3.2 – 3.4, 8.2)', () => {
  const size = (n: number, item: number, price: string, extra: Record<string, unknown> = {}) => ({
    size_id: id(n), item_id: id(item), kind: 'ITEM' as const, item_name: `Item ${item}`, item_name_ur: null, size_name: 'Regular', size_name_ur: null,
    price, size_active: true, item_active: true, item_available: true, department_id: DEPT_A, department_active: true, ...extra,
  });
  const menu = (): MenuSnapshot => ({
    version: '9',
    sizes: new Map([[id(11), size(11, 21, '1200')], [id(12), size(12, 22, '100', { department_id: DEPT_B })], [id(13), size(13, 23, '100', { department_id: DEPT_B })]]),
    deals: new Map([[id(30), { item_id: id(30), kind: 'DEAL', name: 'Deal', name_ur: null, active: true, available: true,
      size: { id: id(31), name: 'Regular', name_ur: null, price: '2000.00', active: true } }]]),
    parts: new Map([[id(30), [
      { id: id(41), deal_item_id: id(30), label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [id(11)], option_extra_prices: ['0.00'] },
      { id: id(42), deal_item_id: id(30), label: 'Drink', quantity: 2, kind: 'CHOICE', option_size_ids: [id(12), id(13)], option_extra_prices: ['0.00', '0.00'] },
    ]]]),
    addons: new Map([[id(51), { id: id(51), name: 'Cheese', name_ur: null, price: '150.00', addon_group_id: id(50), offered_by: [id(21)] }]]),
    groupRules: new Map(),
    timings: new Map(),
    clock: { iso_day: 1, minute: 0 },
  });
  const deal = (quantity: number, parts: { part_id: string; size_id: string; quantity: number; addon_ids?: string[] }[], total: string) =>
    ({ kind: 'DEAL' as const, item_id: id(30), quantity, parts, expected_line_total: total });

  it('money never uses floating point', () => {
    expect(money(123456n)).toBe('1234.56');
    expect(money(5n)).toBe('0.05');
  });

  it('2 deals with 3 + 1 drinks and a part add-on: one deal price, parts at 0, the add-on adds its price; lines in order, deal first', () => {
    const built = buildCart([deal(2, [
      { part_id: id(41), size_id: id(11), quantity: 2, addon_ids: [id(51)] }, { part_id: id(42), size_id: id(12), quantity: 3 }, { part_id: id(42), size_id: id(13), quantity: 1 },
    ], '4300.00')], menu(), { expectedTotal: '4300.00', totalField: 'expected_total' });
    expect(built.total).toBe('4300.00');
    expect(built.lines.map(l => [l.kind, l.parent, l.unit_price, l.line_total, l.department_id])).toEqual([
      ['DEAL', null, '2000.00', '4000.00', null], ['DEAL_PART', 0, '0.00', '300.00', DEPT_A], ['DEAL_PART', 0, '0.00', '0.00', DEPT_B], ['DEAL_PART', 0, '0.00', '0.00', DEPT_B],
    ]);
  });

  it('availability is checked before the deal structure, and the structure before the prices', () => {
    const m = menu();
    m.sizes.set(id(12), size(12, 22, '100', { item_available: false, department_id: DEPT_B }));
    const wrong = deal(1, [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(12), quantity: 5 }], '1.00');
    expect(() => buildCart([wrong], m, { expectedTotal: '1.00', totalField: 'expected_total' })).toThrow(expect.objectContaining({ code: 'ITEM_NOT_AVAILABLE' }));
    expect(() => buildCart([wrong], menu(), { expectedTotal: '1.00', totalField: 'expected_total' })).toThrow(expect.objectContaining({ code: 'DEAL_CHOICE_INVALID' }));
    const valid = deal(1, [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(12), quantity: 2 }], '1.00');
    expect(() => buildCart([valid], menu(), { expectedTotal: '1.00', totalField: 'expected_total' })).toThrow(expect.objectContaining({ code: 'MENU_CHANGED' }));
  });
});
