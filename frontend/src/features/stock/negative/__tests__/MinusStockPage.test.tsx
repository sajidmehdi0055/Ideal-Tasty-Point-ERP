import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { defaultPermissions } from '../../../../test/permissions';
import * as stockApi from '../../api';
import { QuantityText } from '../../ledger/cells';
import type { NegativeStockBalance } from '../../types';
import { MinusStockPage } from '../MinusStockPage';

vi.mock('../../api');

function row(itemId: string, name: string, code: string, location: string, quantity: string, since: string, last: Partial<NegativeStockBalance['last_movement']> = {}): NegativeStockBalance {
  return {
    item_id: itemId,
    item_code: code,
    item_name: name,
    base_uom: 'KG',
    location_id: `loc-${location.toLowerCase().replace(/\s/g, '-')}`,
    location_name: location,
    quantity,
    negative_since: since,
    last_movement: { id: `mv-${itemId}`, movement_type: 'TRANSFER_OUT', quantity_delta: '-5.000000', created_at: since, ...last },
  };
}

const GHEE = row('item-ghee', 'Ghee', 'GH-001', 'Main Store', '-2.000000', '2026-12-09T05:10:00Z');
const RICE = row('item-rice', 'Basmati Rice', 'RC-001', 'Upper Kitchen', '-0.500000', '2026-12-09T07:45:00Z', {
  movement_type: 'TRANSFER_EXCESS_OUT',
  quantity_delta: '-0.500000',
});
const NEGATIVE_VIEW = ['stock.negative.view', 'stock.view', 'location.view', 'item.view'];

describe('Minus stock (ADR-0018 D-03)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listNegativeBalances).mockResolvedValue([GHEE, RICE]);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('lists every balance below zero in red, with since-when and the last movement', async () => {
    renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: NEGATIVE_VIEW });
    expect(screen.getByText('Loading minus stock…')).toBeInTheDocument();
    expect(screen.getByText(/^Items whose balance went below zero through a transfer, a production or a sale by recipe\./)).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Minus stock' });
    const ghee = within(table).getByTestId('minus-row-item-ghee-loc-main-store');
    expect(ghee).toHaveTextContent('Ghee');
    expect(ghee).toHaveTextContent('GH-001');
    expect(ghee).toHaveTextContent('Main Store');
    expect(within(ghee).getByText('−2')).toHaveClass('text-danger-700');
    expect(ghee).toHaveTextContent('09 Dec 2026, 10:10');
    expect(ghee).toHaveTextContent('Transfer out');
    const rice = within(table).getByTestId('minus-row-item-rice-loc-upper-kitchen');
    // Balance first, then the last movement's signed change (also −0.5).
    const [balanceText, lastChange] = within(rice).getAllByText('−0.5');
    expect(balanceText).toHaveClass('text-danger-700');
    expect(lastChange).toHaveClass('text-danger-700');
    expect(rice).toHaveTextContent('Transfer extra out');
    expect(screen.getByText('2 balances below zero')).toBeInTheDocument();
    // ADR-0025 and Mahir 5.4 (PKQ-122): not only transfers.
    expect(screen.getByText(/through a transfer .*, a production that uses more of an ingredient than the location shows, or a sale made by recipe\./)).toBeInTheDocument();
    expect(screen.queryByText(/Only transfers can take a balance below zero/)).not.toBeInTheDocument();
    expect(stockApi.listNegativeBalances).toHaveBeenCalledTimes(1);

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search item or location' }), 'kitchen');
    expect(screen.getByText('1 of 2 balances below zero')).toBeInTheDocument();
    expect(within(table).queryByTestId('minus-row-item-ghee-loc-main-store')).not.toBeInTheDocument();
  });

  it('shows cards on a narrow screen', async () => {
    stubMatchMedia({ wide: false, hover: false });
    renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: NEGATIVE_VIEW });
    const list = await screen.findByRole('list', { name: 'Minus stock' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText(/Below zero since 09 Dec 2026, 10:10/)).toBeInTheDocument();
  });

  it('shows an empty state when nothing is below zero', async () => {
    vi.mocked(stockApi.listNegativeBalances).mockResolvedValue([]);
    renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: NEGATIVE_VIEW });
    expect(await screen.findByText('No item is below zero')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Minus stock' })).not.toBeInTheDocument();
  });

  it('shows the error state and retries', async () => {
    vi.mocked(stockApi.listNegativeBalances).mockRejectedValueOnce(new ApiError(500, 'NETWORK_ERROR', 'Could not reach the server.'));
    renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: NEGATIVE_VIEW });
    expect(await screen.findByText("Couldn't load minus stock")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Try again|Retry/ }));
    expect(await screen.findByRole('table', { name: 'Minus stock' })).toBeInTheDocument();
    expect(stockApi.listNegativeBalances).toHaveBeenCalledTimes(2);
  });

  it('shows the no-access state without stock.negative.view (e.g. a Store Keeper with stock.view) and requests nothing', () => {
    renderWithAuth(<MinusStockPage />, { route: '/stock/negative', permissions: ['stock.view', 'location.view', 'item.view'] });
    expect(screen.getByText("You don't have access to Minus stock")).toBeInTheDocument();
    expect(stockApi.listNegativeBalances).not.toHaveBeenCalled();
  });

  it('is in the Store category only with stock.negative.view, with its breadcrumb', () => {
    const stock = (permissions: string[]) =>
      navSectionsFor(permissions).find(section => section.label === 'Store')?.items.map(item => item.label) ?? [];
    expect(stock(NEGATIVE_VIEW)).toEqual(['Item Master', 'Stock Ledger', 'Stock Locations', 'Department stock', 'Minus stock', 'Sales usage']);
    expect(stock(['stock.view', 'location.view', 'item.view'])).not.toContain('Minus stock');
    expect(stock(defaultPermissions('MANAGER'))).toContain('Minus stock');
    expect(stock(defaultPermissions('OWNER'))).toContain('Minus stock');
    expect(stock(defaultPermissions('STORE_KEEPER'))).not.toContain('Minus stock');
    expect(getBreadcrumb('/stock/negative')).toEqual({ title: 'Minus stock', crumbs: ['Store', 'Minus stock'] });
  });
});

describe('Stock balance numbers below zero (ADR-0018 D-03)', () => {
  it('QuantityText shows a negative balance in red and a positive one in the normal colour', () => {
    render(
      <>
        <QuantityText value="-3.500000" unit="KG" />
        <QuantityText value="12.000000" unit="KG" />
      </>,
    );
    expect(screen.getByText('−3.5')).toHaveClass('text-danger-700');
    expect(screen.getByText('12')).toHaveClass('text-ink');
    expect(screen.getByText('12')).not.toHaveClass('text-danger-700');
  });

  it('the stock balances list on the Stock Ledger shows a negative balance in red', async () => {
    stubMatchMedia({ wide: true, hover: true });
    const { LOCATIONS, MAIN, balance } = await import('../../__tests__/fixtures');
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(stockApi.listBalances).mockResolvedValue([balance('item-ghee', 'Ghee', 'GH-001', 'KG', MAIN, '-2.000000')]);
    vi.mocked(stockApi.listMovements).mockResolvedValue([]);
    vi.mocked(stockApi.listTransfers).mockResolvedValue([]);
    const { StockLedgerPage } = await import('../../ledger/StockLedgerPage');
    renderWithAuth(<StockLedgerPage />, { permissions: ['stock.view', 'location.view', 'item.view'] });
    const table = await screen.findByRole('table', { name: 'Stock balances' });
    await waitFor(() => expect(within(table).getByText('−2')).toHaveClass('text-danger-700'));
  });
});
