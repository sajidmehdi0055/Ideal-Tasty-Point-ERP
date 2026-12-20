import { z } from 'zod';
import { AppError } from '../errors.js';
import { loginPasswordSchema, loginUsernameSchema } from '../identity/domain/user.js';
import type { AuthContext } from './context.js';

/**
 * The approver check of every module (moved unchanged from pos/application/approver-port.ts by Mahir 4.4,
 * docs/engineering/mahir-4.4-supplier-ledger-contract.md 5; Mahir 1.8, docs/engineering/mahir-1.8-discount-popup-contract.md
 * 3, 6, 7): a module asks Identity "is this the password of someone who may approve?" through this port and receives
 * only id and name, or a refusal (403 / 423 / 429). Password checking, the lock and the audit stay in Identity
 * (AuthService.verifyApprover); app.ts wires it.
 */
export interface ApproverMeta { ip: string | null; userAgent: string | null }
export interface ApproverCheck {
  caller: AuthContext;
  username: string;
  /** Lives only in this object for the length of one check. */
  password: string;
  /**
   * Mahir 1.10 (mahir-1.10-top-bar-contract.md 4 H-1): a cash handover's receiver is checked by the same port. Mahir
   * 1.11 Amendment 1 (contract 13.4): a Cashier's blacklist (customer.credit.manage, BLACKLIST, the customer in the
   * audit). Mahir 4.4: a supplier payment or its reversal (supplier.payment.approve, the supplier in the audit).
   */
  permission: 'pos.discount.approve' | 'pos.shift.manage' | 'customer.credit.manage' | 'supplier.payment.approve';
  purpose: 'DISCOUNT' | 'CASH_HANDOVER' | 'BLACKLIST' | 'SUPPLIER_PAYMENT';
  orderId: string | null;
  /** Mahir 1.10: the shift of a cash handover (audit details shift_id); null otherwise. */
  shiftId: string | null;
  /** Mahir 1.11 Amendment 1 (contract 13.4): the customer of a Cashier's blacklist (audit details customer_id). */
  customerId?: string;
  /** Mahir 4.4: the supplier of a payment or reversal (audit details supplier_id). */
  supplierId?: string;
}
export interface Approver { id: string; display_name: string }
export type ApproverVerifier = (check: ApproverCheck, meta: ApproverMeta) => Promise<Approver>;

/** What a route hands its service for the approver path: the port (absent in apps without identity) and the caller's request meta. */
export interface CounterApproval { verifier: ApproverVerifier | undefined; meta: ApproverMeta }

/**
 * What an approver types on the caller's screen: the password is optional only so that a retry of a saved request
 * replays without it (409 APPROVER_PASSWORD_REQUIRED otherwise); it is never stored, logged or hashed.
 */
export const approverSchema = z.object({
  username: loginUsernameSchema,
  password: loginPasswordSchema.optional(),
}).strict();
export type ApproverInput = z.infer<typeof approverSchema>;

export const approverNotNeeded = (message = 'You may give this discount yourself; do not send an approver') =>
  new AppError(400, 'APPROVER_NOT_NEEDED', message);
export const approverPasswordRequired = () =>
  new AppError(409, 'APPROVER_PASSWORD_REQUIRED', 'The approver must type the password again');
export const approverCheckUnavailable = () =>
  new AppError(503, 'APPROVER_CHECK_UNAVAILABLE', 'The approver check is not available on this server');

/**
 * Steps 3 – 5 of 6 (the body is parsed and the hash computed without the
 * password by the caller): the stored answer of the same key and hash comes
 * back with no password needed (`replay`, read-only); otherwise the password
 * is required (409, nothing written) and checked by Identity. Nothing is
 * written before this answers.
 */
export async function checkCounterApprover<R>(input: {
  auth: AuthContext; approver: ApproverInput; orderId: string | null; counter: CounterApproval | undefined;
  replay: () => Promise<R | null>;
  /** Mahir 1.10: what is checked (the discount callers pass pos.discount.approve, DISCOUNT, null). */
  permission: ApproverCheck['permission']; purpose: ApproverCheck['purpose']; shiftId: string | null;
  /** Mahir 1.11 Amendment 1: the customer of a blacklist (audit details customer_id). */
  customerId?: string;
  /** Mahir 4.4: the supplier (audit details supplier_id). */
  supplierId?: string;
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
    ...(input.supplierId !== undefined ? { supplierId: input.supplierId } : {}),
  }, input.counter!.meta);
  return { approver };
}
