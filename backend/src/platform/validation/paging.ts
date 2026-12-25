import { z } from 'zod';
import { isValidCalendarDate } from './calendar-date.js';

/**
 * Moved unchanged from inventory/domain/paging.ts (Mahir 10.1 Security review MINOR-2; Inventory re-exports it).
 * Server paging for list endpoints (ADR-0021 D-01.2, performance audit 2026-12
 * slice A). The body stays a plain JSON array; when more rows follow, the
 * response carries `X-Next-Cursor: <opaque>` (send it back as `?cursor=`) and
 * `X-Result-Truncated: true` (the INV-ITEM-LIST-001 header). Keyset paging,
 * never OFFSET: a page is found through an index and stays correct while new
 * rows are added at the top.
 */
export const PAGE_DEFAULT_LIMIT = 100;
export const PAGE_MAX_LIMIT = 500;
export const NEXT_CURSOR_HEADER = 'x-next-cursor';
export const RESULT_TRUNCATED_HEADER = 'x-result-truncated';
export const SEARCH_MAX_LENGTH = 100;
const CURSOR_MAX_LENGTH = 512;

export interface Page<T> {
  rows: T[];
  /** Opaque cursor of the next page, or null on the last page. */
  next_cursor: string | null;
}

/** `limit` as a query-string integer 1–500 (a repeated parameter is an array and fails, as for items). */
export const limitParam = z.string().regex(/^[0-9]+$/, 'limit must be a positive integer').transform(Number)
  .pipe(z.number().int().min(1).max(PAGE_MAX_LIMIT));

/** Trimmed text search; blank means no filter. `%`, `_` and `\` are matched literally (see likePattern). */
export const searchParam = z.string().trim().max(SEARCH_MAX_LENGTH)
  .refine(value => !value.includes('\u0000'), 'NUL characters are invalid')
  .transform(value => (value === '' ? undefined : value));

/** Plain calendar date `YYYY-MM-DD` (a business date, Asia/Karachi). */
export const dateParam = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a plain calendar date string, e.g. "2026-12-09"')
  .refine(isValidCalendarDate, 'must be a valid calendar date');

/** Comma-separated list of allowed values, e.g. `?movement_type=RECEIPT,ADJUSTMENT`. */
export function enumListParam<T extends readonly [string, ...string[]]>(values: T) {
  return z.string().transform(value => value.split(',').map(part => part.trim()))
    .pipe(z.array(z.enum(values)).min(1).max(values.length));
}

export function encodeCursor(values: readonly (string | number)[]): string {
  return Buffer.from(JSON.stringify(values), 'utf8').toString('base64url');
}

/** True when a decoded cursor value holds a NUL character in any string (PostgreSQL text cannot carry one). */
function holdsNul(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  if (Array.isArray(value)) return value.some(holdsNul);
  if (typeof value === 'object' && value !== null) return Object.entries(value).some(([key, entry]) => key.includes('\u0000') || holdsNul(entry));
  return false;
}

/**
 * A cursor parameter that decodes to the given tuple shape. Anything that is
 * not a cursor this server wrote fails validation (400 VALIDATION_ERROR),
 * also a forged one with a NUL character in any of its strings (POS-3
 * security review MINOR-1: PostgreSQL refuses NUL in text, which was a 500).
 */
export function cursorParam<T extends z.ZodType>(shape: T) {
  return z.string().max(CURSOR_MAX_LENGTH).transform((value, ctx): z.infer<T> => {
    let decoded: unknown;
    try {
      if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('not base64url');
      decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
      if (holdsNul(decoded)) throw new Error('NUL in cursor');
    } catch {
      ctx.addIssue({ code: 'custom', message: 'cursor is not valid; use the X-Next-Cursor value of the previous page' });
      return z.NEVER;
    }
    const parsed = shape.safeParse(decoded);
    if (!parsed.success) {
      ctx.addIssue({ code: 'custom', message: 'cursor is not valid; use the X-Next-Cursor value of the previous page' });
      return z.NEVER;
    }
    return parsed.data as z.infer<T>;
  });
}

/** A PostgreSQL timestamptz as text, as written into cursors (keeps microseconds). */
const TIMESTAMP_TEXT = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?[+-](\d{2})(:\d{2})?$/;
export const timestampText = z.string().max(64).refine(value => {
  // Exactly PostgreSQL's timestamptz text ("2026-12-09 10:00:00.123456+00"), and a real
  // date and time, so a forged cursor never reaches the database as an invalid cast (400, not 500).
  const match = TIMESTAMP_TEXT.exec(value);
  if (!match) return false;
  return isValidCalendarDate(match[1]!) && Number(match[2]) < 24 && Number(match[3]) < 60 && Number(match[4]) < 60
    && Number(match[6]) < 16;
}, 'invalid timestamp');

/** A PostgreSQL bigint as decimal text (0 … 9223372036854775807). */
export const bigintText = z.string().refine(value => /^[0-9]{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n, 'must be a bigint (0 … 9223372036854775807)');

/** ILIKE pattern for a literal substring match. */
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, character => `\\${character}`)}%`;
}

/** Splits `limit + 1` fetched rows into a page and the next cursor. */
export function toPage<R, T>(rows: R[], limit: number, cursorOf: (row: R) => readonly (string | number)[], map: (row: R) => T): Page<T> {
  const more = rows.length > limit;
  const kept = more ? rows.slice(0, limit) : rows;
  const last = kept.at(-1);
  return { rows: kept.map(map), next_cursor: more && last !== undefined ? encodeCursor(cursorOf(last)) : null };
}

/** Drops the `created_at_text` column a query selects only to build cursors. */
export function withoutCursorText<T extends { created_at_text: string }>(row: T): Omit<T, 'created_at_text'> {
  const copy: Partial<T> = { ...row };
  delete copy.created_at_text;
  return copy as Omit<T, 'created_at_text'>;
}
