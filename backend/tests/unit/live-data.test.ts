import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { countLiveFields, requisitionLiveFields, stockPositionLiveFields, transferLiveFields } from '../../src/inventory/domain/live-rows.js';
import type { NotificationRepository } from '../../src/notifications/application/ports.js';
import { NotificationStreamHub, parseV2EventId, type LiveDataSource } from '../../src/notifications/application/stream-hub.js';
import { acceptedTopics, canSeeChange, type LiveChange } from '../../src/platform/live/visibility.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const UPPER = id(1);
const UPPER_FREEZER = id(2);
const LOWER = id(3);
const STORE = id(4);
const ctx = (role: string, permissions: string[], extra: Partial<AuthContext> = {}): AuthContext =>
  ({ userId: id(90), role, branchId: 'b1', permissions: new Set(permissions), ...extra });
const change = (over: Partial<LiveChange> = {}): LiveChange => ({
  branch_id: 'b1', type: 'TRANSFER', id: id(50), location_ids: [STORE, UPPER_FREEZER], view_permission: 'transfer.view',
  version: '10', seq: 1, op: 'UPSERT', fields: { id: id(50) }, department_id: null, ...over,
});

describe('canSeeChange: the one visibility rule (live data design 5)', () => {
  it('needs the same branch and the view permission of the list API', () => {
    expect(canSeeChange(ctx('MANAGER', ['transfer.view']), null, change())).toBe(true);
    expect(canSeeChange(ctx('MANAGER', ['transfer.view'], { branchId: 'b2' }), null, change())).toBe(false);
    expect(canSeeChange(ctx('MANAGER', ['requisition.view']), null, change())).toBe(false);
    // a per-user Block removes the code from the effective set
    expect(canSeeChange(ctx('STORE_KEEPER', []), null, change())).toBe(false);
  });

  it('Kitchen: at least one location in the kitchen set; no link, no set or no location never matches (fails closed)', () => {
    const cook = ctx('KITCHEN', ['transfer.view', 'requisition.view'], { kitchenLocationId: UPPER });
    expect(canSeeChange(cook, [UPPER, UPPER_FREEZER], change())).toBe(true);
    expect(canSeeChange(cook, [UPPER, UPPER_FREEZER], change({ location_ids: [STORE, LOWER] }))).toBe(false);
    expect(canSeeChange(cook, [], change())).toBe(false);
    expect(canSeeChange(cook, null, change())).toBe(false);
    expect(canSeeChange(cook, [UPPER], change({ type: 'BULK', location_ids: [] }))).toBe(false);
    expect(canSeeChange(ctx('MANAGER', ['transfer.view']), null, change({ location_ids: [] }))).toBe(true);
  });

  it('topics: unknown values dropped, only types whose view permission the caller holds', () => {
    const manager = ctx('MANAGER', ['transfer.view', 'requisition.view']);
    expect(acceptedTopics('transfer, REQUISITION,POS,STOCK_POSITION', manager)).toEqual(['TRANSFER', 'REQUISITION']);
    expect(acceptedTopics(undefined, manager)).toEqual([]);
    expect(acceptedTopics('STOCK_POSITION', ctx('MANAGER', ['stock.view']))).toEqual(['STOCK_POSITION']);
  });

  it('ids: v2:<node>:<notification seq>:<data seq>; anything else is not a v2 id', () => {
    expect(parseV2EventId('v2:main:4:17')).toEqual({ node: 'main', seq: 4, dataSeq: 17 });
    for (const bad of [undefined, 'v1:main:4', 'v2:main:4', 'v2:ma in:1:2', 'v2:main:-1:2']) expect(parseV2EventId(bad)).toBeNull();
  });

  it('fields schemas are strict: no balance, quantity or reason key can pass', () => {
    const t = { id: id(1), transfer_number: 'TRF-000001', status: 'SENT', from_location_id: id(2), from_location_name: 'A', to_location_id: id(3),
      to_location_name: 'B', requisition_number: null, line_count: 1, created_at: '2026-12-10T00:00:00.000Z', updated_at: '2026-12-10T00:00:00.000Z', live_version: '5' };
    expect(transferLiveFields.safeParse(t).success).toBe(true);
    for (const extra of ['balance_after', 'sent_quantity', 'status_reason', 'price']) expect(transferLiveFields.safeParse({ ...t, [extra]: '1' }).success).toBe(false);
    const r = { id: id(1), requisition_number: 'REQ-000001', status: 'OPEN', kitchen_location_id: id(2), kitchen_location_name: 'K', needed_by: null,
      line_count: 1, lines_waiting: 1, lines_ready: 0, created_by: 'u', created_by_name: null, created_at: '2026-12-10T00:00:00.000Z',
      updated_at: '2026-12-10T00:00:00.000Z', live_version: '5' };
    expect(requisitionLiveFields.safeParse(r).success).toBe(true);
    for (const extra of ['note', 'requested_quantity', 'status_reason']) expect(requisitionLiveFields.safeParse({ ...r, [extra]: 'x' }).success).toBe(false);
  });
});

