import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { indexMenu } from '../order/cart';
import { PosPage } from '../order/PosPage';
import { repeatOrder } from '../order/repeat-order';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { resetReadySound } from '../order/sound';
import { CUSTOMER_DELIVERY_TEXT } from '../messages';
import { renderCustomers } from './customer-routes';
import type { CounterCustomer, CustomerAddress, HistoryOrder } from '../types';
import { counterCustomer, createdOrder, json, menuHolder, POS2_MENU, stubCounterApi } from './pos2-fixtures';
import { customer, customerDetail } from './pos3-fixtures';

/* Mahir slice 1.2 (docs/engineering/mahir-1.2-customer-address-contract.md 3, 6, 9): the Counter's customer, address book and history. */

const T = '2026-12-10T10:00:00.000Z';
function address(overrides: Partial<CustomerAddress> & Pick<CustomerAddress, 'id'>): CustomerAddress {
  return {
    label: 'GHAR', address_text: 'House 14, Street 3', landmark: null, delivery_area_id: 'ar1', delivery_area_name: 'Gulberg', delivery_area_active: true,
    active: true, created_at: T, ...overrides,
  };
}
const HOME = address({ id: 'ad1', landmark: 'Masjid ke saath' });
const OFFICE = address({ id: 'ad2', label: 'DAFTAR', address_text: 'Office 2, Main Boulevard', delivery_area_id: 'ar2', delivery_area_name: 'DHA' });
const SARA: CounterCustomer = counterCustomer({
  id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101', addresses: [HOME, OFFICE],
  stats: { first_order_at: '2026-03-02T09:00:00.000Z', last_order_at: '2026-12-14T09:00:00.000Z', order_count: 12 },
});

const HISTORY_ORDER: HistoryOrder = {
  order_id: 'o77', order_number: 1001, created_at: '2026-12-14T09:00:00.000Z', order_type: 'DELIVERY', items_total: '3100.00', bill_total: '3250.00', cancelled_whole: false, order_reference: null,
  lines: [
    // Pizza Medium was 1,100 then (today 1,200), with Extra cheese 150 (same today).
    { line_kind: 'ITEM', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: null, parent_line_id: null, item_name: 'Chicken Tikka Pizza', size_name: 'Medium', quantity: 1, unit_price: '1100.00', addons: [{ addon_id: 'f2', name: 'Extra cheese', unit_price: '150.00' }], instruction: 'No onion' },
    // Pepsi, same price today.
    { line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, parent_line_id: null, item_name: 'Pepsi', size_name: 'Regular', quantity: 2, unit_price: '120.00', addons: [], instruction: null },
    // No longer on the menu.
    { line_kind: 'ITEM', menu_item_id: 'gone', menu_item_size_id: 'gone-s', deal_part_id: null, parent_line_id: null, item_name: 'Zinger Burger', size_name: 'Regular', quantity: 1, unit_price: '500.00', addons: [], instruction: null },
    // Deal 1 with its parts right after it.
    { line_kind: 'DEAL', menu_item_id: 'de1', menu_item_size_id: 'b0de', deal_part_id: null, parent_line_id: null, item_name: 'Deal 1', size_name: 'Regular', quantity: 1, unit_price: '1500.00', addons: [], instruction: null },
    { line_kind: 'DEAL_PART', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: 'e1', parent_line_id: 'x', item_name: 'Chicken Tikka Pizza', size_name: 'Medium', quantity: 1, unit_price: '0.00', addons: [], instruction: null },
    { line_kind: 'DEAL_PART', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: 'e2', parent_line_id: 'x', item_name: 'Pepsi', size_name: 'Regular', quantity: 2, unit_price: '0.00', addons: [], instruction: null },
  ],
};

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const search = () => within(cart()).getByLabelText('Customer naam ya phone');
const orderType = () => within(cart()).getByRole('combobox', { name: 'Order type' });
const sendButton = () => screen.getByRole('button', { name: 'Quick Order' });
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });

