import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import * as purchasingApi from '../../../purchasing/api';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import { BRANDS, GHEE, ITEMS, PACKS, RICE, UOMS } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { NewPurchaseDemandDialog, storeLocations } from '../NewPurchaseDemandDialog';
import { progressText, PurchaseDemandsPage, TAB_STATUS } from '../PurchaseDemandsPage';
import { demand, summary } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../purchasing/api');
vi.mock('../../../catalog-settings/uom/api');

/* Mahir 4.3 F-1 / F-2 (contract 5.1, D-1, D-2, D-7; PKQ-140). */

const KEEPER = ['purchase.demand.view', 'purchase.demand.create', 'item.view', 'location.view'];
const KEEPER_WITH_STOCK = [...KEEPER, 'stock.view', 'pack_variant.view', 'brand.view', 'uom.view'];

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(itemsApi.listItems).mockImplementation(async query => {
    const term = (query?.search ?? '').toLowerCase();
    return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
  });
  vi.mocked(purchasingApi.listPackVariants).mockResolvedValue(PACKS as never);
  vi.mocked(purchasingApi.listBrands).mockResolvedValue(BRANDS as never);
  vi.mocked(uomApi.listUoms).mockResolvedValue(UOMS);
  vi.mocked(api.createPurchaseDemand).mockResolvedValue(demand());
  vi.mocked(api.getPurchaseDemandItemLevels).mockResolvedValue([]);
});

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

async function addItem(dialog: HTMLElement, search: string, name: string) {
  await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), search);
  await userEvent.click(await within(dialog).findByRole('option', { name: new RegExp(name) }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add item' }));
}

function renderForm(permissions: string[], onCreated = vi.fn()) {
  renderWithAuth(<NewPurchaseDemandDialog onCreated={onCreated} onClose={vi.fn()} />, { permissions });
  return { dialog: screen.getByRole('dialog'), onCreated };
}

describe('storeLocations', () => {
  it('keeps active stores and freezers under a store only', () => {
    expect(storeLocations(LOCATIONS).map(location => location.name)).toEqual(['Main Store', 'Freezer 1', 'Freezer 2']);
  });
});

describe('New purchase demand form (F-2)', () => {
  it('shows stock, reorder level and suggested of the item (item-levels), no price, and saves with one Idempotency-Key', async () => {
    vi.mocked(api.getPurchaseDemandItemLevels).mockResolvedValue([
      { item_id: RICE.id, base_uom: 'kg', store_stock: '40.000000', reorder_qty: '100.000000', suggested_qty: '160.000000' },
    ]);
    const { dialog, onCreated } = renderForm(KEEPER_WITH_STOCK);
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Store/ })).toBeEnabled());
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /Store/ }), 'loc-main');
    await addItem(dialog, 'ric', 'Basmati Rice');

    const levels = await within(dialog).findByTestId('levels-item-rice');
    await waitFor(() => expect(levels).toHaveTextContent('Stock abhi 40 kg'));
    expect(levels).toHaveTextContent('Reorder level 100 kg');
    expect(levels).toHaveTextContent('Suggested 160 kg');
    expect(api.getPurchaseDemandItemLevels).toHaveBeenCalledWith(['item-rice']);
    expect(itemsApi.getItem).not.toHaveBeenCalled();

    const line = within(dialog).getByRole('group', { name: /Basmati Rice/ });
    await waitFor(() => expect(within(line).getByRole('combobox', { name: /Brand \/ pack/ })).toBeEnabled());
    await userEvent.selectOptions(within(line).getByRole('combobox', { name: /Brand \/ pack/ }), 'pack-rice-bag');
    await userEvent.type(within(line).getByRole('textbox', { name: /Qty/ }), '3');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    const [body, key] = vi.mocked(api.createPurchaseDemand).mock.calls[0]!;
    expect(body).toEqual({ location_id: 'loc-main', lines: [{ item_id: 'item-rice', pack_variant_id: 'pack-rice-bag', quantity: '3' }] });
    expect(key).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  });

  it('Store Keeper without stock.view (PKQ-146): sees the levels of the items on the form; without pack_variant.view, base unit only', async () => {
    vi.mocked(api.getPurchaseDemandItemLevels).mockResolvedValue([
      { item_id: GHEE.id, base_uom: 'kg', store_stock: '4.000000', reorder_qty: null, suggested_qty: '12.000000' },
    ]);
    const { dialog } = renderForm(KEEPER);
    await addItem(dialog, 'gh', 'Ghee');
    const levels = await within(dialog).findByTestId(`levels-${GHEE.id}`);
    await waitFor(() => expect(levels).toHaveTextContent('Stock abhi 4 kg'));
    expect(levels).toHaveTextContent('Reorder level —');
    expect(levels).toHaveTextContent('Suggested 12 kg');
    expect(api.getPurchaseDemandItemLevels).toHaveBeenCalledWith([GHEE.id]);
    expect(itemsApi.getItem).not.toHaveBeenCalled();
    expect(purchasingApi.listPackVariants).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/needs the “List pack variants” permission/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Qty (kg)' })).toBeInTheDocument();
  });

  it('says so when the stock figures cannot be loaded', async () => {
    vi.mocked(api.getPurchaseDemandItemLevels).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    const { dialog } = renderForm(KEEPER);
    await addItem(dialog, 'gh', 'Ghee');
    expect(await within(dialog).findByText('Stock figures could not be loaded.')).toBeInTheDocument();
  });

  it('without stock.view or purchase.demand.create: no stock figures and nothing extra is read', async () => {
    const { dialog } = renderForm(['purchase.demand.view', 'item.view', 'location.view']);
    await addItem(dialog, 'gh', 'Ghee');
    expect(within(dialog).queryByTestId(`levels-${GHEE.id}`)).not.toBeInTheDocument();
    expect(api.getPurchaseDemandItemLevels).not.toHaveBeenCalled();
  });

  it('checks store, quantity and duplicate items before sending', async () => {
    const { dialog } = renderForm(KEEPER);
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Store/ })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    expect(within(dialog).getByText('Add at least one item.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose the store this demand is for.')).toBeInTheDocument();
    await addItem(dialog, 'gh', 'Ghee');
    await addItem(dialog, 'gh', 'Ghee');
    expect(within(dialog).getByText(/Ghee is already on line 1/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    expect(within(dialog).getByText('Enter the quantity needed.')).toBeInTheDocument();
    expect(api.createPurchaseDemand).not.toHaveBeenCalled();
  });

  it('shows a server refusal on its line', async () => {
    vi.mocked(api.createPurchaseDemand).mockRejectedValue(
      new ApiError(400, 'INVALID_DEMAND', 'An inactive item cannot be put on a demand', undefined, {
        error: 'INVALID_DEMAND',
        reason: 'ITEM_INACTIVE',
        line_index: 0,
        item_id: GHEE.id,
      }),
    );
    const { dialog } = renderForm(KEEPER);
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Store/ })).toBeEnabled());
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /Store/ }), 'loc-main');
    await addItem(dialog, 'gh', 'Ghee');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Qty (kg)' }), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    const line = within(dialog).getByRole('group', { name: /Ghee/ });
    expect(await within(line).findByText(/\(400 · INVALID_DEMAND\)/)).toBeInTheDocument();
  });
});

