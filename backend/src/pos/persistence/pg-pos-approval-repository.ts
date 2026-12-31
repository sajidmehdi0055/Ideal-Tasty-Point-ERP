import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import type {
  ApprovalRequestsQuery, CancelBody, DebtPaymentBody, DiscountBody, RefundBody, RefundsQuery, WriteoffBody, WriteoffsQuery,
} from '../domain/approval-schemas.js';
import type { Refund, RefundBrief, RefundReceipt } from '../domain/approval-types.js';
import type { Receipt } from '../domain/pay-types.js';
import type { DayReport } from '../domain/report-types.js';
import type { RegistersQuery, ZReportQuery } from '../domain/sales-report.js';
import type { BillsQuery, SaleReportQuery } from '../domain/sales-list.js';
import type { CategoriesQuery, ItemsQuery } from '../domain/item-sales.js';
import type { HoursQuery } from '../domain/hour-sales.js';
import type { TimingQuery } from '../domain/order-times.js';
import type { WaitersQuery } from '../domain/waiter-sales.js';
import { ClosedDayCache } from '../domain/closed-day-cache.js';
import { CLOSED_DAYS_KEPT, type MenuEngineeringQuery } from '../domain/menu-engineering.js';
import type { CancellationsQuery, DiscountsQuery } from '../domain/cancel-discount.js';
import { decideApproval, getApprovalRequest, listApprovalRequests, withdrawApproval } from './approval-store.js';
import { cancelOrder } from './cancel-write.js';
import { findDiscountReplay, giveDiscount, removeDiscount, type DiscountMode } from './discount-write.js';
import { readRefund } from './pos5-sql.js';
import type { RetryKey } from './pos5-common.js';
import { refundBill, refundReceipt } from './refund-write.js';
import { categoriesReport, itemsReport } from './item-sales-store.js';
import { hoursReport } from './hour-sales-store.js';
import { timingReport } from './order-times-store.js';
import { waitersReport } from './waiter-sales-store.js';
import { menuEngineeringReport, type SoldDay } from './menu-engineering-store.js';
import { cancellationsReport } from './cancellations-store.js';
import { discountsReport } from './discounts-store.js';
import { dayReport } from './report-store.js';
import { billsReport, saleReport } from './sales-list-store.js';
import { packReport, registersReport, zReport } from './sales-report-store.js';
import { getDebtPayment, getWriteoff, listWriteoffs, payRiderDebt, riderDebt, writeOffRider } from './rider-writeoff.js';
import { listSpares, wasteSpare } from './spare-write.js';
import { ts } from './sql-time.js';
import { printUnpaidBill } from './unpaid-print.js';

/**
 * PostgreSQL implementation of POS-5 (docs/engineering/pos-5-contract.md 6, 8):
 * one pool, the same as the notifications module (its writes add outbox events
 * and live data changes). Every method is scoped to auth.branchId.
 */
export class PgPosApprovalRepository {
  /** Mahir 8.7: what was sold on each closed day; one repository per process. */
  private readonly soldDays = new ClosedDayCache<SoldDay>(CLOSED_DAYS_KEPT);
  constructor(private readonly pool: Pool) {}

