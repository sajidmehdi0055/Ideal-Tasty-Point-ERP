import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import type { PermissionCode } from '../../../lib/auth-types';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { stillOpen } from '../lists/card-parts';
import { DueDialog, type DueTarget } from '../lists/DueDialog';
import { DueOrders, howLong } from '../lists/DueOrders';
import { timesOf } from '../lists/delivery-times';
import { dueOffered } from '../lists/order-actions';
import { riderCanTake } from '../order-types';
import { CloseDayDialog } from '../order/DayDialogs';
import { OrderDetail } from '../order/OrderDetail';
import { PosPage } from '../order/PosPage';
import { receivedElsewhere } from '../riders/ReceiveDialog';
import type { DeliveryListRow, DueOpenOrder } from '../types';
import { listRow, SUMMARY } from './mahir2-fixtures';
import { deliveryOrder, IMRAN } from './pos4-fixtures';
import { json, orderRow, payRoutes, payStart } from './pos3-fixtures';

/* UI Counter 7 (docs/engineering/ui-counter-7-due-order-contract.md): the "Due" button, its window and the Orders tab. */

beforeEach(() => localStorage.setItem('pos.counter_id', 'k1'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
const CASHIER: PermissionCode[] = defaultPermissions('CASHIER');
const TARGET: DueTarget = { id: 'o1', order_number: 120, order_type: 'TAKEAWAY', token_no: 20, table_name: null, customer_name: null, payment_state: 'UNPAID', grand_total: '3249.00' };
const DUE = '/api/pos/orders/o1/due';

describe('the Due window', () => {
  it('without a name on the order: the name is needed, the phone is not; the row goes back', async () => {
    const saved = orderRow({ id: 'o1', customer_name: 'Farhan Ali', in_due_since: '2026-12-31T13:47:00.000Z' });
    const api = stubApi({ [`POST ${DUE}`]: () => json({ order: saved }) });
    const onSaved = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(<DueDialog order={TARGET} onSaved={onSaved} onClose={() => {}} />, { role: 'CASHIER' });
    const dialog = within(screen.getByRole('dialog', { name: 'Due order' }));
    expect(dialog.getByText('Rs 3,249')).toBeInTheDocument();
    const save = dialog.getByRole('button', { name: 'Due mein daalein' });
    expect(save).toBeDisabled();
    await user.type(dialog.getByLabelText(/Customer ka naam/), '   ');
    expect(save).toBeDisabled();
    await user.type(dialog.getByLabelText(/Customer ka naam/), 'Farhan Ali ');
    await user.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(api.calls('POST', DUE).map(call => call.body)).toEqual([{ customer_name: 'Farhan Ali' }]);
  });

  it('with a name and a rider: nothing to type, the rider is named; a refusal stays in the window', async () => {
    const api = stubApi({ [`POST ${DUE}`]: () => apiError(409, 'ORDER_ALREADY_PAID') });
    const onSaved = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(<DueDialog order={{ ...TARGET, customer_name: 'Pak Traders', customer_phone: '0302 0001096', payment_state: 'WITH_RIDER' }} riderName="Imran" onSaved={onSaved} onClose={() => {}} />, { role: 'CASHIER' });
    expect(screen.getByTestId('due-customer')).toHaveTextContent('Pak Traders · 0302 0001096');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByText(/rider Imran ke paas hai/)).toHaveTextContent('Rs 3,249 us ke zimme se utar jayenge');
    await user.click(screen.getByRole('button', { name: 'Due mein daalein' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(api.calls('POST', DUE)[0]!.body).toEqual({});
  });
});

describe('who gets the button and what a Due order still allows', () => {
  const row = { payment_state: 'UNPAID' as const, pending_approval: null, order_type: 'DELIVERY' as const, in_due_since: null };
  it('unpaid or with a rider; not without the right, waiting, paid, Market Delivery or already Due', () => {
    expect(dueOffered(row, true)).toBe(true);
    expect(dueOffered({ ...row, payment_state: 'WITH_RIDER' }, true)).toBe(true);
    expect(dueOffered(row, false)).toBe(false);
    for (const change of [{ payment_state: 'PAID' as const }, { payment_state: 'APPROVAL_PENDING' as const }, { payment_state: 'CANCELLED' as const }, { pending_approval: 'CANCEL' as const },
      { order_type: 'MARKET_DELIVERY' as const }, { in_due_since: '2026-12-31T13:47:00.000Z' }]) expect(dueOffered({ ...row, ...change }, true)).toBe(false);
  });
  it('it goes with no rider, frees its table once Done, and its delivery clock ends', () => {
    const since = '2026-12-31T13:47:00.000Z';
    expect([riderCanTake('DELIVERY', 'UNPAID'), riderCanTake('DELIVERY', 'UNPAID', since)]).toEqual([true, false]);
    const done = orderRow({ id: 'o1', kitchen_status: 'DONE', payment_state: 'UNPAID' });
    expect([stillOpen(done), stillOpen({ ...done, in_due_since: since }), stillOpen({ ...done, kitchen_status: 'READY', in_due_since: since })]).toEqual([true, false, true]);
    const out = { rider_id: 'r1', handover_id: 'h1', handover_status: 'DUE', delivered_at: null, back_at: null, done_at: null, paid_at: null, payment_state: 'UNPAID', in_due_since: since } as DeliveryListRow;
    expect(timesOf(out).end).toBe(since);
    expect(timesOf({ ...out, in_due_since: null, payment_state: 'PAID', paid_at: '2026-12-31T15:00:00.000Z' }).end).toBe('2026-12-31T15:00:00.000Z');
    expect(receivedElsewhere({ receipt: null, settled_at: null, status: 'DUE' })).toBe('Put in Due orders: the customer pays it');
    expect([howLong(since, since), howLong(since, '2026-12-31T14:52:00.000Z'), howLong(since, '2026-12-31T16:47:30.000Z'), howLong(since, '2027-01-03T13:48:00.000Z')])
      .toEqual(['0 min', '1 ghanta 5 min', '3 ghante 0 min', '3 din']);
  });
});

const NOW = '2026-12-31T14:52:00.000Z';
const open = (change: Partial<DueOpenOrder>): DueOpenOrder => ({
  id: 'o120', order_number: 120, order_type: 'DELIVERY', customer_id: 'cu1', customer_name: 'Hina Shah', customer_phone: '0345 0001013', business_day_id: 'day-1', token_no: 20, table_name: null,
  payment_state: 'UNPAID', pending_approval: null, rider_id: null, at: '2026-12-31T13:23:00.000Z', in_due_since: '2026-12-31T13:47:00.000Z', due_by_name: 'Ayesha Khan', due: '3249.00', ...change,
});
const AGING = { '0-7': '0.00', '8-30': '0.00', '31-60': '0.00', '60+': '0.00' };
const dues = (orders: DueOpenOrder[]): Record<string, RouteHandler> => ({
  'GET /api/pos/due-orders/summary': () => json({ orders_due: orders.length, customers_due: 1, amount_due: '3909.00', older_than_30_amount: '0.00', older_than_30_count: 0, oldest: null, server_time: NOW }),
  'GET /api/pos/due-orders': () => json({ group: 'customer', total: { orders: orders.length, amount_due: '3909.00' }, server_time: NOW,
    rows: orders.map(order => ({ key: order.id, label: order.customer_name, customer_id: null, phone: null, customer_type: null, credit_limit: null, orders: 1, amount_due: order.due, oldest_days: 0, aging: AGING, credit_due: '0.00', unpaid_orders: [order] })) }),
});

describe('Due orders → Orders', () => {
  const OLD = open({ id: 'o118', order_number: 118, token_no: 18, customer_name: 'Pak Traders', customer_phone: null, business_day_id: 'day-0', at: '2026-12-30T13:12:00.000Z', in_due_since: '2026-12-30T13:40:00.000Z', due_by_name: 'Bilal Ahmed', due: '660.00' });
  it('the first tab: only the orders put there, newest first, with who, when, how long and the total', async () => {
    stubApi(dues([OLD, open({}), open({ id: 'o119', order_number: 119, in_due_since: null, due_by_name: null })]));
    renderWithAuth(<DueOrders print={() => {}} openDayId="day-1" onTakeOut={() => {}} canPay onPay={() => {}} />, { role: 'CASHIER', permissions: CASHIER });
    const rows = await screen.findAllByTestId(/^due-order-/);
    expect(rows.map(row => row.getAttribute('data-testid'))).toEqual(['due-order-o120', 'due-order-o118']);
    for (const text of ['Hina Shah', '0345 0001013', 'Delivery', 'Ayesha Khan', '1 ghanta 5 min', '3,249']) expect(rows[0]).toHaveTextContent(text);
    expect(rows[1]).toHaveTextContent('1 din');
    expect(screen.getByTestId('due-orders-total')).toHaveTextContent('3,909');
    // An order of a closed day stays until it is paid or cancelled.
    expect(within(rows[0]!).getByRole('button', { name: /^Due se nikalein/ })).toBeEnabled();
    expect(within(rows[1]!).queryByRole('button', { name: /^Due se nikalein/ })).not.toBeInTheDocument();
  });

  it('"Paisay lo" opens the order\'s payment; "Due se nikalein" asks the server and hands the row back; a refusal is told', async () => {
    let refuse = true;
    const row = orderRow({ id: 'o120' });
    const api = stubApi({ ...dues([open({})]), 'POST /api/pos/orders/o120/due/remove': () => (refuse ? apiError(409, 'ORDER_DAY_CLOSED') : json({ order: row })) });
    const [onPay, onTakeOut] = [vi.fn(), vi.fn()];
    const user = userEvent.setup();
    renderWithAuth(<DueOrders print={() => {}} openDayId="day-1" onTakeOut={onTakeOut} canPay onPay={onPay} />, { role: 'CASHIER', permissions: CASHIER });
    await user.click(await screen.findByRole('button', { name: 'Paisay lo: Token 20 #120' }));
    expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ id: 'o120' }));
    const out = screen.getByRole('button', { name: 'Due se nikalein: Token 20 #120' });
    await user.click(out);
    expect(await screen.findByText('Token 20 Due se nahi nikla')).toBeInTheDocument();
    expect(onTakeOut).not.toHaveBeenCalled();
    refuse = false;
    await user.click(screen.getByRole('button', { name: 'Due se nikalein: Token 20 #120' }));
    await waitFor(() => expect(onTakeOut).toHaveBeenCalledWith(row));
    expect(api.calls('POST', '/api/pos/orders/o120/due/remove')).toHaveLength(2);
  });

  it('nothing put there: says so; no shift: "Paisay lo" is shown but not pressable', async () => {
    stubApi(dues([open({ in_due_since: null })]));
    const { unmount } = renderWithAuth(<DueOrders print={() => {}} />, { role: 'CASHIER', permissions: CASHIER });
    expect(await screen.findByText('Koi order Due mein nahi')).toBeInTheDocument();
    unmount();
    stubApi(dues([open({})]));
    renderWithAuth(<DueOrders print={() => {}} />, { role: 'CASHIER', permissions: CASHIER });
    expect(await screen.findByRole('button', { name: /^Paisay lo/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Due se nikalein/ })).not.toBeInTheDocument();
  });
});

describe('the order detail and the day close', () => {
  const detail = async (change: Parameters<typeof deliveryOrder>[0], onDue = vi.fn()) => {
    stubApi({ 'GET /api/pos/orders/o9': () => json(deliveryOrder({ payment_state: 'UNPAID', ...change })) });
    const none = () => undefined;
    const view = renderWithAuth(
      <OrderDetail orderId="o9" row={undefined} canAddItems canHandOver={false} handOverBusy={false} onAddItems={none} onHandOver={none} onClose={none}
        payment={{ canPay: true, payBlocked: null, canReprint: false, onPay: none, onDue, print: none }}
        delivery={{ canEditCharge: true, onHandOverRider: none, onSaved: none }}
        pos5={{ can: { discount: 'DIRECT', cancel: 'DIRECT', refund: null }, hasShift: true, openDate: null, print: none, onSaved: none }} />,
      { role: 'CASHIER', permissions: CASHIER },
    );
    await screen.findByTestId('payment-block');
    const names = screen.getAllByRole('button').map(button => button.textContent?.trim());
    return { ...view, names };
  };
  const CHANGES = ['Add items', 'Discount', 'Cancel items', 'Hand over to rider'];

  it('an unpaid order: Due opens the window, everything may change; in Due: only its payment and the whole cancellation', async () => {
    const onDue = vi.fn();
    const { names, unmount } = await detail({ in_due_since: null }, onDue);
    for (const name of [...CHANGES, 'Due', 'Cancel order', 'Pay']) expect(names).toContain(name);
    const charge = names.filter(name => /charge/i.test(name ?? '')).length;
    expect(charge).toBe(1);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Due' }));
    expect(onDue).toHaveBeenCalledWith(expect.objectContaining({ id: 'o9' }));
    unmount();
    const due = await detail({ in_due_since: '2026-12-13T12:00:00.000Z' });
    for (const name of [...CHANGES, 'Due']) expect(due.names).not.toContain(name);
    expect(due.names.filter(name => /charge/i.test(name ?? ''))).toEqual([]);
    for (const name of ['Cancel order', 'Pay']) expect(due.names).toContain(name);
    expect(screen.getByTestId('detail-due')).toHaveTextContent('pehle Due se nikalein');
  });

  it('the day close names the Due orders that stay', async () => {
    const day = payStart().day!;
    stubApi({ [`POST /api/pos/days/${day.id}/close`]: () => apiError(409, 'DAY_HAS_UNPAID_ORDERS', 'unpaid', { blockers: {
      open_orders: { count: 0, orders: [] }, unpaid_orders: { count: 1, orders: [orderRow({ id: 'o3', order_number: 1039, token_no: 19, kitchen_status: 'DONE' })] },
      due_orders: { count: 2, amount: '1770.00' }, open_shifts: [], pending_approvals: { count: 0, requests: [] }, open_spares: { count: 0, spares: [] } } }) });
    renderWithAuth(<CloseDayDialog day={day} onClosed={() => undefined} onClose={() => undefined} />, { role: 'MANAGER' });
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Close (the )?day/ }));
    expect(await screen.findByTestId('due-stays')).toHaveTextContent('2 Due orders (Rs 1,770): Due orders mein rahenge');
  });
});

