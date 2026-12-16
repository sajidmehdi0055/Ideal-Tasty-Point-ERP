import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { HeaderSlotContext } from '../../../app/shell/Header';
import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { PosPage } from '../order/PosPage';
import { historyRows, riderAssignable } from '../order/OrderHistory';
import { SLIP_ROOT_ID } from '../order/KitchenSlip';
import { orderHandle } from '../order/shared';
import type { PosStart } from '../types';
import { createdOrder } from './pos2-fixtures';
import { bill, json, orderRow, payRoutes, payStart, receipt } from './pos3-fixtures';
import { ASLAM, IMRAN, ROW_DELIVERY, ROW_DELIVERY_2 } from './pos4-fixtures';

/* Counter v2 Part 1 (docs/engineering/pos-counter-v2-part1-contract.md): header tabs, status bar, Order history and its icon actions. */

type User = ReturnType<typeof userEvent.setup>;

const ROW_TAKEAWAY = orderRow({ id: 'o1', order_number: 1041, token_no: 21, customer_name: 'Ali', created_at: '2026-12-13T11:50:00.000Z' });
const ROW_DINE = orderRow({ id: 'o2', order_number: 1042, token_no: null, order_type: 'DINE_IN', table_name: 'T4', created_at: '2026-12-13T11:40:00.000Z', live_version: '11' });
const DONE_PAID = orderRow({
  id: 'o20', order_number: 1020, token_no: 5, kitchen_status: 'DONE', payment_state: 'PAID', created_at: '2026-12-13T10:00:00.000Z',
  done_at: '2026-12-13T10:20:00.000Z', items_total: '850.00', live_version: '5',
});
const DONE_WITH_RIDER = orderRow({
  id: 'o21', order_number: 1021, token_no: 6, order_type: 'DELIVERY', kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: 'r1',
  created_at: '2026-12-13T10:05:00.000Z', done_at: '2026-12-13T10:30:00.000Z', live_version: '6',
});

function start(overrides: Partial<PosStart> = {}): PosStart {
  return payStart({
    riders: [IMRAN, ASLAM],
    board: { in_kitchen: [ROW_TAKEAWAY, ROW_DINE, ROW_DELIVERY_2], ready: [ROW_DELIVERY], truncated: false },
    ...overrides,
  });
}

function stub(routes: Record<string, RouteHandler> = {}, startData: PosStart = start()) {
  return stubApi(
    payRoutes(
      {
        'GET /api/pos/orders': ({ url }) => json(url.searchParams.get('state') === 'DONE' ? [DONE_PAID, DONE_WITH_RIDER] : []),
        'GET /api/pos/orders/o1': () => json(createdOrder({ ...ROW_TAKEAWAY, live_version: '10' })),
        'GET /api/pos/orders/o9': () => json(createdOrder({ ...ROW_DELIVERY })),
        'GET /api/pos/shifts/current': () => json({ shift: null }),
        'GET /api/pos/orders/handover-candidates': () => json([]),
        ...routes,
      },
      startData,
    ),
  );
}

async function openHistory(permissions?: string[]): Promise<User> {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', ...(permissions ? { permissions } : {}) });
  await screen.findByTestId('tile-a1');
  await user.click(screen.getByRole('tab', { name: 'Order history' }));
  await screen.findByTestId('history-row-o20');
  return user;
}

const historyTable = () => screen.getByRole('table', { name: 'Order history' });
const shownIds = () =>
  within(historyTable())
    .getAllByRole('row')
    .slice(1)
    .map(row => row.getAttribute('data-testid')?.replace('history-row-', ''));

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

