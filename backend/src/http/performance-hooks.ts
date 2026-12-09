import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * ADR-0021 D-01.3 ("send little"), performance audit 2026-12 slices D and G.
 * Two small onSend hooks with Node's own crypto and zlib (no dependency):
 *
 * 1. Conditional GET for master-data lists: a weak ETag (hash of the body),
 *    `Cache-Control: private, no-cache`, and `304 Not Modified` with no body
 *    when `If-None-Match` matches. The browser keeps the body and revalidates
 *    on every use, so a change is seen at once; an unchanged list costs a few
 *    bytes instead of the whole list.
 * 2. Compression: brotli or gzip by `Accept-Encoding`, only for JSON / text
 *    bodies of at least COMPRESS_MIN_BYTES that are already in memory. Never
 *    for streams (Server-Sent Events, files) or `text/event-stream`, never
 *    twice, never for 204 / 304 / HEAD, never for `/api/auth/` answers.
 */

/** Master-data list routes that answer with an ETag (slice D). */
export const ETAG_ROUTES: ReadonlySet<string> = new Set([
  '/api/inventory/uoms',
  '/api/inventory/brands',
  '/api/inventory/suppliers',
  '/api/inventory/locations',
  '/api/inventory/pack-variants',
  '/api/inventory/items',
  '/api/permissions',
]);

/** Bodies smaller than this are sent as they are: compression would gain almost nothing. */
export const COMPRESS_MIN_BYTES = 1024;

const COMPRESSIBLE_TYPE = /^(application\/(json|[a-z0-9.+-]*\+json)|text\/(?!event-stream))/i;
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

type Payload = unknown;

function bodyBytes(payload: Payload): Buffer | null {
  if (typeof payload === 'string') return Buffer.from(payload, 'utf8');
  if (Buffer.isBuffer(payload)) return payload;
  return null;
}

export function weakEtag(body: Buffer): string {
  return `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 32)}"`;
}

/** RFC 9110 13.1.2: weak comparison against a list of entity tags, or `*`. */
export function ifNoneMatchHits(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const value = Array.isArray(header) ? header.join(',') : header;
  if (value.trim() === '*') return true;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, '');
  const wanted = opaque(etag);
  return value.split(',').some(tag => opaque(tag) === wanted);
}

/** The best encoding the client accepts: brotli first, then gzip; null for none. */
export function chooseEncoding(header: string | string[] | undefined): 'br' | 'gzip' | null {
  if (!header) return null;
  const value = Array.isArray(header) ? header.join(',') : header;
  const accepted = new Map<string, number>();
  for (const part of value.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map(param => param.trim()).find(param => param.startsWith('q='));
    const weight = q ? Number(q.slice(2)) : 1;
    accepted.set(name, Number.isFinite(weight) ? weight : 0);
  }
  const weightOf = (name: string) => accepted.get(name) ?? accepted.get('*') ?? 0;
  if (weightOf('br') > 0) return 'br';
  if (weightOf('gzip') > 0) return 'gzip';
  return null;
}

function appendVary(reply: FastifyReply, field: string) {
  const current = reply.getHeader('vary');
  const list = typeof current === 'string' ? current.split(',').map(value => value.trim()).filter(Boolean) : [];
  if (!list.some(value => value.toLowerCase() === field.toLowerCase())) list.push(field);
  reply.header('vary', list.join(', '));
}

async function conditionalGet(request: FastifyRequest, reply: FastifyReply, payload: Payload): Promise<Payload> {
  if ((request.method !== 'GET' && request.method !== 'HEAD') || reply.statusCode !== 200) return payload;
  if (!ETAG_ROUTES.has(request.routeOptions.url ?? '')) return payload;
  const body = bodyBytes(payload);
  if (!body) return payload;
  const etag = weakEtag(body);
  reply.header('etag', etag);
  reply.header('cache-control', 'private, no-cache');
  if (ifNoneMatchHits(request.headers['if-none-match'], etag)) {
    reply.code(304);
    reply.removeHeader('content-length');
    return '';
  }
  return payload;
}

async function compress(request: FastifyRequest, reply: FastifyReply, payload: Payload): Promise<Payload> {
  const status = reply.statusCode;
  if (request.method === 'HEAD' || status === 204 || status === 304 || status < 200) return payload;
  // Defence in depth: login, refresh and session answers (tokens) are never compressed.
  if (request.url.startsWith('/api/auth/')) return payload;
  if (reply.getHeader('content-encoding')) return payload;
  const type = reply.getHeader('content-type');
  if (typeof type !== 'string' || !COMPRESSIBLE_TYPE.test(type)) return payload;
  // Streams (SSE, files) are never touched: only bodies already in memory.
  const body = bodyBytes(payload);
  if (!body || body.length < COMPRESS_MIN_BYTES) return payload;
  appendVary(reply, 'Accept-Encoding');
  const encoding = chooseEncoding(request.headers['accept-encoding']);
  if (!encoding) return payload;
  const compressed = encoding === 'br'
    // Quality 5: most of brotli's gain at a small fraction of the CPU of the default 11.
    ? await brotliAsync(body, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length,
      },
    })
    : await gzipAsync(body, { level: 6 });
  reply.header('content-encoding', encoding);
  reply.removeHeader('content-length');
  return compressed;
}

/** Registers both hooks; the ETag is computed on the plain body, before compression. */
export function registerHttpPerformanceHooks(app: FastifyInstance): void {
  app.addHook('onSend', conditionalGet);
  app.addHook('onSend', compress);
}
