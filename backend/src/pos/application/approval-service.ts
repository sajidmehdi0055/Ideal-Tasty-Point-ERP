import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Page } from '../../inventory/domain/paging.js';
import {
  approvalDecisionSchema, approvalRequestsQuerySchema, cancelSchema, debtPaymentSchema, discountSchema, refundSchema, refundsQuerySchema,
  removeDiscountSchema, REPORT_SECTIONS, reportCsvQuerySchema, reportQuerySchema, sparesQuerySchema, wasteSpareSchema, withoutApproverPassword,
  writeoffSchema, writeoffsQuerySchema, type ReportSection,
} from '../domain/approval-schemas.js';
import { approverNotNeeded, checkCounterApprover, type CounterApproval } from './approver-port.js';
import { APPROVE_CODE, REQUEST_CODE } from '../domain/approval-types.js';
import type { ApprovalRequest, Refund, RefundBrief, RefundReceipt, RiderWriteoff, Spare } from '../domain/approval-types.js';
import { emptyBodySchema } from '../domain/pay-schemas.js';
import { CSV_EXPORT_MAX_ROWS } from '../../platform/text/csv.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import type { PosOrder } from '../domain/order-types.js';
import { reportCsv } from '../domain/report-csv.js';
import type { DayReport } from '../domain/report-types.js';
import {
  packQuerySchema, registersQuerySchema, zReportQuerySchema, type PackReport, type RegistersReport, type ZReport,
} from '../domain/sales-report.js';
import { packCsv, registersCsv, zReportCsv } from '../domain/sales-report-csv.js';
import { billsExportQuerySchema, billsQuerySchema, saleReportQuerySchema, type BillsReport, type SaleReport } from '../domain/sales-list.js';
import { billsCsv, saleReportCsv } from '../domain/sales-list-csv.js';
import { categoriesQuerySchema, itemsQuerySchema, type CategoriesReport, type ItemsReport } from '../domain/item-sales.js';
import { categoriesCsv, itemsCsv } from '../domain/item-sales-csv.js';
import { hoursQuerySchema, type HoursReport } from '../domain/hour-sales.js';
import { hoursCsv } from '../domain/hour-sales-csv.js';
import { timingExportQuerySchema, timingQuerySchema, type TimingReport } from '../domain/order-times.js';
import { timingCsv } from '../domain/order-times-csv.js';
import { waitersQuerySchema, type WaitersReport } from '../domain/waiter-sales.js';
import { waitersCsv } from '../domain/waiter-sales-csv.js';
import {
  cancellationsExportQuerySchema, cancellationsQuerySchema, discountsExportQuerySchema, discountsQuerySchema, type CancellationsReport, type DiscountsReport,
} from '../domain/cancel-discount.js';
import { cancellationsCsv, discountsCsv } from '../domain/cancel-discount-csv.js';
import { menuEngineeringQuerySchema, type MenuEngineeringReport } from '../domain/menu-engineering.js';
import { menuEngineeringCsv } from '../domain/menu-engineering-csv.js';
import { idSchema } from '../domain/schemas.js';
import type { PosApprovalRepository } from '../persistence/pg-pos-approval-repository.js';
import { seesCredit, viewOrder, viewReceipt, withCreditView } from './credit-view.js';
import { requireAnyPermission } from './pos-permissions.js';
import { validationError } from '../persistence/pos-errors.js';

/** A malformed id is just an unknown record (404, like another branch's). */
function idOf(id: unknown, notFound: () => AppError): string {
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) throw notFound();
  return parsed.data;
}
const orderNotFound = () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
const NOT_FOUND = {
  DISCOUNT_NOT_FOUND: () => new AppError(404, 'DISCOUNT_NOT_FOUND', 'Discount not found'),
  POS_BILL_NOT_FOUND: () => new AppError(404, 'POS_BILL_NOT_FOUND', 'Bill not found'),
  REFUND_NOT_FOUND: () => new AppError(404, 'REFUND_NOT_FOUND', 'Refund not found'),
  APPROVAL_REQUEST_NOT_FOUND: () => new AppError(404, 'APPROVAL_REQUEST_NOT_FOUND', 'Approval request not found'),
  POS_RIDER_NOT_FOUND: () => new AppError(404, 'POS_RIDER_NOT_FOUND', 'Rider not found'),
  RIDER_WRITEOFF_NOT_FOUND: () => new AppError(404, 'RIDER_WRITEOFF_NOT_FOUND', 'Rider write-off not found'),
  RIDER_DEBT_PAYMENT_NOT_FOUND: () => new AppError(404, 'RIDER_DEBT_PAYMENT_NOT_FOUND', 'Rider debt payment not found'),
  SPARE_NOT_FOUND: () => new AppError(404, 'SPARE_NOT_FOUND', 'Spare not found'),
};

