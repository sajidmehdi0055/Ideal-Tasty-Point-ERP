import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { ApproverInput } from '../domain/order-schemas.js';

/**
 * Mahir 1.8 (docs/engineering/mahir-1.8-discount-popup-contract.md 3, 6, 7):
 * POS asks Identity "is this the password of someone who may approve?" through
 * this port and receives only id and name, or a refusal (403 / 423 / 429).
 * Password checking, the lock and the audit stay in Identity
 * (AuthService.verifyApprover); app.ts wires it.
 */
export interface ApproverMeta { ip: string | null; userAgent: string | null }
export interface ApproverCheck {
  caller: AuthContext; username: string; password: string;
  /**
   * Mahir 1.10 (mahir-1.10-top-bar-contract.md 4 H-1): a cash handover's receiver is checked by the same port. Mahir
   * 1.11 Amendment 1 (contract 13.4): a Cashier's blacklist (customer.credit.manage, BLACKLIST, the customer in the audit).
   */
  permission: 'pos.discount.approve' | 'pos.shift.manage' | 'customer.credit.manage'; purpose: 'DISCOUNT' | 'CASH_HANDOVER' | 'BLACKLIST';
  orderId: string | null; shiftId: string | null; customerId?: string;
}
export interface Approver { id: string; display_name: string }
export type ApproverVerifier = (check: ApproverCheck, meta: ApproverMeta) => Promise<Approver>;

/** What a route hands its service for the approver path: the port (absent in apps without identity) and the caller's request meta. */
export interface CounterApproval { verifier: ApproverVerifier | undefined; meta: ApproverMeta }

export const approverNotNeeded = (message = 'You may give this discount yourself; do not send an approver') =>
  new AppError(400, 'APPROVER_NOT_NEEDED', message);
export const approverPasswordRequired = () =>
  new AppError(409, 'APPROVER_PASSWORD_REQUIRED', 'The approver must type the password again');
export const approverCheckUnavailable = () =>
  new AppError(503, 'APPROVER_CHECK_UNAVAILABLE', 'The approver check is not available on this server');

/** Step 1 of 6 with an approver: the caller asks (pos.discount.request); a holder of pos.discount.approve gives directly (D-4). */
export function requireCounterCaller(auth: AuthContext): void {
  requirePermission(auth, 'pos.discount.request');
  if (hasPermission(auth, 'pos.discount.approve')) throw approverNotNeeded();
}

/**
 * Steps 3 – 5 of 6 (the body is parsed and the hash computed without the
 * password by the caller): the stored answer of the same key and hash comes
 * back with no password needed (`replay`, read-only); otherwise the password
 * is required (409, nothing written) and checked by Identity. Nothing of POS
 * is written before this answers.
 */
export async function checkCounterApprover<R>(input: {
  auth: AuthContext; approver: ApproverInput; orderId: string | null; counter: CounterApproval | undefined;
  replay: () => Promise<R | null>;
  /** Mahir 1.10: what is checked (the discount callers pass pos.discount.approve, DISCOUNT, null). */
  permission: ApproverCheck['permission']; purpose: ApproverCheck['purpose']; shiftId: string | null;
  /** Mahir 1.11 Amendment 1: the customer of a blacklist (audit details customer_id). */
  customerId?: string;
}): Promise<{ replay: R } | { approver: Approver }> {
  const stored = await input.replay();
  if (stored !== null) return { replay: stored };
  const password = input.approver.password;
  if (password === undefined) throw approverPasswordRequired();
  const verifier = input.counter?.verifier;
  if (!verifier) throw approverCheckUnavailable();
  const approver = await verifier({
    caller: input.auth, username: input.approver.username, password, permission: input.permission, purpose: input.purpose, orderId: input.orderId,
    shiftId: input.shiftId, ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
  }, input.counter!.meta);
  return { approver };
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
