import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from '../App';
import * as uomApi from '../features/catalog-settings/uom/api';
import * as stockApi from '../features/stock/api';
import * as suppliersApi from '../features/suppliers/api';
import * as purchasingApi from '../features/purchasing/api';
import { clearSession } from '../lib/api-client';
import { fakeLoginResult, fakeUser, jsonResponse } from '../test/auth';

vi.mock('../features/catalog-settings/uom/api');

/**
 * Screens load their code on first use (ADR-0021 slice C, React.lazy). On a busy
 * test machine the first import of a screen's module can take longer than
 * findBy's default 1 s, so these waits allow 10 s (they end as soon as the screen shows).
 */
const LAZY_SCREEN = { timeout: 10_000 };
vi.mock('../features/stock/api');
vi.mock('../features/suppliers/api');
vi.mock('../features/purchasing/api');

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

    expect(await screen.findByRole('tab', { name: /units of measure/i }, LAZY_SCREEN)).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname).toBe('/catalog-settings');
  });

  it('redirects the old /brands route to Catalog Settings on the Brands tab', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    window.history.pushState({}, '', '/brands');
    render(<App />);

    expect(await screen.findByRole('tab', { name: /brands/i }, LAZY_SCREEN)).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname).toBe('/catalog-settings');
  });

  it('redirects the old /pack-variants route to Catalog Settings on the Pack Variants tab', async () => {
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    window.history.pushState({}, '', '/pack-variants');
    render(<App />);

    expect(await screen.findByRole('tab', { name: /pack variants/i }, LAZY_SCREEN)).toHaveAttribute('aria-selected', 'true');
    expect(window.location.pathname).toBe('/catalog-settings');
  });

  it('routes /suppliers, /purchases and /purchase-orders to the live screens (Phase 2B/2C/2D)', async () => {
    vi.mocked(suppliersApi.listSuppliers).mockResolvedValue([]);
    window.history.pushState({}, '', '/suppliers');
    const suppliers = render(<App />);
    expect(await screen.findByText('No suppliers yet', undefined, LAZY_SCREEN)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Suppliers', level: 2 })).toBeInTheDocument();
    suppliers.unmount();

    vi.mocked(purchasingApi.listPurchasePage).mockResolvedValue({ rows: [], nextCursor: null, summary: null });
    vi.mocked(purchasingApi.listSuppliers).mockResolvedValue([]);
    vi.mocked(purchasingApi.listPackVariants).mockResolvedValue([]);
    vi.mocked(purchasingApi.listBrands).mockResolvedValue([]);
    vi.mocked(uomApi.listUoms).mockResolvedValue([]);
    vi.mocked(purchasingApi.listPurchaseOrders).mockResolvedValue([]);
    vi.mocked(purchasingApi.listPurchaseOrderPage).mockResolvedValue({ rows: [], nextCursor: null, counts: null });

    window.history.pushState({}, '', '/purchases');
    const first = render(<App />);
    expect(await screen.findByText('No purchases recorded yet', undefined, LAZY_SCREEN)).toBeInTheDocument();
    first.unmount();

    window.history.pushState({}, '', '/purchase-orders');
    render(<App />);
    expect(await screen.findByText('No purchase orders yet', undefined, LAZY_SCREEN)).toBeInTheDocument();
  });

  it('routes /stock/locations and /stock/ledger to the live stock screens (UI-STOCK-002)', async () => {
    vi.mocked(stockApi.listLocations).mockResolvedValue([]);
    vi.mocked(stockApi.listBalances).mockResolvedValue([]);

    window.history.pushState({}, '', '/stock/locations');
    const first = render(<App />);
    expect(await screen.findByText('No stock locations yet', undefined, LAZY_SCREEN)).toBeInTheDocument();
    first.unmount();

    window.history.pushState({}, '', '/stock/ledger');
    render(<App />);
    expect(await screen.findByRole('tab', { name: 'Balances' }, LAZY_SCREEN)).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText('No stock in the ledger yet', undefined, LAZY_SCREEN)).toBeInTheDocument();
  });

  it('routes /admin/import to Data import for an Owner, with the Administration sidebar entry (ADR-0017)', async () => {
    window.history.pushState({}, '', '/admin/import');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Data import', level: 2 }, LAZY_SCREEN)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Data import' })[0]).toHaveAttribute('href', '/admin/import');
  });

  it.each(['MANAGER', 'STORE_KEEPER'] as const)('a %s opening /admin/import gets no sidebar entry and the no-access state', async role => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === '/api/auth/refresh'
          ? jsonResponse(fakeLoginResult(fakeUser(role)))
          : new Response('', { status: 500 }),
      ),
    );
    window.history.pushState({}, '', '/admin/import');
    render(<App />);
    expect(await screen.findByText("You don't have access to Data import", undefined, LAZY_SCREEN)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Data import' })).not.toBeInTheDocument();
  });
});
