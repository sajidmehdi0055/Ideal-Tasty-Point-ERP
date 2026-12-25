import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosBookingRepository } from '../../src/pos/application/booking-service.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import {
  BOOKING_MOVES, BOOKING_STATUSES, bookingCreateSchema, bookingListSchema, bookingPatchSchema, bookingStepSchema, checkStart, checkStep, freeTablesSchema, isLapsed,
  statusAfterPatch, type BookingFacts, type BookingStatus,
} from '../../src/pos/domain/booking-schemas.js';
import { setupCreateSchema, setupPatchSchema, tableBulkAddSchema, tableBulkPatchSchema, tableListQuerySchema } from '../../src/pos/domain/schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 2, 4, 6, 7) without a database: schemas, rules at their limits, routes. */
const ID = 'e0a8f673-2a55-4c83-8831-a6c4b6358245';
const ID2 = 'e0a8f673-2a55-4c83-8831-a6c4b6358246';
const BASE = { date: '2026-12-31', time: '20:00', stay_minutes: 90, guests: 7, guest_name: 'Customer H', guest_phone: '0300-0000008', kind: 'REGULAR', table_ids: [ID] };
const MINUTE = 60_000;
const START = Date.parse('2026-12-31T15:00:00Z');
const facts = (status: BookingStatus): BookingFacts => ({ status, starts: START, ends: START + 90 * MINUTE });
const codeOf = (work: () => unknown): unknown => {
  try { return work() ?? 'OK'; } catch (error) { return (error as { code: string }).code; }
};

describe('bodies and queries', () => {
  const ok = (extra: object) => bookingCreateSchema.safeParse({ ...BASE, ...extra }).success;
  it('a booking needs day, time, stay, guests, name, phone, kind and the tables (maybe none)', () => {
    expect(ok({})).toBe(true);
    for (const field of Object.keys(BASE)) expect(bookingCreateSchema.safeParse({ ...BASE, [field]: undefined }).success, field).toBe(false);
    expect([{ table_ids: [] }, { request: 'Birthday' }, { request: null }, { stay_minutes: 180 }, { guests: 500 }, { kind: 'HI_TEA' }].every(ok)).toBe(true);
    expect([{ customer_id: ID }, { status: 'BOOKED' }, { starts_at: '2026-12-31T15:00:00Z' }, { time: '8:00' }, { time: '24:00' }, { date: '2026-02-30' }, { stay_minutes: 45 },
      { guests: 0 }, { guests: 1.5 }, { guest_name: 'x'.repeat(61) }, { guest_phone: 'x' }, { request: 'x'.repeat(501) }, { table_ids: [ID, ID] },
      { table_ids: Array.from({ length: 21 }, (_, i) => ID.slice(0, -2) + String(i).padStart(2, '0')) }].filter(ok)).toEqual([]);
    expect(bookingCreateSchema.parse({ ...BASE, guest_name: '  Ali   Khan ', request: ' ' })).toMatchObject({ guest_name: 'Ali Khan', request: null });
  });
  it('a change and a step name the version; tables only with BOOKED or SEATED', () => {
    expect(bookingPatchSchema.safeParse({ guests: 3 }).success).toBe(false);
    expect(bookingPatchSchema.safeParse({ expected_version: 1, guests: 3 }).success).toBe(true);
    expect(bookingStepSchema.safeParse({ expected_version: 1, status: 'SEATED', table_ids: [ID], allow_busy: true }).success).toBe(true);
    expect(bookingStepSchema.safeParse({ expected_version: 1, status: 'DONE', table_ids: [ID] }).success).toBe(false);
    expect(bookingStepSchema.safeParse({ expected_version: 1, status: 'LAPSED' }).success).toBe(false);
  });
  it('the list takes at most 62 days and LAPSED as a state; the picker its three facts', () => {
    expect(bookingListSchema.parse({ from: '2026-12-01', to: '2027-01-31', state: 'BOOKED,LAPSED' })).toMatchObject({ state: ['BOOKED', 'LAPSED'], limit: 100 });
    for (const bad of [{ from: '2026-12-01', to: '2027-02-01' }, { from: '2026-12-02', to: '2026-12-01' }, { from: '2026-12-01' }, {}]) expect(bookingListSchema.safeParse(bad).success).toBe(false);
    expect(freeTablesSchema.parse({ date: '2026-12-31', time: '00:30', stay_minutes: '60' })).toMatchObject({ stay_minutes: 60 });
    expect(freeTablesSchema.safeParse({ date: '2026-12-31', time: '00:30', stay_minutes: '61' }).success).toBe(false);
  });
  it('setup: hall and seats only on a table, halls only on a waiter; many tables', () => {
    expect(setupCreateSchema('TABLE').parse({ name: 'Table 1', hall_id: ID, seats: 99 })).toEqual({ name: 'Table 1', hall_id: ID, seats: 99 });
    expect(setupPatchSchema('TABLE').parse({ hall_id: null, seats: null })).toEqual({ hall_id: null, seats: null });
    expect(setupPatchSchema('WAITER').parse({ hall_ids: [] })).toEqual({ hall_ids: [] });
    for (const [kind, body] of [['HALL', { name: 'x', seats: 2 }], ['TABLE', { name: 'x', seats: 0 }], ['TABLE', { name: 'x', seats: 100 }], ['WAITER', { name: 'x', hall_id: ID }]] as const) {
      expect(setupCreateSchema(kind).safeParse(body).success).toBe(false);
    }
    expect(tableListQuerySchema.parse({ hall_id: 'none' }).hall_id).toBe('none');
    const add = (extra: object) => tableBulkAddSchema.safeParse({ prefix: 'Table', from: 1, to: 100, ...extra }).success;
    expect([add({}), add({ to: 101 }), add({ from: 2, to: 1 }), add({ prefix: 'x'.repeat(37) }), add({ prefix: 'x'.repeat(36) })]).toEqual([true, false, false, false, true]);
    expect([{ ids: [ID] }, { ids: [], seats: 2 }, { ids: [ID, ID], seats: 2 }].map(b => tableBulkPatchSchema.safeParse(b).success)).toEqual([false, false, false]);
    expect(tableBulkPatchSchema.safeParse({ ids: [ID, ID2], seats: null }).success).toBe(true);
  });
});

