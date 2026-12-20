import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { describeEntry, indexMenu, priceGroupFor, priceMenu, repricedLines, sizePrice, snapshotPrices, type CartItemEntry } from '../order/cart';
import { PosPriceGroupsPage, groupCellProblem, groupCellValue, sameGroupCell } from '../setup/PriceGroupsPage';
import { posTabsFor } from '../setup/shared';
import type { PriceGroup, PriceGroupGrid, SellingMenu } from '../types';
import { ALL_POS } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';
import { counterRoutes, createdOrder, json, menuHolder, POS2_MENU } from './pos2-fixtures';
import { stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { PosPage } from '../order/PosPage';

/**
 * Mahir 3.6b (docs/engineering/mahir-3.6b-price-groups-contract.md S-1 – S-4, 6): the one frontend pricing rule
 * (group price for the order type, empty = normal price, the "Delivery price" mark, the cart notice count) and the
 * Price groups page (gating, groups list, grid with one column per group, one save with expected prices, 409).
 */

/** POS2_MENU with a Delivery group: the pizza's b1 at 1,300 for DELIVERY, nothing for its other sizes. */
const GROUPED: SellingMenu = {
  ...POS2_MENU,
  price_groups: [{ id: 'g1', name: 'Delivery', name_ur: null, order_types: ['DELIVERY', 'MARKET_DELIVERY'] }],
  categories: POS2_MENU.categories.map(category => ({
    ...category,
    items: category.items.map(item =>
      item.id === 'a1' ? { ...item, sizes: item.sizes.map(size => (size.id === 'b1' ? { ...size, group_prices: { DELIVERY: '1300.00', MARKET_DELIVERY: '1300.00' } } : size)) } : item,
    ),
  })),
};
const pizzaSize = (menu: SellingMenu, sizeId: string) =>
  menu.categories.flatMap(category => category.items).find(item => item.id === 'a1')!.sizes.find(size => size.id === sizeId)!;

describe('selling price groups — the one cart rule (S-2 – S-4)', () => {
  it('sizePrice: the group price for the order type, else the normal price (empty = normal)', () => {
    const b1 = pizzaSize(GROUPED, 'b1');
    const b2 = pizzaSize(GROUPED, 'b2');
    expect(sizePrice(b1, 'DELIVERY')).toBe('1300.00');
    expect(sizePrice(b1, 'TAKEAWAY')).toBe(b1.price);
    expect(sizePrice(b2, 'DELIVERY')).toBe(b2.price);
    expect(priceGroupFor(GROUPED, 'MARKET_DELIVERY')?.name).toBe('Delivery');
    expect(priceGroupFor(GROUPED, 'DINE_IN')).toBeNull();
  });

  it('priceMenu: group-priced sizes carry the price and the group name; no group for the type -> the same menu', () => {
    expect(priceMenu(GROUPED, 'TAKEAWAY')).toBe(GROUPED);
    expect(priceMenu(POS2_MENU, 'DELIVERY')).toBe(POS2_MENU);
    const delivery = priceMenu(GROUPED, 'DELIVERY');
    expect(pizzaSize(delivery, 'b1')).toMatchObject({ price: '1300.00', priced_by: 'Delivery' });
    expect(pizzaSize(delivery, 'b2').priced_by).toBeUndefined();
    expect(pizzaSize(delivery, 'b2').price).toBe(pizzaSize(GROUPED, 'b2').price);
  });

  it('describeEntry marks the line priced by a group; repricedLines counts lines whose total changes', () => {
    const takeaway = indexMenu(priceMenu(GROUPED, 'TAKEAWAY'));
    const delivery = indexMenu(priceMenu(GROUPED, 'DELIVERY'));
    const base = { key: 'x1', kind: 'ITEM' as const, itemId: 'a1', sizeId: 'b1', addonIds: [], instruction: '', quantity: 1 };
    const pizza: CartItemEntry = { ...base, seen: snapshotPrices(base, takeaway) };
    const otherBase = { ...base, key: 'x2', sizeId: 'b2' };
    const other: CartItemEntry = { ...otherBase, seen: snapshotPrices(otherBase, takeaway) };
    expect(describeEntry(pizza, takeaway).pricedBy).toBeNull();
    const view = describeEntry(pizza, delivery);
    expect(view.pricedBy).toBe('Delivery');
    expect(view.total).toBe('1300.00');
    expect(view.priceNote).not.toBeNull();
    expect(repricedLines([pizza, other], takeaway, delivery)).toBe(1);
    expect(repricedLines([pizza, other], takeaway, takeaway)).toBe(0);
  });
});

const GROUP: PriceGroup = {
  id: 'g1', name: 'Delivery', name_ur: null, order_types: ['DELIVERY'], active: true, sort_order: 0, price_count: 1,
  created_at: '2026-12-19T10:00:00Z', updated_at: '2026-12-19T10:00:00Z',
};
const GRID: PriceGroupGrid = {
  groups: [GROUP],
  truncated: false,
  addon_groups: [],
  rows: [{
    id: 'i1', kind: 'ITEM', code: 'CTP', name: 'Pizza', name_ur: null, category_id: 'c1', category_name: 'Pizza', department_id: 'd1', department_name: 'Pizza', active: true,
    sizes: [
      { id: 's1', name: 'S', name_ur: null, price: '650.00', active: true, group_prices: { g1: '700.00' } },
      { id: 's2', name: 'M', name_ur: null, price: '1200.00', active: true, group_prices: {} },
    ],
  }],
};

function stub(routes = {}) {
  return stubPosApi({
    'GET /api/pos/menu/price-groups/grid': () => posJson(GRID),
    'PUT /api/pos/menu/price-groups/prices': () =>
      posJson({ menu_version: '71', changed: [{ group_id: 'g1', size_id: 's1', old_price: '700.00', new_price: null }], unchanged: [] }, { menuVersion: '71' }),
    'POST /api/pos/menu/price-groups': () => posJson({ ...GROUP, id: 'g2', name: 'Foodpanda', order_types: ['MARKET_DELIVERY'], price_count: 0 }, { status: 201, menuVersion: '71' }),
    ...routes,
  });
}
const render = (permissions: string[] = [...ALL_POS], role: 'OWNER' | 'MANAGER' = 'OWNER') =>
  renderWithAuth(<PosPriceGroupsPage />, { route: '/pos-setup/price-groups', permissions, role });

describe('Price groups page (Mahir 3.6b)', () => {
  beforeEach(() => {
    fake.version = '70';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('cell helpers: empty = normal price (null), money in two decimals, bad money refused', () => {
    expect(groupCellValue('  ')).toBeNull();
    expect(groupCellValue('700')).toBe('700.00');
    expect(groupCellProblem('')).toBeNull();
    expect(groupCellProblem('abc')).not.toBeNull();
    expect(sameGroupCell('', null)).toBe(true);
    expect(sameGroupCell('700', '700.00')).toBe(true);
    expect(sameGroupCell('', '700.00')).toBe(false);
  });

  it('gating: the tab shows with menu.view; without menu.price the grid is read only and there is no Add', async () => {
    const tabs = (permissions: string[]) => posTabsFor({ permissions } as never).map(tab => tab.label);
    expect(tabs(['menu.view'])).toContain('Price groups');
    expect(tabs(['pos.setup'])).not.toContain('Price groups');
    stub();
    render(['menu.view']);
    const row = await screen.findByTestId('group-row-s1');
    expect(within(row).getByLabelText('Pizza S Delivery price')).toHaveTextContent('700');
    expect(within(screen.getByTestId('group-row-s2')).getByLabelText('Pizza M Delivery price')).toHaveTextContent('—');
    expect(screen.queryByRole('textbox', { name: 'Pizza S Delivery price' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add price group' })).not.toBeInTheDocument();
    expect(screen.getByTestId('price-group-g1')).toHaveTextContent('Delivery');
  });

  it('gating (PKQ-109, "sirf Owner"): a Manager holding menu.price sees the grid read only, with no Add and no Edit', async () => {
    stub();
    render([...ALL_POS], 'MANAGER');
    const row = await screen.findByTestId('group-row-s1');
    expect(within(row).getByLabelText('Pizza S Delivery price')).toHaveTextContent('700');
    expect(screen.queryByRole('textbox', { name: 'Pizza S Delivery price' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add price group' })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('price-group-g1')).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save sab' })).not.toBeInTheDocument();
  });

  it('no group yet: says every type sells at the normal price', async () => {
    stub({ 'GET /api/pos/menu/price-groups/grid': () => posJson({ groups: [], rows: GRID.rows, truncated: false, addon_groups: [] }) });
    render();
    expect(await screen.findByText('No price groups yet')).toBeInTheDocument();
  });

  it('edits are marked; Save sab sends ONE request with the shown value as expected_price (empty = null)', async () => {
    const api = stub();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('group-row-s1');
    await user.clear(screen.getByLabelText('Pizza S Delivery price'));
    await user.type(screen.getByLabelText('Pizza M Delivery price'), '1250');
    expect(screen.getByTestId('price-groups-footer')).toHaveTextContent('2 tabdeeliyan');
    await user.click(screen.getByRole('button', { name: 'Save sab' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/price-groups/prices')).toHaveLength(1));
    const body = api.calls('PUT', '/api/pos/menu/price-groups/prices')[0]!.body as { changes: unknown[] };
    expect(body.changes).toEqual(expect.arrayContaining([
      { group_id: 'g1', size_id: 's1', price: null, expected_price: '700.00' },
      { group_id: 'g1', size_id: 's2', price: '1250.00', expected_price: null },
    ]));
    await waitFor(() => expect(screen.queryByTestId('price-groups-footer')).not.toBeInTheDocument());
  });

  it('409 PRICE_CHANGED: nothing saved, the grid is read again, the cell is marked, other edits stay', async () => {
    const api = stub({
      'PUT /api/pos/menu/price-groups/prices': () => posError(409, 'PRICE_CHANGED', { targets: [{ group_id: 'g1', size_id: 's1', current_price: '720.00' }] }),
    });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('group-row-s1');
    await user.clear(screen.getByLabelText('Pizza S Delivery price'));
    await user.type(screen.getByLabelText('Pizza S Delivery price'), '710');
    await user.type(screen.getByLabelText('Pizza M Delivery price'), '1250');
    await user.click(screen.getByRole('button', { name: 'Save sab' }));
    expect(await screen.findByText(/Nothing was saved/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/price-groups/grid').length).toBeGreaterThan(1));
    expect(screen.getByText('Changed by someone else')).toBeInTheDocument();
    expect(screen.getByLabelText('Pizza M Delivery price')).toHaveValue('1250');
    expect(screen.getByTestId('price-groups-footer')).toHaveTextContent('1 tabdeeli');
  });

  it('Add price group sends name, Urdu name, ticked order types and on / off', async () => {
    const api = stub();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('group-row-s1');
    await user.click(screen.getByRole('button', { name: 'Add price group' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Foodpanda');
    await user.click(within(dialog).getByLabelText('Market Delivery'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/price-groups')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/menu/price-groups')[0]!.body).toEqual({ name: 'Foodpanda', name_ur: null, order_types: ['MARKET_DELIVERY'], active: true });
  });

  it('an order type already in another group: the server refusal is shown in the dialog', async () => {
    stub({ 'POST /api/pos/menu/price-groups': () => posError(409, 'PRICE_GROUP_TYPE_TAKEN', { order_types: ['DELIVERY'], group: { id: 'g1', name: 'Delivery' } }) });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('group-row-s1');
    await user.click(screen.getByRole('button', { name: 'Add price group' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Name/), 'Delivery 2');
    await user.click(within(dialog).getByLabelText('Delivery'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/only one price group that is on/)).toBeInTheDocument();
  });
});

describe('Counter sells at the group price (S-2 – S-4)', () => {
  /** Pepsi (a2 / b3, normal 120) at 150 for Delivery. */
  const PEPSI_GROUPED: SellingMenu = {
    ...POS2_MENU,
    menu_version: '90',
    price_groups: [{ id: 'g1', name: 'Delivery', name_ur: null, order_types: ['DELIVERY'] }],
    categories: POS2_MENU.categories.map(category => ({
      ...category,
      items: category.items.map(item => (item.id === 'a2' ? { ...item, sizes: item.sizes.map(size => ({ ...size, group_prices: { DELIVERY: '150.00' } })) } : item)),
    })),
  };
  beforeEach(() => {
    localStorage.setItem('pos.counter_id', 'k1');
    menuHolder.menu = PEPSI_GROUPED;
  });
  afterEach(() => {
    menuHolder.menu = POS2_MENU;
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('a line moves to the Delivery price with the mark and the cart notice; back to Takeaway = normal price', async () => {
    stubApi(counterRoutes());
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    await user.click(screen.getByTestId('tile-a2'));
    const cart = screen.getByRole('complementary', { name: 'Cart' });
    const type = within(cart).getByRole('combobox', { name: 'Order type' });
    await user.selectOptions(type, 'TAKEAWAY');
    expect(within(cart).queryByTestId('group-price-mark')).not.toBeInTheDocument();
    await user.selectOptions(type, 'DELIVERY');
    expect(await within(cart).findByTestId('group-price-mark')).toHaveTextContent('Delivery price');
    expect(within(cart).getByText(/Qeemat badli: 1 line ab Delivery price par/)).toBeInTheDocument();
    expect(cart).toHaveTextContent('150');
    await user.selectOptions(type, 'TAKEAWAY');
    await waitFor(() => expect(within(cart).queryByTestId('group-price-mark')).not.toBeInTheDocument());
  });

  it('S-3: "Add items" on a Takeaway order is priced by the order\'s own type, even while the cart was set to Delivery', async () => {
    const api = stubApi(counterRoutes({
      'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, order_type: 'TAKEAWAY', live_version: '10' })),
      'POST /api/pos/orders/o1/lines': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, last_batch_no: 2, live_version: '60' }), 201),
    }));
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    // The new-order cart is on Delivery (Pepsi would be 150 there).
    await user.selectOptions(within(screen.getByRole('complementary', { name: 'Cart' })).getByRole('combobox', { name: 'Order type' }), 'DELIVERY');
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    expect(screen.getByRole('status')).toHaveTextContent('Adding to Token 21 · #1041');
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    await user.click(screen.getByTestId('tile-a2'));
    const cart = screen.getByRole('complementary', { name: 'Cart' });
    expect(within(cart).queryByTestId('group-price-mark')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send added items' }));
    await screen.findByText('Added to Token 21 · #1041');
    expect(api.calls('POST', '/api/pos/orders/o1/lines')[0]!.body).toMatchObject({
      expected_batch_total: '120.00', lines: [{ kind: 'ITEM', size_id: 'b3', quantity: 1, expected_line_total: '120.00' }],
    });
  });
});

describe('Mahir 3.6c (PKQ-135): add-on prices in price groups', () => {
  /** POS2_MENU with a Delivery group pricing only the add-on "Extra cheese" (f2, normal 150) at 180. */
  const ADDON_GROUPED: SellingMenu = {
    ...POS2_MENU,
    menu_version: '91',
    price_groups: [{ id: 'g1', name: 'Delivery', name_ur: null, order_types: ['DELIVERY'] }],
    addon_groups: POS2_MENU.addon_groups.map(group => ({
      ...group,
      addons: group.addons.map(addon => (addon.id === 'f2' ? { ...addon, group_prices: { DELIVERY: '180.00' } } : addon)),
    })),
  };
  const cheese = (menu: SellingMenu) => menu.addon_groups.flatMap(group => group.addons).find(addon => addon.id === 'f2')!;

  it('priceMenu prices add-ons by the order type and marks them only when different; the cart line total and mark follow', () => {
    expect(priceMenu(ADDON_GROUPED, 'TAKEAWAY')).toBe(ADDON_GROUPED);
    const delivery = priceMenu(ADDON_GROUPED, 'DELIVERY');
    expect(cheese(delivery)).toMatchObject({ price: '180.00', priced_by: 'Delivery' });
    expect(sizePrice(cheese(ADDON_GROUPED), 'TAKEAWAY')).toBe('150.00');
    const takeawayIndex = indexMenu(ADDON_GROUPED);
    const deliveryIndex = indexMenu(delivery);
    const base = { key: 'x1', kind: 'ITEM' as const, itemId: 'a1', sizeId: 'b1', addonIds: ['f2'], instruction: '', quantity: 1 };
    const line: CartItemEntry = { ...base, seen: snapshotPrices(base, takeawayIndex) };
    expect([describeEntry(line, takeawayIndex).total, describeEntry(line, takeawayIndex).pricedBy]).toEqual(['1350.00', null]);
    expect([describeEntry(line, deliveryIndex).total, describeEntry(line, deliveryIndex).pricedBy]).toEqual(['1380.00', 'Delivery']);
    expect(repricedLines([line], takeawayIndex, deliveryIndex)).toBe(1);
  });

  const ADDON_GRID: PriceGroupGrid = {
    ...GRID,
    addon_groups: [{ id: 'f1', name: 'Extras', name_ur: null, active: true, addons: [
      { id: 'f2', name: 'Extra cheese', name_ur: null, price: '150.00', active: true, group_prices: { g1: '180.00' } },
      { id: 'f3', name: 'Olives', name_ur: null, price: '80.00', active: true, group_prices: {} },
    ] }],
  };

  it('the grid has an Add-ons section (normal price, one column per group); Save sab sends add-on changes with addon_id', async () => {
    const api = stub({ 'GET /api/pos/menu/price-groups/grid': () => posJson(ADDON_GRID) });
    const user = userEvent.setup();
    render();
    const section = await screen.findByRole('region', { name: 'Add-on prices' });
    expect(within(section).getByTestId('group-addon-row-f2')).toHaveTextContent('150');
    expect(within(section).getByLabelText('Extras Extra cheese Delivery price')).toHaveValue('180.00');
    await user.clear(within(section).getByLabelText('Extras Extra cheese Delivery price'));
    await user.type(within(section).getByLabelText('Extras Extra cheese Delivery price'), '190');
    await user.type(within(section).getByLabelText('Extras Olives Delivery price'), '100');
    await user.type(screen.getByLabelText('Pizza M Delivery price'), '1250');
    expect(screen.getByTestId('price-groups-footer')).toHaveTextContent('3 tabdeeliyan');
    await user.click(screen.getByRole('button', { name: 'Save sab' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/price-groups/prices')).toHaveLength(1));
    const body = api.calls('PUT', '/api/pos/menu/price-groups/prices')[0]!.body as { changes: unknown[] };
    expect(body.changes).toHaveLength(3);
    expect(body.changes).toEqual(expect.arrayContaining([
      { group_id: 'g1', addon_id: 'f2', price: '190.00', expected_price: '180.00' },
      { group_id: 'g1', addon_id: 'f3', price: '100.00', expected_price: null },
      { group_id: 'g1', size_id: 's2', price: '1250.00', expected_price: null },
    ]));
  });

  it('a Manager sees the add-on prices read only', async () => {
    stub({ 'GET /api/pos/menu/price-groups/grid': () => posJson(ADDON_GRID) });
    render([...ALL_POS], 'MANAGER');
    const section = await screen.findByRole('region', { name: 'Add-on prices' });
    expect(within(section).getByLabelText('Extras Extra cheese Delivery price')).toHaveTextContent('180');
    expect(within(section).getByLabelText('Extras Olives Delivery price')).toHaveTextContent('—');
    expect(within(section).queryByRole('textbox')).not.toBeInTheDocument();
  });

  describe('Counter', () => {
    beforeEach(() => {
      localStorage.setItem('pos.counter_id', 'k1');
      menuHolder.menu = ADDON_GROUPED;
    });
    afterEach(() => {
      menuHolder.menu = POS2_MENU;
      vi.unstubAllGlobals();
      localStorage.clear();
      sessionStorage.clear();
    });

    it('a Delivery cart shows the add-on at its group price with the mark; Takeaway at the normal price', async () => {
      stubApi(counterRoutes());
      const user = userEvent.setup();
      renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
      await screen.findByTestId('tile-a1');
      const cart = screen.getByRole('complementary', { name: 'Cart' });
      const type = within(cart).getByRole('combobox', { name: 'Order type' });
      await user.selectOptions(type, 'DELIVERY');
      await user.click(screen.getByTestId('tile-a1'));
      await user.click(await screen.findByRole('button', { name: 'Medium 1,200' }));
      const addon = screen.getByRole('button', { name: 'Extra cheese + 180' });
      expect(within(addon).getByTestId('group-price-mark')).toHaveTextContent('Delivery price');
      await user.click(addon);
      await user.click(screen.getByRole('button', { name: 'Add' }));
      expect(await within(cart).findByTestId('group-price-mark')).toHaveTextContent('Delivery price');
      expect(cart).toHaveTextContent('1,380');
      await user.selectOptions(type, 'TAKEAWAY');
      await waitFor(() => expect(within(cart).queryByTestId('group-price-mark')).not.toBeInTheDocument());
      expect(cart).toHaveTextContent('1,350');
    });
  });
});
