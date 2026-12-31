import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { addDays, karachiToday } from '../../../lib/format';
import { defaultPermissions } from '../../../test/permissions';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { NewComplaintPage } from '../feedback/NewComplaintPage';
import { CustomerPage, periodOf } from '../pay/CustomerPage';
import { CustomerDrawer } from '../pay/CustomersPage';
import type { CustomerOrderRow, CustomerPageSummary } from '../types';
import { renderCustomers } from './customer-routes';
import { ALI, CASH, customerDetail, json } from './pos3-fixtures';

/* CRM-1, one customer's page (docs/engineering/crm-1-customer-page-contract.md 4, 5). */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NOON = `${karachiToday()}T07:00:00.000Z`;
const SUMMARY: CustomerPageSummary = {
  orders: { order_count: 14, spend: '18600.00', average: '1328.57', first_order_at: '2026-08-03T07:00:00.000Z', last_order_at: NOON,
    dishes: [{ menu_item_id: 'i1', name: 'Chicken Karahi', orders: 9, quantity: 9 }, { menu_item_id: 'i2', name: 'Naan', orders: 8, quantity: 31 }] },
  complaints: { count: 1 }, reviews: { count: 2 }, bookings: { count: 0 },
};
const ORDER: CustomerOrderRow = {
  id: 'o1', order_number: 1482, order_type: 'DELIVERY', order_reference: null, created_at: NOON, grand_total: '1640.00', payment_state: 'PAID', on_credit: true, refunded: '100.00',
  items: [{ item_name: 'Chicken Karahi', size_name: 'Half', quantity: 1 }, { item_name: 'Naan', size_name: 'Regular', quantity: 4 }],
};
const BASE = '/api/pos/customers/cu1';
const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  'GET /api/pos/customers': () => json([ALI]),
  'GET /api/pos/customer-labels': () => json({ groups: [], levels: [] }),
  'GET /api/pos/approval-requests': () => json([]),
  [`GET ${BASE}`]: () => json(customerDetail({ figures: { order_count: 48, last_order_at: NOON, spend: '71200.00' } })),
  [`GET ${BASE}/addresses`]: () => json({ items: [] }),
  [`GET ${BASE}/summary`]: () => json(SUMMARY),
  [`GET ${BASE}/orders`]: () => json([ORDER]),
  ...more,
});
const open = async (options: Parameters<typeof renderCustomers>[0] = { role: 'MANAGER' }) => {
  renderCustomers({ route: '/pos/customers/cu1', ...options });
  return screen.findByRole('region', { name: 'Customer' });
};
const query = (api: ReturnType<typeof stubApi>, path: string) => Object.fromEntries(api.calls('GET', path).at(-1)!.url.searchParams);

