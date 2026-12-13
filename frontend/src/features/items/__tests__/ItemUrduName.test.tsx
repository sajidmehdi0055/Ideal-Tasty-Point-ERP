import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import { useTableSettings } from '../../../design-system/data-table';
import { TestAuthProvider, fakeUser } from '../../../test/auth';
import * as itemsApi from '../api';
import { ITEM_COLUMNS, ItemTable } from '../components/ItemTable';
import { ItemFormPage } from '../ItemFormPage';
import type { Item } from '../types';

vi.mock('../api');

const FLOUR: Item = {
  id: '1',
  item_code: 'ITM-000001',
  item_name: 'Flour',
  primary_item_type: 'RAW_MATERIAL',
  base_uom: 'kg',
  brand: 'Generic / No Brand',
  branch_id: 'branch-main',
  active: true,
  created_at: '2026-09-17T00:00:00Z',
  updated_at: '2026-09-17T00:00:00Z',
};

function renderForm(path: string) {
  return render(
    <TestAuthProvider user={fakeUser('OWNER')}>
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

function Table({ items }: { items: Item[] }) {
  const settings = useTableSettings('items-test', ITEM_COLUMNS);
  return <ItemTable items={items} canEdit settings={settings} />;
}

afterEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('Item screen: the Urdu name (pur-1-contract 9.4, 13.7)', () => {
  it('an optional right-to-left field; sent as name_ur when given', async () => {
    vi.mocked(itemsApi.createItem).mockResolvedValue({ ...FLOUR, name_ur: 'آٹا' });
    renderForm('/items/new');
    const urdu = screen.getByLabelText('Urdu name (optional)');
    expect(urdu).toHaveAttribute('lang', 'ur');
    expect(urdu).toHaveAttribute('dir', 'rtl');
    await userEvent.type(screen.getByLabelText(/item name/i), 'Flour');
    await userEvent.selectOptions(screen.getByLabelText(/primary item type/i), 'RAW_MATERIAL');
    await userEvent.type(screen.getByLabelText(/base uom/i), 'kg');
    await userEvent.type(urdu, ' آٹا ');
    await userEvent.click(screen.getByRole('button', { name: /create item/i }));
    await waitFor(() => expect(itemsApi.createItem).toHaveBeenCalledTimes(1));
    expect(vi.mocked(itemsApi.createItem).mock.calls[0]![0]).toMatchObject({ item_name: 'Flour', name_ur: 'آٹا' });
  });

  it('left empty on create: the field is not sent (a server before PUR-1 never sees it)', async () => {
    vi.mocked(itemsApi.createItem).mockResolvedValue(FLOUR);
    renderForm('/items/new');
    await userEvent.type(screen.getByLabelText(/item name/i), 'Flour');
    await userEvent.selectOptions(screen.getByLabelText(/primary item type/i), 'RAW_MATERIAL');
    await userEvent.type(screen.getByLabelText(/base uom/i), 'kg');
    await userEvent.click(screen.getByRole('button', { name: /create item/i }));
    await waitFor(() => expect(itemsApi.createItem).toHaveBeenCalledTimes(1));
    expect(vi.mocked(itemsApi.createItem).mock.calls[0]![0]).not.toHaveProperty('name_ur');
  });

  it('refuses a bidi control character; clearing an existing name sends null', async () => {
    vi.mocked(itemsApi.getItem).mockResolvedValue({ ...FLOUR, name_ur: 'آٹا' });
    vi.mocked(itemsApi.updateItem).mockResolvedValue(FLOUR);
    renderForm('/items/1/edit');
    const urdu = await screen.findByLabelText('Urdu name (optional)');
    expect(urdu).toHaveValue('آٹا');
    await userEvent.type(urdu, '\u202e');
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(screen.getByText('Urdu name has a hidden or special character; please retype it.')).toBeInTheDocument();
    expect(itemsApi.updateItem).not.toHaveBeenCalled();
    await userEvent.clear(urdu);
    await userEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(itemsApi.updateItem).toHaveBeenCalledTimes(1));
    expect(vi.mocked(itemsApi.updateItem).mock.calls[0]![1]).toMatchObject({ name_ur: null });
  });

  it('the list shows it in <bdi lang="ur" dir="rtl">, nothing when the item has none', () => {
    render(
      <MemoryRouter>
        <Table items={[{ ...FLOUR, name_ur: 'آٹا' }, { ...FLOUR, id: '2', item_code: 'ITM-000002', item_name: 'Salt', name_ur: null }]} />
      </MemoryRouter>,
    );
    const bdi = screen.getByText('آٹا');
    expect(bdi.tagName).toBe('BDI');
    expect(bdi).toHaveAttribute('lang', 'ur');
    expect(bdi).toHaveAttribute('dir', 'rtl');
    expect(screen.getByText('Salt').querySelector('bdi')).toBeNull();
  });
});
