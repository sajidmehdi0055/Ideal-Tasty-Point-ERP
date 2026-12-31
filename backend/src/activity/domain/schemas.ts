import { z } from 'zod';
import { karachiToday } from '../../platform/text/karachi-date.js';
import { cursorParam, limitParam, searchParam, timestampText } from '../../platform/validation/paging.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { checkRange, instant } from '../../platform/validation/time-range.js';
import { billNoParam } from '../../pos/domain/order-schemas.js';
import { FILTER_KINDS, SECTIONS } from './activity-types.js';

/** Mahir 11.1 (contract 7): the queries. Strict: an unknown key is a 400. The branch is never one of them. */
export const ACTIVITY_DEFAULT_LIMIT = 50;
export const ACTIVITY_MAX_LIMIT = 100;
/** A search by name reads at most so many days (contract 7); a number the whole range. */
export const NAME_SEARCH_DAYS = 7;
export const DAY_MS = 86_400_000;

const range = { from: instant.optional(), to: instant.optional() };
const people = { kind: z.enum(FILTER_KINDS).optional(), person: idSchema.optional() };
const list = { ...range, ...people, section: z.enum(['important', 'all', ...SECTIONS]).default('important'), search: searchParam.optional() };

export const activityQuerySchema = z.object({
  ...list,
  limit: limitParam.pipe(z.number().max(ACTIVITY_MAX_LIMIT)).default(ACTIVITY_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().superRefine(checkRange);
export type ActivityQuery = z.infer<typeof activityQuerySchema>;
export const activityFiltersSchema = z.object(list).strict().superRefine(checkRange);
export type ActivityFilters = z.infer<typeof activityFiltersSchema>;
export const countsQuerySchema = z.object({ ...range, ...people }).strict().superRefine(checkRange);
export const noQuerySchema = z.object({}).strict();
/** An order or a bill number (contract 8; Mahir 11.3: a bill's with its mark); a number no document can have is simply not found. */
export const orderTrailQuerySchema = z.object({ number: billNoParam }).strict();

/** The range asked for, or today (Karachi, the calendar day). */
export function rangeOf(query: { from?: string | undefined; to?: string | undefined }, now: Date): { from: string; to: string } {
  if (query.from !== undefined && query.to !== undefined) return { from: query.from, to: query.to };
  const start = new Date(`${karachiToday(now)}T00:00:00+05:00`);
  return { from: start.toISOString(), to: new Date(start.getTime() + DAY_MS).toISOString() };
}

/** A typed document number ("1042", "#1042", "PO-215"), or null: then it is a name. */
export function numberSearch(term: string): { prefix: string | null; digits: string } | null {
  const match = /^(?:#|([A-Za-z]{2,4})-)?([0-9]{1,15})$/.exec(term);
  return match ? { prefix: match[1]?.toUpperCase() ?? null, digits: match[2]!.replace(/^0+(?=.)/, '') } : null;
}
