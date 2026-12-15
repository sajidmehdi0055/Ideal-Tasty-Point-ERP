import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import * as stockApi from '../api';
import { MovementTypeTag } from '../components/Tags';
import { StockLedgerPage } from '../ledger/StockLedgerPage';
import { MinusStockPage } from '../negative/MinusStockPage';
import type { NegativeStockBalance } from '../types';
import { BALANCES, LOCATIONS, LOWER, movement, movementPage, renderWithProviders } from './fixtures';

vi.mock('../api');

/* POS-6 F-5 (pos-6-contract 11, 8.1): movement tags "Sale" / "Sale taken back" in the ledger, the minus list and the count's movements. */

const ROWS = [
  movement('m-sr', 'item-oil', LOWER, 'SALE_REVERSAL', '0.300000', null, '2026-12-15T06:00:00Z'),
  movement('m-s', 'item-oil', LOWER, 'SALE', '-0.300000', null, '2026-12-15T05:00:00Z'),
];

describe('Sale movement tags', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockResolvedValue(BALANCES);
    vi.mocked(stockApi.listMovementPage).mockImplementation(async query => movementPage(ROWS, query));
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('the ledger labels SALE "Sale" and SALE_REVERSAL "Sale taken back" and filters by them', async () => {
    renderWithProviders(<StockLedgerPage />, 'OWNER');
    await userEvent.click(await screen.findByRole('tab', { name: 'Movements' }));
    const table = await screen.findByRole('table', { name: /movements/i });
    expect(await within(table).findByText('Sale taken back')).toBeInTheDocument();
    expect(within(table).getByText('Sale')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Movement type' }), 'SALE');
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith(expect.objectContaining({ movement_type: 'SALE' }));
  });

  it('the minus list shows a SALE as the last movement', async () => {
    const row: NegativeStockBalance = {
      item_id: 'item-cheese', item_code: 'RM-010', item_name: 'Mozzarella cheese', base_uom: 'KG', location_id: 'loc-pizza', location_name: 'Pizza',
      quantity: '-0.300000', negative_since: '2026-12-15T05:00:00Z',
      last_movement: { id: 'mv-1', movement_type: 'SALE', quantity_delta: '-0.300000', created_at: '2026-12-15T05:00:00Z' },
    };
    vi.mocked(stockApi.listNegativeBalances).mockResolvedValue([row]);
    renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: ['stock.negative.view', 'stock.view', 'location.view', 'item.view'] });
    const table = await screen.findByRole('table', { name: 'Minus stock' });
    expect(within(table).getByTestId('minus-row-item-cheese-loc-pizza')).toHaveTextContent('Sale');
  });

  it('the tag itself (used by the count\'s "movements since count")', () => {
    render(
      <>
        <MovementTypeTag type="SALE" />
        <MovementTypeTag type="SALE_REVERSAL" />
      </>,
    );
    expect(screen.getByText('Sale')).toBeInTheDocument();
    expect(screen.getByText('Sale taken back')).toBeInTheDocument();
  });
});