function frames(body: string) {
  return body.split('\n\n').filter(Boolean).filter(f => !f.startsWith(':')).map((frame) => {
    const fields = Object.fromEntries(frame.split('\n').map(l => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)]));
    return { id: fields.id, event: fields.event, data: JSON.parse(fields.data ?? '{}') };
  });
}

describe('L2 types: COUNT and STOCK_POSITION (design 5.1, 5.3, 5.6)', () => {
  const position = change({ type: 'STOCK_POSITION', id: `${id(7)}:${UPPER}`, location_ids: [UPPER], view_permission: 'stock.view' });
  const count = change({ type: 'COUNT', id: id(8), location_ids: [UPPER_FREEZER], view_permission: 'count.view' });

  it('STOCK_POSITION only to holders of stock.view, a counter (count.view only) never gets one; COUNT to count.view', () => {
    const counter = ctx('STORE_KEEPER', ['count.view', 'count.enter']);
    expect(canSeeChange(counter, null, position)).toBe(false);
    expect(canSeeChange(counter, null, count)).toBe(true);
    expect(acceptedTopics('COUNT,STOCK_POSITION', counter)).toEqual(['COUNT']);
    expect(canSeeChange(ctx('MANAGER', ['stock.view']), null, position)).toBe(true);
    const cook = ctx('KITCHEN', ['stock.view', 'count.view'], { kitchenLocationId: UPPER });
    expect(canSeeChange(cook, [UPPER, UPPER_FREEZER], position)).toBe(true);
    expect(canSeeChange(cook, [UPPER, UPPER_FREEZER], count)).toBe(true);
    expect(canSeeChange(cook, [LOWER], position)).toBe(false);
    expect(canSeeChange(cook, [UPPER], change({ type: 'BULK', op: 'BULK', location_ids: [], view_permission: 'stock.view' }))).toBe(false);
  });

  it('COUNT fields: the list row and no figure of any kind; STOCK_POSITION exactly item, location, balance and ledger number', () => {
    const row = { id: id(1), count_number: 'CNT-000001', location_id: id(2), location_name: 'Store', scope: 'ALL', status: 'COUNTING', round: 1,
      count_type: 'DAILY', business_date: '2026-12-10', line_count: 3, counted_line_count: 1, started_by: 'u', started_by_name: null, created_at: '2026-12-10T00:00:00.000Z',
      updated_at: '2026-12-10T00:00:00.000Z', submitted_at: null, finalised_at: null, live_version: '9' };
    expect(countLiveFields.safeParse(row).success).toBe(true);
    // Mahir 4.7: the list's difference figures are never sent live.
    for (const extra of ['counted_quantity', 'book_at_count', 'difference_quantity', 'balance_after_finalise', 'book_now', 'note', 'lines',
      'difference_line_count', 'short_value', 'over_value', 'value_estimated']) {
      expect(countLiveFields.safeParse({ ...row, [extra]: '1' }).success).toBe(false);
    }
    const p = { item_id: id(3), location_id: id(4), quantity: '-2.500000', ledger_seq: '81', live_version: '81' };
    expect(stockPositionLiveFields.safeParse(p).success).toBe(true);
    expect(stockPositionLiveFields.safeParse({ ...p, rate: '10' }).success).toBe(false);
    expect(stockPositionLiveFields.safeParse({ ...p, quantity: 'lots' }).success).toBe(false);
  });
});