type Mode = 'DIRECT' | 'REQUEST';
/** Who reaches the approval-request routes (6.7): any approve code decides; any approve or request code lists, reads, withdraws. */
const DECIDE_CODES = [...new Set(Object.values(APPROVE_CODE))] as [string, ...string[]];
const SEE_CODES = [...new Set([...Object.values(APPROVE_CODE), ...Object.values(REQUEST_CODE)])] as [string, ...string[]];
/** PKQ-10 (4.1): the approve code acts directly, only the request code asks; neither -> 403. */
function modeOf(context: unknown, action: 'discount' | 'cancel' | 'refund'): { auth: AuthContext; mode: Mode } {
  const auth = requireAnyPermission(context, [`pos.${action}.approve`, `pos.${action}.request`]);
  return { auth, mode: hasPermission(auth, `pos.${action}.approve`) ? 'DIRECT' : 'REQUEST' };
}

/** Refund parts and the slip's credit block need customer.view (POS-3 credit view). */
function viewRefund<T extends Refund>(auth: AuthContext, refund: T): T {
  if (seesCredit(auth)) return refund;
  return { ...refund, parts: refund.parts.map(({ customer: _c, ...part }) => { void _c; return part; }) };
}
function viewRefundReceipt(auth: AuthContext, receipt: RefundReceipt): RefundReceipt {
  if (seesCredit(auth)) return receipt;
  const { credit: _credit, ...rest } = receipt;
  void _credit;
  return { ...rest, parts: rest.parts.map(part => ({ ...part, customer_name: null })) };
}
/** Mahir 1.11 Amendment 1: a BLACKLIST answer has a `customer` (the Counter's credit-free shape) and none of these. */
const viewAll = <T extends object>(auth: AuthContext, answer: T): T => {
  const parts = answer as { order?: PosOrder; refund?: Refund; receipt?: RefundReceipt };
  return {
    ...answer,
    ...(parts.order ? { order: viewOrder(auth, parts.order) } : {}),
    ...(parts.refund ? { refund: viewRefund(auth, parts.refund) } : {}),
    ...(parts.receipt ? { receipt: viewRefundReceipt(auth, parts.receipt) } : {}),
  };
};

/**
 * POS-5 (docs/engineering/pos-5-contract.md 4.2, 6): permission first (403),
 * then the request (400), then the repository; every order goes out through
 * the caller's view (credit, riders, approval request).
 */
export class ApprovalService {
  constructor(private readonly repository: PosApprovalRepository) {}

  /* ---------- 6.4 discounts ---------- */
  /**
   * Mahir 1.8 (contract 6): with `approver` a Cashier's discount is approved
   * at the counter (mode COUNTER) — step 1 a holder of the approve code gives
   * directly (400 APPROVER_NOT_NEEDED); the hash leaves the password out; a
   * stored answer replays without it; else the password is required and
   * checked by Identity before the unit of work.
   */
  async discount(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined, counter?: CounterApproval) {
    const { auth, mode } = modeOf(context, 'discount');
    const orderId = idOf(id, orderNotFound);
    const key = idempotencyKeyOf(keyHeader);
    const { approver, ...input } = discountSchema.parse(body);
    const retry = { key, hash: requestHash(`DISCOUNT:${orderId}`, withoutApproverPassword(body)) };
    if (!approver) return withCreditView(auth, async () => viewAll(auth, await this.repository.giveDiscount(orderId, input, retry, mode, auth)));
    if (mode === 'DIRECT') throw approverNotNeeded();
    return withCreditView(auth, async () => {
      const checked = await checkCounterApprover({
        auth, approver, orderId, counter, replay: () => this.repository.findDiscountReplay(orderId, retry, auth),
        permission: 'pos.discount.approve', purpose: 'DISCOUNT', shiftId: null,
      });
      const answer = 'replay' in checked ? checked.replay : await this.repository.giveDiscount(orderId, input, retry, { counter: checked.approver.id }, auth);
      return viewAll(auth, answer);
    });
  }
  async removeDiscount(context: unknown, id: unknown, body: unknown) {
    const auth = requireAnyPermission(context, ['pos.discount.request', 'pos.discount.approve']);
    const discountId = idOf(id, NOT_FOUND.DISCOUNT_NOT_FOUND);
    const input = removeDiscountSchema.parse(body);
    return withCreditView(auth, async () => viewAll(auth, await this.repository.removeDiscount(discountId, input.reason, auth)));
  }

