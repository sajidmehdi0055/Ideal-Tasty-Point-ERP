import { useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { dispatchLiveData } from '../../../lib/live';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { Dispatcher, DISPATCHER_LIVE_DEBOUNCE_MS } from '../lists/Dispatcher';
import { DueOrders, dueRowLabel } from '../lists/DueOrders';
import { DoneOrders } from '../lists/DoneOrders';
import { historyDetail } from '../lists/ItemHistory';
import { telHref, whatsappHref } from '../lists/delivered';
import { PosPage } from '../order/PosPage';
import type { PermissionCode } from '../../../lib/auth-types';
import type { Dispatcher as DispatcherData, DispatcherOrder, DispatcherRider, DueGroups, DueOpenOrder, DueSummary, OrderHistory } from '../types';
import { listRow, SUMMARY } from './mahir2-fixtures';
import { collection, COLLECTION_RECEIPT, customerDetail, json, payRoutes, payStart, shiftDetail } from './pos3-fixtures';
import { handover, IMRAN, outstanding, ROW_DELIVERY } from './pos4-fixtures';
import { paidPos5Order } from './pos5-fixtures';

/* Mahir parity 2 Part B (docs/engineering/mahir-2-order-lists-contract.md): Due orders, Dispatcher, Done-order actions. */

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

type Stub = ReturnType<typeof stubApi>;
function headersOf(stub: Stub, method: string, path: string): Record<string, string>[] {
  return stub.fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(String(input), 'http://localhost');
      return `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url.pathname}` === `${method} ${path}`;
    })
    .map(([, init]) => ((init as RequestInit).headers ?? {}) as Record<string, string>);
}

const CASHIER = defaultPermissions('CASHIER');
const without = (...codes: PermissionCode[]) => CASHIER.filter(code => !codes.includes(code));

// --- Counter tabs ---------------------------------------------------------------------------------------------------
describe('Counter tabs by permission (Part B)', () => {
  async function tabs(permissions: PermissionCode[]) {
    stubApi(payRoutes({ 'GET /api/pos/shifts/current': () => json({ shift: null }) }, payStart({ riders: [IMRAN] })));
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', permissions });
    await screen.findByTestId('tile-a1');
    return within(screen.getByRole('tablist', { name: 'Counter' }))
      .getAllByRole('tab')
      .map(tab => tab.textContent ?? '');
  }

  it('the Due orders and Dispatcher tabs open their screens', async () => {
    stubApi(
      payRoutes(
        { 'GET /api/pos/shifts/current': () => json({ shift: null }), ...dueRoutes(), ...dispatchRoutes() },
        payStart({ riders: [IMRAN] }),
      ),
    );
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(screen.getByRole('tab', { name: 'Due orders' }));
    customerWise();
    expect(await screen.findByTestId('due-row-cu1')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Dispatcher' }));
    expect(await screen.findByTestId('dispatch-order-h1')).toBeInTheDocument();
  });

  it('/pos?view=due (the link of the month close) opens Due orders; without the right, or with anything else, the Counter as before', async () => {
    const at = (route: string, permissions: PermissionCode[] = CASHIER) => {
      stubApi(payRoutes({ 'GET /api/pos/shifts/current': () => json({ shift: null }), ...dueRoutes() }, payStart({ riders: [IMRAN] })));
      return renderWithAuth(<PosPage />, { role: 'CASHIER', route, permissions });
    };
    const due = at('/pos?view=due');
    expect(await screen.findByRole('tab', { name: 'Due orders' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('tile-a1')).not.toBeInTheDocument();
    customerWise();
    expect(await screen.findByTestId('due-row-cu1')).toBeInTheDocument();
    // Read once: the other tabs work as always.
    await userEvent.click(screen.getByRole('tab', { name: 'New order' }));
    expect(await screen.findByTestId('tile-a1')).toBeInTheDocument();
    due.unmount();
    for (const [route, permissions] of [['/pos?view=due', without('customer.view', 'pos.payment.credit', 'customer.credit.collect')], ['/pos?view=riders', CASHIER], ['/pos', CASHIER]] as const) {
      const shown = at(route, [...permissions]);
      expect(await screen.findByTestId('tile-a1')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'New order' })).toHaveAttribute('aria-selected', 'true');
      shown.unmount();
    }
  });

  it('no Due orders without customer.view', async () => {
    const shown = await tabs(without('customer.view', 'pos.payment.credit', 'customer.credit.collect'));
    expect(shown).not.toContain('Due orders');
    expect(shown).toContain('Dispatcher');
  });

  it('no Dispatcher (and no Riders) without pos.rider.view', async () => {
    const shown = await tabs(without('pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive'));
    expect(shown).not.toContain('Dispatcher');
    expect(shown).toContain('Due orders');
    expect(shown.some(tab => tab.startsWith('Riders'))).toBe(false);
  });
});

// --- Due orders (2.5) -----------------------------------------------------------------------------------------------
const DUE_SUMMARY: DueSummary = {
  orders_due: 27, customers_due: 11, amount_due: '48350.00', older_than_30_amount: '9800.00', older_than_30_count: 4,
  oldest: { kind: 'CREDIT_BILL', order_number: 871, days: 52, customer_name: 'Faisal Store' }, server_time: '2026-12-18T10:00:00.000Z',
};
const AGING0 = { '0-7': '0.00', '8-30': '0.00', '31-60': '0.00', '60+': '0.00' };
const BY_CUSTOMER: DueGroups = {
  group: 'customer',
  rows: [
    {
      key: 'cu1', label: 'Faisal Store', customer_id: 'cu1', phone: '0300-1234567', customer_type: 'BUSINESS', credit_limit: '25000.00',
      credit_due: '18200.00', unpaid_orders: [],
      orders: 6, amount_due: '18200.00', oldest_days: 52, aging: { '0-7': '2100.00', '8-30': '6300.00', '31-60': '0.00', '60+': '9800.00' },
    },
    { key: null, label: null, customer_id: null, phone: null, customer_type: null, credit_limit: null, orders: 2, amount_due: '1100.00', oldest_days: 2, aging: { ...AGING0, '0-7': '1100.00' } },
  ],
  total: { orders: 8, amount_due: '19300.00' }, server_time: '2026-12-18T10:00:00.000Z',
};
const BY_TYPE: DueGroups = {
  group: 'order_type',
  rows: [{ key: 'MARKET_DELIVERY', label: 'MARKET_DELIVERY', customer_id: null, phone: null, customer_type: null, credit_limit: null, orders: 3, amount_due: '4100.00', oldest_days: 9, aging: { ...AGING0, '8-30': '4100.00' } }],
  total: { orders: 3, amount_due: '4100.00' }, server_time: '2026-12-18T10:00:00.000Z',
};

function dueRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/due-orders/summary': () => json(DUE_SUMMARY),
    'GET /api/pos/due-orders': ({ url }) => json(url.searchParams.get('group') === 'order_type' ? BY_TYPE : { ...BY_CUSTOMER, group: url.searchParams.get('group') }),
    'GET /api/pos/due-orders/aging': () =>
      json({
        buckets: [
          { key: '0-7', from_days: 0, to_days: 7, amount: '13000.00', count: 12 },
          { key: '8-30', from_days: 8, to_days: 30, amount: '20750.00', count: 9 },
          { key: '31-60', from_days: 31, to_days: 60, amount: '4800.00', count: 2 },
          { key: '60+', from_days: 61, to_days: null, amount: '9800.00', count: 4 },
        ],
        total: '48350.00', count: 27, server_time: '2026-12-18T10:00:00.000Z',
      }),
    'GET /api/pos/customers/cu1': () => json(customerDetail({ id: 'cu1', name: 'Faisal Store' })),
    'GET /api/pos/customers/cu1/addresses': () => json({ items: [] }),
    'GET /api/pos/payment-methods': () => json([{ id: 'm-cash', name: 'Cash', kind: 'CASH', reference_required: false, sort_order: 1, active: true }]),
    ...routes,
  };
}

