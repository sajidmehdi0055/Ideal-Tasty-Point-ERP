import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import { registerHttpPerformanceHooks } from '../../src/http/performance-hooks.js';
import { contentSecurityPolicy, registerStaticFrontend } from '../../src/http/static-frontend.js';
import { registerHealthRoutes, type HealthWorkerState } from '../../src/platform/health/health-routes.js';

/** ADR-0022 local server: the API serves the built frontend and a health check on one port. */

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

let base: string;
let dist: string;
const indexHtml = `<!doctype html><html><head><script>var t = 1;</script><script type="module" src="/assets/index-abc123.js"></script></head><body><div id="root"></div>${' '.repeat(2000)}</body></html>`;
const bigJs = `console.log(${JSON.stringify('x'.repeat(5000))});`;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'itp-static-'));
  dist = join(base, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  mkdirSync(join(dist, 'import-templates'));
  writeFileSync(join(dist, 'index.html'), indexHtml);
  writeFileSync(join(dist, 'assets', 'index-abc123.js'), bigJs);
  writeFileSync(join(dist, 'assets', 'style-1.css'), 'body{}');
  writeFileSync(join(dist, 'import-templates', 'units.csv'), 'name,unit_type\n');
  writeFileSync(join(dist, '.env'), 'SECRET=1');
  writeFileSync(join(dist, 'sw.js'), "self.addEventListener('push', () => {});");
  writeFileSync(join(dist, 'manifest.webmanifest'), '{"name":"x","display":"standalone"}');
  writeFileSync(join(base, 'outside.txt'), 'OUTSIDE-CONTENT');
  symlinkSync(join(base, 'outside.txt'), join(dist, 'assets', 'link.txt'));
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

async function staticApp() {
  const app = Fastify();
  registerHttpPerformanceHooks(app);
  app.get('/api/real', async () => ({ ok: true }));
  await app.register(async instance => registerStaticFrontend(instance, { root: dist }));
  apps.push(app);
  return app;
}

describe('built frontend served by the API (ADR-0022)', () => {
  it('serves index.html at / and for app paths without an extension, never cached without revalidation', async () => {
    const app = await staticApp();
    for (const url of ['/', '/inventory/items', '/users/abc?x=1']) {
      const res = await app.inject({ method: 'GET', url });
      expect({ url, status: res.statusCode }).toEqual({ url, status: 200 });
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('DENY');
      expect(res.body).toBe(indexHtml);
    }
  });

  it('serves hashed assets as immutable, compressed by the unchanged compression rules', async () => {
    const app = await staticApp();
    const res = await app.inject({ method: 'GET', url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'br' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(res.rawPayload).toString()).toBe(bigJs);
    const small = await app.inject({ method: 'GET', url: '/assets/style-1.css', headers: { 'accept-encoding': 'br' } });
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.body).toBe('body{}');
    const csv = await app.inject({ method: 'GET', url: '/import-templates/units.csv' });
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['cache-control']).toBe('no-cache');
    const head = await app.inject({ method: 'HEAD', url: '/' });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
  });

  it('keeps /api answers as JSON: real routes work, unknown ones are a JSON 404, never the app page', async () => {
    const app = await staticApp();
    expect((await app.inject({ method: 'GET', url: '/api/real' })).json()).toEqual({ ok: true });
    for (const url of ['/api', '/api/', '/api/nothing', '/api/nothing/deeper', '/api?x=1']) {
      const res = await app.inject({ method: 'GET', url });
      expect({ url, status: res.statusCode }).toEqual({ url, status: 404 });
      expect(res.headers['content-type']).toMatch(/^application\/json/);
    }
    expect((await app.inject({ method: 'POST', url: '/inventory/items' })).statusCode).toBe(404);
  });

  it('refuses traversal, encoded separators, NUL, dot-files, links leading outside and missing files with an extension', async () => {
    const app = await staticApp();
    for (const url of [
      '/../outside.txt', '/assets/../../outside.txt', '/%2e%2e/outside.txt', '/assets%2f..%2f..%2foutside.txt',
      '/assets/%5c..%5coutside.txt', '/a%00b', '/.env', '/assets/link.txt', '/assets/missing-123.js', '/%E0%A4%A',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      // Fastify itself answers 400 for a URL that is not valid percent-encoding.
      expect({ url, refused: [400, 404].includes(res.statusCode) }).toEqual({ url, refused: true });
      expect(res.body).not.toContain('OUTSIDE-CONTENT');
      expect(res.body).not.toContain('SECRET');
    }
  });

  it('P1b: the service worker and the manifest are served from the root with the right types, never cached long; the CSP names them', async () => {
    const app = await staticApp();
    const sw = await app.inject({ method: 'GET', url: '/sw.js' });
    expect(sw.statusCode).toBe(200);
    expect(sw.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(sw.headers['cache-control']).toBe('no-cache');
    expect(sw.headers['service-worker-allowed']).toBe('/');
    expect(sw.headers['x-content-type-options']).toBe('nosniff');
    const manifest = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(manifest.headers['content-type']).toBe('application/manifest+json; charset=utf-8');
    expect(manifest.headers['cache-control']).toBe('no-cache');
    expect(manifest.headers['service-worker-allowed']).toBeUndefined();
    const csp = (await app.inject({ method: 'GET', url: '/settings/notifications' })).headers['content-security-policy'] as string;
    expect(csp).toContain("worker-src 'self'");
    expect(csp).toContain("manifest-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*(unsafe|\*|https:|blob:)/);
  });

  it('sends a Content-Security-Policy with the page: own origin only, inline scripts by hash, no framing', async () => {
    const app = await staticApp();
    const csp = (await app.inject({ method: 'GET', url: '/' })).headers['content-security-policy'] as string;
    expect(csp).toBe(contentSecurityPolicy(indexHtml));
    const hash = createHash('sha256').update('var t = 1;').digest('base64');
    expect(csp).toContain(`script-src 'self' 'sha256-${hash}'`);
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    for (const part of ["default-src 'self'", "connect-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'"]) {
      expect(csp).toContain(part);
    }
    expect((await app.inject({ method: 'GET', url: '/assets/style-1.css' })).headers['content-security-policy']).toBeUndefined();
  });

  it('refuses a relative folder or one without index.html', async () => {
    await expect(registerStaticFrontend(Fastify(), { root: 'frontend/dist' })).rejects.toThrow(/absolute/);
    await expect(registerStaticFrontend(Fastify(), { root: join(dist, 'assets') })).rejects.toThrow(/index.html/);
  });
});

function fakePool(behaviour: 'ok' | 'fail' | 'hang', outbox: Record<string, string | null> = { pending: '3', overdue: '1', failing: '0', scheduled: '2', oldest: '75' }): Pool {
  return {
    query: async (sql: string) => {
      if (behaviour === 'fail') throw new Error('connect ECONNREFUSED secret-host:5432 password=hunter2');
      if (behaviour === 'hang') return new Promise(() => undefined);
      if (sql.includes('outbox_event')) return { rows: [outbox] };
      return { rows: [{ '?column?': 1 }] };
    },
  } as unknown as Pool;
}

const owner: AuthContext = { userId: 'u-owner', role: 'OWNER', branchId: 'branch-main', permissions: new Set() };
const manager: AuthContext = { userId: 'u-mgr', role: 'MANAGER', branchId: 'branch-main', permissions: new Set(['users.manage']) };

function healthApp(pool: Pool, worker?: HealthWorkerState) {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.code(error.status).send({ error: error.code });
    return reply.code(500).send({ error: 'INTERNAL_ERROR' });
  });
  registerHealthRoutes(app, { pool, databaseTimeoutMs: 200, worker: () => worker }, async request => {
    const who = request.headers['x-test-user'];
    return who === 'owner' ? owner : who === 'manager' ? manager : null;
  });
  apps.push(app);
  return app;
}

const workerOk: HealthWorkerState = { enabled: true, running: true, listenerConnected: true, openStreams: 4 };

describe('GET /api/health and /api/health/details (ADR-0022)', () => {
  it('answers only { status: ok } without a login, not cached', async () => {
    const res = await healthApp(fakePool('ok'), workerOk).inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is down (503) when the database fails or hangs, without any error text', async () => {
    for (const behaviour of ['fail', 'hang'] as const) {
      const res = await healthApp(fakePool(behaviour), workerOk).inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(503);
      expect(res.body).toBe('{"status":"down"}');
    }
  });

  it('is degraded when the worker is stopped or the listener lost; ok with the worker switched off', async () => {
    const stopped = await healthApp(fakePool('ok'), { ...workerOk, running: false }).inject({ method: 'GET', url: '/api/health' });
    expect([stopped.statusCode, stopped.json()]).toEqual([200, { status: 'degraded' }]);
    const lost = await healthApp(fakePool('ok'), { ...workerOk, listenerConnected: false }).inject({ method: 'GET', url: '/api/health' });
    expect(lost.json()).toEqual({ status: 'degraded' });
    const off = await healthApp(fakePool('ok'), { ...workerOk, enabled: false, running: false }).inject({ method: 'GET', url: '/api/health' });
    expect(off.json()).toEqual({ status: 'ok' });
    const none = await healthApp(fakePool('ok')).inject({ method: 'GET', url: '/api/health' });
    expect(none.json()).toEqual({ status: 'ok' });
  });

  it('gives details to an Owner only: 401 without a login, 403 for any other role', async () => {
    const app = healthApp(fakePool('ok'), workerOk);
    expect((await app.inject({ method: 'GET', url: '/api/health/details' })).statusCode).toBe(401);
    const forbidden = await app.inject({ method: 'GET', url: '/api/health/details', headers: { 'x-test-user': 'manager' } });
    expect([forbidden.statusCode, forbidden.json()]).toEqual([403, { error: 'FORBIDDEN' }]);
    const res = await app.inject({ method: 'GET', url: '/api/health/details', headers: { 'x-test-user': 'owner' } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      status: 'ok', database: { ok: true }, worker: { enabled: true, running: true, listener_connected: true },
      outbox: { pending: 3, overdue: 1, failing: 0, scheduled: 2, oldest_pending_seconds: 75 }, streams: { open: 4 },
      runtime: { node: process.version },
    });
    expect(typeof body.uptime_seconds).toBe('number');
    expect(Object.keys(body).sort()).toEqual(['checked_at', 'database', 'outbox', 'runtime', 'status', 'streams', 'uptime_seconds', 'worker']);
  });

  it('POS-4 (pos-4-contract.md 9.4): a never-tried event not yet due is only "scheduled", not pending, and has no age', async () => {
    // The real statement against PostgreSQL is covered by pos-riders-postgres.test.ts (an alert due in 45 minutes).
    const pool = fakePool('ok', { pending: '0', overdue: '0', failing: '0', scheduled: '1', oldest: null });
    const res = await healthApp(pool, workerOk).inject({ method: 'GET', url: '/api/health/details', headers: { 'x-test-user': 'owner' } });
    expect(res.json().outbox).toEqual({ pending: 0, overdue: 0, failing: 0, scheduled: 1, oldest_pending_seconds: null });
  });

  it('details with the database down: no error text, no outbox', async () => {
    const res = await healthApp(fakePool('fail'), workerOk).inject({ method: 'GET', url: '/api/health/details', headers: { 'x-test-user': 'owner' } });
    expect(res.json()).toMatchObject({ status: 'down', database: { ok: false }, outbox: null });
    expect(res.body).not.toMatch(/ECONNREFUSED|secret-host|hunter2/);
  });
});
