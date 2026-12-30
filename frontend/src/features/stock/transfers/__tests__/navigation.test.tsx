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

  it('Goods Receiving is in Purchase, Stock Transfers in Store, each behind its view permission', () => {
    const stock = (permissions: string[]) =>
      navSectionsFor(permissions).find(section => section.label === 'Store')?.items.map(item => item.label) ?? [];
    expect(stock(['location.view', 'stock.view', 'receipt.view', 'transfer.view'])).toEqual([
      'Stock Ledger',
      'Stock Locations',
      'Stock Transfers',
      // Mahir 4.5: one location's stock (stock.view).
      'Department stock',
      // POS-6: the department-location report (stock.view).
      'Sales usage',
    ]);
    expect(stock(['receipt.view'])).toEqual([]);
    expect(navSectionsFor(['receipt.view']).map(section => [section.label, section.items.map(item => item.label)])).toEqual([['Purchase', ['Goods Receiving']]]);
    expect(stock(['transfer.view'])).toEqual(['Stock Transfers']);
    expect(stock(['item.view'])).toEqual(['Item Master']);
    expect(firstAllowedPath(['receipt.view'])).toBe('/receiving');
    expect(firstAllowedPath(['transfer.view'])).toBe('/transfers');
  });

  it('a Kitchen user (ADR-0019 D-02) sees only Stock Transfers in the sidebar and lands on it', () => {
    const kitchen = ['item.view', 'location.view', 'transfer.view', 'transfer.receive'];
    const labels = (role?: 'KITCHEN' | 'STORE_KEEPER') =>
      navSectionsFor(kitchen, role).flatMap(section => section.items.map(item => item.label));
    expect(labels('KITCHEN')).toEqual(['Stock Transfers']);
    expect(firstAllowedPath(kitchen, 'KITCHEN')).toBe('/transfers');
    // The same permissions for another role still show the screens they open.
    expect(labels('STORE_KEEPER')).toEqual(['Item Master', 'Stock Locations', 'Stock Transfers']);
    // Extra screens an Owner grants to a Kitchen user do appear.
    expect(navSectionsFor([...kitchen, 'stock.view'], 'KITCHEN').flatMap(section => section.items.map(item => item.label)))
      .toEqual(['Stock Ledger', 'Stock Transfers', 'Department stock', 'Sales usage']);
  });

  it('has titles and breadcrumbs for /receiving and /transfers', () => {
    expect(getBreadcrumb('/receiving')).toEqual({ title: 'Goods Receiving', crumbs: ['Purchase', 'Goods Receiving'] });
    expect(getBreadcrumb('/transfers')).toEqual({ title: 'Stock Transfers', crumbs: ['Store', 'Stock Transfers'] });
  });

  it('the Stock Ledger "Transfers in transit" count links to /transfers', async () => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockResolvedValue([]);
    vi.mocked(stockApi.listMovements).mockResolvedValue([]);
    vi.mocked(stockApi.countTransfersInTransit).mockResolvedValue(0);
    renderWithAuth(<StockLedgerPage />, { permissions: ['stock.view', 'location.view', 'item.view', 'transfer.view'] });
    await waitFor(() => expect(screen.getByRole('link', { name: '0' })).toHaveAttribute('href', '/transfers'));
  });
});
