import { useCallback, useEffect, useState } from 'react';
import { useCurrentUser } from '../../../lib/auth';
import { can } from '../../../lib/auth-types';
import { listApprovalRequests } from '../api';
import { describePosError } from '../messages';
import type { ApprovalRequest } from '../types';

/** One page is enough for the waiting blacklist requests of a branch (one per customer, E-6). */
export const PENDING_BLACKLIST_LIMIT = 50;

export type PendingBlacklist = { status: 'off' } | { status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; rows: ApprovalRequest[] };

/** Who may read the waiting BLACKLIST requests (13.4: the approver sees all, the Cashier his own). */
export function canSeeBlacklistRequests(user: Parameters<typeof can>[0]): boolean {
  return can(user, 'customer.credit.manage') || can(user, 'pos.order.create');
}

/**
 * Mahir 1.11 amendment 1 (contract 13.5): the PENDING BLACKLIST requests (`GET /api/pos/approval-requests?kind=BLACKLIST
 * &status=PENDING`, with `customer_id` for one customer), read on open and again after each action (no live channel for
 * customers, section 7). Shared by the Blacklist dialog (all) and the Customers screen (one customer). `add` / `drop`
 * keep the list right at once after an answer.
 */
export function usePendingBlacklistRequests(customerId?: string) {
  const user = useCurrentUser();
  const enabled = canSeeBlacklistRequests(user);
  const [state, setState] = useState<PendingBlacklist>(enabled ? { status: 'loading' } : { status: 'off' });
  const [token, setToken] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let ignore = false;
    listApprovalRequests({ kind: 'BLACKLIST', status: 'PENDING', ...(customerId ? { customer_id: customerId } : {}), limit: PENDING_BLACKLIST_LIMIT }).then(
      page => {
        if (!ignore) setState({ status: 'live', rows: page.rows.filter(row => row.kind === 'BLACKLIST' && row.status === 'PENDING') });
      },
      (error: unknown) => {
        if (!ignore) setState({ status: 'error', message: describePosError(error) });
      },
    );
    return () => {
      ignore = true;
    };
  }, [enabled, token, customerId]);

  const reload = useCallback(() => setToken(value => value + 1), []);
  const add = useCallback((request: ApprovalRequest) => {
    setState(current => (current.status === 'live' ? { status: 'live', rows: [...current.rows.filter(row => row.id !== request.id), request] } : current));
  }, []);
  const drop = useCallback((requestId: string) => {
    setState(current => (current.status === 'live' ? { status: 'live', rows: current.rows.filter(row => row.id !== requestId) } : current));
  }, []);

  return { state, reload, add, drop };
}

/** The waiting request of one customer, if the list knows one. */
export function pendingFor(state: PendingBlacklist, customerId: string): ApprovalRequest | null {
  return state.status === 'live' ? (state.rows.find(row => row.customer?.id === customerId) ?? null) : null;
}
