import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithAuth } from '../../../test/auth';
import * as api from '../api';
import * as stream from '../stream';
import { NotificationBell } from '../NotificationBell';
import { NotificationCentrePage } from '../NotificationCentrePage';
import { NotificationPage } from '../NotificationPage';
import { NotificationsProvider } from '../NotificationsProvider';
import { approvalNotification, infoNotification } from './fixtures';
import type { Notification, NotificationList } from '../types';

vi.mock('../api');
vi.mock('../stream', async importOriginal => ({
  ...(await importOriginal<typeof stream>()),
  startNotificationStream: vi.fn(),
  refreshAndResume: vi.fn(async () => true),
}));

let handlers: stream.StreamHandlers;
const controller = { stop: vi.fn(), resume: vi.fn(), setTopics: vi.fn() };

function list(items: Notification[], counts: Partial<NotificationList> = {}): NotificationList {
  return { items, unread_count: items.filter(n => !n.read_at).length, action_count: items.filter(n => n.kind === 'ACTION' && !n.resolved_at).length, last_seq: 20, node: 'main', ...counts };
}

function renderApp(route = '/') {
  return renderWithAuth(
    <NotificationsProvider>
      <NotificationBell />
      <Routes>
        <Route path="/notifications" element={<NotificationCentrePage />} />
        <Route path="/notifications/:id" element={<NotificationPage />} />
        <Route path="*" element={<p>Home</p>} />
      </Routes>
    </NotificationsProvider>,
    { role: 'MANAGER', route },
  );
}

const hello = (fresh = true, counts = { unread_count: 2, action_count: 1 }) =>
  act(() => handlers.onHello({ node: 'main', last_seq: 20, ...counts }, fresh));