describe('on the Counter', () => {
  const base = (change: Partial<DeliveryListRow>): DeliveryListRow => ({
    ...listRow({ id: 'o9', order_type: 'DELIVERY', customer_name: 'Ali Khan', grand_total: '1850.00' }), order_number: 1043, token_no: 23, payment_state: 'UNPAID', kitchen_status: 'IN_KITCHEN',
    customer_phone: '0300 1234567', delivery_address: 'House 4', kitchen_step: 'PROCESSING', planned_rider_id: null, planned_rider_name: null, rider_phone: null, handover_id: null, slip_id: null,
    handover_status: null, handed_at: null, due_at: null, delivered_at: null, back_at: null, target_minutes: 45, rider_avg_minutes: null, rider_orders: null, ...change,
  });
  // The rider slip's own `due_at` is not "in Due".
  const OUT = base({ id: 'o21', order_number: 1021, token_no: 6, kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', rider_name: 'Imran', handover_id: 'h1', slip_id: 's17', handover_status: 'OUT', handed_at: '2026-12-13T11:45:00.000Z', due_at: '2026-12-13T12:30:00.000Z' });
  const IN_DUE = base({ id: 'o30', order_number: 1030, token_no: 30, in_due_since: '2026-12-13T12:00:00.000Z' });

  it('the lock of a delivery row opens the window with its rider; a Due row is marked, not edited and not pressed twice', async () => {
    const api = stubApi(payRoutes({
      'GET /api/pos/orders/handover-candidates': () => json([]), 'GET /api/pos/rider-handovers': () => json([]),
      'GET /api/pos/orders': () => json([base({}), OUT, IN_DUE]), 'GET /api/pos/orders/summary': () => json(SUMMARY), 'GET /api/pos/orders/delivery-counts': () => json({}),
      'POST /api/pos/orders/o21/due': () => json({ order: { ...OUT, payment_state: 'UNPAID', in_due_since: '2026-12-13T12:40:00.000Z' } }),
    }, payStart({ riders: [IMRAN] })));
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', permissions: CASHIER });
    await screen.findByTestId('tile-a1');
    await user.click(screen.getByRole('tab', { name: 'Delivery' }));
    const tr = async (id: string) => within(await screen.findByTestId(`delivery-row-${id}`));
    expect((await tr('o30')).getByRole('button', { name: 'In Due orders: Token 30' })).toBeDisabled();
    expect((await tr('o30')).getByRole('button', { name: 'Edit order: Token 30' })).toBeDisabled();
    expect((await tr('o30')).getByText('Due')).toBeInTheDocument();
    expect((await tr('o21')).queryByText('Due')).not.toBeInTheDocument();
    expect((await tr('o9')).getByRole('button', { name: 'Due: Token 23' })).toBeEnabled();
    await user.click((await tr('o21')).getByRole('button', { name: 'Due: Token 6' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Due order' }));
    expect(dialog.getByText(/rider Imran ke paas hai/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Due mein daalein' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Due order' })).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/orders/o21/due')[0]!.body).toEqual({});
  });
});
