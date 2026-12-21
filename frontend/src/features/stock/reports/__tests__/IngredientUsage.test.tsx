import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as itemsApi from '../../../items/api';
import * as posApi from '../../../pos/api';
import * as stockApi from '../../api';
import { LOCATIONS, LOWER } from '../../__tests__/fixtures';
import * as reportsApi from '../api';
import { dishLabel, IngredientUsagePage } from '../IngredientUsagePage';
import { formatSignedMoney } from '../shared';
import { StockReportsPage } from '../StockReportsPage';
import type { IngredientUsageReport, WhereUsedReport } from '../types';
import { WhereUsedPage } from '../WhereUsedPage';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../pos/api');
vi.mock('../../../catalog-settings/categories/api');

/* Mahir 6.4 (docs/engineering/mahir-6.4-ingredient-usage-contract.md 3, 7): Ingredient usage and Recipe mein kahan. */

const NOW = new Date('2026-12-20T19:30:00.000Z'); // 21 December, 00:30 in Karachi
const VIEW = ['stock.view', 'item.cost.view', 'item.view', 'location.view'] as const;

const USAGE: IngredientUsageReport = {
  date_from: '2026-12-01', date_to: '2026-12-21', location_id: null,
  rows: [
    { item_id: 'ch', item_code: 'ITM-3', item_name: 'Mozzarella cheese', category_name: 'Dairy', base_uom: 'KG', came_in: '52.000000', used: '49.200000',
      used_production: '0.000000', wasted: '0.800000', count_diff: '-0.400000', count_part: '-0.400000', balance: '1.600000', unit_cost: '1480.000000',
      cost_source: 'AVERAGE', used_value: '72816.00', balance_value: '2368.00',
      dishes: [
        { target_kind: 'SIZE', target_id: 's1', item_name: 'Pizza', size_name: 'Medium', order_types: null, sold: '180', per_unit: '0.120000', used: '21.600000', used_value: '31968.00' },
        { target_kind: 'SIZE', target_id: 's2', item_name: 'Pizza', size_name: 'Large', order_types: ['TAKEAWAY', 'DELIVERY'], sold: '115', per_unit: '0.240000', used: '27.600000', used_value: '40848.00' },
        { target_kind: 'PRODUCTION', target_id: null, item_name: null, size_name: null, order_types: null, sold: null, per_unit: null, used: '0.000000', used_value: '0.00' },
      ] },
    { item_id: 'bx', item_code: 'ITM-9', item_name: 'Box', category_name: null, base_uom: 'PCS', came_in: '-2.000000', used: '3.000000', used_production: '0.000000',
      wasted: '0.000000', count_diff: '0.000000', count_part: '0.000000', balance: '-5.000000', unit_cost: null, cost_source: null, used_value: null, balance_value: null,
      dishes: [] },
  ],
  totals: { used_value: '72816.00', balance_value: '2368.00', rows: 2, no_rate_rows: 1 },
  no_recipe_dishes: 3,
};
const WHERE: WhereUsedReport = {
  date_from: '2026-12-01', date_to: '2026-12-21', item: { id: 'ch', code: 'ITM-3', name: 'Mozzarella cheese', base_uom: 'KG' },
  rows: [
    { kind: 'SIZE', target_id: 's1', item_name: 'Pizza', size_name: 'Medium', department_name: 'Pizza', active: true, version_no: 2, per_unit: '0.12',
      order_types: null, output_quantity: null, output_uom: null, sold: 180 },
    { kind: 'ADDON', target_id: 'a1', item_name: 'Toppings', size_name: 'Extra cheese', department_name: null, active: false, version_no: 1, per_unit: '0.05',
      order_types: ['DINE_IN'], output_quantity: null, output_uom: null, sold: 64 },
    { kind: 'BATCH', target_id: 'b1', item_name: 'Cheese sauce', size_name: null, department_name: null, active: true, version_no: 1, per_unit: '0.66',
      order_types: null, output_quantity: '2', output_uom: 'KG', sold: null },
  ],
};
const cells = (row: HTMLElement) => [...row.querySelectorAll('th, td')].map(cell => cell.textContent);
const lastUsage = () => vi.mocked(reportsApi.getIngredientUsage).mock.calls.at(-1)![0];
const filter = (name: string) => screen.getByRole('combobox', { name });

