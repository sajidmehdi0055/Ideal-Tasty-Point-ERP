import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { ApprovalsPage } from '../approvals/ApprovalsPage';
import { ApiError } from '../../../lib/api-client';
import { BLACKLIST_APPROVAL_TEXT as A, CUSTOMER_DELIVERY_TEXT as T, describeBlacklistApproverError, describeBlacklistError } from '../messages';
import { CustomerQuickAdd } from '../order/CustomerQuickAdd';
import { CustomersPage } from '../pay/CustomersPage';
import { RegisterBar } from '../pay/RegisterBar';
import type { ApprovalRequest, CustomerRow } from '../types';
import { counterCustomer } from './pos2-fixtures';
import { customer, customerDetail, json, shiftDetail } from './pos3-fixtures';
import { approvalRequest } from './pos5-fixtures';
import { DHA, GULBERG } from './pos4-fixtures';

/*
 * Mahir 1.11 amendment 1 (docs/engineering/mahir-1.11-customer-delivery-contract.md 13, PKQ-150): a Cashier's blacklist
 * waits for a Manager / Owner — the request (202), the counter password (1.8 approver popup), the Manager's direct set,
 * the waiting block (approve / withdraw), the approvals list with a BLACKLIST request (no order) and the quick-add tick.
 */

