import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearSession, setAccessToken } from '../../../lib/api-client';
import { errorResponse, jsonResponse, renderWithAuth } from '../../../test/auth';
import { NotificationRow } from '../NotificationRow';
import { approvalNotification, demandWaiting } from './fixtures';
import type { Requisition } from '../../stock/demands/types';

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }

/** fetch stub: GET the demand answers `demands` in turn; POST decisions answers `decision`. */
function stubApi(demands: Requisition[], decision: () => Response) {
  const calls: Call[] = [];
  let next = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/inventory/requisitions/req-7' && method === 'GET') return jsonResponse(demands[Math.min(next++, demands.length - 1)]);
    if (url === '/api/inventory/requisitions/req-7/decisions') return decision();
    return new Response('', { status: 404 });
  }));
  return calls;
}

const decisionsCalls = (calls: Call[]) => calls.filter(c => c.url.endsWith('/decisions'));

describe('In-app Approve / Reject from a notification (design 4.2, 4.3)', () => {
  beforeEach(() => setAccessToken('token-1'));
  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  it('one tap approves every waiting line at the requested quantity through the normal API, with the notification headers', async () => {
    const calls = stubApi([demandWaiting()], () => jsonResponse(demandWaiting([])));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved')).toBeInTheDocument();
    const [post] = decisionsCalls(calls);
    expect(post!.method).toBe('POST');
    expect(post!.headers).toMatchObject({ 'X-Notification-Id': 'n-1', 'X-Notification-Channel': 'CENTRE', Authorization: 'Bearer token-1' });
    expect(post!.body).toEqual({ lines: [
      { line_id: 'line-1', decision: 'APPROVE', approved_quantity: '12.000000' },
      { line_id: 'line-2', decision: 'APPROVE', approved_quantity: '12.000000' },
    ] });
  });

  it('when the waiting lines changed, shows the fresh list and approves them on "Approve these"', async () => {
    const calls = stubApi([demandWaiting(['line-1', 'line-2', 'line-3'])], () => jsonResponse(demandWaiting([])));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="LIVE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('The waiting lines changed. Waiting now:')).toBeInTheDocument();
    expect(screen.getByText(/Rice/)).toBeInTheDocument();
    expect(decisionsCalls(calls)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Approve these' }));
    expect(await screen.findByText('Approved')).toBeInTheDocument();
    expect((decisionsCalls(calls)[0]!.body as { lines: { line_id: string }[] }).lines.map(l => l.line_id)).toEqual(['line-1', 'line-2', 'line-3']);
  });

  it('a second approver (or a lost answer) gets the outcome, not an error: "Already approved by Ali · time"', async () => {
    stubApi([demandWaiting(), demandWaiting([])], () => errorResponse(409, 'ALREADY_DECIDED', {
      lines: [{ line_id: 'line-1', decision: 'APPROVE', approved_quantity: '12', decided_by_name: 'Ali', decided_at: '2026-12-10T05:42:00.000Z' }],
    }));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Already approved by Ali · 10:42')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('the person\'s own earlier tap simply shows "Approved"', async () => {
    stubApi([demandWaiting(), demandWaiting([])], () => errorResponse(409, 'ALREADY_DECIDED', {
      lines: [{ line_id: 'line-1', decision: 'APPROVE', approved_quantity: '12', decided_by_name: 'Bilal Khan', decided_at: '2026-12-10T05:42:00.000Z' }],
    }));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved')).toBeInTheDocument();
  });

  it.each([
    ['LINE_ALREADY_CLOSED', 'Line closed by the store', demandWaiting(['line-2'])],
    ['APPROVAL_NOT_NEEDED', 'No longer needs approval', demandWaiting(['line-2'])],
    ['REQUISITION_STATUS_CONFLICT', 'Demand cancelled', demandWaiting([], { status: 'CANCELLED' })],
  ] as const)('%s is shown as ALREADY_DONE ("%s"), with what still waits', async (code, text, after) => {
    stubApi([demandWaiting(), after], () => errorResponse(409, code));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    if (after.status === 'OPEN') expect(screen.getByText('1 more waiting')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
  });

  it('nothing waits any more when the tap happens: the outcome, and no decisions call', async () => {
    const calls = stubApi([demandWaiting([], { status: 'SENT' })], () => jsonResponse({}));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Demand sent')).toBeInTheDocument();
    expect(decisionsCalls(calls)).toHaveLength(0);
  });

  it('a removed permission answers 403: "You can no longer approve this"', async () => {
    stubApi([demandWaiting()], () => errorResponse(403, 'FORBIDDEN'));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('You can no longer approve this')).toBeInTheDocument();
  });

  it('Reject asks for a reason (required) and rejects every waiting line with it', async () => {
    const calls = stubApi([demandWaiting()], () => jsonResponse(demandWaiting([])));
    renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject REQ-000007' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await within(dialog).findByText('A rejection needs a reason.')).toBeInTheDocument();
    expect(decisionsCalls(calls)).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Not on the menu today');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    expect(decisionsCalls(calls)[0]!.body).toEqual({ lines: [
      { line_id: 'line-1', decision: 'REJECT', reason: 'Not on the menu today' },
      { line_id: 'line-2', decision: 'REJECT', reason: 'Not on the menu today' },
    ] });
  });

  it('shows no buttons without requisition.approve, for more than 10 lines (no actions), or once resolved (the outcome instead)', async () => {
    stubApi([demandWaiting()], () => jsonResponse({}));
    const { unmount } = renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { permissions: ['requisition.view'] });
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    unmount();
    const second = renderWithAuth(<NotificationRow notification={approvalNotification({ actions: [] })} channel="CENTRE" />, { role: 'MANAGER' });
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    second.unmount();
    renderWithAuth(
      <NotificationRow
        notification={approvalNotification({ resolved_at: '2026-12-10T05:42:00.000Z', actions: [], resolution: { outcome: 'APPROVED', by_name: 'Ali', at: '2026-12-10T05:42:00.000Z' } })}
        channel="CENTRE"
      />,
      { role: 'MANAGER' },
    );
    expect(screen.getByText('Approved by Ali · 10:42')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('the title opens the record and marks it read (outside the provider it only navigates)', async () => {
    stubApi([demandWaiting()], () => jsonResponse({}));
    const { router } = renderWithAuth(<NotificationRow notification={approvalNotification()} channel="CENTRE" />, { role: 'MANAGER' });
    await userEvent.click(screen.getByRole('button', { name: 'Approval needed: REQ-000007 (Upper Kitchen)' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/stock/demands/req-7'));
  });

  it('a forged link opens the notification centre instead (design 2.2, 8c)', async () => {
    stubApi([demandWaiting()], () => jsonResponse({}));
    const { router } = renderWithAuth(
      <NotificationRow notification={approvalNotification({ link: '//evil.example/login' })} channel="CENTRE" />, { role: 'MANAGER' },
    );
    await userEvent.click(screen.getByRole('button', { name: 'Approval needed: REQ-000007 (Upper Kitchen)' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/notifications'));
  });
});
