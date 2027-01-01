import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { CurrentUser, Role } from '../../../lib/auth-types';
import { TestAuthProvider, fakeUser, userWith } from '../../../test/auth';
import { ApiError } from '../../../lib/api-client';
import { TRUNCATION_MESSAGE } from '../../../design-system/data-table';
import { stubMatchMedia } from '../../../test/media';
import { ItemListPage } from '../ItemListPage';
import * as itemsApi from '../api';
import type { Item } from '../types';

vi.mock('../api');

const item: Item = {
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

function renderPage(state?: unknown, who: Role | CurrentUser = 'OWNER') {
  return render(
    <TestAuthProvider user={typeof who === 'string' ? fakeUser(who) : who}>
      <MemoryRouter initialEntries={[{ pathname: '/items', state }]}>
        <ItemListPage />
      </MemoryRouter>
    </TestAuthProvider>,
  );
}

describe('ItemListPage', () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows a loading state, then the live list once items resolve', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
    renderPage();

    expect(screen.getByText(/loading items/i)).toBeInTheDocument();
    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(screen.getByText('ITM-000001')).toBeInTheDocument();
  });

  it.each([
    ['404', new ApiError(404, 'NOT_FOUND', 'Not found.')],
    ['a network failure', new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Is the backend running?')],
  ])('shows %s as an error with Try again — never a cached or "no items" list', async (_label, failure) => {
    window.sessionStorage.setItem('itp-erp:session-items', JSON.stringify([{ ...item, item_name: 'Stale cached' }]));
    vi.mocked(itemsApi.listItems).mockRejectedValueOnce(failure).mockResolvedValueOnce({ items: [item], truncated: false });
    renderPage();

    expect(await screen.findByText(failure.message)).toBeInTheDocument();
    expect(screen.queryByText('Stale cached')).not.toBeInTheDocument();
    expect(screen.queryByText(/no items yet/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(itemsApi.listItems).toHaveBeenCalledTimes(2);
  });

  it('says plainly when the backend capped the list (X-Result-Truncated) and hides it otherwise', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: true });
    renderPage();

    expect(await screen.findByText(TRUNCATION_MESSAGE)).toBeInTheDocument();
    expect(TRUNCATION_MESSAGE).toBe('Showing the first 200 items. Search or choose a location to see the rest.');
    // The count stays honest: it says these are only the first items.
    expect(screen.getByText('First 1 items')).toBeInTheDocument();
    // Counts from a capped list would be wrong, so no summary tiles are shown.
    expect(screen.queryByText('Total items')).not.toBeInTheDocument();
  });

  it('does not show the capped-list notice for a complete list', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
    renderPage();

    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(screen.queryByText(TRUNCATION_MESSAGE)).not.toBeInTheDocument();
    expect(screen.getByText('1 item')).toBeInTheDocument();
  });

  it('searches on the backend (debounced, trimmed) so items beyond the cap are still found', async () => {
    const sugar: Item = { ...item, id: '2', item_code: 'ITM-000250', item_name: 'Sugar' };
    vi.mocked(itemsApi.listItems).mockImplementation(async query =>
      query?.search ? { items: [sugar], truncated: false } : { items: [item], truncated: true },
    );
    renderPage();

    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(itemsApi.listItems).toHaveBeenLastCalledWith({ levels: true });
    await userEvent.type(screen.getByLabelText(/search items/i), '  sug ');
    expect(await screen.findByText('Sugar')).toBeInTheDocument();
    expect(itemsApi.listItems).toHaveBeenLastCalledWith({ search: 'sug', levels: true });
    // Debounced: one request for the whole typed term, not one per keystroke.
    expect(itemsApi.listItems).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Flour')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/search items/i)).toHaveAttribute('maxLength', '100');
  });

  it('shows "No items match your search" when the backend finds nothing', async () => {
    vi.mocked(itemsApi.listItems).mockImplementation(async query =>
      query?.search ? { items: [], truncated: false } : { items: [item], truncated: false },
    );
    renderPage();

    expect(await screen.findByText('Flour')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/search items/i), 'zzz');
    expect(await screen.findByText(/no items match your search/i)).toBeInTheDocument();
  });

  it('shows a real error state instead of silently hiding a non-404 failure', async () => {
    vi.mocked(itemsApi.listItems).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    renderPage();

    expect(await screen.findByText('boom')).toBeInTheDocument();
  });

  it('shows a clear no-access message without Try again when the backend answers 403 (INV-11)', async () => {
    vi.mocked(itemsApi.listItems).mockRejectedValue(
      new ApiError(403, 'FORBIDDEN', 'Item creation/editing requires Owner or Manager'),
    );
    // The client thinks item.view is granted, the server disagrees (e.g. changed a moment ago).
    renderPage(undefined, userWith(['item.view', 'item.create']));

    expect(await screen.findByText(/you don't have permission for this/i)).toBeInTheDocument();
    expect(screen.queryByText(/item creation\/editing requires/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /new item/i })).not.toBeInTheDocument();
  });

  it('shows the no-access state without calling the API when the user lacks item.view', () => {
    renderPage(undefined, fakeUser('STORE_KEEPER', { permissions: [] }));
    expect(screen.getByText("You don't have access to Item Master")).toBeInTheDocument();
    expect(itemsApi.listItems).not.toHaveBeenCalled();
  });

  it('with item.view only: lists items but offers neither New item nor Edit', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
    renderPage(undefined, userWith(['item.view']));

    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /new item/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.getByText('View only')).toBeInTheDocument();
  });

  it('New item follows item.create and Edit follows item.edit, independently', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
    const first = renderPage(undefined, userWith(['item.view', 'item.create']));
    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /new item/i }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument();
    first.unmount();

    renderPage(undefined, userWith(['item.view', 'item.edit']));
    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /new item/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/items/1/edit');
  });

  it('shows the New item action for an Owner', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [], truncated: false });
    renderPage();

    expect(await screen.findByRole('link', { name: /new item/i })).toBeInTheDocument();
  });

  // Success after create/edit is now a toast raised by ItemFormPage (see its tests);
  // the list never shows a pinned banner from router state.
  it('ignores a leftover success message in router state (no pinned banner)', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
    renderPage({ successMessage: 'Item ITM-000001 created.' });

    expect(await screen.findByText('Flour')).toBeInTheDocument();
    expect(screen.queryByText('Item ITM-000001 created.')).not.toBeInTheDocument();
  });

  it('shows a skeleton while loading', () => {
    vi.mocked(itemsApi.listItems).mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.getAllByTestId('skeleton-row').length).toBeGreaterThan(0);
  });

  it('shows the empty state with what to do next and a New item action', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [], truncated: false });
    renderPage();

    expect(await screen.findByText('No items yet')).toBeInTheDocument();
    expect(screen.getByText(/create your first item to get started/i)).toBeInTheDocument();
    // One New item in the page intro, one in the empty state.
    expect(screen.getAllByRole('link', { name: /new item/i })).toHaveLength(2);
  });

  it('shows the error reason, that data is safe, and Try again', async () => {
    vi.mocked(itemsApi.listItems).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'The server did not answer.'));
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('The server did not answer.')).toBeInTheDocument();
    expect(within(alert).getByText(/your data is safe/i)).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('counts summary tiles from a complete list (total, active, inactive, types in use)', async () => {
    const sugar: Item = { ...item, id: '2', item_code: 'ITM-000002', item_name: 'Sugar', active: false };
    const karahi: Item = {
      ...item,
      id: '3',
      item_code: 'ITM-000003',
      item_name: 'Chicken Karahi',
      primary_item_type: 'FINISHED_SELLING_PRODUCT',
    };
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item, sugar, karahi], truncated: false });
    renderPage();

    const summary = await screen.findByLabelText('Item summary');
    const tile = (label: string) => within(summary).getByText(label).parentElement!;
    expect(within(tile('Total items')).getByText('3')).toBeInTheDocument();
    expect(within(tile('Active')).getByText('2')).toBeInTheDocument();
    expect(within(tile('Inactive')).getByText('1')).toBeInTheDocument();
    expect(within(tile('Primary types in use')).getByText('2')).toBeInTheDocument();
    expect(within(tile('Primary types in use')).getByText('raw · finished')).toBeInTheDocument();
  });

  it('shows the base unit as a display label (kg, L) and keeps the stored code on hover', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({
      items: [{ ...item, base_uom: 'LITER' }],
      truncated: false,
    });
    renderPage();

    const cell = await screen.findByText('L');
    expect(cell).toHaveAttribute('title', 'LITER');
  });

  it('"/" focuses the item search, but not while typing in another field', async () => {
    vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
    render(
      <TestAuthProvider>
        <MemoryRouter initialEntries={['/items']}>
          <input aria-label="Other field" />
          <ItemListPage />
        </MemoryRouter>
      </TestAuthProvider>,
    );
    await screen.findByText('Flour');
    const searchBox = screen.getByLabelText(/search items/i);

    const other = screen.getByLabelText('Other field');
    await userEvent.click(other);
    await userEvent.keyboard('/');
    expect(other).toHaveFocus();
    expect(other).toHaveValue('/');

    other.blur();
    await userEvent.keyboard('/');
    expect(searchBox).toHaveFocus();
    expect(searchBox).toHaveValue('');
  });

  describe('on a desktop (table settings enabled)', () => {
    it('locks the required Item and Actions columns in the Columns menu; others can be hidden', async () => {
      stubMatchMedia({ hover: true, wide: true });
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
      renderPage();
      await screen.findByText('Flour');

      await userEvent.click(screen.getByRole('button', { name: /^Columns/ }));
      for (const name of ['Item', 'Actions']) {
        const box = screen.getByRole('checkbox', { name: `${name} (required, cannot be hidden)` });
        expect(box).toBeChecked();
        expect(box).toBeDisabled();
      }
      const stock = screen.getByRole('checkbox', { name: /^Store stock/ });
      expect(stock).toBeEnabled();
      await userEvent.click(stock);
      expect(screen.queryByRole('columnheader', { name: 'Store stock' })).not.toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Item' })).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Actions' })).toBeInTheDocument();
    });

    it('hides Brand by default (not in Figma); it can be shown from the Columns menu', async () => {
      stubMatchMedia({ hover: true, wide: true });
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
      renderPage();
      await screen.findByText('Flour');
      expect(screen.queryByRole('columnheader', { name: 'Brand' })).not.toBeInTheDocument();
      expect(screen.queryByText('Generic / No Brand')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Columns/ })).toHaveTextContent('9 hidden'); // Brand, Kitchen approval and the seven that start in the Columns menu (PKQ-314)

      await userEvent.click(screen.getByRole('button', { name: /^Columns/ }));
      await userEvent.click(screen.getByRole('checkbox', { name: /^Brand/ }));
      expect(screen.getByRole('columnheader', { name: 'Brand' })).toBeInTheDocument();
      expect(screen.getByText('Generic / No Brand')).toBeInTheDocument();
    });

    it('puts the item code under the name (comfortable) and on the same line (compact)', async () => {
      stubMatchMedia({ hover: true, wide: true });
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item], truncated: false });
      renderPage();
      const code = await screen.findByText('ITM-000001');
      expect(code.parentElement!.className).toContain('flex-col');

      await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
      expect(screen.getByText('ITM-000001').parentElement!.className).not.toContain('flex-col');
    });
  });

  describe('Show inactive, footer and tile notes (UI-REFRESH-001-FIGMA-ALIGN, Figma 132:13622)', () => {
    const sugar: Item = { ...item, id: '2', item_code: 'ITM-000002', item_name: 'Sugar', active: false };
    const oil: Item = {
      ...item,
      id: '3',
      item_code: 'ITM-000003',
      item_name: 'Cooking Oil',
      primary_item_type: 'DIRECT_PURCHASE_SALE',
      base_uom: 'LITER',
    };
    const karahi: Item = {
      ...item,
      id: '4',
      item_code: 'ITM-000004',
      item_name: 'Chicken Karahi',
      primary_item_type: 'FINISHED_SELLING_PRODUCT',
    };
    const FOOTER_TAIL = ' · sorted by name · base unit is set once and used for every stock quantity';

    it('"Show inactive" starts unticked; ticking it shows inactive items without a new request', async () => {
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item, sugar, oil], truncated: false });
      renderPage();
      await screen.findByText('Flour');

      const box = screen.getByRole('checkbox', { name: 'Show inactive' });
      expect(box).not.toBeChecked();
      const table = screen.getByRole('table', { name: 'Items' });
      expect(within(table).queryByText('Sugar')).not.toBeInTheDocument();
      expect(screen.getByText('2 items')).toBeInTheDocument();
      expect(screen.getByText(`Showing 2 of 3${FOOTER_TAIL}`)).toBeInTheDocument();

      await userEvent.click(box);
      expect(box).toBeChecked();
      expect(within(table).getByText('Sugar')).toBeInTheDocument();
      expect(within(table).getByText('Inactive')).toBeInTheDocument();
      expect(screen.getByText('3 items')).toBeInTheDocument();
      expect(screen.getByText(`Showing 3 of 3${FOOTER_TAIL}`)).toBeInTheDocument();
      expect(itemsApi.listItems).toHaveBeenCalledTimes(1);
    });

    it('tiles keep counting every item while inactive ones are hidden; notes match Figma', async () => {
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item, sugar, oil, karahi], truncated: false });
      renderPage();

      const summary = await screen.findByLabelText('Item summary');
      const tile = (label: string) => within(summary).getByText(label).parentElement!;
      expect(within(tile('Total items')).getByText('4')).toBeInTheDocument();
      expect(within(tile('Total items')).getByText('in this branch')).toBeInTheDocument();
      expect(within(tile('Active')).getByText('3')).toBeInTheDocument();
      expect(within(tile('Active')).getByText('can be bought and moved')).toBeInTheDocument();
      expect(within(tile('Inactive')).getByText('1')).toBeInTheDocument();
      expect(within(tile('Inactive')).getByText('hidden from pickers')).toBeInTheDocument();
      expect(within(tile('Primary types in use')).getByText('3')).toBeInTheDocument();
      expect(within(tile('Primary types in use')).getByText('raw · direct · finished')).toBeInTheDocument();
    });

    it('when every loaded item is inactive, the empty state points to "Show inactive"', async () => {
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [sugar], truncated: false });
      renderPage();
      expect(await screen.findByText('No active items')).toBeInTheDocument();
      expect(screen.getByText('Tick “Show inactive” to see the inactive items.')).toBeInTheDocument();
      expect(screen.getByText(`Showing 0 of 1${FOOTER_TAIL}`)).toBeInTheDocument();

      await userEvent.click(screen.getByRole('checkbox', { name: 'Show inactive' }));
      expect(within(screen.getByRole('table', { name: 'Items' })).getByText('Sugar')).toBeInTheDocument();
    });

    it('a capped list says "of the first N" in the count and footer', async () => {
      vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [item, sugar], truncated: true });
      renderPage();
      await screen.findByText('Flour');
      expect(screen.getByText('1 of the first 2 items')).toBeInTheDocument();
      expect(screen.getByText(`Showing 1 of the first 2${FOOTER_TAIL}`)).toBeInTheDocument();
    });
  });
});
