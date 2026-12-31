import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData, dispatchLiveReset } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { PosPage } from '../order/PosPage';
import { SLIP_ROOT_ID } from '../order/KitchenSlip';
import { COUNTER_STORAGE_KEY, PENDING_SEND_KEY } from '../order/send-store';
import { posSound, resetReadySound } from '../order/sound';
import type { PosOrderRow } from '../types';
import {
  createdOrder,
  DAY,
  json,
  menuHolder,
  MENU_PRICE_CHANGED,
  MENU_WITHOUT_PEPSI,
  orderRow,
  POS2_MENU,
  posStart,
  ROW_KITCHEN,
  ROW_TABLE,
  stubCounterApi,
} from './pos2-fixtures';

/* The Counter (docs/engineering/pos-2-contract.md 11.2, 11.3, 13.3) against the contract's shapes: only fetch is stubbed. */

type Stub = ReturnType<typeof stubCounterApi>;

function headersOf(stub: Stub, method: string, path: string): Record<string, string>[] {
  return stub.fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(String(input), 'http://localhost');
      return `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url.pathname}` === `${method} ${path}`;
    })
    .map(([, init]) => ((init as RequestInit).headers ?? {}) as Record<string, string>);
}

async function openCounter(options: { role?: 'CASHIER' | 'MANAGER' | 'OWNER'; permissions?: string[] } = {}) {
  const user = userEvent.setup();
  const view = renderWithAuth(<PosPage />, { role: options.role ?? 'CASHIER', route: '/pos', ...(options.permissions ? { permissions: options.permissions } : {}) });
  await screen.findByTestId('tile-a1');
  return { user, view };
}

const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
const cartLines = () => within(screen.getByRole('complementary', { name: 'Cart' })).queryAllByTestId(/^cart-line-/);
// PKQ-113 (Mahir 1.7 contract 13, Q-1): the unpaid send is "Quick Order" on every order type.
const sendButton = () => screen.getByRole('button', { name: 'Quick Order' });

async function addPepsi(user: ReturnType<typeof userEvent.setup>, times = 1) {
  await user.click(category(/^Drinks/));
  for (let i = 0; i < times; i += 1) await user.click(screen.getByTestId('tile-a2'));
}