describe('the rules at their limits', () => {
  it('a start is in the future and at most 365 days ahead (B-2)', () => {
    const at = (offset: number) => codeOf(() => checkStart(START + offset, START));
    expect([at(0), at(1), at(365 * 1440 * MINUTE), at(365 * 1440 * MINUTE + 1)]).toEqual(['BOOKING_TIME_INVALID', 'OK', 'OK', 'BOOKING_TIME_INVALID']);
  });
  it('lapses 15 minutes after the start, only while WAITING or BOOKED (B-6)', () => {
    for (const status of BOOKING_STATUSES) {
      const open = status === 'WAITING' || status === 'BOOKED';
      expect([status, isLapsed(facts(status), START + 15 * MINUTE - 1), isLapsed(facts(status), START + 15 * MINUTE)]).toEqual([status, false, open]);
    }
  });
  it('the moves of B-5 and no other', () => {
    for (const from of BOOKING_STATUSES) {
      for (const to of BOOKING_STATUSES) {
        expect([from, to, codeOf(() => checkStep(facts(from), { status: to, note: 'x' }, START))]).toEqual([from, to, BOOKING_MOVES[from].includes(to) ? 'OK' : 'BOOKING_STATUS_INVALID']);
      }
    }
  });
  it('seating from 2 hours before the start until the planned end; no-show from the start; notes (B-5, B-7)', () => {
    const seat = (offset: number) => codeOf(() => checkStep(facts('BOOKED'), { status: 'SEATED' }, START + offset * MINUTE));
    expect([-120.01, -120, 89.99, 90].map(seat)).toEqual(['BOOKING_TOO_EARLY', 'OK', 'OK', 'BOOKING_OVER']);
    expect([-0.01, 0].map(offset => codeOf(() => checkStep(facts('WAITING'), { status: 'NO_SHOW' }, START + offset * MINUTE)))).toEqual(['BOOKING_TOO_EARLY', 'OK']);
    expect(codeOf(() => checkStep(facts('BOOKED'), { status: 'CANCELLED' }, START))).toBe('BOOKING_NOTE_REQUIRED');
    expect(codeOf(() => checkStep(facts('SEATED'), { status: 'BOOKED' }, START))).toBe('BOOKING_NOTE_REQUIRED');
    expect(codeOf(() => checkStep(facts('WAITING'), { status: 'BOOKED' }, START + 15 * MINUTE))).toBe('BOOKING_TIME_INVALID');
  });
  it('what changes in which status (B-10)', () => {
    const patch = (status: BookingStatus, change: Partial<Parameters<typeof statusAfterPatch>[1]>, offset = -300) =>
      codeOf(() => statusAfterPatch(facts(status), { details: true, starts: START, tables: undefined, ...change }, START + offset * MINUTE));
    expect([patch('WAITING', {}), patch('WAITING', { tables: [ID] }), patch('BOOKED', { tables: [] })]).toEqual(['WAITING', 'BOOKED', 'WAITING']);
    expect([patch('BOOKED', {}, 14.99), patch('BOOKED', {}, 15), patch('BOOKED', { starts: START + 60 * MINUTE }, 15)]).toEqual(['BOOKED', 'BOOKING_TIME_INVALID', 'BOOKED']);
    expect([patch('SEATED', {}), patch('SEATED', { details: false, tables: [ID] }), patch('SEATED', { details: false, tables: [] }), patch('SEATED', { details: false, tables: [ID] }, 90)])
      .toEqual(['BOOKING_STATUS_INVALID', 'SEATED', 'BOOKING_TABLES_REQUIRED', 'BOOKING_OVER']);
    for (const status of ['DONE', 'CANCELLED', 'NO_SHOW'] as const) expect(patch(status, {})).toBe('BOOKING_STATUS_INVALID');
  });
});

