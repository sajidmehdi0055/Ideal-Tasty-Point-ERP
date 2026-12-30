import { z } from 'zod';

/** CRM-2 (docs/engineering/crm-2-customer-lists-contract.md 2, 4): the automatic lists of customers and their limits (PKQ-343). */
export const CUSTOMER_LISTS = ['NEW', 'REGULAR', 'NOT_SEEN', 'LOST', 'TOP', 'CREDIT', 'COMPLAINT'] as const;
export type CustomerListCode = (typeof CUSTOMER_LISTS)[number];

const whole = (min: number, max: number) => z.number().int().min(min).max(max);
/** The ranges of the columns (migration 202612310740); `crm_lost_days` is also above `crm_not_seen_days` (checked with the saved values). */
const limits = {
  crm_new_days: whole(1, 365),
  crm_regular_days: whole(1, 365),
  crm_regular_orders: whole(1, 999),
  crm_not_seen_days: whole(1, 364),
  crm_lost_days: whole(2, 365),
  crm_top_days: whole(1, 365),
  crm_top_count: whole(1, 500),
  crm_complaint_days: whole(1, 365),
};
export type CustomerListLimits = { [key in keyof typeof limits]: number };
export const LIMIT_KEYS = Object.keys(limits) as (keyof CustomerListLimits)[];
export const customerListLimitsPatchSchema = z.object(limits).partial().strict()
  .refine(value => Object.values(value).some(field => field !== undefined), 'At least one limit is required');
export type CustomerListLimitsPatch = z.infer<typeof customerListLimitsPatchSchema>;

/** A branch without a setting row; the start values of the columns. */
export const CUSTOMER_LIST_LIMITS_AT_START: CustomerListLimits = {
  crm_new_days: 30, crm_regular_days: 30, crm_regular_orders: 4, crm_not_seen_days: 30, crm_lost_days: 60, crm_top_days: 90, crm_top_count: 50,
  crm_complaint_days: 90,
};

/** `counts.COMPLAINT` is null without complaint.view. */
export interface CustomerListsOverview {
  limits: CustomerListLimits;
  counts: Record<Exclude<CustomerListCode, 'COMPLAINT'>, number> & { COMPLAINT: number | null };
}