async function openCounter(options: { role?: 'CASHIER' | 'MANAGER'; permissions?: string[] } = {}) {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: options.role ?? 'CASHIER', route: '/pos', ...(options.permissions ? { permissions: options.permissions } : {}) });
  await screen.findByTestId('tile-a1');
  return user;
}
async function addPepsi(user: ReturnType<typeof userEvent.setup>) {
  await user.click(category(/^Drinks/));
  await user.click(screen.getByTestId('tile-a2'));
}
async function pickSara(user: ReturnType<typeof userEvent.setup>) {
  await user.type(search(), '0321');
  await user.click(await screen.findByRole('button', { name: /Sara Ahmed/ }));
}
const lookupSara = { 'GET /api/pos/customers/lookup': () => json({ items: [SARA] }) };

beforeEach(() => {
  menuHolder.menu = POS2_MENU;
  localStorage.setItem(COUNTER_STORAGE_KEY, 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => {});
  resetReadySound();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Mahir 1.2: Counter customer search, address and stats (contract 6.1, 6.3, 6.5)', () => {
  it('search asks A1 once after typing; picking fills the first address (+ landmark) and its area; switching the address changes area and charge; the stats row shows', async () => {
    const api = stubCounterApi({ ...lookupSara, 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DELIVERY' }), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DELIVERY');
    await pickSara(user);
    // Debounced: one request for the whole typed text.
    expect(api.calls('GET', '/api/pos/customers/lookup')).toHaveLength(1);
    // The whole name above the field, the phone in it.
    expect(screen.getByTestId('picked-customer-name')).toHaveTextContent('Sara Ahmed');
    expect(search()).toHaveValue('0321 0000101');
    // Shown from the start (name first, not scrolled to where the typing ended); the full text on hover.
    expect(search()).toHaveAttribute('title', 'Sara Ahmed · 0321 0000101');
    expect((search() as HTMLInputElement).selectionStart).toBe(0);
    expect(search()).toHaveClass('truncate');
    const addressSelect = within(cart()).getByRole('combobox', { name: /^Address/ });
    expect(addressSelect).toHaveValue('ad1');
    expect(within(cart()).getByLabelText(/^Delivery area/)).toHaveValue('ar1');
    expect(within(cart()).getByLabelText(/^Delivery charge/)).toHaveValue('Rs 150');
    // UI Counter 3: the cart shows the stats on one line, each figure beside its words.
    expect(screen.getByTestId('customer-stats')).toHaveTextContent(/FIRST ORDER 02 Mar 2026\s*LAST ORDER 14 Dec 2026\s*NO OF ORDERS 12/);
    // UI Counter 3: each delivery field keeps its full label as its name and shows a short one inside its box;
    // the chosen area shows its name only, the other areas keep name and charge.
    const areaSelect = within(cart()).getByLabelText(/^Delivery area/) as HTMLSelectElement;
    expect(areaSelect.closest('.pos-inline-field')).toHaveStyle({ '--pos-inline-label': '"AREA"' });
    expect(within(cart()).getByLabelText(/^Delivery charge/).closest('.pos-inline-field')).toHaveStyle({ '--pos-inline-label': '"CHARGE"' });
    expect(areaSelect.selectedOptions[0]).toHaveTextContent(/^[^·]+$/);
    expect(Array.from(areaSelect.options).filter(option => !option.selected && option.value !== '').every(option => option.text.includes('·'))).toBe(true);

    await user.selectOptions(addressSelect, 'ad2');
    expect(within(cart()).getByLabelText(/^Delivery area/)).toHaveValue('ar2');
    expect(within(cart()).getByLabelText(/^Delivery charge/)).toHaveValue('Rs 200');

    await user.click(sendButton());
    await screen.findByText(/sent$/);
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'DELIVERY', customer_id: 'cu7', delivery_address: 'Office 2, Main Boulevard', delivery_area_id: 'ar2', expected_delivery_charge: '200.00' });
    expect(body).not.toHaveProperty('customer_name');
  });

  it('the address of a picked first address carries its landmark; × removes the customer and the address', async () => {
    stubCounterApi(lookupSara);
    const user = await openCounter();
    await user.selectOptions(orderType(), 'DELIVERY');
    await pickSara(user);
    expect(within(within(cart()).getByRole('combobox', { name: /^Address/ })).getByRole('option', { name: 'Ghar · House 14, Street 3 (Masjid ke saath)' })).toBeInTheDocument();
    await user.click(within(cart()).getByRole('button', { name: 'Customer hatayen' }));
    expect(search()).toHaveValue('');
    expect(within(cart()).getByLabelText(/^Delivery address/)).toHaveValue('');
    expect(screen.queryByTestId('customer-stats')).not.toBeInTheDocument();
  });

  it('a lookup error is shown under the search (the cart stays usable)', async () => {
    stubCounterApi({ 'GET /api/pos/customers/lookup': () => apiError(500, 'INTERNAL_ERROR', 'Server down') });
    const user = await openCounter();
    await user.type(search(), 'Sara');
    expect(await within(await screen.findByRole('list', { name: 'Saved customers' })).findByRole('alert')).toBeInTheDocument();
  });

  it('red badge for a blacklisted customer, amber for a note; Send stays enabled', async () => {
    stubCounterApi({ 'GET /api/pos/customers/lookup': ({ url }) => json({ items: url.searchParams.get('q') === 'bad' ? [{ ...SARA, blacklisted: true, note: 'Delivery wapas aayi' }] : [{ ...SARA, note: 'Gate 2 se aana' }] }) });
    const user = await openCounter();
    await addPepsi(user);
    await user.type(search(), 'bad');
    await user.click(await screen.findByRole('button', { name: /Sara Ahmed/ }));
    expect(screen.getByTestId('customer-flag')).toHaveAttribute('data-tone', 'danger');
    expect(screen.getByTestId('customer-flag')).toHaveTextContent('Blacklist: Delivery wapas aayi');
    expect(sendButton()).toBeEnabled();
    await user.click(within(cart()).getByRole('button', { name: 'Customer hatayen' }));
    await user.type(search(), 'note');
    await user.click(await screen.findByRole('button', { name: /Sara Ahmed/ }));
    expect(screen.getByTestId('customer-flag')).toHaveAttribute('data-tone', 'warning');
    expect(screen.getByTestId('customer-flag')).toHaveTextContent('Note: Gate 2 se aana');
  });

  it('"+ address" saves a new address (A4) and selects it', async () => {
    const NEW = address({ id: 'ad3', label: 'DOOSRA', address_text: 'Flat B-7, Block 15', delivery_area_id: 'ar2', delivery_area_name: 'DHA' });
    const api = stubCounterApi({ ...lookupSara, 'POST /api/pos/customers/cu7/addresses': () => json(NEW, 201) });
    const user = await openCounter();
    await user.selectOptions(orderType(), 'DELIVERY');
    await pickSara(user);
    await user.click(within(cart()).getByRole('button', { name: 'Naya address' }));
    const popup = screen.getByRole('dialog', { name: 'Naya address · Sara Ahmed' });
    await user.click(within(popup).getByRole('button', { name: 'Address save karein' }));
    expect(within(popup).getByText('Address likhein.')).toBeInTheDocument();
    await user.selectOptions(within(popup).getByLabelText('Naam'), 'DOOSRA');
    await user.type(within(popup).getByLabelText('Address'), 'Flat B-7, Block 15');
    await user.selectOptions(within(popup).getByLabelText('Area'), 'ar2');
    await user.click(within(popup).getByRole('button', { name: 'Address save karein' }));
    await waitFor(() => expect(within(cart()).getByRole('combobox', { name: /^Address/ })).toHaveValue('ad3'));
    expect(api.calls('POST', '/api/pos/customers/cu7/addresses')[0]!.body).toEqual({ label: 'DOOSRA', address_text: 'Flat B-7, Block 15', delivery_area_id: 'ar2' });
    expect(within(cart()).getByLabelText(/^Delivery charge/)).toHaveValue('Rs 200');
  });
});

