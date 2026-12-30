import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { karachiDayKey } from '../../../lib/format';
import { dispatchLiveData } from '../../../lib/live';
import { NEXT_CURSOR_HEADER } from '../../../lib/paging';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { cancelledTotals, cancelledWhat, spareStates } from '../lists/CancelledList';
import { DONE_COLUMNS_KEY, DoneOrders, draftErrors, filtersOf, mergeFirstPage, todayDraft } from '../lists/DoneOrders';
import { PosPage } from '../order/PosPage';
import type { PermissionCode } from '../../../lib/auth-types';
import type { PosOrder, PosStart, RiderHandoverBrief } from '../types';
import { cancellation, listRow, SUMMARY } from './mahir2-fixtures';
import { createdOrder } from './pos2-fixtures';
import { json, orderRow, payRoutes, payStart } from './pos3-fixtures';
import { deliveryOrder, handover, IMRAN, ROW_DELIVERY, ROW_DELIVERY_2 } from './pos4-fixtures';

/* Mahir parity 2 Part A (docs/engineering/mahir-2-order-lists-contract.md): Counter tabs, Done orders, Cancelled pill, Dine-in and Delivery lists. */

type User = ReturnType<typeof userEvent.setup>;

let printSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const PAID = listRow({
  id: 'o20', order_number: 1020, token_no: 5, kitchen_status: 'DONE', payment_state: 'PAID', bill_id: 'b20', bill_number: 981,
  paid_at: '2026-12-13T10:20:00.000Z', received_by: 'u-ali', received_by_name: 'Ali Raza', payment_methods: ['Cash'],
  subtotal: '1220.00', delivery_charge: '120.00', grand_total: '1340.00', paid: '1340.00', due: '0.00',
});
const UNPAID = listRow({ id: 'o1', order_number: 1041, token_no: 21, customer_name: 'Ali', discount_total: '150.00', grand_total: '4300.00', due: '4300.00' });

function doneRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/orders': () => json([UNPAID, PAID]),
    'GET /api/pos/orders/summary': () => json(SUMMARY),
    ...routes,
  };
}

function renderDone(permissions: PermissionCode[] = defaultPermissions('CASHIER'), props: Partial<Parameters<typeof DoneOrders>[0]> = {}) {
  const onView = vi.fn();
  const onPay = vi.fn();
  const view = renderWithAuth(
    <DoneOrders
      options={{
        methods: [{ id: 'pm1', name: 'Cash' }],
        tables: [{ id: 't1', name: 'T1' }],
        waiters: [{ id: 'w1', name: 'Kashif' }],
        riders: [{ id: 'r1', name: 'Imran' }],
        areas: [{ id: 'ar1', name: 'Gulberg' }],
        items: [{ id: 'a1', name: 'Chicken Tikka Pizza' }],
      }}
      myShift={null}
      canListShifts={false}
      canExport={permissions.includes('pos.report.view')}
      canReprint
      print={() => {}}
      canPay
      onPay={onPay}
      onView={onView}
      {...props}
    />,
    { role: 'CASHIER', permissions },
  );
  return { ...view, onView, onPay };
}

const lastQuery = (api: ReturnType<typeof stubApi>, path = '/api/pos/orders') => api.calls('GET', path).at(-1)!.url.searchParams;

describe('Counter tabs (Mahir 2 Part A + B)', () => {
  it('New order · Orders · Done orders · Due orders · Dine-in · Delivery · Dispatcher · Riders; no Order history', async () => {
    stubApi(payRoutes({ 'GET /api/pos/shifts/current': () => json({ shift: null }) }, payStart({ riders: [IMRAN] })));
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    const tabs = within(screen.getByRole('tablist', { name: 'Counter' }))
      .getAllByRole('tab')
      .map(tab => tab.textContent ?? '');
    expect(tabs).toHaveLength(8);
    expect(tabs[0]).toBe('New order');
    expect(tabs[1]).toMatch(/^Orders/);
    expect(tabs.slice(2, 7)).toEqual(['Done orders', 'Due orders', 'Dine-in', 'Delivery', 'Dispatcher']);
    expect(tabs[7]).toMatch(/^Riders/);
    expect(screen.queryByRole('tab', { name: 'Order history' })).not.toBeInTheDocument();
  });
});