beforeEach(() => {
  stubMatchMedia();
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([{ id: 'cat-1', name: 'Dairy' }] as never);
  // The server sends dish rows only with with_dishes=true.
  vi.mocked(reportsApi.getIngredientUsage).mockImplementation(async filters =>
    (filters.with_dishes ? USAGE : { ...USAGE, rows: USAGE.rows.map(row => {
      const copy = { ...row };
      delete copy.dishes;
      return copy;
    }) }));
  vi.mocked(reportsApi.getWhereUsed).mockResolvedValue(WHERE);
  vi.mocked(posApi.listPlaces).mockResolvedValue({ rows: [{ id: 'dep-1', name: 'Pizza' }] } as never);
  vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [{ id: 'ch', item_code: 'ITM-3', item_name: 'Mozzarella cheese', base_uom: 'KG', active: true }], truncated: false } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Ingredient usage', () => {
  it('rows, count part, Rs, cards and totals of the server; kitchens only in the kitchen filter', async () => {
    renderWithAuth(<IngredientUsagePage />, { route: '/stock/reports/ingredient-usage', permissions: [...VIEW, 'recipe.view'] });
    const cheese = await screen.findByTestId('usage-ch');
    expect(cells(cheese)).toEqual(['Mozzarella cheeseITM-3 · kg', '52', '49.2', '0.8', '−0.4ginti −0.4', '1.6', '1,480', '72,816', '2,368']);
    expect(cells(screen.getByTestId('usage-bx')).slice(1)).toEqual(['−2', '3', '–', '–', '−5', 'Rate nahi', '–', '–']);
    expect(cells(screen.getByTestId('usage-total'))).toEqual(['Kul (Rs)', '', '72,816', '2,368']);
    expect(screen.getByTestId('card-used')).toHaveTextContent('Rs 72,816');
    expect(screen.getByTestId('card-balance')).toHaveTextContent('Rs 2,368');
    expect(screen.getByTestId('card-no-recipe')).toHaveTextContent('3');
    expect(within(screen.getByTestId('card-no-recipe')).getByRole('link')).toHaveAttribute('href', '/stock/recipes?tab=sold');
    expect(screen.getByText('1 item bina rate: Rs mein “–”, kul mein shamil nahi.')).toBeInTheDocument();
    expect(within(filter('Kitchen')).getAllByRole('option').map(option => option.textContent)).toEqual(['Sab kitchens', LOWER.name]);
    expect(lastUsage()).toEqual({ date_from: '2026-12-01', date_to: '2026-12-21' });
    expect(screen.queryByTestId('dish-ch-0')).not.toBeInTheDocument();
  });

  it('dish toggle, kitchen, category, search and "Sirf kami wale" ask the server; dish rows under each ingredient', async () => {
    const user = userEvent.setup();
    renderWithAuth(<IngredientUsagePage />, { route: '/stock/reports/ingredient-usage', permissions: [...VIEW] });
    await screen.findByTestId('usage-ch');
    await user.click(screen.getByRole('checkbox', { name: /dishes bhi dikhao/ }));
    await user.selectOptions(filter('Kitchen'), LOWER.id);
    await user.selectOptions(filter('Category'), 'cat-1');
    await user.selectOptions(filter('Dikhao'), 'SHORT');
    await user.type(screen.getByLabelText('Search ingredient'), ' mozz ');
    await waitFor(() => expect(lastUsage()).toEqual({ date_from: '2026-12-01', date_to: '2026-12-21', location_id: LOWER.id, category_id: 'cat-1',
      search: 'mozz', only_short: 'true', with_dishes: 'true' }));
    expect(cells(await screen.findByTestId('dish-ch-1'))).toEqual(['Pizza · Large (Takeaway, Delivery): 115 bike × 0.24 kg', '', '27.6', '', '', '', '', '40,848', '']);
    expect(cells(screen.getByTestId('dish-ch-2'))[0]).toBe('Batch banane mein');
    // Dishes for at most 31 days: a longer period asks nothing and says why.
    const asked = vi.mocked(reportsApi.getIngredientUsage).mock.calls.length;
    await user.selectOptions(filter('Period'), 'LAST_6_MONTHS');
    expect(screen.getByRole('alert')).toHaveTextContent('Dishes ke saath zyada se zyada 31 din.');
    expect(reportsApi.getIngredientUsage).toHaveBeenCalledTimes(asked);
    await user.selectOptions(filter('Period'), 'THIS_MONTH');
    expect(await screen.findByTestId('dish-ch-1')).toBeInTheDocument();
    // Without recipe.view the no-recipe card has no link.
    expect(within(screen.getByTestId('card-no-recipe')).queryByRole('link')).not.toBeInTheDocument();
  });

  it('an error keeps the filters and offers a retry; a reversed custom range asks nothing', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getIngredientUsage).mockRejectedValue(new ApiError(404, 'LOCATION_NOT_FOUND', 'Location not found'));
    renderWithAuth(<IngredientUsagePage />, { route: '/stock/reports/ingredient-usage', permissions: [...VIEW] });
    expect(await screen.findByText('This location is not one you can see. Choose another location.')).toBeInTheDocument();
    await user.selectOptions(filter('Kitchen'), LOWER.id);
    expect(filter('Kitchen')).toHaveValue(LOWER.id);
    vi.mocked(reportsApi.getIngredientUsage).mockResolvedValue(USAGE);
    await user.click(await screen.findByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByTestId('usage-ch')).toBeInTheDocument();
    expect(lastUsage().location_id).toBe(LOWER.id);
    const asked = vi.mocked(reportsApi.getIngredientUsage).mock.calls.length;
    await user.selectOptions(filter('Period'), 'CUSTOM');
    await user.clear(screen.getByLabelText('To day'));
    await user.type(screen.getByLabelText('To day'), '2026-10-01');
    expect(screen.getByRole('alert')).toHaveTextContent('Pehla din aakhri din ke baad nahi ho sakta.');
    // The same days as custom ask nothing new; a reversed range asks nothing.
    expect(reportsApi.getIngredientUsage).toHaveBeenCalledTimes(asked);
  });

  it('no access without item.cost.view', () => {
    renderWithAuth(<IngredientUsagePage />, { route: '/stock/reports/ingredient-usage', permissions: ['stock.view', 'recipe.view'] });
    expect(screen.getByText("You don't have access to Ingredient usage")).toBeInTheDocument();
    expect(reportsApi.getIngredientUsage).not.toHaveBeenCalled();
  });

  it('a minus Rs figure keeps its thousands grouping: cells, totals and cards', async () => {
    expect([formatSignedMoney('-9113.16'), formatSignedMoney('-0.50'), formatSignedMoney('9113.16'), formatSignedMoney('-1250.00')])
      .toEqual(['-9,113.16', '-0.50', '9,113.16', '-1,250']);
    const short = { ...USAGE, rows: [{ ...USAGE.rows[0]!, balance: '-6.157541', balance_value: '-9113.16' }],
      totals: { ...USAGE.totals, balance_value: '-9113.16' } };
    delete short.rows[0]!.dishes;
    vi.mocked(reportsApi.getIngredientUsage).mockResolvedValue(short);
    renderWithAuth(<IngredientUsagePage />, { route: '/stock/reports/ingredient-usage', permissions: [...VIEW] });
    expect(cells(await screen.findByTestId('usage-ch')).at(-1)).toBe('-9,113.16');
    expect(cells(screen.getByTestId('usage-total')).at(-1)).toBe('-9,113.16');
    expect(screen.getByTestId('card-balance')).toHaveTextContent('Rs -9,113.16');
  });

  it('dish label', () => {
    expect(dishLabel({ target_kind: 'ADDON', target_id: 'a', item_name: 'Toppings', size_name: 'Extra cheese', order_types: null, sold: '-1', per_unit: '0.05', used: '-0.05', used_value: null }, 'KG'))
      .toBe('Toppings · Extra cheese: −1 bike × 0.05 kg');
  });
});