function renderDue(permissions: PermissionCode[] = CASHIER, props: Partial<ComponentProps<typeof DueOrders>> = {}) {
  const view = renderWithAuth(<DueOrders print={() => {}} {...props} />, { role: 'CASHIER', permissions });
  customerWise();
  return view;
}
/** The screen opens on Orders (UI Counter 7, DueButton.test.tsx); these tests are of the customer rows. */
const customerWise = () => fireEvent.click(screen.getByRole('tab', { name: 'Customer wise' }));
const OPEN_ORDER: DueOpenOrder = {
  id: 'o77', order_number: 1077, order_type: 'DELIVERY', customer_id: 'cu1', token_no: 7, table_name: null, payment_state: 'UNPAID', pending_approval: null, rider_id: null, due: '1100.00',
  customer_name: 'Shabana Riaz', customer_phone: '0300 1112223', business_day_id: 'day-1', at: '2026-12-18T09:00:00.000Z', in_due_since: null, due_by_name: null,
};
const withDues = (credit_due: string, unpaid_orders: DueOpenOrder[], key: string | null = 'cu1') =>
  dueRoutes({ 'GET /api/pos/due-orders': () => json({ ...BY_CUSTOMER, rows: [{ ...BY_CUSTOMER.rows[key ? 0 : 1]!, credit_due, unpaid_orders }] }) });