describe('stream hub data delivery (design 6, 8)', () => {
  const manager = ctx('MANAGER', ['transfer.view', 'requisition.view']);
  const repository: NotificationRepository = {
    list: vi.fn(), get: vi.fn(), markRead: vi.fn(), markDelivered: vi.fn(), recordAction: vi.fn(),
    summary: vi.fn(async () => ({ lastSeq: 3, unreadCount: 0, actionCount: 0 })), changesSince: vi.fn(async () => []),
  };
  function hubApp(rows: LiveChange[], options: { lastSeq?: number; maxEventsPerSecond?: number; resetThreshold?: number; dataCatchUpLimit?: number; lifeMs?: number } = {}) {
    const source: LiveDataSource = {
      lastSeq: vi.fn(async () => options.lastSeq ?? rows.at(-1)?.seq ?? 0),
      changesSince: vi.fn(async (_b, seq: number, limit: number) => rows.filter(r => r.seq > seq).slice(0, limit)),
      kitchenSet: vi.fn(async () => null),
    };
    const hub = new NotificationStreamHub(repository, {
      open: async () => ({ context: manager, sessionId: null, expiresAt: new Date(Date.now() + (options.lifeMs ?? 40)) }), recheck: async () => manager,
    }, { node: 'main', maxEventsPerSecond: options.maxEventsPerSecond ?? 50, resetThreshold: options.resetThreshold ?? 200,
      dataCatchUpLimit: options.dataCatchUpLimit ?? 500, pingMs: 60_000, pollMs: 60_000, recheckMs: 60_000 }, source);
    const app = Fastify();
    app.get('/stream', (request, reply) => hub.handle(request, reply));
    return { app, source, hub };
  }
  const t = (seq: number, over: Partial<LiveChange> = {}) => change({ seq, id: id(100 + seq), version: String(seq), ...over });

  it('with X-Live-Topics: hello has data_seq and topics; catch-up from a v2 id, each entity once at its latest version, v2 ids', async () => {
    const rows = [t(5), t(6, { id: id(105), version: '60' }), t(7, { type: 'REQUISITION', view_permission: 'requisition.view' }), t(8, { branch_id: 'b2' })];
    const { app } = hubApp(rows);
    const response = await app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'TRANSFER,REQUISITION', 'last-event-id': 'v2:main:3:4' } });
    const got = frames(response.body);
    expect(got[0]).toMatchObject({ event: 'hello', data: { data_seq: 8, topics: ['TRANSFER', 'REQUISITION'] } });
    const data = got.filter(f => f.event === 'data');
    expect(data.map(f => [f.data.id, f.data.version])).toEqual([[id(105), '60'], [id(107), '7']]);
    expect(data.map(f => f.id)).toEqual(['v2:main:3:6', 'v2:main:3:7']);
    await app.close();
  });

  it('without X-Live-Topics (a P1a client): no data, v1 ids, hello as before', async () => {
    const { app } = hubApp([t(5)]);
    const got = frames((await app.inject({ method: 'GET', url: '/stream', headers: { 'last-event-id': 'v1:main:3' } })).body);
    expect(got[0]!.data).toEqual({ node: 'main', last_seq: 3, unread_count: 0, action_count: 0 });
    expect(got.some(f => f.event === 'data' || f.event === 'data_reset')).toBe(false);
    await app.close();
  });

  it('a v1 id resumes notifications and starts data at now with a data_reset; another node or too far behind gives data_reset', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => t(i + 1));
    const v1 = hubApp(rows);
    const fromV1 = frames((await v1.app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'TRANSFER', 'last-event-id': 'v1:main:3' } })).body);
    expect(fromV1.some(f => f.event === 'data')).toBe(false);
    expect(fromV1.filter(f => f.event === 'data_reset').map(f => f.data)).toEqual([{ types: ['TRANSFER'] }]);
    expect(fromV1.find(f => f.event === 'data_reset')!.id).toBe('v2:main:3:12');
    await v1.app.close();
    for (const lastId of ['v2:cloud:3:1', 'v2:main:3:1']) {
      const h = hubApp(rows, { dataCatchUpLimit: 5 });
      const got = frames((await h.app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'TRANSFER', 'last-event-id': lastId } })).body);
      expect({ lastId, reset: got.find(f => f.event === 'data_reset')?.data }).toEqual({ lastId, reset: { types: ['TRANSFER'] } });
      expect(got.some(f => f.event === 'data')).toBe(false);
      await h.app.close();
    }
  });

  it('a BULK row (an import) becomes a data_reset for its type, never a data event', async () => {
    const bulk = t(5, { type: 'BULK', op: 'BULK', id: 'REQUISITION', location_ids: [], view_permission: 'requisition.view', fields: { entity_type: 'REQUISITION' } });
    const { app } = hubApp([t(4), bulk], { lifeMs: 1200 });
    const got = frames((await app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'TRANSFER,REQUISITION', 'last-event-id': 'v2:main:3:3' } })).body);
    expect(got.filter(f => f.event === 'data').map(f => f.data.type)).toEqual(['TRANSFER']);
    expect(got.filter(f => f.event === 'data_reset').map(f => f.data)).toEqual([{ types: ['REQUISITION'] }]);
    await app.close();
  });

  it('caps: more than the reset threshold of one type, or over the per-second cap, becomes one data_reset', async () => {
    const many = Array.from({ length: 6 }, (_, i) => t(i + 1));
    const threshold = hubApp(many, { resetThreshold: 5, lifeMs: 1200 });
    const a = frames((await threshold.app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'TRANSFER', 'last-event-id': 'v2:main:3:0' } })).body);
    expect(a.filter(f => f.event === 'data')).toHaveLength(0);
    expect(a.filter(f => f.event === 'data_reset').map(f => f.data)).toEqual([{ types: ['TRANSFER'] }]);
    await threshold.app.close();
    const rate = hubApp(many, { maxEventsPerSecond: 4, lifeMs: 1200 });
    const b = frames((await rate.app.inject({ method: 'GET', url: '/stream', headers: { 'x-live-topics': 'TRANSFER', 'last-event-id': 'v2:main:3:0' } })).body);
    expect(b.filter(f => f.event === 'data')).toHaveLength(4);
    expect(b.filter(f => f.event === 'data_reset').map(f => f.data)).toEqual([{ types: ['TRANSFER'] }]);
    expect(b.at(-2)!.id).toBe('v2:main:3:6');
    await rate.app.close();
  });

  it('over the cap, a flood of commits gives ONE data_reset per window, sent after the window, not one per commit', async () => {
    const rows: LiveChange[] = [t(1)];
    const { app, hub } = hubApp(rows, { maxEventsPerSecond: 2, lifeMs: 60_000 });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/stream`, {
      signal: controller.signal, headers: { 'x-live-topics': 'TRANSFER', 'last-event-id': 'v2:main:3:1' },
    });
    const reader = response.body!.getReader();
    let text = '';
    const read = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; text += new TextDecoder().decode(value); } })().catch(() => undefined);
    await vi.waitFor(() => expect(text).toContain('event: hello'));
    // Wait for the start of a fresh second so the whole flood falls in one window.
    await new Promise(resolve => setTimeout(resolve, 1000 - (Date.now() % 1000) + 5));
    for (let seq = 2; seq <= 30; seq += 1) {
      rows.push(t(seq));
      hub.dataChanged('b1');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await vi.waitFor(() => expect(text).toContain('event: data_reset'), { timeout: 2000 });
    await new Promise(resolve => setTimeout(resolve, 100));
    const got = frames(text);
    expect(got.filter(f => f.event === 'data')).toHaveLength(2);
    expect(got.filter(f => f.event === 'data_reset')).toHaveLength(1);
    expect(got.find(f => f.event === 'data_reset')!.id).toBe('v2:main:3:30');
    controller.abort();
    await read;
    await app.close();
  });

  it('a data change with no live stream of the branch in this process reads nothing (design 8.4)', async () => {
    const { source } = hubApp([t(5)]);
    const hub = new NotificationStreamHub(repository, {
      open: async () => ({ context: manager, sessionId: null, expiresAt: new Date(Date.now() + 40) }), recheck: async () => manager,
    }, { node: 'main', pingMs: 60_000, pollMs: 60_000, recheckMs: 60_000 }, source);
    hub.dataChanged('branch-main');
    hub.dataChanged('branch-main');
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(source.changesSince).not.toHaveBeenCalled();
    expect(source.lastSeq).not.toHaveBeenCalled();
  });

  it('a re-check recomputes the topics: a granted view permission adds its type (with data_reset), a lost one drops it', async () => {
    const keeperOnly = ctx('STORE_KEEPER', ['transfer.view']);
    let current = keeperOnly;
    const rows: LiveChange[] = [];
    const source: LiveDataSource = {
      lastSeq: vi.fn(async () => rows.at(-1)?.seq ?? 0),
      changesSince: vi.fn(async (_b, seq: number, limit: number) => rows.filter(r => r.seq > seq).slice(0, limit)),
      kitchenSet: vi.fn(async () => null),
    };
    const hub = new NotificationStreamHub(repository, {
      open: async () => ({ context: keeperOnly, sessionId: 's-1', expiresAt: new Date(Date.now() + 60_000) }), recheck: async () => current,
    }, { node: 'main', pingMs: 60_000, pollMs: 60_000, recheckMs: 60_000 }, source);
    const app = Fastify();
    app.get('/stream', (request, reply) => hub.handle(request, reply));
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/stream`, {
      signal: controller.signal, headers: { 'x-live-topics': 'TRANSFER,REQUISITION' },
    });
    const reader = response.body!.getReader();
    let text = '';
    const until = async (needle: string) => {
      while (!text.includes(needle)) text += new TextDecoder().decode((await reader.read()).value);
    };
    await until('event: hello');
    expect(text).toContain('"topics":["TRANSFER"]');

    current = ctx('STORE_KEEPER', ['transfer.view', 'requisition.view']);
    hub.identityChanged(`user:${keeperOnly.userId}`);
    await until('event: data_reset');
    expect(text).toContain('"types":["REQUISITION"]');
    rows.push(change({ seq: 1, type: 'REQUISITION', id: id(61), view_permission: 'requisition.view', location_ids: [UPPER] }));
    hub.dataChanged('b1');
    await until(id(61));

    current = ctx('STORE_KEEPER', ['requisition.view']);
    hub.identityChanged(`user:${keeperOnly.userId}`);
    await new Promise(resolve => setTimeout(resolve, 20));
    rows.push(change({ seq: 2, id: id(62) }));
    rows.push(change({ seq: 3, type: 'REQUISITION', id: id(63), view_permission: 'requisition.view', location_ids: [UPPER] }));
    hub.dataChanged('b1');
    await until(id(63));
    expect(text).not.toContain(id(62));
    controller.abort();
    await app.close();
  });

  it('identity_changed re-checks only the matching streams at once', async () => {
    const recheck = vi.fn(async () => null);
    const hub = new NotificationStreamHub(repository, {
      open: async () => ({ context: manager, sessionId: 's-1', expiresAt: new Date(Date.now() + 60_000) }), recheck,
    }, { node: 'main', pingMs: 60_000, pollMs: 60_000, recheckMs: 60_000 });
    const app = Fastify();
    app.get('/stream', (request, reply) => hub.handle(request, reply));
    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/stream`, { signal: controller.signal });
    expect(response.status).toBe(200);
    hub.identityChanged('user:someone-else');
    hub.identityChanged('session:s-2');
    hub.identityChanged('role:KITCHEN');
    expect(recheck).not.toHaveBeenCalled();
    hub.identityChanged('session:s-1');
    await vi.waitFor(() => expect(hub.openStreams).toBe(0));
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(await response.text()).toContain('event: revoked');
    controller.abort();
    await app.close();
  });
});
