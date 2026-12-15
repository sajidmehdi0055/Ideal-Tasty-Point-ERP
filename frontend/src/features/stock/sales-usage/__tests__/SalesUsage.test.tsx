import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { ApiError } from '../../../../lib/api-client';
import { dispatchLiveData } from '../../../../lib/live';
import { renderWithAuth } from '../../../../test/auth';
import { defaultPermissions } from '../../../../test/permissions';
import * as stockApi from '../../api';
import { LOCATIONS, LOWER } from '../../__tests__/fixtures';
import type { SalesUsage, StockLocation } from '../../types';
import { karachiDayStart } from '../range';
import { SALES_USAGE_REFRESH_MS, SalesUsagePage } from '../SalesUsagePage';

vi.mock('../../api');

/* POS-6 F-2 (docs/engineering/pos-6-contract.md 7.2, 11, 12.3): the department-location report "Sales usage". */

const NOW = new Date('2026-12-15T10:00:00.000Z'); // 15:00 in Karachi
const PIZZA: StockLocation = { ...LOWER, id: 'loc-pizza', name: 'Pizza' };
const JUICE: StockLocation = { ...LOWER, id: 'loc-juice', name: 'Juice', active: false };

const USAGE: SalesUsage = {
  from: '2026-12-14T19:00:00.000Z',
  to: NOW.toISOString(),
  locations: [
    {
      location_id: 'loc-pizza', location_name: 'Pizza',
      counts: { deducted: 40, from_spare: 2, no_recipe: 3, reversed: 1 },
      items: [
        { item_id: 'item-dough', item_code: 'WIP-001', item_name: 'Dough ball', base_uom: 'PCS', sold: '42.000000', reversed: '2.000000', net: '40.000000' },
        { item_id: 'item-cheese', item_code: 'RM-010', item_name: 'Mozzarella cheese', base_uom: 'KG', sold: '6.300000', reversed: '0.300000', net: '6.000000' },
      ],
    },
    { location_id: 'loc-juice', location_name: 'Juice', counts: { deducted: 0, from_spare: 0, no_recipe: 5, reversed: 0 }, items: [] },
  ],
};

const STOCK_VIEW = ['stock.view', 'location.view', 'item.view'] as const;
const lastQuery = () => vi.mocked(stockApi.getSalesUsage).mock.calls.at(-1)![0];
const nearNow = (iso: string) => Math.abs(Date.parse(iso) - NOW.getTime()) < 60_000;

