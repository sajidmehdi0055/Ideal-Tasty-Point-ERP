import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { clearSession, setAccessToken } from '../../../lib/api-client';
import { jsonResponse, renderWithAuth } from '../../../test/auth';
import { NotificationPage } from '../NotificationPage';
import { approvalNotification, demandWaiting } from './fixtures';

/** The landing page of a tapped phone notification (P1b): `?via=push&do=reject|approve`. */
function stub() {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url === '/api/notifications/n-1') return jsonResponse(approvalNotification());
    if (url === '/api/inventory/requisitions/req-7' && method === 'GET') return jsonResponse(demandWaiting());
    if (url === '/api/inventory/requisitions/req-7/decisions') return jsonResponse(demandWaiting([]));
    return new Response('', { status: 404 });
  }));
  return calls;
}

const page = (route: string) => renderWithAuth(
  <Routes><Route path="/notifications/:id" element={<NotificationPage />} /></Routes>, { role: 'MANAGER', route },
);

describe('notification landing from a phone notification (P1b)', () => {
  beforeEach(() => setAccessToken('token-1'));
  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
  });

  it('Reject on the phone opens the reason dialog at once, with the fresh lines', async () => {
    stub();
    page('/notifications/n-1?via=push&do=reject');
    expect(await screen.findByRole('dialog', { name: /Reject/ })).toBeInTheDocument();
  });

  it('iPhone / Approve without a token: the lines and one tap on Approve, sent as channel PUSH', async () => {
    const calls = stub();
    page('/notifications/n-1?via=push&do=approve');
    expect(await screen.findByText('Check the lines below, then tap Approve.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.some(c => c.url.endsWith('/decisions'))).toBe(true));
    expect(calls.find(c => c.url.endsWith('/decisions'))!.headers).toMatchObject({ 'X-Notification-Id': 'n-1', 'X-Notification-Channel': 'PUSH' });
  });
});