  /* ---------- 6.5 cancellations ---------- */
  async cancel(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined) {
    const { auth, mode } = modeOf(context, 'cancel');
    const orderId = idOf(id, orderNotFound);
    const key = idempotencyKeyOf(keyHeader);
    const input = cancelSchema.parse(body);
    return withCreditView(auth, async () => viewAll(auth, await this.repository.cancel(orderId, input, { key, hash: requestHash(`CANCEL:${orderId}`, body) }, mode, auth)));
  }

  /* ---------- 6.6 refunds ---------- */
  async refund(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined) {
    const { auth, mode } = modeOf(context, 'refund');
    const billId = idOf(id, NOT_FOUND.POS_BILL_NOT_FOUND);
    const key = idempotencyKeyOf(keyHeader);
    const input = refundSchema.parse(body);
    return withCreditView(auth, async () => viewAll(auth, await this.repository.refund(billId, input, { key, hash: requestHash(`REFUND:${billId}`, body) }, mode, auth)));
  }
  async getRefund(context: unknown, id: unknown): Promise<{ refund: Refund; receipt: RefundReceipt }> {
    const auth = requirePermission(context, 'pos.order.view');
    return viewAll(auth, await this.repository.getRefund(idOf(id, NOT_FOUND.REFUND_NOT_FOUND), auth)) as { refund: Refund; receipt: RefundReceipt };
  }
  listRefunds(context: unknown, query: unknown): Promise<Page<RefundBrief>> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.listRefunds(refundsQuerySchema.parse(query ?? {}), auth);
  }

  /* ---------- 6.7 approval requests ---------- */
  /* Mahir 1.11 Amendment 1 (contract 13.4): BLACKLIST adds its approve code (customer.credit.manage) and its request code (pos.order.create). */
  listRequests(context: unknown, query: unknown): Promise<Page<ApprovalRequest>> {
    const auth = requireAnyPermission(context, SEE_CODES);
    return this.repository.listRequests(approvalRequestsQuerySchema.parse(query ?? {}), auth);
  }
  getRequest(context: unknown, id: unknown): Promise<ApprovalRequest> {
    const auth = requireAnyPermission(context, SEE_CODES);
    return this.repository.getRequest(idOf(id, NOT_FOUND.APPROVAL_REQUEST_NOT_FOUND), auth);
  }
  async decide(context: unknown, id: unknown, body: unknown) {
    const auth = requireAnyPermission(context, DECIDE_CODES);
    const requestId = idOf(id, NOT_FOUND.APPROVAL_REQUEST_NOT_FOUND);
    const input = approvalDecisionSchema.parse(body);
    const answer = await withCreditView(auth, () => this.repository.decide(requestId, input.decision, input.note ?? null, auth));
    if (answer.kind === 'STALE') {
      // 7.3: the request is STALE and committed; the answer is a refusal.
      throw new AppError(409, 'APPROVAL_STALE', 'The order changed; ask the cashier to send it again', {
        approval_request: answer.approval_request, figures: answer.figures,
      });
    }
    if (answer.kind === 'CUSTOMER_STALE') {
      throw new AppError(409, 'APPROVAL_STALE', 'The customer changed since the request; ask again', {
        approval_request: answer.approval_request, customer: answer.customer,
      });
    }
    const { kind: _kind, ...rest } = answer;
    void _kind;
    return viewAll(auth, rest);
  }
  async withdraw(context: unknown, id: unknown, body: unknown) {
    const auth = requireAnyPermission(context, SEE_CODES);
    const requestId = idOf(id, NOT_FOUND.APPROVAL_REQUEST_NOT_FOUND);
    emptyBodySchema.parse(body ?? {});
    return viewAll(auth, await this.repository.withdraw(requestId, auth));
  }

  /* ---------- 6.9 write-off, 6.14 debt ---------- */
  writeOff(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined) {
    const auth = requirePermission(context, 'pos.rider.writeoff');
    const riderId = idOf(id, NOT_FOUND.POS_RIDER_NOT_FOUND);
    const key = idempotencyKeyOf(keyHeader);
    const input = writeoffSchema.parse(body);
    return this.repository.writeOff(riderId, input, { key, hash: requestHash(`WRITEOFF:${riderId}`, body) }, auth);
  }
  listWriteoffs(context: unknown, query: unknown): Promise<Page<RiderWriteoff>> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.listWriteoffs(writeoffsQuerySchema.parse(query ?? {}), auth);
  }
  getWriteoff(context: unknown, id: unknown): Promise<RiderWriteoff> {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.getWriteoff(idOf(id, NOT_FOUND.RIDER_WRITEOFF_NOT_FOUND), auth);
  }
  payDebt(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined) {
    const auth = requirePermission(context, 'pos.rider.receive');
    const riderId = idOf(id, NOT_FOUND.POS_RIDER_NOT_FOUND);
    const key = idempotencyKeyOf(keyHeader);
    const input = debtPaymentSchema.parse(body);
    return this.repository.payDebt(riderId, input, { key, hash: requestHash(`DEBT:${riderId}`, body) }, auth);
  }
  riderDebt(context: unknown, id: unknown) {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.riderDebt(idOf(id, NOT_FOUND.POS_RIDER_NOT_FOUND), auth);
  }
  getDebtPayment(context: unknown, id: unknown) {
    const auth = requirePermission(context, 'pos.rider.view');
    return this.repository.getDebtPayment(idOf(id, NOT_FOUND.RIDER_DEBT_PAYMENT_NOT_FOUND), auth);
  }

  /* ---------- 6.13 spares, 6.15 unpaid-bill print ---------- */
  wasteSpare(context: unknown, id: unknown, body: unknown): Promise<{ spare: Spare }> {
    const auth = requirePermission(context, 'pos.cancel.approve');
    const spareId = idOf(id, NOT_FOUND.SPARE_NOT_FOUND);
    return this.repository.wasteSpare(spareId, wasteSpareSchema.parse(body).reason, auth);
  }
  listSpares(context: unknown, query: unknown): Promise<Spare[]> {
    const auth = requirePermission(context, 'pos.order.view');
    return this.repository.listSpares(sparesQuerySchema.parse(query ?? {}), auth);
  }
  async printUnpaid(context: unknown, id: unknown, body: unknown) {
    const auth = requirePermission(context, 'pos.order.view');
    const orderId = idOf(id, orderNotFound);
    emptyBodySchema.parse(body ?? {});
    const answer = await withCreditView(auth, () => this.repository.printUnpaid(orderId, auth));
    return { receipt: viewReceipt(auth, answer.receipt) };
  }

  /* ---------- 6.11 reports ---------- */
  dayReport(context: unknown, query: unknown): Promise<DayReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.dayReport(reportQuerySchema.parse(query ?? {}).day_id, auth);
  }
  async dayCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'pos.report.view');
    const input = reportCsvQuerySchema.parse(query ?? {});
    if (!(REPORT_SECTIONS as readonly string[]).includes(input.section)) {
      throw validationError(['section'], `section: one of ${REPORT_SECTIONS.join(', ')}`);
    }
    const section = input.section as ReportSection;
    const report = await this.repository.dayReport(input.day_id, auth);
    return { filename: `day-${report.day.business_date}-${section}.csv`, body: reportCsv(report, section, seesCredit(auth)) };
  }

  /* ---------- Mahir 8.1: Z-report, registers, daily pack ---------- */
  zReport(context: unknown, query: unknown): Promise<ZReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.zReport(zReportQuerySchema.parse(query ?? {}), auth);
  }
  registersReport(context: unknown, query: unknown): Promise<RegistersReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.registersReport(registersQuerySchema.parse(query ?? {}), auth);
  }
  packReport(context: unknown, query: unknown): Promise<PackReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.packReport(packQuerySchema.parse(query ?? {}).date, auth);
  }
  async zCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.zReport(context, query);
    return { filename: `z-report-${report.from}-${report.to}.csv`, body: zReportCsv(report) };
  }
  async registersCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.registersReport(context, query);
    return { filename: `registers-${report.from}-${report.to}.csv`, body: registersCsv(report) };
  }
  async packCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.packReport(context, query);
    return { filename: `day-pack-${report.date}.csv`, body: packCsv(report) };
  }

  /* ---------- Mahir 8.2: Sale report, Bill wise ---------- */
  saleReport(context: unknown, query: unknown): Promise<SaleReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.saleReport(saleReportQuerySchema.parse(query ?? {}), auth);
  }
  billsReport(context: unknown, query: unknown): Promise<BillsReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.billsReport(billsQuerySchema.parse(query ?? {}), auth);
  }
  async saleCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.saleReport(context, query);
    return { filename: `sale-by-${report.by.replace('_', '-')}-${report.from}-${report.to}.csv`, body: saleReportCsv(report) };
  }
  /** Every matching bill; more than CSV_EXPORT_MAX_ROWS -> 400 BILLS_EXPORT_TOO_LARGE, as the Done orders export. */
  async billsCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'pos.report.view');
    const report = await this.repository.billsReport(billsExportQuerySchema.parse(query ?? {}), auth, CSV_EXPORT_MAX_ROWS);
    if (report.next_cursor !== null) {
      throw new AppError(400, 'BILLS_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} bills in one file; narrow the dates or filters`,
        { max_rows: CSV_EXPORT_MAX_ROWS });
    }
    return { filename: `bills-${report.from}-${report.to}.csv`, body: billsCsv(report) };
  }

  /* ---------- Mahir 8.3: Item sale, Category and department ---------- */
  itemsReport(context: unknown, query: unknown): Promise<ItemsReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.itemsReport(itemsQuerySchema.parse(query ?? {}), auth);
  }
  categoriesReport(context: unknown, query: unknown): Promise<CategoriesReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.categoriesReport(categoriesQuerySchema.parse(query ?? {}), auth);
  }
  async itemsCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.itemsReport(context, query);
    return { filename: `items-by-${report.view.replace('_', '-')}-${report.from}-${report.to}.csv`, body: itemsCsv(report) };
  }
  async categoriesCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.categoriesReport(context, query);
    return { filename: `${report.view === 'day' ? `${report.group}-by-day` : `by-${report.view}`}-${report.from}-${report.to}.csv`, body: categoriesCsv(report) };
  }

  /* ---------- Mahir 8.4: the sale by hour ---------- */
  hoursReport(context: unknown, query: unknown): Promise<HoursReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.hoursReport(hoursQuerySchema.parse(query ?? {}), auth);
  }
  async hoursCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.hoursReport(context, query);
    return { filename: `hours-by-${report.view.replace('_', '-')}-${report.from}-${report.to}.csv`, body: hoursCsv(report) };
  }

  /* ---------- Mahir 8.5: kitchen and delivery time, waiters ---------- */
  timingReport(context: unknown, query: unknown): Promise<TimingReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.timingReport(timingQuerySchema.parse(query ?? {}), auth);
  }
  /** The list as a file is the whole list of the range, not one page. */
  async timingCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'pos.report.view');
    const report = await this.repository.timingReport(timingExportQuerySchema.parse(query ?? {}), auth, null);
    return { filename: `timing-${report.view}-${report.from}-${report.to}.csv`, body: timingCsv(report) };
  }
  waitersReport(context: unknown, query: unknown): Promise<WaitersReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.waitersReport(waitersQuerySchema.parse(query ?? {}), auth);
  }
  async waitersCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.waitersReport(context, query);
    return { filename: `waiters-${report.from}-${report.to}.csv`, body: waitersCsv(report) };
  }

  /* ---------- Mahir 8.6: cancellations (and deleted drafts), discounts ---------- */
  cancellationsReport(context: unknown, query: unknown): Promise<CancellationsReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.cancellationsReport(cancellationsQuerySchema.parse(query ?? {}), auth);
  }
  /** A list as a file is the whole list of the range, not one page. */
  async cancellationsCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'pos.report.view');
    const report = await this.repository.cancellationsReport(cancellationsExportQuerySchema.parse(query ?? {}), auth, null);
    return { filename: `cancellations-${report.view}-${report.from}-${report.to}.csv`, body: cancellationsCsv(report) };
  }
  discountsReport(context: unknown, query: unknown): Promise<DiscountsReport> {
    const auth = requirePermission(context, 'pos.report.view');
    return this.repository.discountsReport(discountsQuerySchema.parse(query ?? {}), auth);
  }
  async discountsCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'pos.report.view');
    const report = await this.repository.discountsReport(discountsExportQuerySchema.parse(query ?? {}), auth, null);
    return { filename: `discounts-${report.view}-${report.from}-${report.to}.csv`, body: discountsCsv(report) };
  }

  /* ---------- Mahir 8.7: menu engineering ---------- */
  /** The sale and the recipe costs of the whole menu: both permissions, never a kitchen login (as Food cost), before the query is read. */
  menuEngineeringReport(context: unknown, query: unknown): Promise<MenuEngineeringReport> {
    const auth = requirePermission(requirePermission(context, 'pos.report.view'), 'item.cost.view');
    if (auth.role === 'KITCHEN' || auth.role === 'STATION') throw new AppError(403, 'FORBIDDEN', 'Menu engineering is not for a kitchen login');
    return this.repository.menuEngineeringReport(menuEngineeringQuerySchema.parse(query ?? {}), auth);
  }
  async menuEngineeringCsv(context: unknown, query: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.menuEngineeringReport(context, query);
    return { filename: `menu-engineering-${report.from}-${report.to}.csv`, body: menuEngineeringCsv(report) };
  }
}
