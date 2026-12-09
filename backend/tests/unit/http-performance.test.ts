import { Readable } from 'node:stream';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  chooseEncoding, COMPRESS_MIN_BYTES, ETAG_ROUTES, ifNoneMatchHits, registerHttpPerformanceHooks, weakEtag,
} from '../../src/http/performance-hooks.js';
import { bigintText, cursorParam, encodeCursor, likePattern, limitParam, timestampText, toPage } from '../../src/inventory/domain/paging.js';
import { movementListQuerySchema } from '../../src/inventory/domain/stock.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const big = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `Row ${i}` })) };

function app() {
  const instance = Fastify();
  registerHttpPerformanceHooks(instance);
  instance.get('/api/inventory/uoms', async () => big);
  instance.get('/api/inventory/brands', async () => [{ id: 1 }]);
  instance.get('/api/other', async () => big);
  instance.get('/api/small', async () => ({ ok: true }));
  instance.post('/api/auth/login', async () => big);
  instance.post('/api/inventory/uoms', async (_request, reply) => reply.code(201).send(big));
  instance.get('/api/stream', async (_request, reply) => {
    reply.header('content-type', 'text/event-stream');
    return reply.send(Readable.from(['data: one\n\n', 'data: two\n\n'.repeat(500)]));
  });
  instance.get('/api/event-text', async (_request, reply) => reply.header('content-type', 'text/event-stream').send('x'.repeat(5000)));
  // As the P1a notifications stream will answer: SSE headers, charset, a long-lived stream body.
  instance.get('/api/notifications/stream', async (_request, reply) => {
    reply.header('content-type', 'text/event-stream; charset=utf-8').header('cache-control', 'no-cache').header('x-accel-buffering', 'no');
    return reply.send(Readable.from([`id: 1\nevent: data_change\ndata: ${'y'.repeat(4000)}\n\n`]));
  });
  instance.get('/api/missing', async (_request, reply) => reply.code(404).send({ error: 'NOT_FOUND', detail: 'y'.repeat(5000) }));
  apps.push(instance);
  return instance;
}

describe('ETag / If-None-Match on master-data lists (ADR-0021 D-01.3, slice D)', () => {
  it('lists exactly the master-data routes', () => {
    expect([...ETAG_ROUTES].sort()).toEqual([
      '/api/inventory/brands', '/api/inventory/items', '/api/inventory/locations', '/api/inventory/pack-variants',
      '/api/inventory/suppliers', '/api/inventory/uoms', '/api/permissions',
    ]);
  });

  it('sends a weak ETag with private, no-cache and answers 304 with no body when it matches', async () => {
    const server = app();
    const first = await server.inject({ method: 'GET', url: '/api/inventory/uoms' });
    expect(first.statusCode).toBe(200);
    expect(first.headers.etag).toBe(weakEtag(Buffer.from(first.body)));
    expect(first.headers['cache-control']).toBe('private, no-cache');
    for (const header of [first.headers.etag as string, `"other", ${first.headers.etag as string}`, (first.headers.etag as string).slice(2), '*']) {
      const again = await server.inject({ method: 'GET', url: '/api/inventory/uoms', headers: { 'if-none-match': header } });
      expect({ header, status: again.statusCode, body: again.body }).toEqual({ header, status: 304, body: '' });
      expect(again.headers.etag).toBe(first.headers.etag);
      expect(again.headers['content-encoding']).toBeUndefined();
    }
    const stale = await server.inject({ method: 'GET', url: '/api/inventory/uoms', headers: { 'if-none-match': 'W/"stale"' } });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toEqual(big);
  });

  it('adds no ETag to other routes, to writes or to errors', async () => {
    const server = app();
    expect((await server.inject({ method: 'GET', url: '/api/other' })).headers.etag).toBeUndefined();
    expect((await server.inject({ method: 'POST', url: '/api/inventory/uoms' })).headers.etag).toBeUndefined();
    expect((await server.inject({ method: 'GET', url: '/api/missing' })).headers.etag).toBeUndefined();
  });

  it('compares entity tags weakly', () => {
    expect(ifNoneMatchHits(undefined, 'W/"a"')).toBe(false);
    expect(ifNoneMatchHits('"a"', 'W/"a"')).toBe(true);
    expect(ifNoneMatchHits('W/"b", W/"a"', 'W/"a"')).toBe(true);
    expect(ifNoneMatchHits('W/"b"', 'W/"a"')).toBe(false);
  });
});

