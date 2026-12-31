import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { canAny, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { formatTime } from '../../../lib/format';
import { setNavBadge } from '../../../lib/nav-badges';
import { usePagedList } from '../../../lib/paging';
import { useNotifications } from '../../notifications/NotificationsProvider';
import { listApprovalRequests } from '../api';
import { describePosError } from '../messages';
import { billNumberText, formatRs } from '../money';
import { orderHandle } from '../order/shared';
import type { ApprovalRequest, ApprovalStatus } from '../types';
import { actionValue, DecisionDialog } from './DecisionDialog';
import { blacklistSubject, KIND_LABELS } from './parts';
import { outcomeText } from './WaitingPanel';

/** The codes that open this page (14.1): an approve code (its kinds' requests) or a request code (his own). */
export const APPROVALS_CODES = ['pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve', 'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
  // Mahir 1.11 amendment 1 (13.4): the approver of a Cashier's BLACKLIST request.
  'customer.credit.manage'];

/** The notification events whose arrival re-reads the list (10.5, 11). */
export const APPROVAL_EVENT_PREFIXES = ['pos.discount_approval_', 'pos.cancel_approval_', 'pos.refund_approval_', 'pos.blacklist_approval_'];

const TABS: { id: ApprovalStatus; label: string }[] = [
  { id: 'PENDING', label: 'Waiting' },
  { id: 'APPROVED', label: 'Approved' },
  { id: 'REJECTED', label: 'Rejected' },
  { id: 'STALE', label: 'Order changed' },
  { id: 'WITHDRAWN', label: 'Withdrawn' },
];

/**
 * Approvals (`/pos/approvals`, docs/engineering/pos-5-contract.md 14.1, 14.6, 6.7): requests to decide —
 * PENDING oldest first — and decided ones by status; each opens the decision dialog, which reads the request
 * fresh. The list reads again when an approval notification arrives (no new live type, 10.5). `?open=<id>` (the
 * notification's link) opens that request.
 */
export function ApprovalsPage() {
  const user = useCurrentUser();
  if (!canAny(user, APPROVALS_CODES)) {
    return <NoAccessState title="You don't have access to Approvals" who="" message={NO_PERMISSION_MESSAGE} />;
  }
  return <ApprovalsScreen />;
}

function ApprovalsScreen() {
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const [status, setStatus] = useState<ApprovalStatus>('PENDING');
  const load = useCallback((cursor: string | null) => listApprovalRequests({ status, limit: 50, cursor }), [status]);
  const { state, loadMore, retry } = usePagedList<ApprovalRequest>(`approvals-${status}`, load, describePosError);

  const live = useNotifications();
  const signal = useMemo(
    () =>
      (live?.items ?? [])
        .filter(item => APPROVAL_EVENT_PREFIXES.some(prefix => item.event_type.startsWith(prefix)))
        .map(item => `${item.id}:${item.seq}`)
        .join(','),
    [live?.items],
  );
  const [seenSignal, setSeenSignal] = useState(signal);
  if (seenSignal !== signal) {
    setSeenSignal(signal);
    retry();
  }

  // The sidebar badge follows the waiting list while it is on screen.
  const waiting = status === 'PENDING' && state.status === 'live' ? state.rows.length : null;
  useEffect(() => {
    if (waiting !== null) setNavBadge('/pos/approvals', waiting);
  }, [waiting]);

  const close = () => {
    if (openId) setParams({}, { replace: true });
  };
  const [opened, setOpened] = useState<string | null>(null);
  const current = opened ?? openId;

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading requests…" rows={3} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load the requests" message={state.message} onRetry={retry} />;
  else if (state.rows.length === 0)
    body = <EmptyState title={status === 'PENDING' ? 'No request is waiting' : 'Nothing here'} message="A cashier's discount, cancel, refund or blacklist request appears here and as a notification." />;
  else
    body = (
      <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-canvas shadow-card" aria-label="Requests">
        {state.rows.map(request => (
          <li key={request.id} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid={`approval-${request.id}`}>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-bold text-ink">
                  AR-{request.request_number} · {request.order ? `${KIND_LABELS[request.kind]} ${actionValue(request)}` : blacklistSubject(request.customer?.name)}
                </span>
                <span className="text-[13px] text-ink-secondary">
                  {request.order ? (
                    <>
                      {orderHandle(request.order)} · #{request.order.order_number}
                      {request.bill_number !== null ? ` · Bill ${billNumberText(request)}` : ''} · {request.order.counter_name}
                    </>
                  ) : (
                    // Mahir 1.11 (13.4): a BLACKLIST request has no order — the customer's phone instead.
                    (request.customer?.phone ?? '')
                  )}
                </span>
                {request.unpaid_bill_printed ? <Badge tone="warning">Unpaid bill printed</Badge> : null}
                {request.status !== 'PENDING' ? <Badge tone={request.status === 'APPROVED' ? 'success' : 'danger'}>{outcomeText(request)}</Badge> : null}
              </span>
              <span className="block text-[13px] text-ink">{request.summary}</span>
              <span className="block text-[12.5px] text-ink-secondary">
                {request.requested_by_name} · {formatTime(request.created_at)} · {request.reason}
                {request.kind === 'BLACKLIST' ? '' : ` · ${formatRs(request.amount)}`}
              </span>
            </span>
            <Button onClick={() => setOpened(request.id)} className="min-h-11" aria-label={`Open AR-${request.request_number}`}>
              {request.status === 'PENDING' ? 'Open' : 'View'}
            </Button>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title="Approvals" description="Discounts, cancellations and refunds a cashier asked for. Each opens with the figures now; nobody decides his own request." />
      <div role="tablist" aria-label="Status" className="flex flex-wrap gap-1.5">
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={status === tab.id}
            onClick={() => setStatus(tab.id)}
            className={`min-h-10 rounded-control border px-4 text-[13.5px] font-semibold ${status === tab.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'}`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {body}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="requests" state={state.more} onLoadMore={loadMore} /> : null}
      {current ? (
        <DecisionDialog
          key={current}
          requestId={current}
          onDecided={() => retry()}
          onClose={() => {
            setOpened(null);
            close();
          }}
        />
      ) : null}
    </div>
  );
}