describe('Due orders (2.5)', () => {
  it('five cards, customer rows with type, bills, due, limit, oldest and aging, and the total', async () => {
    stubApi(dueRoutes());
    renderDue();
    const totals = await screen.findByLabelText('Due totals');
    expect(totals).toHaveTextContent('Unpaid bills27unpaid, Due and udhaar');
    expect(totals).toHaveTextContent('Customers11');
    expect(totals).toHaveTextContent('Total dueRs 48,350unpaid, Due and udhaar, till now');
    expect(totals).toHaveTextContent('Older than 30 daysRs 9,8004 bills');
    expect(totals).toHaveTextContent('Oldest bill52 days#871 · Faisal Store');
    const row = await screen.findByTestId('due-row-cu1');
    expect(row).toHaveTextContent('Faisal Store');
    expect(row).toHaveTextContent('0300-1234567');
    expect(row).toHaveTextContent('Business');
    expect(row).toHaveTextContent('18,200');
    expect(row).toHaveTextContent('25,000');
    expect(row).toHaveTextContent('52 days');
    expect(row).toHaveTextContent('9,800');
    expect(screen.getByTestId('due-row-none')).toHaveTextContent('Without a customer');
    expect(within(screen.getByTestId('due-row-none')).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTestId('due-total')).toHaveTextContent('19,300');
  });

  it('tabs: Order type wise asks group=order_type; Summary shows the aging buckets', async () => {
    const api = stubApi(dueRoutes());
    const user = userEvent.setup();
    renderDue();
    await screen.findByTestId('due-row-cu1');
    await user.click(screen.getByRole('tab', { name: 'Order type wise' }));
    expect(await screen.findByTestId('due-row-MARKET_DELIVERY')).toHaveTextContent('Market Delivery');
    expect(api.calls('GET', '/api/pos/due-orders').at(-1)!.url.searchParams.get('group')).toBe('order_type');
    await user.click(screen.getByRole('tab', { name: 'Summary' }));
    const aging = await screen.findByLabelText('Due by age');
    expect(aging).toHaveTextContent('60+ daysRs 9,8004 bills');
    expect(screen.getByTestId('due-aging-total')).toHaveTextContent('Total Rs 48,350 · 27 bills');
    expect(screen.queryByRole('tab', { name: 'Payments received' })).not.toBeInTheDocument();
  });

  it('"Paisay lo" needs customer.credit.collect and opens the existing collection dialog; Ledger opens the customer ledger', async () => {
    stubApi(dueRoutes());
    const user = userEvent.setup();
    renderDue();
    await user.click(await screen.findByRole('button', { name: 'Paisay lo: Faisal Store' }));
    expect(await screen.findByTestId('collection-dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Ledger: Faisal Store' }));
    expect(await screen.findByRole('table', { name: 'Ledger entries' })).toBeInTheDocument();
  });

  it('an unpaid order only: "Paisay lo" opens its own payment, never a collection (it would become an advance)', async () => {
    stubApi(withDues('0.00', [OPEN_ORDER]));
    const onPay = vi.fn();
    const user = userEvent.setup();
    renderDue(CASHIER, { canPay: true, onPay });
    await user.click(await screen.findByRole('button', { name: 'Paisay lo: Faisal Store' }));
    expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ id: 'o77' }));
    expect(screen.queryByTestId('collection-dialog')).not.toBeInTheDocument();
  });

  it('several dues: the cashier picks one; with the rider his return; an approval waiting cannot be taken', async () => {
    const out: DueOpenOrder = { ...OPEN_ORDER, id: 'o78', token_no: 8, payment_state: 'WITH_RIDER', rider_id: 'r1' };
    stubApi(withDues('500.00', [OPEN_ORDER, out, { ...OPEN_ORDER, id: 'o79', token_no: 9, payment_state: 'APPROVAL_PENDING' }]));
    const [onPay, onReceive, onCollected] = [vi.fn(), vi.fn(), vi.fn()];
    const user = userEvent.setup();
    renderDue(CASHIER, { canPay: true, onPay, onReceive, onCollected });
    const pick = async (name: RegExp) => {
      await user.click(await screen.findByRole('button', { name: 'Paisay lo: Faisal Store' }));
      const button = within(screen.getByRole('dialog', { name: 'Paisay lo · Faisal Store' })).getByRole('button', { name });
      if (button.hasAttribute('disabled')) return false;
      await user.click(button);
      return true;
    };
    expect(await pick(/^Paisay lo: Token 8 .*with the rider/)).toBe(true);
    expect(onReceive).toHaveBeenCalledWith('r1', 'o78');
    expect(await pick(/^Paisay lo: Token 7 /)).toBe(true);
    expect(onPay).toHaveBeenCalledWith(expect.objectContaining({ id: 'o77' }));
    expect(await pick(/^Paisay lo: Udhaar/)).toBe(true);
    expect(await screen.findByTestId('collection-dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(await pick(/^Paisay lo: Token 9 .*waiting for approval/)).toBe(false);
  });

  it('an unpaid order without an open shift: no "Paisay lo"; an order without a customer can be paid too', async () => {
    stubApi(withDues('0.00', [{ ...OPEN_ORDER, customer_id: null }], null));
    const onPay = vi.fn();
    const { unmount } = renderDue(CASHIER, { canPay: false, onPay });
    await screen.findByTestId('due-row-none');
    expect(screen.queryByRole('button', { name: /^Paisay lo/ })).not.toBeInTheDocument();
    unmount();
    renderDue(CASHIER, { canPay: true, onPay });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Paisay lo: Without a customer' }));
    expect(onPay).toHaveBeenCalledTimes(1);
  });

  it('the list to pick from closes for good when its row is gone (paid elsewhere)', async () => {
    let rows = [{ ...BY_CUSTOMER.rows[0]!, credit_due: '500.00', unpaid_orders: [OPEN_ORDER] }];
    stubApi(dueRoutes({ 'GET /api/pos/due-orders': () => json({ ...BY_CUSTOMER, rows }) }));
    const user = userEvent.setup();
    const props = { print: () => {}, canPay: true, onPay: vi.fn() };
    let again: () => void = () => {};
    function Counter() {
      const [key, setKey] = useState(1);
      again = () => act(() => setKey(value => value + 1));
      return <DueOrders {...props} refreshKey={key} />;
    }
    renderWithAuth(<Counter />, { role: 'CASHIER', permissions: CASHIER });
    customerWise();
    await user.click(await screen.findByRole('button', { name: 'Paisay lo: Faisal Store' }));
    expect(screen.getByRole('dialog', { name: 'Paisay lo · Faisal Store' })).toBeInTheDocument();
    const shown = rows;
    rows = [];
    again();
    expect(await screen.findByText('Nothing is due')).toBeInTheDocument();
    rows = shown;
    again();
    await screen.findByTestId('due-row-cu1');
    expect(screen.queryByRole('dialog', { name: 'Paisay lo · Faisal Store' })).not.toBeInTheDocument();
  });

  it('on the Counter: an unpaid order opens the payment window, one with a rider his return; a collection reads the drawer again', async () => {
    const out: DueOpenOrder = { ...OPEN_ORDER, id: 'o78', token_no: 8, payment_state: 'WITH_RIDER', rider_id: 'r1' };
    const api = stubApi(
      payRoutes(
        {
          ...withDues('500.00', [OPEN_ORDER, out]),
          'GET /api/pos/riders/r1/outstanding': () => json(outstanding()),
          'POST /api/pos/customers/cu1/collections': () => json({ collection: collection(), receipt: COLLECTION_RECEIPT, customer: customerDetail({ id: 'cu1', name: 'Faisal Store' }) }, 201),
        },
        payStart({ riders: [IMRAN] }),
      ),
    );
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(screen.getByRole('tab', { name: 'Due orders' }));
    customerWise();
    const pick = async (name: RegExp) => {
      await user.click(await screen.findByRole('button', { name: 'Paisay lo: Faisal Store' }));
      await user.click(within(screen.getByRole('dialog', { name: 'Paisay lo · Faisal Store' })).getByRole('button', { name }));
    };
    await pick(/^Paisay lo: Token 7 /);
    expect(await screen.findByRole('dialog', { name: /^Pay · Token 7/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await pick(/^Paisay lo: Token 8 /);
    expect(await screen.findByRole('dialog', { name: /^Imran/ })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await pick(/^Paisay lo: Udhaar/);
    const collecting = within((await screen.findByTestId('collection-dialog')).closest('dialog')!);
    await user.type(collecting.getByLabelText(/^Amount(?! given)/), '500');
    await user.type(collecting.getByLabelText(/^Amount given/), '500');
    const before = api.calls('GET', '/api/pos/shifts/current').length;
    await user.click(collecting.getByRole('button', { name: /^Receive Rs 500/ }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/shifts/current').length).toBeGreaterThan(before));
  });

  it('without customer.credit.collect there is no "Paisay lo" (Ledger stays)', async () => {
    stubApi(dueRoutes());
    renderDue(without('customer.credit.collect'));
    expect(await screen.findByRole('button', { name: 'Ledger: Faisal Store' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Paisay lo/ })).not.toBeInTheDocument();
  });

  it('loading, error (retry) and empty states', async () => {
    let fail = true;
    stubApi(
      dueRoutes({
        'GET /api/pos/due-orders': () => (fail ? apiError(500, 'INTERNAL') : json({ ...BY_CUSTOMER, rows: [], total: { orders: 0, amount_due: '0.00' } })),
      }),
    );
    const user = userEvent.setup();
    renderDue();
    expect(screen.getByText('Loading due orders…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the due orders")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getAllByRole('button', { name: /Try again|Retry/ })[0]!);
    expect(await screen.findByText('Nothing is due')).toBeInTheDocument();
  });

  it('row labels per group', () => {
    expect(dueRowLabel('order_type', { key: null, label: null })).toBe('Opening balance');
    expect(dueRowLabel('customer_type', { key: 'INDIVIDUAL', label: 'INDIVIDUAL' })).toBe('Individual');
  });
});

// --- Dispatcher (2.8) -----------------------------------------------------------------------------------------------
function dOrder(overrides: Partial<DispatcherOrder> = {}): DispatcherOrder {
  return {
    handover_id: 'h1', slip_id: 's17', slip_number: 17, order_id: 'o9', order_number: 1047, token_no: 12, order_type: 'DELIVERY',
    customer_name: 'Usman', customer_phone: '0300-1234567', delivery_address: 'Street 7, Nipa', area: { id: 'ar1', name: 'Gulberg', name_ur: null },
    placed_at: '2026-12-18T07:40:00.000Z', ready_at: '2026-12-18T07:58:00.000Z', handed_at: '2026-12-18T08:01:00.000Z', delivered_at: null, delivered_by_name: null,
    due_at: '2026-12-18T08:46:00.000Z', back_at: null, closed_at: null,
    status: 'OUT', late: false, late_minutes: 0, round_trip_minutes: null, delivery_minutes: null,
    paid_before: false, amount: '1680.00', to_collect: '1680.00', credit_amount: '0.00', carried: false,
    ...overrides,
  };
}
function dRider(overrides: Partial<DispatcherRider> = {}): DispatcherRider {
  return {
    rider: { id: 'r1', name: 'Imran', phone: '0300-2223334', active: true }, state: 'OUT', trips: 6, avg_round_trip_minutes: 24,
    orders_due: '1680.00', change_out: '1000.00', outstanding: '2680.00', orders: [dOrder()],
    ...overrides,
  };
}
const DISPATCH: DispatcherData = {
  business_day_id: 'day1', business_date: '2026-12-18', day_open: true,
  riders: [
    dRider({
      rider: { id: 'r2', name: 'Asif', phone: '0301-5556667', active: true }, state: 'LATE', trips: 4, avg_round_trip_minutes: 31,
      orders: [dOrder({ handover_id: 'h2', order_id: 'o11', order_number: 1043, token_no: 11, late: true, late_minutes: 8, delivered_at: '2026-12-18T07:58:00.000Z', customer_name: 'Faisal Store', customer_phone: null, credit_amount: '4100.00', to_collect: '0.00' })],
    }),
    dRider(),
    dRider({
      rider: { id: 'r3', name: 'Kamran', phone: '0302-7778889', active: true }, state: 'BACK', trips: 5, avg_round_trip_minutes: 22, outstanding: '0.00',
      orders: [dOrder({ handover_id: 'h3', order_id: 'o7', order_number: 1030, token_no: 7, status: 'SETTLED', back_at: '2026-12-18T07:36:00.000Z', round_trip_minutes: 28, paid_before: false, to_collect: '0.00' })],
    }),
  ],
  avg_delivery_minutes: 26, delivered_count: 9, riders_out: 2, riders_back: 1, server_time: '2026-12-18T08:20:00.000Z',
};

function dispatchRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/dispatcher': () => json(DISPATCH),
    'GET /api/pos/orders/handover-candidates': () => json([ROW_DELIVERY]),
    ...routes,
  };
}

function renderDispatcher({ canMarkDelivered = true, onRiderOut = vi.fn(), onRiderBack = vi.fn(), onReturn = vi.fn() } = {}) {
  renderWithAuth(
    <Dispatcher
      dayId="day1"
      now={Date.parse('2026-12-18T08:20:00.000Z')}
      offsetMs={0}
      canMarkDelivered={canMarkDelivered}
      canReprint
      print={() => {}}
      receiptText={{ header: null, footer: null }}
      onRiderOut={onRiderOut}
      onRiderBack={onRiderBack}
      onReturn={onReturn}
    />,
    { role: 'CASHIER' },
  );
  return { onRiderOut, onRiderBack };
}

describe('Dispatcher (2.8)', () => {
  it('header, legend, one card per rider (state, avg, trips, money with him) and order cards with their times', async () => {
    const api = stubApi(dispatchRoutes());
    renderDispatcher();
    expect(await screen.findByTestId('dispatch-head')).toHaveTextContent('Avg delivery 26 min (9 delivered) · 2 riders out · 1 back');
    expect(api.calls('GET', '/api/pos/dispatcher')[0]!.url.searchParams.get('day_id')).toBe('day1');
    expect(screen.getByTestId('dispatch-legend')).toHaveTextContent('OT = order time');
    const asif = screen.getByTestId('dispatch-rider-r2');
    expect(within(asif).getByText('Late')).toBeInTheDocument();
    expect(screen.getByTestId('dispatch-rider-r1')).toHaveTextContent('Avg 24 min · 6 trips · with him Rs 2,680');
    const kamran = screen.getByTestId('dispatch-order-h3');
    const times = within(kamran).getByTestId('dispatch-times');
    expect(within(times).getByText('28 min')).toBeInTheDocument();
    expect(times.querySelector('[data-time="OT"]')!.textContent).toMatch(/^\d{1,2}:\d{2}/);
    expect(times.querySelector('[data-time="Delivered"]')).toHaveTextContent('—');
    expect(within(kamran).getByTestId('dispatch-money')).toHaveTextContent('Received');
    // Bug 35: the address in full on a line of its own.
    expect(within(kamran).getByTestId('dispatch-address')).toHaveTextContent(/^Street 7, Nipa$/);
    expect(within(kamran).getByTestId('dispatch-address')).not.toHaveClass('truncate');
  });

  it('just past the due time (late, 0 whole minutes) shows "+1 min late"', async () => {
    const justLate: DispatcherData = { ...DISPATCH, riders: [dRider({ orders: [dOrder({ handover_id: 'h9', late: true, late_minutes: 0 })] })] };
    stubApi(dispatchRoutes({ 'GET /api/pos/dispatcher': () => json(justLate) }));
    renderDispatcher();
    const card = await screen.findByTestId('dispatch-order-h9');
    expect(within(card).getByTestId('dispatch-late')).toHaveTextContent('+1 min late');
  });

  it('a late order is red: card border and "+8 min late"; on time is green', async () => {
    stubApi(dispatchRoutes());
    renderDispatcher();
    const late = await screen.findByTestId('dispatch-order-h2');
    expect(late).toHaveAttribute('data-late', 'true');
    expect(within(late).getByTestId('dispatch-late')).toHaveTextContent('+8 min late');
    expect(within(late).getByTestId('dispatch-late')).toHaveClass('text-danger-700');
    expect(within(late).getByTestId('dispatch-money')).toHaveTextContent('Udhaar Rs 4,100');
    const fresh = screen.getByTestId('dispatch-order-h1');
    expect(fresh).not.toHaveAttribute('data-late');
    expect(within(fresh).getByTestId('dispatch-late')).toHaveClass('text-success-700');
    expect(within(fresh).getByTestId('dispatch-money')).toHaveTextContent('Collect Rs 1,680');
  });

  it('Delivered only while OUT and not yet delivered, with pos.delivery.handover', async () => {
    stubApi(dispatchRoutes());
    renderDispatcher();
    const out = await screen.findByTestId('dispatch-order-h1');
    expect(within(out).getByRole('button', { name: 'Delivered: Token 12' })).toBeInTheDocument();
    expect(within(screen.getByTestId('dispatch-order-h2')).queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('dispatch-order-h3')).queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('dispatch-order-h3')).queryByRole('button', { name: /^Paisay lo/ })).not.toBeInTheDocument();
  });

  it('no Delivered without pos.delivery.handover', async () => {
    stubApi(dispatchRoutes());
    renderDispatcher({ canMarkDelivered: false });
    await screen.findByTestId('dispatch-order-h1');
    expect(screen.queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
  });

  it('Delivered posts once with an Idempotency-Key and shows the delivered time', async () => {
    const api = stubApi(
      dispatchRoutes({
        'POST /api/pos/rider-handovers/h1/delivered': () => json({ handover: handover({ id: 'h1', delivered_at: '2026-12-18T08:15:00.000Z', delivered_by_name: 'Sana' }) }),
      }),
    );
    const user = userEvent.setup();
    renderDispatcher();
    const out = await screen.findByTestId('dispatch-order-h1');
    await user.click(within(out).getByRole('button', { name: 'Delivered: Token 12' }));
    await waitFor(() => expect(within(out).queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/rider-handovers/h1/delivered')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/rider-handovers/h1/delivered')[0]!.body).toEqual({});
    expect(headersOf(api, 'POST', '/api/pos/rider-handovers/h1/delivered')[0]!['Idempotency-Key']).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(out.querySelector('[data-time="Delivered"]')!.textContent).not.toBe('—');
  });

  it('a 409 HANDOVER_ALREADY_DELIVERED / HANDOVER_NOT_OUT is shown', async () => {
    let code = 'HANDOVER_ALREADY_DELIVERED';
    stubApi(dispatchRoutes({ 'POST /api/pos/rider-handovers/h1/delivered': () => apiError(409, code) }));
    const user = userEvent.setup();
    renderDispatcher();
    const button = await screen.findByRole('button', { name: 'Delivered: Token 12' });
    await user.click(button);
    expect(await screen.findByText(/already marked delivered/)).toBeInTheDocument();
    code = 'HANDOVER_NOT_OUT';
    await user.click(screen.getByRole('button', { name: 'Delivered: Token 12' }));
    expect(await screen.findByText(/no longer out with the rider/)).toBeInTheDocument();
  });

  it('Call and WhatsApp links from the customer phone; hidden without a phone', async () => {
    stubApi(dispatchRoutes());
    renderDispatcher();
    const out = await screen.findByTestId('dispatch-order-h1');
    expect(within(out).getByRole('link', { name: 'Call: Token 12' })).toHaveAttribute('href', 'tel:03001234567');
    const whatsapp = within(out).getByRole('link', { name: 'WhatsApp: Token 12' });
    expect(whatsapp).toHaveAttribute('href', 'https://wa.me/923001234567');
    expect(whatsapp).toHaveAttribute('target', '_blank');
    expect(whatsapp).toHaveAttribute('rel', 'noopener noreferrer');
    const noPhone = screen.getByTestId('dispatch-order-h2');
    expect(within(noPhone).queryByRole('link')).not.toBeInTheDocument();
  });

  it('phone helpers', () => {
    expect(whatsappHref('0300 1234567')).toBe('https://wa.me/923001234567');
    expect(whatsappHref('+92 300 1234567')).toBe('https://wa.me/923001234567');
    expect(whatsappHref('0092-300-1234567')).toBe('https://wa.me/923001234567');
    expect(whatsappHref('042-35761234')).toBeNull();
    expect(whatsappHref(null)).toBeNull();
    expect(telHref('+92 300 1234567')).toBe('tel:+923001234567');
    expect(telHref('')).toBeNull();
  });

  it('Paisay lo opens the rider\'s receive; the waiting list has "Rider out"', async () => {
    stubApi(dispatchRoutes());
    const user = userEvent.setup();
    const { onRiderOut, onRiderBack } = renderDispatcher();
    await user.click(await screen.findByRole('button', { name: 'Paisay lo: Token 12' }));
    expect(onRiderBack).toHaveBeenCalledWith({ id: 'r1', name: 'Imran' });
    const waiting = await screen.findByTestId('dispatch-waiting-o9');
    expect(screen.getByRole('heading', { name: 'Ready, rider ka intezar (1)' })).toBeInTheDocument();
    // The customer's name has a line of its own and is never cut.
    const name = within(waiting).getByText(ROW_DELIVERY.customer_name!);
    expect(name).toHaveClass('basis-full');
    expect(name).not.toHaveClass('truncate');
    await user.click(within(waiting).getByRole('button', { name: 'Rider out: Token 23' }));
    expect(onRiderOut).toHaveBeenCalledWith(expect.objectContaining({ id: 'o9' }));
  });

  it('UI Counter 8: "Rider wapas" while he is out; after it the time, no Delivered, and "Paisay lo" stays', async () => {
    const back = dOrder({ handover_id: 'h7', token_no: 17, back_at: '2026-12-18T08:30:00.000Z', round_trip_minutes: 29 });
    const riders = [dRider(), dRider({ rider: { id: 'r7', name: 'Bilal', phone: '0300-7', active: true }, state: 'BACK', orders: [back] })];
    stubApi(dispatchRoutes({ 'GET /api/pos/dispatcher': () => json({ ...DISPATCH, riders }) }));
    const onReturn = vi.fn();
    renderDispatcher({ onReturn });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Rider wapas: Imran' }));
    expect(onReturn).toHaveBeenCalledWith({ id: 'r1', name: 'Imran' });
    expect(screen.queryByRole('button', { name: 'Rider wapas: Bilal' })).not.toBeInTheDocument();
    const card = within(screen.getByTestId('dispatch-order-h7'));
    expect(card.queryByRole('button', { name: /^Delivered/ })).not.toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Paisay lo: Token 17' })).toBeInTheDocument();
  });

  it('a live POS_RIDER row re-reads the dispatcher (debounced), no reload', async () => {
    const api = stubApi(dispatchRoutes());
    renderDispatcher();
    await screen.findByTestId('dispatch-order-h1');
    expect(api.calls('GET', '/api/pos/dispatcher')).toHaveLength(1);
    act(() => {
      dispatchLiveData({ type: 'POS_RIDER', id: 'r1', version: '9', fields: {} } as never);
    });
    await waitFor(() => expect(api.calls('GET', '/api/pos/dispatcher')).toHaveLength(2), { timeout: DISPATCHER_LIVE_DEBOUNCE_MS + 1000 });
    expect(screen.getByTestId('dispatch-order-h1')).toBeInTheDocument();
  });

  it('loading, error and empty states', async () => {
    stubApi(dispatchRoutes({ 'GET /api/pos/dispatcher': () => apiError(500, 'INTERNAL') }));
    renderDispatcher();
    expect(screen.getByText('Loading the dispatcher…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the dispatcher")).toBeInTheDocument();
  });

  it('empty: no rider out today', async () => {
    stubApi(dispatchRoutes({ 'GET /api/pos/dispatcher': () => json({ ...DISPATCH, riders: [] }), 'GET /api/pos/orders/handover-candidates': () => json([]) }));
    renderDispatcher();
    expect(await screen.findByText('No rider out today')).toBeInTheDocument();
    expect(await screen.findByText('No order is waiting for a rider.')).toBeInTheDocument();
  });
});

// --- Done orders actions (2.4) --------------------------------------------------------------------------------------
const PAID = listRow({
  id: 'o9', order_number: 1043, token_no: 23, kitchen_status: 'DONE', payment_state: 'PAID', bill_id: 'b1201', bill_number: 1201,
  paid_at: '2026-12-13T10:20:00.000Z', grand_total: '2550.00', paid: '2550.00', due: '0.00',
});
const UNPAID = listRow({ id: 'o1', order_number: 1041, token_no: 21, kitchen_status: 'IN_KITCHEN', grand_total: '4300.00', due: '4300.00' });
const HISTORY: OrderHistory = {
  order_id: 'o1', order_number: 1041, server_time: '2026-12-13T12:00:00.000Z',
  events: [
    { at: '2026-12-13T07:41:00.000Z', kind: 'ORDER_CREATED', by_name: 'Ali', counter_name: 'Counter 1', department_name: null, details: { batch_no: 1, lines: [{ item_name: 'Chicken Biryani', size_name: 'Full', quantity: 2 }, { item_name: 'Raita', size_name: '', quantity: 1 }] } },
    { at: '2026-12-13T07:52:00.000Z', kind: 'TICKET_READY', by_name: 'Kashif', counter_name: null, department_name: 'Biryani', details: { lines: [] } },
    { at: '2026-12-13T08:01:00.000Z', kind: 'RIDER_DELIVERED', by_name: 'Sana', counter_name: null, department_name: null, details: { rider_name: 'Imran' } },
    { at: '2026-12-13T08:20:00.000Z', kind: 'REFUNDED', by_name: 'Raza', counter_name: 'Counter 1', department_name: null, details: { refund_number: 4, amount: '300.00', reason: 'Cold food' } },
  ],
};

function renderDone(props: Partial<Parameters<typeof DoneOrders>[0]> = {}) {
  const onView = vi.fn();
  renderWithAuth(
    <DoneOrders
      day={null}
      options={{ methods: [], tables: [], waiters: [], riders: null, areas: [], items: [] }}
      myShift={null}
      canListShifts={false}
      canExport={false}
      canReprint
      print={() => {}}
      canPay
      onPay={() => {}}
      onView={onView}
      {...props}
    />,
    { role: 'CASHIER' },
  );
  return { onView };
}
function doneRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/orders': () => json([UNPAID, PAID]),
    'GET /api/pos/orders/summary': () => json(SUMMARY),
    ...routes,
  };
}
const menuOf = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(screen.getByRole('button', { name }));
  return within(screen.getByRole('menu'))
    .getAllByRole('menuitem')
    .map(item => item.textContent);
};

describe('Done orders: Item history, Refund, Edit order (2.4)', () => {
  it('Item history shows the events with readable labels, times and who', async () => {
    const api = stubApi(doneRoutes({ 'GET /api/pos/orders/o1/history': () => json(HISTORY) }));
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o1');
    await user.click(screen.getByRole('button', { name: 'Actions: Token 21 #1041' }));
    await user.click(screen.getByRole('menuitem', { name: 'Item history' }));
    const list = await screen.findByRole('list', { name: 'Item history' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent('Order sent · 2 x Chicken Biryani (Full), 1 x Raita');
    expect(items[0]).toHaveTextContent('Ali · Counter 1');
    expect(items[1]).toHaveTextContent('Ready');
    expect(items[1]).toHaveTextContent('Kashif · Biryani');
    expect(items[2]).toHaveTextContent('Delivered · Imran');
    expect(items[3]).toHaveTextContent('Refunded · Refund 4 · Rs 300 · Cold food');
    expect(api.calls('GET', '/api/pos/orders/o1/history')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Item history · #1041 (Takeaway)' })).toBeInTheDocument();
  });

  it('Item history error and empty states', async () => {
    stubApi(doneRoutes({ 'GET /api/pos/orders/o1/history': () => apiError(500, 'INTERNAL') }));
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o1');
    await user.click(screen.getByRole('button', { name: 'Actions: Token 21 #1041' }));
    await user.click(screen.getByRole('menuitem', { name: 'Item history' }));
    expect(await screen.findByText("Couldn't load the history")).toBeInTheDocument();
    expect(historyDetail({ at: '', kind: 'ORDER_DONE', by_name: null, counter_name: null, department_name: null, details: {} })).toBe('');
  });

  it('Edit order and Cancel items only while unpaid; hidden after payment', async () => {
    stubApi(doneRoutes());
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const { onView } = renderDone({ onEdit, canCancel: true });
    await screen.findByTestId('done-row-o1');
    expect(await menuOf(user, 'Actions: Token 21 #1041')).toEqual(expect.arrayContaining(['Edit order', 'Cancel items']));
    await user.click(screen.getByRole('menuitem', { name: 'Edit order' }));
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'o1' }));
    const paidMenu = await menuOf(user, 'Actions: Token 23 #1043');
    expect(paidMenu).not.toContain('Edit order');
    expect(paidMenu).not.toContain('Cancel items');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Actions: Token 21 #1041' }));
    await user.click(screen.getByRole('menuitem', { name: 'Cancel items' }));
    expect(onView).toHaveBeenCalledWith(expect.objectContaining({ id: 'o1' }));
  });

  it('no Edit order without pos.order.create (no onEdit)', async () => {
    stubApi(doneRoutes());
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o1');
    expect(await menuOf(user, 'Actions: Token 21 #1041')).not.toContain('Edit order');
  });

  it('Refund only on a paid order (with the refund right); it opens the existing refund dialog', async () => {
    stubApi(
      doneRoutes({
        'GET /api/pos/orders/o9': () => json(paidPos5Order()),
        'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: {} }),
        'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      }),
    );
    const user = userEvent.setup();
    renderDone({ refund: { mode: 'REQUEST', hasShift: true, openDate: '2026-12-13', onSaved: vi.fn() } });
    await screen.findByTestId('done-row-o1');
    expect(await menuOf(user, 'Actions: Token 21 #1041')).not.toContain('Ask for refund');
    await user.keyboard('{Escape}');
    expect(await menuOf(user, 'Actions: Token 23 #1043')).toContain('Ask for refund');
    await user.click(screen.getByRole('menuitem', { name: 'Ask for refund' }));
    expect(await screen.findByRole('dialog', { name: /^Refund — Bill 1201/ })).toBeInTheDocument();
  });

  it('no Refund item without a refund right', async () => {
    stubApi(doneRoutes());
    const user = userEvent.setup();
    renderDone();
    await screen.findByTestId('done-row-o9');
    expect(await menuOf(user, 'Actions: Token 23 #1043')).not.toContain('Refund');
  });
});