describe('New purchase demand form: idempotency conflict', () => {
  it('explains a reused Idempotency-Key (409 IDEMPOTENCY_CONFLICT)', async () => {
    vi.mocked(api.createPurchaseDemand).mockRejectedValue(
      new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different demand'),
    );
    const { dialog } = renderForm(KEEPER);
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Store/ })).toBeEnabled());
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /Store/ }), 'loc-main');
    await addItem(dialog, 'gh', 'Ghee');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Qty (kg)' }), '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    expect(await within(dialog).findByText(/already saved a demand with other details/)).toBeInTheDocument();
  });
});

describe('Purchase demands list (F-1)', () => {
  const ROWS = [
    summary('31'),
    summary('30', { status: 'PARTLY_ORDERED', ordered_lines: 3, rejected_lines: 1, open_lines: 1, po_numbers: ['PO-000125', 'PO-000126'] }),
  ];

  it('is absent without purchase.demand.view and reads nothing', () => {
    renderWithAuth(<PurchaseDemandsPage />, { permissions: ['item.view'] });
    expect(screen.getByText("You don't have access to Purchase demands")).toBeInTheDocument();
    expect(api.listPurchaseDemandPage).not.toHaveBeenCalled();
  });

  it('lists demands with status, progress and POs; tabs filter on the server; counts from the header', async () => {
    vi.mocked(api.listPurchaseDemandPage).mockResolvedValue({ rows: ROWS, nextCursor: null, counts: { open: 4, partly_ordered: 2 } });
    renderWithAuth(<PurchaseDemandsPage />, { permissions: KEEPER });
    const table = await screen.findByRole('table', { name: 'Purchase demands' });
    const rows = within(table).getAllByRole('row');
    expect(rows[2]).toHaveTextContent('DM-000030');
    expect(rows[2]).toHaveTextContent('Partly ordered');
    expect(rows[2]).toHaveTextContent('3 in PO · 1 rejected · 1 open');
    expect(rows[2]).toHaveTextContent('PO-000125, PO-000126');
    expect(screen.getByRole('tab', { name: /Open/ })).toHaveTextContent('4');
    expect(screen.getByRole('button', { name: 'New demand' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /Rejected \/ Closed/ }));
    await waitFor(() => expect(api.listPurchaseDemandPage).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'REJECTED,CLOSED' })));
  });

  it('shows the empty and error states; no New demand without purchase.demand.create', async () => {
    vi.mocked(api.listPurchaseDemandPage).mockResolvedValueOnce({ rows: [], nextCursor: null, counts: null });
    const view = renderWithAuth(<PurchaseDemandsPage />, { permissions: ['purchase.demand.view', 'item.view', 'location.view'] });
    expect(await screen.findByText('No purchase demands yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New demand' })).not.toBeInTheDocument();
    view.unmount();

    vi.mocked(api.listPurchaseDemandPage).mockRejectedValue(new ApiError(500, 'INTERNAL', 'Database unavailable'));
    renderWithAuth(<PurchaseDemandsPage />, { permissions: KEEPER });
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
  });

  it('helpers: tab filters and progress text', () => {
    expect(TAB_STATUS.all).toBeUndefined();
    expect(TAB_STATUS.partly).toBe('PARTLY_ORDERED');
    expect(progressText({ ordered_lines: 0, rejected_lines: 0, open_lines: 0 })).toBe('—');
  });
});
