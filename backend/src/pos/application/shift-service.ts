import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { cashEntrySchema, expensesQuerySchema, shiftCloseSchema, shiftOpenSchema, shiftReviewSchema, shiftsQuerySchema } from '../domain/pay-schemas.js';
import { withoutApproverPassword } from '../domain/order-schemas.js';
import type { ExpenseRow, ExpenseTotals, ShiftDetail, ShiftSummary } from '../domain/pay-types.js';
import { checkCounterApprover, type CounterApproval } from './approver-port.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { shiftId } from './pay-ids.js';

/** Either code: own shift (pos.shift.own) or every shift (pos.shift.manage); which one applies is decided per shift (6.7). */
function ownOrManage(context: unknown): AuthContext {
  const auth = requireAuthenticated(context);
  if (!hasPermission(auth, 'pos.shift.own') && !hasPermission(auth, 'pos.shift.manage')) {
    throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "pos.shift.own"');
  }
  return auth;
}

/** Cashier shifts (docs/engineering/pos-3-contract.md 6.7, 8; PKQ-06, PKQ-36). */
export class ShiftService {
  constructor(private readonly repository: PosPaymentRepository) {}

  open(context: unknown, body: unknown): Promise<ShiftDetail> {
    const auth = requirePermission(context, 'pos.shift.own');
    return this.repository.openShift(shiftOpenSchema.parse(body), auth);
  }

  current(context: unknown): Promise<ShiftDetail | null> {
    return this.repository.currentShift(requirePermission(context, 'pos.shift.own'));
  }

  get(context: unknown, id: unknown): Promise<ShiftDetail> {
    const auth = ownOrManage(context);
    return this.repository.getShift(shiftId(id), auth);
  }

  /**
   * POS-3 cash in / out; Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.2) an expense, a correction, or a cash
   * handover whose receiver confirms with his password through the 1.8 port: the hash leaves the password out
   * (a body of today hashes as before); a stored answer replays without it; else Identity checks it
   * (pos.shift.manage, CASH_HANDOVER) before the unit of work.
   */
  async cashEntry(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined, counter?: CounterApproval):
    Promise<{ shift: ShiftDetail; replay: boolean }> {
    const auth = requirePermission(context, 'pos.cash.inout');
    const key = idempotencyKeyOf(keyHeader);
    const shift = shiftId(id);
    const { receiver, ...input } = cashEntrySchema.parse(body);
    const retry = { key, hash: requestHash(`CASH:${shift}`, withoutApproverPassword(body)) };
    if (!receiver) return this.repository.cashEntry(shift, input, retry, auth);
    const checked = await checkCounterApprover({
      auth, approver: receiver, orderId: null, counter, replay: () => this.repository.findCashReplay(retry, auth),
      permission: 'pos.shift.manage', purpose: 'CASH_HANDOVER', shiftId: shift,
    });
    if ('replay' in checked) return checked.replay;
    return this.repository.cashEntry(shift, input, retry, auth, checked.approver);
  }

  /**
   * Mahir 1.10 (6.3, D-10): the expense list. Without pos.shift.manage only the caller's own shifts (another
   * cashier -> 403) and, with no day or shift asked, his open shift (none -> empty).
   */
  async expenses(context: unknown, query: unknown): Promise<{ page: Page<ExpenseRow>; totals: ExpenseTotals }> {
    const auth = ownOrManage(context);
    const parsed = expensesQuerySchema.parse(query ?? {});
    if (hasPermission(auth, 'pos.shift.manage')) return this.repository.listExpenses({ ...parsed, cashierId: parsed.cashier_id ?? null }, auth);
    if (parsed.cashier_id !== undefined && parsed.cashier_id !== auth.userId) {
      throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "pos.shift.manage"');
    }
    if (parsed.day_id === undefined && parsed.shift_id === undefined) {
      const own = await this.repository.currentShift(auth);
      if (!own) return { page: { rows: [], next_cursor: null }, totals: { count: 0, gross: '0.00', corrected: '0.00', net: '0.00', by_head: [] } };
      return this.repository.listExpenses({ ...parsed, shift_id: own.id, cashierId: auth.userId }, auth);
    }
    return this.repository.listExpenses({ ...parsed, cashierId: auth.userId }, auth);
  }

  close(context: unknown, id: unknown, body: unknown): Promise<ShiftDetail> {
    const auth = ownOrManage(context);
    const shift = shiftId(id);
    return this.repository.closeShift(shift, shiftCloseSchema.parse(body), auth);
  }

  review(context: unknown, id: unknown, body: unknown): Promise<ShiftDetail> {
    const auth = requirePermission(context, 'pos.shift.manage');
    const shift = shiftId(id);
    return this.repository.reviewShift(shift, shiftReviewSchema.parse(body ?? {}).note ?? null, auth);
  }

  list(context: unknown, query: unknown): Promise<{ page: Page<ShiftSummary>; notReviewed: number }> {
    const auth = requirePermission(context, 'pos.shift.manage');
    return this.repository.listShifts(shiftsQuerySchema.parse(query ?? {}), auth);
  }
}
