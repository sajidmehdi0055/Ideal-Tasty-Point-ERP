import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppError } from '../../src/errors.js';
import { registerCopyGuard } from '../../src/platform/sync/copy-routes.js';
import { ALARM_SECONDS, CopyState } from '../../src/platform/sync/copy-state.js';
import { startHeartbeat } from '../../src/platform/sync/heartbeat.js';

const log = () => ({ info: vi.fn(), warn: vi.fn() });
const apps: FastifyInstance[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(apps.splice(0).map(app => app.close())); });

describe('the copy only shows (ADR-0028)', () => {
  function guarded() {
    const app = Fastify();
    apps.push(app);
    registerCopyGuard(app, { current: () => ({ live: true, last_update_at: '2026-12-26T00:00:00.000Z', age_seconds: 4, clock_difference_seconds: null }) });
    app.setErrorHandler((error, _request, reply) => reply.code((error as AppError).status ?? 500).send({ error: (error as AppError).code }));
    app.all('/*', async () => ({ reached: true }));
    return app;
  }
  it.each([['POST', '/api/pos/orders'], ['PUT', '/api/x'], ['PATCH', '/api/x'], ['DELETE', '/api/x'], ['POST', '/api/auth/change-password'], ['POST', '/api/auth/login/'],
    ['POST', '/api/AUTH/login'], ['POST', '//api/auth/login'], ['POST', '/api/pos/orders?x=/api/auth/login'], ['POST', '/api/notifications/push/action'],
    ['POST', '/api/auth/quick-login'], ['POST', '/api/auth/session/approval-phone']] as const)('refuses %s %s', async (method, url) => {
    const response = await guarded().inject({ method, url });
    expect([response.statusCode, response.json().error]).toEqual([503, 'COPY_READ_ONLY']);
  });
  it.each([['GET', '/api/pos/orders'], ['HEAD', '/api/pos/orders'], ['POST', '/api/auth/login'], ['POST', '/api/auth/refresh'], ['POST', '/api/auth/logout'],
    ['POST', '/api/notifications/push/subscriptions']] as const)('lets %s %s through, with the age on the answer', async (method, url) => {
    const response = await guarded().inject({ method, url });
    expect([response.statusCode, response.headers['x-itp-copy-age']]).toEqual([200, '4']);
  });
});

describe('CopyState', () => {
  const at = (seconds: number) => new Date(1_800_000_000_000 + seconds * 1000);
  function state(rows: { received_at: Date | null; written_at: Date | null }[]) {
    let now = at(0);
    const alarm = vi.fn(async () => undefined);
    const logger = log();
    const query = vi.fn(async () => ({ rows: [rows.length > 1 ? rows.shift()! : rows[0]!] }));
    const copy = new CopyState({ query } as never, logger, alarm, () => now);
    return { copy, alarm, logger, query, move: (seconds: number) => { now = at(seconds); } };
  }
  it('is not live before the first data and raises no alarm', async () => {
    const { copy, alarm } = state([{ received_at: null, written_at: null }]);
    await copy.check();
    expect(copy.current()).toEqual({ live: false, last_update_at: null, age_seconds: null, clock_difference_seconds: null });
    expect(alarm).not.toHaveBeenCalled();
  });
  it('alarms once when the restaurant is missing, and once when it is back', async () => {
    const row = { received_at: at(0), written_at: at(0) };
    const { copy, alarm, move } = state([row]);
    move(ALARM_SECONDS - 1); await copy.check();
    expect(alarm).not.toHaveBeenCalled();
    move(ALARM_SECONDS); await copy.check(); await copy.check();
    expect(alarm.mock.calls).toEqual([['LOST', ALARM_SECONDS]]);
    row.received_at = at(ALARM_SECONDS); await copy.check();
    expect(alarm.mock.calls.at(-1)).toEqual(['BACK', 0]);
  });
  it('survives an unreadable database and a failing alarm', async () => {
    const { copy, query, alarm, logger, move } = state([{ received_at: at(0), written_at: at(0) }]);
    await copy.check();
    query.mockRejectedValueOnce(new Error('down'));
    await copy.check();
    alarm.mockRejectedValueOnce(new Error('push'));
    move(ALARM_SECONDS); await copy.check();
    expect(copy.current().age_seconds).toBe(ALARM_SECONDS);
    expect(logger.warn.mock.calls.map(call => call[1])).toEqual(['SYNC_STATE_UNREADABLE', 'SYNC_LOST', 'SYNC_ALARM_NOT_SENT']);
  });
});

describe('heartbeat', () => {
  it('goes on after a failure and logs an outage once', async () => {
    vi.useFakeTimers();
    const logger = log();
    const query = vi.fn(async () => ({ rows: [] }));
    query.mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x'));
    const stop = startHeartbeat({ query } as never, logger, 1000);
    await vi.advanceTimersByTimeAsync(3500);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect([query.mock.calls.length, logger.warn.mock.calls.length]).toEqual([4, 1]);
  });
});