describe('Mahir 1.2: "Naya customer" (A2, contract 6.2)', () => {
  it('nothing found on a delivery opens the add popup at once with the typed phone; the form has no credit fields; the new customer is selected', async () => {
    const created = counterCustomer({ id: 'cu9', name: 'Hamza', phone: '0333 5551234', addresses: [address({ id: 'ad9', address_text: 'House 1', delivery_area_id: 'ar1' })] });
    const api = stubCounterApi({ 'GET /api/pos/customers/lookup': () => json({ items: [] }), 'POST /api/pos/customers/counter': () => json(created, 201) });
    const user = await openCounter();
    await user.selectOptions(orderType(), 'DELIVERY');
    await user.type(search(), '0333 5551234');
    const popup = await screen.findByRole('dialog', { name: 'Naya customer' });
    expect(within(popup).getByLabelText(/^Mobile/)).toHaveValue('0333 5551234');
    expect(within(popup).queryByLabelText(/credit|limit/i)).not.toBeInTheDocument();
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    expect(within(popup).getByText('Naam likhein.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/customers/counter')).toHaveLength(0);
    await user.click(within(popup).getByRole('radio', { name: 'Business' }));
    await user.type(within(popup).getByLabelText(/^Business ka naam/), 'Hamza');
    await user.type(within(popup).getByLabelText('Address'), 'House 1');
    await user.selectOptions(within(popup).getByLabelText('Area'), 'ar1');
    await user.click(within(popup).getByText('Mazeed (optional)'));
    await user.type(within(popup).getByLabelText('Email'), 'bad');
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    expect(within(popup).getByText('Type the email like naam@example.com.')).toBeInTheDocument();
    await user.clear(within(popup).getByLabelText('Email'));
    await user.type(within(popup).getByLabelText('NTN (business)'), '1234567-8');
    await user.click(within(popup).getByLabelText(/^Blacklist/));
    // Mahir 1.11 (F-8, PENDING PKQ-150): ticking the blacklist asks a reason (3 … 200) before saving.
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    expect(within(popup).getByText(CUSTOMER_DELIVERY_TEXT.reasonRequired)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/customers/counter')).toHaveLength(0);
    await user.type(within(popup).getByLabelText(/^Wajah \(zaroori\)/), 'Fake order');
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(search()).toHaveValue('0333 5551234'));
    const body = api.calls('POST', '/api/pos/customers/counter')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ name: 'Hamza', phone: '0333 5551234', customer_type: 'BUSINESS', ntn: '1234567-8', blacklisted: true, blacklist_reason: 'Fake order', address: { label: 'GHAR', address_text: 'House 1', delivery_area_id: 'ar1' } });
    expect(body).not.toHaveProperty('credit_allowed');
    expect(body).not.toHaveProperty('credit_limit');
    expect(within(cart()).getByRole('combobox', { name: /^Address/ })).toHaveValue('ad9');
  });

  it('on a takeaway nothing found shows "+ Add" (no popup); "+" opens it with the typed name; 409 duplicate phone picks the existing customer', async () => {
    stubCounterApi({
      'GET /api/pos/customers/lookup': () => json({ items: [] }),
      'POST /api/pos/customers/counter': () => apiError(409, 'DUPLICATE_CUSTOMER_PHONE', 'exists', { customer: SARA }),
    });
    const user = await openCounter();
    await user.type(search(), 'Sara');
    const list = await screen.findByRole('list', { name: 'Saved customers' });
    expect(await within(list).findByText('Koi saved customer nahi mila.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Naya customer' })).not.toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: '+ Add' }));
    const popup = screen.getByRole('dialog', { name: 'Naya customer' });
    expect(within(popup).getByRole('textbox', { name: /^Naam/ })).toHaveValue('Sara');
    await user.type(within(popup).getByLabelText(/^Mobile/), '0321 0000101');
    await user.click(within(popup).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(search()).toHaveValue('0321 0000101'));
    expect(screen.queryByRole('dialog', { name: 'Naya customer' })).not.toBeInTheDocument();
  });

  it('a takeaway may stay walk-in: typed name is sent as before (no customer_id)', async () => {
    const api = stubCounterApi({ 'GET /api/pos/customers/lookup': () => json({ items: [] }), 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.type(search(), 'Bilal');
    await user.click(sendButton());
    await screen.findByText(/sent$/);
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'TAKEAWAY', customer_name: 'Bilal' });
    expect(body).not.toHaveProperty('customer_id');
  });

  it('without customer.view: no search request, no "+", no history; without pos.order.create there is no selling at all', async () => {
    const api = stubCounterApi();
    const user = await openCounter({ permissions: ['pos.order.view', 'pos.order.create'] });
    expect(within(cart()).queryByRole('button', { name: 'Naya customer' })).not.toBeInTheDocument();
    expect(within(cart()).queryByRole('button', { name: 'Customer ke pichle orders' })).not.toBeInTheDocument();
    await user.type(search(), 'Ali');
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(api.calls('GET', '/api/pos/customers/lookup')).toHaveLength(0);
  });

  it('a Cashier (pos.order.create + customer.view) sees "+" inside the customer field; History comes only with a picked customer (UI Counter 1)', async () => {
    stubCounterApi(lookupSara);
    const user = await openCounter();
    // Walk-in: "+" sits inside the customer field; there is no History button.
    const plus = within(cart()).getByRole('button', { name: 'Naya customer' });
    expect(search().closest('label')).toContainElement(plus);
    expect(within(cart()).queryByRole('button', { name: 'Customer ke pichle orders' })).toBeNull();
    // A picked customer: History is offered; "+" gives its place to the clear button.
    await pickSara(user);
    expect(within(cart()).getByRole('button', { name: 'Customer ke pichle orders' })).toBeEnabled();
    expect(within(cart()).queryByRole('button', { name: 'Naya customer' })).toBeNull();
    await user.click(within(cart()).getByRole('button', { name: 'Customer hatayen' }));
    expect(within(cart()).getByRole('button', { name: 'Naya customer' })).toBeInTheDocument();
    expect(within(cart()).queryByRole('button', { name: 'Customer ke pichle orders' })).toBeNull();
  });
});

