import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { dispatchLiveData } from '../../../../lib/live';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as stockApi from '../../api';
import { LOCATIONS, MAIN } from '../../__tests__/fixtures';
import { CHICKEN, RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { StockCountPage } from '../StockCountPage';
import { StockCountsPage } from '../StockCountsPage';
import type { StockCount, StockCountLine, StockCountSummary } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

const T = '2026-12-10T05:00:00.000Z';
const COUNTER = ['item.view', 'location.view', 'count.view', 'count.enter'];
const VIEWER = ['item.view', 'location.view', 'count.view'];

function summary(id: string, number: string, status: StockCountSummary['status'], version: string, counted = 1, created = T): StockCountSummary {
  return {
    id, count_number: number, location_id: MAIN.id, location_name: MAIN.name, scope: 'ALL', status, round: 1, line_count: 2,
    counted_line_count: counted, started_by: 'u-1', started_by_name: 'Asad Ali', created_at: created, updated_at: created,
    submitted_at: null, finalised_at: null, live_version: version,
  };
}
function line(id: string, no: number, item: { id: string; item_name: string; item_code: string }, counted: string | null): StockCountLine {
  return {
    id, line_no: no, item_id: item.id, item_code: item.item_code, item_name: item.item_name, base_uom: 'KG', counted_quantity: counted,
    counted_at: counted ? T : null, counted_by: counted ? 'u-1' : null, counted_by_name: counted ? 'Asad Ali' : null, note: null, to_recount: false,
  };
}
function count(status: StockCount['status'], version: string, extra: Partial<StockCount> = {}): StockCount {
  return {
    id: 'cnt-1', count_number: 'CNT-000007', branch_id: 'branch-main', location_id: MAIN.id, location_name: MAIN.name, scope: 'ALL',
    status, round: 1, status_reason: null, recount_reason: null, note: null, started_by: 'u-1', started_by_name: 'Asad Ali',
    submitted_by: null, submitted_by_name: null, submitted_at: null, finalised_by: null, finalised_by_name: null, finalised_at: null,
    created_at: T, updated_at: T, live_version: version, lines: [line('l-rice', 1, RICE, '48.000000'), line('l-chicken', 2, CHICKEN, null)], ...extra,
  };
}
/** Another device's change, as the stream delivers it: the list row, never a quantity. */
const event = (row: StockCountSummary) =>
  act(() => dispatchLiveData({ type: 'COUNT', id: row.id, version: row.live_version!, op: 'UPSERT', fields: { ...row } }));

describe('Stock counts — live (live data L2)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(api.listPendingTransfersIn).mockResolvedValue([]);
    vi.mocked(api.listCounts).mockResolvedValue([summary('cnt-1', 'CNT-000007', 'COUNTING', '10')]);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('Counts list: a change patches the row (status, lines counted); a new count comes in on top; stale changes are dropped', async () => {
    renderWithAuth(<StockCountsPage />, { route: '/stock/counts', permissions: COUNTER });
    const row = await screen.findByTestId('count-row-cnt-1');
    expect(row).toHaveTextContent('1 / 2');
    event(summary('cnt-1', 'CNT-000007', 'SUBMITTED', '12', 2));
    expect(screen.getByTestId('count-row-cnt-1')).toHaveTextContent('2 / 2');
    expect(screen.getByTestId('count-row-cnt-1')).toHaveTextContent('Jama, OK ka intezar');
    event(summary('cnt-1', 'CNT-000007', 'COUNTING', '11', 1));
    expect(screen.getByTestId('count-row-cnt-1')).toHaveTextContent('2 / 2');
    event(summary('cnt-9', 'CNT-000009', 'COUNTING', '20', 0, '2026-12-10T09:00:00.000Z'));
    expect(screen.getAllByTestId(/^count-row-/).map(element => element.getAttribute('data-testid'))).toEqual(['count-row-cnt-9', 'count-row-cnt-1']);
    expect(api.listCounts).toHaveBeenCalledTimes(1);
  });

  it('count page, read-only view: reads its one count again through the count API after a newer change', async () => {
    vi.mocked(api.getCount).mockResolvedValue(count('COUNTING', '10'));
    renderWithAuth(<Routes><Route path="/stock/counts/:id" element={<StockCountPage />} /></Routes>, { route: '/stock/counts/cnt-1', permissions: VIEWER });
    await screen.findByRole('heading', { name: /^CNT-000007: Main Store/ });
    event(summary('cnt-1', 'CNT-000007', 'COUNTING', '10'));
    event(summary('cnt-other', 'CNT-000008', 'COUNTING', '99'));
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(api.getCount).toHaveBeenCalledTimes(1);
    vi.mocked(api.getCount).mockResolvedValue(count('SUBMITTED', '12', { submitted_at: T, submitted_by_name: 'Asad Ali' }));
    event(summary('cnt-1', 'CNT-000007', 'SUBMITTED', '12', 2));
    await waitFor(() => expect(api.getCount).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Owner ya Manager dekh kar post karenge/)).toBeInTheDocument();
  });

  it('count page while quantities are being entered: nothing changes under the counter, a bar offers Reload', async () => {
    vi.mocked(api.getCount).mockResolvedValue(count('COUNTING', '10'));
    renderWithAuth(<Routes><Route path="/stock/counts/:id" element={<StockCountPage />} /></Routes>, { route: '/stock/counts/cnt-1', permissions: COUNTER });
    await screen.findByRole('heading', { name: /^CNT-000007: Main Store/ });
    event(summary('cnt-1', 'CNT-000007', 'COUNTING', '11', 2));
    expect(await screen.findByText(/Changed by someone else/)).toBeInTheDocument();
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(api.getCount).toHaveBeenCalledTimes(1);
    vi.mocked(api.getCount).mockResolvedValue(count('COUNTING', '11'));
    act(() => screen.getByRole('button', { name: 'Reload' }).click());
    await waitFor(() => expect(api.getCount).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Changed by someone else/)).not.toBeInTheDocument());
  });
});
