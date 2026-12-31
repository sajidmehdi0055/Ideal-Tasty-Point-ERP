import { z } from 'zod';
import { cursorParam, dateParam, limitParam, PAGE_DEFAULT_LIMIT, timestampText } from '../../inventory/domain/paging.js';
import type { CustomerListLimits } from './customer-lists.js';
import type { ComplaintCategory } from './feedback-schemas.js';
import { FOLLOW_UP_KINDS, type FollowUpAnswer } from './follow-up-calls.js';
import { ORDER_TYPES, type Money } from './order-types.js';
import type { CustomerLevelRef } from './pay-types.js';

/** CRM-5, the CRM reports (docs/engineering/crm-5-reports-contract.md 2, 3). */
export const REPORT_MAX_DAYS = 366;
export const TOP_CUSTOMERS = 100;
export const REPEATED_MAX = 50;
export const ORDER_WITHIN_DAYS = 7;

/** R-2: calendar days in Asia/Karachi, both of them. */
const range = { from: dateParam, to: dateParam };
type Range = { from: string; to: string };
const inOrder = (value: Range) => value.from <= value.to;
const notTooLong = (value: Range) => Date.parse(value.to) - Date.parse(value.from) < REPORT_MAX_DAYS * 86_400_000;
const ORDER_MESSAGE = { message: 'from cannot be after to', path: ['from'] };
const LONG_MESSAGE = { message: `At most ${REPORT_MAX_DAYS} days`, path: ['to'] };

export const crmRangeSchema = z.object(range).strict().refine(inOrder, ORDER_MESSAGE).refine(notTooLong, LONG_MESSAGE);
export type CrmRange = z.infer<typeof crmRangeSchema>;
export const crmTopSchema = z.object({ ...range, order_type: z.enum(ORDER_TYPES).optional(), sort: z.enum(['spend', 'orders']).default('spend') }).strict()
  .refine(inOrder, ORDER_MESSAGE).refine(notTooLong, LONG_MESSAGE);
export type CrmTopQuery = z.infer<typeof crmTopSchema>;
export const crmCallsSchema = z.object({ ...range, kind: z.enum(FOLLOW_UP_KINDS).optional() }).strict().refine(inOrder, ORDER_MESSAGE).refine(notTooLong, LONG_MESSAGE);
export type CrmCallsQuery = z.infer<typeof crmCallsSchema>;
export const MONTH_GROUPS = ['NEW', 'RETURNED', 'LOST'] as const;
export type MonthGroup = (typeof MONTH_GROUPS)[number];
export const crmMonthCustomersSchema = z.object({
  month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/, 'month is YYYY-MM'), group: z.enum(MONTH_GROUPS),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT), cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type CrmMonthCustomersQuery = z.infer<typeof crmMonthCustomersSchema>;

/** `running`: the month is not over. */
export interface CrmMonth { month: string; new: number; returned: number; total: number; lost: number; running: boolean }
export interface ReturningReport { lost_days: number; months: CrmMonth[] }

export interface CrmCustomer {
  id: string; name: string; phone: string; active: boolean; blacklisted: boolean; level: CustomerLevelRef | null; order_count: number; last_order_at: string | null;
}
export interface CrmMonthCustomer extends CrmCustomer { follow_up: { open: boolean; no_contact: boolean } }
/** `spend` and `average` only for who may see Rs. */
export interface CrmTopRow extends CrmCustomer { spend?: Money; average?: Money | null }
export interface TopReport { rows: CrmTopRow[] }

export interface CallsReport {
  answers: { answer: FollowUpAnswer; count: number; ordered: number }[];
  people: { id: string; name: string; count: number; talked: number; no_answer: number; ordered: number }[];
  total: { count: number; talked: number; no_answer: number; ordered: number };
}

/** `minutes`: the average from coming to being solved; null while none is solved. */
export interface ComplaintFigures { count: number; solved: number; open: number; minutes: number | null }
/** `average`: one decimal, as text; null without a review. */
export interface Stars { average: string | null; count: number }
export interface FeedbackReport {
  complaints: {
    categories: ({ category: ComplaintCategory } & ComplaintFigures)[]; total: ComplaintFigures;
    repeated: { id: string; name: string; phone: string; count: number; last_at: string }[];
  } | null;
  reviews: { food: Stars; delivery: Stars; staff: Stars } | null;
}

export interface ListCounts { new: number; regular: number; not_seen: number; lost: number }
/** `day`: the Sunday at whose end they were counted. */
export interface CrmWeek extends ListCounts { day: string; change: ListCounts }
export interface ListsReport { limits: Pick<CustomerListLimits, 'crm_new_days' | 'crm_regular_days' | 'crm_regular_orders' | 'crm_not_seen_days' | 'crm_lost_days'>; weeks: CrmWeek[] }
