import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type * as FastifyModule from 'fastify';

/** Every route the app registers (method + pattern), collected by an onRoute hook added right after Fastify() is created. */
const registered: { method: string; url: string }[] = [];
vi.mock('fastify', async original => {
  const real = await original<typeof FastifyModule>();
  const create = (options?: Parameters<typeof real.default>[0]) => {
    const app = real.default(options);
    app.addHook('onRoute', route => {
      for (const method of [route.method].flat()) if (method !== 'HEAD') registered.push({ method, url: route.url });
    });
    return app;
  };
  return { ...real, default: create };
});

const { buildApp } = await import('../../src/app.js');
const { hashPassword } = await import('../../src/identity/crypto/password.js');
const { STATION_ALLOWED_ROUTES } = await import('../../src/identity/api/station-guard.js');
const { TicketOutOfScope } = await import('../../src/pos/application/order-repository.js');
const { InMemoryIdentityRepository } = await import('./helpers/in-memory-identity-repository.js');
const { addUser, refreshCookieOf, testConfig } = await import('./helpers/identity-app.js');
const { AuthService } = await import('../../src/identity/application/auth-service.js');

/**
 * The department-screen route guard (docs/engineering/pos-2-contract.md 4.4,
 * rewritten after security review M-1): deny by default for STATION only.
 */
const PASSWORD = 'good-password-1';
const DEPT = 'd0000000-0000-4000-8000-000000000001';
const OTHER_DEPT = 'd0000000-0000-4000-8000-000000000002';
let passwordHash: string;
const apps: FastifyInstance[] = [];
beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map(app => app.close()));
});

/** Any repository: every method resolves to an empty answer (only the KDS routes are ever reached by a STATION). */
const stub = () => new Proxy({}, { get: () => vi.fn().mockResolvedValue({ rows: [], next_cursor: null }) });

const card = (id: string) => ({
  id, order_id: randomUUID(), order_number: 1, token_no: 1, order_type: 'TAKEAWAY', table_name: null, department_id: DEPT, department_name: 'Pizza',
  batch_no: 1, status: 'NEW', order_done: false, sent_at: '2026-12-11T10:00:00.000000Z', ready_at: null, lines: [], live_version: '1',
});

function build() {
  registered.length = 0;
  const repository = new InMemoryIdentityRepository();
  repository.departments.set(DEPT, { id: DEPT, name: 'Pizza', branch_id: 'branch-main', active: true });
  const clock = { now: new Date('2026-12-11T08:00:00.000Z') };
  const posOrders = {
    start: vi.fn(), startDay: vi.fn(), closeDay: vi.fn(), listDays: vi.fn(), createOrder: vi.fn(), addLines: vi.fn(), done: vi.fn(),
    listOrders: vi.fn(), getOrder: vi.fn(), setAvailability: vi.fn(), updateSettings: vi.fn(),
    board: vi.fn().mockResolvedValue({ open: [], recent_ready: [] }),
    ticket: vi.fn(async (id: string) => card(id)),
    markLines: vi.fn(async (_action: string, id: string) => card(id)),
  };
  const app = buildApp({
    repository: stub() as never, uomRepository: stub() as never, brandRepository: stub() as never, packVariantRepository: stub() as never,
    supplierRepository: stub() as never, purchaseRecordRepository: stub() as never, stockLocationRepository: stub() as never,
    stockRepository: stub() as never, goodsReceiptRepository: stub() as never, purchaseOrderRepository: stub() as never,
    stockTransferRepository: stub() as never, requisitionRepository: stub() as never, stockCountRepository: stub() as never,
    importRepository: stub() as never, posRepository: stub() as never, posOrderRepository: posOrders as never,
    posApprovalRepository: stub() as never,
    identity: { repository, config: testConfig, clock: () => new Date(clock.now.getTime()) },
  });
  apps.push(app);
  const login = async (username: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    return { authorization: `Bearer ${response.json().access_token as string}`, cookie: `itp_refresh=${refreshCookieOf(response.headers['set-cookie'])}` };
  };
  const station = (username = 'pizza.screen', mustChange = false) =>
    addUser(repository, passwordHash, { username, role: 'STATION', pos_department_id: DEPT, pos_department_name: 'Pizza', must_change_password: mustChange });
  const refusals = () => repository.audit.filter(event => event.event_type === 'STATION_ACCESS_REFUSED');
  return { app, repository, clock, posOrders, login, station, refusals };
}

