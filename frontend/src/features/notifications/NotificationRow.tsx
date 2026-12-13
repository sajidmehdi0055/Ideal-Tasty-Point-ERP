import { lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge } from '../../design-system/components';
import { useCan } from '../../lib/auth';
import { ApprovalActions } from './ApprovalActions';
import { relativeTime, resolutionText, resolutionTone, safeLink } from './format';
import { useNotifications } from './NotificationsProvider';
import { RecipeNotificationActions } from './RecipeNotificationActions';
import { ACTION_PERMISSION, CREDIT_APPROVAL_EVENT, POS_APPROVAL_EVENTS, RECIPE_APPROVAL_EVENT, type Notification, type NotificationChannel } from './types';

// POS-3 (pos-3-contract 9.2, 13.8): the credit approval's figures and buttons load with their own small chunk.
const CreditNotificationActions = lazy(async () => ({ default: (await import('../pos/pay')).CreditNotificationActions }));
// POS-5 (pos-5-contract 14.6): discount / cancel / refund approvals — Approve opens the decision dialog (fresh read).
const ApprovalNotificationActions = lazy(async () => ({ default: (await import('../pos/pay')).ApprovalNotificationActions }));

interface NotificationRowProps {
  notification: Notification;
  channel: NotificationChannel;
  /** Called after the row navigated (e.g. to close the bell panel). */
  onNavigate?: () => void;
  compact?: boolean;
  /** P1b: a tapped phone notification's Reject opens the reason dialog at once (`?do=reject`). */
  autoStart?: 'reject' | undefined;
  /** The page shows the record's own buttons (the credit request read fresh): none on the row. */
  hideActions?: boolean;
}

/**
 * One notification (design 9): title, short body, time, then either the
 * outcome ("Approved by Ali · 10:42") or, while open, the buttons (only when
 * the user's current permissions allow the action, 4.2). Clicking the title
 * opens the record and marks the notification read.
 */
export function NotificationRow({ notification, channel, onNavigate, compact = false, autoStart, hideActions = false }: NotificationRowProps) {
  const navigate = useNavigate();
  const can = useCan();
  const live = useNotifications();
  const unread = notification.read_at === null;
  const permission = ACTION_PERMISSION[notification.event_type];
  const showButtons = !hideActions && notification.resolved_at === null && notification.actions.length > 0 && permission !== undefined && can(permission);
  const credit = notification.event_type === CREDIT_APPROVAL_EVENT;
  const recipe = notification.event_type === RECIPE_APPROVAL_EVENT;
  const posApproval = POS_APPROVAL_EVENTS.includes(notification.event_type);

  const open = () => {
    if (unread) void live?.markRead({ ids: [notification.id] });
    navigate(safeLink(notification.link));
    onNavigate?.();
  };

  return (
    <article
      className={`flex gap-2.5 ${compact ? 'px-3 py-2.5' : 'px-4 py-3'} ${unread ? 'bg-primary-50/40' : ''}`}
      aria-label={notification.title}
      data-testid="notification-row"
    >
      <span
        aria-hidden="true"
        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${unread ? 'bg-primary-600' : 'bg-transparent'}`}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={open}
            className={`min-w-0 text-left text-[13px] leading-5 text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus ${unread ? 'font-bold' : 'font-semibold'}`}
          >
            {notification.title}
          </button>
          <time dateTime={notification.updated_at} className="shrink-0 text-[11.5px] text-ink-muted">
            {relativeTime(notification.created_at)}
          </time>
        </div>
        <p className="text-[12.5px] leading-5 text-ink-secondary">
          {notification.body}
          {unread ? <span className="sr-only"> (unread)</span> : null}
        </p>
        {recipe && typeof notification.payload.change_note === 'string' && notification.payload.change_note ? (
          // RP-16 (rcp-1-prd-0-contract 10): the proposer's note as a plain text node, dir="auto"; never HTML.
          <p dir="auto" className="text-[12.5px] leading-5 text-ink" data-testid="recipe-change-note">
            “{notification.payload.change_note}”
          </p>
        ) : null}
        <div className="mt-1.5">
          {notification.resolution ? (
            <Badge tone={resolutionTone(notification.resolution.outcome)} dot>{resolutionText(notification.resolution)}</Badge>
          ) : showButtons && credit ? (
            <Suspense fallback={null}>
              <CreditNotificationActions notificationId={notification.id} channel={channel} payload={notification.payload} onOpen={open} />
            </Suspense>
          ) : showButtons && recipe ? (
            <RecipeNotificationActions notification={notification} channel={channel} onNavigate={onNavigate} />
          ) : showButtons && posApproval ? (
            <Suspense fallback={null}>
              <ApprovalNotificationActions requestId={notification.entity_id} notificationId={notification.id} channel={channel} onOpen={open} />
            </Suspense>
          ) : showButtons ? (
            <ApprovalActions notification={notification} channel={channel} onOpen={open} autoStart={autoStart} />
          ) : null}
        </div>
      </div>
    </article>
  );
}
