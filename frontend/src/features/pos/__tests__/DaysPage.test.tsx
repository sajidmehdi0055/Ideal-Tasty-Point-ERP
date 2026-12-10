import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { DaysPage } from '../order/DaysPage';
import type { BusinessDay } from '../types';
import { DAY, json } from './pos2-fixtures';

/* Business days (contract 6.4, 7.1): pos.day.manage — Owner, Manager and Cashier by default. */

const CLOSED: BusinessDay = {
  ...DAY, id: 'day0', business_date: '2026-12-12', status: 'CLOSED', last_token: 87, closed_by_name: 'Sana Riaz',
  closed_at: '2026-12-12T18:00:00.000Z', order_count: 90, open_order_count: 0,
};

describe('Business days', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists days newest first; a Cashier closes the open day (refused while orders are not Done)', async () => {
    let closeAttempt = 0;
    const api = stubApi({
      'GET /api/pos/days': () => json([DAY, CLOSED]),
      'POST /api/pos/days/day1/close': () => {
        closeAttempt += 1;
        if (closeAttempt === 1) return apiError(409, 'DAY_HAS_OPEN_ORDERS', 'Open', { count: 0, orders: [] });
        return json({ ...DAY, status: 'CLOSED', closed_by_name: 'Sana Riaz', closed_at: '2026-12-13T19:00:00.000Z' });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'CASHIER', route: '/pos/days' });
    const list = await screen.findByRole('list', { name: 'Business days' });
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      expect.stringContaining('13 Dec'),
      expect.stringContaining('12 Dec'),
    ]);
    expect(screen.queryByRole('button', { name: 'Start day' })).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    expect(dialog.textContent).not.toMatch(/screen|sign(ed)? ?out/i);
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    await within(dialog).findByText('Every listed order is Done now. Close the day again.');
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Close the day?' })).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/days/day1/close')).toHaveLength(2);
    // The list, the dialog's fresh read of the day (MINOR-4, limit 1) and the list again after the close.
    expect(api.calls('GET', '/api/pos/days').map(call => call.url.searchParams.get('limit'))).toEqual([expect.any(String), '1', expect.any(String)]);
  });

  it('offers Start day when no day is open', async () => {
    const api = stubApi({ 'GET /api/pos/days': () => json([CLOSED]), 'POST /api/pos/days/start': () => json(DAY, 201) });
    const user = userEvent.setup();
    renderWithAuth(<DaysPage />, { role: 'MANAGER', route: '/pos/days' });
    await user.click(await screen.findByRole('button', { name: 'Start day' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/days/start')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/days/start')[0]!.body).toEqual({});
  });

  it('is a no-access page without pos.day.manage', () => {
    const api = stubApi({});
    renderWithAuth(<DaysPage />, { permissions: ['pos.order.view'], route: '/pos/days' });
    expect(screen.getByText("You don't have access to Business days")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });
});
