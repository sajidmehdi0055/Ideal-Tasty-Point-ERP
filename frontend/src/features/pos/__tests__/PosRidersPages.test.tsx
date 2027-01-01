import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import { fakeUser, renderWithAuth, TestAuthProvider } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { NotificationRow } from '../../notifications/NotificationRow';
import { approvalNotification } from '../../notifications/__tests__/fixtures';
import { DaysPage } from '../order/DaysPage';
import { PRINT_ROOT_ID } from '../pay/receipt/print';
import { BillReceipt, ShiftReport } from '../pay/receipt/Receipts';
import { ShiftFiguresView } from '../pay/shift-parts';
import { DeliverySetupPage } from '../riders/DeliverySetupPage';
import { RiderReceiptPrint } from '../riders/receipt/RiderReceipt';
import { RiderSlipPrint } from '../riders/receipt/RiderSlip';
import { RidersPage } from '../riders/RidersPage';
import type { BusinessDay } from '../types';
import { DAY, DHA, GULBERG } from './pos2-fixtures';
import { CASH, JAZZ, NO_TAX, receipt, shiftDetail } from './pos3-fixtures';
import { ASLAM, brief, CUSTOMER_COPY, H1, H3, handover, IMRAN, outstanding, riderReceipt, riderRow, ridersOut, slip } from './pos4-fixtures';

/* POS-4 pages and prints (docs/engineering/pos-4-contract.md 14.6 – 14.8, 13, 15.3): only fetch is stubbed. */