const ID = '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10';
const urlOf = (pattern: string) => pattern.replace(/:[A-Za-z]+/g, ID).replace('*', 'index.html');

describe('STATION route guard (4.4)', () => {
  it('every registered route: the allowed list passes, every other route is 403 STATION_NOT_ALLOWED and logged; an unknown URL too', async () => {
    const ctx = build();
    await ctx.app.ready();
    ctx.station();
    const headers = await ctx.login('pizza.screen');
    expect(registered.length).toBeGreaterThan(100);
    const seen = new Set<string>();
    for (const route of registered) {
      const key = `${route.method} ${route.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Logout is exempt and would end this screen's session: tested on its own below.
      if (key === 'POST /api/auth/logout') continue;
      const response = await ctx.app.inject({
        method: route.method as 'GET', url: urlOf(route.url), headers: { authorization: headers.authorization },
        ...(route.method === 'GET' ? {} : { payload: {} }),
      });
      const refused = response.statusCode === 403 && response.json().error === 'STATION_NOT_ALLOWED';
      const exempt = ['POST /api/auth/login', 'POST /api/auth/refresh', 'POST /api/auth/logout'].includes(key);
      expect({ key, refused }).toEqual({ key, refused: !STATION_ALLOWED_ROUTES.has(key) && !exempt });
    }
    for (const allowed of ['GET /api/kds/board', 'GET /api/kds/tickets/:id', 'POST /api/kds/tickets/:id/ready', 'POST /api/kds/tickets/:id/recall', 'GET /api/auth/me',
      'POST /api/kds/tickets/:id/ack-cancel', 'POST /api/kds/spares/:id/use', 'GET /api/inventory/station-stock']) {
      expect(seen.has(allowed)).toBe(true);
    }
    // POS-5 MINOR-2: every other POS-5 route was registered and refused above.
    for (const posFive of ['POST /api/pos/orders/:id/discounts', 'POST /api/pos/orders/:id/cancellations', 'POST /api/pos/bills/:id/refunds',
      'POST /api/pos/approval-requests/:id/decision', 'POST /api/pos/spares/:id/waste', 'POST /api/pos/riders/:id/writeoffs',
      'POST /api/pos/riders/:id/debt-payments', 'POST /api/pos/orders/:id/unpaid-bill/print', 'GET /api/pos/reports/day', 'GET /api/pos/reports/day.csv',
      // Mahir 8.1: the sales reports.
      'GET /api/pos/reports/z', 'GET /api/pos/reports/z.csv', 'GET /api/pos/reports/registers', 'GET /api/pos/reports/registers.csv',
      'GET /api/pos/reports/pack', 'GET /api/pos/reports/pack.csv',
      // Mahir 8.2: the Sale report and Bill wise.
      'GET /api/pos/reports/sales', 'GET /api/pos/reports/sales.csv', 'GET /api/pos/reports/bills', 'GET /api/pos/reports/bills.csv',
      // Mahir 8.3: Item sale, Category and department.
      'GET /api/pos/reports/items', 'GET /api/pos/reports/items.csv', 'GET /api/pos/reports/categories', 'GET /api/pos/reports/categories.csv',
      // Mahir 8.4: the sale by hour.
      'GET /api/pos/reports/hours', 'GET /api/pos/reports/hours.csv',
      // Mahir 8.5: kitchen and delivery time, waiters, and the read of the limits.
      'GET /api/pos/reports/timing', 'GET /api/pos/reports/timing.csv', 'GET /api/pos/reports/waiters', 'GET /api/pos/reports/waiters.csv', 'GET /api/pos/settings']) {
      expect([posFive, seen.has(posFive), STATION_ALLOWED_ROUTES.has(posFive)]).toEqual([posFive, true, false]);
    }
    const unknown = await ctx.app.inject({ method: 'GET', url: '/api/no/such/route?secret=1', headers: { authorization: headers.authorization } });
    expect(unknown.statusCode).toBe(403);
    expect(unknown.json().error).toBe('STATION_NOT_ALLOWED');
    const rows = ctx.refusals();
    expect(rows.length).toBeGreaterThan(50);
    const last = rows.at(-1)!;
    expect(last.actor?.role).toBe('STATION');
    expect(last.details).toEqual({ method: 'GET', route: '(no route)', session_id: expect.any(String), reason: 'ROUTE_NOT_ALLOWED', refused_count: 1 });
    // Never the query string, body or token.
    expect(JSON.stringify(rows)).not.toMatch(/secret|Bearer|itp_refresh/);
  });

  it('must-change: a Cashier and a STATION reach /me and change-password (M-1); a must-change STATION elsewhere gets 403 PASSWORD_CHANGE_REQUIRED, logged', async () => {
    const ctx = build();
    addUser(ctx.repository, passwordHash, { username: 'cashier.one', role: 'CASHIER', must_change_password: true });
    ctx.station('pizza.screen', true);
    for (const username of ['cashier.one', 'pizza.screen']) {
      const headers = await ctx.login(username);
      expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers })).statusCode).toBe(200);
      const changed = await ctx.app.inject({
        method: 'POST', url: '/api/auth/change-password', headers, payload: { current_password: PASSWORD, new_password: `${PASSWORD}-new` },
      });
      expect(changed.statusCode).toBe(200);
    }
    // A Cashier with must-change keeps today's behaviour elsewhere (the gated provider answers), never logged.
    const cashierUser = [...ctx.repository.users.values()].find(u => u.username === 'cashier.one')!;
    ctx.repository.users.set(cashierUser.id, { ...cashierUser, must_change_password: true });
    const cashier = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'cashier.one', password: `${PASSWORD}-new` } });
    const pos = await ctx.app.inject({ method: 'GET', url: '/api/pos/start', headers: { authorization: `Bearer ${cashier.json().access_token}` } });
    expect(pos.json().error).toBe('PASSWORD_CHANGE_REQUIRED');
    expect(ctx.refusals()).toHaveLength(0);
    // A new must-change STATION on the board.
    ctx.station('juice.screen', true);
    const headers = await ctx.login('juice.screen');
    const board = await ctx.app.inject({ method: 'GET', url: '/api/kds/board', headers });
    expect(board.statusCode).toBe(403);
    expect(board.json().error).toBe('PASSWORD_CHANGE_REQUIRED');
    expect(ctx.refusals().map(r => r.details?.reason)).toEqual(['MUST_CHANGE_PASSWORD']);
  });

  it('a non-STATION caller is never logged and its session is read once per request (the route reuses the guard\'s resolution)', async () => {
    const ctx = build();
    addUser(ctx.repository, passwordHash, { username: 'owner.one', role: 'OWNER' });
    const headers = await ctx.login('owner.one');
    const spy = vi.spyOn(ctx.repository, 'findSessionWithUser');
    for (const url of ['/api/auth/me', '/api/kds/board', '/api/users', '/api/pos/start']) {
      spy.mockClear();
      await ctx.app.inject({ method: 'GET', url, headers });
      expect({ url, calls: spy.mock.calls.length }).toEqual({ url, calls: 1 });
    }
    ctx.station();
    const station = await ctx.login('pizza.screen');
    spy.mockClear();
    expect((await ctx.app.inject({ method: 'GET', url: '/api/kds/board', headers: station })).statusCode).toBe(200);
    expect(spy.mock.calls.length).toBe(1);
    expect(ctx.refusals()).toHaveLength(0);
  });

  it('one log row per session, route and minute: 70 refusals write one row; the next minute\'s first refusal carries the swallowed count + 1', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T08:00:00.000Z'));
    const ctx = build();
    ctx.station();
    const headers = await ctx.login('pizza.screen');
    for (let i = 0; i < 70; i += 1) {
      expect((await ctx.app.inject({ method: 'GET', url: '/api/users', headers })).statusCode).toBe(403);
    }
    expect(ctx.refusals().map(r => r.details?.refused_count)).toEqual([1]);
    // Another route has its own window.
    await ctx.app.inject({ method: 'GET', url: '/api/pos/start', headers });
    expect(ctx.refusals()).toHaveLength(2);
    vi.setSystemTime(new Date('2026-12-11T08:01:00.500Z'));
    await ctx.app.inject({ method: 'GET', url: '/api/users', headers });
    expect(ctx.refusals().filter(r => r.details?.route === '/api/users').map(r => r.details?.refused_count)).toEqual([1, 70]);
  });

  it('a refused request\'s body is never parsed: invalid JSON still gets 403, not 400', async () => {
    const ctx = build();
    ctx.station();
    const headers = await ctx.login('pizza.screen');
    const response = await ctx.app.inject({
      method: 'POST', url: '/api/pos/orders', headers: { ...headers, 'content-type': 'application/json' }, payload: '{not json',
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe('STATION_NOT_ALLOWED');
  });

  it('the KDS write limit: 11 Ready calls in one second -> the 11th is 429 KDS_RATE_LIMITED with Retry-After: 1, no write', async () => {
    const ctx = build();
    ctx.station();
    const headers = await ctx.login('pizza.screen');
    const answers = [];
    for (let i = 0; i < 11; i += 1) answers.push(await ctx.app.inject({ method: 'POST', url: `/api/kds/tickets/${ID}/ready`, headers, payload: {} }));
    expect(answers.slice(0, 10).map(a => a.statusCode)).toEqual(Array(10).fill(200));
    expect(answers[10]!.statusCode).toBe(429);
    expect(answers[10]!.json().error).toBe('KDS_RATE_LIMITED');
    expect(answers[10]!.headers['retry-after']).toBe('1');
    expect(ctx.posOrders.markLines).toHaveBeenCalledTimes(10);
    // Every role, per session: a Manager's own session has its own window.
    addUser(ctx.repository, passwordHash, { username: 'manager.one', role: 'MANAGER' });
    const manager = await ctx.login('manager.one');
    expect((await ctx.app.inject({ method: 'POST', url: `/api/kds/tickets/${ID}/recall`, headers: manager, payload: {} })).statusCode).toBe(200);
  });

  it('another department: a board with another department_id is 403 + logged; another department\'s ticket is 404 + logged (OTHER_DEPARTMENT)', async () => {
    const ctx = build();
    ctx.station();
    const headers = await ctx.login('pizza.screen');
    const board = await ctx.app.inject({ method: 'GET', url: `/api/kds/board?department_id=${OTHER_DEPT}`, headers });
    expect(board.statusCode).toBe(403);
    expect(board.json().error).toBe('STATION_NOT_ALLOWED');
    expect((await ctx.app.inject({ method: 'GET', url: `/api/kds/board?department_id=${DEPT}`, headers })).statusCode).toBe(200);
    ctx.posOrders.markLines.mockRejectedValueOnce(new TicketOutOfScope());
    const ready = await ctx.app.inject({ method: 'POST', url: `/api/kds/tickets/${ID}/ready`, headers, payload: {} });
    expect(ready.statusCode).toBe(404);
    expect(ready.json().error).toBe('KDS_TICKET_NOT_FOUND');
    expect(ctx.refusals().map(r => [r.details?.route, r.details?.reason])).toEqual([
      ['/api/kds/board', 'OTHER_DEPARTMENT'], ['/api/kds/tickets/:id/ready', 'OTHER_DEPARTMENT'],
    ]);
    // The repository was asked with the STATION's department as the scope.
    expect(ctx.posOrders.board).toHaveBeenCalledWith(DEPT, DEPT, expect.objectContaining({ role: 'STATION', posDepartmentId: DEPT }));
  });

  it('change-password: refused for a STATION without must-change by the guard and by changePassword itself', async () => {
    const ctx = build();
    const user = ctx.station();
    const headers = await ctx.login('pizza.screen');
    const response = await ctx.app.inject({
      method: 'POST', url: '/api/auth/change-password', headers, payload: { current_password: PASSWORD, new_password: `${PASSWORD}-new` },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe('STATION_NOT_ALLOWED');
    const auth = new AuthService(ctx.repository, testConfig, () => ctx.clock.now);
    const resolved = await auth.resolveAccess(headers.authorization);
    expect(resolved?.user.id).toBe(user.id);
    await expect(auth.changePassword(resolved!, { current_password: PASSWORD, new_password: `${PASSWORD}-new` }, { ip: null, userAgent: null }))
      .rejects.toMatchObject({ status: 403, code: 'STATION_NOT_ALLOWED' });
  });

  it('login, refresh and logout stay exempt; logout of a screen always works', async () => {
    const ctx = build();
    ctx.station();
    const headers = await ctx.login('pizza.screen');
    const refreshed = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie: headers.cookie, authorization: headers.authorization } });
    expect(refreshed.statusCode).toBe(200);
    const logout = await ctx.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${refreshed.json().access_token}` } });
    expect(logout.statusCode).toBe(204);
    expect(ctx.refusals()).toHaveLength(0);
  });
});

