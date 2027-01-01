import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData } from '../../../lib/live';
import { formatTime } from '../../../lib/format';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { PosPage } from '../order/PosPage';
import { PRINT_ROOT_ID } from '../pay/receipt/print';
import type { PosStart, RiderRow } from '../types';
import { createdOrder, DAY, posStart } from './pos2-fixtures';
import { CARD, GST_EXCL, JAZZ, json, paidOrder, payRoutes, payStart, shiftDetail } from './pos3-fixtures';
import {
  ASLAM,
  brief,
  CUSTOMER_COPY,
  deliveryOrder,
  H1,
  H2,
  H3,
  handover,
  IMRAN,
  outstanding,
  riderReceipt,
  riderRow,
  ROW_DELIVERY,
  ROW_DELIVERY_2,
  slip,
} from './pos4-fixtures';

/* The Counter with POS-4 (docs/engineering/pos-4-contract.md 14.2 – 14.5, 15.3) against the contract's shapes: only fetch is stubbed. */

type Stub = ReturnType<typeof stubApi>;
type User = ReturnType<typeof userEvent.setup>;

function headersOf(stub: Stub, method: string, path: string): Record<string, string>[] {
  return stub.fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(String(input), 'http://localhost');
      return `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url.pathname}` === `${method} ${path}`;
    })
    .map(([, init]) => ((init as RequestInit).headers ?? {}) as Record<string, string>);
}

/** The Counter's start data with riders and a delivery order Ready (plus one in the kitchen). */
function riderStart(overrides: Partial<PosStart> = {}): PosStart {
  return payStart({
    riders: [IMRAN, ASLAM],
    board: { in_kitchen: [ROW_DELIVERY_2], ready: [ROW_DELIVERY], truncated: false },
    ...overrides,
  });
}

function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = riderStart()) {
  return stubApi(
    payRoutes(
      {
        'GET /api/pos/orders/o9': () => json(deliveryOrder()),
        'GET /api/pos/orders/o10': () =>
          json(deliveryOrder({ ...ROW_DELIVERY_2, delivery_area: { id: 'ar2', name: 'DHA', name_ur: null }, area_delivery_charge: '200.00', delivery_charge: '200.00' })),
        'GET /api/pos/shifts/current': () => json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '4850.00' } }) }),
        'GET /api/pos/riders/r1/outstanding': () => json(outstanding()),
        'GET /api/pos/orders/handover-candidates': () => json([]),
        'GET /api/pos/rider-handovers': () => json([]),
        ...routes,
      },
      start,
    ),
  );
}

async function openCounter(role: 'CASHIER' | 'MANAGER' | 'OWNER' = 'CASHIER', permissions?: string[]) {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role, route: '/pos', ...(permissions ? { permissions } : {}) });
  await screen.findByTestId('tile-a1');
  return user;
}

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
async function addPepsi(user: User, times = 1) {
  await user.click(category(/^Drinks/));
  for (let i = 0; i < times; i += 1) await user.click(screen.getByTestId('tile-a2'));
}
async function fillDelivery(user: User) {
  await user.selectOptions(within(cart()).getByRole('combobox', { name: 'Order type' }), 'DELIVERY');
  // Mahir 1.2 (contract 6.6): a delivery is linked to a saved customer, picked from the search.
  await user.type(within(cart()).getByLabelText('Customer naam ya phone'), 'Ali');
  await user.click(await screen.findByRole('button', { name: /Ali Khan/ }));
  await user.type(screen.getByLabelText(/^Delivery address/), 'House 4, Street 9');
}
/** Counter v2 Part 1: the delivery area select (option text "Gulberg · Rs 150 · گلبرگ"). */
async function chooseArea(user: User, label: string) {
  const select = screen.getByLabelText(/^Delivery area/);
  const option = within(select).getAllByRole('option').find(entry => entry.textContent?.startsWith(label));
  await user.selectOptions(select, option!);
}
/** The POS_RIDER live row's fields (11.2): the RiderRow without live_version (the event carries the version). */
function riderFields(row: RiderRow): Record<string, unknown> {
  const fields: Partial<RiderRow> = { ...row };
  delete fields.live_version;
  return fields;
}
const dialogOf = (testId: string) => screen.getByTestId(testId).closest('dialog') as HTMLElement;