describe('Recipe mein kahan', () => {
  it('asks nothing until an ingredient is chosen; then rows with kind, quantity, order types and sold', async () => {
    const user = userEvent.setup();
    renderWithAuth(<WhereUsedPage />, { route: '/stock/reports/where-used', permissions: ['recipe.view', 'item.view', 'menu.view'] });
    expect(screen.getByText('Ek ingredient chunen')).toBeInTheDocument();
    expect(reportsApi.getWhereUsed).not.toHaveBeenCalled();
    await user.click(screen.getByRole('combobox', { name: 'Ingredient' }));
    await user.click(await screen.findByRole('option', { name: /Mozzarella cheese/ }));
    expect(cells(await screen.findByTestId('where-s1'))).toEqual(['Pizza · MediumVersion 2', 'Food item', '0.12 kg', 'Sab', '180']);
    expect(cells(screen.getByTestId('where-a1'))).toEqual(['Toppings · Extra cheeseVersion 1 · menu par band', 'Add-on', '0.05 kg', 'Dine-in', '64']);
    expect(cells(screen.getByTestId('where-b1'))).toEqual(['Cheese sauce (batch, 2 kg)Version 1', 'Batch recipe', '0.66 kg', '–', '–']);
    expect(vi.mocked(reportsApi.getWhereUsed).mock.calls.at(-1)![0]).toEqual({ item_id: 'ch', date_from: '2026-12-01', date_to: '2026-12-21' });
    await user.selectOptions(filter('Department'), 'dep-1');
    await waitFor(() => expect(vi.mocked(reportsApi.getWhereUsed).mock.calls.at(-1)![0]).toEqual({ item_id: 'ch', date_from: '2026-12-01', date_to: '2026-12-21', department_id: 'dep-1' }));
  });

  it('no access without recipe.view', () => {
    renderWithAuth(<WhereUsedPage />, { route: '/stock/reports/where-used', permissions: [...VIEW] });
    expect(screen.getByText("You don't have access to Recipe mein kahan")).toBeInTheDocument();
  });
});

