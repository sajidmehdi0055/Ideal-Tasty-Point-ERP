import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData, dispatchLiveReset } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import * as stockApi from '../api';
import { StockLedgerPage } from '../ledger/StockLedgerPage';
import { MinusStockPage } from '../negative/MinusStockPage';
import type { NegativeStockBalance, StockQuery } from '../types';
import { BALANCES, LOCATIONS, LOWER, MAIN, movement, movementPage, OIL_MAIN, renderWithProviders } from './fixtures';

vi.mock('../api');

/** Another device's change of a pair, as the stream delivers it (design 4.2, 6.1). */
function position(itemId: string, locationId: string, quantity: string, version: string) {
  act(() => dispatchLiveData({
    type: 'STOCK_POSITION', id: `${itemId}:${locationId}`, version, op: 'UPSERT',
    fields: { item_id: itemId, location_id: locationId, quantity, ledger_seq: version, live_version: version },
  }));
}

const versioned = BALANCES.map((row, i) => ({ ...row, live_version: String(10 + i) }));
const byPair = (query: StockQuery = {}) => versioned.filter(row =>
  (!query.item_id || row.item_id === query.item_id) && (!query.location_id || row.location_id === query.location_id));

describe('Stock ledger — live balances and the new movements bar (live data L2)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockImplementation(async query => byPair(query));
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('a newer position patches the balance row in place; an older or equal one is dropped; no list is read again', async () => {
    renderWithProviders(<StockLedgerPage />, 'OWNER');
    const table = await screen.findByRole('table');
    const oilMain = () => within(table).getAllByRole('row').find(row => row.textContent?.includes('Cooking Oil') && row.closest('tbody') && within(row).queryByText(/72|60|99/))!;
    expect(oilMain()).toHaveTextContent('72');
    position(OIL_MAIN.item_id, MAIN.id, '60.000000', '30');
    expect(oilMain()).toHaveTextContent('60');
    position(OIL_MAIN.item_id, MAIN.id, '99.000000', '30');
    position(OIL_MAIN.item_id, MAIN.id, '99.000000', '12');
    expect(oilMain()).toHaveTextContent('60');
    expect(stockApi.listBalances).toHaveBeenCalledTimes(1);
  });

  it('a pair not shown yet is read on its own (one row) and appears; data_reset reads the balances again', async () => {
    const tea = { item_id: 'item-tea', item_code: 'TE-001', item_name: 'Green Tea', base_uom: 'KG', location_id: LOWER.id, location_name: LOWER.name, quantity: '3.000000', live_version: '40' };
    renderWithProviders(<StockLedgerPage />, 'OWNER');
    await screen.findByRole('table');
    vi.mocked(stockApi.listBalances).mockImplementation(async query => (query?.item_id === tea.item_id ? [tea] : byPair(query)));
    position(tea.item_id, LOWER.id, '3.000000', '40');
    expect(await screen.findByText('Green Tea')).toBeInTheDocument();
    expect(stockApi.listBalances).toHaveBeenLastCalledWith({ item_id: tea.item_id, location_id: LOWER.id });
    act(() => dispatchLiveReset(['STOCK_POSITION']));
    await waitFor(() => expect(stockApi.listBalances).toHaveBeenLastCalledWith({}));
  });

  it('Movements: changes newer than the newest row show "N new changes" (changed item + location pairs; rows are never pushed in); Show reads the page head', async () => {
    const rows = [
      { ...movement('m2', 'item-oil', MAIN, 'TRANSFER_OUT', '-10.000000', null, '2026-12-10T05:05:00Z'), ledger_seq: '20' },
      { ...movement('m1', 'item-oil', MAIN, 'OPENING', '82.000000', null, '2026-12-10T04:00:00Z'), ledger_seq: '19' },
    ];
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(rows, query));
    renderWithProviders(<StockLedgerPage />, 'OWNER');
    await userEvent.click(await screen.findByRole('tab', { name: 'Movements' }));
    await screen.findByRole('table', { name: 'Stock movements' });
    position('item-oil', MAIN.id, '70.000000', '18');
    expect(screen.queryByText(/new change|new movement/i)).not.toBeInTheDocument();
    position('item-oil', MAIN.id, '70.000000', '25');
    position('item-oil', MAIN.id, '69.000000', '26');
    position('item-rice', LOWER.id, '5.000000', '27');
    // Two pairs changed (oil at Main twice, rice at Lower once): 2 changes, not 3 movements.
    expect(screen.getByText('2 new changes')).toBeInTheDocument();
    expect(stockApi.listMovementPage).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() => expect(stockApi.listMovementPage).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/new change|new movement/i)).not.toBeInTheDocument();
  });
});

