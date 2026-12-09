import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, EmptyState, ErrorState, LoadingState, PageIntro } from '../../design-system/components';
import { BellIcon } from '../../design-system/icons';
import { ApiError } from '../../lib/api-client';
import { listNotifications } from './api';
import { NotificationRow } from './NotificationRow';
import { useNotifications } from './NotificationsProvider';
import { isOpenAction, type Notification, type NotificationFilter } from './types';

const TABS: { filter: NotificationFilter; label: string }[] = [
  { filter: 'action', label: 'Needs action' },
  { filter: 'unread', label: 'Unread' },
  { filter: 'all', label: 'All' },
];
const PAGE = 50;
/** "Load older" pages back beyond the default 30 days (design 9). */
const OLDER_DAYS = 3650;

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; items: Notification[]; more: boolean };

function matches(filter: NotificationFilter, n: Notification): boolean {
  if (filter === 'unread') return n.read_at === null;
  if (filter === 'action') return isOpenAction(n);
  return true;
}

/**
 * Notification centre `/notifications` (design 9): tabs Needs action (count),
 * Unread, All; newest first; "Load older". Rows follow live changes from the
 * stream (read elsewhere, resolved by another approver) and new ones appear on top.
 */
export function NotificationCentrePage() {
  const live = useNotifications();
  const [filter, setFilter] = useState<NotificationFilter>('action');
  const [state, setState] = useState<State>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setState({ status: 'loading' });
      try {
        const list = await listNotifications({ filter, limit: PAGE });
        if (!cancelled) setState({ status: 'live', items: list.items, more: list.items.length === PAGE });
      } catch (error) {
        if (!cancelled) setState({ status: 'error', message: error instanceof ApiError ? error.message : 'Something went wrong.' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [filter, reloadToken]);

  // The list as loaded, with each row's latest version from the stream, plus
  // notifications that arrived live and belong on this tab.
  const rows = useMemo(() => {
    if (state.status !== 'live') return [];
    const loaded = new Set(state.items.map(n => n.id));
    const fresh = (live?.items ?? []).filter(n => !loaded.has(n.id) && matches(filter, n)
      && (state.items.length === 0 || n.created_at > state.items[0]!.created_at));
    return [...fresh, ...state.items.map(n => {
      const newer = live?.byId.get(n.id);
      return newer && newer.seq > n.seq ? newer : n;
    })];
  }, [state, live, filter]);

  const loadOlder = useCallback(async () => {
    if (state.status !== 'live' || state.items.length === 0) return;
    setLoadingMore(true);
    try {
      const last = state.items[state.items.length - 1]!;
      const list = await listNotifications({ filter, beforeId: last.id, limit: PAGE, days: OLDER_DAYS });
      setState({ status: 'live', items: [...state.items, ...list.items], more: list.items.length === PAGE });
    } catch {
      // Kept as it is; the button stays to try again.
    } finally {
      setLoadingMore(false);
    }
  }, [state, filter]);

  const actionCount = live?.actionCount ?? 0;
  let body;
  if (state.status === 'loading') body = <LoadingState label="Loading notifications…" rows={5} />;
  else if (state.status === 'error') {
    body = <ErrorState title="Couldn't load notifications" message={state.message} onRetry={() => setReloadToken(t => t + 1)} />;
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon={<BellIcon />}
        title={filter === 'action' ? 'Nothing needs your action' : filter === 'unread' ? 'No unread notifications' : 'No notifications yet'}
        message="Approvals, demands ready to send, transfers arriving, counts to review and minus-stock alerts appear here as they happen."
      />
    );
  } else {
    body = (
      <>
        <div className="divide-y divide-line">
          {rows.map(n => <NotificationRow key={n.id} notification={n} channel="CENTRE" />)}
        </div>
        {state.more ? (
          <div className="flex justify-center border-t border-line p-3">
            <Button variant="secondary" size="sm" loading={loadingMore} onClick={() => void loadOlder()}>Load older</Button>
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageIntro
        title="Notifications"
        description="Alerts for you, live. Approve or reject demands here, or open the record."
        actions={live && live.unreadCount > 0 ? (
          <Button variant="secondary" onClick={() => void live.markRead({ all: true })}>Mark all read</Button>
        ) : undefined}
      />
      <div role="tablist" aria-label="Show" className="flex gap-1 border-b border-line">
        {TABS.map(tab => (
          <button
            key={tab.filter}
            type="button"
            role="tab"
            aria-selected={filter === tab.filter}
            onClick={() => setFilter(tab.filter)}
            className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-semibold ${
              filter === tab.filter ? 'border-primary-600 text-ink' : 'border-transparent text-ink-muted hover:text-ink'}`}
          >
            {tab.label}
            {tab.filter === 'action' && actionCount > 0 ? (
              <span className="ml-1.5 rounded-full bg-danger-50 px-1.5 text-[11px] font-bold text-danger-700">{actionCount}</span>
            ) : null}
          </button>
        ))}
      </div>
      <Card className="overflow-hidden p-0">{body}</Card>
    </div>
  );
}