describe('reports page, tabs and titles', () => {
  it('both reports open from the list and the tabs, each by its own permission', async () => {
    const { unmount } = renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: [...VIEW, 'recipe.view'] });
    expect(screen.getByRole('link', { name: /^Ingredient usage.*Kholen/ })).toHaveAttribute('href', '/stock/reports/ingredient-usage');
    expect(screen.getByRole('link', { name: /Estimated consumption.*Kholen/ })).toHaveAttribute('href', '/stock/reports/ingredient-usage');
    expect(screen.getByRole('link', { name: /Recipe mein kahan.*Kholen/ })).toHaveAttribute('href', '/stock/reports/where-used');
    const tabs = within(screen.getByRole('navigation', { name: 'Stock reports' }));
    expect(tabs.getByRole('link', { name: 'Ingredient usage' })).toHaveAttribute('href', '/stock/reports/ingredient-usage');
    expect(tabs.getByRole('link', { name: 'Recipe mein kahan' })).toHaveAttribute('href', '/stock/reports/where-used');
    unmount();
    renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: [...VIEW] });
    expect(screen.queryByRole('link', { name: /Recipe mein kahan/ })).not.toBeInTheDocument();
    expect(getBreadcrumb('/stock/reports/ingredient-usage').title).toBe('Ingredient usage');
    expect(getBreadcrumb('/stock/reports/where-used').title).toBe('Recipe mein kahan');
  });
});
