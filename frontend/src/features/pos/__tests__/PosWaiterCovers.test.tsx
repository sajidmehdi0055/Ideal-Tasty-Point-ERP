import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { renderWithAuth } from '../../../test/auth';
import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { COVERS_RANGE_MESSAGE, describePosError } from '../messages';
import { KitchenSlip } from '../order/KitchenSlip';
import { PosPage } from '../order/PosPage';
import { coversValue, validateCustomer } from '../order/cart';
import { COVERS_MAX, dineInText, hasTable, orderHandle } from '../order-types';
import { PRINT_ROOT_ID } from '../pay/receipt/print';
import { BillReceipt, TokenSlip } from '../pay/receipt/Receipts';
import { PosWaitersPage } from '../setup/PlacesPages';
import type { PosStart, SetupRow } from '../types';
import { ALL_POS, T1 } from './fixtures';
import { createdOrder } from './pos2-fixtures';
import { posError, posJson, stubPosApi } from './pos-fake-api';
import { json, orderRow, payRoutes, payStart, receipt } from './pos3-fixtures';

/*
 * Mahir parity slice 1.4 (docs/engineering/mahir-1.4-waiter-covers-contract.md 9, frontend list):
 * the table optional on Dine-in (no table = the day's token), the waiter and covers on the Dine-in
 * row, set at send and changed with "Add items", shown on the lists, detail, slips and receipt, and
 * the Waiters setup list. Only fetch is stubbed.
 */

type User = ReturnType<typeof userEvent.setup>;

const WAITERS = [
  { id: 'w1', name: 'Ali' },
  { id: 'w2', name: 'Bilal' },
];
const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const orderType = () => within(cart()).getByRole('combobox', { name: 'Order type' });
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
const covers = () => within(cart()).getByLabelText('Mehman');
const waiterSelect = () => within(cart()).getByLabelText('Waiter');

async function openCounter() {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
  await screen.findByTestId('tile-a1');
  return user;
}
async function addPepsi(user: User) {
  await user.click(category(/^Drinks/));
  await user.click(screen.getByTestId('tile-a2'));
}
function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart({ waiters: WAITERS })) {
  return stubApi(payRoutes(routes, start));
}

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Mahir 1.4: the handle and waiter / covers helpers (contract 3)', () => {
  it('orderHandle: the table with one, else the token, else "No token"', () => {
    expect(orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: 'T4' })).toBe('Table T4');
    expect(orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: 'Table 3' })).toBe('Table 3');
    expect(orderHandle({ order_type: 'DINE_IN', token_no: 24, table_name: null })).toBe('Token 24');
    expect(orderHandle({ order_type: 'TAKEAWAY', token_no: 23, table_name: null })).toBe('Token 23');
    expect(orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: null })).toBe('No token');
    expect(hasTable({ order_type: 'DINE_IN', token_no: 24, table_name: null })).toBe(false);
  });

  it('dineInText: waiter and covers, either, or neither', () => {
    expect(dineInText('Ali', 4)).toBe('Waiter: Ali · Covers: 4');
    expect(dineInText('Ali', null)).toBe('Waiter: Ali');
    expect(dineInText(null, 4)).toBe('Covers: 4');
    expect(dineInText(null, null)).toBeNull();
    expect(dineInText(undefined, undefined)).toBeNull();
  });

  it('covers: empty = none; a whole number 1 … 99; 0, 100, 2.5 and letters refused with the Roman Urdu message', () => {
    expect(COVERS_MAX).toBe(99);
    expect(coversValue('')).toBeNull();
    expect(coversValue(' 4 ')).toBe(4);
    expect(coversValue('99')).toBe(99);
    for (const bad of ['0', '100', '2.5', 'abc', '-1']) expect(coversValue(bad)).toBeUndefined();
    const base = { tableId: '', name: '', phone: '', address: '' };
    expect(validateCustomer('DINE_IN', { ...base, covers: '0' })).toEqual({ covers: 'Mehman 1 se 99 tak likhein.' });
    expect(validateCustomer('DINE_IN', { ...base, covers: '12', waiterId: 'w1' })).toEqual({});
    // Covers typed on another type is never sent, so never checked.
    expect(validateCustomer('TAKEAWAY', { ...base, covers: '0' })).toEqual({});
  });

  it('the error messages of contract 5.5', () => {
    const error = (status: number, code: string, issues?: { path: string[]; message: string }[]) => new ApiError(status, code, `${code} message`, issues);
    expect(describePosError(error(404, 'POS_WAITER_NOT_FOUND'))).toMatch(/^Waiter nahi mila; list dobara kholein\. /);
    expect(describePosError(error(409, 'DUPLICATE_WAITER_NAME'))).toMatch(/^Is naam ka waiter pehle se hai\. /);
    expect(describePosError(error(409, 'WAITER_INACTIVE'))).toMatch(/^Yeh waiter band hai; doosra waiter chunein\. /);
    expect(describePosError(error(409, 'NOT_A_DINE_IN_ORDER'))).toMatch(/^Waiter aur mehman sirf dine-in order par\. /);
    expect(describePosError(error(400, 'VALIDATION_ERROR', [{ path: ['covers'], message: 'Number must be at most 99' }]))).toMatch(
      new RegExp(`^${COVERS_RANGE_MESSAGE.replace(/\./g, '\\.')} `),
    );
  });
});