const SARA = counterCustomer({ id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101' });
const BAD: CustomerRow = customer({
  id: 'cu5', name: 'Faraz', phone: '0312 5550001', blacklisted: true, note: null,
  blacklist_reason: '3 dafa order le kar ghaib', blacklisted_by: 'user-manager', blacklisted_by_name: 'Bilal Khan', blacklisted_at: '2026-12-12T09:00:00.000Z',
});

function blacklistRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return approvalRequest({
    id: 'ar31', request_number: 31, kind: 'BLACKLIST', order: null, customer: { id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101' },
    bill_number: null, shift_counter_name: null, requested_by_name: 'Sana Riaz', reason: 'Fake order', action: { reason: 'Fake order' },
    summary: 'Blacklist: Sara Ahmed', unpaid_bill_printed: null, amount: '0.00', bill_total_before: '0.00', bill_total_after: '0.00',
    ...overrides,
  });
}

const bar = () => screen.getByRole('toolbar', { name: 'Register' });
const dialog = (name: string) => screen.getByRole('dialog', { name });

function barRoutes(routes: Record<string, RouteHandler> = {}) {
  return stubApi({
    'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
    'GET /api/pos/delivery-areas': () => json([GULBERG, DHA]),
    'GET /api/pos/approval-requests': () => json([]),
    'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
    ...routes,
  });
}

async function openNewBlacklist(role: 'CASHIER' | 'MANAGER') {
  const user = userEvent.setup();
  renderWithAuth(<RegisterBar />, { role });
  await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
  const box = dialog(T.blacklistTitle);
  await within(box).findByTestId('blacklist-row-cu5');
  await user.type(within(box).getByLabelText('Customer naam ya phone'), '0321');
  await user.click(await within(box).findByRole('button', { name: /Sara Ahmed/ }));
  await user.type(within(box).getByLabelText(/^Wajah \(zaroori\)/), 'Fake order');
  return { user, box };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('13.5 BlacklistDialog: a Cashier asks, a Manager decides', () => {
  it('Cashier: "Manzoori ke liye bhejein" → 202; the customer stays off the list; the waiting block shows it with "Wapas lein" (withdraw)', async () => {
    let waiting: ApprovalRequest[] = [];
    const api = barRoutes({
      'GET /api/pos/customers': () => json([BAD]),
      'GET /api/pos/approval-requests': () => json(waiting),
      'PUT /api/pos/customers/cu7/blacklist': () => {
        waiting = [blacklistRequest()];
        return json({ approval_request: blacklistRequest(), customer: SARA }, 202);
      },
      'POST /api/pos/approval-requests/ar31/withdraw': () => {
        waiting = [];
        return json({ approval_request: blacklistRequest({ status: 'WITHDRAWN' }), customer: SARA });
      },
    });
    const { user, box } = await openNewBlacklist('CASHIER');
    expect(within(box).queryByRole('button', { name: T.setBlacklist })).toBeNull();
    expect(within(box).getByText(A.cashierNote)).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: A.sendRequest }));
    expect(await within(box).findByTestId('blacklist-asked')).toHaveTextContent('Sara Ahmed: Manzoori ka intezar · #31');
    expect(api.calls('PUT', '/api/pos/customers/cu7/blacklist')[0]!.body).toEqual({ blacklisted: true, reason: 'Fake order' });
    expect(within(box).queryByTestId('blacklist-row-cu7')).toBeNull(); // not blacklisted yet (E-1)
    const pending = await within(box).findByTestId('blacklist-pending-ar31');
    expect(pending).toHaveTextContent('Sara Ahmed');
    expect(pending).toHaveTextContent('Fake order');
    expect(within(pending).queryByRole('button', { name: A.approve })).toBeNull();
    const query = api.calls('GET', '/api/pos/approval-requests')[0]!.url.searchParams;
    expect([query.get('kind'), query.get('status')]).toEqual(['BLACKLIST', 'PENDING']);
    await user.click(within(pending).getByRole('button', { name: A.withdraw }));
    await waitFor(() => expect(within(box).queryByTestId('blacklist-pending-ar31')).toBeNull());
    expect(api.calls('POST', '/api/pos/approval-requests/ar31/withdraw')).toHaveLength(1);
  });

  it('Cashier: 409 APPROVAL_PENDING shows the blacklist text with the waiting request number', async () => {
    barRoutes({
      'GET /api/pos/customers': () => json([BAD]),
      'PUT /api/pos/customers/cu7/blacklist': () => apiError(409, 'APPROVAL_PENDING', 'Pending', { approval_request: { id: 'ar30', request_number: 30, kind: 'BLACKLIST' } }),
    });
    const { user, box } = await openNewBlacklist('CASHIER');
    await user.click(within(box).getByRole('button', { name: A.sendRequest }));
    expect(await within(box).findByRole('alert')).toHaveTextContent(A.pendingExists(30));
  });

  it('Cashier: "Manager password abhi" opens the 1.8 approver popup; a refusal stays there; the right password sets at once (200)', async () => {
    let tries = 0;
    const saved = { ...SARA, blacklisted: true, blacklist_reason: 'Fake order', blacklisted_by_name: 'Sana Riaz', blacklisted_at: '2026-12-19T09:00:00.000Z' };
    const api = barRoutes({
      'GET /api/pos/customers': () => json([BAD]),
      'PUT /api/pos/customers/cu7/blacklist': () => (++tries === 1 ? apiError(403, 'APPROVER_NOT_ACCEPTED', 'No') : json(saved)),
    });
    const { user, box } = await openNewBlacklist('CASHIER');
    await user.click(within(box).getByRole('button', { name: A.passwordNow }));
    const popup = dialog(A.approverTitle);
    expect(within(popup).getByTestId('approver-summary')).toHaveTextContent('Sara Ahmed');
    expect(within(popup).getByTestId('approver-summary')).toHaveTextContent('Fake order');
    expect(within(popup).getByText(A.approverNote)).toBeInTheDocument();
    await user.type(within(popup).getByLabelText('Manager user name'), 'bilal');
    await user.type(within(popup).getByLabelText('Manager password'), 'secret-1');
    await user.click(within(popup).getByRole('button', { name: 'Manager se pakka' }));
    expect(await within(popup).findByTestId('approver-problem')).toHaveTextContent(A.approverNotAccepted);
    expect(within(popup).getByLabelText('Manager password')).toHaveValue(''); // cleared after every try (S-4)
    await user.type(within(popup).getByLabelText('Manager password'), 'secret-2');
    await user.click(within(popup).getByRole('button', { name: 'Manager se pakka' }));
    expect(await within(box).findByTestId('blacklist-row-cu7')).toHaveTextContent('Fake order');
    expect(screen.queryByRole('dialog', { name: A.approverTitle })).toBeNull();
    expect(api.calls('PUT', '/api/pos/customers/cu7/blacklist')[1]!.body).toEqual({
      blacklisted: true, reason: 'Fake order', approver: { username: 'bilal', password: 'secret-2' },
    });
  });

  it('Manager: sets directly (no request buttons) and approves a waiting request; the list is read again', async () => {
    let waiting: ApprovalRequest[] = [blacklistRequest()];
    let rows: CustomerRow[] = [BAD];
    const api = barRoutes({
      'GET /api/pos/customers': () => json(rows),
      'GET /api/pos/approval-requests': () => json(waiting),
      'POST /api/pos/approval-requests/ar31/decision': () => {
        waiting = [];
        rows = [BAD, customer({ id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101', blacklisted: true, blacklist_reason: 'Fake order', blacklisted_by_name: 'Sana Riaz', blacklisted_at: '2026-12-19T09:00:00.000Z' })];
        return json({ approval_request: blacklistRequest({ status: 'APPROVED', decided_by_name: 'Bilal Khan' }), customer: { ...SARA, blacklisted: true } });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: T.blacklistButton }));
    const box = dialog(T.blacklistTitle);
    expect(within(box).getByRole('button', { name: T.setBlacklist })).toBeInTheDocument();
    expect(within(box).queryByRole('button', { name: A.sendRequest })).toBeNull();
    const pending = await within(box).findByTestId('blacklist-pending-ar31');
    expect(pending).toHaveTextContent('Sana Riaz');
    await user.click(within(pending).getByRole('button', { name: A.approve }));
    expect(await within(box).findByTestId('blacklist-row-cu7')).toHaveTextContent('Fake order');
    expect(within(box).queryByTestId('blacklist-pending-ar31')).toBeNull();
    expect(api.calls('POST', '/api/pos/approval-requests/ar31/decision')[0]!.body).toEqual({ decision: 'APPROVE' });
  });
});

describe('13.5 approvals list and decision: a BLACKLIST request has no order', () => {
  it('lists it as "Blacklist: <name>" with phone, reason and who asked; the decision panel shows the customer and approves', async () => {
    const api = stubApi({
      'GET /api/pos/approval-requests': () => json([blacklistRequest()]),
      'GET /api/pos/approval-requests/ar31': () => json(blacklistRequest({ now: { stale: false, customer: SARA } })),
      'POST /api/pos/approval-requests/ar31/decision': () => json({ approval_request: blacklistRequest({ status: 'APPROVED', decided_by_name: 'Bilal Khan' }), customer: { ...SARA, blacklisted: true } }),
    });
    const user = userEvent.setup();
    renderWithAuth(<ApprovalsPage />, { role: 'MANAGER', route: '/pos/approvals' });
    const row = await screen.findByTestId('approval-ar31');
    expect(row).toHaveTextContent('AR-31 · Blacklist: Sara Ahmed');
    expect(row).toHaveTextContent('0321 0000101');
    expect(row).toHaveTextContent('Sana Riaz');
    expect(row).toHaveTextContent('Fake order');
    expect(row).not.toHaveTextContent('Rs');
    await user.click(within(row).getByRole('button', { name: 'Open AR-31' }));
    const panel = await screen.findByTestId('decision-panel');
    expect(within(panel).getByTestId('decision-blacklist')).toHaveTextContent('Sara Ahmed');
    expect(within(panel).queryByTestId('decision-figures')).toBeNull();
    expect(within(panel).getByText(A.effect)).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByTestId('decision-result')).toHaveTextContent('Approved');
    expect(api.calls('POST', '/api/pos/approval-requests/ar31/decision')).toHaveLength(1);
  });

  it('409 APPROVAL_STALE (customer changed) and APPROVAL_NOT_STALE answer in the blacklist\'s own words', async () => {
    let answer = 0;
    stubApi({
      'GET /api/pos/approval-requests': () => json([blacklistRequest()]),
      'GET /api/pos/approval-requests/ar31': () => json(blacklistRequest({ now: { stale: false, customer: SARA } })),
      'POST /api/pos/approval-requests/ar31/decision': () =>
        ++answer === 1
          ? apiError(409, 'APPROVAL_NOT_STALE', 'Not stale', { approval_request: blacklistRequest() })
          : apiError(409, 'APPROVAL_STALE', 'Changed', { approval_request: blacklistRequest({ status: 'STALE' }), customer: { ...SARA, blacklisted: true } }),
    });
    const user = userEvent.setup();
    renderWithAuth(<ApprovalsPage />, { role: 'MANAGER', route: '/pos/approvals' });
    await user.click(within(await screen.findByTestId('approval-ar31')).getByRole('button', { name: 'Open AR-31' }));
    const panel = await screen.findByTestId('decision-panel');
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect(await within(panel).findByTestId('decision-result')).toHaveTextContent(A.notStale);
    await user.click(within(panel).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(within(panel).getByTestId('decision-result')).toHaveTextContent(A.staleClosed));
  });

  it('a holder of customer.credit.manage alone may open Approvals', async () => {
    stubApi({ 'GET /api/pos/approval-requests': () => json([]) });
    renderWithAuth(<ApprovalsPage />, { permissions: ['customer.credit.manage'], route: '/pos/approvals' });
    expect(await screen.findByText('No request is waiting')).toBeInTheDocument();
  });
});

describe('13.5 quick add: a Cashier ticks Blacklist', () => {
  function renderQuickAdd(role: 'CASHIER' | 'MANAGER', answer: object) {
    const api = stubApi({ 'POST /api/pos/customers/counter': () => json(answer, 201) });
    const onCreated = vi.fn();
    renderWithAuth(<CustomerQuickAdd initial="Hamza" areas={[GULBERG]} onCreated={onCreated} onExisting={() => undefined} onClose={() => undefined} />, { role });
    return { api, onCreated };
  }

  it('the tick reads "after approval", a reason is required, and after 201 the request number is shown; the customer is not red', async () => {
    const created = counterCustomer({ id: 'cu9', name: 'Hamza', phone: '0333 5551234' });
    const { api, onCreated } = renderQuickAdd('CASHIER', { ...created, blacklist_request: { id: 'ar32', request_number: 32, kind: 'BLACKLIST', status: 'PENDING', requested_by_name: 'Sana Riaz', created_at: '2026-12-19T09:00:00.000Z' } });
    const user = userEvent.setup();
    const popup = screen.getByRole('dialog', { name: 'Naya customer' });
    await user.type(within(popup).getByLabelText(/^Mobile/), '0333 5551234');
    await user.click(within(popup).getByText('Mazeed (optional)'));
    expect(within(popup).queryByLabelText(T.tickLabel)).toBeNull();
    await user.click(within(popup).getByLabelText(A.tickLabel));
    expect(within(popup).getByTestId('blacklist-needs-approval')).toHaveTextContent(A.pendingTag);
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    expect(api.calls('POST', '/api/pos/customers/counter')).toHaveLength(0);
    await user.type(within(popup).getByLabelText(/^Wajah \(zaroori\)/), 'Fake order');
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/pos/customers/counter')[0]!.body).toMatchObject({ blacklisted: true, blacklist_reason: 'Fake order' });
    expect(onCreated.mock.calls[0]![0]).toMatchObject({ id: 'cu9', blacklisted: false });
    expect(onCreated.mock.calls[0]![0]).not.toHaveProperty('blacklist_request');
    expect(await screen.findByText(A.quickAddSent(32))).toBeInTheDocument();
  });

  it('a Manager keeps the plain tick (set at once, E-4)', async () => {
    renderQuickAdd('MANAGER', counterCustomer({ id: 'cu9' }));
    const user = userEvent.setup();
    await user.click(screen.getByText('Mazeed (optional)'));
    expect(screen.getByLabelText(T.tickLabel)).toBeInTheDocument();
    expect(screen.queryByLabelText(A.tickLabel)).toBeNull();
  });
});

describe('13.5 Customers screen: the waiting request of one customer', () => {
  it('reads only his BLACKLIST request (customer_id) and shows "Manzoori ka intezar"', async () => {
    const api = stubApi({
      'GET /api/pos/customers': () => json([customer({ id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101' })]),
      'GET /api/pos/customers/cu7': () => json(customerDetail({ id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101' })),
      'GET /api/pos/customers/cu7/addresses': () => json({ items: [] }),
      'GET /api/pos/approval-requests': () => json([blacklistRequest()]),
    });
    const user = userEvent.setup();
    renderWithAuth(<CustomersPage />, { role: 'MANAGER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu7')).getByRole('button', { name: 'Sara Ahmed' }));
    const drawer = await screen.findByRole('dialog', { name: 'Customer' });
    expect(await within(drawer).findByTestId('customer-blacklist-pending')).toHaveTextContent('Manzoori ka intezar · #31');
    const query = api.calls('GET', '/api/pos/approval-requests')[0]!.url.searchParams;
    expect([query.get('kind'), query.get('status'), query.get('customer_id')]).toEqual(['BLACKLIST', 'PENDING', 'cu7']);
  });
});

describe('13.4 blacklist error texts', () => {
  it('409 APPROVER_PASSWORD_REQUIRED keeps the password popup open with Roman Urdu text; APPROVAL_STALE / APPROVAL_PENDING have their own', () => {
    expect(describeBlacklistApproverError(new ApiError(409, 'APPROVER_PASSWORD_REQUIRED', 'Again'))).toContain(A.passwordAgain);
    expect(describeBlacklistError(new ApiError(409, 'APPROVER_PASSWORD_REQUIRED', 'Again'))).toContain(A.passwordAgain);
    expect(describeBlacklistError(new ApiError(409, 'APPROVAL_STALE', 'Changed', undefined, { approval_request: { id: 'ar31' }, customer: SARA }))).toContain(A.staleClosed);
    expect(describeBlacklistError(new ApiError(409, 'APPROVAL_PENDING', 'Pending', undefined, { approval_request: { id: 'ar30', request_number: 30 } }))).toContain(A.pendingExists(30));
  });
});