  giveDiscount(orderId: string, body: Omit<DiscountBody, 'approver'>, retry: RetryKey, mode: DiscountMode, auth: AuthContext) {
    return giveDiscount(this.pool, auth, orderId, body, retry, mode);
  }
  /** Mahir 1.8 (B-6): the stored answer of this key and hash, read-only, or null. */
  findDiscountReplay(orderId: string, retry: RetryKey, auth: AuthContext) {
    return findDiscountReplay(this.pool, auth, orderId, retry);
  }
  removeDiscount(id: string, reason: string, auth: AuthContext) { return removeDiscount(this.pool, auth, id, reason); }
  cancel(orderId: string, body: CancelBody, retry: RetryKey, mode: 'DIRECT' | 'REQUEST', auth: AuthContext) {
    return cancelOrder(this.pool, auth, orderId, body, retry, mode);
  }
  refund(billId: string, body: RefundBody, retry: RetryKey, mode: 'DIRECT' | 'REQUEST', auth: AuthContext) {
    return refundBill(this.pool, auth, billId, body, retry, mode);
  }
  async getRefund(id: string, auth: AuthContext): Promise<{ refund: Refund; receipt: RefundReceipt }> {
    const db = readerFor(this.pool);
    const refund = await readRefund(db, auth.branchId, id);
    if (!refund) throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund not found');
    return { refund, receipt: await refundReceipt(db, refund, { duplicate: true }) };
  }
  async listRefunds(query: RefundsQuery, auth: AuthContext): Promise<Page<RefundBrief>> {
    const cursor = query.cursor ?? null;
    const rows = (await readerFor(this.pool).query<RefundBrief & { sort_text: string }>({
      name: 'pos5-refunds-list',
      text: `SELECT r.created_at::text AS sort_text, r.id, r.refund_number::int AS refund_number, r.amount::text AS amount, r.tax_amount::text AS tax_amount,
                    r.reason, ru.display_name AS refunded_by_name, au.display_name AS approved_by_name, ${ts('r.created_at')} AS created_at,
                    to_char(d.business_date, 'YYYY-MM-DD') AS business_date
             FROM pos_refund r JOIN app_user ru ON ru.id = r.refunded_by LEFT JOIN app_user au ON au.id = r.approved_by
             JOIN pos_business_day d ON d.id = r.business_day_id
             WHERE r.branch_id = $1 AND ($2::uuid IS NULL OR r.business_day_id = $2)
               AND ($3::timestamptz IS NULL OR (r.created_at, r.id) < ($3::timestamptz, $4::uuid))
             ORDER BY r.created_at DESC, r.id DESC LIMIT $5`,
      values: [auth.branchId, query.day_id ?? null, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
    })).rows;
    return toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _s, ...row }) => { void _s; return row; });
  }
  listRequests(query: ApprovalRequestsQuery, auth: AuthContext) { return listApprovalRequests(this.pool, auth, query); }
  getRequest(id: string, auth: AuthContext) { return getApprovalRequest(this.pool, auth, id); }
  decide(id: string, decision: 'APPROVE' | 'REJECT' | 'MARK_STALE', note: string | null, auth: AuthContext) { return decideApproval(this.pool, auth, id, decision, note); }
  withdraw(id: string, auth: AuthContext) { return withdrawApproval(this.pool, auth, id); }
  writeOff(riderId: string, body: WriteoffBody, retry: RetryKey, auth: AuthContext) { return writeOffRider(this.pool, auth, riderId, body, retry); }
  listWriteoffs(query: WriteoffsQuery, auth: AuthContext) { return listWriteoffs(this.pool, auth, query); }
  getWriteoff(id: string, auth: AuthContext) { return getWriteoff(this.pool, auth, id); }
  payDebt(riderId: string, body: DebtPaymentBody, retry: RetryKey, auth: AuthContext) { return payRiderDebt(this.pool, auth, riderId, body, retry); }
  riderDebt(riderId: string, auth: AuthContext) { return riderDebt(this.pool, auth, riderId); }
  getDebtPayment(id: string, auth: AuthContext) { return getDebtPayment(this.pool, auth, id); }
  wasteSpare(id: string, reason: string, auth: AuthContext) { return wasteSpare(this.pool, auth, id, reason); }
  listSpares(query: { day_id?: string | undefined; status?: string | undefined }, auth: AuthContext) { return listSpares(this.pool, auth, query); }
  printUnpaid(orderId: string, auth: AuthContext): Promise<{ receipt: Receipt }> { return printUnpaidBill(this.pool, auth, orderId); }
  dayReport(dayId: string | undefined, auth: AuthContext): Promise<DayReport> { return dayReport(this.pool, auth, dayId); }
  /* Mahir 8.1: the sales reports. */
  zReport(query: ZReportQuery, auth: AuthContext) { return zReport(this.pool, auth, query); }
  registersReport(query: RegistersQuery, auth: AuthContext) { return registersReport(this.pool, auth, query); }
  packReport(date: string | undefined, auth: AuthContext) { return packReport(this.pool, auth, date); }
  /* Mahir 8.2: the Sale report and Bill wise. */
  saleReport(query: SaleReportQuery, auth: AuthContext) { return saleReport(this.pool, auth, query); }
  billsReport(query: BillsQuery, auth: AuthContext, limit?: number) { return billsReport(this.pool, auth, query, limit); }

  /* Mahir 8.3: Item sale, Category and department. */
  itemsReport(query: ItemsQuery, auth: AuthContext) { return itemsReport(this.pool, auth, query); }
  categoriesReport(query: CategoriesQuery, auth: AuthContext) { return categoriesReport(this.pool, auth, query); }

  /* Mahir 8.4: the sale by hour. */
  hoursReport(query: HoursQuery, auth: AuthContext) { return hoursReport(this.pool, auth, query); }

  /* Mahir 8.5: kitchen and delivery time (`limit` null = the whole list), waiters. */
  timingReport(query: TimingQuery, auth: AuthContext, limit?: number | null) { return timingReport(this.pool, auth, query, limit); }
  waitersReport(query: WaitersQuery, auth: AuthContext) { return waitersReport(this.pool, auth, query); }

  /* Mahir 8.6: cancellations and discounts (`limit` null = the whole list). */
  cancellationsReport(query: CancellationsQuery, auth: AuthContext, limit?: number | null) { return cancellationsReport(this.pool, auth, query, limit); }
  discountsReport(query: DiscountsQuery, auth: AuthContext, limit?: number | null) { return discountsReport(this.pool, auth, query, limit); }

  /* Mahir 8.7: menu engineering. */
  menuEngineeringReport(query: MenuEngineeringQuery, auth: AuthContext) { return menuEngineeringReport(this.pool, auth, query, this.soldDays); }
}

export type PosApprovalRepository = PgPosApprovalRepository;
