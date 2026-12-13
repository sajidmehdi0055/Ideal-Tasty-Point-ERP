import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { ZodError } from 'zod';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated, requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { InFlightSlots, UploadLimits, UploadTicket } from '../application/upload-limits.js';
import { ImageInvalid, sniffImageType, stripImage, type ImageType } from '../domain/image-meta.js';
import { idSchema, requestKey } from '../domain/schemas.js';
import { photoForCaller, sha256, storePhoto, type PhotoCaps } from '../persistence/photo-store.js';
import type { PhotoStorage } from '../persistence/photo-storage.js';

/**
 * Bill photo routes (pur-1-contract.md 7.1, 7.3, 7.5, 8.6, 8.7), in their own
 * plugin: the image is the raw request body (no new dependency). The plugin
 * removes every inherited content-type parser and adds only the image one
 * (review MINOR-2), and has its own error handler in the application's
 * `{ error, message }` shape.
 */
export const IMAGE_TYPES: readonly ImageType[] = ['image/jpeg', 'image/png', 'image/webp'];

export interface PhotoRouteOptions {
  pool: Pool;
  storage: PhotoStorage;
  limits: UploadLimits;
  /** Serving cap (21, Security MINOR-1): photos sent at once, server-wide and per user. */
  serving: InFlightSlots;
  maxBytes: number;
  bodyDeadlineMs: number;
  /** Absolute send deadline of one GET (21, re-check MINOR-NEW-1); 60 000 by default. */
  serveDeadlineMs: number;
  caps: PhotoCaps;
}

const unavailable = () => new AppError(503, 'PHOTO_STORAGE_UNAVAILABLE', 'Bill photos are not available on this server now. Tell the Owner.');
const typeNotAllowed = () => new AppError(415, 'PHOTO_TYPE_NOT_ALLOWED', 'Send a JPEG, PNG or WebP photo');
const notFound = () => new AppError(404, 'PHOTO_NOT_FOUND', 'Photo not found');

interface Slot { ticket: UploadTicket; timer: NodeJS.Timeout | null }

const rateLimited = (reply: FastifyReply, retryAfterSeconds: number) => {
  reply.header('retry-after', String(retryAfterSeconds));
  return new AppError(429, 'PHOTO_RATE_LIMITED', 'Too many photos at once; trying again', { retry_after: retryAfterSeconds });
};