describe('CRM-1: one customer\'s page', () => {
  it('tiles, orders and dishes of 90 days; another period asks again for both', async () => {
    const api = stubApi(routes());
    const page = await open();
    const user = userEvent.setup();
    const tiles = within(page).getByLabelText('Khulasa');
    await waitFor(() => expect(tiles).toHaveTextContent('Orders14Shuru se: 48KhareedariRs 18,600Shuru se: Rs 71,200Ausat billRs 1,328.57Aakhri orderAajPehla: 03 Aug 2026'));
    expect(within(page).getByRole('region', { name: 'Pasand ki dishes' })).toHaveTextContent('1. Chicken Karahi9 orders · 9 adad2. Naan8 orders · 31 adad');
    const row = (await within(page).findByRole('button', { name: '#1482' })).closest('tr')!;
    expect(row).toHaveTextContent('1 x Chicken Karahi');
    expect(row).toHaveTextContent('Rs 1,640');
    expect(row).toHaveTextContent('PaidUdhaarWapas Rs 100');
    const today = karachiToday();
    for (const part of ['summary', 'orders']) expect(query(api, `${BASE}/${part}`)).toEqual({ from: addDays(today, -89), to: today });
    await user.selectOptions(within(page).getByLabelText('Muddat'), 'Shuru se');
    await waitFor(() => expect(api.calls('GET', `${BASE}/orders`)).toHaveLength(2));
    for (const part of ['summary', 'orders']) expect(query(api, `${BASE}/${part}`)).toEqual({});
  });

  it('the periods in Karachi days', () => {
    expect(periodOf('D90', '2026-12-30')).toEqual({ from: '2026-10-02', to: '2026-12-30' });
    expect(periodOf('D30', '2026-12-30')).toEqual({ from: '2026-12-01', to: '2026-12-30' });
    expect(periodOf('YEAR', '2026-12-30')).toEqual({ from: '2026-01-01', to: '2026-12-30' });
    expect(periodOf('ALL', '2026-12-30')).toEqual({});
  });

  it('each tab reads when it is opened, for this customer', async () => {
    const api = stubApi(routes({
      'GET /api/pos/complaints': () => json([{ id: 'c1', complaint_no: 'SH-7', created_at: NOON, order: null, contact_name: 'Ali', contact_phone: null, category: 'LATE_DELIVERY', subject: 'Der se aaya', priority: 'LOW', status: 'RESOLVED', overdue: false, assigned_to: null, due_at: null, version: 1 }]),
      'GET /api/pos/reviews': () => json([{ id: 'r1', created_at: NOON, order: { id: 'o1', order_number: 1482 }, contact_name: 'Ali', contact_phone: null, food: 5, delivery: 3, staff: null, remark: 'Achha', low: false, created_by_name: 'Sana', complaint: null, complaint_made: false }]),
      'GET /api/pos/bookings': () => json([]),
    }));
    const page = await open();
    const user = userEvent.setup();
    for (const list of ['complaints', 'reviews', 'bookings']) expect(api.calls('GET', `/api/pos/${list}`)).toHaveLength(0);
    await user.click(await within(page).findByRole('tab', { name: 'Shikayat (1)' }));
    expect(await within(page).findByRole('link', { name: 'SH-7' })).toHaveAttribute('href', '/pos/complaints?id=c1');
    await user.click(within(page).getByRole('tab', { name: 'Reviews (2)' }));
    expect(await within(page).findByText('Achha')).toBeInTheDocument();
    await user.click(within(page).getByRole('tab', { name: 'Bookings (0)' }));
    expect(await within(page).findByText('Koi booking nahi')).toBeInTheDocument();
    for (const list of ['complaints', 'reviews', 'bookings']) expect(query(api, `/api/pos/${list}`)).toEqual({ customer_id: 'cu1' });
    await user.click(within(page).getByRole('tab', { name: 'Udhaar ka khata' }));
    expect(within(page).getByTestId('ledger-2')).toHaveTextContent('Credit bill');
  });

  it('a Cashier sees no Rs spent; a role without the parts\' rights sees neither their tabs nor asks for them', async () => {
    const orders = { ...SUMMARY.orders! };
    delete orders.spend;
    delete orders.average;
    const cashier = { [`GET ${BASE}`]: () => json(customerDetail({ figures: { order_count: 48, last_order_at: NOON } })) };
    stubApi(routes({ ...cashier, [`GET ${BASE}/summary`]: () => json({ ...SUMMARY, orders }) }));
    let page = await open({ role: 'CASHIER' });
    await waitFor(() => expect(within(page).getByLabelText('Khulasa')).toHaveTextContent('Orders14Shuru se: 48Aakhri orderAaj'));
    expect(within(page).getByLabelText('Khulasa')).not.toHaveTextContent('Rs');
    expect(within(page).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    document.body.innerHTML = '';
    const api = stubApi(routes({ ...cashier, [`GET ${BASE}/summary`]: () => json({ orders: null, complaints: null, reviews: null, bookings: null }) }));
    const permissions = defaultPermissions('CASHIER').filter(code => !['pos.order.view', 'complaint.view', 'complaint.manage', 'review.view', 'booking.view', 'crm.followup.view'].includes(code));
    page = await open({ role: 'CASHIER', permissions });
    expect(within(page).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Udhaar ka khata']);
    await waitFor(() => expect(within(page).getByLabelText('Khulasa')).toHaveTextContent('Orders (shuru se)48Aakhri orderAaj'));
    expect(within(page).queryByRole('region', { name: 'Pasand ki dishes' })).not.toBeInTheDocument();
    expect(within(page).queryByRole('link', { name: 'Shikayat likhein' })).not.toBeInTheDocument();
    expect(api.calls('GET', `${BASE}/orders`)).toHaveLength(0);
  });

  it('back shows the list with its search, filters and sort; the name searched for is never in the address', async () => {
    const api = stubApi(routes());
    const user = userEvent.setup();
    const { router } = renderCustomers({ role: 'MANAGER' });
    await user.type(await screen.findByPlaceholderText(/Naam ya phone/), 'Ali');
    await user.selectOptions(screen.getByLabelText('Kaun'), 'NOT_SEEN_30');
    await user.click(await screen.findByRole('button', { name: /^Orders/ }));
    await waitFor(() => expect(query(api, '/api/pos/customers')).toMatchObject({ search: 'Ali', who: 'NOT_SEEN_30', sort: 'orders' }));
    await user.click(await screen.findByRole('button', { name: 'Ali Traders kholein' }));
    await screen.findByRole('region', { name: 'Customer' });
    expect(router.state.location.pathname + router.state.location.search).toBe('/pos/customers/cu1');
    const before = api.calls('GET', '/api/pos/customers').length;
    await user.click(screen.getByRole('button', { name: '← Customers' }));
    expect(await screen.findByPlaceholderText(/Naam ya phone/)).toHaveValue('Ali');
    expect(router.state.location.search).toBe('');
    await waitFor(() => expect(api.calls('GET', '/api/pos/customers').length).toBe(before + 1));
    expect(query(api, '/api/pos/customers')).toMatchObject({ search: 'Ali', who: 'NOT_SEEN_30', sort: 'orders' });
  });

  it('two clicks at once open the page once', async () => {
    stubApi(routes());
    renderCustomers({ role: 'MANAGER' });
    const button = await screen.findByRole('button', { name: 'Ali Traders kholein' });
    act(() => {
      button.click();
      button.click();
    });
    await screen.findByRole('region', { name: 'Customer' });
    await userEvent.setup().click(screen.getByRole('button', { name: '← Customers' }));
    expect(await screen.findByRole('table', { name: 'Customers' })).toBeInTheDocument();
  });

  it('the window over the Counter (Due orders) still edits and receives through the same record', async () => {
    const onSaved = vi.fn();
    const api = stubApi(routes({ [`PATCH ${BASE}`]: () => json({ ...ALI, name: 'Ali Sons' }), 'GET /api/pos/payment-methods': () => json([CASH]) }));
    const user = userEvent.setup();
    renderWithAuth(<CustomerDrawer customerId="cu1" onSaved={onSaved} onClose={() => undefined} onOpen={() => undefined} />, { role: 'MANAGER' });
    const drawer = await screen.findByRole('dialog', { name: 'Customer' });
    expect(await within(drawer).findByTestId('ledger-2')).toBeInTheDocument();
    expect(within(drawer).getByTestId('customer-labels')).toHaveTextContent('Orders48');
    await user.click(within(drawer).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Ali Traders' });
    await user.clear(within(form).getByLabelText(/^Name/));
    await user.type(within(form).getByLabelText(/^Name/), 'Ali Sons');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(api.calls('PATCH', BASE)[0]!.body).toEqual({ name: 'Ali Sons' });
    await user.click(within(await screen.findByRole('dialog', { name: 'Customer' })).getByRole('button', { name: 'Receive payment' }));
    expect(await screen.findByRole('dialog', { name: 'Receive payment · Ali Sons' })).toBeInTheDocument();
  });

  it('an unknown customer and a failed summary say so and can be tried again', async () => {
    let refuse = true;
    stubApi(routes({ [`GET ${BASE}/summary`]: () => (refuse ? apiError(500, 'INTERNAL_ERROR') : json(SUMMARY)) }));
    const page = await open();
    const failed = (await within(page).findByText('Khulasa nahi aa saka')).closest('div')!;
    refuse = false;
    await userEvent.setup().click(within(failed.parentElement!).getByRole('button', { name: /again|retry/i }));
    expect(await within(page).findByText('Rs 18,600')).toBeInTheDocument();

    document.body.innerHTML = '';
    stubApi(routes({ [`GET ${BASE}`]: () => apiError(404, 'CUSTOMER_NOT_FOUND') }));
    renderCustomers({ route: '/pos/customers/cu1' });
    expect(await screen.findByText('Customer nahi khul saka')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '← Customers' })).toBeInTheDocument();
  });

  it('"Shikayat likhein" fills in name and phone, not through the address', async () => {
    stubApi(routes({ 'GET /api/pos/complaints/staff': () => json({ items: [] }) }));
    const { router } = renderWithAuth(
      <Routes>
        <Route path="/pos/customers/:id" element={<CustomerPage />} />
        <Route path="/pos/complaints/new" element={<NewComplaintPage />} />
      </Routes>,
      { role: 'CASHIER', route: '/pos/customers/cu1' },
    );
    await userEvent.setup().click(await screen.findByRole('link', { name: 'Shikayat likhein' }));
    expect(await screen.findByLabelText('Customer ka naam')).toHaveValue('Ali Traders');
    expect(screen.getByLabelText('Phone')).toHaveValue('0300-1234567');
    expect(router.state.location.search).toBe('');
  });
});
