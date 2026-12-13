/**
 * Who is an "approver" for the approval phone and the lock-screen
 * acknowledgement (ADR-0014 "Update 2026-12-11 (POS-3)"; pos-3-contract.md
 * 4.1, Security review MINOR-4): a user whose effective permissions include
 * ANY of these codes. The only list of them; every check uses
 * holdsApproverCode. The lock-screen Approve button itself stays limited to
 * requisitions (review M-2 and re-review MINOR-B): see push-service.ts.
 */
export const APPROVER_CODES = ['requisition.approve', 'pos.credit.approve',
  /* POS-5 (pos-5-contract.md 4.1): approval-phone eligibility only; no money decision from the lock screen. */
  'pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve'] as const;

const CODES: ReadonlySet<string> = new Set(APPROVER_CODES);

/** True when any approver code is held. */
export function holdsApproverCode(permissions: Iterable<string> | ReadonlySet<string>): boolean {
  for (const code of permissions) if (CODES.has(code)) return true;
  return false;
}

