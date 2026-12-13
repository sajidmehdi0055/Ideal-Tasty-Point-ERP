import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { approvalNotification } from '../../notifications/__tests__/fixtures';
import { NotificationRow } from '../../notifications/NotificationRow';
import { NotificationPage } from '../../notifications/NotificationPage';
import { ApprovalsPage } from '../approvals/ApprovalsPage';
import { DecisionPanel } from '../approvals/DecisionDialog';
import { approvalRequest, cancelRequest, FIGURES, NOW_FIGURES, pos5Order, refundRequest } from './pos5-fixtures';
import { Route, Routes } from 'react-router-dom';

/* POS-5 approvals (pos-5-contract 6.7, 7, 14.6): the approver decides in the app with fresh figures. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const withNow = (request = approvalRequest(), now: Partial<typeof NOW_FIGURES> = {}) => ({ ...request, now: { ...NOW_FIGURES, ...now } });

describe('Decision (7.2, 14.6)', () => {
  it('reads the request fresh and shows the bill now and after; Approve decides through the API with a note-less body', async () => {
    const stub = stubApi({
      'GET /api/pos/approval-requests/ar12': () => json(withNow(approvalRequest(), { figures: { ...FIGURES, bill_total: '2550.00' } })),
      'POST /api/pos/approval-requests/ar12/decision': () => json({ approval_request: approvalRequest({ status: 'APPROVED', decided_by_name: 'Bilal Khan' }), order: pos5Order() }),
    });
    const onDecided = vi.fn();
    renderWithAuth(<DecisionPanel requestId="ar12" onDecided={onDecided} />, { role: 'MANAGER' });
    const panel = await screen.findByTestId('decision-panel');
    expect(panel).toHaveTextContent('Discount · AR-12');
    expect(panel).toHaveTextContent('Token 23 · #1043 · POS 2 · asked by Sana Riaz');
    expect(within(panel).getByTestId('decision-summary')).toHaveTextContent('10 % on the order');
    expect(within(panel).getByTestId('decision-figures')).toHaveTextContent('DiscountRs 255Bill when askedRs 2,550Bill nowRs 2,550Bill afterRs 2,295');
    // Nothing is decided on load (no lock-screen money decision).
    expect(stub.calls('POST', '/api/pos/approval-requests/ar12/decision')).toHaveLength(0);
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(stub.calls('POST', '/api/pos/approval-requests/ar12/decision')[0]?.body).toEqual({ decision: 'APPROVE' });
    expect(within(panel).getByTestId('decision-result')).toHaveTextContent('Approved');
  });

  it('a cancel request shows each line\'s stage now and the "Unpaid bill printed" banner; Reject sends the note', async () => {
    const stub = stubApi({
      'GET /api/pos/approval-requests/ar13': () => json(withNow(cancelRequest(), { lines: [{ line_id: 'l1', label: '1 × Pizza Large', stage: 'AFTER_READY' }] })),
      'POST /api/pos/approval-requests/ar13/decision': () => json({ approval_request: cancelRequest({ status: 'REJECTED' }), order: pos5Order() }),
    });
    renderWithAuth(<DecisionPanel requestId="ar13" />, { role: 'OWNER' });
    const panel = await screen.findByTestId('decision-panel');
    expect(within(panel).getByTestId('decision-unpaid-print')).toHaveTextContent('Unpaid bill printed 21:05 for Rs 2,550 — the customer may have this bill.');
    expect(within(panel).getByRole('list', { name: 'Kitchen state now' })).toHaveTextContent('1 × Pizza Large — Ready — food made, kept as a spare');
    const user = userEvent.setup();
    await user.click(within(panel).getByRole('button', { name: 'Reject' }));
    await user.type(within(panel).getByLabelText('Note for the cashier (optional)'), 'Serve it');
    await user.click(within(panel).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/approval-requests/ar13/decision')[0]?.body).toEqual({ decision: 'REJECT', note: 'Serve it' }));
  });

  it('a refund request shows the requester\'s drawer; a stale request cannot be approved: "Mark stale" closes it STALE (21.8)', async () => {
    const stub = stubApi({
      'GET /api/pos/approval-requests/ar14': () => json(withNow(refundRequest(), { stale: true, drawer: '5465.00', figures: { ...FIGURES, refundable: '2550.00' } })),
      'POST /api/pos/approval-requests/ar14/decision': () => json({ approval_request: refundRequest({ status: 'STALE', decided_by_name: 'Bilal Khan' }), order: pos5Order() }),
    });
    const onDecided = vi.fn();
    renderWithAuth(<DecisionPanel requestId="ar14" onDecided={onDecided} />, { role: 'MANAGER' });
    const panel = await screen.findByTestId('decision-panel');
    expect(within(panel).getByTestId('decision-refund')).toHaveTextContent('Cash from POS 1 drawer (drawer now Rs 5,465)');
    expect(within(panel).getByTestId('decision-summary')).toHaveTextContent('Card 500 → cash');
    expect(within(panel).getByTestId('decision-stale')).toHaveTextContent('The order changed since it was asked — it cannot be approved');
    expect(within(panel).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Reject' })).toBeEnabled();
    await userEvent.click(within(panel).getByRole('button', { name: 'Mark stale' }));
    await waitFor(() => expect(onDecided).toHaveBeenCalled());
    expect(stub.calls('POST', '/api/pos/approval-requests/ar14/decision')[0]?.body).toEqual({ decision: 'MARK_STALE' });
    expect(within(panel).getByTestId('decision-result')).toHaveTextContent('Closed: the order changed. The cashier asks again with the new figures.');
    expect(within(panel).queryByRole('button', { name: 'Mark stale' })).not.toBeInTheDocument();
  });

  it('"Mark stale" on an order back as it was asked (409 APPROVAL_NOT_STALE) leaves the request open and reads it again (21.8)', async () => {
    const stub = stubApi({
      'GET /api/pos/approval-requests/ar14': () => json(withNow(refundRequest(), { stale: true })),
      'POST /api/pos/approval-requests/ar14/decision': () => apiError(409, 'APPROVAL_NOT_STALE', 'not stale', { approval_request: refundRequest() }),
    });
    renderWithAuth(<DecisionPanel requestId="ar14" />, { role: 'MANAGER' });
    const panel = await screen.findByTestId('decision-panel');
    await userEvent.click(within(panel).getByRole('button', { name: 'Mark stale' }));
    expect(await within(panel).findByTestId('decision-result')).toHaveTextContent(/The order is as it was asked again. Approve or reject the request.*The request stays open./);
    await waitFor(() => expect(stub.calls('GET', '/api/pos/approval-requests/ar14')).toHaveLength(2));
  });

  it('ALREADY_DECIDED is the outcome, APPROVAL_STALE closes it, the action\'s own 409 leaves it open', async () => {
    const answer = apiError(409, 'ALREADY_DECIDED', 'decided', { approval_request: approvalRequest({ status: 'APPROVED', decided_by_name: 'Imran Ahmed', decided_at: '2026-12-13T09:05:00.000Z' }) });
    const stub = stubApi({
      'GET /api/pos/approval-requests/ar12': () => json(withNow()),
      'POST /api/pos/approval-requests/ar12/decision': () => answer,
    });
    renderWithAuth(<DecisionPanel requestId="ar12" />, { role: 'MANAGER' });
    const panel = await screen.findByTestId('decision-panel');
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByTestId('decision-result')).toHaveTextContent('Already approved by Imran Ahmed · 14:05');
    expect(stub.calls('POST', '/api/pos/approval-requests/ar12/decision')).toHaveLength(1);
  });

  it('the action\'s own 409 (drawer) says the request stays open; APPROVAL_STALE says it closed', async () => {
    let answer = apiError(409, 'REFUND_EXCEEDS_DRAWER', 'drawer', { expected_cash: '300.00' });
    stubApi({
      'GET /api/pos/approval-requests/ar14': () => json(withNow(refundRequest())),
      'POST /api/pos/approval-requests/ar14/decision': () => answer,
    });
    renderWithAuth(<DecisionPanel requestId="ar14" />, { role: 'MANAGER' });
    const panel = await screen.findByTestId('decision-panel');
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByTestId('decision-result')).toHaveTextContent(/not that much cash in the drawer \(Rs 300\).*The request stays open/);
    answer = apiError(409, 'APPROVAL_STALE', 'stale', { approval_request: refundRequest({ status: 'STALE' }) });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByText(/The order changed; it cannot be approved/)).toBeInTheDocument();
  });

  it('nobody decides his own request', async () => {
    stubApi({ 'GET /api/pos/approval-requests/ar12': () => json(withNow(approvalRequest({ requested_by_name: 'Bilal Khan' }))) });
    renderWithAuth(<DecisionPanel requestId="ar12" />, { role: 'MANAGER' });
    const panel = await screen.findByTestId('decision-panel');
    expect(within(panel).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(panel).toHaveTextContent('You asked for this yourself. Another Owner or Manager decides it.');
  });
});

describe('Approvals page (14.1)', () => {
  it('lists the waiting requests and opens the decision dialog read fresh', async () => {
    const stub = stubApi({
      'GET /api/pos/approval-requests': () => json([approvalRequest(), cancelRequest()]),
      'GET /api/pos/approval-requests/ar13': () => json(withNow(cancelRequest())),
    });
    renderWithAuth(<ApprovalsPage />, { role: 'MANAGER', route: '/pos/approvals' });
    const row = await screen.findByTestId('approval-ar13');
    expect(row).toHaveTextContent('AR-13 · Cancel Rs 850');
    expect(row).toHaveTextContent('Unpaid bill printed');
    expect(screen.getByTestId('approval-ar12')).toHaveTextContent('AR-12 · Discount 10 %');
    await userEvent.click(within(row).getByRole('button', { name: 'Open AR-13' }));
    expect(await screen.findByTestId('decision-panel')).toHaveTextContent('Cancel · AR-13');
    expect(stub.calls('GET', '/api/pos/approval-requests')[0]?.url.searchParams.get('status')).toBe('PENDING');
  });

  it('opens without any approval code as "no access"', () => {
    stubApi({});
    renderWithAuth(<ApprovalsPage />, { permissions: ['pos.order.view'], route: '/pos/approvals' });
    expect(screen.getByText("You don't have access to Approvals")).toBeInTheDocument();
  });
});

describe('Approval notifications (11, 14.6)', () => {
  const notification = approvalNotification({
    id: 'n-ar12', event_type: 'pos.discount_approval_needed', title: 'Discount approval: AR-12', body: 'Token 23 · Ali at POS 2',
    link: '/pos/approvals?open=ar12', entity_type: 'POS_APPROVAL_REQUEST', entity_id: 'ar12', payload: { request_id: 'ar12', amount: '255.00' },
  });

  it("the row's Approve opens the decision dialog first (fresh read) and decides with the P1a headers", async () => {
    const stub = stubApi({
      'GET /api/pos/approval-requests/ar12': () => json(withNow()),
      'POST /api/pos/approval-requests/ar12/decision': () => json({ approval_request: approvalRequest({ status: 'APPROVED' }), order: pos5Order() }),
    });
    renderWithAuth(<NotificationRow notification={notification} channel="LIVE" />, { role: 'MANAGER' });
    // The buttons load with the posPay chunk (lazy).
    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }, { timeout: 8000 }));
    const panel = await screen.findByTestId('decision-panel');
    expect(stub.calls('POST', '/api/pos/approval-requests/ar12/decision')).toHaveLength(0);
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/approval-requests/ar12/decision')).toHaveLength(1));
    const init = stub.fetchMock.mock.calls.find(([input]) => String(input).endsWith('/decision'))?.[1] as RequestInit;
    expect(init.headers).toMatchObject({ 'X-Notification-Id': 'n-ar12', 'X-Notification-Channel': 'LIVE' });
  });

  it('the page of a tapped push reads the request fresh and never decides on load', async () => {
    const stub = stubApi({
      'GET /api/notifications/n-ar12': () => json(notification),
      'GET /api/pos/approval-requests/ar12': () => json(withNow()),
    });
    renderWithAuth(
      <Routes>
        <Route path="/notifications/:id" element={<NotificationPage />} />
      </Routes>,
      { role: 'MANAGER', route: '/notifications/n-ar12?via=push&do=approve' },
    );
    const panel = await screen.findByTestId('decision-panel', {}, { timeout: 8000 });
    expect(panel).toHaveTextContent('These are the figures now. Check them, then decide.');
    expect(stub.calls('POST', '/api/pos/approval-requests/ar12/decision')).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
  });
});
