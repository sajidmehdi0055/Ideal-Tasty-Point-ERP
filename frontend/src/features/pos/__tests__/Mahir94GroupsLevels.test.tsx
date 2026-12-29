import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { MANAGER_CODES } from '../../../test/permissions';
import { addDays, karachiToday } from '../../../lib/format';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { PosPage } from '../order/PosPage';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { lastOrderText } from '../pay/CustomerFilters';
import { renderCustomers } from './customer-routes';
import { PosCustomerLabelsPage, ruleText } from '../setup/CustomerLabelsPage';
import type { CounterCustomer, CustomerGroupRow, CustomerLabels, CustomerLevelRow, CustomerRow } from '../types';
import { counterCustomer, createdOrder, json, menuHolder, POS2_MENU, stubCounterApi } from './pos2-fixtures';
import { customer, customerDetail } from './pos3-fixtures';

/* Mahir 9.4 (docs/engineering/mahir-9.4-groups-levels-contract.md 7): customer groups and levels, the screens. Only fetch is stubbed. */

const GOLD = { id: 'l-gold', name: 'Gold', colour: 'AMBER' as const };
const SILVER = { id: 'l-silver', name: 'Silver', colour: 'GREY' as const };
const GHAR = { id: 'g-ghar', name: 'Ghar' };
const DAFTAR = { id: 'g-daftar', name: 'Daftar' };
const LABELS: CustomerLabels = { groups: [GHAR, DAFTAR], levels: [GOLD, SILVER] };
const NOON = `${karachiToday()}T07:00:00.000Z`;

const ALI = customer({ group: GHAR, level: GOLD, figures: { order_count: 48, last_order_at: NOON, spend: '71200.00' } });
const BILAL = customer({ id: 'cu2', name: 'Bilal Store', phone: '0321-7654321', active: false, outstanding: '0.00', group: null, level: null, figures: { order_count: 1, last_order_at: null, spend: '640.00' } });
const withoutSpend = (row: CustomerRow): CustomerRow => ({ ...row, figures: { order_count: row.figures!.order_count, last_order_at: row.figures!.last_order_at } });
/** An answer of the present customer calls: no level, no figures. */
const plain = (row: CustomerRow): CustomerRow => {
  const answer = { ...row };
  delete answer.level;
  delete answer.figures;
  return answer;
};

