import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { dispatchLiveData } from '../../../lib/live';
import { formatTime } from '../../../lib/format';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import type { PermissionCode } from '../../../lib/auth-types';
import { riderState } from '../../dashboard/Money';
import { trailLine } from '../../activity/trail-text';
import { resolutionText } from '../../notifications/format';
import { PosPage } from '../order/PosPage';
import { RidersPage } from '../riders/RidersPage';
import { averageRound, ridersNow, tripsOf } from '../rider-hub/hub-math';
import { dispatcher, hop, riderOf } from './mahir93-fixtures';
import { ASLAM, H1, H2, IMRAN, outstanding } from './pos4-fixtures';
import { json, payRoutes, payStart } from './pos3-fixtures';

/* UI Counter 8 (docs/engineering/ui-counter-8-rider-return-contract.md): "Rider wapas", the return without the payment. */

beforeEach(() => localStorage.setItem('pos.counter_id', 'k1'));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const AT = '2026-12-13T12:05:00.000Z';
/** Imran back, with the Rs 3,900 still on him. */
const RETURNED = { ...IMRAN, away_orders: 0, away_since: null, returned_at: AT, next_due_at: null, live_version: '9' };
const answer = () => json({ rider: RETURNED });

async function openPanel(routes: Record<string, RouteHandler> = {}, permissions: PermissionCode[] = defaultPermissions('CASHIER'), riders = [IMRAN, ASLAM]) {
  const api = stubApi(
    payRoutes(
      {
        'GET /api/pos/orders/handover-candidates': () => json([]),
        'GET /api/pos/rider-handovers': () => json([]),
        'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ rider: { ...IMRAN, orders_due: '2900.00' }, handovers: [H1, H2] })),
        'POST /api/pos/riders/r1/return': answer,
        ...routes,
      },
      payStart({ riders }),
    ),
  );
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', permissions });
  await screen.findByTestId('tile-a1');
  await user.click(screen.getByTestId('riders-tab'));
  return { api, user };
}

