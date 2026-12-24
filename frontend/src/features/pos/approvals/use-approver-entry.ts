import { useRef, useState, type MutableRefObject } from 'react';
import { APPROVER_TEXT, describeApproverError } from '../messages';
import { formatMoney, formatRs } from '../money';
import type { ApproverInput, CreateOrderBody, Money } from '../types';
import type { UnpaidPrint } from './parts';

/** The approver's user name and password as typed, for one call only (never kept, S-4). */
export type ApproverCredentials = Required<ApproverInput>;

/** What the popup shows before the password (contract 9 F-1). */
export interface ApproverSummary {
  /** "10 %" or "Rs 100". */
  discount: string;
  amount: Money;
  /** The bill after the discount, when known. */
  newTotal: Money | null;
  reason: string;
  print?: UnpaidPrint | null;
}

/** The summary of a cart's order discount (the body's `discount`). */
export function cartDiscountSummary(discount: NonNullable<CreateOrderBody['discount']>, newTotal: Money | null): ApproverSummary {
  return {
    discount: discount.kind === 'PERCENT' ? `${formatMoney(discount.value).replace(/\.00$/, '')} %` : formatRs(discount.value),
    amount: discount.expected_amount,
    newTotal,
    reason: discount.reason,
  };
}

/**
 * Mahir 1.8 (mahir-1.8-discount-popup-contract.md 4 S-4, 9 F-1): the approver entry shared by the sent-order popup
 * (DiscountDialog) and the cart's ApproverDialog. `attempt` checks both fields, guards double submits (`guard`, a
 * ref the caller may share with its other buttons), clears the password before the call (so it is gone after every
 * try), and keeps an approver refusal (403 / 423 / 429 / 409 APPROVER_PASSWORD_REQUIRED) in `problem`. Any other
 * error is the caller's: it is thrown on.
 */
export function useApproverEntry(
  options: {
    initialUsername?: string;
    guard?: MutableRefObject<boolean>;
    /** Mahir 1.10 (F-2): the refusal texts of another purpose (the cash handover's receiver); default the discount's. */
    describe?: (error: unknown) => string | null;
    /** Mahir 4.4: the text when a field is empty (an Owner-only approval); default the Manager's. */
    missing?: string;
  } = {},
) {
  const own = useRef(false);
  const guard = options.guard ?? own;
  const [username, setUsername] = useState(options.initialUsername ?? '');
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function attempt(call: (approver: ApproverCredentials) => Promise<void>): Promise<void> {
    if (guard.current) return;
    const name = username.trim();
    const secret = password;
    if (name === '' || secret === '') {
      setProblem(options.missing ?? APPROVER_TEXT.missing);
      return;
    }
    guard.current = true;
    setPassword('');
    setProblem(null);
    setBusy(true);
    try {
      await call({ username: name, password: secret });
    } catch (error) {
      const refused = (options.describe ?? describeApproverError)(error);
      if (refused === null) throw error;
      setProblem(refused);
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }

  return { username, setUsername, password, setPassword, problem, setProblem, busy, attempt };
}
