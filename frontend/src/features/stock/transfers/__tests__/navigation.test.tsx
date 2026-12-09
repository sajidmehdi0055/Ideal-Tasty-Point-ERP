import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { firstAllowedPath } from '../../../../app/shell/HomeRedirect';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import { StockLedgerPage } from '../../ledger/StockLedgerPage';

vi.mock('../../api');

describe('Goods Receiving and Stock Transfers in the shell (Phase 2E / 2F)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('adds both screens to the Stock group, each behind its view permission', () => {
    const stock = (permissions: string[]) =>
      navSectionsFor(permissions).find(section => section.label === 'Stock')?.items.map(item => item.label) ?? [];
    expect(stock(['location.view', 'stock.view', 'receipt.view', 'transfer.view'])).toEqual([
      'Stock Locations',
      'Stock Ledger',
      'Goods Receiving',
      'Stock Transfers',
    ]);
    expect(stock(['receipt.view'])).toEqual(['Goods Receiving']);
    expect(stock(['transfer.view'])).toEqual(['Stock Transfers']);
    expect(stock(['item.view'])).toEqual([]);
    expect(firstAllowedPath(['receipt.view'])).toBe('/receiving');
    expect(firstAllowedPath(['transfer.view'])).toBe('/transfers');
  });

  it('has titles and breadcrumbs for /receiving and /transfers', () => {
    expect(getBreadcrumb('/receiving')).toEqual({ title: 'Goods Receiving', crumbs: ['Stock', 'Goods Receiving'] });
    expect(getBreadcrumb('/transfers')).toEqual({ title: 'Stock Transfers', crumbs: ['Stock', 'Stock Transfers'] });
  });

  it('the Stock Ledger "Transfers in transit" count links to /transfers', async () => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockResolvedValue([]);
    vi.mocked(stockApi.listMovements).mockResolvedValue([]);
    vi.mocked(stockApi.listTransfers).mockResolvedValue([]);
    renderWithAuth(<StockLedgerPage />, { permissions: ['stock.view', 'location.view', 'item.view', 'transfer.view'] });
    await waitFor(() => expect(screen.getByRole('link', { name: '0' })).toHaveAttribute('href', '/transfers'));
  });
});
