import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from '../App';
import * as uomApi from '../features/catalog-settings/uom/api';
import * as stockApi from '../features/stock/api';
import * as suppliersApi from '../features/suppliers/api';
import { clearSession } from '../lib/api-client';
import { fakeLoginResult, jsonResponse } from '../test/auth';

vi.mock('../features/catalog-settings/uom/api');
vi.mock('../features/stock/api');
vi.mock('../features/suppliers/api');

describe('App routing (UI-UOM-001)', () => {
  beforeEach(() => {
    // Signed in as an Owner by the start-up refresh (Identity 1A).
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/auth/refresh' ? jsonResponse(fakeLoginResult()) : new Response('', { status: 500 }),
      ),
    );
  });

  afterEach(() => {
    window.history.pushState({}, '', '/');
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    clearSession();
  });

  it('redirects the old /uom route to Catalog Settings on the Units of measure tab', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    window.history.pushState({}, '', '/uom');
    render(<App />);

    expect(await screen.findByRole('tab', { name: /units of measure/i })).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname).toBe('/catalog-settings');
  });

  it('redirects the old /brands route to Catalog Settings on the Brands tab', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    window.history.pushState({}, '', '/brands');
    render(<App />);

    expect(await screen.findByRole('tab', { name: /brands/i })).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname).toBe('/catalog-settings');
  });

  it('redirects the old /pack-variants route to Catalog Settings on the Pack Variants tab', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    window.history.pushState({}, '', '/pack-variants');
    render(<App />);

    expect(await screen.findByRole('tab', { name: /pack variants/i })).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname).toBe('/catalog-settings');
  });

  it('renders the placeholder screen for Purchases and the live Suppliers screen (2B)', async () => {
    window.history.pushState({}, '', '/purchases');
    const { unmount } = render(<App />);
    expect(await screen.findByRole('heading', { name: 'Purchases & Rates', level: 3 })).toBeInTheDocument();
    unmount();

    vi.mocked(suppliersApi.listSuppliers).mockResolvedValue([]);
    window.history.pushState({}, '', '/suppliers');
    render(<App />);
    expect(await screen.findByText('No suppliers yet')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Suppliers', level: 2 })).toBeInTheDocument();
  });

  it('routes /stock/locations and /stock/ledger to the live stock screens (UI-STOCK-002)', async () => {
    vi.mocked(stockApi.listLocations).mockResolvedValue([]);
    vi.mocked(stockApi.listBalances).mockResolvedValue([]);

    window.history.pushState({}, '', '/stock/locations');
    const first = render(<App />);
    expect(await screen.findByText('No stock locations yet')).toBeInTheDocument();
    first.unmount();

    window.history.pushState({}, '', '/stock/ledger');
    render(<App />);
    expect(await screen.findByRole('tab', { name: 'Balances' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('No stock in the ledger yet')).toBeInTheDocument();
  });
});
