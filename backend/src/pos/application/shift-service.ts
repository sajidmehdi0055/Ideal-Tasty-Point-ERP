import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Page } from '../../inventory/domain/paging.js';
import { idempotencyKeyOf, requestHash } from '../domain/order-schemas.js';
import { cashEntrySchema, shiftCloseSchema, shiftOpenSchema, shiftReviewSchema, shiftsQuerySchema } from '../domain/pay-schemas.js';
import type { ShiftDetail, ShiftSummary } from '../domain/pay-types.js';
import type { PosPaymentRepository } from './payment-repository.js';
import { PURCHASER_ADVANCE_KEY_PREFIX } from '../contracts/drawer-cash-out.js';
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

  cashEntry(context: unknown, id: unknown, body: unknown, keyHeader: string | string[] | undefined): Promise<{ shift: ShiftDetail; replay: boolean }> {
    const auth = requirePermission(context, 'pos.cash.inout');
    const key = idempotencyKeyOf(keyHeader);
    // PUR-2 (pur-2-contract.md 5.2): keys "pur-adv-…" belong to the drawer advance contract only, never to a client.
    if (key.toLowerCase().startsWith(PURCHASER_ADVANCE_KEY_PREFIX)) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', `Idempotency-Key must not start with "${PURCHASER_ADVANCE_KEY_PREFIX}"`);
    }
    const shift = shiftId(id);
    const input = cashEntrySchema.parse(body);
    return this.repository.cashEntry(shift, input, { key, hash: requestHash(`CASH:${shift}`, body) }, auth);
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