function minus(itemId: string, name: string, locationId: string, locationName: string, quantity: string, since: string, version: string): NegativeStockBalance {
  return {
    item_id: itemId, item_code: `${name.slice(0, 2).toUpperCase()}-001`, item_name: name, base_uom: 'KG', location_id: locationId,
    location_name: locationName, quantity, live_version: version, negative_since: since,
    last_movement: { id: `mv-${itemId}-${version}`, movement_type: 'TRANSFER_OUT', quantity_delta: '-5.000000', created_at: since },
  };
}

describe('Minus stock — live (live data L2, acceptance 3)', () => {
  const GHEE = minus('item-ghee', 'Ghee', MAIN.id, MAIN.name, '-2.000000', '2026-12-09T05:10:00Z', '30');
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listNegativeBalances).mockImplementation(async (pair = {}) => (pair.item_id ? [] : [GHEE]));
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });
  const render = () => renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: ['stock.negative.view', 'stock.view', 'location.view', 'item.view'] });

  it('a pair going below zero reads that one row and appears at its place; back at zero it disappears; stale changes are dropped', async () => {
    render();
    await screen.findByTestId(`minus-row-item-ghee-${MAIN.id}`);
    const oil = minus('item-oil', 'Cooking Oil', LOWER.id, LOWER.name, '-3.000000', '2026-12-10T08:00:00Z', '41');
    vi.mocked(stockApi.listNegativeBalances).mockImplementation(async (pair = {}) => (pair.item_id === 'item-oil' ? [oil] : [GHEE]));
    position('item-oil', LOWER.id, '-3.000000', '41');
    const row = await screen.findByTestId(`minus-row-item-oil-${LOWER.id}`);
    expect(row).toHaveTextContent('Cooking Oil');
    expect(stockApi.listNegativeBalances).toHaveBeenLastCalledWith({ item_id: 'item-oil', location_id: LOWER.id });
    expect(screen.getAllByTestId(/^minus-row-/).map(element => element.getAttribute('data-testid'))).toEqual([
      `minus-row-item-ghee-${MAIN.id}`, `minus-row-item-oil-${LOWER.id}`,
    ]);
    position('item-ghee', MAIN.id, '0.000000', '35');
    expect(screen.queryByTestId(`minus-row-item-ghee-${MAIN.id}`)).not.toBeInTheDocument();
    position('item-ghee', MAIN.id, '-9.000000', '33');
    position('item-oil', LOWER.id, '0.000000', '41');
    expect(screen.getByTestId(`minus-row-item-oil-${LOWER.id}`)).toBeInTheDocument();
    // One full read at open; after that only the one pair.
    expect(vi.mocked(stockApi.listNegativeBalances).mock.calls.filter(([pair]) => !pair?.item_id)).toHaveLength(1);
  });

  it('a change of a pair at or above zero that is not shown asks nothing', async () => {
    render();
    await screen.findByTestId(`minus-row-item-ghee-${MAIN.id}`);
    position('item-rice', MAIN.id, '4.000000', '50');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(stockApi.listNegativeBalances).toHaveBeenCalledTimes(1);
  });
});
