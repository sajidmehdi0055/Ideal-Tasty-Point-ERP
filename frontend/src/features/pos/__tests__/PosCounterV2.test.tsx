import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { HeaderSlotContext } from '../../../app/shell/Header';
import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { PosPage } from '../order/PosPage';
import { riderAssignable } from '../lists/order-actions';
import { SLIP_ROOT_ID } from '../order/KitchenSlip';
import { orderHandle } from '../order/shared';
import type { PosStart } from '../types';
import { createdOrder } from './pos2-fixtures';
import { bill, json, orderRow, payRoutes, payStart, receipt } from './pos3-fixtures';
import { ASLAM, IMRAN, ROW_DELIVERY, ROW_DELIVERY_2 } from './pos4-fixtures';
import { listRow, SUMMARY } from './mahir2-fixtures';

/* Counter v2 Part 1 (docs/engineering/pos-counter-v2-part1-contract.md): header tabs, status bar; the row actions moved to Done orders (Mahir 2.3). */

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
        'GET /api/pos/orders': () => json([ROW_TAKEAWAY, ROW_DELIVERY, ROW_DINE, DONE_WITH_RIDER, DONE_PAID].map(row => listRow(row))),
        'GET /api/pos/orders/summary': () => json(SUMMARY),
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

async function openDone(permissions?: string[]): Promise<User> {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', ...(permissions ? { permissions } : {}) });
  await screen.findByTestId('tile-a1');
  await user.click(screen.getByRole('tab', { name: 'Done orders' }));
  await screen.findByTestId('done-row-o20');
  return user;
}

/** Opens a row's Action menu and returns its items' names. */
async function actionsOf(user: User, label: string): Promise<string[]> {
  await user.click(screen.getByRole('button', { name: label }));
  return within(screen.getByRole('menu')).getAllByRole('menuitem').map(item => item.textContent ?? '');
}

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


describe('Done orders: the moved row actions (contract 3; was Order history)', () => {
  it('riderAssignable follows the hand-over rule: delivery, no rider, no approval waiting, not with a rider', () => {
    expect(riderAssignable(ROW_DELIVERY)).toBe(true);
    expect(riderAssignable(ROW_TAKEAWAY)).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, rider_id: 'r1' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'APPROVAL_PENDING' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'WITH_RIDER' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'CANCELLED' })).toBe(false);
    expect(riderAssignable({ ...ROW_DELIVERY, payment_state: 'WRITTEN_OFF' })).toBe(false);
  });

  it('"Rider chunein" only on delivery rows without a rider; it opens the existing hand-over dialog', async () => {
    stub();
    const user = await openDone();
    expect(await actionsOf(user, 'Actions: Token 6 #1021')).not.toContain('Rider chunein');
    await user.keyboard('{Escape}');
    expect(await actionsOf(user, 'Actions: Token 5 #1020')).not.toContain('Rider chunein');
    await user.keyboard('{Escape}');
    expect(await actionsOf(user, 'Actions: Token 23 #1043')).toContain('Rider chunein');
    await user.click(screen.getByRole('menuitem', { name: 'Rider chunein' }));
    expect(await screen.findByRole('dialog', { name: /^Hand over to rider — Token 23/ })).toBeInTheDocument();
  });

  it('without pos.delivery.handover there is no "Rider chunein"', async () => {
    stub();
    const user = await openDone(defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.handover'));
    expect(await actionsOf(user, 'Actions: Token 23 #1043')).not.toContain('Rider chunein');
  });

  it('View opens the order detail', async () => {
    const api = stub();
    const user = await openDone();
    await actionsOf(user, 'Actions: Token 21 #1041');
    await user.click(screen.getByRole('menuitem', { name: 'View' }));
    expect(await screen.findByRole('dialog', { name: /Token 21/ })).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders/o1')).toHaveLength(1));
  });

  it('Bill print: an unpaid order prints the recorded unpaid bill; a paid order the counted reprint; with-rider rows cannot', async () => {
    const api = stub({
      'POST /api/pos/orders/o1/unpaid-bill/print': () => json({ receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [], total: '4450.00' }) }),
      'GET /api/pos/orders/o20/bill': () => json({ bill: bill({ id: 'b20', order_id: 'o20' }), receipt: receipt() }),
      'POST /api/pos/bills/b20/reprint': () => json({ bill: bill({ id: 'b20', reprint_count: 1 }), receipt: receipt({ duplicate: true, reprint_no: 1 }) }),
    });
    const user = await openDone();
    await actionsOf(user, 'Actions: Token 21 #1041');
    await user.click(screen.getByRole('menuitem', { name: 'Bill print' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders/o1/unpaid-bill/print')).toHaveLength(1));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));

    await actionsOf(user, 'Actions: Token 5 #1020');
    await user.click(screen.getByRole('menuitem', { name: 'Bill print' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/bills/b20/reprint')).toHaveLength(1));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(2));

    expect(await actionsOf(user, 'Actions: Token 6 #1021')).not.toContain('Bill print');
  });

  it('Bill print of a paid order needs pos.bill.reprint', async () => {
    stub();
    const user = await openDone(defaultPermissions('CASHIER').filter(code => code !== 'pos.bill.reprint'));
    expect(await actionsOf(user, 'Actions: Token 5 #1020')).not.toContain('Bill print');
    await user.keyboard('{Escape}');
    expect(await actionsOf(user, 'Actions: Token 21 #1041')).toContain('Bill print');
  });

  it('Kitchen slip (KOT): an order with two tickets asks which slip, then prints it', async () => {
    stub();
    const user = await openDone();
    await actionsOf(user, 'Actions: Token 21 #1041');
    await user.click(screen.getByRole('menuitem', { name: 'Kitchen slip (KOT)' }));
    const dialog = await screen.findByRole('dialog', { name: /^Kitchen slips/ });
    await user.click(within(dialog).getByRole('button', { name: 'Print kitchen slip: Pizza' }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.getElementById(SLIP_ROOT_ID)).toBeNull());
  });

  it('Receive bill opens the pay dialog of an unpaid order; a paid order has none', async () => {
    stub();
    const user = await openDone();
    expect(await actionsOf(user, 'Actions: Token 5 #1020')).not.toContain('Receive bill');
    await user.keyboard('{Escape}');
    await actionsOf(user, 'Actions: Token 21 #1041');
    await user.click(screen.getByRole('menuitem', { name: 'Receive bill' }));
    expect(await screen.findByRole('dialog', { name: /^Pay · Token 21/ })).toBeInTheDocument();
  });

  it('Receive bill is not offered without pos.payment.take', async () => {
    stub();
    const user = await openDone(defaultPermissions('CASHIER').filter(code => code !== 'pos.payment.take'));
    expect(await actionsOf(user, 'Actions: Token 21 #1041')).not.toContain('Receive bill');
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
    expect(within(slot).getByRole('tab', { name: 'Done orders' })).toBeInTheDocument();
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
