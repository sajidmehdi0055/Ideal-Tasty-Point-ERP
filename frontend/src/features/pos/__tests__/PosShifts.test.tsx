import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { MyShiftPage } from '../pay/MyShiftPage';
import { ShiftsPage } from '../pay/ShiftsPage';
import type { ShiftSummary } from '../types';
import { DAY } from './pos2-fixtures';
import { json, MY_SHIFT, shiftDetail } from './pos3-fixtures';

/* My shift and Shifts (docs/engineering/pos-3-contract.md 8, 13.6, 13.7, 14.3). */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const dialogNamed = (name: string | RegExp) => screen.getByRole('dialog', { name });

describe('My shift (13.6)', () => {
  it('one request shows the tiles: expected cash in the drawer, cash sales, collections, cash in, cash out, float; per method; entries', async () => {
    const api = stubApi({ 'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }) });
    renderWithAuth(<MyShiftPage />, { role: 'CASHIER', route: '/pos/shift' });
    expect(await screen.findByTestId('tile-expected')).toHaveTextContent('Expected cash in drawerRs 20,150');
    expect(screen.getByLabelText('Shift figures')).not.toHaveAttribute('data-compact'); // My shift keeps the page grid (QA MINOR-2)
    expect(screen.getByTestId('tile-cash-sales')).toHaveTextContent('Rs 12,850');
    expect(screen.getByTestId('tile-collections')).toHaveTextContent('Rs 1,500');
    expect(screen.getByTestId('tile-cash-in')).toHaveTextContent('Rs 1,000');
    expect(screen.getByTestId('tile-cash-out')).toHaveTextContent('Rs 200');
    expect(screen.getByTestId('tile-float')).toHaveTextContent('Rs 5,000');
    expect(screen.getByTestId('method-CARD')).toHaveTextContent('Card (3)Rs 4,300');
    expect(screen.getByTestId('method-CREDIT')).toHaveTextContent('Rs 1,700');
    expect(within(screen.getByRole('list', { name: 'Cash entries' })).getAllByRole('listitem')[0]).toHaveTextContent('Cash out');
    expect(api.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cash out shows the drawer and is blocked beyond it; a saved entry updates the figures from its answer with an Idempotency-Key', async () => {
    const api = stubApi({
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      'POST /api/pos/shifts/sh1/cash-entries': () => json(shiftDetail({ figures: { ...shiftDetail().figures, cash_out: '700.00', expected_cash: '19650.00' } }), 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { role: 'CASHIER', route: '/pos/shift' });
    await user.click(await screen.findByRole('button', { name: 'Cash out' }));
    const dialog = dialogNamed('Cash out');
    expect(within(dialog).getByTestId('drawer-now')).toHaveTextContent('In the drawer now: Rs 20,150');
    await user.type(within(dialog).getByLabelText(/Amount/), '25000');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Drop to the safe');
    expect(within(dialog).getByText('The drawer has only Rs 20,150.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cash out' })).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/Amount/));
    await user.type(within(dialog).getByLabelText(/Amount/), '500');
    await user.click(within(dialog).getByRole('button', { name: 'Cash out' }));
    await waitFor(() => expect(screen.getByTestId('tile-expected')).toHaveTextContent('Rs 19,650'));
    expect(api.calls('POST', '/api/pos/shifts/sh1/cash-entries')[0]!.body).toEqual({ kind: 'CASH_OUT', amount: '500.00', reason: 'Drop to the safe' });
    const headers = api.fetchMock.mock.calls.find(([input]) => String(input).includes('cash-entries'))![1]!.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(api.calls('GET', '/api/pos/shifts/current')).toHaveLength(1);
  });

  it('close: the difference is red when short, amber when over, green at 0; a reason is required for a difference; SHIFT_CHANGED updates the expected cash', async () => {
    let attempt = 0;
    const api = stubApi({
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      'POST /api/pos/shifts/sh1/close': () => {
        attempt += 1;
        if (attempt === 1) return apiError(409, 'SHIFT_CHANGED', 'changed', { figures: { ...shiftDetail().figures, cash_collections: '2000.00', expected_cash: '20650.00' } });
        return json(shiftDetail({ status: 'CLOSED', closed_at: '2026-12-13T16:00:00.000Z', closed_by_name: 'Sana Riaz', closed_by_id: 'user-cashier', expected_cash: '20650.00', counted_cash: '20600.00', cash_difference: '-50.00', close_note: 'Gave 50 extra change' }));
      },
    });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { role: 'CASHIER', route: '/pos/shift' });
    await user.click(await screen.findByRole('button', { name: 'Close shift' }));
    const dialog = dialogNamed('Close my shift');
    expect(within(dialog).getByTestId('close-expected')).toHaveTextContent('Rs 20,150');
    const counted = within(dialog).getByLabelText(/Counted cash/);
    await user.type(counted, '20100');
    expect(within(dialog).getByTestId('difference')).toHaveAttribute('data-tone', 'short');
    expect(within(dialog).getByTestId('difference')).toHaveTextContent('−50');
    expect(within(dialog).getByTestId('difference')).toHaveClass('text-danger-700');
    expect(within(dialog).getByRole('button', { name: 'Close shift' })).toBeDisabled();
    await user.clear(counted);
    await user.type(counted, '20170');
    expect(within(dialog).getByTestId('difference')).toHaveAttribute('data-tone', 'excess');
    expect(within(dialog).getByTestId('difference')).toHaveClass('text-warning-700');
    await user.clear(counted);
    await user.type(counted, '20150');
    expect(within(dialog).getByTestId('difference')).toHaveAttribute('data-tone', 'even');
    expect(within(dialog).getByTestId('difference')).toHaveClass('text-success-700');
    expect(within(dialog).getByRole('button', { name: 'Close shift' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Close shift' }));
    // Money came in meanwhile: the dialog shows the new expected cash; counted 20,150 is now short by 500.
    expect(await within(dialog).findByTestId('close-expected')).toHaveTextContent('Rs 20,650');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('The expected cash is now Rs 20,650');
    expect(within(dialog).getByTestId('difference')).toHaveTextContent('−500');
    await user.clear(counted);
    await user.type(counted, '20600');
    await user.type(within(dialog).getByLabelText(/Reason for the difference/), 'Gave 50 extra change');
    await user.click(within(dialog).getByRole('button', { name: 'Close shift' }));
    expect(await screen.findByTestId('closed-summary')).toHaveTextContent('Shift closed');
    expect(api.calls('POST', '/api/pos/shifts/sh1/close')[0]!.body).toEqual({ counted_cash: '20150.00', expected_cash: '20150.00' });
    expect(api.calls('POST', '/api/pos/shifts/sh1/close')[1]!.body).toEqual({ counted_cash: '20600.00', expected_cash: '20650.00', note: 'Gave 50 extra change' });
    await user.click(screen.getByRole('button', { name: 'Print shift report' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  });

  it('400 CLOSE_NOTE_REQUIRED marks the reason field', async () => {
    stubApi({
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      'POST /api/pos/shifts/sh1/close': () => apiError(400, 'CLOSE_NOTE_REQUIRED', 'note'),
    });
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { role: 'CASHIER', route: '/pos/shift' });
    await user.click(await screen.findByRole('button', { name: 'Close shift' }));
    const dialog = dialogNamed('Close my shift');
    await user.type(within(dialog).getByLabelText(/Counted cash/), '20150');
    await user.click(within(dialog).getByRole('button', { name: 'Close shift' }));
    expect(await within(dialog).findByText('Write the reason for the difference (required).')).toBeInTheDocument();
  });
});

function row(overrides: Partial<ShiftSummary>): ShiftSummary {
  return { ...MY_SHIFT, ...overrides };
}
const CLOSED_BY_MANAGER = row({
  id: 'sh3', cashier_id: 'user-ali', cashier_name: 'Ali', counter_name: 'POS 2', status: 'CLOSED', closed_at: '2026-12-13T15:00:00.000Z',
  closed_by_name: 'Bilal Khan', closed_by_id: 'user-manager', expected_cash: '9000.00', counted_cash: '8950.00', cash_difference: '-50.00', cash_out_total: '700.00',
});
const CLOSED_BY_CASHIER = row({
  id: 'sh4', cashier_id: 'user-ali', cashier_name: 'Ali', counter_name: 'POS 2', status: 'CLOSED', closed_at: '2026-12-13T15:00:00.000Z',
  closed_by_name: 'Ali', closed_by_id: 'user-ali', expected_cash: '9000.00', counted_cash: '9020.00', cash_difference: '20.00', cash_out_total: '700.00',
});
const MANAGER_OWN = row({ id: 'sh5', cashier_id: 'user-manager', cashier_name: 'Bilal Khan', status: 'CLOSED', closed_at: '2026-12-13T15:00:00.000Z', closed_by_id: 'user-manager', closed_by_name: 'Bilal Khan', expected_cash: '100.00', counted_cash: '100.00', cash_difference: '0.00' });

describe('Shifts (13.7)', () => {
  function shiftsApi(rows: ShiftSummary[]) {
    return stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'GET /api/pos/shifts': () => new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json', 'X-Not-Reviewed-Count': '3' } }),
      'GET /api/pos/shifts/sh3': () => json(shiftDetail({ ...CLOSED_BY_MANAGER, close_note: 'Short 50' })),
      'GET /api/pos/shifts/sh4': () => json(shiftDetail({ ...CLOSED_BY_CASHIER, close_note: 'Extra 20' })),
      'GET /api/pos/shifts/sh5': () => json(shiftDetail({ ...MANAGER_OWN })),
      'GET /api/pos/shifts/sh1': () => json(shiftDetail({ ...MY_SHIFT, cashier_id: 'user-ali', cashier_name: 'Ali' })),
      'POST /api/pos/shifts/sh4/review': () => json(shiftDetail({ ...CLOSED_BY_CASHIER, reviewed: true, reviewed_by_name: 'Bilal Khan', review_note: 'OK' })),
    });
  }

  it('rows show the difference colours and, on Not reviewed rows, the cash-out total; the not-reviewed count is on the filter', async () => {
    const api = shiftsApi([CLOSED_BY_MANAGER, CLOSED_BY_CASHIER, MANAGER_OWN]);
    const user = userEvent.setup();
    renderWithAuth(<ShiftsPage />, { role: 'MANAGER', route: '/pos/shifts' });
    const table = await screen.findByRole('table', { name: 'Shifts' });
    expect(within(screen.getByTestId('shift-row-sh3')).getByTestId('difference')).toHaveAttribute('data-tone', 'short');
    expect(within(screen.getByTestId('shift-row-sh4')).getByTestId('difference')).toHaveAttribute('data-tone', 'excess');
    expect(within(screen.getByTestId('shift-row-sh5')).getByTestId('difference')).toHaveAttribute('data-tone', 'even');
    expect(within(screen.getByTestId('shift-row-sh3')).getByTestId('cash-out-total')).toHaveTextContent('Rs 700');
    expect(table).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /^Not reviewed\s*\(3\)$/ })).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/shifts')[0]!.url.searchParams.get('day_id')).toBe('day1');
    await user.click(screen.getByRole('tab', { name: /^Not reviewed/ }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/shifts')).toHaveLength(2));
    expect(Object.fromEntries(api.calls('GET', '/api/pos/shifts')[1]!.url.searchParams)).toMatchObject({ status: 'CLOSED', reviewed: 'false' });
  });

  it('Review is hidden for the shift the reviewer closed (MINOR-2) and for his own shift; shown otherwise, and the row updates from the answer', async () => {
    shiftsApi([CLOSED_BY_MANAGER, CLOSED_BY_CASHIER, MANAGER_OWN]);
    const user = userEvent.setup();
    renderWithAuth(<ShiftsPage />, { role: 'MANAGER', route: '/pos/shifts' });
    await screen.findByRole('table', { name: 'Shifts' });

    await user.click(screen.getByTestId('shift-row-sh3').querySelector('button')!);
    let drawer = await screen.findByRole('dialog', { name: 'Shift' });
    await within(drawer).findByTestId('tile-expected');
    // QA MINOR-2 (pos-4-contract 22): the dialog uses the compact figures (three columns at most, labels wrap).
    expect(within(drawer).getByLabelText('Shift figures')).toHaveAttribute('data-compact', 'true');
    expect(within(drawer).queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole('button', { name: 'Close' }));

    await user.click(screen.getByTestId('shift-row-sh5').querySelector('button')!);
    drawer = await screen.findByRole('dialog', { name: 'Shift' });
    await within(drawer).findByTestId('tile-expected');
    expect(within(drawer).queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole('button', { name: 'Close' }));

    await user.click(screen.getByTestId('shift-row-sh4').querySelector('button')!);
    drawer = await screen.findByRole('dialog', { name: 'Shift' });
    await within(drawer).findByTestId('tile-expected');
    expect(within(drawer).getByRole('region', { name: 'Review' })).toHaveTextContent("cashier's reason: Extra 20");
    await user.type(within(drawer).getByLabelText('Review note (optional)'), 'OK');
    await user.click(within(drawer).getByRole('button', { name: 'Review' }));
    await waitFor(() => expect(within(screen.getByTestId('shift-row-sh4')).getByText('Reviewed')).toBeInTheDocument());
  });

  it('a shift left open by another cashier: "Close shift" says whose drawer is being counted', async () => {
    shiftsApi([row({ cashier_id: 'user-ali', cashier_name: 'Ali' })]);
    const user = userEvent.setup();
    renderWithAuth(<ShiftsPage />, { role: 'MANAGER', route: '/pos/shifts' });
    await screen.findByRole('table', { name: 'Shifts' });
    await user.click(screen.getByTestId('shift-row-sh1').querySelector('button')!);
    const drawer = await screen.findByRole('dialog', { name: 'Shift' });
    await within(drawer).findByTestId('tile-expected');
    await user.click(within(drawer).getByRole('button', { name: 'Close shift' }));
    expect(await screen.findByText("You are closing Ali's shift; count the drawer now.")).toBeInTheDocument();
  });
});