const LIST = 'GET /api/pos/customers';
const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  [LIST]: () => json([ALI, BILAL]),
  'GET /api/pos/customer-labels': () => json(LABELS),
  'GET /api/pos/customers/cu1': () => json(customerDetail({ ...ALI, level: { ...GOLD, held_until: '2027-01-12T07:00:00.000Z' } })),
  'GET /api/pos/customers/cu1/addresses': () => json({ items: [] }),
  'GET /api/pos/customers/cu1/summary': () => json({ orders: { order_count: 3, spend: '900.00', average: '300.00', first_order_at: NOON, last_order_at: NOON, dishes: [] }, complaints: { count: 0 }, reviews: { count: 0 }, bookings: { count: 0 } }),
  'GET /api/pos/customers/cu1/orders': () => json([]),
  'GET /api/pos/approval-requests': () => json([]),
  ...more,
});
const openPage = async (role: 'OWNER' | 'MANAGER' | 'CASHIER' = 'OWNER', permissions?: string[]) => {
  renderCustomers({ role, ...(permissions ? { permissions } : {}), route: '/pos/customers' });
  await screen.findByRole('table', { name: 'Customers' });
  return userEvent.setup();
};
const headers = () => screen.getAllByRole('columnheader').map(cell => cell.textContent?.trim()).filter(Boolean);
const rowOf = (id: string) => within(screen.getByTestId(`customer-${id}`));
const lastQuery = (api: ReturnType<typeof stubApi>) => Object.fromEntries(api.calls('GET', '/api/pos/customers').at(-1)!.url.searchParams);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Mahir 9.4: Customers page', () => {
  it('shows group, level, orders, spend and last order; the outstanding stays; a switched-off customer reads "Band"', async () => {
    const api = stubApi(routes());
    await openPage();
    expect(headers()).toEqual(['Customer', 'Group', 'Level', 'Orders', 'Khareedari (kul)', 'Aakhri order', 'Outstanding', 'Kholein']);
    expect(lastQuery(api)).toEqual({ figures: 'true', limit: '50' });
    expect(screen.getByTestId('customer-cu1')).toHaveTextContent('Ali Traders0300-1234567GharGold48Rs 71,200AajRs 600Kholein');
    expect(screen.getByTestId('customer-cu2')).toHaveTextContent('Bilal StoreBand0321-7654321——1Rs 640—');
    expect(screen.getByText('Group aur level sirf pehchan hain. In se koi qeemat ya bill nahi badalta.')).toBeInTheDocument();
  });

  it('filters, "Udhaar wale" and sort ask the server; Limit, Available and Credit show only with "Udhaar wale"', async () => {
    const api = stubApi(routes());
    const user = await openPage();
    await screen.findByRole('option', { name: 'Gold' });
    await user.selectOptions(screen.getByLabelText('Group'), 'Ghar');
    await user.selectOptions(screen.getByLabelText('Level'), 'Baghair level');
    await user.selectOptions(screen.getByLabelText('Kaun'), '30 din se nahi aaye');
    await waitFor(() => expect(lastQuery(api)).toEqual({ group: 'g-ghar', level: 'none', who: 'NOT_SEEN_30', figures: 'true', limit: '50' }));
    await user.selectOptions(screen.getByLabelText('Kaun'), 'Udhaar wale');
    await waitFor(() => expect(lastQuery(api)).toEqual({ group: 'g-ghar', level: 'none', credit_allowed: 'true', figures: 'true', limit: '50' }));
    await screen.findByRole('table', { name: 'Customers' });
    expect(headers()).toEqual(expect.arrayContaining(['Outstanding', 'Limit', 'Available', 'Credit']));
    await user.click(screen.getByRole('button', { name: 'Khareedari (kul)' }));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ sort: 'spend' }));
    expect(await screen.findByRole('columnheader', { name: /Khareedari/ })).toHaveAttribute('aria-sort', 'descending');
    await user.click(screen.getByRole('button', { name: 'Orders' }));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ sort: 'orders' }));
    await user.click(await screen.findByRole('button', { name: /^Orders/ }));
    await waitFor(() => expect(lastQuery(api)).not.toHaveProperty('sort'));
  });

  it('a Cashier sees group, level and orders, but no Rs, no CSV, no ticks and no "+ Customer"', async () => {
    stubApi(routes({ [LIST]: () => json([ALI, BILAL].map(withoutSpend)) }));
    await openPage('CASHIER');
    expect(headers()).toEqual(['Customer', 'Group', 'Level', 'Orders', 'Aakhri order', 'Outstanding', 'Kholein']);
    expect(rowOf('cu1').getByText('Gold')).toBeInTheDocument();
    expect(screen.queryByText(/Khareedari/)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Customer' })).not.toBeInTheDocument();
  });

  it('CSV: not for a Manager until customer.export is ticked; the same filters and sort, no page', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const api = stubApi(routes({ 'GET /api/pos/customers.csv': () => new Response('name\n', { status: 200 }) }));
    const first = renderCustomers({ role: 'MANAGER' });
    await screen.findByRole('table', { name: 'Customers' });
    expect(screen.queryByRole('button', { name: 'CSV' })).not.toBeInTheDocument();
    first.unmount();
    const user = await openPage('MANAGER', [...MANAGER_CODES, 'customer.export']);
    await user.selectOptions(screen.getByLabelText('Kaun'), 'Naye is mahine');
    await user.click(await screen.findByRole('button', { name: 'Orders' }));
    await user.click(screen.getByRole('button', { name: 'CSV' }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/customers.csv')).toHaveLength(1));
    expect(Object.fromEntries(api.calls('GET', '/api/pos/customers.csv')[0]!.url.searchParams)).toEqual({ who: 'NEW_THIS_MONTH', sort: 'orders' });
  });

  it('loading, a labels error (the list still works), an empty filter, a list error with Try again, and no access', async () => {
    let answer: () => Response = () => json([]);
    stubApi(routes({ [LIST]: () => answer(), 'GET /api/pos/customer-labels': () => apiError(500, 'INTERNAL_ERROR', 'Server down') }));
    const view = renderCustomers({ role: 'OWNER' });
    expect(screen.getByText('Loading customers…')).toBeInTheDocument();
    expect(await screen.findByText('Abhi koi customer nahi')).toBeInTheDocument();
    expect(await screen.findByText(/^Groups aur levels nahi khule/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Group'), 'Baghair group');
    expect(await screen.findByText('Koi customer nahi mila')).toBeInTheDocument();
    answer = () => apiError(400, 'CUSTOMER_LEVEL_INVALID');
    await user.selectOptions(screen.getByLabelText('Level'), 'Baghair level');
    expect(await screen.findByText(/Yeh level nahi mila ya band hai/)).toBeInTheDocument();
    answer = () => json([ALI]);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('customer-cu1')).toBeInTheDocument();
    view.unmount();
    renderCustomers({ permissions: ['item.view'] });
    expect(screen.getByText("You don't have access to Customers")).toBeInTheDocument();
  });

  it('"Group lagayein" and "Group hatayein" for the ticked customers: one call each, the rows change in place', async () => {
    let refuse = true;
    const api = stubApi(routes({ 'POST /api/pos/customers/group': () => (refuse ? apiError(400, 'CUSTOMER_GROUP_INVALID') : json({ changed: 2 })) }));
    const user = await openPage();
    await user.click(screen.getByRole('checkbox', { name: 'Sab customers chunein' }));
    // A tick does not open the customer.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('2 customers chune');
    await user.click(screen.getByRole('button', { name: 'Group lagayein' }));
    const dialog = screen.getByRole('dialog', { name: 'Group lagayein' });
    const send = within(dialog).getByRole('button', { name: 'Group lagayein' });
    expect(send).toBeDisabled();
    await user.selectOptions(within(dialog).getByLabelText('Group'), 'Daftar');
    await user.click(send);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Yeh group nahi mila ya band hai');
    refuse = false;
    await user.click(send);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/customers/group')[1]!.body).toEqual({ customer_ids: ['cu1', 'cu2'], group_id: 'g-daftar' });
    expect(rowOf('cu1').getByText('Daftar')).toBeInTheDocument();
    expect(rowOf('cu2').getByText('Daftar')).toBeInTheDocument();
    expect(screen.queryByTestId('ticked-bar')).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Ali Traders chunein' }));
    await user.click(screen.getByRole('button', { name: 'Group hatayein' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Group hatayein' }));
    await waitFor(() => expect(rowOf('cu1').queryByText('Daftar')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/customers/group')[2]!.body).toEqual({ customer_ids: ['cu1'], group_id: null });
    expect(api.calls('GET', '/api/pos/customers')).toHaveLength(1);
  });

  it('more than 200 ticked customers cannot be sent', async () => {
    stubApi(routes({ [LIST]: () => json(Array.from({ length: 201 }, (_, i) => customer({ id: `c${i}`, name: `Customer ${i}` }))) }));
    const user = await openPage();
    await user.click(screen.getByRole('checkbox', { name: 'Sab customers chunein' }));
    expect(screen.getByRole('status')).toHaveTextContent('201 customers chune · aik baar mein zyada se zyada 200');
    expect(screen.getByRole('button', { name: 'Group lagayein' })).toBeDisabled();
  });

  it('the page shows group, "Gold 12 Jan tak" and the figures; an edit keeps level and figures', async () => {
    const api = stubApi(routes({
      'PATCH /api/pos/customers/cu1': () => json(plain({ ...ALI, name: 'Ali Sons' })),
      'POST /api/pos/customers/group': () => json({ changed: 1 }),
    }));
    const user = await openPage();
    await user.click(screen.getByRole('button', { name: 'Ali Traders kholein' }));
    const page = await screen.findByRole('region', { name: 'Customer' });
    expect(await within(page).findByTestId('customer-labels')).toHaveTextContent('Gold12 Jan takGroup: Ghar');
    const tiles = () => screen.getByLabelText('Khulasa');
    await waitFor(() => expect(tiles()).toHaveTextContent('Shuru se: 48'));
    expect(tiles()).toHaveTextContent('Shuru se: Rs 71,200');
    await user.click(within(page).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Ali Traders' });
    await within(form).findByRole('option', { name: 'Daftar' });
    expect(within(form).getByLabelText('Group')).toHaveValue('g-ghar');
    await user.clear(within(form).getByLabelText(/^Name/));
    await user.type(within(form).getByLabelText(/^Name/), 'Ali Sons');
    await user.selectOptions(within(form).getByLabelText('Group'), 'Daftar');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Ali Sons' })).toBeInTheDocument();
    // The group is its own call; the present edit call does not know it.
    expect(api.calls('PATCH', '/api/pos/customers/cu1')[0]!.body).toEqual({ name: 'Ali Sons' });
    expect(api.calls('POST', '/api/pos/customers/group')[0]!.body).toEqual({ customer_ids: ['cu1'], group_id: 'g-daftar' });
    expect(screen.getByTestId('customer-labels')).toHaveTextContent('Gold12 Jan takGroup: Daftar');
    expect(tiles()).toHaveTextContent('Shuru se: 48');
  });

  it('only the group changed: no edit call; a refusal stays in the form', async () => {
    const api = stubApi(routes({ 'POST /api/pos/customers/group': () => apiError(400, 'CUSTOMER_GROUP_INVALID') }));
    const user = await openPage();
    await user.click(screen.getByRole('button', { name: 'Ali Traders kholein' }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Ali Traders' });
    await user.selectOptions(within(form).getByLabelText('Group'), 'Koi group nahi');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Yeh group nahi mila ya band hai');
    expect(api.calls('PATCH', '/api/pos/customers/cu1')).toHaveLength(0);
    expect(api.calls('POST', '/api/pos/customers/group')[0]!.body).toEqual({ customer_ids: ['cu1'], group_id: null });
  });

  it('a new customer whose group fails: "Customer save ho gaya, group nahi laga"; the retry sends only the group', async () => {
    let refuse = true;
    const NEW = plain(customer({ id: 'cu1', name: 'Naya', phone: '0300-9999999' }));
    const api = stubApi(routes({
      [LIST]: () => json([BILAL]),
      'POST /api/pos/customers': () => json(NEW, 201),
      'POST /api/pos/customers/group': () => (refuse ? apiError(500, 'INTERNAL_ERROR', 'Server down') : json({ changed: 1 })),
    }));
    const user = await openPage('MANAGER');
    await user.click(screen.getByRole('button', { name: '+ Customer' }));
    const form = screen.getByRole('dialog', { name: 'Add customer' });
    await user.type(within(form).getByLabelText(/^Name/), 'Naya');
    await user.type(within(form).getByLabelText(/^Phone/), '0300-9999999');
    await within(form).findByRole('option', { name: 'Ghar' });
    await user.selectOptions(within(form).getByLabelText('Group'), 'Ghar');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    const half = await screen.findByRole('dialog', { name: 'Naya' });
    expect(within(half).getByRole('alert')).toHaveTextContent('Customer save ho gaya, group nahi laga.');
    refuse = false;
    await user.click(within(half).getByRole('button', { name: 'Dobara koshish' }));
    // Saved: his page opens.
    expect(await screen.findByRole('region', { name: 'Customer' })).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/customers')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/customers')[0]!.body).not.toHaveProperty('group_id');
    expect(api.calls('POST', '/api/pos/customers/group')).toHaveLength(2);
  });

  it('last order: Aaj, Kal, a day of this year, a day of another year', () => {
    expect(lastOrderText(NOON)).toBe('Aaj');
    expect(lastOrderText(`${addDays(karachiToday(), -1)}T07:00:00.000Z`)).toBe('Kal');
    expect(lastOrderText('2020-11-02T07:00:00.000Z')).toBe('02 Nov 2020');
    expect(lastOrderText(null)).toBe('—');
  });
});

describe('Mahir 9.4: Groups aur levels (setup)', () => {
  const group = (over: Partial<CustomerGroupRow> = {}): CustomerGroupRow => ({ ...GHAR, sort_order: 0, active: true, created_at: NOON, updated_at: NOON, customer_count: 1240, ...over });
  const level = (over: Partial<CustomerLevelRow> = {}): CustomerLevelRow => ({ ...GOLD, rank: 2, min_spend: '20000.00', min_orders: 15, window_days: 30, hold_days: 30, active: true, customer_count: 7, ...over });
  const silver = level({ ...SILVER, rank: 1, min_spend: '10000.00', min_orders: 8, customer_count: 12 });
  const setup = (more: Record<string, RouteHandler> = {}) =>
    stubApi({ 'GET /api/pos/customer-groups': () => json([group()]), 'GET /api/pos/customer-levels': () => json([level(), silver]), ...more });
  const open = async () => {
    renderWithAuth(<PosCustomerLabelsPage />, { role: 'MANAGER', route: '/pos-setup/customers' });
    await screen.findByTestId('level-row-l-gold');
    return userEvent.setup();
  };

  it('both cards as on the board; the rule in words', async () => {
    setup();
    await open();
    expect(await screen.findByTestId('group-row-g-ghar')).toHaveTextContent('Ghar1,240');
    expect(screen.getByTestId('level-row-l-gold')).toHaveTextContent('Gold30 din mein Rs 20,000 ya 15 orders30 din7');
    expect(screen.getByTestId('level-row-l-silver')).toHaveTextContent('Silver30 din mein Rs 10,000 ya 8 orders30 din12');
    expect(ruleText({ window_days: 7, min_spend: '0.00', min_orders: 3 })).toBe('7 din mein 3 orders');
    expect(ruleText({ window_days: 30, min_spend: '500.50', min_orders: 0 })).toBe('30 din mein Rs 500.50');
    expect(screen.getByText(/In se koi qeemat ya bill nahi badalta/)).toBeInTheDocument();
  });

  it('a group: added, a name that exists refused, switched off after the count of its customers', async () => {
    let refuse = true;
    const api = setup({
      'POST /api/pos/customer-groups': () => (refuse ? apiError(409, 'DUPLICATE_CUSTOMER_GROUP_NAME', 'x', { existing_id: 'g-ghar' }) : json(group({ id: 'g3', name: 'Dukandar', customer_count: 0 }), 201)),
      'PATCH /api/pos/customer-groups/g-ghar': () => json(group({ active: false })),
    });
    const user = await open();
    await user.click(await screen.findByRole('button', { name: '+ Group' }));
    const form = screen.getByRole('dialog', { name: 'Naya group' });
    await user.type(within(form).getByLabelText(/^Name/), 'Dukandar');
    await user.click(within(form).getByRole('button', { name: 'Group save' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Is naam ka group pehle se hai');
    refuse = false;
    await user.click(within(form).getByRole('button', { name: 'Group save' }));
    expect(await screen.findByTestId('group-row-g3')).toHaveTextContent('Dukandar0');
    expect(api.calls('POST', '/api/pos/customer-groups')[0]!.body).toEqual({ name: 'Dukandar', sort_order: 0 });

    await user.click(screen.getByRole('button', { name: 'Switch off Ghar' }));
    const question = screen.getByRole('dialog', { name: 'Ghar band karein?' });
    expect(question).toHaveTextContent('1,240 customers par yeh group laga hai.');
    await user.click(within(question).getByRole('button', { name: 'Switch off' }));
    expect(await screen.findByRole('button', { name: 'Switch on Ghar' })).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/pos/customer-groups/g-ghar')[0]!.body).toEqual({ active: false });
  });

  it('a new level: the checks, the colour, the warning; money goes as text; a used rank is refused', async () => {
    let refuse = true;
    const api = setup({ 'POST /api/pos/customer-levels': () => (refuse ? apiError(409, 'DUPLICATE_CUSTOMER_LEVEL_RANK') : json(level({ id: 'l3', name: 'Diamond', colour: 'BLUE', rank: 3 }), 201)) });
    const user = await open();
    const form = within(screen.getByRole('form', { name: 'Naya level' }));
    expect(form.getByText(/pichle bills par bhi/)).toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Level save' }));
    expect(form.getByText('Naam 1 se 40 huroof tak likhein.')).toBeInTheDocument();
    expect(form.getByText('1 se 99 tak likhein.')).toBeInTheDocument();
    expect(form.getByText('Khareedari ya orders, kam az kam aik shart likhein.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/customer-levels')).toHaveLength(0);
    await user.type(form.getByLabelText('Naam'), 'Diamond');
    await user.type(form.getByLabelText('Tarteeb (bara = behtar)'), '2');
    await user.type(form.getByLabelText('Khareedari Rs'), '50,000');
    await user.click(form.getByRole('radio', { name: 'Neela' }));
    await user.click(form.getByRole('button', { name: 'Level save' }));
    expect(await form.findByText(/Is tarteeb par pehle se aik level hai/)).toBeInTheDocument();
    refuse = false;
    await user.clear(form.getByLabelText('Tarteeb (bara = behtar)'));
    await user.type(form.getByLabelText('Tarteeb (bara = behtar)'), '3');
    await user.click(form.getByRole('button', { name: 'Level save' }));
    await waitFor(() => expect(screen.getByRole('form', { name: 'Naya level' })).toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/customer-levels')[1]!.body).toEqual({ name: 'Diamond', colour: 'BLUE', rank: 3, min_spend: '50000.00', min_orders: 0, window_days: 30, hold_days: 30 });
    // Every count can change: the list is read again.
    await waitFor(() => expect(api.calls('GET', '/api/pos/customer-levels')).toHaveLength(2));
  });

  it('an existing level: Edit fills the form and sends only the change; switch off asks first', async () => {
    const api = setup({ 'PATCH /api/pos/customer-levels/l-gold': ({ body }) => json(level(body as Partial<CustomerLevelRow>)) });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Edit Gold' }));
    const form = within(screen.getByRole('form', { name: 'Level badlein: Gold' }));
    expect(form.getByLabelText('Naam')).toHaveFocus();
    expect(form.getByLabelText('Khareedari Rs')).toHaveValue('20000');
    await user.clear(form.getByLabelText('Orders'));
    await user.type(form.getByLabelText('Orders'), '20');
    await user.click(form.getByRole('button', { name: 'Level save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/customer-levels/l-gold')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/customer-levels/l-gold')[0]!.body).toEqual({ min_orders: 20 });
    expect(await screen.findByRole('form', { name: 'Naya level' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Switch off Gold' }));
    const question = screen.getByRole('dialog', { name: 'Gold band karein?' });
    expect(question).toHaveTextContent('7 customers se yeh level foran hat jayega.');
    await user.click(within(question).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/customer-levels/l-gold')[1]!.body).toEqual({ active: false }));
  });

  it('empty, error with Try again, and no access without pos.setup', async () => {
    let fail = true;
    setup({ 'GET /api/pos/customer-groups': () => json([]), 'GET /api/pos/customer-levels': () => (fail ? apiError(500, 'INTERNAL_ERROR', 'Server down') : json([level()])) });
    const view = renderWithAuth(<PosCustomerLabelsPage />, { role: 'OWNER' });
    expect(await screen.findByText('Abhi koi group nahi')).toBeInTheDocument();
    expect(await screen.findByText('Levels nahi khule')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('level-row-l-gold')).toBeInTheDocument();
    view.unmount();
    renderWithAuth(<PosCustomerLabelsPage />, { permissions: ['menu.view'] });
    expect(screen.getByText("You don't have access to Groups aur levels")).toBeInTheDocument();
  });
});

describe('Mahir 9.4: the Counter', () => {
  beforeEach(() => {
    menuHolder.menu = POS2_MENU;
    localStorage.setItem(COUNTER_STORAGE_KEY, 'k1');
    vi.spyOn(window, 'print').mockImplementation(() => {});
  });

  /** Sends one Pepsi for this customer and answers the order request and the subtotal. */
  async function sell(picked: CounterCustomer, check: () => void) {
    const api = stubCounterApi({ 'GET /api/pos/customers/lookup': () => json({ items: [picked] }), 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = userEvent.setup();
    const view = renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await user.click(await screen.findByRole('button', { name: /^Drinks/ }));
    await user.click(screen.getByTestId('tile-a2'));
    const cart = within(screen.getByRole('complementary', { name: 'Cart' }));
    await user.type(cart.getByLabelText('Customer naam ya phone'), '0321');
    await user.click(await screen.findByRole('button', { name: /Sara Ahmed/ }));
    check();
    const subtotal = screen.getByTestId('cart-subtotal').textContent;
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    await screen.findByText(/sent$/);
    const body = api.calls('POST', '/api/pos/orders')[0]!.body;
    view.unmount();
    return { subtotal, body };
  }

  it('shows level and group with the stats; the cart and the order request are the same as without them', async () => {
    const sara = counterCustomer({ id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101' });
    const labelled = await sell({ ...sara, group_name: 'Ghar', level: { name: 'Gold', colour: 'AMBER' } }, () =>
      expect(within(screen.getByTestId('customer-stats')).getByTestId('customer-labels')).toHaveTextContent('GoldGhar'));
    const bare = await sell({ ...sara, group_name: null, level: null }, () => expect(screen.queryByTestId('customer-labels')).not.toBeInTheDocument());
    expect(labelled).toEqual(bare);
  });
});
