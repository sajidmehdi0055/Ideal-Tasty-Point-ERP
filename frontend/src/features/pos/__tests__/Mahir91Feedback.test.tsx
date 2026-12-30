import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { ApiError } from '../../../lib/api-client';
import { karachiToday } from '../../../lib/format';
import type { Role } from '../../../lib/auth-types';
import { renderWithAuth } from '../../../test/auth';
import { CASHIER_CODES, defaultPermissions } from '../../../test/permissions';
import { apiError, json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { periodDays } from '../../stock/reports/periods';
import { ComplaintsPage, NewComplaintPage, ReviewsPage } from '../feedback';
import { cleanText, eventText, instantOf, localOf, whenText } from '../feedback/labels';
import { searchOrders } from '../feedback/OrderPicker';
import type { ComplaintDetailData, ComplaintEvent, ComplaintRow, ReviewRow } from '../feedback/types';
import { describePosError } from '../messages';

/* Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 6): Shikayatein, Nayi shikayat, Customer reviews. */

const EVENT: ComplaintEvent = { event_no: 1, at: '2026-12-01T14:40:00.000Z', by_name: 'Cashier 1', note: null, status: 'OPEN', priority: 'HIGH', assigned_to_name: null, due_at: null };
const ROW: ComplaintRow = {
  id: 'c56', complaint_no: 'SH-0056', created_at: EVENT.at, order: { id: 'o1', order_number: 1042 }, contact_name: 'Customer A', contact_phone: '0300-0000001',
  category: 'WRONG_ITEM', subject: 'Zinger ki jagah chicken burger aaya', priority: 'HIGH', status: 'OPEN', overdue: false, assigned_to: null, due_at: null, version: 1,
};
const LATE: ComplaintRow = { ...ROW, id: 'c55', complaint_no: 'SH-0055', order: null, contact_name: null, contact_phone: '0300-0000002', category: 'LATE_DELIVERY', subject: 'Dair se pohncha', priority: 'CRITICAL', overdue: true, due_at: '2025-06-01T13:00:00.000Z' };
const detail = (over: Partial<ComplaintDetailData> = {}): ComplaintDetailData => ({
  ...ROW, description: null, received_via: 'PHONE', created_by_name: 'Cashier 1', review_id: null,
  order: { id: 'o1', order_number: 1042, order_type: 'DELIVERY', created_at: '2026-12-01T14:12:00.000Z' },
  lines: [{ order_line_id: 'l1', item_name: 'Zinger burger', size_name: 'Regular', quantity: 1 }], events: [EVENT], ...over,
});
const SUMMARY = { open: 4, in_progress: 2, overdue: 1, resolved: 11, closed: 38, cancelled: 3 };
const STAFF = { items: [{ id: 'u1', name: 'Manager 1' }] };
const ORDER = {
  id: 'o1', order_number: 1042, order_type: 'DELIVERY', created_at: '2026-12-01T14:12:00.000Z', customer_name: 'Customer A', customer_phone: '0300-0000001', bill_number: 88,
  lines: [{ id: 'l1', item_name: 'Zinger burger', size_name: 'Regular', quantity: 1 }, { id: 'l2', item_name: 'Fries', size_name: 'Large', quantity: 2 }],
};
const REVIEW: ReviewRow = { id: 'r1', created_at: '2026-12-01T09:00:00.000Z', order: { id: 'o1', order_number: 1042 }, contact_name: 'Customer G', contact_phone: null, food: 2, delivery: null, staff: 4, remark: 'Pizza thanda tha', low: true, created_by_name: 'Cashier 1', complaint: null, complaint_made: false };
const REVIEW_SUMMARY = { average: 4, count: 26, low: 4, complaints: 2 };

const complaintRoutes = (routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  'GET /api/pos/complaints': () => json([ROW, LATE]),
  'GET /api/pos/complaints/summary': () => json(SUMMARY),
  'GET /api/pos/complaints/staff': () => json(STAFF),
  'GET /api/pos/complaints/c56': () => json(detail()),
  ...routes,
});
const reviewRoutes = (routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  'GET /api/pos/reviews': () => json([REVIEW]),
  'GET /api/pos/reviews/summary': () => json(REVIEW_SUMMARY),
  ...routes,
});
const params = (url: URL) => Object.fromEntries(url.searchParams);
const body = (init: RequestInit | undefined) => JSON.parse(String(init?.body)) as Record<string, unknown>;
const keyOf = (init: RequestInit | undefined) => (init?.headers as Record<string, string>)['Idempotency-Key'];
const setWide = (wide: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {} }));

