import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { NotificationRow } from '../NotificationRow';
import type { Notification } from '../types';
import { approvalNotification } from './fixtures';

/* POS-3 (pos-3-contract 9.2, 13.8, O-10): the in-app credit approval shows the payload's amounts and decides through the normal API. */

function creditNotification(overrides: Partial<Notification> = {}): Notification {
  return approvalNotification({
    id: 'n-cr', event_type: 'pos.credit_approval_needed', title: 'Credit approval: CR-12', body: 'Ali Traders · Token 23 · Sana Riaz at POS 1',
    link: '/pos/credit-approvals?open=cr12', entity_type: 'POS_CREDIT_REQUEST', entity_id: 'cr12',
    payload: {
      request_id: 'cr12', request_number: 12, customer_name: 'Ali Traders', order_number: 1043, token_no: 23, table_name: null, counter_name: 'POS 1',
      requested_by_name: 'Sana Riaz', bill_total: '1700.00', credit_amount: '1100.00', outstanding_before: '600.00', advance_before: '0.00',
      credit_limit: '1000.00', over_by: '700.00', note: 'Pays on Friday',
    },
    ...overrides,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('credit approval notification (in-app)', () => {
  it('shows the customer, the amounts and the note; Approve calls the decision with the P1a headers; a stale answer shows the new figures', async () => {
    const api = stubApi({
      'POST /api/pos/credit-requests/cr12/decision': () =>
        apiError(409, 'CREDIT_REQUEST_STALE', 'stale', { reason: 'BALANCE_OR_LIMIT_CHANGED', outstanding_now: '800.00', advance_now: '0.00', credit_limit_now: '1000.00', over_by_now: '900.00' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<NotificationRow notification={creditNotification()} channel="LIVE" />, { role: 'MANAGER' });
    const payload = await screen.findByTestId('credit-payload');
    expect(payload).toHaveTextContent('Ali Traders · credit Rs 1,100 of Rs 1,700 · outstanding Rs 600 · limit Rs 1,000 · over by Rs 700');
    expect(payload).toHaveTextContent('“Pays on Friday”');
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByTestId('stale-panel')).toHaveTextContent('outstanding Rs 800 · limit Rs 1,000 · over by Rs 900');
    const headers = api.fetchMock.mock.calls[0]![1]!.headers as Record<string, string>;
    expect(headers).toMatchObject({ 'X-Notification-Id': 'n-cr', 'X-Notification-Channel': 'LIVE' });
    expect(api.calls('POST', '/api/pos/credit-requests/cr12/decision')[0]!.body).toEqual({ decision: 'APPROVE' });
  });

  it('no buttons without pos.credit.approve; a resolved one shows only the outcome', async () => {
    stubApi({});
    const { unmount } = renderWithAuth(<NotificationRow notification={creditNotification()} channel="LIVE" />, { role: 'CASHIER' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument());
    unmount();
    renderWithAuth(
      <NotificationRow notification={creditNotification({ actions: [], resolved_at: '2026-12-13T05:42:00.000Z', resolution: { outcome: 'APPROVED', by_name: 'Imran', at: '2026-12-13T05:42:00.000Z' } })} channel="LIVE" />,
      { role: 'MANAGER' },
    );
    expect(screen.getByText('Approved by Imran · 10:42')).toBeInTheDocument();
    expect(screen.queryByTestId('credit-payload')).not.toBeInTheDocument();
  });
});
