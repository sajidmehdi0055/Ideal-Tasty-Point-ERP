import type { ComplaintCategory } from '../feedback/types';
import type { CustomerLevelLabel, CustomerListLimits, FollowUpAnswer, FollowUpKind, Money, OrderType } from '../types';

/** CRM-5, the answers of `/api/pos/crm-reports` (docs/engineering/crm-5-reports-contract.md 3). */
export interface CrmRange { from: string; to: string }
export type MonthGroup = 'NEW' | 'RETURNED' | 'LOST';
export interface CrmMonth { month: string; new: number; returned: number; total: number; lost: number; running: boolean }
export interface ReturningReport { lost_days: number; months: CrmMonth[] }
export interface CrmCustomer {
  id: string; name: string; phone: string; active: boolean; blacklisted: boolean; level: CustomerLevelLabel | null; order_count: number; last_order_at: string | null;
}
export interface CrmMonthCustomer extends CrmCustomer { follow_up: { open: boolean; no_contact: boolean } }
export interface CrmTopQuery extends CrmRange { order_type?: OrderType | undefined; sort: 'spend' | 'orders' }
export interface CrmTopRow extends CrmCustomer { spend?: Money; average?: Money | null }
export interface TopReport { rows: CrmTopRow[] }
export interface CrmCallsQuery extends CrmRange { kind?: FollowUpKind | undefined }
export interface CallsReport {
  answers: { answer: FollowUpAnswer; count: number; ordered: number }[];
  people: { id: string; name: string; count: number; talked: number; no_answer: number; ordered: number }[];
  total: { count: number; talked: number; no_answer: number; ordered: number };
}
export interface ComplaintFigures { count: number; solved: number; open: number; minutes: number | null }
export interface Stars { average: string | null; count: number }
export interface FeedbackReport {
  complaints: {
    categories: ({ category: ComplaintCategory } & ComplaintFigures)[]; total: ComplaintFigures;
    repeated: { id: string; name: string; phone: string; count: number; last_at: string }[];
  } | null;
  reviews: { food: Stars; delivery: Stars; staff: Stars } | null;
}
export interface ListCounts { new: number; regular: number; not_seen: number; lost: number }
export interface CrmWeek extends ListCounts { day: string; change: ListCounts }
export interface ListsReport {
  limits: Pick<CustomerListLimits, 'crm_new_days' | 'crm_regular_days' | 'crm_regular_orders' | 'crm_not_seen_days' | 'crm_lost_days'>; weeks: CrmWeek[];
}
