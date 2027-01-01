import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { apiError, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { describePosError, HOLD_TEXT } from '../messages';
import { cartTotal, indexMenu, type CartEntry } from '../order/cart';
import { draftCartFields, draftItems, draftLines, draftTitle, toHoldBody } from '../order/drafts';
import { PosPage } from '../order/PosPage';
import { repeatNotice, repeatOrder } from '../order/repeat-order';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { resetReadySound } from '../order/sound';
import type { DraftLine, DraftSnapshot, PosDraft } from '../types';
import { counterCustomer, createdOrder, json, menuHolder, MENU_PRICE_CHANGED, MENU_WITHOUT_PEPSI, POS2_MENU, stubCounterApi } from './pos2-fixtures';

/*
 * Mahir parity slice 1.6 "Hold / Draft orders" (docs/engineering/mahir-1.6-hold-drafts-contract.md 7, 9 frontend
 * list): the cart → hold body, held lines → "Dobara order" round trip, the Hold order button, the header count
 * following POS_DRAFT live rows, the Hold orders window (resume, swap, discard, Manager "Sab counters") and the
 * error paths. Only fetch is stubbed; the four draft routes are faked here (the backend is built in parallel).
 */

type User = ReturnType<typeof userEvent.setup>;
const T = '2026-12-13T11:30:00.000Z';

function line(overrides: Partial<DraftLine> & Pick<DraftLine, 'menu_item_id' | 'item_name'>): DraftLine {
  return {
    line_kind: 'ITEM', menu_item_size_id: null, deal_part_id: null, size_name: null, quantity: 1, unit_price: '0.00', addons: [], instruction: null,
    ...overrides,
  };
}
const PEPSI_X2 = line({ menu_item_id: 'a2', menu_item_size_id: 'b3', item_name: 'Pepsi', size_name: 'Regular', quantity: 2, unit_price: '120.00' });
/** Held at 1,100 + cheese 150 (today 1,200 + 150): marked as changed on resume. */
const PIZZA_OLD = line({
  menu_item_id: 'a1', menu_item_size_id: 'b1', item_name: 'Chicken Tikka Pizza', size_name: 'Medium', unit_price: '1100.00',
  addons: [{ addon_id: 'f2', name: 'Extra cheese', unit_price: '150.00' }], instruction: 'No onion',
});
/** No longer on the menu: left out and named. */
const ZINGER = line({ menu_item_id: 'gone', menu_item_size_id: 'gone-s', item_name: 'Zinger Burger', unit_price: '500.00' });

function snapshot(overrides: Partial<DraftSnapshot> = {}): DraftSnapshot {
  return {
    v: 1, order_type: 'TAKEAWAY', customer_id: null, customer_name: null, customer_phone: null, delivery_address_id: null, delivery_address: null,
    delivery_area_id: null, pos_table_id: null, waiter_id: null, covers: null, order_reference: null, kitchen_remark: null, bill_remark: null,
    lines: [PEPSI_X2], ...overrides,
  };
}
function draft(overrides: Partial<Omit<PosDraft, 'snapshot'>> & { id: string; snapshot?: DraftSnapshot }): PosDraft {
  return {
    pos_counter_id: 'k1', counter_name: 'POS 1', status: 'OPEN', created_by_name: 'Sana Riaz', created_at: T, ended_by_name: null, ended_at: null,
    snapshot: snapshot(), ...overrides,
  };
}
const D_PEPSI = draft({ id: 'dr1' });
const D_SARA = draft({
  id: 'dr2', created_at: '2026-12-13T11:40:00.000Z',
  snapshot: snapshot({
    order_type: 'DELIVERY', customer_id: 'cu7', customer_name: 'Sara Ahmed', customer_phone: '0321 0000101', delivery_address_id: 'ad1',
    delivery_address: 'House 14, Street 3', delivery_area_id: 'ar1', order_reference: 'R-9', kitchen_remark: 'Kam mirch', bill_remark: 'Gift',
    lines: [PIZZA_OLD, ZINGER, PEPSI_X2],
  }),
});
const SARA = counterCustomer({
  id: 'cu7', name: 'Sara Ahmed', phone: '0321 0000101',
  addresses: [{ id: 'ad1', label: 'GHAR', address_text: 'House 14, Street 3', landmark: null, delivery_area_id: 'ar1', delivery_area_name: 'Gulberg', delivery_area_active: true, active: true, created_at: T }],
});

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
const holdButton = () => within(cart()).getByRole('button', { name: 'Hold order' });
const headerButton = () => screen.getByTestId('hold-orders-button');
const EMPTY_CART = 'Abhi koi item nahi: item search kar ke add karein';

async function openCounter(role: 'CASHIER' | 'MANAGER' = 'CASHIER', permissions?: string[]) {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role, route: '/pos', ...(permissions ? { permissions: permissions as never } : {}) });
  await screen.findByTestId('tile-a1');
  return user;
}
async function addPepsi(user: User) {
  await user.click(category(/^Drinks/));
  await user.click(screen.getByTestId('tile-a2'));
}
async function openHeld(user: User) {
  await user.click(headerButton());
  return screen.findByRole('dialog', { name: 'Hold orders' });
}
/** The draft routes over a mutable list (own counter / all). */
function draftRoutes(held: { own: PosDraft[]; all?: PosDraft[] }, extra: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/drafts': ({ url }) => json({ items: url.searchParams.get('all') === 'true' ? (held.all ?? held.own) : held.own }),
    ...extra,
  };
}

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