let printSpy: ReturnType<typeof vi.spyOn>;
let printed: string[];
beforeEach(() => {
  printed = [];
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(document.getElementById(PRINT_ROOT_ID)?.innerHTML ?? '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

const CLOSED_WITH_RIDERS: BusinessDay = {
  ...DAY, id: 'day0', business_date: '2026-12-12', status: 'CLOSED', closed_by_name: 'Ahmed', closed_at: '2026-12-12T19:00:00.000Z',
  riders_carried: { handovers: 2, orders_due: '2100.00', change_slips: 1, change_out: '500.00', confirmed_by_name: 'Ahmed' },
};

describe('Day close with riders out (10.2, 14.8; PKQ-43)', () => {
  function blockers(canClose: boolean) {
    return { open_orders: { count: 0, orders: [] }, riders_out: ridersOut({ can_close_with_riders_out: canClose }), unpaid_orders: { count: 0, orders: [] }, open_shifts: [] };
  }

  it('a Manager confirms the list twice; the close sends riders_out_confirm = riders_out.confirm unchanged (with out_digest); "from 12 Dec" on carried hand-overs', async () => {
    let attempt = 0;
    const api = stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'POST /api/pos/days/day1/close': () =>
        ++attempt === 1
          ? apiError(409, 'DAY_HAS_RIDERS_OUT', 'out', { blockers: blockers(true) })
          : json({ ...DAY, status: 'CLOSED', riders_carried: CLOSED_WITH_RIDERS.riders_carried }),
    });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'MANAGER', route: '/pos/days' });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    const out = await within(dialog).findByTestId('riders-out');
    expect(within(out).getByTestId('riders-out-r1')).toHaveTextContent('Imran');
    expect(within(out).getByTestId('riders-out-r1')).toHaveTextContent('2 orders · Rs 2,100 · change Rs 500');
    expect(within(out).getByTestId('riders-out-r1')).toHaveTextContent('carried from 12 Dec');
    expect(within(out).getByText('Receive on the Counter')).toBeInTheDocument();
    await user.click(within(out).getByRole('button', { name: 'Close the day — carry Rs 2,600 to tomorrow' }));
    const confirm = within(out).getByTestId('carry-confirm');
    expect(confirm).toHaveTextContent('Imran: 2 orders Rs 2,100 + change Rs 500');
    expect(confirm).toHaveTextContent('This money will be received tomorrow');
    expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(1);
    await user.click(within(confirm).getByRole('button', { name: 'Yes, close and carry Rs 2,600' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/days/day1/close')[0]!.body).toEqual({});
    expect(api.calls('POST', '/api/pos/days/day1/close')[1]!.body).toEqual({
      riders_out_confirm: { handovers: 2, orders_due: '2100.00', change_slips: 1, change_out: '500.00', out_digest: 'd1g3st' },
    });
    expect(await screen.findByText(/Closed with 2 orders \(Rs 2,100\) and Rs 500 change carried \(Ahmed\)/)).toBeInTheDocument();
  });

  it('a Cashier sees the blocker: "A Manager or the Owner can close the day with riders out", no carry button', async () => {
    stubApi({ 'GET /api/pos/days': () => json([DAY]), 'POST /api/pos/days/day1/close': () => apiError(409, 'DAY_HAS_RIDERS_OUT', 'out', { blockers: blockers(false) }) });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'CASHIER', route: '/pos/days' });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    expect(await within(dialog).findByTestId('riders-out-manager')).toHaveTextContent('A Manager or the Owner can close the day with riders out');
    expect(within(dialog).queryByRole('button', { name: /carry/ })).not.toBeInTheDocument();
  });

  it('QA MINOR-3 (22): the tokens of each rider are listed; a close refused because what is out changed since the confirmation says so, and the list is confirmed again', async () => {
    let attempt = 0;
    const changed = ridersOut({ confirm: { ...ridersOut().confirm!, out_digest: 'n3w' } });
    const api = stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'POST /api/pos/days/day1/close': () => {
        attempt += 1;
        if (attempt === 1) return apiError(409, 'DAY_HAS_RIDERS_OUT', 'out', { blockers: blockers(true) });
        if (attempt === 2) return apiError(409, 'DAY_HAS_RIDERS_OUT', 'changed', { blockers: { ...blockers(true), riders_out: changed } });
        return json({ ...DAY, status: 'CLOSED', riders_carried: CLOSED_WITH_RIDERS.riders_carried });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'MANAGER', route: '/pos/days' });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    const out = await within(dialog).findByTestId('riders-out');
    expect(within(out).getByTestId('riders-out-orders-r1')).toHaveTextContent('Token 24, Token 23');
    expect(within(out).queryByTestId('riders-out-stale')).not.toBeInTheDocument();
    await user.click(within(out).getByRole('button', { name: /^Close the day — carry/ }));
    await user.click(within(out).getByRole('button', { name: /^Yes, close and carry/ }));
    expect(await within(dialog).findByTestId('riders-out-stale')).toHaveTextContent('What is out with riders changed since you confirmed — check and confirm again');
    expect(within(dialog).queryByTestId('carry-confirmed')).not.toBeInTheDocument();
    // Confirmed again: the new figures (digest) are sent, the message goes.
    await user.click(within(dialog).getByRole('button', { name: /^Close the day — carry/ }));
    expect(within(dialog).queryByTestId('riders-out-stale')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Yes, close and carry/ }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(3));
    expect(api.calls('POST', '/api/pos/days/day1/close')[2]!.body).toEqual({ riders_out_confirm: changed.confirm });
    expect(api.calls('POST', '/api/pos/days/day1/close')[1]!.body).toEqual({ riders_out_confirm: ridersOut().confirm });
  });

  it('review fix MINOR-1 (22): without pos.rider.view the refusal carries only the count — no names, no amounts, no carry button', async () => {
    const reduced = { ...blockers(false), riders_out: { count: 3, handovers: [], change: [], riders: [], confirm: null, can_close_with_riders_out: false } };
    const api = stubApi({ 'GET /api/pos/days': () => json([DAY]), 'POST /api/pos/days/day1/close': () => apiError(409, 'DAY_HAS_RIDERS_OUT', 'out', { blockers: reduced }) });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'CASHIER', route: '/pos/days', permissions: defaultPermissions('CASHIER').filter(code => !code.startsWith('pos.rider') && code !== 'pos.delivery.handover') });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    const out = await within(dialog).findByTestId('riders-out');
    expect(within(out).getByTestId('riders-out-count')).toHaveTextContent('3 deliveries or change are still out with riders.');
    expect(within(out).getByTestId('riders-out-manager')).toHaveTextContent('A Manager or the Owner can close the day with riders out');
    expect(out).not.toHaveTextContent(/Rs|Imran/);
    expect(within(dialog).queryByRole('button', { name: /carry/ })).not.toBeInTheDocument();
    // Close again: nothing to confirm is sent.
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/days/day1/close')[1]!.body).toEqual({});
  });

  it('the four lists: riders out beside unpaid orders and open shifts; a confirmed carry is sent again with the next Close', async () => {
    let attempt = 0;
    const four = { ...blockers(true), unpaid_orders: { count: 1, orders: [{ ...H1, id: 'o5', order_number: 1030, token_no: 12, business_day_id: 'day1', order_type: 'TAKEAWAY', table_name: null, customer_name: null, counter_name: 'POS 1', kitchen_status: 'DONE', tickets_total: 1, tickets_ready: 1, items_total: '240.00', grand_total: '240.00', created_at: DAY.opened_at, ready_at: null, done_at: null, live_version: '3', payment_state: 'UNPAID', rider_id: null }] } };
    const api = stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'POST /api/pos/days/day1/close': () => {
        attempt += 1;
        if (attempt === 1) return apiError(409, 'DAY_HAS_RIDERS_OUT', 'out', { blockers: four });
        if (attempt === 2) return apiError(409, 'DAY_HAS_UNPAID_ORDERS', 'unpaid', { blockers: four });
        return json({ ...DAY, status: 'CLOSED' });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'OWNER', route: '/pos/days' });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    await user.click(await within(dialog).findByRole('button', { name: /^Close the day — carry/ }));
    await user.click(within(dialog).getByRole('button', { name: /^Yes, close and carry/ }));
    expect(await within(dialog).findByTestId('carry-confirmed')).toBeInTheDocument();
    expect(within(dialog).getByRole('list', { name: 'Unpaid orders' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(3));
    expect(api.calls('POST', '/api/pos/days/day1/close')[2]!.body).toEqual({ riders_out_confirm: ridersOut().confirm });
  });

  it('the business days list says "Closed with 2 orders and Rs 500 change carried (Ahmed)"', async () => {
    stubApi({ 'GET /api/pos/days': () => json([DAY, CLOSED_WITH_RIDERS]) });
    renderWithAuth(<DaysPage />, { role: 'MANAGER', route: '/pos/days' });
    expect(await screen.findByTestId('day-carried-day0')).toHaveTextContent('Closed with 2 orders (Rs 2,100) and Rs 500 change carried (Ahmed).');
  });
});

