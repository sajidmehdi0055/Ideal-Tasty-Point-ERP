import { useState } from 'react';
import { Button } from '../../../design-system/components';
import { DecisionDialog, DecisionPanel, type NotificationLink } from './DecisionDialog';

/**
 * The Approve / Reject of a discount, cancel or refund approval notification (docs/engineering/pos-5-contract.md
 * 11, 14.6; the POS-3 `ApprovalActions` pattern): both open the decision dialog first, which reads the request
 * fresh — the notification is never trusted and nothing is decided from its payload or a lock screen.
 */
export function ApprovalNotificationActions({ requestId, notificationId, channel, onOpen }: { requestId: string; notificationId: string; channel: NotificationLink['channel']; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  if (done) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]" role="status">
        <span className="font-semibold text-ink-secondary">{done}</span>
        <Button size="sm" variant="ghost" onClick={onOpen}>
          Open
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={() => setOpen(true)}>
        Approve
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Reject
      </Button>
      <Button size="sm" variant="ghost" onClick={onOpen}>
        Open
      </Button>
      {open ? (
        <DecisionDialog
          requestId={requestId}
          notification={{ id: notificationId, channel }}
          onDecided={request => setDone(request ? `Decided: ${request.status === 'APPROVED' ? 'Approved' : request.status === 'REJECTED' ? 'Rejected' : 'Closed'}` : 'Decided')}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

/** The notification page (a tapped phone push opens `/notifications/<id>?do=approve`): the request read fresh, never decided on load (7.2). */
export function FreshApprovalRequest({ requestId, notification, intro }: { requestId: string; notification: NotificationLink; intro?: string | undefined }) {
  return <DecisionPanel requestId={requestId} notification={notification} intro={intro} />;
}
