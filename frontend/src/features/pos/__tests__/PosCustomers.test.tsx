import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { NotificationPage } from '../../notifications/NotificationPage';
import type { Notification } from '../../notifications/types';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { CreditApprovalsPage } from '../pay/CreditApprovalsPage';
import { renderCustomers } from './customer-routes';
import {
  ALI,
  ALI_ADVANCE,
  bill,
  CARD,
  CASH,
  COLLECTION_RECEIPT,
  collection,
  creditRequest,
  customer,
  customerDetail,
  json,
} from './pos3-fixtures';

/* Customers and credit approvals (docs/engineering/pos-3-contract.md 9, 13.8, 14.3). */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Customers (13.8)', () => {
  it('the list shows the outstanding, or "Outstanding 0 · Advance Rs X" when the balance is below zero; edit / add only with customer.credit.manage', async () => {
    stubApi({
      'GET /api/pos/customers': () => json([ALI, customer({ id: 'cu2', name: 'Bilal Store', phone: '0321-7654321', outstanding: '0.00', advance: '300.00', available_credit: '1300.00' })]),
      'GET /api/pos/customers/cu1': () => json(customerDetail()),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'CASHIER', route: '/pos/customers' });
    const table = await screen.findByRole('table', { name: 'Customers' });
    expect(within(screen.getByTestId('customer-cu1')).getByTestId('outstanding')).toHaveTextContent('Rs 600');
    expect(within(screen.getByTestId('customer-cu2')).getByTestId('advance')).toHaveTextContent('Outstanding 0 · Advance Rs 300');
    expect(table).toBeInTheDocument();
    // A Cashier: no Add, no Edit, no Opening balance; Receive payment yes.
    expect(screen.queryByRole('button', { name: '+ Customer' })).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    const page = await screen.findByRole('region', { name: 'Customer' });
    await within(page).findByTestId('customer-detail');
    expect(within(page).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(page).queryByRole('button', { name: 'Opening balance' })).not.toBeInTheDocument();
    expect(within(page).getByRole('button', { name: 'Receive payment' })).toBeInTheDocument();
  });

  it('Opening balance is offered only while the customer has no ledger entry (MINOR-1); a negative running balance reads "Advance Rs X"', async () => {
    stubApi({
      'GET /api/pos/customers': () => json([ALI, customer({ id: 'cu3', name: 'New Customer', phone: '0333-0000000', outstanding: '0.00', available_credit: '1000.00', opening_balance_allowed: true, has_opening_balance: false })]),
      'GET /api/pos/customers/cu1': () =>
        json(customerDetail({ ...ALI_ADVANCE, ledger: [{ entry_no: 3, kind: 'COLLECTION', amount: '-900.00', balance_after: '-300.00', bill_number: null, order_number: null, collection_number: 45, credit_request_number: null, note: null, created_by_name: 'Sana Riaz', created_at: '2026-12-13T12:05:00.000Z' }] })),
      'GET /api/pos/customers/cu3': () => json(customerDetail({ ...customer({ id: 'cu3', name: 'New Customer', opening_balance_allowed: true }), ledger: [] })),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'MANAGER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    let page = await screen.findByRole('region', { name: 'Customer' });
    await within(page).findByTestId('customer-detail');
    expect(within(page).queryByRole('button', { name: 'Opening balance' })).not.toBeInTheDocument();
    await user.click(within(page).getByRole('tab', { name: 'Udhaar ka khata' }));
    expect(within(page).getByTestId('ledger-3')).toHaveTextContent('Collection 45');
    expect(within(within(page).getByTestId('ledger-3')).getByTestId('balance-after')).toHaveTextContent('Advance Rs 300');
    // The API's COLLECTION amount is negative (integration §20): shown once with a minus, never "−Rs -900".
    expect(within(page).getByTestId('ledger-3')).toHaveTextContent('−Rs 900');
    expect(within(page).getByTestId('ledger-3')).not.toHaveTextContent('Rs -900');
    await user.click(within(page).getByRole('button', { name: '← Customers' }));
    await user.click(within(await screen.findByTestId('customer-cu3')).getByRole('button', { name: 'New Customer' }));
    page = await screen.findByRole('region', { name: 'Customer' });
    expect(await within(page).findByRole('button', { name: 'Opening balance' })).toBeInTheDocument();
  });

  it('ledger "Load more" pages with the server\'s opaque X-Next-Cursor (integration §20): the first reads one page more without a cursor, the next sends the cursor', async () => {
    const entry = (n: number) => ({ entry_no: n, kind: 'CHARGE' as const, amount: '10.00', balance_after: `${n * 10}.00`, bill_number: n, order_number: n, collection_number: null, credit_request_number: null, note: null, created_by_name: 'Sana Riaz', created_at: '2026-12-12T10:00:00.000Z' });
    const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => entry(from - i));
    const api = stubApi({
      'GET /api/pos/customers': () => json([ALI]),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ ledger: range(50, 31) })),
      'GET /api/pos/customers/cu1/ledger': ({ url }) =>
        url.searchParams.get('cursor') === null
          ? new Response(JSON.stringify(range(50, 11)), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Next-Cursor': 'WzExXQ' } })
          : json(range(10, 1)),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'CASHIER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    const page = await screen.findByRole('region', { name: 'Customer' });
    await user.click(await within(page).findByRole('tab', { name: 'Udhaar ka khata' }));
    await within(page).findByTestId('ledger-31');
    await user.click(within(page).getByRole('button', { name: 'Load more entries' }));
    await within(page).findByTestId('ledger-11');
    let calls = api.calls('GET', '/api/pos/customers/cu1/ledger');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('limit')).toBe('40');
    expect(calls[0]!.url.searchParams.has('cursor')).toBe(false);
    expect(within(page).getAllByTestId(/^ledger-\d+$/)).toHaveLength(40);
    await user.click(within(page).getByRole('button', { name: 'Load more entries' }));
    await within(page).findByTestId('ledger-1');
    calls = api.calls('GET', '/api/pos/customers/cu1/ledger');
    expect(calls[1]!.url.searchParams.get('cursor')).toBe('WzExXQ');
    expect(calls[1]!.url.searchParams.get('limit')).toBe('20');
    expect(within(page).queryByRole('button', { name: 'Load more entries' })).not.toBeInTheDocument();
  });

  it('edit asks "This change is recorded" before saving credit allowed / limit; switching credit off with an advance shows "Advance Rs X cannot be used while credit is off"', async () => {
    const api = stubApi({
      'GET /api/pos/customers': () => json([ALI_ADVANCE]),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ ...ALI_ADVANCE })),
      'PATCH /api/pos/customers/cu1': () => json({ ...ALI_ADVANCE, credit_allowed: false, available_credit: '0.00' }),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'MANAGER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    const page = await screen.findByRole('region', { name: 'Customer' });
    await user.click(await within(page).findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Ali Traders' });
    expect(within(form).queryByTestId('advance-blocked')).not.toBeInTheDocument();
    await user.click(within(form).getByLabelText('Credit allowed (udhaar)'));
    expect(within(form).getByTestId('advance-blocked')).toHaveTextContent('Advance Rs 300 cannot be used while credit is off.');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByTestId('credit-confirm')).toHaveTextContent('This change is recorded');
    expect(api.calls('PATCH', '/api/pos/customers/cu1')).toHaveLength(0);
    await user.click(within(form).getByRole('button', { name: 'Yes, save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/customers/cu1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/customers/cu1')[0]!.body).toEqual({ credit_allowed: false });
    // The drawer now shows the note too (the API returns the advance).
    expect(await within(await screen.findByRole('region', { name: 'Customer' })).findByTestId('advance-blocked')).toBeInTheDocument();
  });

  it('receive payment: above the outstanding shows "Rs X more than the outstanding will be kept as advance"; one POST with an Idempotency-Key; the collection receipt prints', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    let received = false;
    const api = stubApi({
      'GET /api/pos/customers': () => json([ALI]),
      'GET /api/pos/customers/cu1': () => json(customerDetail(received ? { ...ALI_ADVANCE } : {})),
      'GET /api/pos/payment-methods': () => json([CASH, CARD]),
      'POST /api/pos/customers/cu1/collections': () => (received = true) && json({ collection: collection(), receipt: COLLECTION_RECEIPT, customer: ALI_ADVANCE }, 201),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'CASHIER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    await user.click(await within(await screen.findByRole('region', { name: 'Customer' })).findByRole('button', { name: 'Receive payment' }));
    const dialog = screen.getByRole('dialog', { name: 'Receive payment · Ali Traders' });
    await within(dialog).findByRole('button', { name: 'Cash' });
    await user.type(within(dialog).getByLabelText(/^Amount\*?$/), '900');
    expect(within(dialog).getByTestId('advance-line')).toHaveTextContent('Rs 300 more than the outstanding will be kept as advance');
    await user.type(within(dialog).getByLabelText(/Amount given/), '1000');
    expect(within(dialog).getByTestId('collection-change')).toHaveTextContent('Change due Rs 100');
    await user.click(within(dialog).getByRole('button', { name: 'Receive Rs 900' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/customers/cu1/collections')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/customers/cu1/collections')[0]!.body).toEqual({ method_id: 'm-cash', amount: '900.00', tendered: '1000.00' });
    const headers = api.fetchMock.mock.calls.find(([input]) => String(input).includes('/collections'))![1]!.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    // The page shows the new balance at once.
    expect(screen.getByTestId('detail-advance')).toHaveTextContent('Rs 300');
  });

  it('a customer with credit off can pay at most the outstanding (no advance)', async () => {
    const off = customer({ credit_allowed: false, available_credit: '0.00' });
    stubApi({
      'GET /api/pos/customers': () => json([off]),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ ...off })),
      'GET /api/pos/payment-methods': () => json([CASH]),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'CASHIER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    await user.click(await within(await screen.findByRole('region', { name: 'Customer' })).findByRole('button', { name: 'Receive payment' }));
    const dialog = screen.getByRole('dialog', { name: 'Receive payment · Ali Traders' });
    await within(dialog).findByRole('button', { name: 'Cash' });
    await user.type(within(dialog).getByLabelText(/^Amount\*?$/), '900');
    expect(within(dialog).queryByTestId('advance-line')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/can pay at most the outstanding \(Rs 600\)/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Receive Rs 900' })).toBeDisabled();
  });
});

