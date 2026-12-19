import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { stubMatchMedia } from '../../../test/media';
import * as stockApi from '../api';
import { StockLedgerPage } from '../ledger/StockLedgerPage';
import { BALANCES, LOCATIONS, LOWER, movement, movementPage, renderWithProviders } from './fixtures';

vi.mock('../api');

/* RCP-1 / PRD-0 12.7: the ledger labels "Batch made" / "Batch reversed" with the batch number. */

const ROWS = [
  { ...movement('m-pb2', 'item-oil', LOWER, 'PRODUCTION_REVERSAL', '-20.000000', null, '2026-12-13T06:00:00Z'), batch_number: 'PB-000124' },
  { ...movement('m-pb1', 'item-oil', LOWER, 'PRODUCTION_OUTPUT', '20.000000', null, '2026-12-13T05:00:00Z'), batch_number: 'PB-000123' },
];

describe('Stock ledger: batch movements', () => {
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

  it('shows "Production made" / "Production reversed" with the PB number, and filters by the new types', async () => {
    renderWithProviders(<StockLedgerPage />, 'OWNER');
    await userEvent.click(await screen.findByRole('tab', { name: 'Movements' }));
    const link = await screen.findByRole('link', { name: 'PB-000123' });
    expect(link).toHaveAttribute('href', `/stock/production?kitchen=${LOWER.id}&date=2026-12-13&batch=PB-000123`);
    const row = link.closest('[role="row"], tr') as HTMLElement;
    expect(row).toHaveTextContent('Production made');
    expect((screen.getByRole('link', { name: 'PB-000124' }).closest('[role="row"], tr') as HTMLElement)).toHaveTextContent('Production reversed');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Movement type' }), 'PRODUCTION_OUTPUT');
    expect(stockApi.listMovementPage).toHaveBeenLastCalledWith(expect.objectContaining({ movement_type: 'PRODUCTION_OUTPUT' }));
  });
});