beforeEach(() => setWide(true));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('who may see it', () => {
  const customerLabels = (role: Role, codes = defaultPermissions(role)) => navSectionsFor(codes, role).find(section => section.label === 'Customers')?.items.map(item => item.label) ?? [];

  it('Cashier, Manager and Owner get both menu entries after Customers; a STATION or a missing code none', () => {
    for (const role of ['OWNER', 'MANAGER', 'CASHIER'] as const) {
      const labels = customerLabels(role);
      expect(labels, role).toEqual(expect.arrayContaining(['Customers', 'Complaints', 'Reviews']));
      expect(labels.slice(labels.indexOf('Complaints'), labels.indexOf('Complaints') + 2), role).toEqual(['Complaints', 'Reviews']);
    }
    for (const role of ['STATION', 'KITCHEN'] as const) expect(customerLabels(role, ['complaint.view', 'review.view'])).toEqual([]);
    expect(customerLabels('CASHIER', CASHIER_CODES.filter(code => !/^(complaint|review)/.test(code)))).not.toContain('Complaints');
    expect(getBreadcrumb('/pos/complaints/new').crumbs).toEqual(['Customers', 'Complaints', 'New complaint']);
  });

  it('without the code each screen says so and asks the server nothing', () => {
    const stub = stubApi({});
    for (const [page, codes] of [[<ComplaintsPage key="a" />, ['review.view']], [<NewComplaintPage key="b" />, ['complaint.view']], [<ReviewsPage key="c" />, ['complaint.view']]] as const) {
      const { unmount } = renderWithAuth(page, { role: 'CASHIER', permissions: [...codes] });
      expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
      unmount();
    }
    expect(stub.fetchMock).not.toHaveBeenCalled();
  });

  it('with complaint.view alone nothing can be written', async () => {
    stubApi(complaintRoutes());
    renderWithAuth(<ComplaintsPage />, { role: 'CASHIER', permissions: ['complaint.view'], route: '/pos/complaints?id=c56' });
    expect(await screen.findByRole('complementary', { name: 'Shikayat SH-0056' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '+ New complaint' })).not.toBeInTheDocument();
    for (const name of ['Hal ho gayi', 'Note save', 'Badlein', 'Mansookh']) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Note likhein')).not.toBeInTheDocument();
  });
});

