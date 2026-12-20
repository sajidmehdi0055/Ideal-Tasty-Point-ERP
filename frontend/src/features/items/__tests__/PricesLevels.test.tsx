import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { CurrentUser } from '../../../lib/auth-types';
import { ApiError } from '../../../lib/api-client';
import { TestAuthProvider, fakeUser, userWith } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { stubMatchMedia } from '../../../test/media';
import { ToastProvider } from '../../../design-system/components';
import * as categoriesApi from '../../catalog-settings/categories/api';
import { ItemListPage } from '../ItemListPage';
import { ItemFormPage } from '../ItemFormPage';
import { forgetItemList } from '../list-store';
import * as itemsApi from '../api';
import type { Item, ItemLevels } from '../types';

vi.mock('../api');
vi.mock('../../catalog-settings/categories/api');

/* Mahir 4.1 F-1 / F-2 (docs/engineering/mahir-4.1-prices-levels-contract.md): columns, tiles, the "Qeemat aur levels" tab. */

const T = '2026-12-18T00:00:00Z';
const COST_LEVELS: ItemLevels = {
  store_stock: '8.000000',
  branch_stock: '9.000000',
  status: 'LOW',
  suggested_qty: '42.000000',
  last_rate: '320.000000',
  min_rate: '290.000000',
  max_rate: '340.000000',
  last_purchase_date: '2026-12-10',
  avg_cost: '312.500000',
  cost_source: 'AVERAGE',
  stock_value: '2500.000000',
};

const ghee: Item = {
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
  category_id: 'c-1',
  category_name: 'Oils',
  alert_qty: '10.000000',
  reorder_qty: '20.000000',
  max_qty: '50.000000',
  default_price: null,
  levels: COST_LEVELS,
};

const salt: Item = {
  ...ghee,
  id: 'i-2',
  item_code: 'ITM-000002',
  item_name: 'Salt',
  category_id: null,
  category_name: null,
  alert_qty: null,
  reorder_qty: null,
  max_qty: null,
  levels: { store_stock: '3', branch_stock: '3', status: 'NO_LEVELS', suggested_qty: null, avg_cost: null, cost_source: null, stock_value: null },
};

/** Owner / Manager with the two Mahir 4.1 codes (the test catalog predates them). */
const COST_VIEWER: CurrentUser = fakeUser('OWNER', { permissions: [...defaultPermissions('OWNER'), 'item.cost.view'] });
/** A Store Keeper-like user: stock and items, no purchase rates, no cost. */
const STOCK_ONLY = userWith(['item.view', 'item.edit', 'stock.view', 'location.view']);

function renderList(user: CurrentUser) {
  return render(
    <TestAuthProvider user={user}>
      <MemoryRouter initialEntries={['/items']}>
        <ItemListPage />
      </MemoryRouter>
    </TestAuthProvider>,
  );
}

