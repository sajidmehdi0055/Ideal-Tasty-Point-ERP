import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { CustomerListsPage } from '../pay/CustomerListsPage';
import { CustomerPage } from '../pay/CustomerPage';
import { CustomerDrawer } from '../pay/CustomersPage';
import { CustomerListLimitsPage } from '../setup/CustomerListLimitsPage';
import type { CustomerRow } from '../types';
import { renderCustomers } from './customer-routes';
import { ALI, customerDetail, json } from './pos3-fixtures';

/* CRM-2 (docs/engineering/crm-2-customer-lists-contract.md 5, 7): the lists, their limits, allergy and preference. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const LIMITS = { crm_new_days: 30, crm_regular_days: 30, crm_regular_orders: 4, crm_not_seen_days: 30, crm_lost_days: 60, crm_top_days: 90, crm_top_count: 50, crm_complaint_days: 90 };
const COUNTS = { NEW: 38, REGULAR: 112, NOT_SEEN: 204, LOST: 87, TOP: 50, CREDIT: 19, COMPLAINT: 11 };
const ago = (days: number) => new Date(Date.now() - days * 86_400_000 - 60_000).toISOString();
const row = (over: Partial<CustomerRow> = {}): CustomerRow => ({ ...ALI, level: null, figures: { order_count: 22, last_order_at: ago(66) }, ...over });
const LIST = '/api/pos/customers';
const SETTINGS = '/api/pos/customer-list-settings';
const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  'GET /api/pos/customer-lists': () => json({ limits: LIMITS, counts: COUNTS }),
  [`GET ${LIST}`]: () => json([row()]),
  'GET /api/pos/customer-labels': () => json({ groups: [], levels: [] }),
  'GET /api/pos/approval-requests': () => json([]),
  [`GET ${LIST}/cu1`]: () => json(customerDetail()),
  [`GET ${LIST}/cu1/addresses`]: () => json({ items: [] }),
  [`GET ${LIST}/cu1/summary`]: () => json({ orders: null, complaints: null, reviews: null, bookings: null }),
  [`GET ${LIST}/cu1/orders`]: () => json([]),
  ...more,
});
const open = (options: Parameters<typeof renderWithAuth>[1] = { role: 'MANAGER' }) => renderWithAuth(
  <Routes>
    <Route path="/pos/customer-lists" element={<CustomerListsPage />} />
    <Route path="/pos/customers/:id" element={<CustomerPage />} />
  </Routes>, { route: '/pos/customer-lists', ...options });
const asked = (api: ReturnType<typeof stubApi>, path = LIST) => Object.fromEntries(api.calls('GET', path).at(-1)!.url.searchParams);
const card = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Lists' })).findByRole('button', { name });

describe('Customer lists', () => {
  it('seven cards with their limit and count; opens on the second "not seen" list, the newest gone first', async () => {
    const api = stubApi(routes());
    open();
    await card(/^60 din se nahi aaye/);
    await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Lists' })).getAllByRole('button').map(button => button.textContent)).toEqual([
      'NayePehla order 30 din mein38', 'Rozana wale30 din mein 4+ orders112', '30 din se nahi aayeIn mein 87 woh jo 60 din se nahi aaye204',
      '60 din se nahi aayeAakhri order se itne din guzar gaye87', 'Zyada khareedne wale90 din, upar ke 5050', 'Udhaar waleRaqam baqi hai19', 'Shikayat wale90 din mein11']));
    const list = await screen.findByRole('region', { name: '60 din se nahi aaye' });
    expect(within(list).getByRole('heading')).toHaveTextContent('60 din se nahi aaye · 87 customers');
    expect(await within(list).findByRole('row', { name: /Ali Traders/ })).toHaveTextContent(/22.*66 din/);
    expect(asked(api)).toEqual({ list: 'LOST', sort: 'last_order', figures: 'true', limit: '50' });
    expect(screen.getByRole('link', { name: 'Hadein badlein' })).toHaveAttribute('href', '/pos-setup/customer-lists');
  });

  it('top buyers with the Rs of the days for a Manager; a Cashier sees who, no Rs and no such order', async () => {
    let api = stubApi(routes({ [`GET ${LIST}`]: () => json([row({ figures: { order_count: 22, last_order_at: ago(2), spend: '90000.00', list_spend: '18600.00' } })]) }));
    open();
    const user = userEvent.setup();
    await user.click(await card(/Zyada khareedne wale/));
    expect(await screen.findByRole('columnheader', { name: 'Khareedari (90 din)' })).toBeInTheDocument();
    expect(await screen.findByRole('row', { name: /Ali Traders/ })).toHaveTextContent('Rs 18,600');
    expect(asked(api)).toMatchObject({ list: 'TOP', sort: 'list_spend' });

    document.body.innerHTML = '';
    api = stubApi(routes());
    open({ role: 'CASHIER' });
    await user.click(await card(/Zyada khareedne wale/));
    await waitFor(() => expect(asked(api)).toMatchObject({ list: 'TOP', sort: 'last_order' }));
    expect(await screen.findByRole('row', { name: /Ali Traders/ })).not.toHaveTextContent('Rs');
    expect(screen.queryByRole('columnheader', { name: /Khareedari/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Hadein badlein' })).not.toBeInTheDocument();
  });

  it('credit shows what is owed and the marks; without complaint.view no complaint card', async () => {
    stubApi(routes({
      'GET /api/pos/customer-lists': () => json({ limits: LIMITS, counts: { ...COUNTS, COMPLAINT: null } }),
      [`GET ${LIST}`]: () => json([row({ outstanding: '700.00', active: false, blacklisted: true })]),
    }));
    open({ role: 'CASHIER', permissions: defaultPermissions('CASHIER').filter(code => !code.startsWith('complaint.')) });
    const user = userEvent.setup();
    await user.click(await card(/Udhaar wale/));
    expect(await screen.findByRole('columnheader', { name: 'Baqi raqam' })).toBeInTheDocument();
    const line = await screen.findByRole('row', { name: /Ali Traders/ });
    for (const text of ['Rs 700', 'Band', 'Blacklist']) expect(line).toHaveTextContent(text);
    expect(screen.queryByRole('button', { name: /Shikayat wale/ })).not.toBeInTheDocument();
  });

  it('back from a customer shows the same list and search; the name is not in the address', async () => {
    const api = stubApi(routes());
    const { router } = open();
    const user = userEvent.setup();
    await user.click(await card(/^Naye/));
    await user.type(screen.getByPlaceholderText('Naam ya phone'), 'Ali');
    await waitFor(() => expect(asked(api)).toMatchObject({ list: 'NEW', search: 'Ali' }));
    await user.click(await screen.findByRole('button', { name: 'Ali Traders kholein' }));
    await screen.findByRole('region', { name: 'Customer' });
    await user.click(screen.getByRole('button', { name: '← Customer lists' }));
    expect(await screen.findByPlaceholderText('Naam ya phone')).toHaveValue('Ali');
    expect(await screen.findByRole('region', { name: 'Naye' })).toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search).toBe('/pos/customer-lists');
    expect(asked(api)).toMatchObject({ list: 'NEW', search: 'Ali' });
  });

  it('counts that fail say so and can be asked again; the list still opens', async () => {
    let fail = true;
    stubApi(routes({ 'GET /api/pos/customer-lists': () => (fail ? apiError(500, 'INTERNAL_ERROR', 'Operation failed') : json({ limits: LIMITS, counts: COUNTS })) }));
    open();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Tadaad nahi aa saki');
    expect(await screen.findByRole('row', { name: /Ali Traders/ })).toBeInTheDocument();
    fail = false;
    await userEvent.setup().click(within(alert).getByRole('button', { name: 'Dobara koshish' }));
    expect(await card(/^60 din se nahi aaye.*87/)).toBeInTheDocument();
  });

  it('an empty list, no access and the breadcrumbs', async () => {
    stubApi(routes({ [`GET ${LIST}`]: () => json([]) }));
    open();
    expect(await screen.findByText('Is list mein abhi koi customer nahi')).toBeInTheDocument();
    document.body.innerHTML = '';
    open({ role: 'MANAGER', permissions: [] });
    expect(await screen.findByText("You don't have access to Customer lists")).toBeInTheDocument();
    expect(getBreadcrumb('/pos/customer-lists')).toEqual({ title: 'Customer lists', crumbs: ['Customers', 'Customer lists'] });
    expect(getBreadcrumb('/pos-setup/customer-lists')).toEqual({ title: 'Customer lists', crumbs: ['Settings', 'POS setup', 'Customer lists'] });
  });
});

describe('the limits', () => {
  const openLimits = (options: Parameters<typeof renderWithAuth>[1] = { role: 'MANAGER' }) => renderWithAuth(<CustomerListLimitsPage />, { route: '/pos-setup/customer-lists', ...options });

  it('sends only what changed; the second list needs more days than the first', async () => {
    const api = stubApi({ [`GET ${SETTINGS}`]: () => json(LIMITS), [`PATCH ${SETTINGS}`]: () => json({ ...LIMITS, crm_not_seen_days: 45, crm_top_count: 20 }) });
    openLimits();
    const user = userEvent.setup();
    const save = await screen.findByRole('button', { name: 'Mahfooz karein' });
    expect(save).toBeDisabled();
    const type = async (label: string, text: string) => {
      await user.clear(screen.getByLabelText(label));
      if (text) await user.type(screen.getByLabelText(label), text);
    };
    await type('Nahi aaye pehli list, din', '60');
    expect(screen.getByRole('alert')).toHaveTextContent('Doosri list ke din pehli list se zyada hone chahiye.');
    expect(save).toBeDisabled();
    await type('Nahi aaye pehli list, din', '');
    expect(screen.getByRole('alert')).toHaveTextContent('1 se 364 tak');
    await type('Nahi aaye pehli list, din', '45');
    await type('Zyada khareedne wale, tadaad', '20');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(save);
    await waitFor(() => expect(api.calls('PATCH', SETTINGS)[0]!.body).toEqual({ crm_not_seen_days: 45, crm_top_count: 20 }));
    await waitFor(() => expect(save).toBeDisabled());
    expect(screen.getByLabelText('Zyada khareedne wale, tadaad')).toHaveValue('20');
  });

  it('a refused save keeps what was typed; no access without pos.setup', async () => {
    stubApi({ [`GET ${SETTINGS}`]: () => json(LIMITS), [`PATCH ${SETTINGS}`]: () => apiError(500, 'INTERNAL_ERROR', 'Operation failed') });
    openLimits();
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Naye, din'), '0');
    await user.click(screen.getByRole('button', { name: 'Mahfooz karein' }));
    expect(await screen.findByText(/Hadein save nahi huin/)).toBeInTheDocument();
    expect(screen.getByLabelText('Naye, din')).toHaveValue('300');
    document.body.innerHTML = '';
    openLimits({ role: 'CASHIER' });
    expect(screen.getByText("You don't have access to Customer lists")).toBeInTheDocument();
  });
});

describe('allergy and preference', () => {
  it('on the page only when written; the form sends only the changed text, empty clears', async () => {
    let saved = customerDetail({ allergy: 'Mungphali', preference: 'Kam mirch' });
    const api = stubApi(routes({ [`GET ${LIST}/cu1`]: () => json(saved), [`PATCH ${LIST}/cu1`]: ({ body }) => json((saved = { ...saved, ...(body as object) })) }));
    renderCustomers({ role: 'MANAGER', route: '/pos/customers/cu1' });
    expect(await screen.findByTestId('customer-allergy')).toHaveTextContent('ALLERGYMungphali');
    expect(screen.getByTestId('customer-preference')).toHaveTextContent('PasandKam mirch');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog');
    await user.clear(within(form).getByLabelText(/^Allergy/));
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH', `${LIST}/cu1`)[0]!.body).toEqual({ allergy: null }));
    await waitFor(() => expect(screen.queryByTestId('customer-allergy')).not.toBeInTheDocument());
    expect(screen.getByTestId('customer-preference')).toBeInTheDocument();
  });

  it('the Counter\'s drawer does not show the allergy (CRM-6)', async () => {
    stubApi(routes({ [`GET ${LIST}/cu1`]: () => json(customerDetail({ allergy: 'Mungphali' })) }));
    renderWithAuth(<CustomerDrawer customerId="cu1" onSaved={() => undefined} onClose={() => undefined} onOpen={() => undefined} />, { role: 'MANAGER' });
    expect(await screen.findByTestId('customer-detail')).not.toHaveTextContent('Mungphali');
  });
});
