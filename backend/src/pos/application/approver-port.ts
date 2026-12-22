import { checkCounterApprover, approverNotNeeded, type ApproverInput, type CounterApproval } from '../../auth/approver-check.js';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';

/**
 * Mahir 1.8 (docs/engineering/mahir-1.8-discount-popup-contract.md 3, 6, 7): the POS side of the approver check (the
 * order discount). The generic part (port, refusals, the password step) is auth/approver-check.ts, shared with
 * Inventory since Mahir 4.4; POS files import it from here.
 */
export {
  approverNotNeeded, checkCounterApprover, type Approver, type ApproverVerifier, type CounterApproval,
} from '../../auth/approver-check.js';

/** Step 1 of 6 with an approver: the caller asks (pos.discount.request); a holder of pos.discount.approve gives directly (D-4). */
export function requireCounterCaller(auth: AuthContext): void {
  requirePermission(auth, 'pos.discount.request');
  if (hasPermission(auth, 'pos.discount.approve')) throw approverNotNeeded();
}

/**
 * The order discount of a create / Pay & Send body (POS-5 5.2, Mahir 1.8 D-3
 * and contract 6): without an approver only a holder of pos.discount.approve
 * sends one (403); with one the caller asks (pos.discount.request; a holder of
 * the approve code -> 400 APPROVER_NOT_NEEDED), a stored answer replays
 * without the password, else Identity checks it. Answers the stored answer
 * (`replay`) or the approver's id to write (null: no counter discount).
 */
export async function orderDiscountApproval<R>(
  auth: AuthContext, discount: { approver?: ApproverInput | undefined } | undefined, counter: CounterApproval | undefined, replay: () => Promise<R | null>,
): Promise<{ replay: R } | { approvedBy: string | null }> {
  if (!discount) return { approvedBy: null };
  if (!discount.approver) {
    requirePermission(auth, 'pos.discount.approve');
    return { approvedBy: null };
  }
  requireCounterCaller(auth);
  const checked = await checkCounterApprover({
    auth, approver: discount.approver, orderId: null, counter, replay, permission: 'pos.discount.approve', purpose: 'DISCOUNT', shiftId: null,
  });
  return 'replay' in checked ? checked : { approvedBy: checked.approver.id };
}

/** The order discount of a create / Pay & Send body, without the approver (the password goes no further than the check). */
export function withoutApprover<T extends { discount?: ({ approver?: ApproverInput | undefined } & object) | undefined }>(input: T): T {
  if (!input.discount?.approver) return input;
  const { approver: _approver, ...discount } = input.discount;
  void _approver;
  return { ...input, discount };
}
