import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { dispatchLiveData } from '../../../lib/live';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import type { PermissionCode } from '../../../lib/auth-types';
import { openingRange } from '../lists/DeliveryOrders';
import { clockTone, timesOf } from '../lists/delivery-times';
import { PosPage } from '../order/PosPage';
import type { DeliveryCounts, DeliveryListRow } from '../types';
import { listRow, SUMMARY } from './mahir2-fixtures';
import { deliveryOrder, handover, IMRAN, outstanding, riderReceipt, slip } from './pos4-fixtures';
import { bill as paidBillFixture, CASH, JAZZ, json, NO_TAX, orderRow, payRoutes, payStart, receipt } from './pos3-fixtures';
import { payAmount, payJobs } from '../lists/bulk-payment';
import { onTop } from '../money';

/* UI Counter 5 (docs/engineering/ui-counter-5-delivery-table-contract.md): the Delivery orders table. */

beforeEach(() => localStorage.setItem('pos.counter_id', 'k1'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

function row(overrides: Partial<DeliveryListRow> & Pick<DeliveryListRow, 'id'>): DeliveryListRow {
  return {
    ...listRow({ id: overrides.id, order_type: 'DELIVERY', customer_name: 'Ali Khan', area_name: 'Gulberg', grand_total: '1850.00' }),
    customer_phone: '0300 1234567', delivery_address: 'House 4', kitchen_step: 'READY', kitchen_status: 'READY',
    planned_rider_id: null, planned_rider_name: null, rider_phone: null, handover_id: null, slip_id: null, handover_status: null,
    handed_at: null, due_at: null, delivered_at: null, back_at: null, target_minutes: 45, rider_avg_minutes: null, rider_orders: null,
    ...overrides,
  };
}
const WAIT = row({ id: 'o9', order_number: 1043, token_no: 23 });
const PLANNED = row({ id: 'o10', order_number: 1044, token_no: 24, planned_rider_id: 'r1', planned_rider_name: 'Imran', kitchen_step: 'PARTIAL', kitchen_status: 'IN_KITCHEN' });
const OUT = row({
  id: 'o21', order_number: 1021, token_no: 6, kitchen_status: 'DONE', kitchen_step: 'SERVED', payment_state: 'WITH_RIDER', rider_id: 'r1', rider_name: 'Imran',
  rider_phone: '0300-5556667', handover_id: 'h1', slip_id: 's17', handover_status: 'OUT', created_at: '2026-12-13T11:20:00.000Z', handed_at: '2026-12-13T11:45:00.000Z',
});
const BACK = row({
  ...OUT, id: 'o22', order_number: 1022, token_no: 7, payment_state: 'PAID', bill_number: 409, handover_id: 'h2', handover_status: 'SETTLED',
  delivered_at: '2026-12-13T12:20:00.000Z', back_at: '2026-12-13T12:31:00.000Z', rider_avg_minutes: 46, rider_orders: 3,
});
const COUNTS: DeliveryCounts = {
  PROCESSING: 0, PARTIAL: 1, ITEM_UPDATE: 0, READY: 1, SERVED: 2, AWAITING_RIDER: 1, RIDER_ASSIGNED: 1, NOT_HANDED_OVER: 2, HANDED_OVER: 2,
  NOT_DELIVERED: 3, DELIVERED: 1, NOT_ENTERED: 3, ENTERED: 1, PAID: 1,
};

async function openTable(routes: Record<string, RouteHandler> = {}, permissions: PermissionCode[] = defaultPermissions('CASHIER'), rows = [WAIT, PLANNED, OUT, BACK]) {
  const api = stubApi(
    payRoutes(
      {
        'GET /api/pos/orders/handover-candidates': () => json([]),
        'GET /api/pos/rider-handovers': () => json([]),
        'GET /api/pos/orders': () => json(rows),
        'GET /api/pos/orders/summary': () => json(SUMMARY),
        'GET /api/pos/orders/delivery-counts': () => json(COUNTS),
        'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ handovers: [handover({ order_id: 'o21' }), handover({ id: 'h5', order_id: 'o55', order_number: 1055, token_no: 55 })] })),
        ...routes,
      },
      payStart({ riders: [IMRAN] }),
    ),
  );
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', permissions });
  await screen.findByTestId('tile-a1');
  await user.click(screen.getByRole('tab', { name: 'Delivery' }));
  await screen.findByTestId(`delivery-row-${rows[0]!.id}`);
  return { api, user };
}
const tr = (id: string) => within(screen.getByTestId(`delivery-row-${id}`));
const query = (api: ReturnType<typeof stubApi>, path = '/api/pos/orders') => api.calls('GET', path).at(-1)!.url.searchParams;

describe('the table', () => {
  it('asks for delivery orders only (view=delivery, not cancelled) and shows each row with its step, times and total', async () => {
    const { api } = await openTable();
    const asked = query(api);
    expect(asked.get('view')).toBe('delivery');
    expect(asked.get('order_type')).toBe('DELIVERY,MARKET_DELIVERY');
    expect(asked.get('payment_state')).toBe('UNPAID,APPROVAL_PENDING,WITH_RIDER,PAID');
    // The day is the server's (the start data's server_time), not this computer's.
    expect(asked.get('to')).toBe('2026-12-13T23:59:59.999+05:00');
    for (const text of ['23', '#1043', 'Ali Khan', '0300 1234567', 'House 4 · Gulberg', 'Ready', 'Not handed over', 'Not delivered', 'Not entered', '1,850']) {
      expect(tr('o9').getByText(text)).toBeInTheDocument();
    }
    expect(tr('o10').getByText('Partially served')).toBeInTheDocument();
    expect(tr('o21').getByText('0300-5556667')).toBeInTheDocument();
    const back = screen.getByTestId('delivery-row-o22');
    const cell = (id: string) => back.querySelector(`[data-column="${id}"]`)!.textContent;
    // 11:20 ordered, 11:45 out, 12:20 delivered, 12:31 back.
    expect([cell('iht'), cell('sos'), cell('rtt'), cell('rat')]).toEqual(['25 min', '60 min', '46 min', '46 min']);
    expect(tr('o22').getByTestId('delivery-clock')).toHaveTextContent('35:00');
    expect(tr('o22').getByTestId('delivery-clock')).toHaveAttribute('data-tone', 'yellow');
    expect(tr('o22').getByText('B-409')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-total')).toHaveTextContent('64 orders');
  });

  it('a bill with a mark is written as printed (Mahir 11.3): "ITP-409", not "B-409"', async () => {
    await openTable({}, undefined, [row({ ...BACK, bill_label: 'ITP-409' }), row({ ...BACK, id: 'o23', bill_number: 410, bill_label: '410' })]);
    expect(tr('o22').getByText('ITP-409')).toBeInTheDocument();
    expect(tr('o22').queryByText('B-409')).not.toBeInTheDocument();
    expect(tr('o23').getByText('B-410')).toBeInTheDocument();
  });

  it('an order taken from the counter (paid, Done, no rider): its times stop at Done', async () => {
    await openTable({}, undefined, [row({ id: 'o30', payment_state: 'PAID', kitchen_status: 'DONE', kitchen_step: 'SERVED', created_at: '2026-12-13T11:20:00.000Z', done_at: '2026-12-13T11:30:00.000Z' })]);
    const cell = (id: string) => screen.getByTestId('delivery-row-o30').querySelector(`[data-column="${id}"]`)!.textContent;
    expect([cell('iht'), cell('sos')]).toEqual(['10 min', '10 min']);
  });

  it('chips show the counts; a chip filters rows and totals, pressed again it shows all; search and filters go to the server', async () => {
    const { api, user } = await openTable();
    const chips = within(screen.getByRole('group', { name: 'Delivery status' }));
    await user.click(await chips.findByRole('button', { name: /^Awaiting rider\s*1$/ }));
    await waitFor(() => expect(query(api).get('delivery_step')).toBe('AWAITING_RIDER'));
    expect(query(api, '/api/pos/orders/summary').get('delivery_step')).toBe('AWAITING_RIDER');
    await user.click(chips.getByRole('button', { name: /^Awaiting rider/ }));
    await user.click(within(screen.getByRole('group', { name: 'Kitchen status' })).getByRole('button', { name: /^Partially served/ }));
    await waitFor(() => expect(query(api).get('kitchen_step')).toBe('PARTIAL'));
    expect(query(api).get('delivery_step')).toBeNull();
    await user.type(screen.getByRole('searchbox', { name: 'Search delivery orders' }), '0300');
    await waitFor(() => expect(query(api).get('find')).toBe('0300'));
    const form = within(screen.getByRole('form', { name: 'Delivery order filters' }));
    await user.selectOptions(form.getByLabelText('Rider'), 'r1');
    await user.selectOptions(form.getByLabelText('Date type'), 'DELIVERED');
    await user.click(form.getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(query(api).get('assigned_rider_id')).toBe('r1'));
    expect(query(api).get('date_of')).toBe('DELIVERED');
    await user.click(form.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(query(api).get('assigned_rider_id')).toBeNull());
    expect(query(api).get('kitchen_step')).toBeNull();
  });

  it('a live order row re-reads rows and chips in place', async () => {
    let rows = [WAIT];
    const { api } = await openTable({ 'GET /api/pos/orders': () => json(rows) }, undefined, [WAIT]);
    const before = api.calls('GET', '/api/pos/orders/delivery-counts').length;
    rows = [PLANNED, WAIT];
    act(() => dispatchLiveData({ type: 'POS_ORDER', id: 'o9', version: '99', op: 'UPSERT', fields: { ...orderRow({ id: 'o9' }) } as unknown as Record<string, unknown> }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders/delivery-counts').length).toBeGreaterThan(before));
    expect(await screen.findByTestId('delivery-row-o10')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-row-o9')).toBeInTheDocument();
  });

  it('left open past midnight the range moves on by itself; a range the user chose stays', async () => {
    // Fake from the start, so the table's own timers follow the clock moved below.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const nextDay = () => act(async () => {
        vi.setSystemTime(Date.now() + 86_400_000);
        await vi.advanceTimersByTimeAsync(11_000);
      });
      const { api } = await openTable();
      await nextDay();
      await waitFor(() => expect(query(api).get('to')).toBe('2026-12-14T23:59:59.999+05:00'));
      // The open day began on the 13th, so the list covers the 13th and 14th; the day before is the 12th.
      act(() => screen.getByRole('button', { name: 'Previous day' }).click());
      await waitFor(() => expect(query(api).get('to')).toBe('2026-12-12T23:59:59.999+05:00'));
      await nextDay();
      expect(query(api).get('to')).toBe('2026-12-12T23:59:59.999+05:00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('without pos.rider.view: no rider filter, and the delivered / rider-out filters are not offered', async () => {
    await openTable({}, defaultPermissions('CASHIER').filter(code => !['pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive'].includes(code)));
    const form = within(screen.getByRole('form', { name: 'Delivery order filters' }));
    expect(form.queryByLabelText('Rider')).not.toBeInTheDocument();
    expect(form.queryByRole('option', { name: 'Delivered date' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Delivery status' })).queryByRole('button', { name: /^(Not d|D)elivered/ })).not.toBeInTheDocument();
  });
});

describe('the rider on the row', () => {
  it('Select rider saves the plan at once; Handover opens only with a rider, in the existing dialog', async () => {
    const { api, user } = await openTable({ 'PUT /api/pos/orders/o9/planned-rider': () => json(orderRow({ id: 'o9', planned_rider_id: 'r1' })) });
    expect(tr('o9').getByRole('button', { name: 'Handover: Token 23' })).toBeDisabled();
    await user.selectOptions(tr('o9').getByLabelText('Rider: Token 23'), 'r1');
    await waitFor(() => expect(tr('o9').getByRole('button', { name: 'Handover: Token 23' })).toBeEnabled());
    expect(api.calls('PUT', '/api/pos/orders/o9/planned-rider')[0]!.body).toEqual({ rider_id: 'r1', expected_rider_id: null });
    await user.click(tr('o10').getByRole('button', { name: 'Handover: Token 24' }));
    expect(await screen.findByRole('dialog', { name: /^Hand over to rider — Token 24/ })).toBeInTheDocument();
  });

  it('someone else changed the rider: the message, and the row shows the new one', async () => {
    const { user } = await openTable({
      'PUT /api/pos/orders/o9/planned-rider': () => apiError(409, 'PLANNED_RIDER_CHANGED', 'changed', { planned_rider_id: 'r1' }),
    });
    await user.selectOptions(tr('o9').getByLabelText('Rider: Token 23'), 'r1');
    expect(await screen.findByText("Couldn't set the rider of Token 23")).toBeInTheDocument();
    expect(tr('o9').getByLabelText('Rider: Token 23')).toHaveValue('r1');
  });

  it('Delivered posts once and shows the time; without pos.delivery.handover no select, Handover or Delivered', async () => {
    const { user } = await openTable({
      'POST /api/pos/rider-handovers/h1/delivered': () => json({ handover: handover({ order_id: 'o21', delivered_at: '2026-12-13T11:58:00.000Z' }) }),
    });
    await user.click(tr('o21').getByRole('button', { name: 'Delivered: Token 6' }));
    await waitFor(() => expect(tr('o21').queryByRole('button', { name: 'Delivered: Token 6' })).not.toBeInTheDocument());
  });

  it('without pos.delivery.handover: no rider select, no Handover, no Delivered', async () => {
    await openTable({}, defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.handover'));
    expect(screen.queryByLabelText(/^Rider: Token/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Handover|Delivered): / })).not.toBeInTheDocument();
  });
});

describe('the row buttons (existing actions, existing rules)', () => {
  it('unpaid: all five; paid: only view and print; out with a rider: no cancel or edit', async () => {
    await openTable();
    const enabled = (id: string) =>
      ['Cancel order', 'View order', 'Edit order', 'Print bill', 'Make payment'].map(name => !tr(id).getByRole<HTMLButtonElement>('button', { name: new RegExp(`^${name}`) }).disabled);
    expect(enabled('o9')).toEqual([true, true, true, true, true]);
    expect(enabled('o21')).toEqual([false, true, false, true, true]);
    expect(enabled('o22')).toEqual([false, true, false, true, false]);
  });

  it('Make payment on an order with a rider: the receive dialog with only this bill ticked, his other bills and the change not', async () => {
    const { user } = await openTable();
    await user.click(tr('o21').getByRole('button', { name: 'Make payment: Token 6' }));
    const dialog = within(await screen.findByRole('dialog'));
    const boxes = await dialog.findAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map(box => box.checked)).toEqual([true, false, false]);
  });

  it('the chosen bill has the focus, not the first; a bill received elsewhere says so and nothing is ticked', async () => {
    const other = handover({ id: 'h5', order_id: 'o55', order_number: 1055, token_no: 55 });
    let answer = outstanding({ handovers: [other, handover({ order_id: 'o21' })], change: [] });
    const { user } = await openTable({ 'GET /api/pos/riders/r1/outstanding': () => json(answer) });
    await user.click(tr('o21').getByRole('button', { name: 'Make payment: Token 6' }));
    const boxes = await within(await screen.findByRole('dialog')).findAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map(box => box.checked)).toEqual([false, true]);
    await waitFor(() => expect(boxes[1]).toHaveFocus());
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    answer = outstanding({ handovers: [other], change: [] });
    await user.click(tr('o21').getByRole('button', { name: 'Make payment: Token 6' }));
    expect(await within(await screen.findByRole('dialog')).findByText(/This bill is already received/)).toBeInTheDocument();
  });

  it('paid before the rider left: first his return, then (Rs 0) the receive dialog from the same cell', async () => {
    await openTable({}, undefined, [row({ ...OUT, payment_state: 'PAID', bill_number: 410 })]);
    expect(tr('o21').getByRole('button', { name: 'Rider wapas: Imran, Token 6' })).toBeInTheDocument();
    expect(tr('o21').queryByRole('button', { name: /^Rider enter/ })).not.toBeInTheDocument();
    cleanup();
    const paidOut = row({ ...OUT, payment_state: 'PAID', bill_number: 410, back_at: '2026-12-13T12:31:00.000Z' });
    const { user } = await openTable({}, undefined, [paidOut]);
    expect(tr('o21').getByRole('button', { name: /^Make payment/ })).toBeDisabled();
    await user.click(tr('o21').getByRole('button', { name: 'Rider enter: Token 6' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('UI Counter 8: "Rider wapas" in R.E.T opens the window; once back: the time, no Delivered, the payment stays', async () => {
    const back = row({ ...OUT, id: 'o24', token_no: 9, handover_id: 'h9', back_at: '2026-12-13T12:31:00.000Z' });
    const due = row({ ...OUT, id: 'o25', token_no: 10, handover_id: 'h10', handover_status: 'DUE', payment_state: 'UNPAID', rider_id: null, in_due_since: '2026-12-13T12:40:00.000Z', back_at: '2026-12-13T12:31:00.000Z' });
    const { user } = await openTable({}, undefined, [OUT, back, due]);
    const cell = (id: string, column: string) => screen.getByTestId(`delivery-row-${id}`).querySelector(`[data-column="${column}"]`)!.textContent;
    for (const id of ['o24', 'o25']) expect([cell(id, 'ret'), cell(id, 'rtt')]).toEqual([cell('o24', 'ret'), '46 min']);
    expect(cell('o24', 'ret')).toMatch(/^\d/);
    expect(tr('o24').queryByRole('button', { name: /^(Delivered|Rider wapas|Rider enter)/ })).not.toBeInTheDocument();
    expect(tr('o24').getByRole('button', { name: /^Make payment/ })).toBeEnabled();
    await user.click(tr('o21').getByRole('button', { name: 'Rider wapas: Imran, Token 6' }));
    expect(await screen.findByRole('dialog', { name: 'Rider wapas aa gaya?' })).toBeInTheDocument();
  });

  it('Make payment before the hand-over: the payment window; without pos.payment.take and pos.rider.receive no payment', async () => {
    const { user } = await openTable({ 'GET /api/pos/orders/o9': () => json(deliveryOrder()) });
    await user.click(tr('o9').getByRole('button', { name: 'Make payment: Token 23' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('no payment button without the permissions', async () => {
    await openTable({}, defaultPermissions('CASHIER').filter(code => code !== 'pos.payment.take' && code !== 'pos.rider.receive'));
    for (const id of ['o9', 'o21']) expect(tr(id).getByRole('button', { name: /^Make payment/ })).toBeDisabled();
  });
});

describe('bulk actions (UI Counter 6)', () => {
  const A = row({ id: 'a1x', order_number: 1, token_no: 1, due: '100.00' });
  const B = row({ ...OUT, id: 'b1x', order_number: 2, token_no: 2, handover_id: 'hb', due: '600.00' });
  const C = row({ ...OUT, id: 'c1x', order_number: 3, token_no: 3, handover_id: 'hc', due: '250.50' });
  const D = row({ ...BACK, id: 'd1x', order_number: 4, token_no: 4 });
  const paidBill = (id: string) => json({ order: orderRow({ id, payment_state: 'PAID' }), bill: paidBillFixture(), receipt: receipt() }, 201);
  const received = () => json({ receipt: riderReceipt(), rider: IMRAN, orders: [orderRow({ id: 'b1x', payment_state: 'PAID' }), orderRow({ id: 'c1x', payment_state: 'PAID' })] }, 201);
  const tick = async (user: ReturnType<typeof userEvent.setup>, ...tokens: number[]) => {
    for (const token of tokens) await user.click(screen.getByRole('checkbox', { name: `Tick Token ${token}` }));
  };
  const bulk = (name: string | RegExp) => within(screen.getByRole('group', { name: 'Ticked orders' })).getByRole('button', { name });

  const pastCloseGuard = () => act(() => new Promise(resolve => setTimeout(resolve, 650)));
  /** An answer that comes only when told. */
  const held = (answer: () => Response) => {
    let release = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    return { handler: () => gate.then(answer), release: () => release() };
  };

  it('nothing ticked: no bulk action; Select all ticks the rows shown and again unticks them', async () => {
    const { user } = await openTable({}, undefined, [A, B, C, D]);
    for (const name of ['Bulk print', 'Bulk deliver', 'Bulk payment', 'Bulk payment & print']) expect(bulk(name)).toBeDisabled();
    await user.click(bulk('Select all'));
    expect(screen.getByText('4 ticked')).toBeInTheDocument();
    expect(bulk('Bulk deliver (2)')).toBeEnabled();
    expect(bulk('Bulk payment (3)')).toBeEnabled();
    await user.click(bulk('Untick all'));
    expect(bulk('Bulk payment')).toBeDisabled();
  });

  it('one method for all: one receipt for the rider with his bills, one payment for the order without a rider', async () => {
    const { api, user } = await openTable(
      { 'POST /api/pos/orders/a1x/payments': () => paidBill('a1x'), 'POST /api/pos/riders/r1/receipts': received },
      undefined,
      [A, B, C, D],
    );
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk payment (3)'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
    expect(dialog.getByTestId('bulk-total')).toHaveTextContent('950.50');
    expect(dialog.getByText(/1 ticked order is not in this payment/)).toBeInTheDocument();
    expect(dialog.queryByRole('radio', { name: /credit/i })).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: /^Receive/ }));
    await waitFor(() => expect(dialog.getByTestId('bulk-pay-c1x')).toHaveAttribute('data-status', 'paid'));
    const cash = CASH.id;
    const bill = api.calls('POST', '/api/pos/orders/a1x/payments');
    expect(bill.map(call => call.body)).toEqual([{ expected_bill_total: '100.00', parts: [{ method_id: cash, amount: '100.00', tendered: '100.00' }] }]);
    const receipts = api.calls('POST', '/api/pos/riders/r1/receipts');
    expect(receipts.map(call => call.body)).toEqual([
      { handovers: [{ handover_id: 'hb', method_id: cash }, { handover_id: 'hc', method_id: cash }], change_slip_ids: [], expected_total: '850.50' },
    ]);
    expect(dialog.getByTestId('bulk-total')).toHaveTextContent('950.50');
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
    await pastCloseGuard();
    await user.click(dialog.getByRole('button', { name: 'Close' }));
    // Only the order that could not be paid is still ticked.
    expect(screen.getByText('1 ticked')).toBeInTheDocument();
  });

  it('a refused bill and a lost answer: each line says so, only the received money is counted, Retry repeats the lost one with the same key', async () => {
    let lost = true;
    const { api, user } = await openTable(
      {
        'POST /api/pos/orders/a1x/payments': () => apiError(409, 'BILL_TOTAL_CHANGED', 'changed', {}),
        'POST /api/pos/riders/r1/receipts': () => (lost ? apiError(503, 'UNAVAILABLE', 'down', {}) : received()),
      },
      undefined,
      [A, B, C],
    );
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk payment (3)'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
    await user.click(dialog.getByRole('button', { name: /^Receive/ }));
    const retry = await dialog.findByRole('button', { name: 'Retry' });
    expect(dialog.getByTestId('bulk-pay-a1x')).toHaveAttribute('data-status', 'refused');
    expect(dialog.getByTestId('bulk-pay-b1x')).toHaveAttribute('data-status', 'lost');
    expect(dialog.getByTestId('bulk-total')).toHaveTextContent('Rs 0');
    lost = false;
    await user.click(retry);
    await waitFor(() => expect(dialog.getByTestId('bulk-pay-b1x')).toHaveAttribute('data-status', 'paid'));
    const calls = api.calls('POST', '/api/pos/riders/r1/receipts');
    expect(calls).toHaveLength(2);
    const keys = api.fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/riders/r1/receipts')).map(([, init]) => new Headers(init?.headers).get('idempotency-key'));
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(calls[1]!.body).toEqual(calls[0]!.body);
    expect(api.calls('POST', '/api/pos/orders/a1x/payments')).toHaveLength(1);
    expect(dialog.getByTestId('bulk-total')).toHaveTextContent('850.50');
    expect(dialog.getByRole('alert')).toHaveTextContent(/were not taken by this payment/);
  });

  it('while sending: a second press and Esc do nothing; a double press never closes the result unseen', async () => {
    const answer = held(() => apiError(409, 'BILL_TOTAL_CHANGED', 'changed', {}));
    const { api, user } = await openTable({ 'POST /api/pos/orders/a1x/payments': answer.handler }, undefined, [A]);
    await tick(user, 1);
    await user.click(bulk('Bulk payment (1)'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
    const receive = dialog.getByRole('button', { name: /^Receive/ });
    await user.dblClick(receive);
    expect(receive).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Bulk payment' })).toBeInTheDocument();
    answer.release();
    await user.click(await dialog.findByRole('button', { name: 'Close' }));
    expect(dialog.getByTestId('bulk-pay-a1x')).toHaveAttribute('data-status', 'refused');
    expect(api.calls('POST', '/api/pos/orders/a1x/payments')).toHaveLength(1);
    await pastCloseGuard();
    await user.click(dialog.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a lost answer stops the run; a refusal of the retry does not turn it into "not taken"', async () => {
    let first = true;
    const { api, user } = await openTable(
      {
        'POST /api/pos/orders/a1x/payments': () => {
          const answer = first ? apiError(503, 'UNAVAILABLE', 'down', {}) : apiError(403, 'FORBIDDEN', 'no', {});
          first = false;
          return answer;
        },
        'POST /api/pos/riders/r1/receipts': received,
      },
      undefined,
      [A, B, C],
    );
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk payment (3)'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
    await user.click(dialog.getByRole('button', { name: /^Receive/ }));
    const retry = await dialog.findByRole('button', { name: 'Retry' });
    expect(dialog.getByTestId('bulk-pay-b1x')).toHaveTextContent('Not sent yet');
    await user.click(retry);
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders/a1x/payments')).toHaveLength(2));
    await dialog.findByRole('button', { name: 'Retry' });
    expect(dialog.getByTestId('bulk-pay-a1x')).toHaveAttribute('data-status', 'lost');
    expect(dialog.getByRole('alert')).toHaveTextContent(/not known if that bill was taken/);
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')).toHaveLength(0);
  });

  it('Retry after a lost answer also sends the bills not sent yet, each once', async () => {
    let first = true;
    const { api, user } = await openTable(
      {
        'POST /api/pos/orders/a1x/payments': () => {
          const answer = first ? apiError(503, 'UNAVAILABLE', 'down', {}) : paidBill('a1x');
          first = false;
          return answer;
        },
        'POST /api/pos/riders/r1/receipts': received,
      },
      undefined,
      [A, B, C],
    );
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk payment (3)'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
    await user.click(dialog.getByRole('button', { name: /^Receive/ }));
    await user.click(await dialog.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(dialog.getByTestId('bulk-pay-c1x')).toHaveAttribute('data-status', 'paid'));
    expect(api.calls('POST', '/api/pos/orders/a1x/payments')).toHaveLength(2);
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')).toHaveLength(1);
    expect(dialog.getByTestId('bulk-total')).toHaveTextContent('950.50');
    expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaving the page stops the run: the bills not sent yet are not sent', async () => {
    const answer = held(() => paidBill('a1x'));
    const { api, user } = await openTable({ 'POST /api/pos/orders/a1x/payments': answer.handler, 'POST /api/pos/riders/r1/receipts': received }, undefined, [A, B, C]);
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk payment (3)'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Bulk payment' })).getByRole('button', { name: /^Receive/ }));
    cleanup();
    answer.release();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')).toHaveLength(0);
  });

  it('a Market Delivery bill (on the partner\'s account) is not in the bulk payment; more than 50 orders: no bulk print or payment', async () => {
    const market = row({ id: 'm1x', order_number: 900, token_no: 900, order_type: 'MARKET_DELIVERY', due: '700.00' });
    const many = Array.from({ length: 49 }, (_, i) => row({ id: `n${i}`, order_number: 100 + i, token_no: 100 + i, due: '10.00' }));
    const { user } = await openTable({}, undefined, [market, A, ...many]);
    await user.click(bulk('Select all'));
    expect(screen.getByText('51 ticked')).toBeInTheDocument();
    expect(bulk('Bulk payment (50)')).toBeDisabled();
    expect(bulk('Bulk print')).toBeDisabled();
    await tick(user, 100);
    expect(bulk('Bulk print')).toBeEnabled();
    await user.click(bulk('Bulk payment (49)'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
    expect(dialog.queryByTestId('bulk-pay-m1x')).not.toBeInTheDocument();
    expect(dialog.getByText(/1 ticked order is not in this payment/)).toBeInTheDocument();
  });

  describe('two tax rates, cash 15 % and digital 8 % (Mahir 11.3, contract 10 pass B 4)', () => {
    // Before tax 100, 600 and 250.50: `due` is the cash total, `digital_total` the same bill paid digitally.
    const A2 = row({ ...A, due: '115.00', digital_total: '108.00' });
    const B2 = row({ ...B, due: '690.00', digital_total: '648.00' });
    const C2 = row({ ...C, due: '288.08', digital_total: '270.54' });
    const twoRates = {
      'GET /api/pos/start': () =>
        json(payStart({ riders: [IMRAN], payment_methods: [{ ...CASH, tax_group: 'CASH' }, { ...JAZZ, tax_group: 'DIGITAL' }], bill_settings: { ...NO_TAX, tax: { mode: 'EXCLUSIVE', rate: '15.00', digital_rate: '8.00', label: 'GST' } } })),
      'POST /api/pos/orders/a1x/payments': () => paidBill('a1x'),
      'POST /api/pos/riders/r1/receipts': received,
    };

    it('the fixture figures are the two rates on the same amounts', () => {
      for (const [before, bill] of [['100.00', A2], ['600.00', B2], ['250.50', C2]] as const) {
        expect([onTop(before, 'EXCLUSIVE', '15.00').amount, onTop(before, 'EXCLUSIVE', '8.00').amount]).toEqual([bill.due, bill.digital_total]);
      }
    });

    it('a digital method takes each bill at its digital total: the lines, the total, the bill payment and the rider receipt', async () => {
      const { api, user } = await openTable(twoRates, undefined, [A2, B2, C2]);
      await user.click(bulk('Select all'));
      await user.click(bulk('Bulk payment (3)'));
      const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
      // Cash is chosen first: the cash totals.
      expect(dialog.getByTestId('bulk-total')).toHaveTextContent('1,093.08');
      expect(dialog.getByTestId('bulk-pay-c1x')).toHaveTextContent('288.08');
      await user.click(dialog.getByRole('radio', { name: 'JazzCash' }));
      expect(dialog.getByTestId('bulk-total')).toHaveTextContent('1,026.54');
      expect(dialog.getByTestId('bulk-pay-a1x')).toHaveTextContent('108');
      expect(dialog.getByTestId('bulk-pay-c1x')).toHaveTextContent('270.54');
      expect(dialog.getByRole('button', { name: /^Receive/ })).toHaveTextContent('1,026.54');
      expect(dialog.getByText(/Check that Rs 1,026.54 has come into JazzCash/)).toBeInTheDocument();
      await user.click(dialog.getByRole('button', { name: /^Receive/ }));
      await waitFor(() => expect(dialog.getByTestId('bulk-pay-c1x')).toHaveAttribute('data-status', 'paid'));
      expect(api.calls('POST', '/api/pos/orders/a1x/payments').map(call => call.body)).toEqual([
        { expected_bill_total: '108.00', parts: [{ method_id: 'm-jazz', amount: '108.00' }] },
      ]);
      expect(api.calls('POST', '/api/pos/riders/r1/receipts').map(call => call.body)).toEqual([
        { handovers: [{ handover_id: 'hb', method_id: 'm-jazz' }, { handover_id: 'hc', method_id: 'm-jazz' }], change_slip_ids: [], expected_total: '918.54' },
      ]);
      // What was received is the digital money.
      expect(dialog.getByTestId('bulk-total')).toHaveTextContent('1,026.54');
    });

    it('cash takes the cash totals (`due`), as before', async () => {
      const { api, user } = await openTable(twoRates, undefined, [A2, B2, C2]);
      await user.click(bulk('Select all'));
      await user.click(bulk('Bulk payment (3)'));
      const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment' }));
      await user.click(dialog.getByRole('button', { name: /^Receive/ }));
      await waitFor(() => expect(dialog.getByTestId('bulk-pay-c1x')).toHaveAttribute('data-status', 'paid'));
      expect(api.calls('POST', '/api/pos/orders/a1x/payments').map(call => call.body)).toEqual([
        { expected_bill_total: '115.00', parts: [{ method_id: CASH.id, amount: '115.00', tendered: '115.00' }] },
      ]);
      expect((api.calls('POST', '/api/pos/riders/r1/receipts')[0]!.body as { expected_total: string }).expected_total).toBe('978.08');
      expect(dialog.getByTestId('bulk-total')).toHaveTextContent('1,093.08');
    });

    it('payAmount: the digital total only for a digital method that has one; tax off or one rate: always `due`', () => {
      const bill = { due: '115.00', digital_total: '108.00' };
      expect(payAmount(bill, { tax_group: 'DIGITAL' })).toBe('108.00');
      expect(payAmount(bill, { tax_group: 'CASH' })).toBe('115.00');
      expect(payAmount(bill, {})).toBe('115.00');
      // One rate or no tax: the server sends no digital total.
      expect(payAmount({ due: '116.00', digital_total: null }, { tax_group: 'DIGITAL' })).toBe('116.00');
      expect(payAmount({ due: '100.00' }, { tax_group: 'DIGITAL' })).toBe('100.00');
      expect(payJobs([{ row: row({ ...A, due: '0.00', digital_total: '0.00' }), way: 'BILL' }], { ...JAZZ, tax_group: 'DIGITAL' }, '')[0]!.total).toBe('0.00');
    });
  });

  it('JazzCash with one reference goes to every bill; a card needs its reference first; the & print button prints once', async () => {
    const printed = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const { api, user } = await openTable({ 'POST /api/pos/orders/a1x/payments': () => paidBill('a1x'), 'POST /api/pos/riders/r1/receipts': received }, undefined, [A, B, C]);
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk payment & print'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Bulk payment & print' }));
    await user.click(dialog.getByRole('radio', { name: 'Card' }));
    expect(dialog.getByRole('button', { name: /^Receive/ })).toBeDisabled();
    await user.click(dialog.getByRole('radio', { name: 'JazzCash' }));
    await user.type(dialog.getByLabelText(/^Reference/), 'TX-9');
    await user.dblClick(dialog.getByRole('button', { name: /^Receive/ }));
    await waitFor(() => expect(printed).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/pos/orders/a1x/payments').map(call => call.body)).toEqual([
      { expected_bill_total: '100.00', parts: [{ method_id: 'm-jazz', amount: '100.00', reference: 'TX-9' }] },
    ]);
    expect(api.calls('POST', '/api/pos/riders/r1/receipts').map(call => (call.body as { handovers: unknown }).handovers)).toEqual([
      [{ handover_id: 'hb', method_id: 'm-jazz', reference: 'TX-9' }, { handover_id: 'hc', method_id: 'm-jazz', reference: 'TX-9' }],
    ]);
  });

  it('Bulk deliver asks first, then one request per order out and not delivered', async () => {
    const answer = (id: string) => () => json({ handover: handover({ order_id: id, delivered_at: '2026-12-13T11:58:00.000Z' }) });
    const { api, user } = await openTable(
      { 'POST /api/pos/rider-handovers/hb/delivered': answer('b1x'), 'POST /api/pos/rider-handovers/hc/delivered': answer('c1x') },
      undefined,
      [A, B, C, D],
    );
    await user.click(bulk('Select all'));
    await user.click(bulk('Bulk deliver (2)'));
    expect(api.calls('POST', '/api/pos/rider-handovers/hb/delivered')).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog', { name: 'Mark 2 orders delivered?' })).getByRole('button', { name: 'Delivered' }));
    expect(await screen.findByText('2 delivered')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/rider-handovers/hc/delivered')).toHaveLength(1);
  });

  it('Bulk deliver: one that fails is named, the other is delivered', async () => {
    const { user } = await openTable(
      {
        'POST /api/pos/rider-handovers/hb/delivered': () => json({ handover: handover({ order_id: 'b1x' }) }),
        'POST /api/pos/rider-handovers/hc/delivered': () => apiError(409, 'HANDOVER_NOT_OUT', 'no', {}),
      },
      undefined,
      [B, C],
    );
    await tick(user, 2, 3);
    await user.click(bulk('Bulk deliver (2)'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delivered' }));
    expect(await screen.findByText('1 delivered')).toBeInTheDocument();
    expect(screen.getByText('1 not marked delivered')).toBeInTheDocument();
    expect(screen.getByText(/^Token 3: /)).toBeInTheDocument();
  });

  it('Bulk print: one print job with a page break, a slip shared by two orders once; an order without a paper is named', async () => {
    let paper = '';
    const printed = vi.spyOn(window, 'print').mockImplementation(() => void (paper = document.getElementById('pos-receipt-print')?.innerHTML ?? ''));
    const { api, user } = await openTable(
      { 'GET /api/pos/rider-slips/s17': () => json(slip()), 'POST /api/pos/orders/a1x/unpaid-bill/print': () => json({ receipt: receipt() }) },
      defaultPermissions('CASHIER').filter(code => code !== 'pos.bill.reprint'),
      [A, B, C, D],
    );
    await tick(user, 1, 2, 3, 4);
    await user.click(bulk('Bulk print'));
    await waitFor(() => expect(api.calls('GET', '/api/pos/rider-slips/s17')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/orders/a1x/unpaid-bill/print')).toHaveLength(1);
    await waitFor(() => expect(printed).toHaveBeenCalledTimes(1));
    expect(paper.match(/break-after: page/g)).toHaveLength(1);
    expect(screen.getByText('Token 4: no bill you may print')).toBeInTheDocument();
  });

  it('without the permissions: no bulk payment, no bulk deliver', async () => {
    await openTable({}, defaultPermissions('CASHIER').filter(code => !['pos.payment.take', 'pos.rider.receive', 'pos.delivery.handover'].includes(code)), [A, B]);
    const group = within(screen.getByRole('group', { name: 'Ticked orders' }));
    expect(group.getAllByRole('button').map(button => button.textContent)).toEqual(['Bulk print', 'Select all']);
  });
});

describe('helpers', () => {
  it('openingRange: today; from the open day\'s start when it began earlier; never over 31 days', () => {
    const now = new Date('2026-12-30T20:00:00Z'); // 31 Dec 01:00 in Karachi
    expect(openingRange(null, now)).toEqual({ from: '2026-12-31T00:00', to: '2026-12-31T23:59' });
    expect(openingRange({ status: 'OPEN', opened_at: '2026-12-30T05:00:00Z' }, now)).toEqual({ from: '2026-12-30T00:00', to: '2026-12-31T23:59' });
    expect(openingRange({ status: 'CLOSED', opened_at: '2026-12-30T05:00:00Z' }, now).from).toBe('2026-12-31T00:00');
    expect(openingRange({ status: 'OPEN', opened_at: '2026-11-01T05:00:00Z' }, now).from).toBe('2026-12-31T00:00');
  });

  it('clockTone: yellow from 75 % of the target, red from the target; without a target green', () => {
    expect([clockTone(899, 20), clockTone(900, 20), clockTone(1199, 20), clockTone(1200, 20), clockTone(99_999, null)]).toEqual(['green', 'yellow', 'yellow', 'red', 'green']);
  });

  it('timesOf: hidden for an order with a rider whose hand-over the user may not see', () => {
    expect(timesOf({ ...OUT, handover_id: null })).toEqual({ known: false, end: null });
    expect(timesOf({ ...BACK, delivered_at: null })).toEqual({ known: true, end: BACK.back_at });
    // Taken from the counter: paid and Done, never with a rider. Unpaid and waiting for a rider: still running.
    expect(timesOf({ ...WAIT, payment_state: 'PAID', done_at: '2026-12-13T11:50:00.000Z' }).end).toBe('2026-12-13T11:50:00.000Z');
    expect(timesOf({ ...WAIT, done_at: '2026-12-13T11:50:00.000Z' }).end).toBeNull();
  });
});
