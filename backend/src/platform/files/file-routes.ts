import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { AuthContext, AuthContextProvider } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { FileStorage } from './file-storage.js';
import { sha256 } from './file-store.js';
import { UPLOAD_FILE_TYPES, type UploadFileType } from './file-types.js';
import { ImageInvalid, sniffImageType, stripImage } from './image-meta.js';
import { isPdf, PDF_TYPE, startsLikePdf } from './pdf-check.js';
import type { InFlightSlots, UploadLimits, UploadTicket } from './upload-limits.js';

/**
 * The upload and download routes of a document's files (bill photos), moved unchanged from
 * inventory/api/purchase-bill-routes.ts (Mahir 4.2, docs/engineering/mahir-4.2-purchase-bill-contract.md 5.4, 5.5) so
 * that Accounts (Mahir 10.1, voucher photo) uses the same code, store and limits. The file is the raw request body (no
 * multipart dependency); the plugin removes every inherited content-type parser and adds only the four file types, and
 * has its own error handler in the application's `{ error, message }` shape. Upload: login, permission, key, storage
 * and the limits are checked before the body is read; an absolute body deadline frees the slot of a trickling client.
 */
export interface FileRouteOptions {
  storage: FileStorage;
  limits: UploadLimits;
  /** Files read and sent at once, server-wide and per user. */
  serving: InFlightSlots;
  maxBytes: number;
  bodyDeadlineMs: number;
  serveDeadlineMs: number;
  minFreeBytes: number;
}

/** The bytes of one upload after the route's checks (type sniffed, image metadata stripped). */
export interface FileUpload {
  bytes: Buffer;
  media_type: UploadFileType;
  original_size_bytes: number;
  request_key: string;
}

export interface ServableFile {
  id: string;
  media_type: UploadFileType;
  sha256: string;
  storage_path: string;
}

/** What a module gives for its files: the two paths (`:id` the document, `:fileId` the file) and its own checks and store. */
export interface FileRoutes<F extends ServableFile> {
  uploadPath: string;
  downloadPath: string;
  /** Permission to add (401 / 403), before the body is read. */
  requireAdd(context: unknown): AuthContext;
  /** Permission to see (401 / 403), before a serving slot is taken. */
  requireView(context: unknown): AuthContext;
  /** The Idempotency-Key header (400 when missing or malformed). */
  requestKey(header: unknown): string;
  add(id: string, upload: FileUpload, context: unknown, onOrphan: (storagePath: string, removed: boolean) => void): Promise<{ file: unknown; replay: boolean }>;
  /** The file of the document; throws the module's 404. */
  find(id: string, fileId: string, context: unknown): Promise<F>;
  /** The document's number in the download name (`<number>-<file id start>.<ext>`). */
  documentNumber(file: F): string;
}

const unavailable = () => new AppError(503, 'BILL_FILE_STORAGE_UNAVAILABLE', 'Bill files are not available on this server now. Tell the Owner.');
const typeNotAllowed = () => new AppError(415, 'BILL_FILE_TYPE_NOT_ALLOWED', 'Send a JPEG, PNG or WebP photo, or a PDF');
const invalidFile = () => new AppError(400, 'BILL_FILE_INVALID', 'This file could not be read. Take the photo again or send another PDF.');

interface Slot { ticket: UploadTicket; timer: NodeJS.Timeout | null }

const rateLimited = (reply: FastifyReply, retryAfterSeconds: number) => {
  reply.header('retry-after', String(retryAfterSeconds));
  return new AppError(429, 'BILL_FILE_RATE_LIMITED', 'Too many files at once; try again shortly', { retry_after: retryAfterSeconds });
};

/** The stored bytes of an upload: images checked and stripped of metadata, PDFs checked and kept as sent. */
function checkedBytes(body: Buffer, declared: string): { bytes: Buffer; type: UploadFileType } {
  if (declared === PDF_TYPE) {
    if (!startsLikePdf(body)) throw typeNotAllowed();
    if (!isPdf(body)) throw invalidFile();
    return { bytes: body, type: PDF_TYPE };
  }
  const sniffed = sniffImageType(body);
  if (!sniffed || sniffed !== declared) throw typeNotAllowed();
  try {
    return { bytes: stripImage(body, sniffed).bytes, type: sniffed };
  } catch (error) {
    if (error instanceof ImageInvalid) throw invalidFile();
    throw error;
  }
}