describe('STATION_SCREEN session (5.2), in memory', () => {
  it('login gives STATION_SCREEN without expiry and a 400-day cookie; no logout by time; a second login replaces the first', async () => {
    const ctx = build();
    const user = ctx.station();
    const first = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'pizza.screen', password: PASSWORD } });
    expect(String(first.headers['set-cookie'])).toMatch(/Max-Age=34560000/);
    const firstSession = [...ctx.repository.sessions.values()].find(s => s.user_id === user.id)!;
    expect(firstSession.session_class).toBe('STATION_SCREEN');
    expect(firstSession.absolute_expires_at.getTime()).toBe(8_640_000_000_000_000);
    expect(firstSession.idle_expires_at.getTime()).toBe(8_640_000_000_000_000);
    let cookie = `itp_refresh=${refreshCookieOf(first.headers['set-cookie'])}`;
    for (const minutes of [31, 17 * 60, 400 * 24 * 60]) {
      ctx.clock.now = new Date(ctx.clock.now.getTime() + minutes * 60_000);
      const refreshed = await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie } });
      expect({ minutes, status: refreshed.statusCode }).toEqual({ minutes, status: 200 });
      expect(String(refreshed.headers['set-cookie'])).toMatch(/Max-Age=34560000/);
      cookie = `itp_refresh=${refreshCookieOf(refreshed.headers['set-cookie'])}`;
      const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${refreshed.json().access_token}` } });
      expect(me.json().pos_department).toEqual({ id: DEPT, name: 'Pizza' });
    }
    const second = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'pizza.screen', password: PASSWORD } });
    expect(second.statusCode).toBe(200);
    expect(ctx.repository.sessions.get(firstSession.id)?.revoked_reason).toBe('REPLACED_BY_LOGIN');
    expect((await ctx.app.inject({ method: 'POST', url: '/api/auth/refresh', headers: { cookie } })).statusCode).toBe(401);
    const replaced = ctx.repository.audit.find(e => e.event_type === 'SESSIONS_REVOKED');
    expect(replaced?.details).toEqual({ reason: 'REPLACED_BY_LOGIN', session_ids: [firstSession.id], new_session_id: expect.any(String) });
  });

  it('a class / role mismatch is refused at every use (verifyAccess, refresh, recheckSession, resolveSessionById)', async () => {
    const ctx = build();
    const user = ctx.station();
    const login = await ctx.login('pizza.screen');
    const session = [...ctx.repository.sessions.values()].find(s => s.user_id === user.id)!;
    // Forced in memory: the database would refuse this (trigger), so it is unreachable while its rules hold.
    ctx.repository.sessions.set(session.id, { ...session, session_class: 'STANDARD' });
    const auth = new AuthService(ctx.repository, testConfig, () => ctx.clock.now);
    expect(await auth.resolveAccess(login.authorization)).toBeNull();
    expect(await auth.recheckSession(session.id)).toBeNull();
    expect(await auth.resolveSessionById(session.id)).toEqual({ ok: false });
    expect(await auth.refresh(login.cookie.slice('itp_refresh='.length), { ip: null, userAgent: null })).toBeNull();
    // A Manager with a STATION_SCREEN session is refused the same way.
    const manager = addUser(ctx.repository, passwordHash, { username: 'manager.one', role: 'MANAGER' });
    const managerLogin = await ctx.login('manager.one');
    const managerSession = [...ctx.repository.sessions.values()].find(s => s.user_id === manager.id)!;
    ctx.repository.sessions.set(managerSession.id, { ...managerSession, session_class: 'STATION_SCREEN' });
    expect(await auth.resolveAccess(managerLogin.authorization)).toBeNull();
  });
});