describe('the Counter: cart, Send and the order board (contract 11.2, 11.3, 13.3)', () => {
  beforeEach(() => {
    menuHolder.menu = POS2_MENU;
    localStorage.setItem(COUNTER_STORAGE_KEY, 'k1');
    // jsdom has no print (Send & Print and receipts call it).
    vi.spyOn(window, 'print').mockImplementation(() => {});
    sessionStorage.clear();
    resetReadySound();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('opens with the start data and the cached menu; building the cart (items, sizes, add-ons, deals) makes no request', async () => {
    const api = stubCounterApi();
    const { user } = await openCounter();
    expect(api.calls('GET', '/api/pos/start')).toHaveLength(1);
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(1);
    // Mahir 1.6: the counter's held-order list loads once on open, possibly after the first tile; the baseline waits for it.
    await waitFor(() => expect(api.calls('GET', '/api/pos/drafts')).toHaveLength(1));
    const before = api.fetchMock.mock.calls.length;

    // One size, no add-ons: a tap adds it; another tap adds 1.
    await addPepsi(user, 2);
    expect(cartLines()).toHaveLength(1);
    expect(within(cartLines()[0]!).getByTestId('stepper-value')).toHaveTextContent('2');

    // Sizes and add-ons: the sheet.
    await user.click(category(/^Pizza/));
    await user.click(screen.getByTestId('tile-a1'));
    const sheet = screen.getByRole('dialog', { name: 'Chicken Tikka Pizza' });
    await user.click(within(sheet).getByRole('button', { name: 'Large 1,650' }));
    await user.click(within(sheet).getByRole('button', { name: 'Extra cheese + 150' }));
    await user.type(within(sheet).getByLabelText(/Instruction for the kitchen/), 'No onion');
    await user.click(within(sheet).getByRole('button', { name: 'More: Quantity' }));
    expect(within(sheet).getByTestId('sheet-total')).toHaveTextContent('3,600');
    await user.click(within(sheet).getByRole('button', { name: 'Add' }));

    // A deal with a FIXED and a CHOICE part.
    await user.click(category(/^Deals/));
    await user.click(screen.getByTestId('tile-de1'));
    const deal = screen.getByRole('dialog', { name: 'Deal 1' });
    await user.click(within(deal).getByRole('button', { name: 'More: Drink: Pepsi' }));
    await user.click(within(deal).getByRole('button', { name: 'More: Drink: 7up' }));
    await user.click(within(deal).getByRole('button', { name: 'Add' }));

    expect(cartLines()).toHaveLength(3);
    expect(screen.getByTestId('cart-total')).toHaveTextContent('5,340');
    expect(cartLines()[1]).toHaveTextContent('+ Extra cheese');
    expect(cartLines()[1]).toHaveTextContent('“No onion”');
    expect(cartLines()[2]).toHaveTextContent('Drink: Pepsi ×1, 7up ×1');
    // Removing before Send is free (R-37) and is not a request either.
    await user.click(screen.getByRole('button', { name: 'Remove Pepsi' }));
    expect(cartLines()).toHaveLength(2);
    expect(api.fetchMock.mock.calls.length).toBe(before);
  });

  it('the deal sheet enforces FIXED / CHOICE sums: Add only when every part adds up to part quantity × deals', async () => {
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const { user } = await openCounter();
    await user.click(category(/^Deals/));
    await user.click(screen.getByTestId('tile-de1'));
    const deal = screen.getByRole('dialog', { name: 'Deal 1' });
    const add = () => within(deal).getByRole('button', { name: 'Add' });
    const remaining = () => within(within(deal).getByTestId('deal-part-e2')).getByTestId('part-remaining');
    expect(add()).toBeDisabled();
    expect(remaining()).toHaveTextContent('Choose 2 more');
    expect(within(deal).getByTestId('deal-part-e1')).toHaveTextContent('Chicken Tikka Pizza Medium ×1');
    await user.click(within(deal).getByRole('button', { name: 'More: Drink: Pepsi' }));
    expect(remaining()).toHaveTextContent('Choose 1 more');
    await user.click(within(deal).getByRole('button', { name: 'More: Drink: 7up' }));
    expect(remaining()).toHaveTextContent('All chosen');
    expect(add()).toBeEnabled();

    // Two deals: the FIXED part follows (×2); the split choice needs 2 more (4 drinks), e.g. 3 Pepsi + 1 7up (O-8).
    await user.click(within(deal).getByRole('button', { name: 'More: Number of deals' }));
    expect(within(deal).getByTestId('deal-part-e1')).toHaveTextContent('×2');
    expect(remaining()).toHaveTextContent('Choose 2 more');
    expect(add()).toBeDisabled();
    await user.click(within(deal).getByRole('button', { name: 'More: Drink: Pepsi' }));
    await user.click(within(deal).getByRole('button', { name: 'More: Drink: Pepsi' }));
    // Every option's stepper stops at the part's total.
    expect(within(deal).getByRole('button', { name: 'More: Drink: 7up' })).toBeDisabled();
    await user.click(add());
    expect(screen.getByTestId('cart-total')).toHaveTextContent('3,000');

    await user.click(sendButton());
    await screen.findByText('Token 23 · #1043 sent');
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({
      expected_total: '3000.00',
      lines: [
        {
          kind: 'DEAL', item_id: 'de1', quantity: 2, expected_line_total: '3000.00',
          parts: [
            { part_id: 'e1', size_id: 'b1', quantity: 2 },
            { part_id: 'e2', size_id: 'b3', quantity: 3 },
            { part_id: 'e2', size_id: 'b4', quantity: 1 },
          ],
        },
      ],
    });
  });

  it('Send makes one POST with an Idempotency-Key and the expected totals; the order joins "In kitchen" from the answer', async () => {
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const { user } = await openCounter();
    await addPepsi(user);
    await user.click(sendButton());
    expect(await screen.findByText('Token 23 · #1043 sent')).toBeInTheDocument();

    const posts = api.calls('POST', '/api/pos/orders');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({
      pos_counter_id: 'k1',
      order_type: 'TAKEAWAY',
      menu_version: '58',
      expected_total: '120.00',
      lines: [{ kind: 'ITEM', size_id: 'b3', quantity: 1, expected_line_total: '120.00' }],
    });
    const key = headersOf(api, 'POST', '/api/pos/orders')[0]!['Idempotency-Key'];
    expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);
    // The cart is empty again, nothing kept for a retry, and the board has the order without a list reload.
    expect(cartLines()).toHaveLength(0);
    expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    expect(screen.getByRole('tab', { name: 'Orders · 3 in kitchen · 1 ready' })).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/start')).toHaveLength(1);
    expect(api.calls('GET', '/api/pos/orders')).toHaveLength(0);
  });

  it('a network error keeps the key and body: Retry sends exactly the same request; a cart change makes a new key', async () => {
    let attempt = 0;
    const api = stubCounterApi({
      'POST /api/pos/orders': () => {
        attempt += 1;
        if (attempt <= 2) throw new TypeError('Failed to fetch');
        return json(createdOrder(), 201);
      },
    });
    const { user } = await openCounter();
    await addPepsi(user);
    await user.click(sendButton());
    expect(await screen.findByRole('button', { name: 'Retry sending' })).toBeInTheDocument();
    // Kept for a reload during the send (11.7).
    expect(JSON.parse(sessionStorage.getItem(PENDING_SEND_KEY) ?? '{}')).toMatchObject({ kind: 'CREATE' });

    await user.click(screen.getByRole('button', { name: 'Retry sending' }));
    await screen.findByRole('button', { name: 'Retry sending' });
    const keys = headersOf(api, 'POST', '/api/pos/orders').map(headers => headers['Idempotency-Key']);
    const bodies = api.calls('POST', '/api/pos/orders').map(call => call.body);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(bodies[1]).toEqual(bodies[0]);

    // The cart changes: the failed send is dropped and the next Send has a new key.
    await user.click(screen.getByTestId('tile-a3'));
    expect(screen.queryByRole('button', { name: 'Retry sending' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    await user.click(sendButton());
    await screen.findByText('Token 23 · #1043 sent');
    const after = headersOf(api, 'POST', '/api/pos/orders').map(headers => headers['Idempotency-Key']);
    expect(after).toHaveLength(3);
    expect(after[2]).not.toBe(keys[0]);
    expect(after[2]).toMatch(IDEMPOTENCY_KEY_PATTERN);
  });

  it('409 MENU_CHANGED re-reads the menu once, marks the changed line and keeps the cart; the next Send has the new total and a new key', async () => {
    let attempt = 0;
    const api = stubCounterApi({
      'POST /api/pos/orders': () => {
        attempt += 1;
        if (attempt === 1) {
          menuHolder.menu = MENU_PRICE_CHANGED;
          return apiError(409, 'MENU_CHANGED', 'Prices changed', {
            menu_version: '59', expected_total: '1200.00', total: '1250.00', lines: [{ line_index: 0, expected_line_total: '1200.00', line_total: '1250.00' }],
          });
        }
        return json(createdOrder(), 201);
      },
    });
    const { user } = await openCounter();
    await user.click(screen.getByTestId('tile-a1'));
    const sheet = screen.getByRole('dialog', { name: 'Chicken Tikka Pizza' });
    await user.click(within(sheet).getByRole('button', { name: 'Medium 1,200' }));
    await user.click(within(sheet).getByRole('button', { name: 'Add' }));
    await user.click(sendButton());

    expect(await screen.findByTestId('price-note')).toHaveTextContent('Price changed: 1,200 → 1,250');
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(2);
    expect(cartLines()).toHaveLength(1);
    expect(screen.getByTestId('cart-total')).toHaveTextContent('1,250');

    await user.click(sendButton());
    await screen.findByText('Token 23 · #1043 sent');
    const posts = api.calls('POST', '/api/pos/orders');
    expect(posts[1]!.body).toMatchObject({ menu_version: '59', expected_total: '1250.00' });
    const keys = headersOf(api, 'POST', '/api/pos/orders').map(headers => headers['Idempotency-Key']);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('409 ITEM_NOT_AVAILABLE marks the named lines red and blocks Send until they are removed', async () => {
    stubCounterApi({
      'POST /api/pos/orders': () =>
        apiError(409, 'ITEM_NOT_AVAILABLE', 'Not available', { menu_version: '58', lines: [{ line_index: 0, menu_item_id: 'a2', reason: 'NOT_AVAILABLE' }] }),
    });
    const { user } = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByTestId('tile-a3'));
    await user.click(sendButton());
    await waitFor(() => expect(cartLines()[0]).toHaveAttribute('data-problem', 'true'));
    expect(within(cartLines()[0]!).getByTestId('line-problem')).toHaveTextContent('Not available today');
    expect(cartLines()[1]).not.toHaveAttribute('data-problem');
    expect(sendButton()).toBeDisabled();
    expect(screen.getByTestId('send-blocked')).toHaveTextContent('Remove the lines marked in red to send.');
    await user.click(screen.getByRole('button', { name: 'Remove Pepsi' }));
    expect(sendButton()).toBeEnabled();
  });

  it('a MENU event that makes a cart item unavailable turns the line red and blocks Send (before any Send)', async () => {
    stubCounterApi();
    const { user } = await openCounter();
    await addPepsi(user);
    expect(sendButton()).toBeEnabled();
    menuHolder.menu = MENU_WITHOUT_PEPSI;
    act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version: '60', op: 'UPSERT', fields: { menu_version: '60', live_version: '60' } }));
    await waitFor(() => expect(cartLines()[0]).toHaveAttribute('data-problem', 'true'));
    expect(sendButton()).toBeDisabled();
  });

  it('order types: dine-in sends its table (no customer fields sent); delivery needs a saved customer and the address; a typed takeaway phone is checked', async () => {
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DINE_IN', token_no: null, table_name: 'T4' }), 201) });
    const { user } = await openCounter();
    await addPepsi(user);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Order type' }), 'DELIVERY');
    await user.click(sendButton());
    expect(screen.getByText('Customer chunein ya add karein.')).toBeInTheDocument();
    expect(screen.getByText('Enter the delivery address.')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Order type' }), 'TAKEAWAY');
    await user.type(screen.getByLabelText('Customer naam ya phone'), '12');
    await user.click(sendButton());
    expect(screen.getByText(/Enter a phone number like/)).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Order type' }), 'DINE_IN');
    // Mahir 1.4 (D-1): the table is optional (was: "Choose the table." on Send; a no-table send is in PosWaiterCovers.test.tsx).
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);

    // Counter v2 Part 1: the table is a select.
    await user.selectOptions(screen.getByLabelText(/^Table/), 'T4');
    await user.click(sendButton());
    // CRM-6 (R-1, board "Dine-in" C): the "12" typed above is not dropped silently: the cart asks, nothing is sent.
    expect(within(screen.getByTestId('customer-not-picked')).getByText('Is number ka customer chuna nahi gaya')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Khali karein' }));
    await user.click(sendButton());
    await screen.findByText('Table T4 · #1043 sent');
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'DINE_IN', pos_table_id: 't4' });
    expect(body).not.toHaveProperty('customer_name');
    expect(body).not.toHaveProperty('customer_phone');
    expect(body).not.toHaveProperty('delivery_address');
  });

  it('a delivery order sends the saved customer, the address and the area (Mahir 1.2: name and phone come from the record)', async () => {
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DELIVERY' }), 201) });
    const { user } = await openCounter();
    await addPepsi(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Order type' }), 'DELIVERY');
    await user.type(screen.getByLabelText('Customer naam ya phone'), 'Ali');
    await user.click(await screen.findByRole('button', { name: /Ali Khan/ }));
    await user.type(screen.getByLabelText(/^Delivery address/), 'House 4, Street 9');
    // POS-4 (pos-4-contract 14.2): the delivery area is required.
    await user.click(sendButton());
    expect(screen.getByText('Choose the delivery area.')).toBeInTheDocument();
    // Counter v2 Part 1: the delivery area is a select.
    await user.selectOptions(screen.getByLabelText(/^Delivery area/), 'ar1');
    await user.click(sendButton());
    await screen.findByText('Token 23 · #1043 sent');
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({
      order_type: 'DELIVERY', customer_id: 'cu1', delivery_address: 'House 4, Street 9',
      delivery_area_id: 'ar1', expected_delivery_charge: '150.00',
    });
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('customer_name');
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('customer_phone');
  });

  it('board: a POS_ORDER event moves a row to Ready with one sound (not on the initial load); an older event is ignored', async () => {
    const play = vi.spyOn(posSound, 'play').mockImplementation(() => undefined);
    stubCounterApi();
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: 'Orders · 2 in kitchen · 1 ready' }));
    expect(screen.getByTestId('board-row-o1')).toHaveTextContent('Token 21');
    expect(screen.getByTestId('board-row-o2')).toHaveTextContent('Table T4');
    expect(screen.getByTestId('board-row-o1')).toHaveTextContent('1 of 3 ready');
    expect(play).not.toHaveBeenCalled();

    const event = (row: PosOrderRow) =>
      act(() => dispatchLiveData({ type: 'POS_ORDER', id: row.id, version: row.live_version, op: 'UPSERT', fields: row as unknown as Record<string, unknown> }));
    event({ ...ROW_KITCHEN, kitchen_status: 'READY', tickets_ready: 3, ready_at: '2026-12-13T12:01:00.000Z', live_version: '30' });
    expect(screen.getByRole('tab', { name: 'Orders · 1 in kitchen · 2 ready' })).toBeInTheDocument();
    expect(play).toHaveBeenCalledTimes(1);
    // A second Ready in the same burst: still one sound.
    event({ ...ROW_TABLE, kitchen_status: 'READY', tickets_ready: 1, ready_at: '2026-12-13T12:01:00.000Z', live_version: '31' });
    expect(play).toHaveBeenCalledTimes(1);
    // An event not newer than the row shown changes nothing.
    event({ ...ROW_KITCHEN, kitchen_status: 'IN_KITCHEN', live_version: '29' });
    expect(screen.getByRole('tab', { name: 'Orders · 0 in kitchen · 3 ready' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Ready/ }));
    expect(screen.getByTestId('board-row-o1')).toHaveAttribute('data-highlighted', 'true');
    // An order of another day is not put on this board.
    event(orderRow({ id: 'old', business_day_id: 'day0', kitchen_status: 'READY', live_version: '40' }));
    expect(screen.queryByTestId('board-row-old')).not.toBeInTheDocument();
  });

  it('a POS_ORDER row with names_omitted (pos-5-contract 21.2) keeps the names shown and reads the order; a new one waits for that read', async () => {
    const api = stubCounterApi({
      'GET /api/pos/orders/o2': () => json(createdOrder({ ...ROW_TABLE, kitchen_status: 'READY', tickets_ready: 1, live_version: '30' })),
      'GET /api/pos/orders/o8': () => json(createdOrder({ id: 'o8', order_number: 1050, token_no: 30, customer_name: 'Sara', live_version: '33' })),
    });
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: 'Orders · 2 in kitchen · 1 ready' }));
    const omitted = (row: PosOrderRow) => act(() => dispatchLiveData({
      type: 'POS_ORDER', id: row.id, version: row.live_version, op: 'UPSERT',
      fields: { ...row, customer_name: null, table_name: null, counter_name: null, names_omitted: true } as unknown as Record<string, unknown>,
    }));
    omitted({ ...ROW_TABLE, kitchen_status: 'READY', tickets_ready: 1, live_version: '30' });
    expect(screen.getByRole('tab', { name: 'Orders · 1 in kitchen · 2 ready' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Ready/ }));
    expect(screen.getByTestId('board-row-o2')).toHaveTextContent('Table T4');
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders/o2')).toHaveLength(1));
    // An order the board did not know: listed once its read answers, with its names.
    omitted(orderRow({ id: 'o8', order_number: 1050, token_no: 30, customer_name: 'Sara', live_version: '33' }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders/o8')).toHaveLength(1));
    await user.click(screen.getByRole('tab', { name: /^In kitchen/ }));
    expect(await screen.findByTestId('board-row-o8')).toHaveTextContent('Token 30');
  });

  it('board: the amount is the bill\'s (PKQ-231), on opening, after a live event, after a row without names and in Unpaid', async () => {
    const discounted: PosOrderRow = { ...ROW_KITCHEN, items_total: '1700.00', grand_total: '1530.00' };
    const delivery: PosOrderRow = { ...ROW_TABLE, items_total: '850.00', grand_total: '1000.00' };
    const read = createdOrder({ ...delivery, grand_total: '1100.50', live_version: '31' });
    stubCounterApi({
      'GET /api/pos/start': () => json(posStart({ board: { in_kitchen: [discounted, delivery], ready: [], truncated: false }, unpaid_count: 2 })),
      'GET /api/pos/orders/o2': () => json(read),
      'GET /api/pos/orders/unpaid': () => json([{ ...discounted, grand_total: '1445.00', live_version: '30' }, { ...delivery, grand_total: '1100.50', live_version: '31' }]),
    });
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    const amount = (id: string) => within(screen.getByTestId(`board-row-${id}`)).getByTestId('board-amount').textContent;
    expect([amount('o1'), amount('o2')]).toEqual(['1,530', '1,000']);
    const event = (row: PosOrderRow, change: Record<string, unknown> = {}) =>
      act(() => dispatchLiveData({ type: 'POS_ORDER', id: row.id, version: row.live_version, op: 'UPSERT', fields: { ...row, ...change } as unknown as Record<string, unknown> }));
    event({ ...discounted, grand_total: '1445.00', live_version: '30' });
    event({ ...delivery, grand_total: '1100.50', live_version: '31' }, { customer_name: null, table_name: null, counter_name: null, names_omitted: true });
    await waitFor(() => expect([amount('o1'), amount('o2')]).toEqual(['1,445', '1,100.50']));
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    await waitFor(() => expect([amount('o1'), amount('o2')]).toEqual(['1,445', '1,100.50']));
  });

  it('data_reset with POS_ORDER reads the start data once (a burst gives one request)', async () => {
    const api = stubCounterApi();
    await openCounter();
    act(() => {
      dispatchLiveReset(['POS_ORDER']);
      dispatchLiveReset(['POS_ORDER']);
      dispatchLiveReset(['POS_ORDER']);
    });
    await waitFor(() => expect(api.calls('GET', '/api/pos/start')).toHaveLength(2));
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(api.calls('GET', '/api/pos/start')).toHaveLength(2);
  });

  it('Done on an order not all Ready asks "Hand over anyway?" and then sends confirm_not_ready', async () => {
    let attempt = 0;
    const api = stubCounterApi({
      'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })),
      'POST /api/pos/orders/o1/done': () => {
        attempt += 1;
        if (attempt === 1) {
          return apiError(409, 'ORDER_NOT_READY', 'Not ready', { tickets: [{ id: 'tk1', department_name: 'Pizza', batch_no: 1, lines_not_ready: 1 }] });
        }
        return json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, kitchen_status: 'DONE', done_at: '2026-12-13T12:10:00.000Z', done_by_name: 'Sana Riaz', live_version: '50' }));
      },
    });
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await within(detail).findByTestId('order-detail');
    await user.click(within(detail).getByRole('button', { name: 'Done (hand over)' }));

    const confirm = await screen.findByRole('dialog', { name: 'Hand over anyway?' });
    expect(confirm).toHaveTextContent('Pizza is not marked Ready. Hand over Token 21 · #1041 anyway?');
    expect(confirm).toHaveTextContent("Woh cheezen tab ‘Tayyar’ maani jayengi.");
    await user.click(within(confirm).getByRole('button', { name: 'Hand over' }));
    await screen.findByText('Token 21 · #1041 is Done.');
    expect(api.calls('POST', '/api/pos/orders/o1/done').map(call => call.body)).toEqual([{}, { confirm_not_ready: true }]);
    expect(screen.getByRole('tab', { name: 'Orders · 1 in kitchen · 1 ready' })).toBeInTheDocument();
  });

  it('"Print kitchen slip" prints the ticket with token, department, lines, add-ons and instruction — and no price', async () => {
    let printed: string | null = null;
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      printed = document.getElementById(SLIP_ROOT_ID)?.textContent ?? null;
    });
    stubCounterApi({ 'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, customer_name: 'Ali Raza', customer_phone: '0300 1234567' })) });
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Print kitchen slip: Pizza' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const text = printed ?? '';
    // After printing the slip leaves the page again.
    expect(screen.queryByTestId('kitchen-slip')).not.toBeInTheDocument();
    expect(text).toContain('Token 21');
    expect(text).toContain('Pizza');
    expect(text).toContain('1 × Chicken Tikka Pizza (Medium)');
    expect(text).toContain('+ Extra cheese');
    expect(text).toContain('No onion');
    expect(text).not.toContain('Pepsi'); // another department's ticket
    expect(text).not.toMatch(/1,?350|1,?200|150|Rs/);
    expect(text).not.toContain('Ali Raza');
    expect(text).not.toContain('0300');
  });

  it('a Cashier starts the day from the Counter when none is open', async () => {
    let started = false;
    const api = stubCounterApi({
      'GET /api/pos/start': () => json(started ? posStart() : posStart({ day: null, board: { in_kitchen: [], ready: [], truncated: false } })),
      'POST /api/pos/days/start': () => {
        started = true;
        return json(DAY, 201);
      },
    });
    const { user } = await openCounter();
    expect(screen.getByTestId('day-status')).toHaveTextContent('Day not started');
    await addPepsi(user);
    expect(sendButton()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Start day' }));
    await waitFor(() => expect(screen.getByTestId('day-status')).toHaveTextContent('Day 13 Dec'));
    expect(api.calls('POST', '/api/pos/days/start')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Close day' })).toBeInTheDocument();
  });

  it('Close day: "Close the day? Tokens start again at 1." — nothing about screens being signed out; orders not Done are listed with Done', async () => {
    const api = stubCounterApi({
      'POST /api/pos/days/day1/close': () => apiError(409, 'DAY_HAS_OPEN_ORDERS', 'Open orders', { count: 1, orders: [ROW_KITCHEN] }),
    });
    const { user } = await openCounter();
    await user.click(screen.getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    expect(dialog).toHaveTextContent('Close the day? Tokens start again at 1.');
    expect(dialog.textContent).not.toMatch(/screen|sign(ed)? ?out/i);
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    expect(await within(dialog).findByRole('list', { name: 'Orders not Done' })).toHaveTextContent('Token 21 · #1041');
    expect(within(dialog).getByRole('button', { name: 'Done: hand over Token 21 · #1041' })).toBeInTheDocument();
    expect(dialog.textContent).not.toMatch(/screen|sign(ed)? ?out/i);
    expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(1);
  });

  it('Close day reads the day again when the dialog opens: the order count is the current one (review fix MINOR-4)', async () => {
    const api = stubCounterApi({ 'GET /api/pos/days': () => json([{ ...DAY, order_count: 7, open_order_count: 0 }]) });
    const { user } = await openCounter();
    await user.click(screen.getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await within(dialog).findByText(/· 7 orders\./);
    expect(api.calls('GET', '/api/pos/days')).toHaveLength(1);
    expect(api.calls('GET', '/api/pos/days')[0]!.url.searchParams.get('limit')).toBe('1');
  });

  it('"Not available today" (menu.availability) switches an item off and a hidden one back on (6.9)', async () => {
    const api = stubCounterApi({
      'PATCH /api/pos/menu/items/a2/availability': ({ body }) => json({ id: 'a2', available: (body as { available: boolean }).available }, 200, { 'X-Menu-Version': '61' }),
      'GET /api/pos/menu/items': () => json([{ id: 'a2', code: null, name: 'Pepsi', name_ur: null, kind: 'ITEM', available: false }]),
    });
    const { user } = await openCounter({ role: 'MANAGER' });
    await user.click(screen.getByRole('button', { name: 'Not available today' }));
    const panel = screen.getByRole('dialog', { name: 'Not available today' });
    await user.click(within(panel).getByRole('switch', { name: 'Pepsi available today' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/items/a2/availability')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/menu/items/a2/availability')[0]!.body).toEqual({ available: false });

    await user.click(within(panel).getByRole('tab', { name: 'Hidden today' }));
    const hidden = await within(panel).findByRole('switch', { name: 'Pepsi available today' });
    expect(hidden).toHaveAttribute('aria-checked', 'false');
    const list = api.calls('GET', '/api/pos/menu/items')[0]!.url;
    expect(list.searchParams.get('available')).toBe('false');
    expect(list.searchParams.get('active')).toBe('true');
    await user.click(hidden);
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/items/a2/availability')).toHaveLength(2));
    expect(api.calls('PATCH', '/api/pos/menu/items/a2/availability')[1]!.body).toEqual({ available: true });
  });

  it('a Cashier sees no "Not available today" (no menu.availability); a viewer without pos.order.create sees only the board', async () => {
    stubCounterApi();
    const view = renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    expect(screen.queryByRole('button', { name: 'Not available today' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close day' })).toBeInTheDocument();
    view.unmount();

    renderWithAuth(<PosPage />, { permissions: ['pos.order.view'], route: '/pos' });
    expect(await screen.findByTestId('board-row-o1')).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Cart' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close day' })).not.toBeInTheDocument();
  });

  it('a device without its counter asks once and remembers it', async () => {
    localStorage.removeItem(COUNTER_STORAGE_KEY);
    stubCounterApi();
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    const dialog = await screen.findByRole('dialog', { name: 'Which counter is this?' });
    await user.click(within(dialog).getByRole('button', { name: 'POS 2' }));
    expect(localStorage.getItem(COUNTER_STORAGE_KEY)).toBe('k2');
    expect(screen.queryByRole('dialog', { name: 'Which counter is this?' })).not.toBeInTheDocument();
  });

  it('"Add items" on a sent order: the cart is fixed to that order and Send posts a new batch with its own key (6.6)', async () => {
    const api = stubCounterApi({
      'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })),
      'POST /api/pos/orders/o1/lines': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, last_batch_no: 2, tickets_total: 3, live_version: '60' }), 201),
    });
    const { user } = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    expect(screen.getByRole('status')).toHaveTextContent('Adding to Token 21 · #1041');
    // Type, table and customer are fixed: no order type select while adding.
    expect(screen.queryByRole('combobox', { name: 'Order type' })).not.toBeInTheDocument();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText('Added to Token 21 · #1041');
    expect(api.calls('POST', '/api/pos/orders/o1/lines')[0]!.body).toEqual({
      menu_version: '58', expected_batch_total: '120.00', lines: [{ kind: 'ITEM', size_id: 'b3', quantity: 1, expected_line_total: '120.00' }],
    });
    expect(headersOf(api, 'POST', '/api/pos/orders/o1/lines')[0]!['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(sendButton()).toBeInTheDocument();
  });

  it('a send interrupted by a reload is offered again with the same key and body', async () => {
    const pending = {
      userId: 'user-cashier', branchId: 'branch-main', key: 'kept-key-1', kind: 'CREATE', orderId: null, label: 'New order',
      body: { pos_counter_id: 'k1', order_type: 'TAKEAWAY', menu_version: '58', expected_total: '120.00', lines: [{ kind: 'ITEM', size_id: 'b3', quantity: 1, expected_line_total: '120.00' }] },
    };
    sessionStorage.setItem(PENDING_SEND_KEY, JSON.stringify(pending));
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder(), 201, { 'Idempotent-Replay': 'true' }) });
    const { user } = await openCounter();
    await user.click(screen.getByRole('button', { name: 'Send again' }));
    await screen.findByText('Token 23 · #1043 sent');
    expect(headersOf(api, 'POST', '/api/pos/orders')[0]!['Idempotency-Key']).toBe('kept-key-1');
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toEqual(pending.body);
    expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument();
  });

  it.each([
    ['another user', { userId: 'user-manager', branchId: 'branch-main' }],
    ['another branch', { userId: 'user-cashier', branchId: 'branch-two' }],
    ['no owner (older entry)', {}],
  ])('a kept send of %s is not offered and is removed (review fix S-MINOR-3)', async (_label, owner) => {
    sessionStorage.setItem(PENDING_SEND_KEY, JSON.stringify({
      ...owner, key: 'other-key', kind: 'CREATE', orderId: null, label: 'New order',
      body: { pos_counter_id: 'k1', order_type: 'TAKEAWAY', menu_version: '58', expected_total: '120.00', lines: [] },
    }));
    const api = stubCounterApi();
    await openCounter();
    expect(screen.queryByRole('button', { name: 'Send again' })).not.toBeInTheDocument();
    expect(screen.queryByText(/An order was being sent/)).not.toBeInTheDocument();
    expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('a send in progress records the user and branch that pressed Send', async () => {
    stubCounterApi({ 'POST /api/pos/orders': () => { throw new TypeError('Failed to fetch'); } });
    const { user } = await openCounter();
    await addPepsi(user);
    await user.click(sendButton());
    await screen.findByRole('button', { name: 'Retry sending' });
    expect(JSON.parse(sessionStorage.getItem(PENDING_SEND_KEY) ?? '{}')).toMatchObject({ userId: 'user-cashier', branchId: 'branch-main', kind: 'CREATE' });
  });

  it('without pos.order.view the Counter is a no-access page and makes no request', () => {
    const api = stubCounterApi();
    renderWithAuth(<PosPage />, { permissions: defaultPermissions('STORE_KEEPER'), route: '/pos' });
    expect(screen.getByText("You don't have access to the Counter")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });
});