export function registerPhotoRoutes(app: FastifyInstance, options: PhotoRouteOptions, authProvider: AuthContextProvider): void {
  const slots = new WeakMap<FastifyRequest, Slot>();
  const release = (request: FastifyRequest) => {
    const slot = slots.get(request);
    if (!slot) return;
    slots.delete(request);
    if (slot.timer) clearTimeout(slot.timer);
    slot.ticket.release();
  };
  /** Frees the slot when the reply closes, or at once when the connection closed while the hook awaited the login. */
  const releaseOnClose = (request: FastifyRequest, reply: FastifyReply) => {
    reply.raw.once('close', () => release(request));
    if (reply.raw.closed || request.raw.socket?.destroyed) release(request);
  };

  void app.register(async instance => {
    // (1) no inherited parser (JSON, text) ever runs here; only the image types.
    instance.removeAllContentTypeParsers();
    instance.addContentTypeParser([...IMAGE_TYPES], { parseAs: 'buffer', bodyLimit: options.maxBytes }, (_request, body, done) => done(null, body));
    // (3) own error handler, same shape as the global one.
    instance.setErrorHandler((error, request, reply) => {
      if (error instanceof AppError) return reply.code(error.status).send({ ...error.details, error: error.code, message: error.message });
      if (error instanceof ZodError) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', issues: error.issues.map(issue => ({ path: issue.path, message: issue.message })) });
      }
      const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
      if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') return reply.code(413).send({ error: 'PHOTO_TOO_LARGE', message: 'The photo is larger than 5 MB' });
      if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return reply.code(415).send({ error: 'PHOTO_TYPE_NOT_ALLOWED', message: 'Send a JPEG, PNG or WebP photo' });
      if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
        return reply.code(error.statusCode).send({ error: 'INVALID_REQUEST' });
      }
      request.log.error({ requestId: request.id, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Photo operation failed');
      return reply.code(500).send({ error: 'INTERNAL_ERROR', message: 'Operation failed' });
    });

    instance.post('/api/purchaser/photos', {
      bodyLimit: options.maxBytes,
      // 7.3 step 1, before the body is read: login, permission, key, storage, then the limits.
      onRequest: async (request, reply: FastifyReply) => {
        const auth = requirePermission(await authProvider(request), 'purchaser.purchase.record');
        requestKey(request.headers['idempotency-key']);
        if (options.storage.current !== 'ok') throw unavailable();
        const ticket = options.limits.acquire(auth.userId);
        if ('reason' in ticket) throw rateLimited(reply, ticket.retryAfterSeconds);
        // N-1: an absolute body deadline (an idle timeout alone lets a trickling client keep its slot).
        const timer = setTimeout(() => request.raw.destroy(), options.bodyDeadlineMs);
        timer.unref();
        // (Also the idle timeout; an injected test request has no socket to time out.)
        if (typeof request.raw.setTimeout === 'function') request.raw.setTimeout(options.bodyDeadlineMs, () => request.raw.destroy());
        slots.set(request, { ticket, timer });
        // 21, build review MAJOR-1: a client that sent the whole body and then dropped the connection gets no
        // onResponse (the reply never finishes) and no onRequestAbort (the request was complete); the reply's
        // 'close' always fires, so the slot is freed there too (release is idempotent).
        releaseOnClose(request, reply);
      },
      onResponse: async request => release(request),
      onRequestAbort: async request => release(request),
    }, async (request, reply) => {
      const auth = requirePermission(await authProvider(request), 'purchaser.purchase.record');
      const key = requestKey(request.headers['idempotency-key']);
      // (2) anything that is not a Buffer (no body, a type that slipped through): 415.
      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw typeNotAllowed();
      const declared = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const sniffed = sniffImageType(body);
      if (!sniffed || sniffed !== declared) throw typeNotAllowed();
      let image;
      try {
        image = stripImage(body, sniffed);
      } catch (error) {
        if (error instanceof ImageInvalid) throw new AppError(400, 'PHOTO_INVALID', 'This photo could not be read. Take it again with the camera.');
        throw error;
      }
      const result = await storePhoto(options.pool, options.storage, auth, key, body.length, sniffed, image, options.caps,
        (storagePath, removed) => request.log.warn({ storagePath, removed }, 'Bill photo file written for a row that was not saved'));
      request.log.debug({ photoId: result.photo.id, counters: image.counters }, 'Bill photo metadata stripped');
      return reply.code(result.replay ? 200 : 201).send({ photo: result.photo });
    });

    instance.get<{ Params: { id: string } }>('/api/purchaser/photos/:id', {
      // 21, Security MINOR-1: at most `serving` photos read and hashed at once (each up to 5 MiB in memory).
      onRequest: async (request, reply: FastifyReply) => {
        const auth = requireAuthenticated(await authProvider(request));
        const ticket = options.serving.acquire(auth.userId);
        if ('reason' in ticket) throw rateLimited(reply, ticket.retryAfterSeconds);
        // 21, re-check MINOR-NEW-1: an absolute send deadline. A client that never reads the bytes keeps the
        // reply from finishing (no onResponse); when the deadline passes the connection is destroyed and the
        // reply's 'close' frees the slot (release is idempotent and clears this timer when the reply ends first).
        const timer = setTimeout(() => reply.raw.destroy(), options.serveDeadlineMs);
        timer.unref();
        slots.set(request, { ticket, timer });
        releaseOnClose(request, reply);
      },
      onResponse: async request => release(request),
      onRequestAbort: async request => release(request),
    }, async (request, reply) => {
      const auth = requireAuthenticated(await authProvider(request));
      if (options.storage.current !== 'ok') throw unavailable();
      const parsed = idSchema.safeParse(request.params.id);
      if (!parsed.success) throw notFound();
      const photo = await photoForCaller(options.pool, auth, parsed.data);
      if (!photo) throw notFound();
      const bytes = await options.storage.read(photo.storage_path);
      if (!bytes) {
        request.log.warn({ photoId: photo.id }, 'PHOTO_FILE_MISSING');
        throw new AppError(410, 'PHOTO_FILE_MISSING', 'Photo missing on the server');
      }
      // N-4: the SHA-256 of the stored file is checked on every serve; never sent when it differs.
      const actual = sha256(bytes);
      if (actual !== photo.sha256) {
        options.storage.recordMismatch(photo.id);
        request.log.error({ photoId: photo.id, storagePath: photo.storage_path, expected: photo.sha256, actual }, 'PHOTO_INTEGRITY');
        throw new AppError(500, 'PHOTO_INTEGRITY', 'This photo was changed on the server; tell the Owner');
      }
      const ext = photo.storage_path.slice(photo.storage_path.lastIndexOf('.') + 1);
      const name = `${photo.purchase_number ?? 'photo'}-${photo.current_position ?? 'x'}.${ext}`.replace(/[^A-Za-z0-9._-]/g, '_');
      return reply
        .header('content-type', photo.media_type)
        .header('content-length', String(bytes.length))
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', `inline; filename="${name}"`)
        .header('cache-control', 'no-store')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('cross-origin-resource-policy', 'same-origin')
        .send(bytes);
    });
  });
}