describe('Done orders: filters (2.3)', () => {
  it('opens on today (Asia/Karachi) with view=full, server-side and paged', async () => {
    const api = stubApi(doneRoutes());
    renderDone();
    expect(await screen.findByTestId('done-row-o20')).toBeInTheDocument();
    const day = karachiDayKey(new Date());
    const query = lastQuery(api);
    expect(query.get('from')).toBe(`${day}T00:00:00+05:00`);
    expect(query.get('to')).toBe(`${day}T23:59:59.999+05:00`);
    expect(query.get('view')).toBe('full');
    expect(query.get('limit')).toBe('50');
    expect(query.get('state')).toBeNull();
    expect(lastQuery(api, '/api/pos/orders/summary').get('from')).toBe(`${day}T00:00:00+05:00`);
  });

  it('Dikhao sends every filter set (lists as comma lists); Saaf karo goes back to today', async () => {
    const api = stubApi(doneRoutes());
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o20');
    const form = screen.getByRole('form', { name: 'Done order filters' });
    await user.click(within(screen.getByRole('group', { name: 'Order type' })).getByRole('button', { name: 'Delivery' }));
    await user.click(within(screen.getByRole('group', { name: 'Order type' })).getByRole('button', { name: 'Takeaway' }));
    await user.click(within(screen.getByRole('group', { name: 'Payment' })).getByRole('button', { name: 'Unpaid' }));
    await user.click(within(screen.getByRole('group', { name: 'Payment' })).getByRole('button', { name: 'With rider' }));
    await user.selectOptions(within(form).getByLabelText('Method'), 'pm1');
    await user.selectOptions(within(form).getByLabelText('Waiter'), 'w1');
    await user.selectOptions(within(form).getByLabelText('Rider'), 'r1');
    await user.selectOptions(within(form).getByLabelText('Item'), 'a1');
    await user.selectOptions(within(form).getByLabelText('Received by'), 'u-ali');
    await user.type(within(form).getByLabelText('Customer (name / phone)'), '0300');
    await user.type(within(form).getByLabelText('Token'), '12');
    await user.type(within(form).getByLabelText('Bill no.'), '981');
    await user.type(within(form).getByLabelText('Reference'), 'Shop 4');
    await user.click(screen.getByRole('button', { name: 'Dikhao' }));
    await waitFor(() => expect(lastQuery(api).get('order_type')).toBe('DELIVERY,TAKEAWAY'));
    const query = lastQuery(api);
    expect(query.get('payment_state')).toBe('UNPAID,WITH_RIDER');
    expect(query.get('method')).toBe('pm1');
    expect(query.get('waiter_id')).toBe('w1');
    expect(query.get('rider_id')).toBe('r1');
    expect(query.get('item_id')).toBe('a1');
    expect(query.get('received_by')).toBe('u-ali');
    expect(query.get('customer')).toBe('0300');
    expect(query.get('token')).toBe('12');
    expect(query.get('bill_no')).toBe('981');
    expect(query.get('reference')).toBe('Shop 4');
    expect(query.get('order_no')).toBeNull();
    expect(lastQuery(api, '/api/pos/orders/summary').get('payment_state')).toBe('UNPAID,WITH_RIDER');
    expect(screen.getByRole('button', { name: /^Filters \(11\)/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Saaf karo' }));
    await waitFor(() => expect(lastQuery(api).get('order_type')).toBeNull());
    expect(lastQuery(api).get('token')).toBeNull();
    expect(within(form).getByLabelText('Token')).toHaveValue('');
  });

  it('a bad number or a range over 31 days is shown at the field; nothing is asked', async () => {
    const api = stubApi(doneRoutes());
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o20');
    const before = api.calls('GET', '/api/pos/orders').length;
    const form = screen.getByRole('form', { name: 'Done order filters' });
    await user.type(within(form).getByLabelText('Order no.'), '12a');
    await user.click(screen.getByRole('button', { name: 'Dikhao' }));
    expect(await within(form).findByText('Numbers only.')).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/orders')).toHaveLength(before);

    expect(draftErrors({ ...todayDraft(new Date('2026-12-18T10:00:00Z')), from: '2026-11-01T00:00', to: '2026-12-18T23:59' }).to).toMatch(/at most 31 days/);
    expect(draftErrors({ ...todayDraft(new Date('2026-12-18T10:00:00Z')), from: '2026-12-18T10:00', to: '2026-12-18T09:00' }).to).toMatch(/before the To time/);
    expect(draftErrors(todayDraft(new Date('2026-12-18T10:00:00Z')))).toEqual({});
    expect(filtersOf(todayDraft(new Date('2026-12-17T20:00:00Z'))).from).toBe('2026-12-18T00:00:00+05:00');
  });

  it('loading, error (with retry) and empty states', async () => {
    let answer: 'fail' | 'empty' = 'fail';
    stubApi(doneRoutes({ 'GET /api/pos/orders': () => (answer === 'fail' ? new Response('{}', { status: 500 }) : json([])) }));
    const user = userEvent.setup();
    renderDone();
    expect(screen.getByText('Loading orders…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the orders")).toBeInTheDocument();
    answer = 'empty';
    await user.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('No order matches')).toBeInTheDocument();
  });
});

describe('Done orders: columns, totals, paging, live (2.3)', () => {
  it('the column chooser shows and hides columns and is kept on this computer', async () => {
    stubApi(doneRoutes());
    const user = userEvent.setup();
    const first = renderDone();
    await screen.findByTestId('done-row-o20');
    expect(screen.queryByRole('columnheader', { name: 'Rider' })).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Tax' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Columns' }));
    const group = screen.getByRole('group', { name: 'Columns' });
    await user.click(within(group).getByLabelText('Rider'));
    await user.click(within(group).getByLabelText('Tax'));
    expect(screen.getByRole('columnheader', { name: 'Rider' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Tax' })).not.toBeInTheDocument();
    const saved = JSON.parse(localStorage.getItem(DONE_COLUMNS_KEY) ?? '[]') as string[];
    expect(saved).toContain('rider');
    expect(saved).not.toContain('tax');
    first.unmount();

    renderDone();
    await screen.findByTestId('done-row-o20');
    expect(screen.getByRole('columnheader', { name: 'Rider' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Tax' })).not.toBeInTheDocument();
  });

  it('a broken saved choice falls back to the default columns', async () => {
    localStorage.setItem(DONE_COLUMNS_KEY, '{not json');
    stubApi(doneRoutes());
    renderDone();
    await screen.findByTestId('done-row-o20');
    expect(screen.getByRole('columnheader', { name: 'Grand total' })).toBeInTheDocument();
  });

  it('rows show the full columns; the totals row comes from /summary (every matching order)', async () => {
    stubApi(doneRoutes());
    renderDone();
    const row = await screen.findByTestId('done-row-o20');
    expect(within(row).getByText('B-981')).toBeInTheDocument();
    expect(within(row).getByText('Ali Raza')).toBeInTheDocument();
    expect(within(screen.getByTestId('done-row-o1')).getByText('-150')).toBeInTheDocument();
    const label = await screen.findByTestId('done-totals-label');
    await waitFor(() => expect(label).toHaveTextContent('Total · 64 orders · Paid 58,420 · Due 3,150'));
    const totals = screen.getByTestId('done-totals');
    expect(totals.querySelector('[data-total="grand_total"]')).toHaveTextContent('61,570');
    expect(totals.querySelector('[data-total="discount"]')).toHaveTextContent('-1,180');
    expect(screen.getByTestId('done-range')).toHaveTextContent('· 64 orders');
  });

  it('the totals show an error when /summary fails, the rows stay', async () => {
    stubApi(doneRoutes({ 'GET /api/pos/orders/summary': () => new Response('{}', { status: 500 }) }));
    renderDone();
    await screen.findByTestId('done-row-o20');
    expect(await screen.findByText("Couldn't load the totals.")).toBeInTheDocument();
  });

  it('Load more appends the next page with the cursor', async () => {
    const api = stubApi(
      doneRoutes({
        'GET /api/pos/orders': ({ url }) =>
          url.searchParams.get('cursor')
            ? json([listRow({ id: 'o5', order_number: 1005, token_no: 2 })])
            : new Response(JSON.stringify([UNPAID, PAID]), { status: 200, headers: { 'Content-Type': 'application/json', [NEXT_CURSOR_HEADER]: 'c2' } }),
      }),
    );
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o20');
    await user.click(screen.getByRole('button', { name: 'Load more orders' }));
    expect(await screen.findByTestId('done-row-o5')).toBeInTheDocument();
    expect(lastQuery(api).get('cursor')).toBe('c2');
    expect(lastQuery(api).get('view')).toBe('full');
  });

  it('a live order row re-reads the first page and the totals, merged in place', async () => {
    let rows = [UNPAID, PAID];
    const api = stubApi(doneRoutes({ 'GET /api/pos/orders': () => json(rows) }));
    renderDone();
    await screen.findByTestId('done-row-o20');
    const listCalls = api.calls('GET', '/api/pos/orders').length;
    const summaryCalls = api.calls('GET', '/api/pos/orders/summary').length;
    rows = [listRow({ id: 'o30', order_number: 1050, token_no: 30 }), { ...UNPAID, payment_state: 'PAID', due: '0.00' }, PAID];
    act(() => dispatchLiveData({ type: 'POS_ORDER', id: 'o30', version: '40', op: 'UPSERT', fields: { ...orderRow({ id: 'o30' }) } as unknown as Record<string, unknown> }));
    expect(await screen.findByTestId('done-row-o30')).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/orders')).toHaveLength(listCalls + 1);
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders/summary')).toHaveLength(summaryCalls + 1));
    expect(within(screen.getByTestId('done-row-o1')).getByText('Paid')).toBeInTheDocument();
  });

  it('mergeFirstPage: replaces and adds page rows, drops a newer row that left the filters, keeps later pages', () => {
    const a = listRow({ id: 'a', created_at: '2026-12-13T12:00:00.000Z' });
    const b = listRow({ id: 'b', created_at: '2026-12-13T11:00:00.000Z' });
    const c = listRow({ id: 'c', created_at: '2026-12-13T10:00:00.000Z' });
    const d = listRow({ id: 'd', created_at: '2026-12-13T09:00:00.000Z' });
    expect(mergeFirstPage([a, b, c, d], [b, c], true).map(row => row.id)).toEqual(['b', 'c', 'd']);
    expect(mergeFirstPage([a, b, c, d], [b], false).map(row => row.id)).toEqual(['b']);
  });
});

describe('Done orders: CSV and print (2.3)', () => {
  it('Excel (CSV) needs pos.report.view', async () => {
    stubApi(doneRoutes());
    renderDone();
    await screen.findByTestId('done-row-o20');
    expect(screen.queryByRole('button', { name: /Excel \(CSV\)/ })).not.toBeInTheDocument();
  });

  it('downloads /export.csv with the same filters', async () => {
    const createUrl = vi.fn(() => 'blob:orders');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const api = stubApi(
      doneRoutes({
        'GET /api/pos/orders/export.csv': () => new Response('order_number\r\n', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="orders.csv"' } }),
      }),
    );
    const user = userEvent.setup();
    renderDone([...defaultPermissions('CASHIER'), 'pos.report.view']);
    await screen.findByTestId('done-row-o20');
    await user.click(within(screen.getByRole('group', { name: 'Payment' })).getByRole('button', { name: 'Paid' }));
    await user.click(screen.getByRole('button', { name: 'Dikhao' }));
    await user.click(screen.getByRole('button', { name: /Excel \(CSV\)/ }));
    await waitFor(() => expect(createUrl).toHaveBeenCalledTimes(1));
    const query = lastQuery(api, '/api/pos/orders/export.csv');
    expect(query.get('payment_state')).toBe('PAID');
    expect(query.get('from')).toBe(lastQuery(api).get('from'));
    expect(query.get('view')).toBeNull();
  });

  it('shows the ORDER_EXPORT_TOO_LARGE message', async () => {
    stubApi(doneRoutes({ 'GET /api/pos/orders/export.csv': () => apiError(400, 'ORDER_EXPORT_TOO_LARGE', 'too many', { max_rows: 5000 }) }));
    const user = userEvent.setup();
    renderDone([...defaultPermissions('CASHIER'), 'pos.report.view']);
    await screen.findByTestId('done-row-o20');
    await user.click(screen.getByRole('button', { name: /Excel \(CSV\)/ }));
    expect(await screen.findByText(/Too many orders for one file \(at most 5,000\)\. Narrow the dates or filters/)).toBeInTheDocument();
  });

  it('Print / PDF prints the list (A4) with the browser', async () => {
    stubApi(doneRoutes());
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o20');
    await user.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
  });

  it('the Action menu holds the existing actions and Item history (Part B items need their props)', async () => {
    stubApi(doneRoutes());
    const user = userEvent.setup();
    const { onView, onPay } = renderDone();
    await screen.findByTestId('done-row-o1');
    await user.click(screen.getByRole('button', { name: 'Actions: Token 21 #1041' }));
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['View', 'Bill print', 'Kitchen slip (KOT)', 'Receive bill', 'Item history']);
    await user.click(screen.getByRole('menuitem', { name: 'Receive bill' }));
    expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ id: 'o1' }));
    await user.click(screen.getByRole('button', { name: 'Actions: Token 5 #1020' }));
    await user.click(screen.getByRole('menuitem', { name: 'View' }));
    expect(onView).toHaveBeenCalledWith(expect.objectContaining({ id: 'o20' }));
  });
});

// --- Cancelled pill (2.2) ---------------------------------------------------------------------------------------
const C1 = cancellation({ id: 'c1' });
const C2 = cancellation({
  id: 'c2', scope: 'ORDER', order_id: 'o44', order_number: 1044, order_type: 'TAKEAWAY', token_no: 8, reason: 'Customer chala gaya', amount: '2150.00',
  approved_by_name: 'Raza', requested_by_name: 'Sana', created_at: '2026-12-13T08:05:00.000Z',
  lines: [
    { ...C1.lines[0]!, line_id: 'l2', label: 'Zinger', amount: '1000.00', spare_state: 'USED' },
    { ...C1.lines[0]!, line_id: 'l3', label: 'Fries', amount: '650.00', spare_state: 'OPEN' },
    { ...C1.lines[0]!, line_id: 'l4', label: 'Pepsi', amount: '500.00', spare_state: 'NONE', spare_id: null },
  ],
});

describe('Orders board: Cancelled pill (2.2)', () => {
  it('helpers: what was cancelled, the spare states, the totals (wasted from the rows)', () => {
    expect(cancelledWhat(C1)).toBe('1 x Raita');
    expect(cancelledWhat(C2)).toBe('Whole order (3 lines)');
    expect(spareStates(C2)).toEqual(['OPEN', 'USED', 'NONE']);
    expect(cancelledTotals([C1, C2])).toEqual({ count: 2, amount: '2230.00', wasted: '80.00' });
  });

  async function openCancelled(routes: Record<string, RouteHandler>) {
    const api = stubApi(payRoutes({ 'GET /api/pos/shifts/current': () => json({ shift: null }), ...routes }));
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(within(screen.getByRole('tablist', { name: 'Order board' })).getByRole('tab', { name: 'Cancelled' }));
    return { api, user };
  }

  it('lists the day\'s cancellations with spare badges and the two totals; View opens the order', async () => {
    const { api, user } = await openCancelled({
      'GET /api/pos/orders/cancellations': () => json([C1, C2]),
      'GET /api/pos/orders/o44': () => json(createdOrder({ id: 'o44', order_number: 1044, token_no: 8 })),
    });
    const row = await screen.findByTestId('cancel-row-c2');
    expect(lastQuery(api, '/api/pos/orders/cancellations').get('day_id')).toBe('day1');
    expect(row).toHaveTextContent('#1044');
    expect(row).toHaveTextContent('Whole order (3 lines)');
    expect(row).toHaveTextContent('2,150');
    expect(row).toHaveTextContent('Customer chala gaya');
    expect(row).toHaveTextContent('Sana');
    expect(row).toHaveTextContent('Raza');
    expect(within(row).getByText('Used')).toBeInTheDocument();
    expect(within(row).getByText('Open')).toBeInTheDocument();
    expect(within(row).getByText('No spare')).toBeInTheDocument();
    expect(within(screen.getByTestId('cancel-row-c1')).getByText('Wasted')).toBeInTheDocument();
    const totals = screen.getByTestId('cancelled-totals');
    expect(totals).toHaveTextContent('Cancelled: 2 · Rs 2,230');
    expect(totals).toHaveTextContent('Spare wasted Rs 80');
    await user.click(screen.getByRole('button', { name: 'View order 1044' }));
    expect(await screen.findByRole('dialog', { name: /#1044/ })).toBeInTheDocument();
  });

  it('empty and error states', async () => {
    let fail = true;
    const { user } = await openCancelled({ 'GET /api/pos/orders/cancellations': () => (fail ? new Response('{}', { status: 500 }) : json([])) });
    expect(await screen.findByText("Couldn't load the cancellations")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Nothing cancelled')).toBeInTheDocument();
  });
});

// --- Dine-in list (2.6) -----------------------------------------------------------------------------------------
const DINE_A = orderRow({ id: 'd1', order_number: 1051, token_no: null, order_type: 'DINE_IN', table_name: 'T4', waiter_id: 'w1', waiter_name: 'Kashif', covers: 4 });
const DINE_B = orderRow({
  id: 'd2', order_number: 1049, token_no: null, order_type: 'DINE_IN', table_name: 'T1', waiter_id: 'w2', waiter_name: 'Naveed', covers: 2,
  kitchen_status: 'READY', tickets_ready: 3, created_at: '2026-12-13T11:30:00.000Z', live_version: '12',
});
const DINE_C = orderRow({ id: 'd3', order_number: 1045, token_no: 14, order_type: 'DINE_IN', kitchen_status: 'DONE', done_at: '2026-12-13T11:50:00.000Z', live_version: '13' });

function dineStart(): PosStart {
  return payStart({ board: { in_kitchen: [DINE_A], ready: [DINE_B], truncated: false } });
}
const detailOf = (row: typeof DINE_A, extra: Partial<PosOrder> = {}) => createdOrder({ ...row, ...extra });

async function openDineIn(permissions?: PermissionCode[]): Promise<{ api: ReturnType<typeof stubApi>; user: User }> {
  const api = stubApi(
    payRoutes(
      {
        'GET /api/pos/shifts/current': () => json({ shift: null }),
        'GET /api/pos/orders/unpaid': () => json([DINE_A, DINE_C]),
        'GET /api/pos/orders/d1': () => json(detailOf(DINE_A)),
        'GET /api/pos/orders/d2': () => json(detailOf(DINE_B)),
        'GET /api/pos/orders/d3': () => json(detailOf(DINE_C, { unpaid_bill_printed: { printed_at: '2026-12-13T11:55:00.000Z', total: '1440.00' } })),
      },
      dineStart(),
    ),
  );
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', ...(permissions ? { permissions } : {}) });
  await user.click(await screen.findByRole('tab', { name: 'Dine-in' }));
  await screen.findByTestId('dine-card-d1');
  return { api, user };
}

describe('Dine-in list (2.6)', () => {
  it('one card per open dine-in order with table, waiter, covers, items with kitchen state, total and payment', async () => {
    await openDineIn();
    const card = screen.getByTestId('dine-card-d1');
    expect(card).toHaveTextContent('Table T4');
    expect(card).toHaveTextContent('#1051');
    expect(card).toHaveTextContent('Waiter: Kashif · Covers: 4');
    expect(await within(card).findByText(/Chicken Tikka Pizza/)).toBeInTheDocument();
    const items = within(card).getByRole('list', { name: 'Items' });
    expect(within(items).getByText('In kitchen')).toBeInTheDocument();
    expect(within(items).getByText('Ready')).toBeInTheDocument();
    expect(card).toHaveTextContent('Rs 1,440');
    expect(within(card).getByText('Unpaid')).toBeInTheDocument();
    // A no-table order shows "No table" and its token; an unpaid-bill print shows.
    const noTable = screen.getByTestId('dine-card-d3');
    expect(noTable).toHaveTextContent('No table');
    expect(noTable).toHaveTextContent('Token 14');
    expect(await within(noTable).findByText('Bill printed')).toBeInTheDocument();
    expect(screen.getByTestId('dine-summary')).toHaveTextContent('3 running · 6 covers');
    expect(screen.getByText('The time turns red after the general kitchen limit (15 min).')).toBeInTheDocument();
  });

  it('the minutes turn red after late_after_minutes (15): 12 min green, 30 min red', async () => {
    await openDineIn();
    const fresh = screen.getByTestId('dine-card-d1');
    const late = screen.getByTestId('dine-card-d2');
    expect(fresh).not.toHaveAttribute('data-late');
    expect(within(fresh).getByTestId('card-timer')).toHaveClass('text-success-700');
    expect(late).toHaveAttribute('data-late', 'true');
    expect(within(late).getByTestId('card-timer')).toHaveClass('text-danger-700');
    expect(within(late).getByTestId('card-timer')).toHaveTextContent(/^(29|30|31) min$/);
  });

  it('buttons per state: + Items and Pay before payment, Done when Ready, Bill print; Pay opens the pay dialog', async () => {
    const { user } = await openDineIn();
    const a = screen.getByTestId('dine-card-d1');
    expect(await within(a).findByRole('button', { name: 'Add items: Table T4' })).toBeInTheDocument();
    expect(within(a).getByRole('button', { name: 'Bill print: Table T4' })).toBeInTheDocument();
    expect(within(a).queryByRole('button', { name: /^Done/ })).not.toBeInTheDocument();
    const b = screen.getByTestId('dine-card-d2');
    expect(within(b).getByRole('button', { name: 'Done: hand over Table T1' })).toBeInTheDocument();
    const c = screen.getByTestId('dine-card-d3');
    expect(within(c).queryByRole('button', { name: /^Add items/ })).not.toBeInTheDocument();
    await user.click(within(a).getByRole('button', { name: 'Pay Table T4' }));
    expect(await screen.findByRole('dialog', { name: /^Pay · Table T4/ })).toBeInTheDocument();
  });

  it('+ Items opens the cart in add mode for the order', async () => {
    const { user } = await openDineIn();
    await user.click(await within(screen.getByTestId('dine-card-d1')).findByRole('button', { name: 'Add items: Table T4' }));
    expect(await screen.findByRole('tab', { name: 'Adding to Table T4' })).toHaveAttribute('aria-selected', 'true');
  });

  it('without pos.payment.take there is no Pay; without pos.order.done no Done; without pos.order.create no + Items', async () => {
    await openDineIn(defaultPermissions('CASHIER').filter(code => !['pos.payment.take', 'pos.order.done', 'pos.order.create'].includes(code)));
    expect(screen.queryByRole('button', { name: /^Pay / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Done:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add items/ })).not.toBeInTheDocument();
  });

  it('the waiter filter', async () => {
    const { user } = await openDineIn();
    await user.selectOptions(screen.getByLabelText('Waiter'), 'w2');
    expect(screen.getByTestId('dine-card-d2')).toBeInTheDocument();
    expect(screen.queryByTestId('dine-card-d1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dine-card-d3')).not.toBeInTheDocument();
  });
});

// --- Delivery list (2.7) ----------------------------------------------------------------------------------------
function brief(overrides: Parameters<typeof handover>[0]): RiderHandoverBrief {
  const full: Partial<ReturnType<typeof handover>> = handover(overrides);
  delete full.customer_phone;
  delete full.delivery_address;
  return full as RiderHandoverBrief;
}
const OUT_ROW = orderRow({ id: 'o21', order_number: 1021, token_no: 6, order_type: 'DELIVERY', kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', live_version: '6' });
const LATE_ROW = orderRow({ id: 'o22', order_number: 1022, token_no: 7, order_type: 'MARKET_DELIVERY', kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', live_version: '7' });

async function openDelivery(permissions?: PermissionCode[], routes: Record<string, RouteHandler> = {}): Promise<User> {
  stubApi(
    payRoutes(
      {
        'GET /api/pos/shifts/current': () => json({ shift: null }),
        'GET /api/pos/orders/handover-candidates': () => json([]),
        'GET /api/pos/rider-handovers': () => json([brief({ order_id: 'o21' }), brief({ id: 'h22', order_id: 'o22' })]),
        'GET /api/pos/orders/unpaid': () => json([ROW_DELIVERY_2, ROW_DELIVERY, OUT_ROW, LATE_ROW]),
        'GET /api/pos/orders': () => json([]),
        'GET /api/pos/orders/o9': () => json(deliveryOrder()),
        'GET /api/pos/orders/o10': () => json(deliveryOrder({ ...ROW_DELIVERY_2, figures: { ...deliveryOrder().figures, discount_total: '100.00' } })),
        'GET /api/pos/orders/o21': () => json(deliveryOrder({ ...OUT_ROW, rider_handover: brief({ order_id: 'o21', due_at: '2026-12-13T12:30:00.000Z' }) })),
        'GET /api/pos/orders/o22': () => json(deliveryOrder({ ...LATE_ROW, rider_handover: brief({ id: 'h22', order_id: 'o22', due_at: '2026-12-13T11:50:00.000Z' }) })),
        ...routes,
      },
      payStart({ riders: [IMRAN], board: { in_kitchen: [ROW_DELIVERY_2], ready: [ROW_DELIVERY], truncated: false } }),
    ),
  );
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', ...(permissions ? { permissions } : {}) });
  await screen.findByTestId('tile-a1');
  await user.click(screen.getByRole('tab', { name: 'Delivery' }));
  await screen.findByTestId('delivery-card-o9');
  return user;
}

describe('Delivery list (2.7)', () => {
  it('cards with state, customer, phone, address, area, rider, discount, total and a timer vs the return minutes', async () => {
    await openDelivery();
    const ready = screen.getByTestId('delivery-card-o9');
    expect(within(ready).getByText('Ready')).toBeInTheDocument();
    expect(await within(ready).findByText('Ali Khan · 0300 1234567')).toBeInTheDocument();
    expect(ready).toHaveTextContent('House 4, Street 9, Gulberg III · Area: Gulberg');
    expect(within(ready).getByTestId('card-timer')).toHaveTextContent(/^(11|12) min \/ 45 min$/);
    expect(within(screen.getByTestId('delivery-card-o10')).getByText('Kitchen')).toBeInTheDocument();
    expect(await within(screen.getByTestId('delivery-card-o10')).findByText('Discount -100')).toBeInTheDocument();
    const out = screen.getByTestId('delivery-card-o21');
    expect(await within(out).findByText('With rider')).toBeInTheDocument();
    expect(within(out).getByTestId('delivery-rider')).toHaveTextContent('Imran');
    expect(within(out).getByTestId('card-timer')).toHaveTextContent(/^(14|15) min \/ 45 min$/);
    expect(within(out).getByTestId('card-timer')).toHaveClass('text-success-700');
    const late = screen.getByTestId('delivery-card-o22');
    expect(await within(late).findByText('Late')).toBeInTheDocument();
    expect(late).toHaveAttribute('data-late', 'true');
    expect(within(late).getByTestId('card-timer')).toHaveClass('text-danger-700');
    expect(late).toHaveTextContent('Market Delivery');
  });

  it('pills: All · Kitchen · Ready, no rider · With rider · Late with counts; a pill filters the cards', async () => {
    const user = await openDelivery();
    await within(screen.getByTestId('delivery-card-o22')).findByText('Late');
    const pills = within(screen.getByRole('tablist', { name: 'Delivery list' }));
    expect(pills.getByRole('tab', { name: 'All (4)' })).toBeInTheDocument();
    expect(pills.getByRole('tab', { name: 'Kitchen (1)' })).toBeInTheDocument();
    expect(pills.getByRole('tab', { name: 'Ready, no rider (1)' })).toBeInTheDocument();
    expect(pills.getByRole('tab', { name: 'With rider (2)' })).toBeInTheDocument();
    expect(pills.getByRole('tab', { name: 'Late (1)' })).toBeInTheDocument();
    await user.click(pills.getByRole('tab', { name: 'Late (1)' }));
    expect(screen.getByTestId('delivery-card-o22')).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-card-o9')).not.toBeInTheDocument();
  });

  it('Rider chunein on a ready order without a rider (hand-over dialog); Rider wapas on an order out (receive dialog)', async () => {
    const user = await openDelivery();
    const ready = screen.getByTestId('delivery-card-o9');
    expect(within(ready).queryByRole('button', { name: /^Rider wapas/ })).not.toBeInTheDocument();
    const out = screen.getByTestId('delivery-card-o21');
    expect(await within(out).findByRole('button', { name: 'Rider wapas: Token 6' })).toBeInTheDocument();
    expect(within(out).queryByRole('button', { name: /^Rider chunein/ })).not.toBeInTheDocument();
    expect(within(out).queryByRole('button', { name: /^Add items/ })).not.toBeInTheDocument();
    await user.click(within(ready).getByRole('button', { name: 'Rider chunein: Token 23' }));
    expect(await screen.findByRole('dialog', { name: /^Hand over to rider — Token 23/ })).toBeInTheDocument();
  });

  it('+ Items only before payment; without pos.delivery.handover no Rider chunein', async () => {
    await openDelivery(defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.handover'));
    const kitchen = screen.getByTestId('delivery-card-o10');
    expect(await within(kitchen).findByRole('button', { name: 'Add items: Token 24' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Rider chunein/ })).not.toBeInTheDocument();
  });

  it('Part B (2.8): Delivered on a card out with a rider posts once and shows the delivered time', async () => {
    const delivered = handover({ order_id: 'o21', delivered_at: '2026-12-13T11:58:00.000Z', delivered_by_name: 'Sana Riaz' });
    const user = await openDelivery(undefined, { 'POST /api/pos/rider-handovers/h1/delivered': () => json({ handover: delivered }) });
    const out = screen.getByTestId('delivery-card-o21');
    await user.click(await within(out).findByRole('button', { name: 'Delivered: Token 6' }));
    expect(await within(out).findByTestId('delivery-delivered')).toHaveTextContent(/^Delivered \d{1,2}:\d{2}/);
    expect(within(out).queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
    // A ready order (no rider yet) has no Delivered.
    expect(within(screen.getByTestId('delivery-card-o9')).queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
  });

  it('Part B (2.8): no Delivered without pos.delivery.handover', async () => {
    await openDelivery(defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.handover'));
    await within(screen.getByTestId('delivery-card-o21')).findByRole('button', { name: 'Rider wapas: Token 6' });
    expect(screen.queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
  });
});