describe('Complaints', () => {
  it('shows the counters and the rows; a late one says so in place of its status', async () => {
    stubApi(complaintRoutes());
    renderWithAuth(<ComplaintsPage />, { role: 'CASHIER' });
    const table = await screen.findByRole('table', { name: 'Complaints' });
    const [first, second] = within(table).getAllByRole('row').slice(1);
    expect(first).toHaveTextContent('SH-0056Customer A0300-0000001Zinger ki jagah chicken burger aayaGhalat / kam item · Order 1042ZyadaKhuli—');
    expect(second).toHaveTextContent('SH-00550300-0000002Dair se pohnchaDair se deliveryBohat zyadaWaqt guzar gaya1 Jun 2025 6:00 PM');
    expect(within(second!).queryByText('Khuli')).not.toBeInTheDocument();
    const counters = screen.getByLabelText('Complaints ki ginti');
    await waitFor(() => expect(counters).toHaveTextContent('Khuli4Kaam ho raha hai2Waqt guzar gaya1Hal ho gayi11Band38'));
  });

  it('sends the filters; the counters follow all but the status; half a date range is not sent', async () => {
    const stub = stubApi(complaintRoutes());
    renderWithAuth(<ComplaintsPage />, { role: 'MANAGER' });
    await screen.findByRole('option', { name: 'Manager 1' });
    await userEvent.selectOptions(screen.getByLabelText('Halat'), 'Waqt guzar gaya');
    await userEvent.selectOptions(screen.getByLabelText('Zimmedar'), 'Abhi koi nahi');
    await userEvent.selectOptions(screen.getByLabelText('Ahmiyat'), 'Zyada');
    await userEvent.type(screen.getByLabelText('Talash'), 'SH-56');
    const last = (path: string) => params(stub.calls('GET', path).at(-1)!.url);
    await waitFor(() => expect(last('/api/pos/complaints')).toEqual({ status: 'OVERDUE', assigned_to: 'none', priority: 'HIGH', search: 'SH-56' }));
    expect(last('/api/pos/complaints/summary')).toEqual({ assigned_to: 'none', priority: 'HIGH', search: 'SH-56' });
    await userEvent.type(screen.getByLabelText('Din se'), '2026-12-01');
    expect(screen.getByRole('alert')).toHaveTextContent('Dono din chunein');
    expect(last('/api/pos/complaints')).not.toHaveProperty('from');
    await userEvent.type(screen.getByLabelText('Din tak'), '2026-12-05');
    await waitFor(() => expect(last('/api/pos/complaints')).toMatchObject({ from: '2026-12-01', to: '2026-12-05' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loading, empty and error with a retry', async () => {
    let answer: () => Response = () => apiError(500, 'INTERNAL_ERROR', 'Broken');
    stubApi(complaintRoutes({ 'GET /api/pos/complaints': () => answer() }));
    renderWithAuth(<ComplaintsPage />, { role: 'OWNER' });
    expect(screen.getByText('Complaints aa rahi hain…')).toBeInTheDocument();
    expect(await screen.findByText('Complaints nahi khul sakin')).toBeInTheDocument();
    answer = () => json([]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Koi shikayat nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
  });

  it('the next page is added below, and "Dobara dekhein" reads list, counters and the open one again', async () => {
    const stub = stubApi(complaintRoutes({
      'GET /api/pos/complaints': ({ url }) =>
        url.searchParams.has('cursor') ? json([LATE]) : new Response(JSON.stringify([ROW]), { headers: { 'Content-Type': 'application/json', 'X-Next-Cursor': 'next' } }),
    }));
    renderWithAuth(<ComplaintsPage />, { role: 'OWNER', route: '/pos/complaints?id=c56' });
    await userEvent.click(await screen.findByRole('button', { name: 'Load more shikayatein' }));
    expect(await screen.findByRole('link', { name: 'SH-0055' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'SH-0056' })).toHaveAttribute('aria-current', 'true');
    const count = () => ['/api/pos/complaints/summary', '/api/pos/complaints/c56'].map(path => stub.calls('GET', path).length);
    expect(count()).toEqual([1, 1]);
    await userEvent.click(screen.getByRole('button', { name: 'Dobara dekhein' }));
    await waitFor(() => expect(count()).toEqual([2, 2]));
  });

  it('below 1280 px a complaint is its own view, with the way back', async () => {
    setWide(false);
    stubApi(complaintRoutes());
    const { router } = renderWithAuth(<ComplaintsPage />, { role: 'CASHIER', route: '/pos/complaints' });
    // On a phone the status stands under the number.
    expect((await screen.findByRole('link', { name: 'SH-0055' })).closest('th')).toHaveTextContent('SH-0055Waqt guzar gaya');
    await userEvent.click(screen.getByRole('link', { name: 'SH-0056' }));
    const heading = await screen.findByRole('heading', { name: ROW.subject });
    expect(heading).toHaveFocus();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: /Sab shikayatein/ }));
    expect(await screen.findByRole('table', { name: 'Complaints' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });
});

describe('one complaint', () => {
  const show = async (routes: Record<string, RouteHandler>, start = detail()) => {
    const stub = stubApi(complaintRoutes({ 'GET /api/pos/complaints/c56': () => json(start), ...routes }));
    renderWithAuth(<ComplaintsPage />, { role: 'CASHIER', route: '/pos/complaints?id=c56' });
    const pane = within(await screen.findByRole('complementary', { name: 'Shikayat SH-0056' }));
    return { stub, pane };
  };
  const buttons = (pane: Awaited<ReturnType<typeof show>>['pane']) => pane.getAllByRole('button').map(button => button.textContent);

  it('shows who, the order, the history and the refund sentence', async () => {
    const { pane } = await show({}, detail({
      status: 'IN_PROGRESS', assigned_to: { id: 'u1', name: 'Manager 1' }, version: 2,
      events: [EVENT, { ...EVENT, event_no: 2, by_name: 'Manager 1', note: 'Customer ko call ki', status: 'IN_PROGRESS', assigned_to_name: 'Manager 1' }],
    }));
    expect(pane.getByText('Customer A · 0300-0000001 · phone par batayi')).toBeInTheDocument();
    expect(pane.getByText(/^Delivery · .*7:12 PM · 1 x Zinger burger$/)).toBeInTheDocument();
    const events = within(pane.getByRole('list', { name: 'Ab tak kya hua' })).getAllByRole('listitem');
    expect(events[0]).toHaveTextContent(/7:40 PM Cashier 1 ne darj ki$/);
    expect(events[1]).toHaveTextContent('Manager 1: "Customer ko call ki" · Kaam ho raha hai · Zimmedar: Manager 1');
    expect(pane.getByText('Refund ya discount yahan se nahi hota. Woh order par, maujooda ijazat ke tareeqe se.')).toBeInTheDocument();
  });

  it.each([
    ['OPEN', ['Order dekhein', 'Badlein', 'Hal ho gayi', 'Note save', 'Kaam shuru', 'Mansookh']],
    ['IN_PROGRESS', ['Order dekhein', 'Badlein', 'Hal ho gayi', 'Note save', 'Mansookh']],
    ['RESOLVED', ['Order dekhein', 'Band karein', 'Note save', 'Dobara kholein']],
    ['CLOSED', ['Order dekhein', 'Dobara kholein']],
    ['CANCELLED', ['Order dekhein', 'Dobara kholein']],
  ] as const)('%s offers only the steps of R-4', async (status, labels) => {
    const { pane } = await show({}, detail({ status }));
    expect(buttons(pane)).toEqual(labels);
  });

  it('a note is needed to cancel or to save a note; line breaks go as spaces; then the list is read again', async () => {
    const { stub, pane } = await show({ 'POST /api/pos/complaints/c56/steps': () => json(detail({ status: 'CANCELLED', version: 2 })) });
    await userEvent.click(pane.getByRole('button', { name: 'Mansookh' }));
    expect(pane.getByRole('alert')).toHaveTextContent('zaroori');
    expect(pane.getByLabelText('Note likhein')).toHaveFocus();
    expect(stub.calls('POST', '/api/pos/complaints/c56/steps')).toHaveLength(0);
    await userEvent.type(pane.getByLabelText('Note likhein'), 'Ghalti se{enter}likhi');
    await userEvent.click(pane.getByRole('button', { name: 'Mansookh' }));
    await waitFor(() => expect(buttons(pane)).toEqual(['Order dekhein', 'Dobara kholein']));
    expect(stub.calls('POST', '/api/pos/complaints/c56/steps')[0]!.body).toEqual({ expected_version: 1, status: 'CANCELLED', note: 'Ghalti se likhi' });
    expect(pane.getByLabelText('Note likhein')).toHaveValue('');
    await waitFor(() => expect(stub.calls('GET', '/api/pos/complaints')).toHaveLength(2));
    expect(stub.calls('GET', '/api/pos/complaints/summary')).toHaveLength(2);
  });

  it('COMPLAINT_CHANGED: the new state is shown, the note stays, and the next save uses the new version', async () => {
    const current = detail({ status: 'IN_PROGRESS', version: 5 });
    let calls = 0;
    const { stub, pane } = await show({
      'POST /api/pos/complaints/c56/steps': () => ((calls += 1) === 1 ? apiError(409, 'COMPLAINT_CHANGED', 'changed', { current }) : json(detail({ status: 'RESOLVED', version: 6 }))),
    });
    await userEvent.type(pane.getByLabelText('Note likhein'), 'Burger bhej diya');
    await userEvent.click(pane.getByRole('button', { name: 'Hal ho gayi' }));
    expect(await pane.findByRole('alert')).toHaveTextContent('Kisi aur ne abhi is shikayat par kaam kiya');
    expect(pane.getByLabelText('Note likhein')).toHaveValue('Burger bhej diya');
    expect(pane.getByText('Kaam ho raha hai')).toBeInTheDocument();
    await userEvent.click(pane.getByRole('button', { name: 'Hal ho gayi' }));
    expect(await pane.findByRole('button', { name: 'Band karein' })).toBeInTheDocument();
    expect(stub.calls('POST', '/api/pos/complaints/c56/steps')[1]!.body).toMatchObject({ expected_version: 5, note: 'Burger bhej diya' });
  });

  it('"Badlein" sends only what changed; emptying the person or time clears it', async () => {
    const { stub } = await show({ 'POST /api/pos/complaints/c56/steps': () => json(detail({ version: 2 })) }, detail({ assigned_to: { id: 'gone', name: 'Purana' }, due_at: '2026-12-01T16:00:00.000Z' }));
    await userEvent.click(screen.getByRole('button', { name: 'Badlein' }));
    const dialog = within(screen.getByRole('dialog'));
    // Someone who lost the right since is still shown.
    expect(dialog.getByLabelText('Zimmedar')).toHaveDisplayValue('Purana');
    expect(dialog.getByLabelText('Kab tak hal ho')).toHaveValue('2026-12-01T21:00');
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Abhi kuch nahi badla');
    await userEvent.selectOptions(dialog.getByLabelText('Zimmedar'), 'Abhi koi nahi');
    await userEvent.clear(dialog.getByLabelText('Kab tak hal ho'));
    await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(stub.calls('POST', '/api/pos/complaints/c56/steps')[0]!.body).toEqual({ expected_version: 1, assigned_to: null, due_at: null });
  });
});

describe('New complaint', () => {
  const routes = (more: Record<string, RouteHandler> = {}) => complaintRoutes({ 'GET /api/pos/orders': () => json([ORDER]), 'GET /api/pos/orders/o1': () => json(ORDER), ...more });

  it('saves without an order with the design\'s first choices, then opens the new complaint', async () => {
    const stub = stubApi(routes({ 'POST /api/pos/complaints': () => json(detail({ id: 'c57', complaint_no: 'SH-0057' }), 201) }));
    const { router } = renderWithAuth(<NewComplaintPage />, { role: 'CASHIER' });
    await userEvent.click(screen.getByRole('button', { name: 'Shikayat darj karein' }));
    expect(screen.getByRole('alert')).toHaveTextContent('zaroori');
    await waitFor(() => expect(screen.getByLabelText(/Shikayat aik line mein/)).toHaveFocus());
    await userEvent.type(screen.getByLabelText(/Shikayat aik line mein/), 'Fries thande thay');
    await userEvent.click(screen.getByRole('button', { name: 'Shikayat darj karein' }));
    await waitFor(() => expect(router.state.location.search).toBe('?id=c57'));
    expect(stub.calls('POST', '/api/pos/complaints')[0]!.body).toEqual({ category: 'WRONG_ITEM', priority: 'MEDIUM', received_via: 'PHONE', subject: 'Fries thande thay' });
    expect(await screen.findByText('Shikayat SH-0057 darj ho gayi')).toBeInTheDocument();
  });

  it('an order fills the name and phone and offers its items; what staff typed stays', async () => {
    const stub = stubApi(routes({ 'POST /api/pos/complaints': () => json(detail(), 201) }));
    renderWithAuth(<NewComplaintPage />, { role: 'CASHIER' });
    await userEvent.type(screen.getByLabelText('Customer ka naam'), 'Bhai Customer A ka');
    await userEvent.type(screen.getByLabelText('Order (zaroori nahi)'), 'customer');
    await userEvent.click(await screen.findByRole('button', { name: /Order 1042/ }));
    expect(await screen.findByTestId('chosen-order')).toHaveTextContent('Order 1042 · Delivery');
    expect(screen.getByLabelText('Customer ka naam')).toHaveValue('Bhai Customer A ka');
    expect(screen.getByLabelText('Phone')).toHaveValue('0300-0000001');
    await userEvent.click(screen.getByLabelText('2 x Fries (Large)'));
    await userEvent.selectOptions(screen.getByLabelText('Zimmedar'), 'Manager 1');
    await userEvent.type(screen.getByLabelText('Kab tak hal ho'), '2026-12-02T21:00');
    await userEvent.type(screen.getByLabelText(/Shikayat aik line mein/), 'Fries kam thay');
    await userEvent.click(screen.getByRole('button', { name: 'Shikayat darj karein' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/complaints')).toHaveLength(1));
    expect(stub.calls('POST', '/api/pos/complaints')[0]!.body).toMatchObject({ order_id: 'o1', contact_name: 'Bhai Customer A ka', contact_phone: '0300-0000001', order_line_ids: ['l2'], assigned_to: 'u1', due_at: '2026-12-02T21:00:00+05:00' });
  });

  it('taking the order away takes its items and its own name with it', async () => {
    stubApi(routes());
    renderWithAuth(<NewComplaintPage />, { role: 'CASHIER' });
    await userEvent.type(screen.getByLabelText('Order (zaroori nahi)'), '1042');
    await userEvent.click(await screen.findByRole('button', { name: /Order 1042/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Hatayein' }));
    expect(screen.queryByText('Order ke kaun se item?')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Customer ka naam')).toHaveValue('');
  });

  it('a retry keeps its Idempotency-Key; after a conflict it says to look first and takes a new one', async () => {
    const answers = [apiError(503, 'UNAVAILABLE'), apiError(409, 'IDEMPOTENCY_CONFLICT'), json(detail(), 201)];
    const keys: (string | undefined)[] = [];
    stubApi(routes({ 'POST /api/pos/complaints': ({ init }) => (keys.push(keyOf(init)), answers[keys.length - 1]!) }));
    renderWithAuth(<NewComplaintPage />, { role: 'CASHIER' });
    await userEvent.type(screen.getByLabelText(/Shikayat aik line mein/), 'Fries thande thay');
    const send = () => userEvent.click(screen.getByRole('button', { name: 'Shikayat darj karein' }));
    await send();
    await screen.findByRole('alert');
    await send();
    expect(await screen.findByText(/Pehle list mein dekhein/)).toBeInTheDocument();
    await send();
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('from a review: no order_id is sent, and an existing complaint is offered as a link', async () => {
    const stub = stubApi({ ...reviewRoutes(), ...routes({ 'POST /api/pos/complaints': () => apiError(409, 'REVIEW_ALREADY_COMPLAINT', 'made', { complaint: { id: 'c56', complaint_no: 'SH-0056' } }) }) });
    const first = renderWithAuth(<ReviewsPage />, { role: 'CASHIER' });
    await userEvent.click(await screen.findByRole('button', { name: 'Shikayat banayein' }));
    expect(first.router.state.location.search).toBe('?review=r1');
    const { state } = first.router.state.location;
    first.unmount();
    const { router } = renderWithAuth(<NewComplaintPage />, { role: 'CASHIER', route: '/' });
    await router.navigate('/pos/complaints/new?review=r1', { state });
    expect(await screen.findByRole('note')).toHaveTextContent('review se');
    expect(screen.queryByLabelText('Order (zaroori nahi)')).not.toBeInTheDocument();
    expect(await screen.findByLabelText('1 x Zinger burger')).toBeInTheDocument();
    expect(screen.getByLabelText('Customer ka naam')).toHaveValue('Customer G');
    expect(screen.getByLabelText('Phone')).toHaveValue('0300-0000001');
    expect(screen.getByLabelText('Tafseel')).toHaveValue('Pizza thanda tha');
    await userEvent.type(screen.getByLabelText(/Shikayat aik line mein/), 'Pizza thanda tha');
    await userEvent.click(screen.getByRole('button', { name: 'Shikayat darj karein' }));
    expect(await screen.findByRole('link', { name: 'SH-0056 kholein' })).toHaveAttribute('href', '/pos/complaints?id=c56');
    const sent = stub.calls('POST', '/api/pos/complaints')[0]!.body as Record<string, unknown>;
    expect(sent.review_id).toBe('r1');
    expect(sent).not.toHaveProperty('order_id');
  });
});

describe('Customer reviews', () => {
  it('starts on the month, shows the figures and the rows, and a period button asks again', async () => {
    const stub = stubApi(reviewRoutes({ 'GET /api/pos/reviews': () => json([REVIEW, { ...REVIEW, id: 'r2', low: false, complaint: { id: 'c56', complaint_no: 'SH-0056' } }, { ...REVIEW, id: 'r3', complaint_made: true }]) }));
    renderWithAuth(<ReviewsPage />, { role: 'CASHIER' });
    const table = await screen.findByRole('table', { name: 'Reviews' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('1 DecCustomer GOrder 10422 / 5—4 / 5Pizza thanda thaShikayat banayein');
    expect(within(rows[1]!).getByRole('link', { name: 'SH-0056' })).toHaveAttribute('href', '/pos/complaints?id=c56');
    expect(rows[2]).toHaveTextContent('Shikayat bani');
    await waitFor(() => expect(screen.getByLabelText('Reviews ka khulasa')).toHaveTextContent('Ausat4.0 / 5Reviews is mahine263 se kam4Shikayat bani2'));
    const today = karachiToday();
    expect(params(stub.calls('GET', '/api/pos/reviews')[0]!.url)).toEqual(periodDays('THIS_MONTH', today));
    await userEvent.click(screen.getByRole('button', { name: 'Aaj' }));
    await waitFor(() => expect(params(stub.calls('GET', '/api/pos/reviews/summary').at(-1)!.url)).toEqual({ from: today, to: today }));
  });

  it('no rating: "—"; no review: the empty state; without complaint.manage no "Shikayat banayein"', async () => {
    let list: ReviewRow[] = [REVIEW];
    stubApi(reviewRoutes({ 'GET /api/pos/reviews': () => json(list), 'GET /api/pos/reviews/summary': () => json({ average: null, count: 0, low: 0, complaints: 0 }) }));
    renderWithAuth(<ReviewsPage />, { role: 'CASHIER', permissions: ['review.view'] });
    await screen.findByRole('table', { name: 'Reviews' });
    expect(screen.queryByRole('button', { name: 'Shikayat banayein' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Review likhein' })).not.toBeInTheDocument();
    list = [];
    await userEvent.click(screen.getByRole('button', { name: 'Yeh hafta' }));
    expect(await screen.findByText('Koi review nahi')).toBeInTheDocument();
    expect(screen.getByLabelText('Reviews ka khulasa')).toHaveTextContent('Ausat—');
  });

  it('a new review needs a rating and someone or an order; then it is saved and the list read again', async () => {
    let sent: { body: Record<string, unknown>; key: string | undefined } | null = null;
    const stub = stubApi(reviewRoutes({ 'POST /api/pos/reviews': ({ init }) => ((sent = { body: body(init), key: keyOf(init) }), json(REVIEW, 201)) }));
    renderWithAuth(<ReviewsPage />, { role: 'CASHIER' });
    await userEvent.click(await screen.findByRole('button', { name: '+ Review likhein' }));
    const dialog = within(screen.getByRole('dialog'));
    const save = () => userEvent.click(dialog.getByRole('button', { name: 'Review save karein' }));
    await save();
    expect(dialog.getByRole('alert')).toHaveTextContent('Order, naam ya phone');
    await userEvent.type(dialog.getByLabelText('Phone'), '0300-0000009');
    await save();
    expect(dialog.getByRole('alert')).toHaveTextContent('kam se kam aik number');
    await userEvent.selectOptions(dialog.getByLabelText('Khana'), '2 / 5');
    await userEvent.type(dialog.getByLabelText('Baat'), 'Thanda tha');
    await save();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent).toEqual({ body: { contact_phone: '0300-0000009', food: 2, remark: 'Thanda tha' }, key: expect.stringMatching(/^[A-Za-z0-9_-]{1,128}$/) as string });
    await waitFor(() => expect(stub.calls('GET', '/api/pos/reviews')).toHaveLength(2));
  });
});

describe('the small rules', () => {
  it('order search: letters or 7 digits are a customer, a shorter number a bill or order, over 31 days', async () => {
    const stub = stubApi({ 'GET /api/pos/orders': () => json([ORDER]) });
    await searchOrders('Ali');
    await searchOrders('0300-0000001');
    expect(await searchOrders('1042')).toHaveLength(1);
    const asked = stub.calls('GET', '/api/pos/orders').map(call => params(call.url));
    expect(asked.map(query => [query.customer, query.bill_no, query.order_no])).toEqual([['Ali', undefined, undefined], ['0300-0000001', undefined, undefined], [undefined, '1042', undefined], [undefined, undefined, '1042']]);
    const days = (Date.parse(asked[0]!.to!) - Date.parse(asked[0]!.from!)) / 86_400_000;
    expect(days).toBeGreaterThan(30.9);
    expect(days).toBeLessThanOrEqual(31);
    expect(await searchOrders('--')).toEqual([]);
  });

  it('times are Asia/Karachi: Aaj, Kal (tomorrow only), else the date', () => {
    const now = new Date('2026-12-24T10:00:00Z');
    expect(whenText('2026-12-24T16:00:00Z', now)).toBe('Aaj 9:00 PM');
    expect(whenText('2026-12-25T09:00:00Z', now)).toBe('Kal 2:00 PM');
    expect(whenText('2026-12-23T09:00:00Z', now)).toBe('23 Dec 2:00 PM');
    expect(whenText('2027-01-02T09:00:00Z', now)).toBe('2 Jan 2027 2:00 PM');
    expect(instantOf(localOf('2026-12-24T19:30:00.000Z'))).toBe('2026-12-25T00:30:00+05:00');
  });

  it('text and history lines; reopening is named', () => {
    expect(cleanText(' aik\r\ndo\n\nteen ')).toBe('aik do teen');
    expect(cleanText('  ')).toBeUndefined();
    const closed = { ...EVENT, status: 'CLOSED' as const };
    expect(eventText({ ...closed, status: 'IN_PROGRESS', note: 'Phir call aayi', priority: 'CRITICAL' }, closed)).toBe('Cashier 1: "Phir call aayi" · Dobara kholi · Ahmiyat: Bohat zyada');
  });

  it.each(['COMPLAINT_NOTE_REQUIRED', 'COMPLAINT_NOTHING_TO_SAVE', 'COMPLAINT_ORDER_INVALID', 'COMPLAINT_ASSIGNEE_INVALID', 'REVIEW_ORDER_INVALID', 'COMPLAINT_EXPORT_TOO_LARGE', 'REVIEW_EXPORT_TOO_LARGE', 'COMPLAINT_NOT_FOUND', 'REVIEW_NOT_FOUND', 'COMPLAINT_CHANGED', 'COMPLAINT_STATUS_INVALID', 'REVIEW_ALREADY_COMPLAINT'])('%s has its own message', code => {
    expect(describePosError(new ApiError(409, code, 'server text'))).toMatch(new RegExp(`^(?!server text).+\\(409 · ${code}\\)$`));
  });
});