describe('Sales usage (F-2)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.mocked(stockApi.listLocations).mockResolvedValue([...LOCATIONS, PIZZA, JUICE]);
    vi.mocked(stockApi.getSalesUsage).mockResolvedValue(USAGE);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('groups by location: counts by kind and the items (sold, taken back, net, base unit); default range Today', async () => {
    renderWithAuth(<SalesUsagePage />, { route: '/stock/sales-usage', permissions: [...STOCK_VIEW] });
    expect(screen.getByText('Loading sales usage…')).toBeInTheDocument();
    const pizza = await screen.findByTestId('usage-loc-pizza');
    expect(within(pizza).getByRole('heading', { name: 'Pizza' })).toBeInTheDocument();
    expect(within(pizza).getByTestId('usage-counts-loc-pizza')).toHaveTextContent('Deducted 40 · From spare 2 · No recipe 3 · Taken back 1');
    const cheese = within(pizza).getByTestId('usage-item-loc-pizza-item-cheese');
    expect(cheese).toHaveTextContent('Mozzarella cheese');
    expect([...cheese.querySelectorAll('td')].map(cell => cell.textContent)).toEqual(['Mozzarella cheeseRM-010', '6.3kg', '0.3kg', '6kg']);
    expect(within(screen.getByTestId('usage-loc-juice')).getByText('No stock item was used.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-pressed', 'true');
    expect(lastQuery().from).toBe(karachiDayStart('2026-12-15'));
    expect(nearNow(lastQuery().to)).toBe(true);
    expect(lastQuery().location_id).toBeUndefined();
  });

  it('range 7 days / custom and the location filter (Kitchen locations, switched-off ones included) ask the server', async () => {
    const user = userEvent.setup();
    renderWithAuth(<SalesUsagePage />, { route: '/stock/sales-usage', permissions: [...STOCK_VIEW] });
    await screen.findByTestId('usage-loc-pizza');
    await user.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => expect(lastQuery().from).toBe(karachiDayStart('2026-12-09')));
    const select = screen.getByRole('combobox', { name: 'Location' });
    expect(within(select).getAllByRole('option').map(option => option.textContent)).toEqual(['All locations', 'Juice (inactive)', 'Lower Kitchen', 'Pizza']);
    await user.selectOptions(select, 'loc-pizza');
    await waitFor(() => expect(lastQuery().location_id).toBe('loc-pizza'));
    await user.click(screen.getByRole('button', { name: 'Custom' }));
    await user.clear(screen.getByLabelText('From day'));
    await user.type(screen.getByLabelText('From day'), '2026-12-01');
    await user.clear(screen.getByLabelText('To day'));
    await user.type(screen.getByLabelText('To day'), '2026-12-05');
    await waitFor(() => expect(lastQuery()).toEqual({ from: karachiDayStart('2026-12-01'), to: karachiDayStart('2026-12-06'), location_id: 'loc-pizza' }));
  });

  it('live: a STOCK_POSITION change at a shown location re-reads once within a second; rows stay meanwhile', async () => {
    renderWithAuth(<SalesUsagePage />, { route: '/stock/sales-usage', permissions: [...STOCK_VIEW] });
    await screen.findByTestId('usage-loc-pizza');
    await waitFor(() => expect(stockApi.listLocations).toHaveBeenCalled());
    await screen.findByRole('option', { name: 'Pizza' });
    const before = vi.mocked(stockApi.getSalesUsage).mock.calls.length;
    const event = (version: string, location: string) => ({
      type: 'STOCK_POSITION', id: `item-cheese:${location}`, version, op: 'UPSERT' as const,
      fields: { item_id: 'item-cheese', location_id: location, quantity: '-0.300000', ledger_seq: version },
    });
    act(() => {
      dispatchLiveData(event('10', 'loc-pizza'));
      dispatchLiveData(event('11', 'loc-pizza'));
      dispatchLiveData(event('12', 'loc-main')); // a store, not a department location: ignored
    });
    expect(screen.getByTestId('usage-loc-pizza')).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(stockApi.getSalesUsage).mock.calls.length).toBe(before + 1), { timeout: SALES_USAGE_REFRESH_MS + 700 });
    expect(nearNow(lastQuery().to)).toBe(true);
  });

  it('empty state; error with Try again; a location outside the scope', async () => {
    vi.mocked(stockApi.getSalesUsage)
      .mockRejectedValueOnce(new ApiError(404, 'LOCATION_NOT_FOUND', 'Location not found'))
      .mockResolvedValueOnce({ ...USAGE, locations: [] });
    const user = userEvent.setup();
    renderWithAuth(<SalesUsagePage />, { route: '/stock/sales-usage', permissions: [...STOCK_VIEW] });
    expect(await screen.findByText('This location is not one you can see. Choose another location.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('No sales in this range')).toBeInTheDocument();
  });

  it('is a no-access page without stock.view (no request)', () => {
    renderWithAuth(<SalesUsagePage />, { route: '/stock/sales-usage', permissions: ['recipe.view'] });
    expect(screen.getByText("You don't have access to Sales usage")).toBeInTheDocument();
    expect(stockApi.getSalesUsage).not.toHaveBeenCalled();
  });

  it('nav: "Sales usage" under Stock only with stock.view (Owner, Manager), not for a Cashier or a STATION; breadcrumb', () => {
    const stock = (permissions: string[], role?: 'KITCHEN') =>
      navSectionsFor(permissions, role).find(section => section.label === 'Stock')?.items.map(item => item.label) ?? [];
    expect(stock(defaultPermissions('OWNER'))).toContain('Sales usage');
    expect(stock(defaultPermissions('MANAGER'))).toContain('Sales usage');
    expect(stock(defaultPermissions('CASHIER'))).not.toContain('Sales usage');
    expect(stock(defaultPermissions('STATION'))).not.toContain('Sales usage');
    expect(stock(['recipe.view', 'item.view'])).not.toContain('Sales usage');
    expect(getBreadcrumb('/stock/sales-usage')).toEqual({ title: 'Sales usage', crumbs: ['Stock', 'Sales usage'] });
  });
});