describe('Mahir 1.4: the Counter Dine-in row (7.2, F-2 … F-7)', () => {
  it('the row (Waiter, Table, Mehman) shows only on Dine-in; the waiter select lists the start waiters after "Waiter (koi nahi)"', async () => {
    stub();
    const user = await openCounter();
    expect(screen.queryByTestId('dine-in-row')).not.toBeInTheDocument();
    await user.selectOptions(orderType(), 'DINE_IN');
    const row = within(cart()).getByTestId('dine-in-row');
    expect(within(row).getAllByRole('combobox').map(select => select.getAttribute('aria-label') ?? (select as HTMLSelectElement).labels?.[0]?.textContent)).toEqual([
      'Waiter',
      'Table',
    ]);
    expect([...(waiterSelect() as HTMLSelectElement).options].map(option => option.textContent)).toEqual(['Waiter (koi nahi)', 'Ali', 'Bilal']);
    expect([...(within(row).getByLabelText('Table') as HTMLSelectElement).options].map(option => option.textContent)).toEqual(['Table (koi nahi)', 'T1', 'T4']);
    expect(covers()).toBeInTheDocument();
    // No table chosen: the order will get the day's token.
    expect(within(cart()).getByTestId('dine-in-handle')).toHaveTextContent('Dine-in · Token');
    await user.selectOptions(within(row).getByLabelText('Table'), 't4');
    expect(within(cart()).getByTestId('dine-in-handle')).toHaveTextContent('Table T4');
    await user.selectOptions(orderType(), 'TAKEAWAY');
    expect(screen.queryByTestId('dine-in-row')).not.toBeInTheDocument();
  });

  it('Dine-in sends without a table, with the waiter and covers; the token slip prints for its token', async () => {
    let printed = '';
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
      printed = document.getElementById(PRINT_ROOT_ID)?.textContent ?? '';
    });
    const api = stub({
      'POST /api/pos/orders': () =>
        json(createdOrder({ order_type: 'DINE_IN', token_no: 24, table_name: null, waiter_id: 'w1', waiter_name: 'Ali', covers: 4 }), 201),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await user.selectOptions(waiterSelect(), 'w1');
    await user.type(covers(), '4');
    await user.click(screen.getByRole('button', { name: 'Send to kitchen' }));
    await screen.findByText('Token 24 · #1043 sent');
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'DINE_IN', waiter_id: 'w1', covers: 4 });
    expect(body).not.toHaveProperty('pos_table_id');
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(printed).toContain('TOKEN 24');
    expect(printed).toContain('Waiter: Ali · Covers: 4');
  });

  it('Dine-in without waiter or covers sends neither key; a table is sent when chosen', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DINE_IN', token_no: null, table_name: 'T4' }), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await user.selectOptions(within(cart()).getByLabelText('Table'), 't4');
    await user.click(screen.getByRole('button', { name: 'Send to kitchen' }));
    await screen.findByText('Table T4 · #1043 sent');
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({ order_type: 'DINE_IN', pos_table_id: 't4' });
    expect(body).not.toHaveProperty('waiter_id');
    expect(body).not.toHaveProperty('covers');
    // A table's order has no token: no token slip.
    expect(window.print).not.toHaveBeenCalled();
  });

  it('the covers box refuses 0 and 100 with "Mehman 1 se 99 tak likhein." — nothing is sent', async () => {
    const api = stub();
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    for (const bad of ['0', '100']) {
      await user.clear(covers());
      await user.type(covers(), bad);
      await user.click(screen.getByRole('button', { name: 'Send to kitchen' }));
      expect(within(cart()).getByText('Mehman 1 se 99 tak likhein.')).toBeInTheDocument();
    }
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('waiter and covers chosen on Dine-in are not sent when the order type changes to Takeaway', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await user.selectOptions(waiterSelect(), 'w2');
    await user.type(covers(), '3');
    await user.selectOptions(orderType(), 'TAKEAWAY');
    await user.click(screen.getByRole('button', { name: 'Send without payment' }));
    await screen.findByText('Token 23 · #1043 sent');
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('waiter_id');
    expect(body).not.toHaveProperty('covers');
  });

  it('a switched-off waiter (409 WAITER_INACTIVE) marks the waiter box and reads the start data again', async () => {
    const api = stub({ 'POST /api/pos/orders': () => posError(409, 'WAITER_INACTIVE', { waiter: { id: 'w1', name: 'Ali' } }) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'DINE_IN');
    await user.selectOptions(waiterSelect(), 'w1');
    const starts = api.calls('GET', '/api/pos/start').length;
    await user.click(screen.getByRole('button', { name: 'Send to kitchen' }));
    expect(await within(cart()).findByText('Yeh waiter band hai; doosra waiter chunein.')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/start').length).toBeGreaterThan(starts));
  });
});

describe('Mahir 1.4: "Add items" on a dine-in order (D-6, F-7)', () => {
  const DINE = orderRow({ id: 'o5', order_number: 1045, token_no: null, order_type: 'DINE_IN', table_name: 'T4', waiter_id: 'w1', waiter_name: 'Ali', covers: 4 });
  const order = () => createdOrder({ ...DINE, id: 'o5' });

  async function openAdd(routes: Record<string, RouteHandler> = {}) {
    const api = stub(
      {
        'GET /api/pos/orders/o5': () => json(order()),
        'POST /api/pos/orders/o5/lines': () => json({ ...order(), last_batch_no: 2 }, 201),
        ...routes,
      },
      payStart({ waiters: WAITERS, board: { in_kitchen: [DINE], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    // The board row shows the waiter and covers.
    expect(screen.getByTestId('board-row-o5')).toHaveTextContent('Waiter: Ali · Covers: 4');
    await user.click(screen.getByRole('button', { name: 'Open Table T4, order 1045' }));
    const detail = await screen.findByRole('dialog', { name: 'Table T4 · #1045' });
    expect(within(detail).getByTestId('detail-dine-in')).toHaveTextContent('Waiter: Ali · Covers: 4');
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    await addPepsi(user);
    return { api, user };
  }

  it('the row is prefilled (table read-only); unchanged values are not sent', async () => {
    const { api, user } = await openAdd();
    expect(waiterSelect()).toHaveValue('w1');
    expect(covers()).toHaveValue('4');
    expect(within(cart()).getByTestId('table-fixed')).toHaveValue('T4');
    expect(within(cart()).getByTestId('table-fixed')).toHaveAttribute('readonly');
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText('Added to Table T4 · #1045');
    const body = api.calls('POST', '/api/pos/orders/o5/lines')[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('waiter_id');
    expect(body).not.toHaveProperty('covers');
  });

  it('only the changed value is sent; a cleared waiter is sent as null', async () => {
    const { api, user } = await openAdd();
    await user.clear(covers());
    await user.type(covers(), '6');
    await user.selectOptions(waiterSelect(), '');
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText('Added to Table T4 · #1045');
    expect(api.calls('POST', '/api/pos/orders/o5/lines')[0]!.body).toMatchObject({ waiter_id: null, covers: 6 });
  });

  it('covers 100 while adding is refused before sending', async () => {
    const { api, user } = await openAdd();
    await user.clear(covers());
    await user.type(covers(), '100');
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    expect(within(cart()).getByText('Mehman 1 se 99 tak likhein.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders/o5/lines')).toHaveLength(0);
  });

  it('a takeaway order has no Dine-in row while adding', async () => {
    const TAKE = orderRow({ id: 'o6', order_number: 1046, token_no: 26 });
    stub({ 'GET /api/pos/orders/o6': () => json(createdOrder({ ...TAKE, id: 'o6' })) }, payStart({ waiters: WAITERS, board: { in_kitchen: [TAKE], ready: [], truncated: false } }));
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 26, order 1046' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 26 · #1046' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    expect(screen.queryByTestId('dine-in-row')).not.toBeInTheDocument();
  });
});

describe('Mahir 1.4: lists, detail and prints (D-8, F-8 … F-14)', () => {
  const NO_TABLE = orderRow({ id: 'o7', order_number: 1047, token_no: 27, order_type: 'DINE_IN', table_name: null, waiter_id: 'w2', waiter_name: 'Bilal', covers: null });

  it('a no-table dine-in order shows its token on the board, the Dine-in list and detail, with "Print token"', async () => {
    stub(
      { 'GET /api/pos/orders/o7': () => json(createdOrder({ ...NO_TABLE, id: 'o7' })), 'GET /api/pos/orders/unpaid': () => json([]) },
      payStart({ waiters: WAITERS, board: { in_kitchen: [NO_TABLE], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    expect(screen.getByTestId('board-row-o7')).toHaveTextContent('Token 27');
    expect(screen.getByTestId('board-row-o7')).toHaveTextContent('Waiter: Bilal');
    expect(screen.getByTestId('board-row-o7')).not.toHaveTextContent('Covers');
    await user.click(screen.getByRole('tab', { name: 'Dine-in' }));
    expect(await screen.findByTestId('dine-card-o7')).toHaveTextContent('No table');
    expect(screen.getByTestId('dine-card-o7')).toHaveTextContent('Token 27');
    expect(screen.getByTestId('dine-card-o7')).toHaveTextContent('Waiter: Bilal');
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 27, order 1047' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 27 · #1047' });
    expect(await within(detail).findByRole('button', { name: /Print token/ })).toBeInTheDocument();
  });

  it('the receipt prints TOKEN for a no-table dine-in order, TABLE with a table, and the waiter / covers line', () => {
    const first = render(<BillReceipt receipt={receipt({ order_type: 'DINE_IN', token_no: 27, table_name: null, waiter_name: 'Ali', covers: 4 })} />);
    expect(screen.getByTestId('receipt-token')).toHaveTextContent('TOKEN 27');
    expect(screen.queryByTestId('receipt-table')).not.toBeInTheDocument();
    expect(screen.getByTestId('receipt-dine-in')).toHaveTextContent('Waiter: Ali · Covers: 4');
    first.unmount();
    const second = render(<BillReceipt receipt={receipt({ order_type: 'DINE_IN', token_no: null, table_name: 'T4', covers: 2 })} />);
    expect(screen.getByTestId('receipt-table')).toHaveTextContent('TABLE T4');
    expect(screen.getByTestId('receipt-dine-in')).toHaveTextContent('Covers: 2');
    second.unmount();
    render(<BillReceipt receipt={receipt()} />);
    expect(screen.queryByTestId('receipt-dine-in')).not.toBeInTheDocument();
  });

  it('the token slip and the kitchen slip carry the waiter and covers', () => {
    const slip = render(
      <TokenSlip token={{ token_no: 27, table_name: null, order_number: 1047, order_type: 'DINE_IN', created_at: '2026-12-13T12:00:00.000Z', waiter_name: 'Bilal', covers: 3 }} />,
    );
    expect(screen.getByTestId('token-slip')).toHaveTextContent('TOKEN 27');
    expect(screen.getByTestId('token-slip')).toHaveTextContent('Waiter: Bilal · Covers: 3');
    slip.unmount();
    const order = createdOrder({ order_type: 'DINE_IN', token_no: null, table_name: 'T4', waiter_name: 'Ali', covers: 4 });
    render(<KitchenSlip order={order} ticket={order.tickets[0]!} />);
    expect(screen.getByTestId('slip-dine-in')).toHaveTextContent('Waiter: Ali · Covers: 4');
    expect(screen.getByTestId('kitchen-slip')).toHaveTextContent('Table T4');
  });
});

describe('Mahir 1.4: Setup → Waiters (contract 5.1, 7.1)', () => {
  const ALI_ROW: SetupRow = { id: 'w1', name: 'Ali', sort_order: 1, active: true, created_at: T1, updated_at: T1 };

  it('lists waiters; add posts the name; switch off patches active — no list reload', async () => {
    const api = stubPosApi({
      'GET /api/pos/waiters': () => posJson([ALI_ROW], { menuVersion: null }),
      'POST /api/pos/waiters': ({ body }) => posJson({ ...ALI_ROW, id: 'w2', name: (body as { name: string }).name, sort_order: 0 }, { status: 201, menuVersion: null }),
      'PATCH /api/pos/waiters/w1': () => posJson({ ...ALI_ROW, active: false }, { menuVersion: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosWaitersPage />, { route: '/pos-setup/waiters', permissions: ALL_POS });
    expect(await screen.findByTestId('place-row-w1')).toHaveTextContent('Ali');
    expect(screen.getByText('Waiters who serve dine-in tables (names only, no login).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add waiter' }));
    const dialog = screen.getByRole('dialog', { name: 'New waiter' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Bilal');
    await user.click(within(dialog).getByRole('button', { name: 'Add waiter' }));
    expect(await screen.findByTestId('place-row-w2')).toHaveTextContent('Bilal');
    expect(api.calls('POST', '/api/pos/waiters')[0]!.body).toEqual({ name: 'Bilal', sort_order: 0 });
    await user.click(screen.getByRole('button', { name: 'Switch off Ali' }));
    await waitFor(() => expect(screen.getByTestId('place-row-w1')).toHaveTextContent('Off'));
    expect(api.calls('PATCH', '/api/pos/waiters/w1')[0]!.body).toEqual({ active: false });
    expect(api.calls('GET', '/api/pos/waiters')).toHaveLength(1);
  });

  it('empty state, a duplicate name and the error / permission states', async () => {
    let fail = true;
    stubPosApi({
      'GET /api/pos/waiters': () => (fail ? posError(500, 'INTERNAL_ERROR') : posJson([], { menuVersion: null })),
      'POST /api/pos/waiters': () => posError(409, 'DUPLICATE_WAITER_NAME', { existing_id: 'w1' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosWaitersPage />, { route: '/pos-setup/waiters', permissions: ALL_POS });
    expect(await screen.findByText("Couldn't load waiters")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No waiters yet — add names to pick them on Dine-in.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add waiter' }));
    const dialog = screen.getByRole('dialog', { name: 'New waiter' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'ali');
    await user.click(within(dialog).getByRole('button', { name: 'Add waiter' }));
    expect(await within(dialog).findByText(/Is naam ka waiter pehle se hai\./)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Open the existing one' })).toBeInTheDocument();
  });

  it('needs pos.setup', () => {
    stubPosApi();
    renderWithAuth(<PosWaitersPage />, { route: '/pos-setup/waiters', permissions: ['menu.view'] });
    expect(screen.getByText("You don't have access to Waiters")).toBeInTheDocument();
  });
});
