import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Card, ErrorState, LoadingState, getButtonClassName } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { formatDateTime, formatQuantity, unitLabel } from '../../lib/format';
import { getNotification } from './api';
import { safeLink } from './format';
import { NotificationRow } from './NotificationRow';
import { useNotifications } from './NotificationsProvider';
import { CREDIT_APPROVAL_EVENT, POS_APPROVAL_EVENTS, RECIPE_APPROVAL_EVENT, waitingLinesOf, type Notification } from './types';

// POS-3 (pos-3-contract 9.2 step 3, 13.8; review M-2): the credit request read fresh, never decided on load.
const FreshCreditRequest = lazy(async () => ({ default: (await import('../pos/pay')).FreshCreditRequest }));
// RCP-1 (rcp-1-prd-0-contract 10, 12.4): the recipe change read fresh, never decided on load.
const RecipeReviewPanel = lazy(async () => ({ default: (await import('../recipes')).RecipeReviewPanel }));
// POS-5 (pos-5-contract 7.2): a discount / cancel / refund request read fresh, never decided on load.
const FreshApprovalRequest = lazy(async () => ({ default: (await import('../pos/pay')).FreshApprovalRequest }));

const OPEN_LABEL: Record<Notification['entity_type'], string> = {
  REQUISITION: 'Open demand',
  TRANSFER: 'Open transfer',
  COUNT: 'Open count',
  STOCK_POSITION: 'Open minus stock',
  POS_CREDIT_REQUEST: 'Open credit approvals',
  POS_RIDER_HANDOVER: 'Open riders',
  RECIPE_CHANGE: 'Open recipe approvals',
  POS_APPROVAL_REQUEST: 'Open approvals',
  POS_BUSINESS_DAY: 'Open day report',
  POS_RIDER_WRITEOFF: 'Open riders',
  POS_REFUND: 'Open day report',
  SUPPLIER_PAYMENT: 'Open supplier payment',
};

/**
 * `/notifications/:id` (design 9): the landing page of a tapped phone push
 * (P1b) and a full view of one notification: its current state, the outcome
 * if resolved, the buttons if still open, the waiting lines of an approval,
 * and a link to the record. Follows live changes.
 */
export function NotificationPage() {
  const { id = '' } = useParams();
  // P1b: opened from a phone notification (`?via=push`), with the button tapped there (`do=approve|reject`).
  const [params] = useSearchParams();
  const fromPush = params.get('via') === 'push';
  const intent = params.get('do');
  const live = useNotifications();
  const [loaded, setLoaded] = useState<{ status: 'loading' } | { status: 'error'; message: string } | { status: 'live'; notification: Notification }>(
    { status: 'loading' },
  );
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoaded({ status: 'loading' });
      try {
        const notification = await getNotification(id);
        if (!cancelled) setLoaded({ status: 'live', notification });
      } catch (error) {
        if (cancelled) return;
        setLoaded({
          status: 'error',
          message: error instanceof ApiError && error.code === 'NOTIFICATION_NOT_FOUND'
            ? 'This notification does not exist or is no longer for you.'
            : error instanceof ApiError ? error.message : 'Something went wrong.',
        });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [id, reloadToken]);

  if (loaded.status === 'loading') return <LoadingState label="Loading notification…" rows={3} />;
  if (loaded.status === 'error') return <ErrorState title="Couldn't open the notification" message={loaded.message} onRetry={() => setReloadToken(t => t + 1)} />;
  const newer = live?.byId.get(loaded.notification.id);
  const notification = newer && newer.seq > loaded.notification.seq ? newer : loaded.notification;
  const lines = waitingLinesOf(notification);
  const credit = notification.event_type === CREDIT_APPROVAL_EVENT;
  const recipe = notification.event_type === RECIPE_APPROVAL_EVENT;
  const posApproval = POS_APPROVAL_EVENTS.includes(notification.event_type);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <Card className="overflow-hidden p-0">
        {!credit && !recipe && !posApproval && fromPush && intent === 'approve' && notification.resolved_at === null ? (
          <p role="note" className="border-b border-line bg-canvas-muted px-4 py-2 text-[13px] text-ink-secondary">
            Check the lines below, then tap Approve.
          </p>
        ) : null}
        <NotificationRow
          notification={notification}
          channel={fromPush ? 'PUSH' : 'CENTRE'}
          autoStart={fromPush && intent === 'reject' ? 'reject' : undefined}
          hideActions={credit || recipe || posApproval}
        />
        {recipe && notification.resolved_at === null ? (
          <div className="border-t border-line p-3">
            <Suspense fallback={<p className="px-1 text-[13px] text-ink-muted">Reading the change…</p>}>
              <RecipeReviewPanel
                versionId={typeof notification.payload.version_id === 'string' ? notification.payload.version_id : notification.entity_id}
                notification={{ id: notification.id, channel: fromPush ? 'PUSH' : 'CENTRE' }}
                intro={intent === 'approve' || intent === 'reject' ? 'This is the change as it is now. Check it, then tap Approve or Reject.' : undefined}
              />
            </Suspense>
          </div>
        ) : null}
        {posApproval && notification.resolved_at === null ? (
          <div className="border-t border-line p-3">
            <Suspense fallback={<p className="px-1 text-[13px] text-ink-muted">Reading the request…</p>}>
              <FreshApprovalRequest
                requestId={notification.entity_id}
                notification={{ id: notification.id, channel: fromPush ? 'PUSH' : 'CENTRE' }}
                intro={intent === 'approve' || intent === 'reject' ? 'These are the figures now. Check them, then decide.' : undefined}
              />
            </Suspense>
          </div>
        ) : null}
        {credit && notification.resolved_at === null ? (
          <div className="border-t border-line p-3">
            <Suspense fallback={<p className="px-1 text-[13px] text-ink-muted">Reading the request…</p>}>
              <FreshCreditRequest
                requestId={notification.entity_id}
                notification={{ id: notification.id, channel: fromPush ? 'PUSH' : 'CENTRE' }}
                intro={
                  intent === 'approve'
                    ? 'These are the figures now. Check them, then tap Approve.'
                    : intent === 'reject'
                      ? 'These are the figures now. Tap Reject to refuse this credit.'
                      : undefined
                }
              />
            </Suspense>
          </div>
        ) : null}
        {lines.length > 0 && notification.resolved_at === null ? (
          <div className="border-t border-line px-4 py-3">
            <h2 className="mb-1.5 text-[12px] font-bold uppercase tracking-wide text-ink-muted">Waiting for approval</h2>
            <ul className="flex flex-col gap-1 text-[13px] text-ink">
              {lines.map(line => (
                <li key={line.line_id} className="flex justify-between gap-4">
                  <span>{line.item_name} <span className="text-ink-muted">{line.item_code}</span></span>
                  <span className="tabular-nums">{formatQuantity(line.requested_quantity).text} {unitLabel(line.unit)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-[12px] text-ink-muted">
          <span>Received {formatDateTime(notification.created_at)}{notification.occurrences > 1 ? ` · updated ${notification.occurrences - 1}×` : ''}</span>
          <Link to={safeLink(notification.link)} className={getButtonClassName({ variant: 'secondary', size: 'sm' })}>
            {OPEN_LABEL[notification.entity_type]}
          </Link>
        </div>
      </Card>
      <Link to="/notifications" className="text-[13px] font-semibold text-primary-700 hover:underline">All notifications</Link>
    </div>
  );
}
