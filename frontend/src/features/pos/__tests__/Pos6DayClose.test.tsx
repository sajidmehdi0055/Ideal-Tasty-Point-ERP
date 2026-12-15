import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { DaysPage } from '../order/DaysPage';
import { DayReportPage } from '../reports/DayReportPage';
import type { DayReport, DepartmentCounts } from '../types';
import { DAY, json } from './pos2-fixtures';
import { NO_TAX } from './pos3-fixtures';
import { dayReport } from './pos5-fixtures';

/* POS-6 F-3 / F-4 (docs/engineering/pos-6-contract.md 7.3, 7.4, 11, 12.3): the day-close count reminder and the day report's links section. */

afterEach(() => vi.unstubAllGlobals());

const COUNTS: DepartmentCounts = {
  day_id: 'day1',
  locations: [
    { department_names: ['BBQ'], location_id: 'loc-bbq', location_name: 'BBQ', count: { count_number: 'SC-000014', status: 'FINALISED' } },
    { department_names: ['Juice'], location_id: 'loc-juice', location_name: 'Juice', count: null },
    { department_names: ['Pizza'], location_id: 'loc-pizza', location_name: 'Pizza', count: null },
    { department_names: ['Tandoor'], location_id: 'loc-tandoor', location_name: 'Tandoor kitchen', count: { count_number: 'SC-000015', status: 'COUNTING' } },
  ],
};

async function openCloseDialog(counts: () => Response) {
  const api = stubApi({
    'GET /api/pos/days': () => json([DAY]),
    'GET /api/pos/days/day1/department-counts': counts,
  });
  const user = userEvent.setup();
  renderWithAuth(<DaysPage />, { role: 'CASHIER', route: '/pos/days' });
  await user.click(within(await screen.findByTestId('day-day1')).getByRole('button', { name: 'Close day' }));
  return { api, dialog: screen.getByRole('dialog', { name: 'Close the day?' }) };
}

describe('Day close: count reminder (F-3)', () => {
  it('names the department locations not counted today, each location\'s state; no figure; Close stays enabled', async () => {
    const { api, dialog } = await openCloseDialog(() => json(COUNTS));
    const reminder = await within(dialog).findByTestId('count-reminder');
    expect(reminder).toHaveTextContent('Not counted today: Juice, Pizza — count after the kitchen closes.');
    expect(within(reminder).getByTestId('count-state-loc-bbq')).toHaveTextContent('BBQ: Finalised · SC-000014');
    expect(within(reminder).getByTestId('count-state-loc-juice')).toHaveTextContent('Juice: not counted');
    expect(within(reminder).getByTestId('count-state-loc-tandoor')).toHaveTextContent('Tandoor kitchen (Tandoor): Counting · SC-000015');
    expect(reminder.textContent).not.toMatch(/\d+(\.\d+)?\s?(kg|g|L|ml|pcs)\b/i);
    expect(within(dialog).getByRole('button', { name: 'Close day' })).toBeEnabled();
    expect(api.calls('GET', '/api/pos/days/day1/department-counts')).toHaveLength(1);
  });

  it('every location counted: a calm line, Close enabled', async () => {
    const { dialog } = await openCloseDialog(() =>
      json({ ...COUNTS, locations: COUNTS.locations.map(location => ({ ...location, count: { count_number: 'SC-1', status: 'SUBMITTED' as const } })) }),
    );
    expect(await within(dialog).findByText('Every department location has a count today.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('count-state-loc-pizza')).toHaveTextContent('Pizza: Waiting for review · SC-1');
    expect(within(dialog).getByRole('button', { name: 'Close day' })).toBeEnabled();
  });

  it('a failed read (or no linked department) shows nothing and Close stays enabled', async () => {
    const { api, dialog } = await openCloseDialog(() => apiError(500, 'INTERNAL_ERROR'));
    await vi.waitFor(() => expect(api.calls('GET', '/api/pos/days/day1/department-counts')).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(within(dialog).queryByTestId('count-reminder')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Close day' })).toBeEnabled();
  });
});

function reportRoutes(report: DayReport) {
  return {
    'GET /api/pos/reports/day': () => json(report),
    'GET /api/pos/days': () => json([{ ...DAY, status: 'CLOSED' as const, closed_at: '2026-12-13T18:41:00.000Z', closed_by_name: 'Bilal Khan' }]),
    'GET /api/pos/bill-settings': () => json(NO_TAX),
  };
}

describe('Day report: Department links and moves (F-4)', () => {
  it('rendered when any list has a row: first links, link changes, item moves (who, when)', async () => {
    stubApi(
      reportRoutes(
        dayReport({
          stock_links: {
            first_links: [{ department_id: 'd1', department_name: 'Pizza', location_id: 'loc-pizza', location_name: 'Pizza kitchen', at: '2026-12-13T06:00:00.000Z', by_name: 'Imran Ahmed' }],
            link_changes: [{ department_id: 'd2', department_name: 'Juice', from_location_name: 'Lower Kitchen', to_location_name: null, at: '2026-12-13T07:30:00.000Z', by_name: 'Bilal Khan' }],
            item_moves: [{ menu_item_id: 'mi-1', item_name: 'Zinger Burger', from_department_name: 'Fry', to_department_name: 'BBQ', at: '2026-12-13T08:15:00.000Z', by_name: 'Bilal Khan' }],
          },
        }),
      ),
    );
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day' });
    const card = await screen.findByTestId('report-stock-links');
    expect(within(card).getByRole('heading', { name: '5 · Department links and moves' })).toBeInTheDocument();
    expect(within(card).getByRole('table', { name: 'Department links' })).toHaveTextContent('PizzaPizza kitchenImran Ahmed · 11:00');
    expect(within(card).getByRole('table', { name: 'Link changes' })).toHaveTextContent('JuiceLower KitchenNot linkedBilal Khan · 12:30');
    expect(within(card).getByRole('table', { name: 'Item moves' })).toHaveTextContent('Zinger BurgerFryBBQBilal Khan · 13:15');
  });

  it('only the non-empty lists are shown', async () => {
    stubApi(
      reportRoutes(
        dayReport({
          stock_links: {
            first_links: [],
            link_changes: [],
            item_moves: [{ menu_item_id: 'mi-1', item_name: 'Zinger Burger', from_department_name: 'Fry', to_department_name: 'BBQ', at: '2026-12-13T08:15:00.000Z', by_name: 'Bilal Khan' }],
          },
        }),
      ),
    );
    renderWithAuth(<DayReportPage />, { role: 'OWNER', route: '/pos/reports/day' });
    const card = await screen.findByTestId('report-stock-links');
    expect(within(card).queryByRole('table', { name: 'Department links' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('table', { name: 'Link changes' })).not.toBeInTheDocument();
    expect(within(card).getByRole('table', { name: 'Item moves' })).toBeInTheDocument();
  });

  it('not rendered when every list is empty', async () => {
    stubApi(reportRoutes(dayReport()));
    renderWithAuth(<DayReportPage />, { role: 'OWNER', route: '/pos/reports/day' });
    await screen.findByTestId('report-items');
    expect(screen.queryByTestId('report-stock-links')).not.toBeInTheDocument();
    expect(screen.queryByText(/Department links and moves/)).not.toBeInTheDocument();
  });
});