export function registerFileRoutes<F extends ServableFile>(
  app: FastifyInstance, authProvider: AuthContextProvider, files: FileRouteOptions, routes: FileRoutes<F>,
): void {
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
    // Only the four file types are parsed here; no inherited parser (JSON, text) ever runs.
    instance.removeAllContentTypeParsers();
    instance.addContentTypeParser([...UPLOAD_FILE_TYPES], { parseAs: 'buffer', bodyLimit: files.maxBytes }, (_request, body, done) => done(null, body));
    instance.setErrorHandler((error, request, reply) => {
      if (error instanceof AppError) return reply.code(error.status).send({ ...error.details, error: error.code, message: error.message });
      if (error instanceof ZodError) {
        return reply.code(400).send({ error: 'VALIDATION_ERROR', issues: error.issues.map(issue => ({ path: issue.path, message: issue.message })) });
      }
      const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
      if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
        return reply.code(413).send({ error: 'BILL_FILE_TOO_LARGE', message: `The file is larger than ${Math.floor(files.maxBytes / 1_048_576)} MB` });
      }
      if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return reply.code(415).send({ error: 'BILL_FILE_TYPE_NOT_ALLOWED', message: 'Send a JPEG, PNG or WebP photo, or a PDF' });
      if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) {
        return reply.code(error.statusCode).send({ error: 'INVALID_REQUEST' });
      }
      request.log.error({ requestId: request.id, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Bill file operation failed');
      return reply.code(500).send({ error: 'INTERNAL_ERROR', message: 'Operation failed' });
    });

    instance.post<{ Params: { id: string } }>(routes.uploadPath, {
      bodyLimit: files.maxBytes,
      onRequest: async (request, reply: FastifyReply) => {
        const auth = routes.requireAdd(await authProvider(request));
        routes.requestKey(request.headers['idempotency-key']);
        if (files.storage.current !== 'ok') throw unavailable();
        const ticket = files.limits.acquire(auth.userId);
        if ('reason' in ticket) throw rateLimited(reply, ticket.retryAfterSeconds);
        const timer = setTimeout(() => request.raw.destroy(), files.bodyDeadlineMs);
        timer.unref();
        if (typeof request.raw.setTimeout === 'function') request.raw.setTimeout(files.bodyDeadlineMs, () => request.raw.destroy());
        slots.set(request, { ticket, timer });
        releaseOnClose(request, reply);
      },
      onResponse: async request => release(request),
      onRequestAbort: async request => release(request),
    }, async (request, reply) => {
      const context = await authProvider(request);
      const key = routes.requestKey(request.headers['idempotency-key']);
      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw typeNotAllowed();
      const declared = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const checked = checkedBytes(body, declared);
      const saved = await routes.add(request.params.id, {
        bytes: checked.bytes, media_type: checked.type, original_size_bytes: body.length, request_key: key,
      }, context, (storagePath, removed) => request.log.warn({ storagePath, removed }, 'Bill file written for a row that was not saved'));
      return reply.code(saved.replay ? 200 : 201).send(saved.file);
    });

    instance.get<{ Params: { id: string; fileId: string } }>(routes.downloadPath, {
      // At most `serving` files read and hashed at once (each up to 5 MiB in memory), with an absolute send deadline.
      onRequest: async (request, reply: FastifyReply) => {
        const auth = routes.requireView(await authProvider(request));
        const ticket = files.serving.acquire(auth.userId);
        if ('reason' in ticket) throw rateLimited(reply, ticket.retryAfterSeconds);
        const timer = setTimeout(() => reply.raw.destroy(), files.serveDeadlineMs);
        timer.unref();
        slots.set(request, { ticket, timer });
        releaseOnClose(request, reply);
      },
      onResponse: async request => release(request),
      onRequestAbort: async request => release(request),
    }, async (request, reply) => {
      const context = await authProvider(request);
      if (files.storage.current !== 'ok') throw unavailable();
      const file = await routes.find(request.params.id, request.params.fileId, context);
      const bytes = await files.storage.read(file.storage_path);
      if (!bytes) {
        request.log.warn({ fileId: file.id }, 'BILL_FILE_MISSING');
        throw new AppError(410, 'BILL_FILE_MISSING', 'This file is missing on the server; tell the Owner');
      }
      // Every serve checks the stored file's SHA-256; a changed file is never sent.
      const actual = sha256(bytes);
      if (actual !== file.sha256) {
        files.storage.recordMismatch(file.id);
        request.log.error({ fileId: file.id, storagePath: file.storage_path, expected: file.sha256, actual }, 'BILL_FILE_INTEGRITY');
        throw new AppError(500, 'BILL_FILE_INTEGRITY', 'This file was changed on the server; tell the Owner');
      }
      const ext = file.storage_path.slice(file.storage_path.lastIndexOf('.') + 1);
      const name = `${routes.documentNumber(file)}-${file.id.slice(0, 8)}.${ext}`.replace(/[^A-Za-z0-9._-]/g, '_');
      return reply
        .header('content-type', file.media_type)
        .header('content-length', String(bytes.length))
        .header('x-content-type-options', 'nosniff')
        .header('content-disposition', `${file.media_type === PDF_TYPE ? 'attachment' : 'inline'}; filename="${name}"`)
        .header('cache-control', 'private, no-store')
        .header('content-security-policy', "default-src 'none'; sandbox")
        .header('cross-origin-resource-policy', 'same-origin')
        .send(bytes);
    });
  });
}
