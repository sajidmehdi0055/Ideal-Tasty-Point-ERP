import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { MyShiftPage } from '../pay/MyShiftPage';
import { json, shiftDetail } from './pos3-fixtures';

/* PUR-2 (docs/engineering/pur-2-contract.md 13.4, 14.3; PKQ-83): Purchaser advance on My shift. */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CASHIER_WITH_ADVANCE = fakeUser('CASHIER', { permissions: [...defaultPermissions('CASHIER'), 'pos.cash.inout', 'purchaser.advance.drawer'] });
const RECIPIENTS = [
  { purchaser_id: 'pur-aslam', name: 'Aslam' },
  { purchaser_id: 'pur-bilal', name: 'Bilal' },
];
const GIVER_ANSWER = {
  view: 'GIVER',
  entry: { id: 'ce-1', kind: 'ADVANCE', amount: '5000.00', entry_date: '2026-12-13', created_at: '2026-12-13T10:00:00Z', source: 'POS_DRAWER', pos_counter_name: 'POS 1', reason: null, recorded_by_name: 'Sana Riaz' },
  pos: { shift_id: 'sh1', counter_name: 'POS 1', drawer_after: '15150.00' },
};

function keysOf(api: ReturnType<typeof stubApi>, part: string): string[] {
  return api.fetchMock.mock.calls
    .filter(([input]) => String(input).includes(part))
    .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']!);
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Purchaser advance' }));
  const dialog = screen.getByRole('dialog', { name: 'Purchaser advance' });
  await within(dialog).findByRole('option', { name: 'Aslam' });
  return dialog;
}

describe('My shift: Purchaser advance (13.4)', () => {
  it('the button shows only with purchaser.advance.drawer and an open shift', async () => {
    stubApi({ 'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }) });
    const { unmount } = renderWithAuth(<MyShiftPage />, { role: 'CASHIER', route: '/pos/shift' });
    expect(await screen.findByRole('button', { name: 'Cash out' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Purchaser advance' })).not.toBeInTheDocument();
    unmount();

    stubApi({ 'GET /api/pos/shifts/current': () => json({ shift: null }) });
    renderWithAuth(<MyShiftPage />, { user: CASHIER_WITH_ADVANCE, route: '/pos/shift' });
    expect(await screen.findByText('No open shift')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Purchaser advance' })).not.toBeInTheDocument();
  });

  it('picks a purchaser by name (no balance), confirms, sends source POS_DRAWER with a key, re-reads the shift', async () => {
    let shiftReads = 0;
    const api = stubApi({
      'GET /api/pos/shifts/current': () => {
        shiftReads += 1;
        return json({ shift: shiftReads === 1 ? shiftDetail() : shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '15150.00' } }) });
      },
      'GET /api/purchaser/advance-recipients': () => json(RECIPIENTS),
      'POST /api/purchaser/accounts/pur-aslam/advances': () => json(GIVER_ANSWER, 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { user: CASHIER_WITH_ADVANCE, route: '/pos/shift' });
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('purchaser-advance-drawer')).toHaveTextContent('POS 1 · In drawer Rs 20,150');
    expect(within(dialog).queryByText(/balance/i)).not.toBeInTheDocument();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Purchaser/ }), 'pur-aslam');
    await user.type(within(dialog).getByLabelText(/^Amount/), '5000');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(within(dialog).getByTestId('purchaser-advance-confirm')).toHaveTextContent('Give Rs 5,000 to Aslam from your drawer?');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(await screen.findByText('Advance given to Aslam')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('tile-expected')).toHaveTextContent('Rs 15,150'));
    expect(api.calls('POST', '/api/purchaser/accounts/pur-aslam/advances')[0]!.body).toEqual({ amount: '5000.00', source: 'POS_DRAWER' });
    expect(keysOf(api, '/advances')[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(screen.queryByRole('dialog', { name: 'Purchaser advance' })).not.toBeInTheDocument();
  });

  it('a lost answer keeps the same key for Retry', async () => {
    let posts = 0;
    const api = stubApi({
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      'GET /api/purchaser/advance-recipients': () => json(RECIPIENTS),
      'POST /api/purchaser/accounts/pur-bilal/advances': () => {
        posts += 1;
        return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : json(GIVER_ANSWER, 200);
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { user: CASHIER_WITH_ADVANCE, route: '/pos/shift' });
    const dialog = await openDialog(user);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Purchaser/ }), 'pur-bilal');
    await user.type(within(dialog).getByLabelText(/^Amount/), '700');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(await within(dialog).findByText(/Retry saves it once/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Advance given to Bilal')).toBeInTheDocument();
    const keys = keysOf(api, '/advances');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('maps CASH_OUT_EXCEEDS_DRAWER to "Only Rs … in your drawer" and blocks amounts above the drawer', async () => {
    stubApi({
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
      'GET /api/purchaser/advance-recipients': () => json(RECIPIENTS),
      'POST /api/purchaser/accounts/pur-aslam/advances': () => apiError(409, 'CASH_OUT_EXCEEDS_DRAWER', 'too much', { expected_cash: '3000.00' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { user: CASHIER_WITH_ADVANCE, route: '/pos/shift' });
    const dialog = await openDialog(user);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Purchaser/ }), 'pur-aslam');
    await user.type(within(dialog).getByLabelText(/^Amount/), '25000');
    expect(within(dialog).getByText('Only Rs 20,150 in your drawer.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Give advance' })).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/^Amount/));
    await user.type(within(dialog).getByLabelText(/^Amount/), '5000');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    // The server's figure is shown and also re-checks the typed amount.
    expect(await within(dialog).findAllByText('Only Rs 3,000 in your drawer.')).toHaveLength(2);
    expect(within(dialog).getByTestId('purchaser-advance-drawer')).toHaveTextContent('In drawer Rs 3,000');
  });

  it('SHIFT_NOT_OPEN says so and re-reads the shift', async () => {
    let shiftReads = 0;
    stubApi({
      'GET /api/pos/shifts/current': () => {
        shiftReads += 1;
        return json({ shift: shiftReads === 1 ? shiftDetail() : null });
      },
      'GET /api/purchaser/advance-recipients': () => json(RECIPIENTS),
      'POST /api/purchaser/accounts/pur-aslam/advances': () => apiError(409, 'SHIFT_NOT_OPEN', 'closed'),
    });
    const user = userEvent.setup();
    renderWithAuth(<MyShiftPage />, { user: CASHIER_WITH_ADVANCE, route: '/pos/shift' });
    const dialog = await openDialog(user);
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Purchaser/ }), 'pur-aslam');
    await user.type(within(dialog).getByLabelText(/^Amount/), '100');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(await screen.findByText('Your shift is not open')).toBeInTheDocument();
    expect(await screen.findByText('No open shift')).toBeInTheDocument();
    expect(shiftReads).toBe(2);
  });
});