describe('"Rider wapas" on the Counter', () => {
  it('shows his orders and what stays on him, sends the orders it showed, and he is no longer out; Receive stays', async () => {
    const { api, user } = await openPanel();
    expect(screen.getByTestId('riders-tab')).toHaveTextContent('Riders (1 out)');
    await user.click(screen.getByRole('button', { name: 'Rider wapas: Imran' }));
    const dialog = screen.getByRole('dialog', { name: 'Rider wapas aa gaya?' });
    expect(await within(dialog).findByText('Token 23 · Ali Khan')).toBeInTheDocument();
    expect(within(dialog).getByTestId('return-stays')).toHaveTextContent('Rs 3,900');
    // Rs 2,900 of the orders and Rs 1,000 change.
    expect(within(dialog).getByText('Pehle ke bills aur change').closest('li')).toHaveTextContent('Rs 1,000');
    await user.click(within(dialog).getByRole('button', { name: 'Haan, wapas aa gaya' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/riders/r1/return').map(call => call.body)).toEqual([{ handover_ids: ['h1', 'h2'] }]);
    expect(screen.getByTestId('riders-tab')).toHaveTextContent('Riders (0 out)');
    const card = screen.getByTestId('rider-row-r1');
    expect(card).toHaveTextContent(`Wapas ${formatTime(AT)}`);
    expect(card).toHaveTextContent('Rs 3,900');
    expect(card).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Rider wapas: Imran' })).not.toBeInTheDocument();
  });

  it('an order with a return already written is not sent and not listed', async () => {
    const { api, user } = await openPanel({
      'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ rider: IMRAN, handovers: [{ ...H1, returned_at: AT, returned_by_name: 'Sana' }, H2] })),
    });
    await user.click(screen.getByRole('button', { name: 'Rider wapas: Imran' }));
    await screen.findByText('Token 24 · Sara');
    expect(screen.queryByText('Token 23 · Ali Khan')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Haan, wapas aa gaya' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/riders/r1/return')[0]?.body).toEqual({ handover_ids: ['h2'] }));
  });

  it('he left again meanwhile (409): nothing is sent by itself; the list is read again and asked again', async () => {
    let posts = 0;
    let reads = 0;
    const { api, user } = await openPanel({
      'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ rider: IMRAN, handovers: (reads += 1) === 1 ? [H1] : [H1, H2] })),
      'POST /api/pos/riders/r1/return': () => ((posts += 1) === 1 ? apiError(409, 'RIDER_OUT_CHANGED') : answer()),
    });
    await user.click(screen.getByRole('button', { name: 'Rider wapas: Imran' }));
    await user.click(await screen.findByRole('button', { name: 'Haan, wapas aa gaya' }));
    expect(await screen.findByText('Token 24 · Sara')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('naya order');
    expect(posts).toBe(1);
    await user.click(screen.getByRole('button', { name: 'Haan, wapas aa gaya' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/riders/r1/return')[1]?.body).toEqual({ handover_ids: ['h1', 'h2'] }));
  });

  it('back with nothing else out: no button to write; Cancel writes nothing', async () => {
    const { api, user } = await openPanel({ 'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ rider: RETURNED, handovers: [{ ...H1, returned_at: AT }] })) });
    await user.click(screen.getByRole('button', { name: 'Rider wapas: Imran' }));
    await user.click(await screen.findByRole('button', { name: 'Band karein' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/riders/r1/return')).toHaveLength(0);
  });

  it('without pos.delivery.handover no button', async () => {
    await openPanel({}, defaultPermissions('CASHIER').filter(code => code !== 'pos.delivery.handover'));
    expect(screen.getByTestId('rider-row-r1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Rider wapas/ })).not.toBeInTheDocument();
  });

  it('back but unpaid past the due time is not late; a live row of a new trip makes him out again', async () => {
    await openPanel({}, undefined, [{ ...RETURNED, next_due_at: '2026-12-13T10:00:00.000Z' }]);
    expect(screen.getByTestId('rider-row-r1')).not.toHaveAttribute('data-late');
    expect(screen.getByTestId('riders-tab')).not.toHaveTextContent('late');
    const fields = { ...IMRAN, out_orders: 3, away_orders: 1, live_version: '20' };
    act(() => dispatchLiveData({ type: 'POS_RIDER', id: 'r1', version: '20', op: 'UPSERT', fields }));
    await waitFor(() => expect(screen.getByTestId('riders-tab')).toHaveTextContent('Riders (1 out)'));
  });

  it('only change left: "Change baqi", no return to write', async () => {
    await openPanel({}, undefined, [{ ...IMRAN, out_orders: 0, away_orders: 0, away_since: null, orders_due: '0.00', outstanding: '1000.00', next_due_at: null }]);
    expect(screen.getByTestId('rider-row-r1')).toHaveTextContent('Change baqi');
    expect(screen.queryByRole('button', { name: /^Rider wapas/ })).not.toBeInTheDocument();
  });
});

it('the Riders page: the button, then the time he came back', async () => {
  const api = stubApi({
    'GET /api/pos/riders/outstanding': () => json({ server_time: '2026-12-13T12:00:00.000Z', riders: [IMRAN] }),
    'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ rider: IMRAN, handovers: [H1, H2] })),
    'POST /api/pos/riders/r1/return': answer,
    'GET /api/pos/payment-methods': () => json([]),
    'GET /api/pos/bill-settings': () => apiError(404, 'NOT_FOUND'),
    'GET /api/pos/shifts/current': () => json({ shift: null }),
  });
  const user = userEvent.setup();
  renderWithAuth(<RidersPage />, { role: 'CASHIER', route: '/pos/riders' });
  await user.click(await screen.findByRole('button', { name: 'Rider wapas: Imran' }));
  await user.click(await screen.findByRole('button', { name: 'Haan, wapas aa gaya' }));
  expect(await screen.findByText(`Wapas ${formatTime(AT)}`)).toBeInTheDocument();
  expect(api.calls('POST', '/api/pos/riders/r1/return')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Rider wapas: Imran' })).not.toBeInTheDocument();
});

describe('the other readers', () => {
  const now = { now: Date.parse('2026-12-24T15:00:00.000Z'), offsetMs: 0 };
  const out = '2026-12-24T13:00:00.000Z';
  const back = '2026-12-24T13:30:00.000Z';
  const returned = hop('s1', 1, 'Area 1', out, null, { back_at: back, late: false, late_minutes: 0 });

  it('Riders board: a returned, unpaid order is neither out nor late, ends its trip and counts in the average', () => {
    const data = dispatcher([riderOf(1, 'BACK', 30, [returned])]);
    expect(ridersNow(data, [], now)[0]).toMatchObject({ state: 'BACK', out: 0, late: 0, since: back });
    expect(tripsOf(data, now)[0]).toMatchObject({ out: false, backAt: back, minutes: 30, late: 0 });
    expect(averageRound(data)).toBe(30);
  });

  it('the Riders page: a returned hand-over past its due time is not red, and the Hand-overs tab says "Wapas", not "Out"', async () => {
    const late = { ...H1, due_at: '2026-12-13T11:50:00.000Z' };
    const gone = { ...H2, due_at: '2026-12-13T11:50:00.000Z', returned_at: AT, returned_by_name: 'Sana' };
    stubApi({
      'GET /api/pos/riders/outstanding': () => json({ server_time: '2026-12-13T12:00:00.000Z', riders: [IMRAN] }),
      'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ rider: IMRAN, handovers: [late, gone] })),
      'GET /api/pos/rider-receipts': () => json([]),
      'GET /api/pos/rider-handovers': () => json([late, gone]),
      'GET /api/pos/payment-methods': () => json([]),
      'GET /api/pos/bill-settings': () => apiError(404, 'NOT_FOUND'),
      'GET /api/pos/shifts/current': () => json({ shift: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(<RidersPage />, { role: 'CASHIER', route: '/pos/riders?rider=r1' });
    const due = (id: string) => within(screen.getByTestId(`expand-handover-${id}`)).getByText(/^due /);
    await screen.findByTestId('expand-handover-h1');
    expect(due('h1')).toHaveClass('text-danger-700');
    expect(due('h2')).not.toHaveClass('text-danger-700');
    await user.click(screen.getByRole('tab', { name: 'Hand-overs' }));
    expect(await screen.findByTestId('history-h1')).toHaveTextContent('Out');
    expect(screen.getByTestId('history-h2')).toHaveTextContent(`Wapas ${formatTime(AT)}`);
    expect(screen.getByTestId('history-h2')).not.toHaveTextContent('Out');
  });

  it('the receive dialog: a returned order is not late', async () => {
    const past = { due_at: '2026-12-13T11:50:00.000Z' };
    const { user } = await openPanel({ 'GET /api/pos/riders/r1/outstanding': () => json(outstanding({ handovers: [{ ...H1, ...past }, { ...H2, ...past, returned_at: AT }] })) });
    await user.click(screen.getByTestId('rider-row-r1'));
    await screen.findByText(/Ali Khan/);
    expect(screen.getAllByText(/late 10 min/)).toHaveLength(1);
  });

  it('dashboard, Activity and the late alert say that he is back', () => {
    const rider = { rider_id: 'r1', name: 'Imran', out_orders: 2, outstanding: '2900.00', next_due_at: null, away_since: null, returned_at: back };
    expect(riderState(rider, now.now)).toEqual({ text: `Wapas ${formatTime(back)}`, late: false });
    // Out again with a new order, the old bills still unpaid: the minutes of this trip.
    expect(riderState({ ...rider, away_since: '2026-12-24T14:55:00.000Z', returned_at: null }, now.now)).toEqual({ text: '5 min se bahar', late: false });
    expect(resolutionText({ outcome: 'RETURNED', by_name: 'Sana', at: back })).toContain('Rider back by Sana');
    const trail = (kind: string) => trailLine({ kind, at: back, by_name: 'Sana', counter_name: null, department_name: null, details: { rider_name: 'Imran', amount: '950.00' } } as never, []);
    expect(trail('RIDER_RETURNED')).toMatchObject({ what: 'Rider wapas aaya', detail: 'Imran' });
    expect(trail('RIDER_RECEIVED')).toMatchObject({ what: 'Rider se paise liye', detail: 'Imran. Rs 950' });
  });
});
