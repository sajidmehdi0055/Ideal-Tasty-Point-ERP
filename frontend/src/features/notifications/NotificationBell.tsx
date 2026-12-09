import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../design-system/components';
import { BellIcon } from '../../design-system/icons';
import { badgeCount } from './format';
import { NotificationRow } from './NotificationRow';
import { useNotifications } from './NotificationsProvider';
import { isOpenAction } from './types';

const PANEL_ROWS = 10;

/**
 * Header bell (design 9): unread count ("9+" above nine); the panel lists
 * "Needs action" first, then the latest, up to 10 rows, with the buttons or
 * the outcome; footer "Mark all read" and "See all". A small dot shows when
 * live alerts are paused or the connection is down.
 */
export function NotificationBell() {
  const live = useNotifications();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      // Clicks inside an open dialog (the reject reason) belong to the panel.
      if (rootRef.current?.contains(target) || (target instanceof Element && target.closest('dialog'))) return;
      setOpen(false);
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        setOpen(false);
        buttonRef.current?.focus();
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  if (!live) return null;
  const { items, unreadCount, actionCount, status } = live;
  const needsAction = items.filter(isOpenAction);
  const rest = items.filter(n => !isOpenAction(n));
  const rows = [...needsAction, ...rest].slice(0, PANEL_ROWS);
  const degraded = status === 'paused' || status === 'offline';
  const label = `Notifications: ${unreadCount} unread${actionCount > 0 ? `, ${actionCount} need action` : ''}${
    status === 'paused' ? ', live alerts paused' : status === 'offline' ? ', offline' : ''}`;

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={label}
        onClick={() => setOpen(value => !value)}
        className="relative flex h-10 w-10 items-center justify-center rounded-control text-ink hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      >
        <BellIcon className="h-5 w-5" />
        {unreadCount > 0 ? (
          <span
            aria-hidden="true"
            data-testid="bell-count"
            className="absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-danger-solid px-1 text-center text-[10.5px] font-bold leading-[18px] text-white"
          >
            {badgeCount(unreadCount)}
          </span>
        ) : null}
        {degraded ? (
          <span aria-hidden="true" data-testid="bell-paused" className="absolute bottom-1 right-1 h-2 w-2 rounded-full border border-canvas bg-warning-600" />
        ) : null}
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label="Notifications"
          className="fixed inset-x-2 top-16 z-40 flex max-h-[min(640px,calc(100vh-5rem))] flex-col overflow-hidden rounded-card border border-line bg-canvas shadow-dropdown md:absolute md:inset-x-auto md:right-0 md:top-12 md:w-[420px]"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <h2 className="text-[14px] font-bold text-ink">Notifications</h2>
            <span className="text-[12px] text-ink-muted">{actionCount > 0 ? `${actionCount} need action` : `${unreadCount} unread`}</span>
          </div>
          {status === 'paused' ? (
            <button
              type="button"
              onClick={() => live.resume()}
              className="border-b border-line bg-warning-50 px-4 py-2 text-left text-[12.5px] font-semibold text-warning-700 hover:underline"
            >
              Live alerts paused, tap to continue
            </button>
          ) : status === 'offline' ? (
            <p className="border-b border-line bg-warning-50 px-4 py-2 text-[12.5px] text-warning-700">Offline: reconnecting…</p>
          ) : null}
          <div className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
            {rows.length === 0 ? (
              <p className="px-4 py-8 text-center text-[13px] text-ink-muted">No notifications yet.</p>
            ) : (
              <>
                {needsAction.length > 0 ? (
                  <h3 className="bg-canvas-muted px-4 py-1 text-[11px] font-bold uppercase tracking-wide text-ink-muted">Needs action</h3>
                ) : null}
                {rows.map((n, index) => (
                  <div key={n.id}>
                    {index === needsAction.length && needsAction.length > 0 && index < rows.length ? (
                      <h3 className="bg-canvas-muted px-4 py-1 text-[11px] font-bold uppercase tracking-wide text-ink-muted">Latest</h3>
                    ) : null}
                    <NotificationRow notification={n} channel="LIVE" compact onNavigate={() => setOpen(false)} />
                  </div>
                ))}
              </>
            )}
          </div>
          <div className="flex items-center justify-between border-t border-line px-3 py-2">
            <Button size="sm" variant="ghost" disabled={unreadCount === 0} onClick={() => void live.markRead({ all: true })}>
              Mark all read
            </Button>
            <Button size="sm" variant="secondary" onClick={() => { setOpen(false); navigate('/notifications'); }}>
              See all
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
