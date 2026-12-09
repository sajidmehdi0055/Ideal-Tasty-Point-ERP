import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData, dispatchLiveReset } from '../../../../lib/live';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS, LOWER, MAIN } from '../../__tests__/fixtures';
import { RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { StockTransfersPage } from '../StockTransfersPage';
import type { StockTransfer, StockTransferSummary } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

const T = '2026-12-08T07:30:00.000Z';

function row(id: string, number: string, status: StockTransferSummary['status'], version: string, created = T): StockTransferSummary {
  return {
    id, transfer_number: number, from_location_id: MAIN.id, from_location_name: MAIN.name, to_location_id: LOWER.id,
    to_location_name: LOWER.name, status, requisition_number: null, line_count: 1, created_at: created,
    updated_at: status === 'SENT' ? created : '2026-12-10T09:00:00.000Z', live_version: version,
  };
}

const TRF_3 = row('trf-3', 'TRF-000003', 'SENT', '30');
const TRF_2 = row('trf-2', 'TRF-000002', 'RECEIVED', '20', '2026-12-07T07:30:00.000Z');

function detail(summary: StockTransferSummary): StockTransfer {
  return {
    id: summary.id, transfer_number: summary.transfer_number, branch_id: 'branch-main', from_location_id: MAIN.id,
    to_location_id: LOWER.id, from_location_name: MAIN.name, to_location_name: LOWER.name, status: summary.status,
    status_reason: null, created_at: summary.created_at, updated_at: summary.updated_at, live_version: summary.live_version!,
    lines: [{
      id: `${summary.id}-l1`, line_no: 1, item_id: RICE.id, item_code: RICE.item_code, item_name: RICE.item_name, base_uom: 'KG',
      sent_quantity: '5.000000', out_movement_id: 'mv-out', received_quantity: summary.status === 'RECEIVED' ? '5.000000' : null,
      variance_quantity: summary.status === 'RECEIVED' ? '0.000000' : null, variance_reason: null, in_movement_id: null,
      return_movement_id: null, excess_quantity: null, excess_movement_id: null,
    }],
  };
}

/** Another device's change, as the stream delivers it (design 6.1). */
function event(summary: StockTransferSummary) {
  act(() => dispatchLiveData({ type: 'TRANSFER', id: summary.id, version: summary.live_version!, op: 'UPSERT', fields: { ...summary } }));
}

const ALL = ['transfer.view', 'location.view', 'item.view', 'transfer.send', 'transfer.receive', 'transfer.cancel', 'stock.view'];

describe('Stock Transfers — live rows (live-data-events L1)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(api.listTransferPage).mockImplementation(async query => ({
      rows: [TRF_3, TRF_2].filter(entry => !query?.status || entry.status === query.status),
      nextCursor: null,
      counts: query?.summary ? { SENT: 1, RECEIVED: 1, CANCELLED: 0 } : null,
    }));
    vi.mocked(api.getTransfer).mockImplementation(async id => detail(id === TRF_2.id ? TRF_2 : TRF_3));
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(itemsApi.getItem).mockResolvedValue(RICE);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  const render = () => renderWithAuth(<StockTransfersPage />, { route: '/transfers', permissions: ALL });
  const tiles = () => screen.getByLabelText('Transfers summary');

  it("another device's receive patches the row and the tiles in place, without a list request", async () => {
    render();
    await screen.findByTestId('transfer-row-trf-3');
    event(row('trf-3', 'TRF-000003', 'RECEIVED', '31'));
    expect(screen.getByTestId('transfer-row-trf-3')).toHaveTextContent('Received');
    expect(tiles()).toHaveTextContent('In transit0');
    expect(tiles()).toHaveTextContent('Received2');
    // The same event again (reconnect replay) and an older one are dropped: no double count, no going back.
    event(row('trf-3', 'TRF-000003', 'RECEIVED', '31'));
    event(row('trf-3', 'TRF-000003', 'SENT', '30'));
    event(row('trf-3', 'TRF-000003', 'CANCELLED', '29'));
    expect(screen.getByTestId('transfer-row-trf-3')).toHaveTextContent('Received');
    expect(tiles()).toHaveTextContent('Received2');
    expect(tiles()).toHaveTextContent('Cancelled0');
    expect(api.listTransferPage).toHaveBeenCalledTimes(1);
    expect(api.getTransfer).not.toHaveBeenCalled();
  });

  it('a transfer sent elsewhere appears first and is counted; on a tab it does not fit, only the counts move', async () => {
    render();
    await screen.findByTestId('transfer-row-trf-3');
    event(row('trf-9', 'TRF-000009', 'SENT', '40', '2026-12-10T08:00:00.000Z'));
    const rows = within(screen.getByRole('table', { name: 'Stock transfers' })).getAllByTestId(/^transfer-row-/);
    expect(rows.map(entry => entry.getAttribute('data-testid'))).toEqual(['transfer-row-trf-9', 'transfer-row-trf-3', 'transfer-row-trf-2']);
    expect(tiles()).toHaveTextContent('In transit2');
    expect(tiles()).toHaveTextContent('Transfers3');

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'RECEIVED');
    await waitFor(() => expect(screen.queryByTestId('transfer-row-trf-3')).not.toBeInTheDocument());
    event(row('trf-8', 'TRF-000008', 'SENT', '41', '2026-12-10T08:30:00.000Z'));
    expect(screen.queryByTestId('transfer-row-trf-8')).not.toBeInTheDocument();
    expect(tiles()).toHaveTextContent('In transit2');
    // A shown row that leaves the filter goes; one that now fits comes in at its place.
    event(row('trf-3', 'TRF-000003', 'RECEIVED', '42'));
    expect(screen.getByTestId('transfer-row-trf-3')).toBeInTheDocument();
    expect(api.listTransferPage).toHaveBeenCalledTimes(2);
  });

  it('data_reset reloads only the visible page', async () => {
    render();
    await screen.findByTestId('transfer-row-trf-3');
    act(() => dispatchLiveReset(['TRANSFER']));
    await waitFor(() => expect(api.listTransferPage).toHaveBeenCalledTimes(2));
    expect(api.listTransferPage).toHaveBeenLastCalledWith({ limit: 50, summary: true });
  });

  it('an open detail reads its one transfer again when it changed elsewhere', async () => {
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'View TRF-000003' }));
    const dialog = screen.getByRole('dialog', { name: 'Transfer TRF-000003' });
    await within(dialog).findByRole('table', { name: 'Transfer lines' });
    expect(api.getTransfer).toHaveBeenCalledTimes(1);
    const received = row('trf-3', 'TRF-000003', 'RECEIVED', '31');
    vi.mocked(api.getTransfer).mockResolvedValue(detail(received));
    event(received);
    await waitFor(() => expect(api.getTransfer).toHaveBeenCalledTimes(2));
    expect(api.getTransfer).toHaveBeenLastCalledWith('trf-3');
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'Receive' })).not.toBeInTheDocument());
    expect(api.listTransferPage).toHaveBeenCalledTimes(1);
  });

  it('an open Receive form is not changed under the person: a bar offers Reload', async () => {
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Receive TRF-000003' }));
    const dialog = await screen.findByRole('dialog', { name: 'Receive TRF-000003' });
    expect(within(dialog).queryByText(/Changed by someone else/)).not.toBeInTheDocument();
    const cancelled = row('trf-3', 'TRF-000003', 'CANCELLED', '31');
    event(cancelled);
    expect(within(dialog).getByText(/Changed by someone else/)).toBeInTheDocument();
    vi.mocked(api.getTransfer).mockResolvedValue(detail(cancelled));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reload' }));
    expect(await screen.findByText(/TRF-000003 is already cancelled/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Receive TRF-000003' })).not.toBeInTheDocument();
    expect(api.listTransferPage).toHaveBeenCalledTimes(1);
  });
});
