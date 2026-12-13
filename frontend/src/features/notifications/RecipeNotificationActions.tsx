import { useNavigate } from 'react-router-dom';
import { Button } from '../../design-system/components';
import { useNotifications } from './NotificationsProvider';
import type { Notification, NotificationChannel } from './types';

/**
 * The buttons of `recipe.change_approval_needed` (docs/engineering/rcp-1-prd-0-contract.md
 * 10, 12.4): Approve and Reject both OPEN the review on Recipe approvals,
 * which reads the change fresh (old and new lines, costs at today's prices);
 * the decision is sent from there with this notification's P1a headers. No
 * decision from the row itself, none from the lock screen.
 */
export function RecipeNotificationActions({
  notification,
  channel,
  onNavigate,
}: {
  notification: Notification;
  channel: NotificationChannel;
  onNavigate?: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const live = useNotifications();
  const versionId = typeof notification.payload.version_id === 'string' ? notification.payload.version_id : notification.entity_id;
  const open = () => {
    if (notification.read_at === null) void live?.markRead({ ids: [notification.id] });
    navigate(`/stock/recipe-approvals?open=${encodeURIComponent(versionId)}`, { state: { notification: { id: notification.id, channel } } });
    onNavigate?.();
  };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="recipe-notification">
      <Button size="sm" onClick={open}>
        Approve
      </Button>
      <Button size="sm" variant="secondary" onClick={open}>
        Reject
      </Button>
      <span className="text-[11.5px] text-ink-muted">Opens the change with today&apos;s figures</span>
    </div>
  );
}
