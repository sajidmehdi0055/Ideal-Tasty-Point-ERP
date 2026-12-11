import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState, LoadMore, NoAccessState, PageIntro } from '../../../design-system/components';
import { useCurrentUser } from '../../../lib/auth';
import { can, NO_PERMISSION_MESSAGE } from '../../../lib/auth-types';
import { usePagedList } from '../../../lib/paging';
import { useNotifications } from '../../notifications/NotificationsProvider';
import { getCreditRequest, listCreditRequests } from '../api';
import { describePosError } from '../messages';
import type { CreditRequest, CreditRequestStatus } from '../types';
import { CreditRequestCard } from './CreditDecision';

/**
 * Credit approvals (`/pos/credit-approvals`, docs/engineering/pos-3-contract.md
 * 13.8, 9.2; `pos.credit.approve`): pending requests oldest first with the
 * customer, the credit, outstanding / advance, limit, over-by, cashier,
 * counter, waiting minutes and the note; Approve / Reject. The list reads
 * again when a `pos.credit_*` notification arrives on the P1a stream (no new
 * live type, 11). `?open=<id>` (the notification's link) puts that request
 * first, read fresh. Decided requests are under the status tabs.
 */
export function CreditApprovalsPage() {
  const user = useCurrentUser();
  if (!can(user, 'pos.credit.approve')) {
    return <NoAccessState title="You don't have access to Credit approvals" who="an Owner or Manager" message={NO_PERMISSION_MESSAGE} />;
  }
  return <CreditApprovalsScreen />;
}

const TABS: { id: CreditRequestStatus; label: string }[] = [
  { id: 'PENDING', label: 'Waiting' },
  { id: 'APPROVED', label: 'Approved' },
  { id: 'REJECTED', label: 'Rejected' },
  { id: 'CANCELLED', label: 'Cancelled' },
];

function CreditApprovalsScreen() {
  const [params] = useSearchParams();
  const openId = params.get('open');
  const [status, setStatus] = useState<CreditRequestStatus>('PENDING');
  const load = useCallback((cursor: string | null) => listCreditRequests({ status, limit: 50, cursor }), [status]);
  const { state, loadMore, retry, patch } = usePagedList<CreditRequest>(`credit-${status}`, load, describePosError);

  // 11: the approver list re-reads on a `notification` event of pos.credit_* (new request, decided elsewhere).
  const live = useNotifications();
  const creditSignal = useMemo(
    () =>
      (live?.items ?? [])
        .filter(item => item.event_type.startsWith('pos.credit_'))
        .map(item => `${item.id}:${item.seq}`)
        .join(','),
    [live?.items],
  );
  const [seenSignal, setSeenSignal] = useState(creditSignal);
  if (seenSignal !== creditSignal) {
    setSeenSignal(creditSignal);
    retry();
  }

  // ?open=<id>: that request first (read fresh), whether or not it is on this page.
  const [opened, setOpened] = useState<CreditRequest | null>(null);
  useEffect(() => {
    if (!openId) return undefined;
    let ignore = false;
    getCreditRequest(openId).then(
      request => {
        if (!ignore) setOpened(request);
      },
      () => {},
    );
    return () => {
      ignore = true;
    };
  }, [openId]);

  const rows = state.status === 'live' ? state.rows.filter(row => row.id !== opened?.id) : [];
  const decided = (request: CreditRequest | null) => {
    if (!request) return;
    patch(current => (status === 'PENDING' && request.status !== 'PENDING' ? current : current.map(row => (row.id === request.id ? request : row))));
  };

  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading credit requests…" rows={3} />;
  else if (state.status === 'error') body = <ErrorState title="Couldn't load credit requests" message={state.message} onRetry={retry} />;
  else if (rows.length === 0 && !opened)
    body = <EmptyState title={status === 'PENDING' ? 'No credit request is waiting' : 'Nothing here'} message="A cashier's request over a customer's limit appears here and as a notification." />;
  else
    body = (
      <div className="flex flex-col gap-3">
        {rows.map(request => (
          <CreditRequestCard key={request.id} request={request} onDecided={decided} />
        ))}
      </div>
    );

  return (
    <div className="flex flex-col gap-5">
      <PageIntro title="Credit approvals" description="Credit bills over a customer's limit wait here for an Owner or Manager. The limit itself does not change." />
      {opened ? <CreditRequestCard key={`open-${opened.id}`} request={opened} highlighted onDecided={decided} /> : null}
      <div role="tablist" aria-label="Status" className="flex flex-wrap gap-1.5">
        {TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={status === tab.id}
            onClick={() => setStatus(tab.id)}
            className={`min-h-10 rounded-control border px-4 text-[13.5px] font-semibold ${
              status === tab.id ? 'border-action bg-action text-on-action' : 'border-line-strong bg-canvas text-ink hover:bg-canvas-hover'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {body}
      {state.status === 'live' && state.nextCursor ? <LoadMore noun="requests" state={state.more} onLoadMore={loadMore} /> : null}
    </div>
  );
}
