import { NotificationRow } from './NotificationRow';
import type { Notification } from './types';

/**
 * Toasts for new alerts (design 9): bottom right on desktop, top on a phone.
 * An ACTION notification stays until dismissed and carries its buttons; an
 * INFO one goes after 10 seconds (the provider removes it). A toast follows
 * live changes: once resolved it shows the outcome instead of the buttons.
 */
export function NotificationToasts({ notifications, onDismiss }: { notifications: Notification[]; onDismiss: (id: string) => void }) {
  if (notifications.length === 0) return null;
  return (
    <section
      aria-label="New notifications"
      className="pointer-events-none fixed inset-x-2 top-2 z-50 flex flex-col gap-2 md:inset-x-auto md:bottom-4 md:right-4 md:top-auto md:w-[380px]"
    >
      {notifications.slice(-3).map(n => (
        <div key={n.id} className="pointer-events-auto relative overflow-hidden rounded-card border border-line bg-canvas shadow-dropdown">
          <NotificationRow notification={n} channel="LIVE" compact onNavigate={() => onDismiss(n.id)} />
          <div className="flex justify-end border-t border-line px-3 py-1">
            <button type="button" onClick={() => onDismiss(n.id)} className="text-[12px] font-semibold text-ink-muted hover:text-ink">
              Dismiss
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
