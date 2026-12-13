import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import { AppError } from '../../errors.js';

/**
 * Health check (ADR-0022 local server; also usable on the later VPS).
 *
 * - `GET /api/health` needs no login and says only `{ status }`:
 *   `ok` (database answers and, where it is switched on, the notification
 *   worker runs with its LISTEN connection), `degraded` (database answers, the
 *   worker or its listener does not) or `down` (database does not answer, 503).
 *   No version, no names, no counts: nothing an outsider could use.
 * - `GET /api/health/details` is for an Owner only (401 without a login, 403
 *   for every other role) and adds the reasons: database latency, worker and
 *   listener state, outbox backlog, open streams, uptime. Never a setting,
 *   connection string, error text or business value.
 */

export interface HealthWorkerState {
  /** NOTIFICATION_WORKER=on for this process. */
  enabled: boolean;
  running: boolean;
  listenerConnected: boolean;
  openStreams: number;
}

export interface HealthOptions {
  pool: Pool;
  /** Read at request time; undefined when the app has no notifications module. */
  worker?: () => HealthWorkerState | undefined;
  /** How long the database check may take before the database counts as down. */
  databaseTimeoutMs?: number;
  /** PUR-1 (pur-1-contract.md 7.4): the bill photo folder (checked again on every details request) and its integrity flag. */
  photos?: () => HealthPhotoStorage | undefined;
  /** PUR-1 (21): uploads in flight now and how many users hold them (counts only, never a user id). */
  photoUploads?: () => { inFlight: number; users: number } | undefined;
}

export interface HealthPhotoStorage {
  check(): Promise<string>;
  readonly integrity: { mismatches: number; last_photo_id: string | null; last_at: string | null };
}

type Status = 'ok' | 'degraded' | 'down';

interface DatabaseCheck { ok: boolean; latencyMs: number }

const startedAt = Date.now();

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function checkDatabase(pool: Pool, timeoutMs: number): Promise<DatabaseCheck> {
  const begin = performance.now();
  try {
    await withTimeout(pool.query('SELECT 1'), timeoutMs);
    return { ok: true, latencyMs: Math.round(performance.now() - begin) };
  } catch {
    return { ok: false, latencyMs: Math.round(performance.now() - begin) };
  }
}

function workerOk(worker: HealthWorkerState | undefined): boolean {
  if (!worker) return true;
  if (!worker.listenerConnected) return false;
  return !worker.enabled || worker.running;
}

function overall(database: DatabaseCheck, worker: HealthWorkerState | undefined): Status {
  if (!database.ok) return 'down';
  return workerOk(worker) ? 'ok' : 'degraded';
}

/**
 * POS-4 (pos-4-contract.md 9.4, review MINOR-1): an event never tried and not
 * yet due (a scheduled "rider late" alert) counts only as `scheduled`; the age
 * of the oldest pending event is measured from when it became due
 * (next_attempt_at for a never-tried event, created_at once tried).
 */
interface OutboxBacklog { pending: number; overdue: number; failing: number; scheduled: number; oldest_pending_seconds: number | null }

async function outboxBacklog(pool: Pool, timeoutMs: number): Promise<OutboxBacklog | null> {
  try {
    const result = await withTimeout(pool.query<{
      pending: string; overdue: string; failing: string; scheduled: string; oldest: string | null;
    }>(
      `SELECT count(*) FILTER (WHERE NOT scheduled) AS pending,
              count(*) FILTER (WHERE next_attempt_at < clock_timestamp() - interval '1 minute') AS overdue,
              count(*) FILTER (WHERE attempts > 0) AS failing,
              count(*) FILTER (WHERE scheduled) AS scheduled,
              floor(extract(epoch FROM clock_timestamp()
                - min(CASE WHEN attempts = 0 THEN next_attempt_at ELSE created_at END) FILTER (WHERE NOT scheduled)))::text AS oldest
         FROM (SELECT attempts, next_attempt_at, created_at, (attempts = 0 AND next_attempt_at > clock_timestamp()) AS scheduled
                 FROM outbox_event WHERE processed_at IS NULL) e`,
    ), timeoutMs);
    const row = result.rows[0];
    if (!row) return null;
    return {
      pending: Number(row.pending), overdue: Number(row.overdue), failing: Number(row.failing), scheduled: Number(row.scheduled),
      oldest_pending_seconds: row.oldest === null ? null : Number(row.oldest),
    };
  } catch {
    return null;
  }
}

export function registerHealthRoutes(app: FastifyInstance, options: HealthOptions, authProvider: AuthContextProvider): void {
  const timeoutMs = options.databaseTimeoutMs ?? 3000;

  app.get('/api/health', async (_request, reply) => {
    const database = await checkDatabase(options.pool, timeoutMs);
    const status = overall(database, options.worker?.());
    reply.header('cache-control', 'no-store');
    return reply.code(status === 'down' ? 503 : 200).send({ status });
  });

  app.get('/api/health/details', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    if (context.role !== 'OWNER') throw new AppError(403, 'FORBIDDEN', 'Only an Owner can see the detailed health status');
    const database = await checkDatabase(options.pool, timeoutMs);
    const worker = options.worker?.();
    const status = overall(database, worker);
    const photos = options.photos?.();
    const uploads = options.photoUploads?.();
    reply.header('cache-control', 'no-store');
    return reply.code(200).send({
      ...(photos ? { photo_storage: await photos.check(), photo_integrity: { ...photos.integrity } } : {}),
      ...(uploads ? { photo_uploads: { in_flight: uploads.inFlight, users: uploads.users } } : {}),
      status,
      checked_at: new Date().toISOString(),
      uptime_seconds: Math.floor((Date.now() - startedAt) / 1000),
      runtime: { node: process.version },
      database: { ok: database.ok, latency_ms: database.latencyMs },
      worker: worker
        ? { enabled: worker.enabled, running: worker.running, listener_connected: worker.listenerConnected }
        : null,
      outbox: database.ok && worker ? await outboxBacklog(options.pool, timeoutMs) : null,
      streams: worker ? { open: worker.openStreams } : null,
    });
  });
}