describe('Riders page (14.6)', () => {
  function routes(extra: Record<string, () => Response> = {}) {
    return {
      'GET /api/pos/riders/outstanding': () => json({ riders: [ASLAM, IMRAN], server_time: '2026-12-13T12:00:00.000Z' }),
      'GET /api/pos/payment-methods': () => json([CASH, JAZZ]),
      'GET /api/pos/bill-settings': () => json(NO_TAX),
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ handovers: [handover({ business_date: '2026-12-12' }), H3] })),
      'GET /api/pos/rider-receipts': () => json([riderReceipt()]),
      'GET /api/pos/rider-receipts/rr45': () => json(riderReceipt()),
      'GET /api/pos/rider-handovers': () => json([brief(H1)]),
      ...extra,
    };
  }

  it('lists riders who owe first; ?rider= opens that rider (carried "from 12 Dec"); Receive opens the dialog', async () => {
    stubApi(routes());
    const user = userEvent.setup();
    renderWithAuth(<RidersPage />, { role: 'CASHIER', route: '/pos/riders?rider=r1' });
    const list = await screen.findByRole('list', { name: 'Riders' });
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('Imran');
    expect(screen.getByText(/Riders owe Rs 3,900 in all/)).toBeInTheDocument();
    const expand = await screen.findByTestId('rider-expand-r1');
    expect(within(expand).getByTestId('expand-handover-h1')).toHaveTextContent('from 12 Dec');
    expect(within(expand).getByTestId('expand-handover-h3')).toHaveTextContent('Paid before');
    expect(within(expand).getByText(/Last receipts: 45/)).toBeInTheDocument();
    await user.click(within(screen.getByTestId('riders-page-r1')).getByRole('button', { name: 'Receive' }));
    expect(await screen.findByTestId('receive-dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('riders-no-shift')).not.toBeInTheDocument();
  });

  it('receipts: reprint prints "DUPLICATE"; hand-overs: filters ask the server (status=OUT, late=true)', async () => {
    const api = stubApi(routes());
    const user = userEvent.setup();
    renderWithAuth(<RidersPage />, { role: 'MANAGER', route: '/pos/riders' });
    await screen.findByRole('list', { name: 'Riders' });
    // Bug 28: the four tabs wrap on a phone.
    expect(screen.getByRole('tablist', { name: 'Riders' })).toHaveClass('flex-wrap');
    await user.click(screen.getByRole('tab', { name: 'Rider receipts' }));
    await user.click(await screen.findByRole('button', { name: 'Reprint rider receipt 45' }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain('DUPLICATE');
    expect(printed[0]).toContain('RIDER RECEIPT 45');

    await user.click(screen.getByRole('tab', { name: 'Hand-overs' }));
    expect(await screen.findByTestId('history-h1')).toHaveTextContent('Imran · Gulberg');
    await user.click(screen.getByRole('button', { name: 'Out' }));
    await user.click(screen.getByRole('button', { name: 'Late' }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/rider-handovers')).toHaveLength(3));
    const queries = api.calls('GET', '/api/pos/rider-handovers').map(call => call.url.search);
    expect(queries[1]).toContain('status=OUT');
    expect(queries[2]).toContain('late=true');
  });

  it('without an open shift Receive shows the hint', async () => {
    stubApi(routes({ 'GET /api/pos/shifts/current': () => json({ shift: null }) }));
    renderWithAuth(<RidersPage />, { role: 'CASHIER', route: '/pos/riders' });
    expect(await screen.findByTestId('riders-no-shift')).toHaveTextContent('Receive needs your own open shift');
  });

  it('is a no-access page without pos.rider.view', () => {
    const api = stubApi({});
    renderWithAuth(<RidersPage />, { permissions: ['pos.order.view'], route: '/pos/riders' });
    expect(screen.getByText("You don't have access to Riders")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });
});

describe('Delivery setup (14.7)', () => {
  const owing = riderRow({ ...IMRAN, outstanding: '1050.00' });
  function routes() {
    return {
      'GET /api/pos/riders': () => json([ASLAM, owing]),
      'GET /api/pos/delivery-areas': () => json([GULBERG, DHA]),
      'PATCH /api/pos/riders/r1': () => json({ ...owing, active: false }),
      'POST /api/pos/riders': () => json(riderRow({ id: 'r3', name: 'Kashif', phone: '0333 1112223' }), 201),
      'PATCH /api/pos/delivery-areas/ar1': () => json({ ...GULBERG, delivery_charge: '180.00' }),
    };
  }

  it('riders: add (name, phone); switch off with an outstanding warns "Imran owes Rs 1,050; he can still pay"', async () => {
    const api = stubApi(routes());
    const user = userEvent.setup();
    renderWithAuth(<DeliverySetupPage />, { role: 'MANAGER', route: '/pos/delivery-setup' });
    const row = await screen.findByTestId('setup-rider-r1');
    expect(row).toHaveTextContent('owes Rs 1,050');
    await user.click(within(row).getByRole('button', { name: 'Switch off' }));
    expect(screen.getByTestId('switch-off-warning')).toHaveTextContent('Imran owes Rs 1,050; he can still pay.');
    await user.click(within(screen.getByRole('dialog', { name: 'Switch off Imran?' })).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/riders/r1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/riders/r1')[0]!.body).toEqual({ active: false });
    expect(await within(screen.getByTestId('setup-rider-r1')).findByText('Switched off')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add rider' }));
    const name = screen.getByLabelText(/^Name/);
    expect(name).toHaveFocus();
    await user.type(name, 'Kashif');
    await user.type(screen.getByLabelText(/^Phone/), '12');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a phone number like 0300 1234567.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/^Phone/));
    await user.type(screen.getByLabelText(/^Phone/), '0333 1112223');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByTestId('setup-rider-r3');
    expect(api.calls('POST', '/api/pos/riders')[0]!.body).toEqual({ name: 'Kashif', phone: '0333 1112223', note: null });
  });

  it('areas: the edit dialog says "Changes new orders only"; charge and return time are checked; a save replaces the row', async () => {
    const api = stubApi(routes());
    const user = userEvent.setup();
    renderWithAuth(<DeliverySetupPage />, { role: 'OWNER', route: '/pos/delivery-setup' });
    await screen.findByTestId('setup-rider-r1');
    await user.click(screen.getByRole('tab', { name: 'Delivery areas' }));
    const row = await screen.findByTestId('setup-area-ar1');
    expect(row).toHaveTextContent('Charge Rs 150 · back in 45 min');
    expect(row).toHaveTextContent('گلبرگ');
    await user.click(within(row).getByRole('button', { name: 'Edit' }));
    expect(screen.getByTestId('area-new-orders-only')).toHaveTextContent('Changes new orders only');
    const minutes = screen.getByLabelText(/^Return time/);
    await user.clear(minutes);
    await user.type(minutes, '1000');
    const charge = screen.getByLabelText(/^Delivery charge/);
    await user.clear(charge);
    await user.type(charge, '180');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter 5 … 720 minutes.')).toBeInTheDocument();
    await user.clear(minutes);
    await user.type(minutes, '50');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('setup-area-ar1')).toHaveTextContent('Charge Rs 180'));
    expect(api.calls('PATCH', '/api/pos/delivery-areas/ar1')[0]!.body).toEqual({
      name: 'Gulberg', name_ur: 'گلبرگ', delivery_charge: '180.00', return_minutes: 50, sort_order: 1,
    });
  });

  it('opens the Delivery areas tab when All settings names it (Mahir 11.2)', async () => {
    stubApi(routes());
    render(
      <ToastProvider>
        <TestAuthProvider user={fakeUser('OWNER')}>
          <MemoryRouter initialEntries={[{ pathname: '/pos/delivery-setup', state: { tab: 'AREAS' } }]}>
            <DeliverySetupPage />
          </MemoryRouter>
        </TestAuthProvider>
      </ToastProvider>,
    );
    expect(await screen.findByTestId('setup-area-ar1')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Delivery areas' })).toHaveAttribute('aria-selected', 'true');
  });

  it('is a no-access page without pos.rider.manage (a Cashier)', () => {
    const api = stubApi({});
    renderWithAuth(<DeliverySetupPage />, { role: 'CASHIER', route: '/pos/delivery-setup' });
    expect(screen.getByText("You don't have access to Delivery setup")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
    expect(defaultPermissions('CASHIER')).not.toContain('pos.rider.manage');
  });
});

describe('Prints (13)', () => {
  it('rider slip: per order collect or PAID, the Urdu area, change, BRING BACK and back by', () => {
    render(<RiderSlipPrint slip={slip()} header={NO_TAX.receipt_header} footer={NO_TAX.receipt_footer} />);
    const view = screen.getByTestId('rider-slip');
    expect(view).toHaveTextContent('RIDER SLIP 17');
    expect(screen.getByTestId('rider-slip-rider')).toHaveTextContent('Imran');
    expect(screen.getAllByTestId('rider-slip-collect')[0]).toHaveTextContent('Collect Rs 1,850 (incl. delivery 150)');
    expect(screen.getByTestId('rider-slip-paid')).toHaveTextContent('PAID — collect nothing');
    expect(within(view).getAllByText('گلبرگ')[0]).toHaveAttribute('dir', 'rtl');
    expect(view).toHaveTextContent('Change (khula) given');
    expect(screen.getByTestId('rider-slip-bring-back')).toHaveTextContent('BRING BACKRs 3,900');
    expect(view).toMatchSnapshot();
  });

  it('rider receipt: cash / online lines, paid before, change back, CASH TAKEN; the reprint says DUPLICATE', () => {
    const { rerender } = render(<RiderReceiptPrint receipt={riderReceipt()} />);
    const lines = screen.getAllByTestId('rider-receipt-line');
    expect(lines[0]).toHaveTextContent('#1043 T23 Ali Khan · Gulberg');
    expect(lines[0]).toHaveTextContent('Cash · Bill 1201');
    expect(lines[1]).toHaveTextContent('JazzCash ref 7788 · Bill 1202');
    expect(lines[2]).toHaveTextContent('paid before');
    expect(screen.getByText('Change returned (slip 17)')).toBeInTheDocument();
    expect(screen.getByTestId('rider-receipt-cash')).toHaveTextContent('CASH TAKENRs 2,850');
    expect(screen.queryByTestId('rider-receipt-duplicate')).not.toBeInTheDocument();
    expect(screen.getByTestId('rider-receipt')).toMatchSnapshot();
    rerender(<RiderReceiptPrint receipt={riderReceipt()} duplicate />);
    expect(screen.getByTestId('rider-receipt-duplicate')).toHaveTextContent('DUPLICATE');
  });

  it('bill with the delivery line ("(changed)" after PKQ-41) and the customer copy of an order with a rider', () => {
    const { rerender } = render(
      <BillReceipt
        receipt={receipt({
          order_type: 'DELIVERY', subtotal: '850.00', total: '950.00', delivery_charge: '100.00', delivery_charge_changed: true,
          delivery_area_name: 'Gulberg', delivery_area_name_ur: 'گلبرگ',
        })}
      />,
    );
    expect(screen.getByTestId('receipt-delivery')).toHaveTextContent('Delivery charge (changed) (Gulberg)100');
    expect(screen.getByTestId('receipt')).toMatchSnapshot();
    rerender(<BillReceipt receipt={CUSTOMER_COPY} />);
    expect(screen.getByTestId('receipt-unpaid')).toHaveTextContent('UNPAID — PAY THE RIDER (Imran)');
    expect(screen.getByTestId('receipt-delivery')).toHaveTextContent('Delivery charge (Gulberg)150');
  });

  it('the shift report adds the rider figures (13.5)', () => {
    render(<ShiftReport shift={shiftDetail({ figures: { ...shiftDetail().figures, rider_change_out: '1000.00', rider_change_back: '500.00', rider_cash: '2850.00' } })} />);
    const report = screen.getByTestId('shift-report');
    expect(report).toHaveTextContent('Change given to riders1,000');
    expect(report).toHaveTextContent('Change back from riders500');
    expect(report).toHaveTextContent('Of which cash from riders2,850');
  });
});

describe('My shift / Shifts figures (14.9)', () => {
  it('tiles "Change to riders", "Change back", "Cash from riders"; entries name the slip, and the rider receipt with its slip (the real answer carries both)', () => {
    const shift = shiftDetail({
      figures: { ...shiftDetail().figures, rider_change_out: '1000.00', rider_change_back: '500.00', rider_cash: '2850.00' },
      entries: [
        { id: 'e6', kind: 'RIDER_CHANGE_BACK', amount: '500.00', reason: null, bill_number: null, collection_number: null, created_at: '2026-12-13T12:20:00.000Z', rider_slip_number: 17, rider_receipt_number: 45, refund_number: null, debt_payment_number: null, rider_name: null },
        { id: 'e5', kind: 'RIDER_CHANGE', amount: '-1000.00', reason: null, bill_number: null, collection_number: null, created_at: '2026-12-13T11:45:00.000Z', rider_slip_number: 17, rider_receipt_number: null, refund_number: null, debt_payment_number: null, rider_name: null },
      ],
    });
    render(<ShiftFiguresView shift={shift} />);
    expect(screen.getByTestId('tile-rider-change-out')).toHaveTextContent('Change to ridersRs 1,000');
    expect(screen.getByTestId('tile-rider-change-back')).toHaveTextContent('Change backRs 500');
    expect(screen.getByTestId('tile-rider-cash')).toHaveTextContent('Cash from ridersRs 2,850');
    const entries = within(screen.getByRole('list', { name: 'Cash entries' })).getAllByRole('listitem');
    expect(entries[0]).toHaveTextContent('Change backRs 500Rider receipt 45 (slip 17)');
    expect(entries[1]).toHaveTextContent('Change to riderRs -1,000Rider slip 17');
  });
});

describe('QA MINOR-2 (22): the Shifts detail dialog figures', () => {
  it('compact (dialog): at most three columns, labels wrap, values never break between "Rs" and the number; My shift keeps its grid', () => {
    const shift = shiftDetail({ figures: { ...shiftDetail().figures, rider_change_out: '1000.00', rider_change_back: '500.00', rider_cash: '2850.00' } });
    const { unmount } = render(<ShiftFiguresView shift={shift} compact />);
    const grid = screen.getByLabelText('Shift figures');
    expect(grid.className).toContain('sm:grid-cols-3');
    expect(grid.className).not.toMatch(/xl:grid-cols-6|md:grid-cols-3/);
    for (const id of ['tile-rider-change-out', 'tile-rider-change-back', 'tile-rider-cash', 'tile-cash-sales']) {
      const tile = screen.getByTestId(id);
      expect(tile.querySelector('dt')!.className).not.toContain('truncate');
      expect(tile.querySelector('dt')!.className).toContain('break-words');
      expect(tile.querySelector('dd')!.className).toContain('whitespace-nowrap');
    }
    unmount();
    render(<ShiftFiguresView shift={shift} />);
    expect(screen.getByLabelText('Shift figures').className).toContain('xl:grid-cols-6');
    expect(screen.getByTestId('tile-rider-cash').querySelector('dd')!.className).toContain('whitespace-nowrap');
  });
});

describe('"Rider late" notification (9.3)', () => {
  const late = approvalNotification({
    id: 'n-late', event_type: 'pos.rider_overdue', kind: 'INFO', actions: [], title: 'Rider late: Imran', body: 'Order #1043 (token 23) · Gulberg · due 14:30',
    link: '/pos/riders?rider=r1', entity_type: 'POS_RIDER_HANDOVER', entity_id: 'h1',
    payload: { handover_id: 'h1', rider_id: 'r1', rider_name: 'Imran', order_number: 1043, token_no: 23, area_name: 'Gulberg', handed_by_name: 'Sana Riaz', handed_at: H1.handed_at, due_at: H1.due_at },
  });

  it('INFO, link only: no buttons, no amount; the title opens the riders page of that rider; resolved "Received by Ali"', async () => {
    stubApi({ 'GET /api/pos/riders/outstanding': () => json({ riders: [IMRAN], server_time: '2026-12-13T12:00:00.000Z' }) });
    const user = userEvent.setup();
    const { router } = renderWithAuth(<NotificationRow notification={late} channel="CENTRE" />, { role: 'MANAGER', route: '/notifications' });
    const row = screen.getByRole('article', { name: 'Rider late: Imran' });
    expect(within(row).queryAllByRole('button').map(button => button.textContent)).toEqual(['Rider late: Imran']);
    expect(row.textContent).not.toMatch(/Rs|1,850/);
    await user.click(within(row).getByRole('button', { name: 'Rider late: Imran' }));
    expect(router.state.location.pathname + router.state.location.search).toBe('/pos/riders?rider=r1');
  });

  it('a resolved one shows where and who received the money (19.2 item 16: counter_name)', () => {
    renderWithAuth(
      <NotificationRow
        notification={{ ...late, resolved_at: '2026-12-13T10:05:00.000Z', resolution: { outcome: 'RECEIVED', by_name: 'Ali', at: '2026-12-13T10:05:00.000Z', counter_name: 'POS 2' } }}
        channel="CENTRE"
      />,
      { role: 'MANAGER' },
    );
    expect(screen.getByText('Received at POS 2 by Ali · 15:05')).toBeInTheDocument();
  });
});