describe('Order history: rows and the type filter (contract 6)', () => {
  it('historyRows: newest first; Delivery and Takeaway filter by order type, All keeps dine-in', () => {
    const rows = [DONE_PAID, ROW_DINE, ROW_TAKEAWAY, DONE_WITH_RIDER, ROW_DELIVERY];
    expect(historyRows(rows, 'ALL').map(row => row.id)).toEqual(['o1', 'o9', 'o2', 'o21', 'o20']);
    expect(historyRows(rows, 'DELIVERY').map(row => row.id)).toEqual(['o9', 'o21']);
    expect(historyRows(rows, 'TAKEAWAY').map(row => row.id)).toEqual(['o1', 'o20']);
  });

  it("shows the board's rows and the day's Done rows (GET /api/pos/orders?state=DONE&day_id=); the tabs filter in the browser", async () => {
    const api = stub();
    const user = await openHistory();
    const doneCalls = api.calls('GET', '/api/pos/orders');
    expect(doneCalls).toHaveLength(1);
    expect(shownIds()).toEqual(['o1', 'o9', 'o10', 'o2', 'o21', 'o20']);

    await user.click(within(screen.getByRole('tablist', { name: 'Order history' })).getByRole('tab', { name: 'Delivery' }));
    expect(shownIds()).toEqual(['o9', 'o10', 'o21']);
    await user.click(within(screen.getByRole('tablist', { name: 'Order history' })).getByRole('tab', { name: 'Takeaway' }));
    expect(shownIds()).toEqual(['o1', 'o20']);
    await user.click(within(screen.getByRole('tablist', { name: 'Order history' })).getByRole('tab', { name: 'All' }));
    expect(shownIds()).toHaveLength(6);
    // The filter never asks the server again.
    expect(api.calls('GET', '/api/pos/orders')).toHaveLength(1);
  });

  it('loading and error states of the Done rows (with an empty board)', async () => {
    let fail = true;
    stub(
      { 'GET /api/pos/orders': () => (fail ? new Response('{}', { status: 500 }) : json([DONE_PAID])) },
      start({ board: { in_kitchen: [], ready: [], truncated: false } }),
    );
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(screen.getByRole('tab', { name: 'Order history' }));
    expect(await screen.findByText("Couldn't load today's orders")).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByTestId('history-row-o20')).toBeInTheDocument();
    await user.click(within(screen.getByRole('tablist', { name: 'Order history' })).getByRole('tab', { name: 'Delivery' }));
    expect(screen.getByText('No order in this tab')).toBeInTheDocument();
  });
});