function renderForm(user: CurrentUser, path = '/items/i-1/edit') {
  return render(
    <TestAuthProvider user={user}>
      <ToastProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/items/new" element={<ItemFormPage />} />
            <Route path="/items/:id/edit" element={<ItemFormPage />} />
            <Route path="/items" element={<p>Back on the item list</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </TestAuthProvider>,
  );
}

beforeEach(() => {
  stubMatchMedia({ hover: true, wide: true });
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([
    { id: 'c-1', name: 'Oils', active: true, item_count: 1, created_at: T, updated_at: T },
    { id: 'c-2', name: 'Spices', active: true, item_count: 0, created_at: T, updated_at: T },
    { id: 'c-3', name: 'Old group', active: false, item_count: 0, created_at: T, updated_at: T },
  ]);
});

afterEach(() => {
  forgetItemList();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('All items — stock and price columns (F-1)', () => {
  it('shows every column, status badges and the stock tiles to a cost viewer', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({
      items: [ghee, salt],
      truncated: false,
      valueSummary: { total_stock_value: '2500.000000', items_without_price: 1 },
    });
    renderList(COST_VIEWER);
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(itemsApi.listItems).toHaveBeenCalledWith({ levels: true });
    for (const name of ['Category', 'Stock', 'Avg cost', 'Last price', 'Min–max', 'Stock value', 'Reorder', 'Stock status']) {
      expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    }
    const gheeRow = within(table).getByText('Ghee').closest('tr')!;
    expect(gheeRow).toHaveTextContent('Oils');
    expect(gheeRow).toHaveTextContent('Rs 312.5');
    expect(gheeRow).toHaveTextContent('290 – 340');
    expect(gheeRow).toHaveTextContent('2,500');
    expect(within(gheeRow).getByText('Low')).toBeInTheDocument();
    const saltRow = within(table).getByText('Salt').closest('tr')!;
    expect(within(saltRow).getByText('No price')).toBeInTheDocument();
    expect(within(saltRow).getByText('No level')).toBeInTheDocument();

    const tiles = screen.getByLabelText('Stock summary');
    expect(tiles).toHaveTextContent('Stock valueRs 2,500');
    expect(tiles).toHaveTextContent('Below reorder1');
    expect(tiles).toHaveTextContent('No price1');
  });

  it('leaves the cost and rate columns out (not blank) for a user without item.cost.view and purchase.view', async () => {
    const storeView: Item = { ...ghee, levels: { store_stock: '8', branch_stock: '9', status: 'LOW', suggested_qty: '42' } };
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [storeView], truncated: false, valueSummary: null });
    renderList(STOCK_ONLY);
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(within(table).getByRole('columnheader', { name: 'Stock' })).toBeInTheDocument();
    for (const name of ['Avg cost', 'Last price', 'Min–max', 'Stock value']) {
      expect(within(table).queryByRole('columnheader', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/Rs /)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Stock summary')).not.toHaveTextContent('Stock value');
    expect(screen.queryByRole('button', { name: 'No price' })).not.toBeInTheDocument();
    // Columns menu does not offer them either.
    await userEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    expect(screen.queryByRole('checkbox', { name: /^Avg cost/ })).not.toBeInTheDocument();
  });

  it('without stock.view reads the plain list (no levels) and shows no stock columns', async () => {
    const plain: Item = { ...ghee };
    delete plain.levels;
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [plain], truncated: false });
    renderList(userWith(['item.view']));
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(itemsApi.listItems).toHaveBeenCalledWith({});
    expect(within(table).queryByRole('columnheader', { name: 'Stock' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Stock summary')).not.toBeInTheDocument();
  });

  it('filters by category on the server and by "Below reorder" on the list', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [ghee, salt], truncated: false, valueSummary: null });
    renderList(COST_VIEWER);
    await screen.findByRole('table', { name: 'Items' });
    await userEvent.click(screen.getByRole('button', { name: 'Below reorder' }));
    expect(screen.getByText('Ghee')).toBeInTheDocument();
    expect(screen.queryByText('Salt')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filter by category' }), 'c-2');
    await waitFor(() => expect(itemsApi.listItems).toHaveBeenLastCalledWith({ category_id: 'c-2', levels: true }));
  });
});

describe('Item form — "Qeemat aur levels" (F-2)', () => {
  beforeEach(() => {
    vi.mocked(itemsApi.getItem).mockResolvedValue(ghee);
    vi.mocked(itemsApi.getItemCostHistory).mockResolvedValue({
      rows: [
        {
          id: 'h-2',
          source: 'RECEIPT',
          created_at: T,
          receipt_id: 'r-1',
          receipt_date: '2026-12-10',
          supplier_name: 'Al-Rehman Traders',
          stock_before: '10',
          avg_before: '300',
          quantity: '10',
          line_value: '3250',
          avg_after: '312.5',
          actor_name: 'Asad Ali',
        },
      ],
      nextCursor: 'next',
    });
  });

  async function openTab(user: CurrentUser) {
    renderForm(user);
    await screen.findByRole('tab', { name: 'Qeemat aur levels' });
    await userEvent.click(screen.getByRole('tab', { name: 'Qeemat aur levels' }));
  }

  it('shows the category, prices, levels and cost history; saves only the changed fields', async () => {
    vi.mocked(itemsApi.updateItem).mockResolvedValue(ghee);
    await openTab(COST_VIEWER);
    expect(itemsApi.getItem).toHaveBeenCalledWith('i-1', { levels: true });
    const prices = screen.getByLabelText('Prices');
    expect(prices).toHaveTextContent('Avg cost / kgRs 312.5');
    expect(prices).toHaveTextContent('Last price / kgRs 320');
    expect(prices).toHaveTextContent('Min price / kgRs 290');
    expect(prices).toHaveTextContent('Max price / kgRs 340');
    await waitFor(() => expect(screen.getByLabelText(/Category/)).toHaveValue('c-1'));
    expect(screen.getByLabelText('Alert quantity')).toHaveValue('10');
    expect(screen.getByTestId('levels-bar')).toHaveTextContent('8 kg');

    const history = await screen.findByRole('table', { name: 'Average cost history' });
    expect(within(history).getByText('Receipt · Al-Rehman Traders')).toBeInTheDocument();
    expect(within(history).getByText('10 Dec 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load more history rows' })).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText(/Category/), 'c-2');
    await userEvent.clear(screen.getByLabelText('Reorder quantity'));
    await userEvent.type(screen.getByLabelText('Reorder quantity'), '25');
    await userEvent.type(screen.getByLabelText(/Default price/), '300');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(itemsApi.updateItem).toHaveBeenCalledTimes(1));
    const [, body] = vi.mocked(itemsApi.updateItem).mock.calls[0]!;
    expect(body).toMatchObject({ category_id: 'c-2', reorder_qty: '25', default_price: '300' });
    expect(body).not.toHaveProperty('alert_qty');
    expect(body).not.toHaveProperty('max_qty');
  });

  it('checks max against reorder before saving and opens the tab for the error', async () => {
    await openTab(COST_VIEWER);
    await userEvent.clear(screen.getByLabelText('Max quantity'));
    await userEvent.type(screen.getByLabelText('Max quantity'), '15');
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Max quantity cannot be below the reorder or alert quantity.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Qeemat aur levels/ })).toHaveAttribute('aria-selected', 'true');
    expect(itemsApi.updateItem).not.toHaveBeenCalled();
  });

  it('maps a server INVALID_ITEM_LEVELS and ITEM_CATEGORY_INACTIVE to their fields', async () => {
    vi.mocked(itemsApi.updateItem).mockRejectedValueOnce(new ApiError(400, 'INVALID_ITEM_LEVELS', 'bad levels'));
    await openTab(COST_VIEWER);
    await userEvent.clear(screen.getByLabelText('Alert quantity'));
    await userEvent.type(screen.getByLabelText('Alert quantity'), '12');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Max quantity cannot be below the reorder or alert quantity.')).toBeInTheDocument();

    vi.mocked(itemsApi.updateItem).mockRejectedValueOnce(new ApiError(409, 'ITEM_CATEGORY_INACTIVE', 'inactive'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/This category is switched off/)).toBeInTheDocument();
  });

  it('shows no default price, average or history without item.cost.view (and never sends default_price)', async () => {
    const noCost: Item = { ...ghee };
    delete noCost.default_price;
    vi.mocked(itemsApi.getItem).mockResolvedValue({
      ...noCost,
      levels: { store_stock: '8', branch_stock: '9', status: 'LOW', suggested_qty: '42' },
    });
    vi.mocked(itemsApi.updateItem).mockResolvedValue(ghee);
    await openTab(STOCK_ONLY);
    expect(screen.queryByLabelText(/Default price/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Prices')).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Average cost history' })).not.toBeInTheDocument();
    expect(itemsApi.getItemCostHistory).not.toHaveBeenCalled();
    await userEvent.clear(screen.getByLabelText('Alert quantity'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(itemsApi.updateItem).toHaveBeenCalledTimes(1));
    const [, body] = vi.mocked(itemsApi.updateItem).mock.calls[0]!;
    expect(body).toMatchObject({ alert_qty: null });
    expect(body).not.toHaveProperty('default_price');
  });

  it('names a purchase return as a return, not as a receipt (Mahir 6.1)', async () => {
    vi.mocked(itemsApi.getItemCostHistory).mockResolvedValue({
      rows: [{
        id: 'h-3', source: 'PURCHASE_RETURN', created_at: T, receipt_id: 'r-1', receipt_date: null, return_number: 'RT-000012', supplier_name: 'Al-Rehman Traders',
        stock_before: '20', avg_before: '312.5', quantity: '-5', line_value: '-1500', avg_after: '316.666667', actor_name: 'Asad Ali',
      }],
      nextCursor: null,
    });
    await openTab(COST_VIEWER);
    expect(within(await screen.findByRole('table', { name: 'Average cost history' })).getByText('Return RT-000012 · Al-Rehman Traders')).toBeInTheDocument();
  });

  it('shows a cost-history error with Try again', async () => {
    vi.mocked(itemsApi.getItemCostHistory).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'History failed'));
    await openTab(COST_VIEWER);
    expect(await screen.findByText('History failed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('table', { name: 'Average cost history' })).toBeInTheDocument();
  });

  it('a create without item.edit sends none of the new fields', async () => {
    vi.mocked(itemsApi.createItem).mockResolvedValue(ghee);
    renderForm(userWith(['item.view', 'item.create']), '/items/new');
    await userEvent.type(screen.getByLabelText(/Item name/), 'Ghee');
    await userEvent.selectOptions(screen.getByLabelText(/Primary item type/), 'RAW_MATERIAL');
    await userEvent.type(screen.getByLabelText(/Base UOM/), 'kg');
    await userEvent.click(screen.getByRole('button', { name: 'Create item' }));
    await waitFor(() => expect(itemsApi.createItem).toHaveBeenCalledTimes(1));
    const [body] = vi.mocked(itemsApi.createItem).mock.calls[0]!;
    expect(Object.keys(body).sort()).toEqual(['base_uom', 'brand', 'item_name', 'primary_item_type']);
  });
});