describe('Compression with node:zlib (ADR-0021 D-01.3, slice G)', () => {
  it('chooses brotli, then gzip, by Accept-Encoding and q-values', () => {
    expect(chooseEncoding(undefined)).toBeNull();
    expect(chooseEncoding('gzip, deflate, br')).toBe('br');
    expect(chooseEncoding('gzip')).toBe('gzip');
    expect(chooseEncoding('br;q=0, gzip;q=0.5')).toBe('gzip');
    expect(chooseEncoding('identity')).toBeNull();
    expect(chooseEncoding('*')).toBe('br');
    expect(chooseEncoding('*, br;q=0')).toBe('gzip');
    expect(chooseEncoding('deflate')).toBeNull();
  });

  it('compresses a large JSON body with brotli or gzip and keeps it identical', async () => {
    const server = app();
    const br = await server.inject({ method: 'GET', url: '/api/other', headers: { 'accept-encoding': 'gzip, br' } });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(Number(br.headers['content-length'])).toBe(br.rawPayload.length);
    expect(br.rawPayload.length).toBeLessThan(JSON.stringify(big).length / 3);
    expect(JSON.parse(brotliDecompressSync(br.rawPayload).toString())).toEqual(big);
    const gz = await server.inject({ method: 'GET', url: '/api/other', headers: { 'accept-encoding': 'gzip' } });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(gz.rawPayload).toString())).toEqual(big);
    const plain = await server.inject({ method: 'GET', url: '/api/other' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers.vary).toBe('Accept-Encoding');
    expect(plain.json()).toEqual(big);
    const error = await server.inject({ method: 'GET', url: '/api/missing', headers: { 'accept-encoding': 'gzip' } });
    expect(error.statusCode).toBe(404);
    expect(JSON.parse(gunzipSync(error.rawPayload).toString()).error).toBe('NOT_FOUND');
  });

  it('never compresses or buffers a Server-Sent Events stream (text/event-stream), even when the client accepts br / gzip', async () => {
    const server = app();
    const sse = await server.inject({ method: 'GET', url: '/api/notifications/stream', headers: { 'accept-encoding': 'gzip, deflate, br' } });
    expect(sse.statusCode).toBe(200);
    expect(sse.headers['content-encoding']).toBeUndefined();
    expect(sse.headers.vary).toBeUndefined();
    expect(sse.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(sse.body.startsWith('id: 1\nevent: data_change\n')).toBe(true);
  });

  it('never compresses /api/auth/ answers (defence in depth)', async () => {
    const server = app();
    const login = await server.inject({ method: 'POST', url: '/api/auth/login', headers: { 'accept-encoding': 'gzip, br' } });
    expect(login.headers['content-encoding']).toBeUndefined();
    expect(login.json()).toEqual(big);
  });

  it('leaves small bodies, HEAD, streams and text/event-stream alone', async () => {
    const server = app();
    const small = await server.inject({ method: 'GET', url: '/api/small', headers: { 'accept-encoding': 'br' } });
    expect(small.body.length).toBeLessThan(COMPRESS_MIN_BYTES);
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(small.headers.vary).toBeUndefined();
    const head = await server.inject({ method: 'HEAD', url: '/api/other', headers: { 'accept-encoding': 'br' } });
    expect(head.headers['content-encoding']).toBeUndefined();
    const stream = await server.inject({ method: 'GET', url: '/api/stream', headers: { 'accept-encoding': 'gzip, br' } });
    expect(stream.headers['content-encoding']).toBeUndefined();
    expect(stream.body.startsWith('data: one')).toBe(true);
    const eventText = await server.inject({ method: 'GET', url: '/api/event-text', headers: { 'accept-encoding': 'gzip, br' } });
    expect(eventText.headers['content-encoding']).toBeUndefined();
  });
});

describe('Paging helpers', () => {
  const shape = cursorParam(z.tuple([z.literal('s'), z.string()]));
  it('round-trips a cursor and rejects anything else', () => {
    expect(shape.parse(encodeCursor(['s', '42']))).toEqual(['s', '42']);
    for (const bad of ['', '***', encodeCursor(['t', '42']), Buffer.from('not json').toString('base64url'), 'a'.repeat(600)]) {
      expect(shape.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('splits limit + 1 rows into a page and a cursor', () => {
    const rows = [{ n: 3 }, { n: 2 }, { n: 1 }];
    expect(toPage(rows, 2, row => ['s', String(row.n)], row => row.n)).toEqual({ rows: [3, 2], next_cursor: encodeCursor(['s', '2']) });
    expect(toPage(rows, 3, row => ['s', String(row.n)], row => row.n)).toEqual({ rows: [3, 2, 1], next_cursor: null });
  });

  it('limit is an integer 1-500 and search is matched literally', () => {
    expect(limitParam.parse('500')).toBe(500);
    for (const bad of ['0', '501', '1.5', '-1', 'ten']) expect(limitParam.safeParse(bad).success).toBe(false);
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });

  it('a forged cursor with a bad timestamp or a ledger number beyond bigint is a validation error, never a database error', () => {
    for (const good of ['2026-12-09 10:00:00.123456+00', '2026-12-09 15:00:00+05', '2026-02-28 23:59:59.5-03:30']) {
      expect(timestampText.safeParse(good).success, good).toBe(true);
    }
    for (const bad of ['2026-13-40 99:99:99+00', '2026-02-30 10:00:00+00', '1-1-1', '2026-12-09T10:00:00Z', '2026-12-09 24:00:00+00', ':::', '']) {
      expect(timestampText.safeParse(bad).success, bad).toBe(false);
    }
    expect(bigintText.safeParse('9223372036854775807').success).toBe(true);
    expect(bigintText.safeParse('9223372036854775808').success).toBe(false);
    expect(bigintText.safeParse('9999999999999999999').success).toBe(false);
    for (const cursor of [encodeCursor(['s', '9999999999999999999']), encodeCursor(['t', '2026-13-40 99:99:99+00', '11111111-1111-4111-8111-111111111111'])]) {
      expect(movementListQuerySchema.safeParse({ cursor }).success, cursor).toBe(false);
    }
  });

  it('movement query: default limit 100, type list, date order', () => {
    expect(movementListQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(movementListQuerySchema.parse({ movement_type: 'RECEIPT,ADJUSTMENT', search: '  ' })).toEqual({
      limit: 100, movement_type: ['RECEIPT', 'ADJUSTMENT'], search: undefined,
    });
    expect(movementListQuerySchema.safeParse({ date_from: '2026-12-10', date_to: '2026-12-09' }).success).toBe(false);
    expect(movementListQuerySchema.safeParse({ branch_id: 'x' }).success).toBe(false);
  });
});