describe('Notification bell, toasts and centre (design 9)', () => {
  beforeEach(() => {
    vi.mocked(stream.startNotificationStream).mockImplementation((h) => { handlers = h; return controller; });
    vi.mocked(api.listNotifications).mockResolvedValue(list([approvalNotification(), infoNotification()]));
    vi.mocked(api.markNotificationsRead).mockResolvedValue({ unread_count: 0 });
    vi.mocked(api.markNotificationsDelivered).mockResolvedValue(undefined);
  });
  afterEach(() => vi.clearAllMocks());

  it('shows the unread count on the bell ("9+" above nine) and loads the list on a fresh hello', async () => {
    renderApp();
    await hello();
    await waitFor(() => expect(screen.getByTestId('bell-count')).toHaveTextContent('2'));
    expect(screen.getByRole('button', { name: 'Notifications: 2 unread, 1 need action' })).toBeInTheDocument();
    expect(api.listNotifications).toHaveBeenCalledWith({ limit: 50 });
    vi.mocked(api.listNotifications).mockResolvedValue(list([approvalNotification(), infoNotification()], { unread_count: 12, action_count: 3 }));
    await hello(false, { unread_count: 12, action_count: 3 });
    expect(screen.getByTestId('bell-count')).toHaveTextContent('9+');
  });

  it('a page load reads the list once: the first hello is covered by the read on mount (QA 2026-12-10)', async () => {
    renderApp();
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(1));
    await hello(); // last_seq 20 = the list's last_seq
    await act(async () => { await Promise.resolve(); });
    expect(api.listNotifications).toHaveBeenCalledTimes(1);
    // A reconnect (Last-Event-ID) reads again, as before.
    await hello(false);
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(2));
  });

  it('a change between the read on mount and the first hello is not missed: the list is read again', async () => {
    vi.mocked(api.listNotifications).mockResolvedValueOnce(list([approvalNotification()], { last_seq: 19 }));
    renderApp();
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(1));
    await hello(); // hello says 20: one change after the read
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(2));
  });

  it('the panel lists "Needs action" first with the buttons, then the latest; Mark all read and See all', async () => {
    const { router } = renderApp();
    await hello();
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: /^Notifications:/ }));
    const panel = await screen.findByRole('dialog', { name: 'Notifications' });
    const rows = await within(panel).findAllByTestId('notification-row');
    expect(rows.map(r => r.getAttribute('aria-label'))).toEqual(['Approval needed: REQ-000007 (Upper Kitchen)', 'Below zero: Ghee at Main Store']);
    expect(within(panel).getByText('Needs action')).toBeInTheDocument();
    expect(within(rows[0]!).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Mark all read' }));
    expect(api.markNotificationsRead).toHaveBeenCalledWith({ all: true });
    await waitFor(() => expect(screen.queryByTestId('bell-count')).not.toBeInTheDocument());
    await userEvent.click(within(panel).getByRole('button', { name: 'See all' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/notifications'));
  });

  it('a new approval arriving live shows a toast with its buttons and raises the counts; when resolved elsewhere it shows the outcome', async () => {
    vi.mocked(api.listNotifications).mockResolvedValue(list([]));
    renderApp();
    await hello(true, { unread_count: 0, action_count: 0 });
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalled());
    const fresh = approvalNotification({ id: 'n-live', seq: 21 });
    await act(() => handlers.onNotification(fresh));
    const toasts = screen.getByRole('region', { name: 'New notifications' });
    expect(within(toasts).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByTestId('bell-count')).toHaveTextContent('1');
    expect(api.markNotificationsDelivered).toHaveBeenCalledWith(['n-live']);
    await act(() => handlers.onNotification({ ...fresh, seq: 22, actions: [], resolved_at: '2026-12-10T05:42:00.000Z',
      resolution: { outcome: 'APPROVED', by_name: 'Ali', at: '2026-12-10T05:42:00.000Z' } }));
    expect(within(toasts).getByText('Approved by Ali · 10:42')).toBeInTheDocument();
    expect(within(toasts).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    await userEvent.click(within(toasts).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('region', { name: 'New notifications' })).not.toBeInTheDocument();
    // An older version arriving late changes nothing.
    await act(() => handlers.onNotification(fresh));
    expect(screen.getByTestId('bell-count')).toHaveTextContent('1');
  });

  it('paused live alerts: a dot on the bell and "tap to continue" refreshes and reconnects', async () => {
    renderApp();
    await hello();
    await act(() => handlers.onStatus('paused'));
    expect(screen.getByTestId('bell-paused')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /live alerts paused/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Live alerts paused, tap to continue' }));
    expect(stream.refreshAndResume).toHaveBeenCalled();
  });

  it('the centre has tabs Needs action / Unread / All and follows live changes', async () => {
    vi.mocked(api.listNotifications).mockImplementation(async options =>
      list(options?.filter === 'action' ? [approvalNotification()] : [approvalNotification(), infoNotification()]));
    renderApp('/notifications');
    await hello(false);
    expect(await screen.findByRole('tab', { name: /Needs action/ })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findAllByTestId('notification-row')).toHaveLength(1);
    expect(api.listNotifications).toHaveBeenCalledWith({ filter: 'action', limit: 50 });
    await act(() => handlers.onNotification(approvalNotification({ seq: 30, actions: [], resolved_at: '2026-12-10T05:42:00.000Z',
      resolution: { outcome: 'REJECTED', by_name: 'Owner', at: '2026-12-10T05:42:00.000Z' } })));
    expect(await screen.findByText('Rejected by Owner · 10:42')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'All' }));
    await waitFor(() => expect(screen.getAllByTestId('notification-row')).toHaveLength(2));
    expect(api.listNotifications).toHaveBeenLastCalledWith({ filter: 'all', limit: 50 });
  });

  it('the centre shows an empty state and an error state with retry', async () => {
    // The provider loads the bell list too; only the centre's "Needs action" tab is empty here.
    vi.mocked(api.listNotifications).mockImplementation(async options => (options?.filter === 'action' ? list([]) : list([infoNotification()])));
    renderApp('/notifications');
    expect(await screen.findByText('Nothing needs your action')).toBeInTheDocument();
    vi.mocked(api.listNotifications).mockRejectedValue(new Error('down'));
    await userEvent.click(screen.getByRole('tab', { name: 'Unread' }));
    expect(await screen.findByText("Couldn't load notifications")).toBeInTheDocument();
  });

  it('the notification page shows the waiting lines and the link to the record; not found says so', async () => {
    vi.mocked(api.getNotification).mockResolvedValueOnce(approvalNotification());
    const { unmount } = renderApp('/notifications/n-1');
    expect(await screen.findByText('Waiting for approval')).toBeInTheDocument();
    expect(screen.getByText('Chicken')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open demand' })).toHaveAttribute('href', '/stock/demands/req-7');
    unmount();
    const { ApiError } = await import('../../../lib/api-client');
    vi.mocked(api.getNotification).mockRejectedValueOnce(new ApiError(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found'));
    renderApp('/notifications/other');
    expect(await screen.findByText('This notification does not exist or is no longer for you.')).toBeInTheDocument();
  });

  it('shows the unread count from a normal request on mount even when the stream never connects', async () => {
    renderApp();
    await act(() => handlers.onStatus('offline'));
    await waitFor(() => expect(screen.getByTestId('bell-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('bell-paused')).toBeInTheDocument();
    expect(api.listNotifications).toHaveBeenCalledWith({ limit: 50 });
  });

  it('reloads the list on every reconnect (hello)', async () => {
    renderApp();
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(1));
    await hello(false);
    await waitFor(() => expect(api.listNotifications).toHaveBeenCalledTimes(2));
  });

  it('renders nothing outside the provider (screens rendered alone)', () => {
    renderWithAuth(<NotificationBell />);
    expect(screen.queryByRole('button', { name: /^Notifications/ })).not.toBeInTheDocument();
  });
});
