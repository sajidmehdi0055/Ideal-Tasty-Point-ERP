import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { dispatchLiveData, dispatchLiveReset } from '../../../../lib/live';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as stockApi from '../../api';
import * as api from '../api';
import { DemandDetailPage } from '../DemandDetailPage';
import { DemandsPage, moveDemandCounts } from '../DemandsPage';
import type { Requisition, RequisitionSummary } from '../types';
import { DEMAND, DEMAND_LOCATIONS, summary } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

const REQ_7 = summary('req-7', 'REQ-000007', { lines_waiting: 1, lines_ready: 2, line_count: 3, live_version: '70' });
const REQ_6 = summary('req-6', 'REQ-000006', { status: 'PARTLY_SENT', lines_ready: 1, live_version: '60', created_at: '2026-12-07T07:30:00.000Z' });

function event(type: 'REQUISITION' | 'TRANSFER', id: string, version: string, fields: Record<string, unknown>) {
  act(() => dispatchLiveData({ type, id, version, op: 'UPSERT', fields: { id, live_version: version, ...fields } }));
}
const demandEvent = (row: RequisitionSummary) => event('REQUISITION', row.id, row.live_version!, { ...row });

describe('Kitchen demands — live rows (live-data-events L1)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(DEMAND_LOCATIONS);
    vi.mocked(api.listDemandPage).mockImplementation(async query => {
      const all = [REQ_7, REQ_6];
      const rows = query?.waiting_approval ? all.filter(row => row.lines_waiting > 0) : all;
      return { rows, nextCursor: null, counts: query?.summary ? { waiting_approval: 1, can_send: 2, open: 2, total: 2 } : null };
    });
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  const tab = (name: RegExp) => screen.getByRole('tab', { name });

  it('a demand decided elsewhere leaves "Waiting approval" and the tab counts follow, without a list request', async () => {
    renderWithAuth(<DemandsPage />, { route: '/stock/demands', user: fakeUser('MANAGER') });
    expect(await screen.findByRole('link', { name: 'REQ-000007' })).toBeInTheDocument();
    expect(tab(/Waiting approval/)).toHaveTextContent('1');
    demandEvent({ ...REQ_7, lines_waiting: 0, lines_ready: 3, live_version: '71', updated_at: '2026-12-10T09:00:00.000Z' });
    expect(screen.queryByRole('link', { name: 'REQ-000007' })).not.toBeInTheDocument();
    expect(tab(/Waiting approval/)).toHaveTextContent('0');
    // A duplicate after a reconnect and an older event change nothing.
    demandEvent({ ...REQ_7, lines_waiting: 0, lines_ready: 3, live_version: '71' });
    demandEvent({ ...REQ_7, live_version: '69' });
    expect(tab(/Waiting approval/)).toHaveTextContent('0');
    expect(screen.queryByRole('link', { name: 'REQ-000007' })).not.toBeInTheDocument();
    expect(api.listDemandPage).toHaveBeenCalledTimes(1);
  });

  it('a new demand from a kitchen appears on top with its counts; data_reset reloads the visible page', async () => {
    renderWithAuth(<DemandsPage />, { route: '/stock/demands', user: fakeUser('MANAGER') });
    await screen.findByRole('link', { name: 'REQ-000007' });
    const created = '2026-12-10T08:00:00.000Z';
    demandEvent(summary('req-8', 'REQ-000008', { lines_waiting: 2, line_count: 2, live_version: '80', created_at: created, updated_at: created }));
    const links = within(screen.getByRole('tabpanel')).getAllByRole('link').map(link => link.textContent);
    expect(links[0]).toBe('REQ-000008');
    expect(tab(/Waiting approval/)).toHaveTextContent('2');
    act(() => dispatchLiveReset(['REQUISITION']));
    await waitFor(() => expect(api.listDemandPage).toHaveBeenCalledTimes(2));
  });

  it('counts: a known row moves between tabs; an unseen, older demand leaves the counts alone', () => {
    const counts = { waiting_approval: 1, can_send: 2, open: 2, total: 2 };
    expect(moveDemandCounts(counts, REQ_7, { ...REQ_7, status: 'CLOSED', lines_waiting: 0, lines_ready: 0 })).toEqual({ waiting_approval: 0, can_send: 1, open: 1, total: 2 });
    expect(moveDemandCounts(counts, null, summary('n', 'REQ-9', { lines_ready: 1 }))).toEqual({ waiting_approval: 1, can_send: 3, open: 3, total: 3 });
  });
});

describe('Demand detail — live (live-data-events L1)', () => {
  const V1: Requisition = { ...DEMAND, live_version: '70' };
  function render(demand: Requisition = V1) {
    vi.mocked(api.getDemand).mockResolvedValue(demand);
    return renderWithAuth(
      <Routes>
        <Route path="/stock/demands/:id" element={<DemandDetailPage />} />
      </Routes>,
      { route: `/stock/demands/${demand.id}`, user: fakeUser('MANAGER') },
    );
  }
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(DEMAND_LOCATIONS);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('reads its one demand again when it changed elsewhere; other demands and stale events are ignored', async () => {
    render();
    await screen.findByRole('heading', { name: 'REQ-000007' });
    event('REQUISITION', 'req-other', '99', {});
    event('REQUISITION', 'req-7', '70', {});
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(api.getDemand).toHaveBeenCalledTimes(1);
    vi.mocked(api.getDemand).mockResolvedValue({ ...V1, status: 'CANCELLED', status_reason: 'Menu changed', live_version: '71' });
    event('REQUISITION', 'req-7', '71', {});
    await waitFor(() => expect(api.getDemand).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Menu changed')).toBeInTheDocument();
  });

  it('an open Approve dialog is not changed under the person: a bar offers Reload', async () => {
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Approve / reject' }));
    const dialog = screen.getByRole('dialog', { name: 'Approve lines — REQ-000007' });
    event('REQUISITION', 'req-7', '71', {});
    expect(within(dialog).getByText(/Changed by someone else/)).toBeInTheDocument();
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(api.getDemand).toHaveBeenCalledTimes(1);
    vi.mocked(api.getDemand).mockResolvedValue({ ...V1, live_version: '71' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(api.getDemand).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Changed by someone else/)).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Approve lines — REQ-000007' })).toBeInTheDocument();
  });

  it("its sent transfers' status patches from TRANSFER events without a request", async () => {
    render({
      ...V1,
      status: 'PARTLY_SENT',
      transfers: [{ id: 'trf-9', transfer_number: 'TRF-000009', status: 'SENT', from_location_id: 'a', from_location_name: 'Main Store', to_location_id: 'b', to_location_name: 'Upper Kitchen', created_at: DEMAND.created_at }],
    });
    const section = await screen.findByRole('region', { name: 'Transfers from this demand' });
    expect(within(section).getByText('In transit')).toBeInTheDocument();
    event('TRANSFER', 'trf-9', '90', { status: 'RECEIVED' });
    expect(within(section).getByText('Received')).toBeInTheDocument();
    event('TRANSFER', 'trf-9', '89', { status: 'CANCELLED' });
    event('TRANSFER', 'trf-other', '91', { status: 'CANCELLED' });
    expect(within(section).getByText('Received')).toBeInTheDocument();
    expect(api.getDemand).toHaveBeenCalledTimes(1);
  });
});
