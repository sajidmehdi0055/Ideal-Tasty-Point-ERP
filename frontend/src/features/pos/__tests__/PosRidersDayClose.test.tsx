import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { CASHIER_CODES } from '../../../test/permissions';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { SparesDialog } from '../approvals/SparesDialog';
import { DaysPage } from '../order/DaysPage';
import { PRINT_ROOT_ID } from '../pay/receipt/print';
import { ShiftFiguresView } from '../pay/shift-parts';
import { DeliverySetupPage } from '../riders/DeliverySetupPage';
import { RidersPage } from '../riders/RidersPage';
import { DAY, GULBERG } from './pos2-fixtures';
import { CASH, NO_TAX, shiftDetail } from './pos3-fixtures';
import { H1, H3, IMRAN, outstanding, riderRow } from './pos4-fixtures';
import { approvalRequest, dayReport, debtPayment, debtReceipt, PENDING_BRIEF, spareOf, writeoffOf } from './pos5-fixtures';

/* POS-5 riders (write-off, debt), day close (fifth list, spares, after the close), shifts (pos-5-contract 14.7, 14.8). */

let printed: string[];
beforeEach(() => {
  printed = [];
  vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(document.getElementById(PRINT_ROOT_ID)?.textContent ?? '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const IMRAN_OWES = { ...IMRAN, debt: '650.00' };

function riderRoutes(extra: Record<string, () => Response> = {}) {
  return {
    'GET /api/pos/riders/outstanding': () => json({ riders: [IMRAN_OWES], server_time: '2026-12-13T12:00:00.000Z' }),
    'GET /api/pos/payment-methods': () => json([CASH]),
    'GET /api/pos/bill-settings': () => json(NO_TAX),
    'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
    ...extra,
  };
}

describe('Riders: write-off and debt (14.7; O-21, PKQ-70)', () => {
  it('shows "Owes from write-off"; a Manager writes off ticked orders and change with a reason, before due time ticked, after a second confirmation', async () => {
    const late = { ...H1, due_at: '2026-12-13T11:30:00.000Z' };
    const stub = stubApi(
      riderRoutes({
        'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ handovers: [late, { ...H1, id: 'h2', order_number: 1044, due_at: '2026-12-13T12:45:00.000Z' }, H3] })),
        'POST /api/pos/riders/r1/writeoffs': () => json({ writeoff: writeoffOf(), rider: riderRow({ id: 'r1', name: 'Imran', debt: '3500.00' }) }, 201),
      }),
    );
    const user = userEvent.setup();
    renderWithAuth(<RidersPage />, { role: 'MANAGER', route: '/pos/riders' });
    expect(await screen.findByTestId('rider-debt-r1')).toHaveTextContent('Owes from write-off Rs 650');
    await user.click(screen.getByRole('button', { name: 'Write off…' }));
    const dialog = (await screen.findByTestId('writeoff-dialog')).closest('dialog') as HTMLElement;
    expect(within(dialog).getByRole('checkbox', { name: 'Write off order #1045' })).toBeDisabled();
    expect(within(dialog).getByText('Paid before — nothing owed')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Write off order #1043' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Write off order #1044' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Write off change of slip 17' }));
    expect(within(dialog).getByTestId('writeoff-total')).toHaveTextContent("Rs 4,700 will be written off and become Imran's debt");
    await user.click(within(dialog).getByRole('button', { name: 'Rider did not come back' }));
    await user.click(within(dialog).getByRole('button', { name: 'Write off…' }));
    expect(within(dialog).getByText("Not due yet — tick 'Write off before due time' to go on.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Write off before due time' }));
    await user.click(within(dialog).getByRole('button', { name: 'Write off…' }));
    await user.click(within(within(dialog).getByTestId('writeoff-confirm')).getByRole('button', { name: 'Yes, write off Rs 4,700' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/riders/r1/writeoffs')).toHaveLength(1));
    expect(stub.calls('POST', '/api/pos/riders/r1/writeoffs')[0]?.body).toEqual({
      handover_ids: ['h1', 'h2'], change_slip_ids: ['s17'], reason: 'Rider did not come back', expected_total: '4700.00', before_due_confirmed: true,
    });
  });

  it('a Cashier sees no Write off; Receive debt takes at most the debt into the own shift and prints the receipt twice', async () => {
    const stub = stubApi(
      riderRoutes({
        'POST /api/pos/riders/r1/debt-payments': () => json({ payment: debtPayment(), receipt: debtReceipt(), rider: { ...IMRAN_OWES, debt: '450.00' } }, 201),
      }),
    );
    const user = userEvent.setup();
    renderWithAuth(<RidersPage />, { role: 'CASHIER', route: '/pos/riders' });
    await screen.findByTestId('rider-debt-r1');
    expect(screen.queryByRole('button', { name: 'Write off…' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Receive debt' }));
    const dialog = (await screen.findByTestId('debt-dialog')).closest('dialog') as HTMLElement;
    const amount = within(dialog).getByLabelText('Amount (Rs)');
    expect(amount).toHaveValue('650.00');
    await user.clear(amount);
    await user.type(amount, '700');
    expect(within(dialog).getByText('Not more than he owes (Rs 650).')).toBeInTheDocument();
    await user.clear(amount);
    await user.type(amount, '200');
    await user.click(within(dialog).getByRole('button', { name: 'Receive Rs 200' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/riders/r1/debt-payments')[0]?.body).toEqual({ amount: '200.00', expected_debt: '650.00' }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('RIDER DEBT 4');
    expect(printed[0]).toContain('Owes nowRs 450');
    expect(printed[0]).toContain('Rider copy');
    expect(printed[0]).toContain('Shop copy');
  });

  it('switching off a rider who owes from write-offs asks first', async () => {
    const stub = stubApi({
      'GET /api/pos/delivery-areas': () => json([GULBERG]),
      'GET /api/pos/riders': () => json([riderRow({ id: 'r1', name: 'Imran', debt: '450.00' })]),
      'PATCH /api/pos/riders/r1': () => json(riderRow({ id: 'r1', name: 'Imran', debt: '450.00', active: false })),
    });
    const user = userEvent.setup();
    renderWithAuth(<DeliverySetupPage />, { role: 'MANAGER', route: '/pos/delivery-setup' });
    await screen.findByText('Imran');
    await user.click(await screen.findByRole('button', { name: 'Switch off' }));
    expect(await screen.findByTestId('switch-off-debt')).toHaveTextContent('Imran still owes Rs 450 from write-offs — switch off anyway?');
    await user.click(within(screen.getByRole('dialog', { name: 'Switch off Imran?' })).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(stub.calls('PATCH', '/api/pos/riders/r1')[0]?.body).toEqual({ active: false }));
  });
});

describe('Day close (6.10, 14.8)', () => {
  const blockers = (requests: unknown[]) => ({
    open_orders: { count: 0, orders: [] }, unpaid_orders: { count: 0, orders: [] }, open_shifts: [],
    pending_approvals: { count: requests.length, requests }, open_spares: { count: 1, spares: [spareOf()] },
  });

  it('a Cashier sees the reduced request list (no amount or reason) with Withdraw on his own, and the unused spares', async () => {
    const stub = stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'POST /api/pos/days/day1/close': () => apiError(409, 'DAY_HAS_PENDING_APPROVALS', 'waiting', { blockers: blockers([PENDING_BRIEF, { ...PENDING_BRIEF, id: 'ar13', request_number: 13, kind: 'CANCEL', own: false, requested_by_name: 'Ali' }]) }),
      'POST /api/pos/approval-requests/ar12/withdraw': () => json({ approval_request: approvalRequest({ status: 'WITHDRAWN' }), order: {} }),
    });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { permissions: CASHIER_CODES, role: 'CASHIER', route: '/pos/days' });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    const waiting = await within(dialog).findByTestId('requests-waiting');
    expect(waiting).toHaveTextContent('2 requests are waiting for an Owner or Manager. An Owner or Manager must decide them, or the cashier withdraws his own.');
    expect(within(waiting).getByTestId('waiting-ar12')).toHaveTextContent('AR-12 · Discount · Token 23 · #1043');
    expect(waiting).not.toHaveTextContent('Rs');
    expect(within(within(waiting).getByTestId('waiting-ar13')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('unused-spares')).toHaveTextContent('1 unused spare — will be counted as wastage when the day closes (not a blocker).');
    await user.click(within(within(waiting).getByTestId('waiting-ar12')).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/approval-requests/ar12/withdraw')).toHaveLength(1));
    await waitFor(() => expect(within(dialog).queryByTestId('waiting-ar12')).not.toBeInTheDocument());
  });

  it('an approver gets the full request with Open; after the close: "Open day report" and "Print summary"', async () => {
    let attempt = 0;
    stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'POST /api/pos/days/day1/close': () =>
        ++attempt === 1 ? apiError(409, 'DAY_HAS_PENDING_APPROVALS', 'waiting', { blockers: blockers([approvalRequest({ requested_by_name: 'Sana Riaz' })]) }) : json({ ...DAY, status: 'CLOSED', report_available: true }),
      'GET /api/pos/reports/day': () => json(dayReport()),
      'GET /api/pos/bill-settings': () => json(NO_TAX),
    });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'MANAGER', route: '/pos/days' });
    await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    let dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    const row = await within(dialog).findByTestId('waiting-ar12');
    expect(row).toHaveTextContent('AR-12 · Discount · Token 23 · #1043 · Rs 255');
    expect(within(row).getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/pos/approvals?open=ar12');
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    dialog = await screen.findByRole('dialog', { name: 'Day closed' });
    expect(within(dialog).getByRole('link', { name: 'Open day report' })).toHaveAttribute('href', '/pos/reports/day?day=day1');
    await user.click(within(dialog).getByRole('button', { name: 'Print summary' }));
    await waitFor(() => expect(printed.some(text => text.includes('DAY REPORT 13 Dec 2026'))).toBe(true));
  });
});

describe('Shifts and spares (14.8, 14.5)', () => {
  it('the shift figures show cash refunds and riders\' debt paid', () => {
    const detail = shiftDetail();
    renderWithAuth(<ShiftFiguresView shift={shiftDetail({ figures: { ...detail.figures, cash_refunds: '500.00', rider_debt_received: '200.00' } })} />);
    expect(screen.getByTestId('tile-cash-refunds')).toHaveTextContent('Rs 500');
    expect(screen.getByTestId('tile-rider-debt')).toHaveTextContent('Rs 200');
  });

  it('Counter → Spares: a Manager marks a spare wasted with a reason', async () => {
    let spares = [spareOf()];
    const stub = stubApi({
      'GET /api/pos/spares': () => json(spares),
      'POST /api/pos/spares/sp1/waste': () => {
        spares = [];
        return json({ spare: spareOf({ status: 'WASTED' }) });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<SparesDialog dayId="day1" canWaste onClose={() => {}} />, { role: 'MANAGER' });
    expect(await screen.findByTestId('spares-list')).toHaveTextContent('Spare: 2 × Chicken Biryani (cancelled #45)');
    await user.click(screen.getByRole('button', { name: 'Mark wasted' }));
    await user.click(screen.getByRole('button', { name: 'Went cold' }));
    await user.click(within(screen.getByTestId('waste-spare')).getByRole('button', { name: 'Mark wasted' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/spares/sp1/waste')[0]?.body).toEqual({ reason: 'Went cold' }));
    expect(await screen.findByText('No spare')).toBeInTheDocument();
    expect(stub.calls('GET', '/api/pos/spares')[0]?.url.searchParams.get('status')).toBe('OPEN');
  });
});