describe('routes', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  function setup(role: string) {
    const calls: string[] = [];
    const fake = <T>(answer: unknown) => new Proxy({}, { get: (_target, method: string) => vi.fn(async () => { calls.push(method); return answer; }) }) as T;
    const unused = new Proxy({}, { get: () => vi.fn() }) as never;
    const app = buildApp({
      repository: unused, uomRepository: unused, brandRepository: unused, packVariantRepository: unused, supplierRepository: unused, purchaseRecordRepository: unused,
      stockLocationRepository: unused, stockRepository: unused, goodsReceiptRepository: unused, purchaseOrderRepository: unused, stockTransferRepository: unused,
      posRepository: fake<PosRepository>({ items: [] }), posBookingRepository: fake<PosBookingRepository>({ value: { id: ID }, replay: true, rows: [], next_cursor: null }),
      authProvider: async () => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext),
    });
    apps.push(app);
    return { app, calls };
  }
  const ROUTES = [['GET', '/api/pos/floor'], ['GET', '/api/pos/bookings?from=2026-12-01&to=2026-12-01'], ['GET', '/api/pos/bookings/summary?from=2026-12-01&to=2026-12-01'],
    ['GET', '/api/pos/bookings/free-tables?date=2026-12-01&time=20:00&stay_minutes=90'], ['GET', `/api/pos/bookings/${ID}`], ['POST', '/api/pos/bookings', BASE],
    ['PATCH', `/api/pos/bookings/${ID}`, { expected_version: 1 }], ['POST', `/api/pos/bookings/${ID}/steps`, { expected_version: 1, status: 'DONE' }]] as const;

  it('a Cashier reaches every booking route once; a Store Keeper, Kitchen, Accountant and STATION none', async () => {
    const call = (app: FastifyInstance, [method, url, payload]: typeof ROUTES[number]) =>
      app.inject({ method, url, headers: { 'idempotency-key': 'k-1' }, ...(payload ? { payload } : {}) });
    const cashier = setup('CASHIER');
    for (const route of ROUTES) expect([route[1], (await call(cashier.app, route)).statusCode < 300]).toEqual([route[1], true]);
    expect(cashier.calls).toEqual(['floor', 'list', 'summary', 'freeTables', 'get', 'create', 'change', 'step']);
    expect((await call(cashier.app, ROUTES[5])).headers['idempotent-replay']).toBe('true');
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'ACCOUNTANT', 'STATION']) {
      const { app, calls } = setup(role);
      for (const route of ROUTES) expect([role, route[1], (await call(app, route)).statusCode]).toEqual([role, route[1], 403]);
      expect(calls).toEqual([]);
    }
  });

  it('many tables go to their own route, never to /:id, and need pos.setup', async () => {
    const manager = setup('MANAGER');
    expect((await manager.app.inject({ method: 'POST', url: '/api/pos/tables/bulk', payload: { prefix: 'Table', from: 1, to: 3 } })).statusCode).toBe(201);
    expect((await manager.app.inject({ method: 'PATCH', url: '/api/pos/tables/bulk', payload: { ids: [ID], seats: 4 } })).statusCode).toBe(200);
    expect(manager.calls).toEqual(['addTables', 'changeTables']);
    const cashier = setup('CASHIER');
    expect((await cashier.app.inject({ method: 'PATCH', url: '/api/pos/tables/bulk', payload: { ids: [ID], seats: 4 } })).statusCode).toBe(403);
    expect((await cashier.app.inject({ method: 'GET', url: '/api/pos/halls' })).statusCode).toBe(403);
  });
});
