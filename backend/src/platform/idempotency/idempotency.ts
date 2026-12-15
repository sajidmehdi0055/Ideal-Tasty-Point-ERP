import { createHash } from 'node:crypto';
import { AppError } from '../../errors.js';

/**
 * Idempotency-Key handling shared by the write routes (moved unchanged from
 * pos/domain/order-schemas.ts; pos-2-contract.md 6.1). Inventory (recipes,
 * production) uses the same rules.
 */

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** The Idempotency-Key header: 400 IDEMPOTENCY_KEY_REQUIRED / INVALID_IDEMPOTENCY_KEY. */
export function idempotencyKeyOf(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined || value === '') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with this request');
  if (!IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key: 1 … 128 letters, digits, "_" or "-"');
  }
  return value;
}

/** JSON with object keys sorted at every level (arrays keep their order). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** request_hash (6.1): SHA-256 hex of the canonical JSON of { route, body }. */
export function requestHash(route: string, body: unknown): string {
  return createHash('sha256').update(canonicalJson({ route, body })).digest('hex');
}

export const IDEMPOTENCY_CONFLICT_MESSAGE = 'This Idempotency-Key was already used for another request';

/**
 * A stored request found under the same Idempotency-Key must have the same
 * request_hash; another body -> 409 IDEMPOTENCY_CONFLICT (with the route's
 * message when it has its own).
 */
export function assertSameRequest(storedHash: string, hash: string, message: string = IDEMPOTENCY_CONFLICT_MESSAGE): void {
  if (storedHash !== hash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', message);
}
