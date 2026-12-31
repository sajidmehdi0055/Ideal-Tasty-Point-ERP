import { z } from 'zod';
import { cursorParam, dateParam, limitParam, PAGE_DEFAULT_LIMIT } from '../../inventory/domain/paging.js';
import type { FollowUpAnswer } from './follow-up-calls.js';
import type { CustomerLevelRef } from './pay-types.js';

/** CRM-4, special days (docs/engineering/crm-4-special-days-contract.md 2, 4). */
export const specialDaysQuerySchema = z.object({
  /** Today counts: 7 = today and the 6 days after (R-6). */
  days: z.enum(['7', '30']).default('7').transform(Number),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([dateParam, z.string().max(200), z.uuid(), z.number().int().min(0).max(2)])).optional(),
}).strict();
export type SpecialDaysQuery = z.infer<typeof specialDaysQuerySchema>;

/** One customer on one of his days. */
export interface SpecialDayRow {
  date: string; in_days: number; what: 'BIRTHDAY' | 'NAMED'; name: string | null; age: number | null;
  customer: { id: string; name: string; phone: string; blacklisted: boolean; level: CustomerLevelRef | null; last_order_at: string | null };
  open_call: boolean;
  /** The answer that closed a call made for exactly this day; a wrong number only when there is no other (R-13). */
  answered: { at: string; answer: FollowUpAnswer } | null;
}