describe('Mahir 1.2: history and "Dobara order" (A6, contract 3, 6.5)', () => {
  it('the popup shows the stats and the last orders; Dobara order builds a new cart at today\'s prices, marks the changed line and names what was left out', async () => {
    const api = stubCounterApi({
      ...lookupSara,
      'GET /api/pos/customers/cu7/history': () => json({ stats: SARA.stats, last_orders: [HISTORY_ORDER, { ...HISTORY_ORDER, order_id: 'o70', order_number: 990, cancelled_whole: true }] }),
    });
    const user = await openCounter();
    await addPepsi(user);
    await pickSara(user);
    await user.click(within(cart()).getByRole('button', { name: 'Customer ke pichle orders' }));
    const popup = await screen.findByRole('dialog', { name: 'Pichle orders · Sara Ahmed' });
    expect(await within(popup).findByTestId('history-stats')).toHaveTextContent('Kul orders12');
    expect(within(popup).getByTestId('history-order-1001')).toHaveTextContent('1 × Chicken Tikka Pizza Medium, 2 × Pepsi, 1 × Zinger Burger, 1 × Deal 1');
    // The bill's amount (with its delivery charge), as every order list; not the items' 3,100.
    expect(within(popup).getByTestId('history-order-1001')).toHaveTextContent('Rs 3,250');
    expect(within(popup).getByTestId('history-order-990')).toHaveTextContent('Cancelled');
    expect(within(popup).getByText('Cart ki 1 line hat kar naya cart banega.')).toBeInTheDocument();
    await user.click(within(within(popup).getByTestId('history-order-1001')).getByRole('button', { name: 'Dobara order' }));

    const lines = within(cart()).getAllByTestId(/^cart-line-/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toHaveTextContent('Price changed: 1,250 → 1,350');
    expect(lines[0]).toHaveTextContent('“No onion”');
    expect(within(lines[1]!).queryByTestId('price-note')).not.toBeInTheDocument();
    expect(lines[2]).toHaveTextContent('Drink: Pepsi');
    // Today's prices: 1,350 + 240 + 1,500 (the delivery charge of the first address comes on top).
    expect(screen.getByTestId('cart-subtotal')).toHaveTextContent('3,090');
    expect(screen.getByTestId('cart-notice')).toHaveTextContent('Aaj menu par nahi, chhor diya: Zinger Burger.');
    expect(orderType()).toHaveValue('DELIVERY');
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('a history error shows Retry', async () => {
    let fail = true;
    stubCounterApi({
      ...lookupSara,
      'GET /api/pos/customers/cu7/history': () => (fail ? apiError(500, 'INTERNAL_ERROR', 'down') : json({ stats: SARA.stats, last_orders: [] })),
    });
    const user = await openCounter();
    await pickSara(user);
    await user.click(within(cart()).getByRole('button', { name: 'Customer ke pichle orders' }));
    const popup = await screen.findByRole('dialog', { name: 'Pichle orders · Sara Ahmed' });
    fail = false;
    await user.click(await within(popup).findByRole('button', { name: /Try again|Retry/ }));
    expect(await within(popup).findByText('Is customer ka abhi koi order nahi.')).toBeInTheDocument();
  });

  it('repeatOrder (unit): add-ons and deals no longer offered are left out by name; old prices go to `seen`', () => {
    const index = indexMenu(POS2_MENU);
    const order: HistoryOrder = {
      ...HISTORY_ORDER,
      lines: [
        { ...HISTORY_ORDER.lines[0]!, addons: [{ addon_id: 'old', name: 'Olives', unit_price: '50.00' }] },
        { ...HISTORY_ORDER.lines[3]!, line_id: 'L4' },
        // A part of a deal option no longer offered (size b9): the deal is left out.
        { ...HISTORY_ORDER.lines[4]!, parent_line_id: 'L4' },
        { ...HISTORY_ORDER.lines[5]!, menu_item_size_id: 'b9', parent_line_id: 'L4' },
      ],
    };
    const result = repeatOrder(order, index);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ kind: 'ITEM', sizeId: 'b1', addonIds: [], seen: { 'size:b1': '1100.00' } });
    expect(result.skipped).toEqual(['Olives on Chicken Tikka Pizza Medium', 'Deal 1']);
    expect(result.changed).toBe(1);
  });
});

describe('Mahir 1.2: Customers screen (contract 6.7)', () => {
  it('shows the profile and the addresses; edit sends the changed profile field only; an address can be switched off', async () => {
    const PROFILE = { customer_type: 'BUSINESS' as const, alt_phone: '0300 7654321', landline: null, email: 'ali@example.com', date_of_birth: null, city: 'Karachi', ntn: '1234567-8', blacklisted: true };
    const api = stubApi({
      'GET /api/pos/customers': () => json([customer(PROFILE)]),
      'GET /api/pos/customers/cu1': () => json(customerDetail(PROFILE)),
      'GET /api/pos/customers/cu1/addresses': () => json({ items: [HOME, OFFICE] }),
      'PATCH /api/pos/customers/cu1': () => json(customer({ ...PROFILE, city: 'Lahore' })),
      'PATCH /api/pos/customers/cu1/addresses/ad2': () => json({ ...OFFICE, active: false }),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'MANAGER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    const drawer = await screen.findByRole('region', { name: 'Customer' });
    const profile = await within(drawer).findByTestId('customer-profile');
    expect(profile).toHaveTextContent('Business');
    expect(profile).toHaveTextContent('Blacklist');
    expect(profile).toHaveTextContent('ali@example.com');
    expect(profile).toHaveTextContent('1234567-8');
    expect(await within(drawer).findByTestId('address-ad1')).toHaveTextContent('Ghar · House 14, Street 3 (Masjid ke saath) · Gulberg');

    await user.click(within(within(drawer).getByTestId('address-ad2')).getByRole('button', { name: 'Switch off' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Switch off this address?' })).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(within(drawer).queryByTestId('address-ad2')).not.toBeInTheDocument());
    expect(api.calls('PATCH', '/api/pos/customers/cu1/addresses/ad2')[0]!.body).toEqual({ active: false });

    await user.click(within(drawer).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Ali Traders' });
    await user.click(within(form).getByText('Mazeed (optional)'));
    await user.clear(within(form).getByLabelText('City'));
    await user.type(within(form).getByLabelText('City'), 'Lahore');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/customers/cu1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/customers/cu1')[0]!.body).toEqual({ city: 'Lahore' });
  });

  it('a Cashier (customer.view only) sees the addresses without Edit / Switch off', async () => {
    stubApi({
      'GET /api/pos/customers': () => json([customer()]),
      'GET /api/pos/customers/cu1': () => json(customerDetail()),
      'GET /api/pos/customers/cu1/addresses': () => json({ items: [HOME] }),
    });
    const user = userEvent.setup();
    renderCustomers({ role: 'CASHIER', route: '/pos/customers' });
    await screen.findByRole('table', { name: 'Customers' });
    await user.click(within(screen.getByTestId('customer-cu1')).getByRole('button', { name: 'Ali Traders' }));
    const row = await screen.findByTestId('address-ad1');
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
  });
});
