import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { ItemListPage } from '../ItemListPage';
import { forgetItemList } from '../list-store';
import type { Item } from '../types';

/* Mahir 4.1 contract 7.1: a STOCK_POSITION event for an item on screen reads that item again (levels=true), debounced. */

const T = '2026-12-18T00:00:00Z';
const ghee = (stock: string, status: 'OK' | 'LOW'): Item => ({
  id: 'i-1',
  item_code: 'ITM-000001',
  item_name: 'Ghee',
  primary_item_type: 'RAW_MATERIAL',
  base_uom: 'KG',
  brand: 'Generic / No Brand',
  branch_id: 'branch-main',
  active: true,
  created_at: T,
  updated_at: T,
  levels: { store_stock: stock, kitchen_stock: '0', in_transit: '0', branch_stock: stock, status, suggested_qty: null },
});

function position(itemId: string) {
  act(() =>
    dispatchLiveData({
      type: 'STOCK_POSITION',
      id: `${itemId}:loc-main`,
      version: '50',
      op: 'UPSERT',
      fields: { item_id: itemId, location_id: 'loc-main', quantity: '4', ledger_seq: '50', live_version: '50' },
    }),
  );
}

describe('All items — live levels', () => {
  beforeEach(() => stubMatchMedia({ wide: true, hover: true }));
  afterEach(() => {
    forgetItemList();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('re-reads only the changed item once for a burst of events and patches its row', async () => {
    const api = stubApi({
      'GET /api/inventory/items': () => json([ghee('20', 'OK')]),
      'GET /api/inventory/item-categories': () => json([]),
      'GET /api/inventory/items/i-1': () => json(ghee('4', 'LOW')),
    });
    renderWithAuth(<ItemListPage />, { permissions: ['item.view', 'stock.view', 'location.view'] });
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(within(table).getByText('OK')).toBeInTheDocument();

    position('i-1');
    position('i-1');
    position('other-item'); // not on screen: ignored
    await waitFor(() => expect(within(table).getByText('Low')).toBeInTheDocument(), { timeout: 3000 });
    const reads = api.calls('GET', '/api/inventory/items/i-1');
    expect(reads).toHaveLength(1);
    expect(reads[0]!.url.search).toBe('?levels=true');
    expect(api.calls('GET', '/api/inventory/items')).toHaveLength(1);
  });
});