describe('Credit approvals (13.8, 9.2)', () => {
  it('lists pending requests with their figures; Approve sends the decision; 409 ALREADY_DECIDED is shown as the outcome', async () => {
    let decided = 0;
    const api = stubApi({
      'GET /api/pos/credit-requests': () => json([creditRequest(), creditRequest({ id: 'cr13', request_number: 13, token_no: 24 })]),
      'POST /api/pos/credit-requests/cr12/decision': () => {
        decided += 1;
        return json({ credit_request: creditRequest({ status: 'APPROVED', decided_by_name: 'Bilal Khan', decided_at: '2026-12-13T12:10:00.000Z', bill_id: 'b1201' }), bill: bill(), receipt: null });
      },
      'POST /api/pos/credit-requests/cr13/decision': () =>
        apiError(409, 'ALREADY_DECIDED', 'decided', { credit_request: creditRequest({ id: 'cr13', request_number: 13, status: 'APPROVED', decided_by_name: 'Imran', decided_at: '2026-12-13T05:42:00.000Z' }) }),
    });
    const user = userEvent.setup();
    renderWithAuth(<CreditApprovalsPage />, { role: 'MANAGER', route: '/pos/credit-approvals' });
    const card = await screen.findByRole('article', { name: 'Credit request CR-12' });
    expect(card).toHaveTextContent('Ali Traders');
    expect(card).toHaveTextContent('Over byRs 700');
    expect(card).toHaveTextContent('Outstanding beforeRs 600');
    expect(card).toHaveTextContent('LimitRs 1,000');
    expect(card).toHaveTextContent('“Regular customer, pays on Friday”');
    await user.click(within(card).getByRole('button', { name: 'Approve Rs 1,100' }));
    expect(await within(card).findByTestId('decision-result')).toHaveTextContent('Approved · Bill 1201');
    expect(decided).toBe(1);
    expect(api.calls('POST', '/api/pos/credit-requests/cr12/decision')[0]!.body).toEqual({ decision: 'APPROVE' });

    const other = screen.getByRole('article', { name: 'Credit request CR-13' });
    await user.click(within(other).getByRole('button', { name: 'Approve Rs 1,100' }));
    expect(await within(other).findByTestId('decision-result')).toHaveTextContent('Already approved by Imran · 10:42');
  });

  it('409 CREDIT_REQUEST_STALE shows the new figures and "Ask the cashier to send it again" (M-1); Reject sends the note', async () => {
    const api = stubApi({
      'GET /api/pos/credit-requests': () => json([creditRequest(), creditRequest({ id: 'cr13', request_number: 13 })]),
      'POST /api/pos/credit-requests/cr12/decision': () =>
        apiError(409, 'CREDIT_REQUEST_STALE', 'stale', { reason: 'BALANCE_OR_LIMIT_CHANGED', outstanding_now: '900.00', advance_now: '0.00', credit_limit_now: '1000.00', over_by_now: '1000.00' }),
      'POST /api/pos/credit-requests/cr13/decision': () => json({ credit_request: creditRequest({ id: 'cr13', request_number: 13, status: 'REJECTED', decided_by_name: 'Bilal Khan', decision_note: 'Too much' }) }),
    });
    const user = userEvent.setup();
    renderWithAuth(<CreditApprovalsPage />, { role: 'MANAGER', route: '/pos/credit-approvals' });
    const card = await screen.findByRole('article', { name: 'Credit request CR-12' });
    await user.click(within(card).getByRole('button', { name: 'Approve Rs 1,100' }));
    const stale = await within(card).findByTestId('stale-panel');
    expect(stale).toHaveTextContent('Ask the cashier to send it again');
    expect(stale).toHaveTextContent('outstanding Rs 900 · limit Rs 1,000 · over by Rs 1,000');
    expect(within(card).queryByRole('button', { name: 'Approve Rs 1,100' })).not.toBeInTheDocument();

    const other = screen.getByRole('article', { name: 'Credit request CR-13' });
    await user.click(within(other).getByRole('button', { name: 'Reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject CR-13' });
    await user.type(within(dialog).getByLabelText('Note for the cashier (optional)'), 'Too much');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/credit-requests/cr13/decision')[0]!.body).toEqual({ decision: 'REJECT', note: 'Too much' }));
  });

  it('the phone push (/notifications/<id>?via=push&do=approve) reads the request fresh and never approves on load (M-2); Approve then sends the P1a headers', async () => {
    const notification: Notification = {
      id: 'n-cr', seq: 21, event_type: 'pos.credit_approval_needed', kind: 'ACTION', title: 'Credit approval: CR-12', body: 'Ali Traders · Token 23 · Sana Riaz at POS 1',
      link: '/pos/credit-approvals?open=cr12', actions: ['APPROVE', 'REJECT'], entity_type: 'POS_CREDIT_REQUEST', entity_id: 'cr12',
      payload: { request_id: 'cr12', request_number: 12, customer_name: 'Ali Traders', bill_total: '1700.00', credit_amount: '1100.00', outstanding_before: '600.00', advance_before: '0.00', credit_limit: '1000.00', over_by: '700.00', note: null },
      occurrences: 1, escalation_step: 0, created_at: '2026-12-13T11:52:00.000Z', updated_at: '2026-12-13T11:52:00.000Z', read_at: null, acted_at: null, resolved_at: null, resolution: null,
    };
    const api = stubApi({
      'GET /api/notifications/n-cr': () => json(notification),
      'GET /api/pos/credit-requests/cr12': () => json(creditRequest({ outstanding_before: '600.00' })),
      'POST /api/pos/credit-requests/cr12/decision': () => json({ credit_request: creditRequest({ status: 'APPROVED', decided_by_name: 'Bilal Khan' }), bill: bill(), receipt: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(
      <Routes>
        <Route path="/notifications/:id" element={<NotificationPage />} />
      </Routes>,
      { role: 'MANAGER', route: '/notifications/n-cr?via=push&do=approve' },
    );
    const card = await screen.findByRole('article', { name: 'Credit request CR-12' });
    expect(card).toHaveTextContent('These are the figures now. Check them, then tap Approve.');
    expect(api.calls('GET', '/api/pos/credit-requests/cr12')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/credit-requests/cr12/decision')).toHaveLength(0);
    // The row itself shows no second set of buttons.
    expect(screen.getAllByRole('button', { name: /^Approve/ })).toHaveLength(1);
    await user.click(within(card).getByRole('button', { name: 'Approve Rs 1,100' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/credit-requests/cr12/decision')).toHaveLength(1));
    const headers = api.fetchMock.mock.calls.find(([input]) => String(input).endsWith('/decision'))![1]!.headers as Record<string, string>;
    expect(headers).toMatchObject({ 'X-Notification-Id': 'n-cr', 'X-Notification-Channel': 'PUSH' });
  });
});