describe('Mahir 1.6: cart ↔ held order (F-3, F-4)', () => {
  const index = indexMenu(POS2_MENU);
  const entries: CartEntry[] = [
    { key: 'k-a', kind: 'ITEM', itemId: 'a1', sizeId: 'b1', addonIds: ['f2'], instruction: 'No onion', quantity: 2, seen: { 'size:b1': '1200.00', 'addon:f2': '150.00' } },
    {
      key: 'k-b', kind: 'DEAL', itemId: 'de1', quantity: 1, seen: { 'deal:de1': '1500.00', 'extra:e1:b1': '0.00', 'extra:e2:b3': '0.00', 'extra:e2:b4': '0.00' },
      parts: [
        { partId: 'e1', sizeId: 'b1', quantity: 1, addonIds: [], instruction: 'Well done' },
        { partId: 'e2', sizeId: 'b3', quantity: 1, addonIds: [], instruction: '' },
        { partId: 'e2', sizeId: 'b4', quantity: 1, addonIds: [], instruction: '' },
      ],
    },
    { key: 'k-c', kind: 'ITEM', itemId: 'a2', sizeId: 'b3', addonIds: [], instruction: '', quantity: 1, seen: { 'size:b3': '120.00' } },
  ];
  const state = {
    counterId: 'k1',
    orderType: 'DINE_IN' as const,
    customer: {
      tableId: 't4', waiterId: 'w1', covers: ' 4 ', name: ' Ali ', phone: '0300 1234567', address: ' House 1 ', areaId: 'ar1', customerId: 'cu1', addressId: 'ad9', reference: ' R-1 ',
    },
    remarks: { kitchen: ' Kam mirch ', bill: 'Gift' },
  };

  it('toHoldBody carries every D-7 field (trimmed; blank → null) and no discount or charge change; deal parts follow their deal', () => {
    const body = toHoldBody(state, entries, index);
    expect(body).toEqual({
      pos_counter_id: 'k1', order_type: 'DINE_IN', customer_id: 'cu1', customer_name: 'Ali', customer_phone: '0300 1234567',
      delivery_address_id: 'ad9', delivery_address: 'House 1', delivery_area_id: 'ar1', pos_table_id: 't4', waiter_id: 'w1', covers: 4,
      order_reference: 'R-1', kitchen_remark: 'Kam mirch', bill_remark: 'Gift',
      lines: [
        {
          line_kind: 'ITEM', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: null, item_name: 'Chicken Tikka Pizza', size_name: 'Medium',
          quantity: 2, unit_price: '1200.00', addons: [{ addon_id: 'f2', name: 'Extra cheese', unit_price: '150.00' }], instruction: 'No onion',
        },
        { line_kind: 'DEAL', menu_item_id: 'de1', menu_item_size_id: null, deal_part_id: null, item_name: 'Deal 1', size_name: null, quantity: 1, unit_price: '1500.00', addons: [], instruction: null },
        { line_kind: 'DEAL_PART', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: 'e1', item_name: 'Chicken Tikka Pizza', size_name: 'Medium', quantity: 1, unit_price: '0.00', addons: [], instruction: 'Well done' },
        { line_kind: 'DEAL_PART', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: 'e2', item_name: 'Pepsi', size_name: 'Regular', quantity: 1, unit_price: '0.00', addons: [], instruction: null },
        { line_kind: 'DEAL_PART', menu_item_id: 'a3', menu_item_size_id: 'b4', deal_part_id: 'e2', item_name: '7up', size_name: 'Regular', quantity: 1, unit_price: '0.00', addons: [], instruction: null },
        { line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, item_name: 'Pepsi', size_name: 'Regular', quantity: 1, unit_price: '120.00', addons: [], instruction: null },
      ],
    });
    for (const key of ['discount', 'delivery_charge_change', 'expected_delivery_charge', 'payment', 'expected_total']) expect(body).not.toHaveProperty(key);
    // Empty fields are null; invalid covers are not sent as a number.
    const blank = toHoldBody({ ...state, orderType: 'TAKEAWAY', customer: { tableId: '', name: '  ', phone: '', address: '', covers: 'x' }, remarks: { kitchen: '', bill: '' } }, entries.slice(2), index);
    expect(blank).toMatchObject({ customer_id: null, customer_name: null, customer_phone: null, delivery_address: null, pos_table_id: null, waiter_id: null, covers: null, order_reference: null, kitchen_remark: null, bill_remark: null });
  });

  it('draftLines → repeatOrder rebuilds the same cart at unchanged prices; a changed price is marked; an item off the menu is left out and named', () => {
    const body = toHoldBody(state, entries, index);
    const held = { snapshot: { ...body, v: 1 } };
    const result = repeatOrder({ lines: draftLines(held) }, index);
    const strip = (list: CartEntry[]) => list.map(entry => ({ ...entry, key: '' }));
    expect(strip(result.entries)).toEqual(strip(entries));
    expect(result).toMatchObject({ changed: 0, skipped: [] });
    expect(cartTotal(result.entries, index)).toBe(cartTotal(entries, index));
    expect(draftLines(held)[1]).toMatchObject({ line_kind: 'DEAL', menu_item_size_id: '', parent_line_id: null });

    const changed = repeatOrder({ lines: draftLines(held) }, indexMenu(MENU_PRICE_CHANGED));
    expect(changed.changed).toBe(1);
    expect(repeatNotice(changed, 'hold')).toBe('1 line: aaj ki qeemat hold ke waqt se mukhtalif hai (line par nishan).');

    const without = repeatOrder({ lines: draftLines(held) }, indexMenu(MENU_WITHOUT_PEPSI));
    expect(without.skipped).toEqual(['Deal 1', 'Pepsi']);
    expect(repeatNotice(without, 'hold')).toBe('Aaj menu par nahi, chhor diya: Deal 1, Pepsi.');
  });

  it('repeatNotice keeps the 1.2 "Dobara order" text; null when nothing changed', () => {
    expect(repeatNotice({ entries: [], changed: 2, skipped: ['Zinger Burger'], ruleBroken: 0, outsideTime: 0 }, 'order')).toBe(
      '2 lines: aaj ki qeemat pichle order se mukhtalif hai (line par nishan). Aaj menu par nahi, chhor diya: Zinger Burger.',
    );
    expect(repeatNotice({ entries: [], changed: 0, skipped: [], ruleBroken: 0, outsideTime: 0 }, 'order')).toBeNull();
  });

  it('draftCartFields: a Car Service draft comes back as Takeaway while Car Service is off; the saved customer id is apart', () => {
    const car = snapshot({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234', customer_id: 'cu1', customer_name: 'Ali', covers: 3 });
    expect(draftCartFields(car, false)).toMatchObject({ orderType: 'TAKEAWAY', customerId: 'cu1', customer: { reference: 'LEA-1234', name: 'Ali', customerId: '', covers: '3' } });
    expect(draftCartFields(car, true).orderType).toBe('CAR_SERVICE');
  });

  it('title (no number, D-11) and items summary', () => {
    expect(draftTitle(D_PEPSI)).toBe('Walk-in · Takeaway · 16:30');
    expect(draftTitle(D_SARA)).toBe('Sara Ahmed · Delivery · 16:40');
    expect(draftTitle(draft({ id: 'x', snapshot: snapshot({ order_type: 'DINE_IN', pos_table_id: 't4' }) }), [{ id: 't4', name: 'T4' }])).toBe('T4 · Dine-in · 16:30');
    // CRM-6 (PKQ-372): the table and the customer's name together; a table that is gone leaves the name.
    const both = draft({ id: 'y', snapshot: snapshot({ order_type: 'DINE_IN', pos_table_id: 't4', customer_name: 'Sara Ahmed' }) });
    expect(draftTitle(both, [{ id: 't4', name: 'T4' }])).toBe('T4 · Sara Ahmed · Dine-in · 16:30');
    expect(draftTitle(both, [])).toBe('Sara Ahmed · Dine-in · 16:30');
    expect(draftItems(D_SARA)).toBe('Chicken Tikka Pizza (Medium), Zinger Burger, Pepsi (Regular) ×2');
  });

  it('the held-order codes have their Roman Urdu messages (5.6)', () => {
    expect(describePosError(new ApiError(409, 'DRAFT_LIMIT_REACHED', 'x', undefined, { limit: 20 }))).toBe(
      'Is counter par 20 orders pehle se hold par hain; pehle koi wapas laayen ya hatayen. (409 · DRAFT_LIMIT_REACHED)',
    );
    expect(describePosError(new ApiError(404, 'POS_DRAFT_NOT_FOUND', 'x'))).toBe('Hold order nahi mila; list dobara kholein. (404 · POS_DRAFT_NOT_FOUND)');
    expect(describePosError(new ApiError(409, 'DRAFT_OTHER_COUNTER', 'x', undefined, { counter_name: 'POS 2' }))).toBe(
      'Yeh hold order POS 2 ka hai; wahin se wapas laayen. (409 · DRAFT_OTHER_COUNTER)',
    );
    expect(describePosError(new ApiError(409, 'DRAFT_NOT_OPEN', 'x', undefined, { status: 'EXPIRED' }))).toContain('Yeh order ab hold par nahi');
  });
});

describe('Mahir 1.6: Hold order on the Counter (7.1, 7.2)', () => {
  it('Hold order is disabled while the cart is empty; holding posts the cart with a key, empties the cart and reads the count again', async () => {
    const held = { own: [] as PosDraft[] };
    const api = stubCounterApi(
      draftRoutes(held, {
        'POST /api/pos/drafts': ({ body }) => {
          held.own = [draft({ id: 'dr9', snapshot: { ...(body as DraftSnapshot), v: 1 } })];
          return json(held.own[0], 201);
        },
      }),
    );
    const user = await openCounter();
    expect(holdButton()).toBeDisabled();
    expect(holdButton()).toHaveAttribute('title', HOLD_TEXT.holdEmpty);
    expect(headerButton()).toHaveTextContent('Hold orders (0)');
    await addPepsi(user);
    await addPepsi(user);
    expect(holdButton()).toBeEnabled();
    await user.click(holdButton());
    expect(await screen.findByText(HOLD_TEXT.held)).toBeInTheDocument();
    expect(within(cart()).getByText(EMPTY_CART)).toBeInTheDocument();
    const posts = api.fetchMock.mock.calls.filter(([input, init]) => String(input).endsWith('/api/pos/drafts') && init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect((posts[0]![1]!.headers as Record<string, string>)['Idempotency-Key']).toMatch(/.+/);
    const body = api.calls('POST', '/api/pos/drafts')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ pos_counter_id: 'k1', order_type: 'TAKEAWAY', customer_id: null, lines: [{ line_kind: 'ITEM', menu_item_id: 'a2', quantity: 2, unit_price: '120.00' }] });
    expect(body).not.toHaveProperty('discount');
    await waitFor(() => expect(headerButton()).toHaveTextContent('Hold orders (1)'));
    expect(headerButton()).toHaveAttribute('data-held', 'true');
  });

  it('a refused hold keeps the cart and shows the message', async () => {
    stubCounterApi(draftRoutes({ own: [] }, { 'POST /api/pos/drafts': () => apiError(409, 'DRAFT_LIMIT_REACHED', 'x', { limit: 20 }) }));
    const user = await openCounter();
    await addPepsi(user);
    await user.click(holdButton());
    expect(await screen.findByText(/Is counter par 20 orders pehle se hold par hain/)).toBeInTheDocument();
    expect(within(cart()).queryByText(EMPTY_CART)).not.toBeInTheDocument();
  });

  it('Hold order is hidden while adding items to a sent order', async () => {
    stubCounterApi({ 'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })) });
    const user = await openCounter();
    expect(holdButton()).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    expect(within(cart()).queryByRole('button', { name: 'Hold order' })).not.toBeInTheDocument();
  });

  it('the header count follows a newer POS_DRAFT row of this counter only', async () => {
    const held = { own: [] as PosDraft[] };
    const api = stubCounterApi(draftRoutes(held));
    await openCounter();
    await waitFor(() => expect(api.calls('GET', '/api/pos/drafts')).toHaveLength(1));
    expect(api.calls('GET', '/api/pos/drafts')[0]!.url.searchParams.get('pos_counter_id')).toBe('k1');
    held.own = [D_PEPSI, D_SARA];
    act(() => dispatchLiveData({ type: 'POS_DRAFT', id: 'k1', version: '5', op: 'UPSERT', fields: { pos_counter_id: 'k1', open_count: 2, live_version: '5' } }));
    await waitFor(() => expect(headerButton()).toHaveTextContent('Hold orders (2)'));
    // Another counter's row, or an older row of this counter, reads nothing.
    act(() => dispatchLiveData({ type: 'POS_DRAFT', id: 'k2', version: '6', op: 'UPSERT', fields: { pos_counter_id: 'k2', open_count: 1, live_version: '6' } }));
    act(() => dispatchLiveData({ type: 'POS_DRAFT', id: 'k1', version: '4', op: 'UPSERT', fields: { pos_counter_id: 'k1', open_count: 1, live_version: '4' } }));
    expect(api.calls('GET', '/api/pos/drafts')).toHaveLength(2);
  });

  it('a user who cannot sell sees no Hold order and no Hold orders button', async () => {
    stubCounterApi();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', permissions: ['pos.order.view'] });
    await screen.findByRole('tab', { name: /^Orders/ });
    expect(screen.queryByTestId('hold-orders-button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hold order' })).not.toBeInTheDocument();
  });
});

describe('Mahir 1.6: the Hold orders window (7.3 – 7.5)', () => {
  it('lists this counter\'s held orders with title, items, today\'s total and who held them; empty and error states', async () => {
    const held = { own: [D_SARA, D_PEPSI] };
    stubCounterApi(draftRoutes(held));
    const user = await openCounter();
    await waitFor(() => expect(headerButton()).toHaveTextContent('Hold orders (2)'));
    const dialog = await openHeld(user);
    const row = within(dialog).getByTestId('draft-dr2');
    expect(row).toHaveTextContent('Sara Ahmed · Delivery · 16:40');
    expect(row).toHaveTextContent('Chicken Tikka Pizza (Medium), Zinger Burger, Pepsi (Regular) ×2');
    // Today's prices: 1,200 + 150 + 2 × 120 (Zinger is not on the menu).
    expect(row).toHaveTextContent('Rs 1,590');
    expect(row).toHaveTextContent('aaj ki qeemat');
    expect(row).toHaveTextContent('Hold kiya: Sana Riaz');
    expect(within(dialog).getByTestId('draft-dr1')).toHaveTextContent('Rs 240');
    // A Cashier has no "Sab counters".
    expect(within(dialog).queryByRole('tab', { name: 'Sab counters' })).not.toBeInTheDocument();
    held.own = [];
    await user.click(within(dialog).getByRole('button', { name: 'Band karein' }));
    act(() => dispatchLiveData({ type: 'POS_DRAFT', id: 'k1', version: '9', op: 'UPSERT', fields: { pos_counter_id: 'k1', open_count: 0, live_version: '9' } }));
    await waitFor(() => expect(headerButton()).toHaveTextContent('Hold orders (0)'));
    expect(within(await openHeld(user)).getByText(HOLD_TEXT.empty)).toBeInTheDocument();
  });

  it('a failed list read shows the error with a retry', async () => {
    let fail = true;
    stubCounterApi({ 'GET /api/pos/drafts': () => (fail ? apiError(500, 'INTERNAL_ERROR', 'Server down') : json({ items: [D_PEPSI] })) });
    const user = await openCounter();
    const dialog = await openHeld(user);
    expect(await within(dialog).findByText(HOLD_TEXT.loadError)).toBeInTheDocument();
    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByTestId('draft-dr1')).toBeInTheDocument();
  });

  it('Wapas laayen into an empty cart: today\'s prices, the changed line marked, the left-out item named, every field back; the saved customer read again', async () => {
    const held = { own: [D_SARA] };
    const api = stubCounterApi(
      draftRoutes(held, {
        'POST /api/pos/drafts/dr2/resume': () => json({ ...D_SARA, status: 'RESUMED', ended_by_name: 'Sana Riaz', ended_at: T }),
        'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
      }),
    );
    const user = await openCounter();
    const dialog = await openHeld(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    expect(await screen.findByText(HOLD_TEXT.resumed)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Hold orders' })).not.toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts/dr2/resume')[0]!.body).toEqual({ pos_counter_id: 'k1' });
    expect(api.calls('POST', '/api/pos/drafts')).toHaveLength(0);
    expect(within(cart()).getByRole('combobox', { name: 'Order type' })).toHaveValue('DELIVERY');
    expect(within(cart()).getByText('Price changed: 1,250 → 1,350')).toBeInTheDocument();
    expect(screen.getByTestId('cart-notice')).toHaveTextContent('1 line: aaj ki qeemat hold ke waqt se mukhtalif hai (line par nishan).');
    expect(screen.getByTestId('cart-notice')).toHaveTextContent('Aaj menu par nahi, chhor diya: Zinger Burger.');
    expect(screen.getByTestId('cart-remark-kitchen')).toHaveTextContent('Kam mirch');
    expect(screen.getByTestId('cart-remark-bill')).toHaveTextContent('Gift');
    await waitFor(() => expect(within(cart()).getByLabelText('Customer naam ya phone')).toHaveValue('Sara Ahmed · 0321 0000101'));
    expect(within(cart()).getByRole('combobox', { name: /^Address/ })).toHaveValue('ad1');
    expect(within(cart()).getByLabelText(/^Delivery area/)).toHaveValue('ar1');
    expect(screen.queryByText(HOLD_TEXT.customerGone)).not.toBeInTheDocument();
  });

  it('a saved customer no longer found: the id is dropped, the typed name and phone stay, a notice says so', async () => {
    stubCounterApi(
      draftRoutes({ own: [D_SARA] }, {
        'POST /api/pos/drafts/dr2/resume': () => json({ ...D_SARA, status: 'RESUMED' }),
        'GET /api/pos/customers/lookup': () => json({ items: [] }),
      }),
    );
    const user = await openCounter();
    await user.click(await within(await openHeld(user)).findByRole('button', { name: 'Wapas laayen' }));
    expect(await screen.findByText(HOLD_TEXT.customerGone, { exact: false })).toBeInTheDocument();
  });

  it('a Car Service draft resumes as Takeaway when Car Service is off', async () => {
    const car = draft({ id: 'dr5', snapshot: snapshot({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' }) });
    stubCounterApi(draftRoutes({ own: [car] }, { 'POST /api/pos/drafts/dr5/resume': () => json({ ...car, status: 'RESUMED' }) }));
    const user = await openCounter();
    await user.click(await within(await openHeld(user)).findByRole('button', { name: 'Wapas laayen' }));
    await screen.findByText(HOLD_TEXT.resumed);
    expect(within(cart()).getByRole('combobox', { name: 'Order type' })).toHaveValue('TAKEAWAY');
  });

  it('with a full cart it asks first; "hold karke" holds the current cart, then brings the chosen one back', async () => {
    const held = { own: [D_SARA] };
    const api = stubCounterApi(
      draftRoutes(held, {
        'POST /api/pos/drafts': ({ body }) => json(draft({ id: 'dr9', snapshot: { ...(body as DraftSnapshot), v: 1 } }), 201),
        'POST /api/pos/drafts/dr2/resume': () => json({ ...D_SARA, status: 'RESUMED' }),
        'GET /api/pos/customers/lookup': () => json({ items: [SARA] }),
      }),
    );
    const user = await openCounter();
    await addPepsi(user);
    const dialog = await openHeld(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    const ask = within(within(dialog).getByTestId('draft-dr2')).getByRole('alert');
    expect(ask).toHaveTextContent('Cart mein 1 line hain. Pehle current order hold karein ya cart clear karein.');
    expect(api.calls('POST', '/api/pos/drafts/dr2/resume')).toHaveLength(0);
    await user.click(within(ask).getByRole('button', { name: HOLD_TEXT.cartHoldFirst }));
    expect(await screen.findByText(HOLD_TEXT.swapped)).toBeInTheDocument();
    const order = api.fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`).filter(key => key.startsWith('POST /api/pos/drafts'));
    expect(order).toEqual(['POST /api/pos/drafts', 'POST /api/pos/drafts/dr2/resume']);
    expect(api.calls('POST', '/api/pos/drafts')[0]!.body).toMatchObject({ lines: [{ menu_item_id: 'a2', quantity: 1 }] });
    expect(within(cart()).getByText('Chicken Tikka Pizza')).toBeInTheDocument();
  });

  it('"clear karke" brings the held order back without holding the current cart', async () => {
    const api = stubCounterApi(draftRoutes({ own: [D_PEPSI] }, { 'POST /api/pos/drafts/dr1/resume': () => json({ ...D_PEPSI, status: 'RESUMED' }) }));
    const user = await openCounter();
    await user.click(category(/^Drinks/));
    await user.click(screen.getByTestId('tile-a3'));
    expect(within(cart()).getByText('7up')).toBeInTheDocument();
    const dialog = await openHeld(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    await user.click(within(dialog).getByRole('button', { name: HOLD_TEXT.cartClearFirst }));
    expect(await screen.findByText(HOLD_TEXT.resumed)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts')).toHaveLength(0);
    expect(within(cart()).queryByText('7up')).not.toBeInTheDocument();
    expect(within(cart()).getByText('Pepsi')).toBeInTheDocument();
  });

  it('a failed first hold stops the resume', async () => {
    const api = stubCounterApi(
      draftRoutes({ own: [D_SARA] }, {
        'POST /api/pos/drafts': () => apiError(409, 'DRAFT_LIMIT_REACHED', 'x', { limit: 20 }),
        'POST /api/pos/drafts/dr2/resume': () => json({ ...D_SARA, status: 'RESUMED' }),
      }),
    );
    const user = await openCounter();
    await addPepsi(user);
    const dialog = await openHeld(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    await user.click(within(dialog).getByRole('button', { name: HOLD_TEXT.cartHoldFirst }));
    expect(await screen.findByText(/Is counter par 20 orders pehle se hold par hain/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts/dr2/resume')).toHaveLength(0);
    expect(within(cart()).queryByText('Chicken Tikka Pizza')).not.toBeInTheDocument();
  });

  it('DRAFT_NOT_OPEN (ended with the day, or taken by someone else) reads the list again', async () => {
    const held = { own: [D_PEPSI] };
    const api = stubCounterApi(
      draftRoutes(held, {
        'POST /api/pos/drafts/dr1/resume': () => {
          held.own = [];
          return apiError(409, 'DRAFT_NOT_OPEN', 'x', { status: 'EXPIRED' });
        },
      }),
    );
    const user = await openCounter();
    const dialog = await openHeld(user);
    const before = api.calls('GET', '/api/pos/drafts').length;
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    expect(await screen.findByText(/Yeh order ab hold par nahi/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/drafts').length).toBeGreaterThan(before));
    expect(await within(dialog).findByText(HOLD_TEXT.empty)).toBeInTheDocument();
    expect(within(cart()).getByText(EMPTY_CART)).toBeInTheDocument();
  });

  it('Hatayen asks inside the window first; "Nahi" keeps it; "Haan" removes it', async () => {
    const held = { own: [D_PEPSI] };
    const api = stubCounterApi(
      draftRoutes(held, {
        'POST /api/pos/drafts/dr1/discard': () => {
          held.own = [];
          return json({ ...D_PEPSI, status: 'DISCARDED', ended_by_name: 'Sana Riaz', ended_at: T });
        },
      }),
    );
    const confirmSpy = vi.spyOn(window, 'confirm');
    const user = await openCounter();
    const dialog = await openHeld(user);
    await user.click(await within(dialog).findByRole('button', { name: /^Hatayen/ }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(HOLD_TEXT.discardAsk);
    await user.click(within(dialog).getByRole('button', { name: 'Nahi' }));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts/dr1/discard')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: /^Hatayen/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Haan, hata dein' }));
    expect(await screen.findByText(HOLD_TEXT.discarded)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts/dr1/discard')[0]!.body).toEqual({ pos_counter_id: 'k1' });
    await waitFor(() => expect(within(dialog).queryByTestId('draft-dr1')).not.toBeInTheDocument());
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('Manager "Sab counters": every counter\'s held orders; other counters\' rows have no buttons', async () => {
    const other = draft({ id: 'dr7', pos_counter_id: 'k2', counter_name: 'POS 2', created_by_name: 'Bilal Khan' });
    const api = stubCounterApi(draftRoutes({ own: [D_PEPSI], all: [D_PEPSI, other] }));
    const user = await openCounter('MANAGER');
    const dialog = await openHeld(user);
    await within(dialog).findByTestId('draft-dr1');
    await user.click(within(dialog).getByRole('tab', { name: 'Sab counters' }));
    const otherRow = await within(dialog).findByTestId('draft-dr7');
    expect(api.calls('GET', '/api/pos/drafts').some(call => call.url.searchParams.get('all') === 'true')).toBe(true);
    expect(otherRow).toHaveTextContent('POS 2 ·');
    expect(otherRow).toHaveTextContent('POS 2 se wapas laayen');
    expect(within(otherRow).queryByRole('button')).not.toBeInTheDocument();
    expect(within(within(dialog).getByTestId('draft-dr1')).getByRole('button', { name: 'Wapas laayen' })).toBeInTheDocument();
  });

  it('while adding items to a sent order, Wapas laayen is refused', async () => {
    const api = stubCounterApi(
      draftRoutes({ own: [D_PEPSI] }, { 'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })) }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    await user.click(await within(await openHeld(user)).findByRole('button', { name: 'Wapas laayen' }));
    expect(await screen.findByText(HOLD_TEXT.addingRefused)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts/dr1/resume')).toHaveLength(0);
  });
});
