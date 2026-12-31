import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import { ApiError } from '../../../lib/api-client';
import type { PermissionCode } from '../../../lib/auth-types';
import { TestAuthProvider, userWith } from '../../../test/auth';
import * as categoriesApi from '../../catalog-settings/categories/api';
import * as itemsApi from '../api';
import { ItemFormPage } from '../ItemFormPage';
import type { Item, ItemKitchenLevel } from '../types';

vi.mock('../api');
vi.mock('../../catalog-settings/categories/api');

/* Mahir 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 6): levels per kitchen in the tab "Qeemat aur levels". */

const T = '2026-12-25T00:00:00Z';
const CHEESE: Item = {
  id: 'i-1', item_code: 'ITM-1', branch_id: 'branch-main', item_name: 'Mozzarella', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand',
  active: true, created_at: T, updated_at: T, category_id: null, alert_qty: '5.000000', reorder_qty: '10.000000', max_qty: '25.000000',
  levels: { store_stock: '3.000000', kitchen_stock: '1.200000', in_transit: '0', branch_stock: '4.200000', status: 'LOW', suggested_qty: '22.000000' },
};
const kitchen = (location_id: string, location_name: string, extra: Partial<ItemKitchenLevel> = {}): ItemKitchenLevel => ({
  location_id, location_name, stock: null, alert_qty: null, reorder_qty: null, max_qty: null, status: 'NO_LEVELS', suggested_qty: null, ...extra,
});
const KITCHENS = [
  kitchen('k-juice', 'Juice Bar'),
  kitchen('k-pizza', 'Pizza', { stock: '1.200000', alert_qty: '2.000000', reorder_qty: '3.000000', max_qty: '8.000000', status: 'LOW', suggested_qty: '6.800000' }),
];
const EDITOR: PermissionCode[] = ['item.view', 'item.edit', 'stock.view'];

async function openTab(permissions = EDITOR) {
  render(
    <TestAuthProvider user={userWith(permissions)}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/items/i-1/edit']}>
          <Routes>
            <Route path="/items/:id/edit" element={<ItemFormPage />} />
            <Route path="/items" element={<p>Back on the item list</p>} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </TestAuthProvider>,
  );
  await userEvent.click(await screen.findByRole('tab', { name: 'Qeemat aur levels' }));
}
const field = (name: string) => screen.getByLabelText(name);
async function type(name: string, value: string) {
  await userEvent.clear(field(name));
  if (value) await userEvent.type(field(name), value);
}
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
const sent = () => vi.mocked(itemsApi.updateItem).mock.calls.at(-1)![1];

beforeEach(() => {
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([]);
  vi.mocked(itemsApi.getItem).mockResolvedValue(CHEESE);
  vi.mocked(itemsApi.getItemKitchenLevels).mockResolvedValue(KITCHENS);
  vi.mocked(itemsApi.updateItem).mockResolvedValue(CHEESE);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('levels per kitchen on the item', () => {
  it('one table: the stores first, then each kitchen with its stock and levels', async () => {
    await openTab();
    expect(itemsApi.getItemKitchenLevels).toHaveBeenCalledWith('i-1');
    const rows = within(screen.getByRole('table', { name: 'Levels' })).getAllByRole('row').slice(1);
    expect(rows.map(row => [...row.children].slice(0, 2).map(cell => cell.textContent))).toEqual([['Stores (dono ka kul)', '3 kg'], ['Juice Bar', '–'], ['Pizza', '1.2 kg']]);
    expect(['Alert quantity', 'Reorder quantity', 'Max quantity', 'Alert quantity, Pizza', 'Reorder quantity, Pizza', 'Max quantity, Pizza', 'Alert quantity, Juice Bar']
      .map(name => (field(name) as HTMLInputElement).value)).toEqual(['5', '10', '25', '2', '3', '8', '']);
  });

  it('sends only the changed kitchens, all three keys; nothing about kitchens when none changed', async () => {
    await openTab();
    await type('Alert quantity, Juice Bar', '1.5');
    await save();
    await waitFor(() => expect(itemsApi.updateItem).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({ kitchen_levels: [{ location_id: 'k-juice', alert_qty: '1.5', reorder_qty: null, max_qty: null }] });
    expect(sent()).not.toHaveProperty('alert_qty');
  });

  it('clearing a level sends null and keeps the other two', async () => {
    await openTab();
    await type('Alert quantity, Pizza', '');
    await type('Alert quantity', '6');
    await save();
    await waitFor(() => expect(itemsApi.updateItem).toHaveBeenCalledTimes(1));
    expect(sent()).toMatchObject({ alert_qty: '6', kitchen_levels: [{ location_id: 'k-pizza', alert_qty: null, reorder_qty: '3', max_qty: '8' }] });
  });

  it('a wrong level is shown at its kitchen, not saved; the server\'s refusal lands on the same field', async () => {
    await openTab();
    await type('Max quantity, Pizza', '2');
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await save();
    expect(itemsApi.updateItem).not.toHaveBeenCalled();
    expect(screen.getByRole('tab', { name: /Qeemat aur levels/ })).toHaveAttribute('aria-selected', 'true');
    expect(field('Max quantity, Pizza')).toHaveAccessibleDescription('Max quantity cannot be below the reorder or alert quantity.');
    expect(field('Max quantity')).not.toHaveAttribute('aria-invalid');

    await type('Max quantity, Pizza', '9');
    vi.mocked(itemsApi.updateItem).mockRejectedValueOnce(new ApiError(400, 'INVALID_ITEM_LEVELS', 'x', undefined, { location_id: 'k-juice', location_name: 'Juice Bar' }));
    await save();
    await waitFor(() => expect(field('Max quantity, Juice Bar')).toHaveAccessibleDescription('Max quantity cannot be below the reorder or alert quantity.'));

    vi.mocked(itemsApi.updateItem).mockRejectedValueOnce(new ApiError(409, 'LOCATION_INACTIVE', 'x'));
    await save();
    expect(await screen.findByText(/koi kitchen band ho gaya/)).toBeInTheDocument();
  });

  it('without stock.view: the store levels only, no stock, and the kitchens are not asked for', async () => {
    const { levels: _levels, ...plain } = CHEESE;
    void _levels;
    vi.mocked(itemsApi.getItem).mockResolvedValue(plain);
    await openTab(['item.view', 'item.edit']);
    expect(itemsApi.getItemKitchenLevels).not.toHaveBeenCalled();
    expect(within(screen.getByRole('table', { name: 'Levels' })).getAllByRole('row')).toHaveLength(2);
    expect(field('Alert quantity')).toHaveValue('5');
  });

  it('when the kitchen levels cannot be read the form says so instead of showing an empty table', async () => {
    vi.mocked(itemsApi.getItemKitchenLevels).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
    render(
      <TestAuthProvider user={userWith(EDITOR)}>
        <ToastProvider>
          <MemoryRouter initialEntries={['/items/i-1/edit']}>
            <Routes><Route path="/items/:id/edit" element={<ItemFormPage />} /></Routes>
          </MemoryRouter>
        </ToastProvider>
      </TestAuthProvider>,
    );
    expect(await screen.findByText('Operation failed')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });
});