let printSpy: ReturnType<typeof vi.spyOn>;
let printed: string[];
beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  printed = [];
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(document.getElementById(PRINT_ROOT_ID)?.innerHTML ?? '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Cart: delivery area and charge (14.2)', () => {
  it('Delivery requires an area; the area buttons show the charge and the Urdu name; the delivery line and the tax on the larger base', async () => {
    const api = stub({}, riderStart({ bill_settings: GST_EXCL }));
    const user = await openCounter();
    await addPepsi(user, 2);
    await fillDelivery(user);
    // Counter v2 Part 1: the area is a select next to the address; each option shows the charge and the Urdu name.
    expect(within(screen.getByTestId('area-picker')).getByRole('option', { name: /^Gulberg · Rs 150/ })).toHaveTextContent('گلبرگ');
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    expect(screen.getByText('Choose the delivery area.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);

    await chooseArea(user, 'Gulberg · Rs 150');
    // 240 + 150 = 390; GST 16 % exclusive on the larger base → 62.40; total 452.40.
    expect(screen.getByTestId('cart-delivery')).toHaveTextContent('Delivery charge (Gulberg)');
    expect(screen.getByTestId('cart-delivery')).toHaveTextContent('Rs 150');
    expect(screen.getByTestId('cart-tax')).toHaveTextContent('62.40');
    expect(screen.getByTestId('cart-total')).toHaveTextContent('452.40');
    // Another area takes its own charge.
    await chooseArea(user, 'DHA · Rs 200');
    expect(screen.getByTestId('cart-total')).toHaveTextContent('510.40'); // 440 × 1.16
  });

  it('a delivery charge changed meanwhile (409 DELIVERY_CHARGE_CHANGED) reads start again, shows the new charge and keeps the cart', async () => {
    let starts = 0;
    const changed = { ...riderStart(), delivery_areas: [{ ...riderStart().delivery_areas![0]!, delivery_charge: '180.00' }, riderStart().delivery_areas![1]!] };
    const api = stub({
      'GET /api/pos/start': () => json(++starts === 1 ? riderStart() : changed),
      'POST /api/pos/orders': () => apiError(409, 'DELIVERY_CHARGE_CHANGED', 'changed', { delivery_area: changed.delivery_areas![0] }),
    });
    const user = await openCounter();
    await addPepsi(user);
    await fillDelivery(user);
    await chooseArea(user, 'Gulberg · Rs 150');
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    expect(await screen.findByText(/Gulberg is now Rs 180/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('cart-delivery')).toHaveTextContent('Rs 180'));
    expect(api.calls('GET', '/api/pos/start')).toHaveLength(2);
    expect(screen.getAllByTestId(/^cart-line-/)).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({ delivery_area_id: 'ar1', expected_delivery_charge: '150.00' });
  });

  it('"Change delivery charge" (14.2a): Remove sets 0, above the area is refused on screen, the reason is required; the body sends it and the line says "(changed)"', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DELIVERY' }), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await fillDelivery(user);
    await chooseArea(user, 'Gulberg · Rs 150');
    await user.click(within(screen.getByTestId('cart-delivery')).getByRole('button', { name: 'Change delivery charge' }));
    const dialog = dialogOf('charge-dialog');
    expect(within(dialog).getByTestId('charge-area')).toHaveTextContent('Gulberg · Rs 150');
    const amount = within(dialog).getByLabelText(/^New charge/);
    expect(amount).toHaveFocus();
    await user.type(amount, '200');
    expect(within(dialog).getByText('Not more than Rs 150.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remove (Rs 0)' }));
    expect(amount).toHaveValue('0');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText(/Write the reason/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Old customer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.queryByTestId('charge-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('cart-delivery')).toHaveTextContent('Delivery charge (changed) (Gulberg)');
    expect(screen.getByTestId('cart-delivery')).toHaveTextContent('Rs 0');
    expect(screen.getByTestId('cart-total')).toHaveTextContent('120');
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    await screen.findByText('Token 23 · #1043 sent');
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({
      delivery_area_id: 'ar1',
      expected_delivery_charge: '150.00',
      delivery_charge_change: { delivery_charge: '0.00', reason: 'Old customer' },
    });
  });

  it('without pos.delivery.charge.edit the cart has no "Change delivery charge"', async () => {
    stub();
    const user = await openCounter('CASHIER', defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.charge.edit'));
    await addPepsi(user);
    await fillDelivery(user);
    await chooseArea(user, 'Gulberg · Rs 150');
    expect(within(screen.getByTestId('cart-delivery')).queryByRole('button', { name: 'Change delivery charge' })).not.toBeInTheDocument();
  });
});

describe('Pay later of a delivery order (integration, 19.2 item 5)', () => {
  it('409 BILL_TOTAL_CHANGED carries the delivery charge now: the dialog shows it as "(changed)" with the new total', async () => {
    const unpaid = { ...ROW_DELIVERY, payment_state: 'UNPAID' as const };
    stub(
      {
        'GET /api/pos/orders/unpaid': () => json([unpaid]),
        'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: { ...CUSTOMER_COPY, rider_name: null, delivery_area_name: 'Gulberg', delivery_charge: '150.00' } }),
        'POST /api/pos/orders/o9/payments': () =>
          apiError(409, 'BILL_TOTAL_CHANGED', 'changed', { subtotal: '1700.00', delivery_charge: '100.00', tax: null, total: '1800.00', bill_settings: riderStart().bill_settings }),
      },
      riderStart({ board: { in_kitchen: [], ready: [unpaid], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    await user.click(await screen.findByRole('button', { name: /^Pay Token 23/ }));
    const pay = screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
    expect(await within(pay).findByTestId('pay-figures')).toHaveTextContent('Delivery charge (Gulberg)150');
    await user.type(within(pay).getByLabelText('Amount given'), '2000');
    await user.click(within(pay).getByRole('button', { name: /^Pay Rs 1,850/ }));
    await within(pay).findByTestId('pay-error');
    expect(within(pay).getByTestId('pay-figures')).toHaveTextContent('Delivery charge (changed) (Gulberg)100');
    expect(within(pay).getByTestId('pay-total')).toHaveTextContent('Rs 1,800');
  });
});

describe('Order detail: delivery charge change and the rider (14.2a, 14.3)', () => {
  async function openDetail(user: User) {
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Ready/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 23, order 1043' }));
    return screen.findByTestId('delivery-block');
  }

  it('saves with PUT and expected_delivery_charge; DELIVERY_CHARGE_CHANGED shows the new charge and who changed it', async () => {
    let puts = 0;
    const api = stub({
      'PUT /api/pos/orders/o9/delivery-charge': () =>
        ++puts === 1
          ? apiError(409, 'DELIVERY_CHARGE_CHANGED', 'changed', {
              delivery_charge: '120.00',
              changes: [{ change_no: 1, old_charge: '150.00', new_charge: '120.00', reason: 'Near home', changed_by_name: 'Ali', changed_at: '2026-12-13T11:59:00.000Z' }],
            })
          : json(
              deliveryOrder({
                delivery_charge: '100.00',
                live_version: '40',
                delivery_charge_changes: [
                  { change_no: 1, old_charge: '150.00', new_charge: '120.00', reason: 'Near home', changed_by_name: 'Ali', changed_at: '2026-12-13T11:59:00.000Z' },
                  { change_no: 2, old_charge: '120.00', new_charge: '100.00', reason: 'Old customer', changed_by_name: 'Sana Riaz', changed_at: '2026-12-13T12:01:00.000Z' },
                ],
              }),
            ),
    });
    const user = await openCounter();
    const block = await openDetail(user);
    expect(within(block).getByTestId('detail-charge-now')).toHaveTextContent('Rs 150');
    await user.click(within(block).getByRole('button', { name: 'Change delivery charge' }));
    const dialog = dialogOf('charge-dialog');
    await user.type(within(dialog).getByLabelText(/^New charge/), '100');
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Old customer');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/Changed by Ali · Near home/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('charge-now')).toHaveTextContent('Rs 120');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByTestId('charge-dialog')).not.toBeInTheDocument());
    const bodies = api.calls('PUT', '/api/pos/orders/o9/delivery-charge').map(call => call.body);
    expect(bodies[0]).toEqual({ delivery_charge: '100.00', expected_delivery_charge: '150.00', reason: 'Old customer' });
    expect(bodies[1]).toEqual({ delivery_charge: '100.00', expected_delivery_charge: '120.00', reason: 'Old customer' });
    expect(screen.getByTestId('order-delivery-line')).toHaveTextContent('Delivery charge (changed) (Gulberg)');
    expect(screen.getByRole('list', { name: 'Delivery charge changes' })).toHaveTextContent('Delivery charge 120 → 100 · Sana Riaz · Old customer');
  });

  it('hidden without the code, on a paid order and on an order with a rider', async () => {
    let order = deliveryOrder({ payment_state: 'PAID' });
    stub({ 'GET /api/pos/orders/o9': () => json(order) });
    const user = await openCounter();
    let block = await openDetail(user);
    expect(within(block).queryByRole('button', { name: 'Change delivery charge' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    order = deliveryOrder({ payment_state: 'WITH_RIDER', rider_id: 'r1', kitchen_status: 'DONE', rider_handover: brief(H1), live_version: '50' });
    await user.click(screen.getByRole('button', { name: 'Open Token 23, order 1043' }));
    block = await screen.findByTestId('delivery-block');
    await within(block).findByTestId('detail-rider');
    expect(within(block).queryByRole('button', { name: 'Change delivery charge' })).not.toBeInTheDocument();
    expect(within(block).getByTestId('detail-rider')).toHaveTextContent('With Imran · slip 17');
    // No Pay on an order out with a rider (3.8).
    expect(screen.getByTestId('detail-with-rider')).toHaveTextContent('Out with Imran');
    // QA MINOR-4 (22): what the rider collects, beside the rider.
    expect(screen.getByTestId('detail-with-rider')).toHaveTextContent('Out with Imran · Collect Rs 1,850 — the rider pays at any POS');
    expect(within(screen.getByTestId('payment-block')).queryByRole('button', { name: 'Pay' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    // UI Counter 8: he is back, the bill still with him.
    order = { ...order, rider_handover: brief({ ...H1, returned_at: '2026-12-13T12:05:00.000Z' }), live_version: '51' };
    await user.click(screen.getByRole('button', { name: 'Open Token 23, order 1043' }));
    await waitFor(() => expect(screen.getByTestId('detail-with-rider')).toHaveTextContent(/^With Imran \(wapas .*\) · Collect Rs 1,850/));
    expect(screen.getByTestId('detail-rider')).not.toHaveTextContent('due');
  });

  it('review fix MINOR-1 (22): without pos.rider.view the hand-over is only { rider_id, status }: "With a rider", no slip or amount', async () => {
    const permissions = defaultPermissions('CASHIER').filter(code => !code.startsWith('pos.rider') && code !== 'pos.delivery.handover');
    let order = deliveryOrder({ payment_state: 'WITH_RIDER', rider_id: 'r1', kitchen_status: 'DONE', rider_handover: { rider_id: 'r1', status: 'OUT' }, live_version: '50' });
    stub({ 'GET /api/pos/orders/o9': () => json(order) }, riderStart({ riders: [] }));
    const user = await openCounter('CASHIER', permissions);
    let block = await openDetail(user);
    const rider = await within(block).findByTestId('detail-rider');
    expect(rider).toHaveTextContent('With a rider — the rider pays at any POS.');
    expect(rider).not.toHaveTextContent(/slip|collect|Imran/);
    expect(screen.getByTestId('detail-with-rider')).toHaveTextContent('Out with a rider');
    expect(within(block).queryByRole('button', { name: 'Change delivery charge' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    order = deliveryOrder({ payment_state: 'PAID', rider_id: 'r1', kitchen_status: 'DONE', rider_handover: { rider_id: 'r1', status: 'SETTLED' }, live_version: '51' });
    await user.click(screen.getByRole('button', { name: 'Open Token 23, order 1043' }));
    block = await screen.findByTestId('delivery-block');
    expect(await within(block).findByTestId('detail-rider')).toHaveTextContent('Delivered by a rider.');
  });

  it('without pos.delivery.charge.edit the order detail has no "Change delivery charge"', async () => {
    stub();
    const user = await openCounter('CASHIER', defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.charge.edit'));
    const block = await openDetail(user);
    expect(within(block).queryByRole('button', { name: 'Change delivery charge' })).not.toBeInTheDocument();
  });

  it('a delivery order offers "Hand over to rider" first and "Customer collected (Done)" second', async () => {
    stub();
    const user = await openCounter();
    await openDetail(user);
    const dialog = screen.getByTestId('order-detail').closest('dialog') as HTMLElement;
    expect(within(dialog).getByRole('button', { name: 'Hand over to rider' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Customer collected (Done)' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Hand over to rider' }));
    expect(await screen.findByTestId('handover-dialog')).toBeInTheDocument();
  });

  it('an order cancelled whole is not offered to a rider, and its delivery charge counts 0', async () => {
    const figures = { items_total: '1700.00', cancelled_total: '1700.00', discount_total: '0.00', delivery_charge: '0.00', tax: null, bill_total: '0.00', refunded_total: '0.00', refundable: '0.00' };
    stub({ 'GET /api/pos/orders/o9': () => json(deliveryOrder({ payment_state: 'CANCELLED', kitchen_status: 'DONE', live_version: '60', figures })) });
    const user = await openCounter();
    await openDetail(user);
    const dialog = screen.getByTestId('order-detail').closest('dialog') as HTMLElement;
    expect(within(dialog).queryByRole('button', { name: 'Hand over to rider' })).not.toBeInTheDocument();
    expect(screen.getByTestId('order-delivery-line')).toHaveTextContent(/\(Gulberg\)0$/);
  });
});

describe('Hand-over dialog (14.3)', () => {
  async function openHandover(user: User) {
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Ready/ }));
    await user.click(screen.getByRole('button', { name: 'Hand over Token 23 to a rider' }));
    const dialog = dialogOf('handover-dialog');
    await within(dialog).findByText('Collect Rs 1,850');
    return dialog;
  }
  const answer = () =>
    json(
      {
        slip: slip({ handovers: [H1, H2], orders_due: '2900.00' }),
        rider: riderRow({ ...IMRAN, live_version: '9' }),
        orders: [
          { ...ROW_DELIVERY, kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', live_version: '40' },
          { ...ROW_DELIVERY_2, kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', live_version: '41' },
        ],
        customer_bills: [CUSTOMER_COPY, { ...CUSTOMER_COPY, order_number: 1044, token_no: 24 }],
      },
      201,
    );

  it('rider picker with what each owes; other orders added; change quick buttons and the drawer limit; bring back and back by; one POST with an Idempotency-Key; the slip and the customer copies print once', async () => {
    const api = stub({ 'POST /api/pos/riders/r1/handovers': answer });
    const user = await openCounter();
    const dialog = await openHandover(user);
    expect(within(dialog).getByTestId('rider-r1')).toHaveTextContent('owes Rs 3,900 · 2 out');
    expect(within(dialog).getByTestId('rider-r2')).toHaveTextContent('nothing out');
    // UI Counter 8: back, his money still with him.
    act(() => dispatchLiveData({ type: 'POS_RIDER', id: 'r2', version: '8', op: 'UPSERT', fields: { ...riderFields(ASLAM), out_orders: 1, orders_due: '850.00', outstanding: '850.00', returned_at: '2026-12-13T12:05:00.000Z' } }));
    await waitFor(() => expect(within(dialog).getByTestId('rider-r2')).toHaveTextContent('owes Rs 850 · wapas'));
    // Riders by name (no rider used on this device yet): Aslam first, focused.
    expect(within(dialog).getByTestId('rider-r2')).toHaveFocus();
    await user.click(within(dialog).getByTestId('rider-r2'));
    expect(within(dialog).queryByTestId('handover-returns')).not.toBeInTheDocument();
    await user.click(within(dialog).getByTestId('rider-r1'));
    // UI Counter 8: he is still written as out; this hand-over writes his return.
    expect(within(dialog).getByTestId('handover-returns')).toHaveTextContent(/Imran abhi bahar likha hai \(2 orders, .* se\).*Rs 3,900/);
    // The other delivery order of the day (in the kitchen) is offered; ticking it reads its charge.
    await user.click(within(dialog).getByRole('checkbox', { name: 'Hand over Token 24 · #1044' }));
    expect(await within(within(dialog).getByTestId('handover-order-o10')).findByText('Collect Rs 1,050')).toBeInTheDocument();
    expect(within(dialog).getByTestId('handover-order-o10')).toHaveTextContent('Kitchen has not pressed Ready');
    expect(within(dialog).getByRole('button', { name: 'Hand over & print' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: /Hand over anyway/ }));

    expect(within(dialog).getByTestId('handover-drawer')).toHaveTextContent('From my drawer (Rs 4,850 in drawer)');
    await user.type(within(dialog).getByLabelText(/^Change given/), '5000');
    expect(within(dialog).getByText('Not more than your drawer (Rs 4,850).')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Hand over & print' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Rs 1,000' }));
    const bringBack = within(dialog).getByTestId('handover-bring-back');
    expect(bringBack).toHaveTextContent('Imran brings back');
    expect(bringBack).toHaveTextContent('Rs 3,900');
    expect(bringBack).toHaveTextContent(/back by \d\d:\d\d/);

    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    await waitFor(() => expect(screen.queryByTestId('handover-dialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/riders/r1/handovers')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/riders/r1/handovers')[0]!.body).toEqual({ order_ids: ['o9', 'o10'], change_amount: '1000.00', confirm_not_ready: true });
    expect(headersOf(api, 'POST', '/api/pos/riders/r1/handovers')[0]!['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain('RIDER SLIP 17');
    expect(printed[0]!.match(/data-testid="customer-copy"/g)).toHaveLength(2);
    expect(printed[0]).toContain('PAY THE RIDER (Imran)');
    expect(await screen.findByText('Handed to Imran · slip 17')).toBeInTheDocument();
    // The orders left Ready (Done, with the rider) from the answer's rows, without a reload.
    expect(screen.queryByTestId('board-row-o9')).not.toBeInTheDocument();
  });

  it('without an open shift the change field is hidden ("Open your shift to give change") and no change is sent', async () => {
    const api = stub({ 'POST /api/pos/riders/r1/handovers': answer }, riderStart({ my_shift: null }));
    const user = await openCounter();
    const dialog = await openHandover(user);
    expect(within(dialog).getByTestId('handover-no-shift')).toHaveTextContent('Open your shift to give change.');
    expect(within(dialog).queryByLabelText(/^Change given/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByTestId('rider-r1'));
    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/riders/r1/handovers')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/riders/r1/handovers')[0]!.body).toEqual({ order_ids: ['o9'] });
    expect(api.calls('GET', '/api/pos/shifts/current')).toHaveLength(0);
  });

  it('a lost answer shows Retry, which sends the same key and body', async () => {
    let posts = 0;
    const api = stub({
      'POST /api/pos/riders/r1/handovers': () => {
        posts += 1;
        if (posts === 1) throw new TypeError('Failed to fetch');
        return answer();
      },
    });
    const user = await openCounter();
    const dialog = await openHandover(user);
    await user.click(within(dialog).getByTestId('rider-r1'));
    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByTestId('handover-dialog')).not.toBeInTheDocument());
    const calls = api.calls('POST', '/api/pos/riders/r1/handovers');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.body).toEqual(calls[0]!.body);
    const keys = headersOf(api, 'POST', '/api/pos/riders/r1/handovers').map(headers => headers['Idempotency-Key']);
    expect(keys[1]).toBe(keys[0]);
  });

  it('409 ORDER_NOT_READY asks for the PKQ-31 confirmation and sends again with confirm_not_ready (a new key)', async () => {
    let posts = 0;
    const api = stub({
      'POST /api/pos/riders/r1/handovers': () =>
        ++posts === 1
          ? apiError(409, 'ORDER_NOT_READY', 'not ready', { orders: [{ order_id: 'o9', tickets: [{ id: 'tk1', department_name: 'Pizza', batch_no: 1, lines_not_ready: 1 }] }] })
          : answer(),
    });
    const user = await openCounter();
    const dialog = await openHandover(user);
    await user.click(within(dialog).getByTestId('rider-r1'));
    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    expect(await within(dialog).findByText(/Confirm to hand them over anyway/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('handover-order-o9')).toHaveTextContent('(Pizza)');
    expect(within(dialog).getByRole('button', { name: 'Hand over & print' })).toBeDisabled();
    await user.click(within(dialog).getByRole('checkbox', { name: /Hand over anyway/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/riders/r1/handovers')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/riders/r1/handovers')[1]!.body).toEqual({ order_ids: ['o9'], confirm_not_ready: true });
    const keys = headersOf(api, 'POST', '/api/pos/riders/r1/handovers').map(headers => headers['Idempotency-Key']);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('review fix Nit-2 (22): the day\'s Done delivery orders not handed over yet (from the server) are offered too; a takeaway, one with a rider or the board\'s own row are not repeated', async () => {
    const DONE_DELIVERY = { ...ROW_DELIVERY_2, id: 'o11', order_number: 1045, token_no: 25, kitchen_status: 'DONE' as const, done_at: '2026-12-13T11:30:00.000Z', live_version: '30' };
    const api = stub({
      'GET /api/pos/orders/handover-candidates': () =>
        json([
          ROW_DELIVERY,
          DONE_DELIVERY,
          { ...DONE_DELIVERY, id: 'o12', token_no: 26, order_number: 1046, order_type: 'TAKEAWAY' },
          { ...DONE_DELIVERY, id: 'o13', token_no: 27, order_number: 1047, rider_id: 'r2', payment_state: 'WITH_RIDER' },
        ]),
      'GET /api/pos/orders/o11': () => json(deliveryOrder({ ...DONE_DELIVERY, delivery_area: { id: 'ar2', name: 'DHA', name_ur: null }, area_delivery_charge: '200.00', delivery_charge: '200.00' })),
      'POST /api/pos/riders/r1/handovers': answer,
    });
    const user = await openCounter();
    const dialog = await openHandover(user);
    const done = await within(dialog).findByTestId('handover-order-o11');
    expect(done).toHaveTextContent('Token 25');
    expect(done).toHaveTextContent('Done');
    expect(within(dialog).queryByTestId('handover-order-o12')).not.toBeInTheDocument();
    expect(within(dialog).queryByTestId('handover-order-o13')).not.toBeInTheDocument();
    expect(within(dialog).getAllByTestId('handover-order-o9')).toHaveLength(1);
    await user.click(within(dialog).getByTestId('rider-r1'));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Hand over Token 25 · #1045' }));
    expect(await within(done).findByText('Collect Rs 1,050')).toBeInTheDocument();
    expect(done).not.toHaveTextContent('Kitchen has not pressed Ready');
    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/riders/r1/handovers')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/riders/r1/handovers')[0]!.body).toEqual({ order_ids: ['o9', 'o11'] });
    expect(api.calls('GET', '/api/pos/orders/handover-candidates')).toHaveLength(1);
  });

  it('QA MINOR-5 (22): the rider picker is a radio group — arrow keys move and choose, one Tab stop', async () => {
    stub();
    const user = await openCounter();
    const dialog = await openHandover(user);
    const aslam = within(dialog).getByTestId('rider-r2');
    const imran = within(dialog).getByTestId('rider-r1');
    expect(aslam).toHaveFocus();
    expect([aslam.tabIndex, imran.tabIndex]).toEqual([0, -1]);
    await user.keyboard('{ArrowRight}');
    expect(imran).toHaveFocus();
    expect(imran).toHaveAttribute('aria-checked', 'true');
    expect(aslam).toHaveAttribute('aria-checked', 'false');
    expect([aslam.tabIndex, imran.tabIndex]).toEqual([-1, 0]);
    await user.keyboard('{ArrowDown}');
    expect(aslam).toHaveFocus();
    expect(aslam).toHaveAttribute('aria-checked', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(imran).toHaveFocus();
    expect(imran).toHaveAttribute('aria-checked', 'true');
    // Tab leaves the group (to the first order line), not to the other rider.
    await user.tab();
    expect(aslam).not.toHaveFocus();
    expect(imran).not.toHaveFocus();
    expect(document.activeElement?.getAttribute('role')).not.toBe('radio');
  });

  it('409 ALREADY_HANDED_OVER marks the order line with the rider who has it', async () => {
    stub({ 'POST /api/pos/riders/r1/handovers': () => apiError(409, 'ALREADY_HANDED_OVER', 'x', { handovers: [brief(handover({ rider_name: 'Aslam' }))] }) });
    const user = await openCounter();
    const dialog = await openHandover(user);
    await user.click(within(dialog).getByTestId('rider-r1'));
    await user.click(within(dialog).getByRole('button', { name: 'Hand over & print' }));
    expect(await within(within(dialog).getByTestId('handover-order-o9')).findByText(/Already with Aslam \(slip 17/)).toBeInTheDocument();
  });
});

describe('Riders panel (14.4) and the board (11.1)', () => {
  it('lives from POS_RIDER rows; "late n min" once next_due_at has passed (re-rendered each minute)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
    stub();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    expect(screen.getByTestId('riders-tab')).toHaveTextContent('Riders (1 out)');
    await user.click(screen.getByTestId('riders-tab'));
    const row = screen.getByTestId('rider-row-r1');
    expect(within(row).getByTestId('rider-outstanding')).toHaveTextContent('2 orders · Rs 2,900 · change Rs 1,000 → Rs 3,900');
    expect(row).not.toHaveAttribute('data-late');

    // A hand-over elsewhere: Aslam now has an order out (live row, no reload).
    act(() =>
      dispatchLiveData({
        type: 'POS_RIDER',
        id: 'r2',
        version: '8',
        op: 'UPSERT',
        fields: { ...riderFields(ASLAM), out_orders: 1, away_orders: 1, orders_due: '850.00', outstanding: '850.00', oldest_handed_at: '2026-12-13T11:50:00.000Z', next_due_at: '2026-12-13T12:35:00.000Z' },
      }),
    );
    expect(await screen.findByTestId('rider-row-r2')).toHaveTextContent('1 order · Rs 850 → Rs 850');
    expect(screen.getByTestId('riders-tab')).toHaveTextContent('Riders (2 out)');
    // An older version is ignored.
    act(() => dispatchLiveData({ type: 'POS_RIDER', id: 'r2', version: '3', op: 'UPSERT', fields: riderFields(ASLAM) }));
    expect(screen.getByTestId('rider-row-r2')).toBeInTheDocument();

    // 12:42: Imran's 12:30 has passed → late 12 min (Aslam's 12:35 → late 7 min).
    act(() => {
      vi.setSystemTime(new Date('2026-12-13T12:42:00.000Z'));
      vi.advanceTimersByTime(60_000);
    });
    await waitFor(() => expect(screen.getByTestId('rider-row-r1')).toHaveAttribute('data-late', 'true'));
    expect(screen.getByTestId('rider-row-r1')).toHaveTextContent(/late 1[23] min/);
    expect(screen.getByTestId('riders-tab')).toHaveTextContent('2 late');
  });

  it('the board says "With Imran" from rider_id and the POS_RIDER rows; an order with a rider gets no Pay', async () => {
    const withRider: typeof ROW_DELIVERY = { ...ROW_DELIVERY, kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', done_at: '2026-12-13T12:00:00.000Z' };
    stub({ 'GET /api/pos/orders/unpaid': () => json([withRider]) }, riderStart({ board: { in_kitchen: [], ready: [], truncated: false } }));
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    const row = await screen.findByTestId('board-row-o9');
    expect(row).toHaveTextContent('With Imran');
    expect(within(row).queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
  });

  it('QA MINOR-4 (22): an order OUT with a rider shows what he collects ("Collect Rs 1,850")', async () => {
    const withRider: typeof ROW_DELIVERY = { ...ROW_DELIVERY, kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1', done_at: '2026-12-13T12:00:00.000Z' };
    const api = stub(
      {
        'GET /api/pos/orders/unpaid': () => json([withRider]),
        'GET /api/pos/rider-handovers': () => json([brief(H1), brief(H3)]),
      },
      riderStart({ board: { in_kitchen: [], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await waitFor(() => expect(api.calls('GET', '/api/pos/rider-handovers')).toHaveLength(1));
    expect(api.calls('GET', '/api/pos/rider-handovers')[0]!.url.searchParams.get('status')).toBe('OUT');
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    const row = await screen.findByTestId('board-row-o9');
    expect(row).toHaveTextContent('With Imran');
    expect(within(row).getByTestId('board-collect')).toHaveTextContent('Collect Rs 1,850');
  });

  it('F-19 (integration): an order of an earlier day still with a rider is on the Unpaid tab ("With Imran", "From <date>", no Pay), counted, and leaves when the rider pays', async () => {
    const carried: typeof ROW_DELIVERY = {
      ...ROW_DELIVERY, id: 'o-old', order_number: 1001, business_day_id: 'day-before', kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1',
      created_at: '2026-12-12T15:00:00.000Z', done_at: '2026-12-12T15:30:00.000Z', live_version: '5',
    };
    stub({ 'GET /api/pos/orders/unpaid': () => json([carried]) }, riderStart({ board: { in_kitchen: [], ready: [], truncated: false }, unpaid_count: 1 }));
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    expect(screen.getByTestId('board-count-UNPAID')).toHaveTextContent('(1)');
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    const row = await screen.findByTestId('board-row-o-old');
    expect(row).toHaveTextContent('With Imran');
    expect(row).toHaveTextContent('From 12 Dec');
    expect(within(row).queryByRole('button', { name: /^Pay/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('board-count-UNPAID')).toHaveTextContent('(1)');
    const { live_version: _v, ...paidFields } = { ...carried, payment_state: 'PAID' as const }; void _v;
    act(() => dispatchLiveData({ type: 'POS_ORDER', id: 'o-old', version: '6', op: 'UPSERT', fields: paidFields }));
    await waitFor(() => expect(screen.queryByTestId('board-row-o-old')).not.toBeInTheDocument());
    expect(screen.getByTestId('board-count-UNPAID')).toHaveTextContent('(0)');
  });
});

describe('Receive dialog (14.5)', () => {
  async function openReceive(user: User) {
    await user.click(screen.getByTestId('riders-tab'));
    await user.click(screen.getByTestId('rider-row-r1'));
    const dialog = dialogOf('receive-dialog');
    await within(dialog).findByTestId('receive-line-h1');
    return dialog;
  }
  const answer = () =>
    json(
      {
        receipt: riderReceipt({ lines: riderReceipt().lines.slice(0, 2), cash_total: '2850.00' }),
        rider: riderRow({ id: 'r1', name: 'Imran', live_version: '12' }),
        orders: [{ ...ROW_DELIVERY, kitchen_status: 'DONE', payment_state: 'PAID', rider_id: 'r1', live_version: '60' }],
      },
      201,
    );

  it('every OUT order and the change ticked (netting); "Take Rs 3,900 cash from Imran"; untick changes the totals and the key; card / online with the reference; one POST; the result and the receipt print', async () => {
    const api = stub({ 'POST /api/pos/riders/r1/receipts': answer }, riderStart({ payment_methods: [...payStart().payment_methods, CARD, JAZZ].filter((m, i, all) => all.findIndex(x => x.id === m.id) === i) }));
    const user = await openCounter();
    const dialog = await openReceive(user);
    expect(within(dialog).getByRole('checkbox', { name: 'Receive order 1043' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Receive order 1044' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Change from slip 17' })).toBeChecked();
    expect(within(dialog).getByTestId('receive-cash')).toHaveTextContent('Take Rs 3,900 cash from Imran');

    // Leave the change with him for his next trip.
    await user.click(within(dialog).getByRole('checkbox', { name: 'Change from slip 17' }));
    expect(within(dialog).getByTestId('receive-cash')).toHaveTextContent('Take Rs 2,900 cash from Imran');
    expect(within(dialog).getByText('Unticked change stays with Imran for his next trip.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Change from slip 17' }));

    // Order 1044 paid online by the customer: JazzCash with its reference.
    const line = within(dialog).getByTestId('receive-line-h2');
    await user.click(within(line).getByRole('radio', { name: 'Card' }));
    expect(within(dialog).getByRole('button', { name: 'Receive & print' })).toBeDisabled();
    await user.click(within(line).getByRole('radio', { name: 'JazzCash' }));
    await user.type(within(line).getByLabelText(/^Reference/), '7788');
    expect(within(dialog).getByTestId('receive-cash')).toHaveTextContent('Take Rs 2,850 cash from Imran');
    expect(within(dialog).getByTestId('receive-non-cash')).toHaveTextContent('Card / online Rs 1,050 — check the reference');

    await user.click(within(dialog).getByRole('button', { name: 'Receive & print' }));
    expect(await within(dialog).findByTestId('receive-result')).toHaveTextContent('Received · Rider receipt 45');
    expect(within(dialog).getByTestId('receive-result')).toHaveTextContent('Take Rs 2,850');
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')[0]!.body).toEqual({
      handovers: [
        { handover_id: 'h1', method_id: 'm-cash' },
        { handover_id: 'h2', method_id: 'm-jazz', reference: '7788' },
      ],
      change_slip_ids: ['s17'],
      expected_total: '3900.00',
    });
    expect(headersOf(api, 'POST', '/api/pos/riders/r1/receipts')[0]!['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain('RIDER RECEIPT 45');
    // Enter on the result panel closes it (POS-3 MINOR-2 rule).
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByTestId('receive-dialog')).not.toBeInTheDocument());
  });

  it('Enter = Receive when valid', async () => {
    const api = stub({ 'POST /api/pos/riders/r1/receipts': answer });
    const user = await openCounter();
    const dialog = await openReceive(user);
    within(dialog).getByRole('checkbox', { name: 'Receive order 1043' }).focus();
    await user.keyboard('{Enter}');
    await within(dialog).findByTestId('receive-result');
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')).toHaveLength(1);
  });

  it('QA MINOR-1 (22): once the lines are loaded the first line has the focus, so Enter receives (not the close button)', async () => {
    const api = stub({ 'POST /api/pos/riders/r1/receipts': answer });
    const user = await openCounter();
    const dialog = await openReceive(user);
    await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: 'Receive order 1043' })).toHaveFocus());
    await user.keyboard('{Enter}');
    await within(dialog).findByTestId('receive-result');
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')).toHaveLength(1);
  });

  it('a new key when the ticks change after a refusal; RIDER_TOTAL_CHANGED re-reads and shows the line received elsewhere', async () => {
    const api = stub({
      'POST /api/pos/riders/r1/receipts': () => apiError(409, 'RIDER_TOTAL_CHANGED', 'x', { outstanding: outstanding({ handovers: [H1] }) }),
    });
    const user = await openCounter();
    const dialog = await openReceive(user);
    await user.click(within(dialog).getByRole('button', { name: 'Receive & print' }));
    expect(await within(dialog).findByTestId('receive-gone-h2')).toHaveTextContent('#1044 — Already received elsewhere');
    expect(within(dialog).queryByTestId('receive-line-h2')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('receive-cash')).toHaveTextContent('Take Rs 2,850 cash from Imran');
    await user.click(within(dialog).getByRole('button', { name: 'Receive & print' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/riders/r1/receipts')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/riders/r1/receipts')[1]!.body).toMatchObject({ expected_total: '2850.00' });
    const keys = headersOf(api, 'POST', '/api/pos/riders/r1/receipts').map(headers => headers['Idempotency-Key']);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('HANDOVER_NOT_OUT shows "Already received at POS 2 by Ali · 14:05" on the line', async () => {
    let reads = 0;
    const settled = { ...H2, status: 'SETTLED' as const, settled_at: '2026-12-13T09:05:00.000Z', receipt: { id: 'rr44', receipt_number: 44, received_by_name: 'Ali', counter_name: 'POS 2' } };
    stub({
      'GET /api/pos/riders/r1/outstanding': () => json(++reads === 1 ? outstanding() : outstanding({ handovers: [H1] })),
      'POST /api/pos/riders/r1/receipts': () => apiError(409, 'HANDOVER_NOT_OUT', 'x', { handovers: [brief(settled)] }),
    });
    const user = await openCounter();
    const dialog = await openReceive(user);
    await user.click(within(dialog).getByRole('button', { name: 'Receive & print' }));
    expect(await within(dialog).findByTestId('receive-gone-h2')).toHaveTextContent(`Already received at POS 2 by Ali · ${formatTime(settled.settled_at)}`);
  });

  it('without an open shift Receive is disabled with the hint; the list still shows', async () => {
    stub({}, riderStart({ my_shift: null }));
    const user = await openCounter();
    const dialog = await openReceive(user);
    expect(within(dialog).getByRole('button', { name: 'Receive & print' })).toBeDisabled();
    expect(within(dialog).getByTestId('receive-blocked')).toHaveTextContent('Open your shift to receive money');
  });

  it('a carried hand-over of an earlier day is marked "from 12 Dec"; a paid-before one is "Delivered · Rs 0"', async () => {
    stub({
      'GET /api/pos/riders/r1/outstanding': () =>
        json(outstanding({ handovers: [handover({ business_date: '2026-12-12' }), handover({ id: 'h3', order_number: 1045, paid_before: true, amount_due: '0.00', subtotal: null, delivery_charge: null })] })),
    });
    const user = await openCounter();
    const dialog = await openReceive(user);
    expect(within(dialog).getByTestId('receive-line-h1')).toHaveTextContent('from 12 Dec');
    expect(within(dialog).getByTestId('receive-line-h3')).toHaveTextContent('Delivered · Rs 0');
    expect(within(dialog).getByTestId('receive-line-h3')).not.toHaveTextContent('from 12 Dec');
    expect(DAY.business_date).toBe('2026-12-13');
  });
});

describe('Without pos.rider.view', () => {
  it('no Riders tab, no POS_RIDER rows, no Hand over on a delivery row (Done stays)', async () => {
    const permissions = defaultPermissions('CASHIER').filter(code => !code.startsWith('pos.rider') && code !== 'pos.delivery.handover');
    stub({}, riderStart({ riders: [] }));
    const user = await openCounter('CASHIER', permissions);
    expect(screen.queryByTestId('riders-tab')).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Ready/ }));
    expect(screen.getByRole('button', { name: 'Done: hand over Token 23' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hand over Token 23 to a rider' })).not.toBeInTheDocument();
    void paidOrder;
    void posStart;
    void (IMRAN satisfies RiderRow);
  });
});
