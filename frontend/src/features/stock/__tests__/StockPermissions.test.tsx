import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StockLocationsPage } from '../locations/StockLocationsPage';
import { StockLedgerPage } from '../ledger/StockLedgerPage';
import * as stockApi from '../api';
import { BALANCES, LOCATIONS, renderWithProviders } from './fixtures';
import { fakeUser, userWith } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';

vi.mock('../api');

/* Identity 1B: Stock screens follow the user's permissions (ADR-0015), not the role. */

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(stockApi.listBalances).mockResolvedValue(BALANCES);
  vi.mocked(stockApi.listTransfers).mockResolvedValue([]);
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const rowFor = (name: string) => screen.getByText(name, { selector: 'td span span' }).closest('tr')!;

describe('Stock Locations permissions', () => {
  it('location.view only: a read-only list — no New location, no Rename, no Actions column', async () => {
    renderWithProviders(<StockLocationsPage />, userWith(['location.view', 'stock.view']));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New location' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Rename/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deactivate/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /actions/i })).not.toBeInTheDocument();
  });

  it('location.manage gives New location and Rename but not Activate/Deactivate (location.deactivate is Owner only)', async () => {
    renderWithProviders(<StockLocationsPage />, userWith(['location.view', 'location.manage', 'stock.view']));
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'New location' })).toBeInTheDocument();
    expect(within(rowFor('Main Store')).getByRole('button', { name: 'Rename Main Store' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deactivate/ })).not.toBeInTheDocument();
    expect(screen.getByText('Only the Owner can activate or deactivate locations')).toBeInTheDocument();
  });

  it('location.deactivate (Owner) gives Activate/Deactivate', async () => {
    renderWithProviders(<StockLocationsPage />, fakeUser('OWNER'));
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Deactivate Main Store' })).toBeInTheDocument();
  });

  it('without stock.view the balances are not read and the count shows —', async () => {
    renderWithProviders(<StockLocationsPage />, userWith(['location.view']));
    await screen.findByRole('table');
    expect(stockApi.listBalances).not.toHaveBeenCalled();
    expect(within(rowFor('Main Store')).getAllByRole('cell')[3]).toHaveTextContent('—');
  });

  it('without location.view: the no-access state and no API call', () => {
    renderWithProviders(<StockLocationsPage />, userWith(['location.manage', 'stock.view']));
    expect(screen.getByText("You don't have access to Stock Locations")).toBeInTheDocument();
    expect(stockApi.listLocations).not.toHaveBeenCalled();
  });
});

describe('Stock Ledger permissions', () => {
  it('stock.view only: balances without Opening stock or Adjust (History stays)', async () => {
    renderWithProviders(<StockLedgerPage />, userWith(['stock.view', 'location.view']));
    expect(await screen.findByRole('table', { name: 'Stock balances' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Opening stock' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Adjust/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^History of/ }).length).toBeGreaterThan(0);
  });

  it('stock.adjust gives Adjust, stock.opening gives Opening stock — independently', async () => {
    const first = renderWithProviders(<StockLedgerPage />, userWith(['stock.view', 'location.view', 'stock.adjust']));
    await screen.findByRole('table', { name: 'Stock balances' });
    expect(screen.getAllByRole('button', { name: /^Adjust/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Opening stock' })).not.toBeInTheDocument();
    first.unmount();

    renderWithProviders(<StockLedgerPage />, userWith(['stock.view', 'location.view', 'stock.opening']));
    await screen.findByRole('table', { name: 'Stock balances' });
    expect(screen.getByRole('button', { name: 'Opening stock' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Adjust/ })).not.toBeInTheDocument();
  });

  it('asks for transfers in transit only with transfer.view; without it the tile is left out', async () => {
    const first = renderWithProviders(<StockLedgerPage />, userWith(['stock.view', 'location.view', 'item.view']));
    await screen.findByRole('table', { name: 'Stock balances' });
    expect(stockApi.listTransfers).not.toHaveBeenCalled();
    expect(screen.queryByText('Transfers in transit')).not.toBeInTheDocument();
    expect(screen.getByText('Items in stock')).toBeInTheDocument();
    first.unmount();

    renderWithProviders(<StockLedgerPage />, userWith(['stock.view', 'location.view', 'item.view', 'transfer.view']));
    await screen.findByRole('table', { name: 'Stock balances' });
    expect(stockApi.listTransfers).toHaveBeenCalledWith({ status: 'SENT' });
    expect(screen.getByText('Transfers in transit')).toBeInTheDocument();
  });

  it('the mobile row menu leaves out Adjust without stock.adjust', async () => {
    stubMatchMedia({ wide: false });
    renderWithProviders(<StockLedgerPage />, userWith(['stock.view', 'location.view']));
    const [menu] = await screen.findAllByRole('button', { name: /^Actions for/ });
    await userEvent.click(menu!);
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['History']);
  });
});
