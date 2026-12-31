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
  kitchen_stock: '0.500000',
  in_transit: '0.500000',
  branch_stock: '9.000000',
  status: 'LOW',
  suggested_qty: '42.000000',
  last_rate: '320.000000',
  min_rate: '290.000000',
  max_rate: '340.000000',
  last_purchase_date: '2026-12-10',
  avg_cost: '312.500000',
  unit_cost: '312.500000',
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
  levels: { store_stock: '3', kitchen_stock: '0', in_transit: '0', branch_stock: '3', status: 'NO_LEVELS', suggested_qty: null, avg_cost: null, unit_cost: null, cost_source: null, stock_value: null },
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
  const showColumn = async (name: string) => userEvent.click(screen.getByRole('checkbox', { name: new RegExp(`^${name}`) }));

  it('shows the columns that fit first, the others from the Columns menu, status badges and the stock tiles to a cost viewer', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({
      items: [ghee, salt],
      truncated: false,
      valueSummary: { total_stock_value: '2500.000000', items_without_price: 1 },
    });
    renderList(COST_VIEWER);
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(itemsApi.listItems).toHaveBeenCalledWith({ levels: true });
    const headers = () => within(table).getAllByRole('columnheader').map(header => header.getAttribute('aria-label'));
    expect(headers()).toEqual(['Item', 'Store stock', 'Kitchen stock', 'Avg cost', 'Stock value', 'Stock status', 'Actions']);
    await userEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    for (const name of ['Category', 'Last price', 'Min–max', 'Reorder']) await showColumn(name);
    expect(headers()).toEqual(['Item', 'Category', 'Store stock', 'Kitchen stock', 'Avg cost', 'Last price', 'Min–max', 'Stock value', 'Reorder', 'Stock status', 'Actions']);
    const gheeRow = within(table).getByText('Ghee').closest('tr')!;
    expect(gheeRow).toHaveTextContent('Oils');
    expect(gheeRow).toHaveTextContent('Rs 312.5');
    expect(gheeRow).toHaveTextContent('290 – 340');
    expect(gheeRow).toHaveTextContent('2,500');
    expect(gheeRow).toHaveTextContent('8 kg0.5 kg+ 0.5 kg on the way');
    expect(within(gheeRow).getByText('2,500')).toHaveAttribute('title', '9 kg × Rs 312.5');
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
    const storeView: Item = { ...ghee, levels: { store_stock: '8', kitchen_stock: '1', in_transit: '0', branch_stock: '9', status: 'LOW', suggested_qty: '42' } };
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [storeView], truncated: false, valueSummary: null });
    renderList(STOCK_ONLY);
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(within(table).getByRole('columnheader', { name: 'Store stock' })).toBeInTheDocument();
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

  it('"No price" is one rule for column, tile and filter: a default price is a price; below zero the value is "—"', async () => {
    const priced: Item = { ...salt, id: 'i-3', item_code: 'ITM-000003', item_name: 'Tomato',
      levels: { ...salt.levels!, unit_cost: '130.000000', cost_source: 'DEFAULT', stock_value: '390.00' } };
    const below: Item = { ...ghee, id: 'i-4', item_code: 'ITM-000004', item_name: 'Sugar', levels: { ...COST_LEVELS, store_stock: '-2', branch_stock: '-1', stock_value: null } };
    const off: Item = { ...salt, id: 'i-5', item_code: 'ITM-000005', item_name: 'Old salt', active: false };
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [ghee, salt, priced, below, off], truncated: false, valueSummary: { total_stock_value: '2890.00', items_without_price: 1 } });
    renderList(COST_VIEWER);
    const table = await screen.findByRole('table', { name: 'Items' });
    const row = (name: string) => within(table).getByText(name).closest('tr')!;
    expect(row('Tomato')).toHaveTextContent('Rs 130default price');
    expect(row('Tomato')).not.toHaveTextContent('No price');
    expect(within(row('Sugar')).getByTitle('Stock is below zero')).toHaveTextContent('—');
    expect(within(row('Salt')).getByText('No price')).toHaveAttribute('title', 'Rate nahi: receiving ya default price chahiye');
    await userEvent.click(screen.getByRole('button', { name: 'No price' }));
    expect(screen.getByLabelText('Stock summary')).toHaveTextContent('No price1');
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 1);
    expect(row('Salt')).toBeInTheDocument();
    expect(screen.queryByText(/Inactive items are included/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive' }));
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 2);
    expect(screen.getByText(/Inactive items are included in this list; the “No price” card counts active items only/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive' }));
    // An inactive item says so beside its name while the Status column is off.
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive' }));
    expect(within(row('Old salt')).getByText('Inactive')).toBeInTheDocument();
  });

  it('Edit is pinned to the right edge in every row; stored choices of a person keep working', async () => {
    window.localStorage.setItem('itp-erp:table:items', JSON.stringify({ v: 1, density: 'comfortable', widths: { stock: 90, item: 700 }, hidden: ['avg_cost', 'type'], shown: ['brand'] }));
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [ghee, salt], truncated: false, valueSummary: null });
    renderList(COST_VIEWER);
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(within(table).getAllByRole('columnheader').map(header => header.getAttribute('aria-label')))
      .toEqual(['Item', 'Store stock', 'Kitchen stock', 'Stock value', 'Stock status', 'Brand', 'Actions']);
    expect(table.querySelector<HTMLElement>('col[data-column-id="item"]')!.style.width).toBe('700px');
    expect(table.querySelector<HTMLElement>('col[data-column-id="stock"]')!.style.width).toBe('118px'); // never narrower than its heading
    expect(within(table).getByRole('columnheader', { name: 'Actions' })).toHaveClass('sticky', 'right-0');
    for (const edit of within(table).getAllByRole('link', { name: 'Edit' })) expect(edit.closest('td')).toHaveClass('sticky', 'right-0');
  });

  it('on touch or a narrow screen, without a Columns menu, no stock or price column is switched off', async () => {
    stubMatchMedia({ hover: false, wide: false });
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [ghee], truncated: false, valueSummary: null });
    renderList(COST_VIEWER);
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(within(table).getAllByRole('columnheader').map(header => header.getAttribute('aria-label'))).toEqual(['Item', 'Category', 'Primary type',
      'Store stock', 'Kitchen stock', 'Base unit', 'Avg cost', 'Last price', 'Min–max', 'Stock value', 'Reorder', 'Stock status', 'Status', 'Actions']);
  });

  it('without stock.view reads the plain list (no levels) and shows no stock columns', async () => {
    const plain: Item = { ...ghee };
    delete plain.levels;
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [plain], truncated: false });
    renderList(userWith(['item.view']));
    const table = await screen.findByRole('table', { name: 'Items' });
    expect(itemsApi.listItems).toHaveBeenCalledWith({});
    expect(within(table).queryByRole('columnheader', { name: 'Store stock' })).not.toBeInTheDocument();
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
      levels: { store_stock: '8', kitchen_stock: '1', in_transit: '0', branch_stock: '9', status: 'LOW', suggested_qty: '42' },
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