describe('Order history: icon actions (contract 6)', () => {
  it('"Rider chunein" only on delivery rows without a rider; it opens the existing hand-over dialog', async () => {
    stub();
    const user = await openHistory();
    expect(within(screen.getByTestId('history-row-o9')).getByRole('button', { name: 'Rider chunein: Token 23' })).toBeInTheDocument();
    expect(within(screen.getByTestId('history-row-o10')).getByRole('button', { name: 'Rider chunein: Token 24' })).toBeInTheDocument();
    for (const id of ['o1', 'o2', 'o20', 'o21']) {
      expect(within(screen.getByTestId(`history-row-${id}`)).queryByRole('button', { name: /^Rider chunein/ })).not.toBeInTheDocument();
    }
    // The delivery row out with a rider shows his name.
    expect(screen.getByTestId('history-row-o21')).toHaveTextContent('Imran');

    await user.click(screen.getByRole('button', { name: 'Rider chunein: Token 23' }));
    expect(await screen.findByRole('dialog', { name: /^Hand over to rider — Token 23/ })).toBeInTheDocument();
  });

  it('riderAssignable follows the hand-over rule: delivery, no rider, no approval waiting, not with a rider', () => {
    expect(riderAssignable(ROW_DELIVERY)).toBe(true);
    expect(riderAssignable(ROW_TAKEAWAY)).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, rider_id: 'r1' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'APPROVAL_PENDING' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'WITH_RIDER' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'CANCELLED' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'WRITTEN_OFF' })).toBe(false);
  });

  it('without pos.delivery.handover there is no "Rider chunein"', async () => {
    stub();
    await openHistory(defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.handover'));
    expect(screen.queryByRole('button', { name: /^Rider chunein/ })).not.toBeInTheDocument();
  });

  it('View opens the order detail', async () => {
    const api = stub();
    const user = await openHistory();
    await user.click(screen.getByRole('button', { name: 'View Token 21' }));
    expect(await screen.findByRole('dialog', { name: /Token 21/ })).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders/o1')).toHaveLength(1));
  });

  it('Bill print: an unpaid order prints the recorded unpaid bill; a paid order the counted reprint; with-rider rows cannot', async () => {
    const api = stub({
      'POST /api/pos/orders/o1/unpaid-bill/print': () => json({ receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [], total: '4450.00' }) }),
      'GET /api/pos/orders/o20/bill': () => json({ bill: bill({ id: 'b20', order_id: 'o20' }), receipt: receipt() }),
      'POST /api/pos/bills/b20/reprint': () => json({ bill: bill({ id: 'b20', reprint_count: 1 }), receipt: receipt({ duplicate: true, reprint_no: 1 }) }),
    });
    const user = await openHistory();
    await user.click(screen.getByRole('button', { name: 'Bill print: Token 21' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders/o1/unpaid-bill/print')).toHaveLength(1));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Bill print: Token 5' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/bills/b20/reprint')).toHaveLength(1));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2));

    expect(screen.getByRole('button', { name: 'Bill print: Token 6' })).toBeDisabled();
  });

  it('Bill print of a paid order needs pos.bill.reprint', async () => {
    stub();
    await openHistory(defaultPermissions('CASHIER').filter(code => code !== 'pos.bill.reprint'));
    expect(screen.getByRole('button', { name: 'Bill print: Token 5' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Bill print: Token 21' })).toBeEnabled();
  });

  it('Kitchen slip print: an order with two tickets asks which slip, then prints it', async () => {
    stub();
    const user = await openHistory();
    await user.click(screen.getByRole('button', { name: 'Kitchen slip print: Token 21' }));
    const dialog = await screen.findByRole('dialog', { name: /^Kitchen slips/ });
    await user.click(within(dialog).getByRole('button', { name: 'Print kitchen slip: Pizza' }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.getElementById(SLIP_ROOT_ID)).toBeNull());
  });

  it('Receive bill opens the pay dialog of an unpaid order; it is disabled for a paid order and without pos.payment.take', async () => {
    stub();
    const user = await openHistory();
    expect(screen.getByRole('button', { name: 'Receive bill: Token 5' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Receive bill: Token 21' }));
    expect(await screen.findByRole('dialog', { name: /^Pay · Token 21/ })).toBeInTheDocument();
  });

  it('Receive bill is disabled without pos.payment.take', async () => {
    stub();
    await openHistory(defaultPermissions('CASHIER').filter(code => code !== 'pos.payment.take'));
    expect(screen.getByRole('button', { name: 'Receive bill: Token 21' })).toBeDisabled();
  });
});

describe('Counter v2 layout (contract 1, 2)', () => {
  it('the view tabs render into the header slot when the shell gives one; the day and shift sit in the bottom status bar', async () => {
    stub();
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    renderWithAuth(
      <HeaderSlotContext.Provider value={slot}>
        <PosPage />
      </HeaderSlotContext.Provider>,
      { role: 'CASHIER', route: '/pos' },
    );
    await screen.findByTestId('tile-a1');
    expect(within(slot).getByRole('tablist', { name: 'Counter' })).toBeInTheDocument();
    expect(within(slot).getByRole('tab', { name: 'Order history' })).toBeInTheDocument();
    const bar = screen.getByLabelText('Status bar');
    expect(within(bar).getByTestId('day-status')).toBeInTheDocument();
    expect(within(bar).getByTestId('shift-chip')).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Close day' })).toBeInTheDocument();
    expect(within(bar).getByRole('link', { name: 'Business days' })).toBeInTheDocument();
    slot.remove();
  });
});

describe('orderHandle', () => {
  it('does not double the word Table for a table already named "Table 3"', () => {
    expect(orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: 'Table 3' })).toBe('Table 3');
    expect(orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: 'T4' })).toBe('Table T4');
    expect(orderHandle({ order_type: 'DINE_IN', token_no: null, table_name: 'Tablet' })).toBe('Table Tablet');
    expect(orderHandle({ order_type: 'TAKEAWAY', token_no: 7, table_name: null })).toBe('Token 7');
  });
});
