import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { ApiError, saveDownload } from '../../../../lib/api-client';
import type { PermissionCode } from '../../../../lib/auth-types';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as posApi from '../../../pos/api';
import * as reportsApi from '../api';
import { FoodCostPage, ingredientLabel } from '../FoodCostPage';
import { FoodCostTargetsPage, parseTarget } from '../FoodCostTargetsPage';
import { StockReportsPage } from '../StockReportsPage';
import type { FoodCostFilters, FoodCostIngredient, FoodCostReport, FoodCostRow, FoodCostTargets } from '../types';

vi.mock('../api');
vi.mock('../../../pos/api');
vi.mock('../../../../lib/api-client', async original => ({ ...(await original<object>()), saveDownload: vi.fn() }));

/* Mahir 6.5 (docs/engineering/mahir-6.5-food-cost-contract.md 7, 8): Food cost report and target food cost % per department. */

const VIEW: PermissionCode[] = ['item.cost.view', 'item.view', 'menu.view', 'purchase.view', 'recipe.view'];
const line = (item_id: string, extra: Partial<FoodCostIngredient> = {}): FoodCostIngredient => ({
  item_id, item_name: 'Mozzarella cheese', base_uom: 'KG', is_batch: false, quantity: '0.120000', rate: '1480.000000', rate_source: 'AVERAGE', line_cost: '177.60',
  last_rate: '1500.000000', last_line_cost: '180.00', last_is_fallback: false, ...extra,
});
const row = (id: string, extra: Partial<FoodCostRow> = {}): FoodCostRow => ({
  menu_item_size_id: id, item_code: null, item_name: 'Pizza', size_name: 'Medium', only_size: false, category_name: 'Pizza', department_id: 'd1', department_name: 'Pizza', price: '1250.00',
  recipe_cost: '329.60', food_cost_pct: '26.4', target_pct: '30.0', margin: '920.40', state: 'OK', lines_without_rate: 0, last_cost: '332.00', ...extra,
});
const none = { recipe_cost: null, food_cost_pct: null, margin: null, last_cost: null };
const REPORT: FoodCostReport = {
  price_type: 'DINE_IN',
  rows: [
    row('m', { ingredients: [line('ch'), line('dg', { item_name: 'Dough ball', quantity: '1.000000', rate: '42.000000', rate_source: 'DEFAULT', line_cost: '42.00', last_rate: '42.000000', last_line_cost: '42.00', last_is_fallback: true })] }),
    row('l', { size_name: 'Large', price: '1850.00', recipe_cost: '558.44', food_cost_pct: '30.2', target_pct: '30.0', margin: '1291.56', state: 'ABOVE', last_cost: '563.24' }),
    row('k', { item_name: 'Chicken karahi', size_name: 'Half', ...none, target_pct: '28.5', state: 'NO_RECIPE' }),
    row('r', { item_name: 'Roll', ...none, target_pct: null, state: 'NO_RATE', lines_without_rate: 2 }),
    row('f', { item_name: 'Free', price: '0.00', recipe_cost: '5.00', food_cost_pct: null, margin: '-5.00', state: 'NO_PRICE' }),
    row('n', { item_name: 'Lime', target_pct: null, state: 'NO_TARGET' }),
  ],
  summary: { items: 6, average_pct: '27.7', averaged: 3, above: 1, no_recipe: 1, no_rate: 1 },
};
const strip = (filters: FoodCostFilters): FoodCostReport => ({ ...REPORT, rows: REPORT.rows.map(entry => {
  const copy = { ...entry };
  if (!filters.with_ingredients) delete copy.ingredients;
  return copy;
}) });
const cells = (element: HTMLElement) => [...element.querySelectorAll('th, td')].map(cell => cell.textContent);
const lastFilters = () => vi.mocked(reportsApi.getFoodCost).mock.calls.at(-1)![0];
const select = (name: string) => screen.getByRole('combobox', { name });
const open = (permissions = VIEW) => renderWithAuth(<FoodCostPage />, { route: '/stock/reports/food-cost', permissions });

beforeEach(() => {
  stubMatchMedia();
  vi.mocked(posApi.listPlaces).mockResolvedValue({ rows: [{ id: 'd1', name: 'Pizza' }] } as never);
  vi.mocked(posApi.listCategories).mockResolvedValue({ rows: [{ id: 'c1', name: 'Burgers' }] } as never);
  vi.mocked(reportsApi.getFoodCost).mockImplementation(async filters => strip(filters));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Food cost', () => {
  it('opens at the item its address names (Mahir 8.7), at most as long as the field; without one everything', async () => {
    const page = renderWithAuth(<FoodCostPage />, { route: `/stock/reports/food-cost?search=${'x'.repeat(120)}`, permissions: VIEW });
    await screen.findByTestId('food-m');
    expect(lastFilters()).toEqual({ price_type: 'DINE_IN', search: 'x'.repeat(100) });
    expect(screen.getByRole('searchbox', { name: 'Food item' })).toHaveValue('x'.repeat(100));
    page.unmount();
    open();
    await screen.findByTestId('food-m');
    expect(lastFilters()).toEqual({ price_type: 'DINE_IN' });
  });

  it('every state, the columns and the cards of the server; Dine-in first', async () => {
    open();
    expect(cells(await screen.findByTestId('food-m'))).toEqual(['Pizza · Medium', 'Pizza', '1,250', '329.60', '26.4%', '30%', '920.40', '332', 'Theek']);
    expect(cells(screen.getByTestId('food-l')).slice(4)).toEqual(['30.2%', '30%', '1,291.56', '563.24', 'Target se upar']);
    expect(cells(screen.getByTestId('food-k')).slice(2)).toEqual(['1,250', '–', '–', '28.5%', '–', '–', 'Recipe nahi']);
    expect(cells(screen.getByTestId('food-r')).at(-1)).toBe('Rate nahi2 cheezon ka rate nahi');
    expect(cells(screen.getByTestId('food-f')).slice(2)).toEqual(['0', '5', '–', '30%', '-5', '332', 'Price nahi']);
    expect(cells(screen.getByTestId('food-n')).at(-1)).toBe('Target nahi');
    expect(screen.getByTestId('food-card-average')).toHaveTextContent('Ausat food cost27.7%Recipe wale 3 items ka seedha ausat');
    expect(screen.getByTestId('food-card-above')).toHaveTextContent('1item, apne department ke target se');
    expect(screen.getByTestId('food-card-no-recipe')).toHaveTextContent('1item ka cost maloom nahi · + 1 mein rate nahi');
    expect(lastFilters()).toEqual({ price_type: 'DINE_IN' });
    expect(within(select('Price')).getAllByRole('option').map(option => option.textContent)).toEqual(['Dine-in', 'Delivery', 'Takeaway']);
    expect(screen.queryByTestId('food-line-m-ch')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Target %' })).toHaveAttribute('href', '/stock/reports/food-cost/targets');
  });

  it('Mahir 11.3: the price without tax has a column only while a tax is inside a price', async () => {
    open();
    await screen.findByTestId('food-m');
    expect(screen.queryByRole('columnheader', { name: 'Price (tax ke baghair)' })).not.toBeInTheDocument();
    cleanup();
    vi.mocked(reportsApi.getFoodCost).mockResolvedValue({ ...REPORT, rows: REPORT.rows.map(entry => ({ ...entry, price_before_tax: entry.price === '1250.00' ? '1086.96' : entry.price })) });
    open();
    expect(cells(await screen.findByTestId('food-m')).slice(2, 5)).toEqual(['1,250', '1,086.96', '329.60']);
    expect(screen.getByRole('columnheader', { name: 'Price (tax ke baghair)' })).toBeInTheDocument();
    for (const line of screen.getAllByTestId(/^food-line-/)) expect(line.children).toHaveLength(screen.getAllByRole('columnheader').length);
  });

  it('every filter and the ingredient toggle ask the server; ingredient rows with the mark of a never purchased one', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByTestId('food-m');
    await user.click(screen.getByRole('checkbox', { name: 'Har item ke neeche ingredients dikhao' }));
    await user.selectOptions(select('Price'), 'DELIVERY');
    await user.selectOptions(select('Department'), 'd1');
    await user.selectOptions(select('Category'), 'c1');
    await user.selectOptions(select('Dikhao'), 'ABOVE');
    await user.type(screen.getByLabelText('Food item'), ' piz ');
    await waitFor(() => expect(lastFilters()).toEqual({ price_type: 'DELIVERY', department_id: 'd1', category_id: 'c1', show: 'ABOVE', search: 'piz', with_ingredients: 'true' }));
    expect(cells(await screen.findByTestId('food-line-m-ch'))).toEqual(['Mozzarella cheese: 0.12 × Rs 1,480', '', '', '177.60', '', '', '', '180', '']);
    expect(cells(screen.getByTestId('food-line-m-dg')).at(-2)).toBe('42*');
    vi.mocked(reportsApi.downloadFoodCostCsv).mockResolvedValue({ blob: new Blob(['x']), filename: 'food-cost.csv' });
    await user.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(saveDownload).toHaveBeenCalled());
    expect(reportsApi.downloadFoodCostCsv).toHaveBeenCalledWith(expect.objectContaining({ price_type: 'DELIVERY', with_ingredients: 'true' }));
  });

  it('without purchase.view no such column, without recipe.view no toggle, without menu.view no department and category select', async () => {
    open(['item.cost.view', 'item.view']);
    expect(cells(await screen.findByTestId('food-m'))).toHaveLength(8);
    expect(screen.queryByRole('columnheader', { name: /Aakhri khareed/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/kabhi khareedi nahi gayi/)).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Department' })).not.toBeInTheDocument();
    expect(posApi.listPlaces).not.toHaveBeenCalled();
  });

  it('an error keeps the filters and offers a retry; an empty list still shows the cards', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getFoodCost).mockRejectedValue(new ApiError(400, 'STOCK_REPORT_TOO_LARGE', 'too large'));
    open();
    expect(await screen.findByText('Report bohat bari hai. Filter laga kar dobara dekhen.')).toBeInTheDocument();
    await user.selectOptions(select('Price'), 'TAKEAWAY');
    expect(select('Price')).toHaveValue('TAKEAWAY');
    vi.mocked(reportsApi.getFoodCost).mockResolvedValue({ ...REPORT, rows: [] });
    await user.click(await screen.findByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Koi food item nahi mila')).toBeInTheDocument();
    expect(screen.getByTestId('food-card-average')).toHaveTextContent('27.7%');
    expect(lastFilters().price_type).toBe('TAKEAWAY');
  });

  it('labels: a batch, a batch at its own rate, no rate', () => {
    expect(ingredientLabel(line('a', { item_name: 'Tikka', is_batch: true, rate_source: 'BATCH_RECIPE' }))).toBe('Tikka (batch): 0.12 × Rs 1,480');
    expect(ingredientLabel(line('a', { item_name: 'Tikka', is_batch: true, rate_source: 'DEFAULT' }))).toBe('Tikka (batch): 0.12 × Rs 1,480 (item ka apna rate, batch recipe se nahi)');
    expect(ingredientLabel(line('a', { rate: null, rate_source: null }))).toBe('Mozzarella cheese: 0.12 × rate nahi');
  });

  it('opens from All reports and the tabs; never for a Kitchen login or without item.cost.view', () => {
    const list = renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: VIEW });
    expect(screen.getByRole('link', { name: /Food cost aur margin.*Kholen/ })).toHaveAttribute('href', '/stock/reports/food-cost');
    expect(within(screen.getByRole('navigation', { name: 'Stock reports' })).getByRole('link', { name: 'Food cost' })).toHaveAttribute('href', '/stock/reports/food-cost');
    list.unmount();
    const kitchen = renderWithAuth(<FoodCostPage />, { route: '/stock/reports/food-cost', user: fakeUser('KITCHEN', { permissions: VIEW }) });
    expect(screen.getByText("You don't have access to Food cost")).toBeInTheDocument();
    kitchen.unmount();
    open(['stock.view', 'recipe.view']);
    expect(screen.getByText("You don't have access to Food cost")).toBeInTheDocument();
    expect(reportsApi.getFoodCost).not.toHaveBeenCalled();
    expect([getBreadcrumb('/stock/reports/food-cost').title, getBreadcrumb('/stock/reports/food-cost/targets').title]).toEqual(['Food cost', 'Target food cost %']);
  });
});

describe('Food cost names, badge and print', () => {
  it('"Regular" is left out only when the server says it is the only size, not when the other rows are filtered away', async () => {
    const user = userEvent.setup();
    const only = row('z', { item_name: 'Zinger burger', size_name: 'Regular', only_size: true });
    const beside = row('y', { item_name: 'Roll', size_name: 'Regular', state: 'ABOVE' });
    vi.mocked(reportsApi.getFoodCost).mockImplementation(async filters => ({ ...REPORT, rows: filters.show === 'ABOVE' ? [beside] : [only, beside, row('x', { item_name: 'Roll', size_name: 'Large' }), row('w', { only_size: true })] }));
    open();
    expect(cells(await screen.findByTestId('food-z'))[0]).toBe('Zinger burger');
    expect(['y', 'x', 'w'].map(id => cells(screen.getByTestId(`food-${id}`))[0])).toEqual(['Roll · Regular', 'Roll · Large', 'Pizza · Medium']);
    await user.selectOptions(select('Dikhao'), 'ABOVE');
    await waitFor(() => expect(screen.queryByTestId('food-z')).not.toBeInTheDocument());
    expect(cells(await screen.findByTestId('food-y'))[0]).toBe('Roll · Regular');
  });

  it('only a dish above its target has the warning badge; one exactly at it has not', async () => {
    vi.mocked(reportsApi.getFoodCost).mockResolvedValue({ ...REPORT, rows: [row('up', { food_cost_pct: '30.1', state: 'ABOVE' }), row('at', { food_cost_pct: '30.0', state: 'OK' })] });
    open();
    expect(within(await screen.findByTestId('food-up')).getByText('Target se upar')).toHaveClass('bg-warning-50', 'text-warning-700');
    const at = within(screen.getByTestId('food-at'));
    expect(at.queryByText('Target se upar')).not.toBeInTheDocument();
    expect(at.getByText('Theek')).not.toHaveClass('bg-warning-50');
  });

  it('the printed page: names, how many rates are missing, and what * means only when it is there', async () => {
    const user = userEvent.setup();
    let printed = '';
    vi.stubGlobal('print', vi.fn(() => { printed = document.getElementById('pos-a4-print')!.textContent!; }));
    open();
    await screen.findByTestId('food-m');
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed).toContain('Pizza · Medium'));
    expect(printed).toContain('2 cheezon ka rate nahi');
    expect(printed).not.toContain('* =');
    await user.click(screen.getByRole('checkbox'));
    await screen.findByTestId('food-line-m-dg');
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed).toContain('42*'));
    expect(printed).toContain('\u00a0'.repeat(6) + 'Mozzarella cheese: 0.12');
    expect(printed).toContain('* = yeh cheez kabhi khareedi nahi gayi, aaj ka rate laga.');
  });
});

describe('Target food cost %', () => {
  const targets = (pizza: string | null, juice: string | null, can_edit = true): FoodCostTargets => ({ can_edit, rows: [
    { department_id: 'd1', department_name: 'Pizza', target_pct: pizza, items: 2 }, { department_id: 'd2', department_name: 'Juice Bar', target_pct: juice, items: 0 }] });
  const box = (name: string) => screen.getByRole('textbox', { name: `${name} ka target` });
  const saveButton = () => screen.getByRole('button', { name: 'Target mehfooz karo' });
  const openTargets = () => renderWithAuth(<FoodCostTargetsPage />, { route: '/stock/reports/food-cost/targets', permissions: VIEW });

  it('saves only what changed, with the value it was shown; empty = none', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getFoodCostTargets).mockResolvedValue(targets('30.0', '25.5'));
    vi.mocked(reportsApi.saveFoodCostTargets).mockResolvedValue(targets('30.0', null));
    openTargets();
    expect(await screen.findByRole('textbox', { name: 'Pizza ka target' })).toHaveValue('30');
    expect(saveButton()).toBeDisabled();
    await user.clear(box('Pizza'));
    await user.type(box('Pizza'), '30.0');
    expect(saveButton()).toBeDisabled(); // the same value
    await user.clear(box('Juice Bar'));
    await user.click(saveButton());
    expect(reportsApi.saveFoodCostTargets).toHaveBeenCalledWith([{ department_id: 'd2', target_pct: null, expected_pct: '25.5' }]);
    expect(await screen.findByText('Target mehfooz ho gaye')).toBeInTheDocument();
    expect(box('Juice Bar')).toHaveValue('');
    expect(saveButton()).toBeDisabled();
  });

  it('a wrong value says why and cannot be saved', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getFoodCostTargets).mockResolvedValue(targets(null, null));
    openTargets();
    await user.type(await screen.findByRole('textbox', { name: 'Pizza ka target' }), '101');
    expect(screen.getByRole('alert')).toHaveTextContent('0 se zyada, 100 tak');
    expect(saveButton()).toBeDisabled();
    expect(['', ' 30 ', '30.5', '0', '100', '100.1', '30.55', 'x'].map(parseTarget)).toEqual([null, '30', '30.5', undefined, '100', undefined, undefined, undefined]);
  });

  it('409: reads again, keeps what was typed, marks the changed department; the next save expects the new value', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getFoodCostTargets).mockResolvedValueOnce(targets('30.0', null)).mockResolvedValueOnce(targets('28.0', null));
    vi.mocked(reportsApi.saveFoodCostTargets).mockRejectedValueOnce(new ApiError(409, 'FOOD_COST_TARGET_CHANGED', 'changed', undefined, { departments: [{ department_id: 'd1', current_pct: '28.0' }] }))
      .mockResolvedValueOnce(targets('32.0', null));
    openTargets();
    await user.clear(await screen.findByRole('textbox', { name: 'Pizza ka target' }));
    await user.type(box('Pizza'), '32');
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('kuch mehfooz nahi hua');
    expect(screen.getByTestId('target-d1')).toHaveTextContent('Kisi aur ne badla: ab 28% hai.');
    expect(screen.getByTestId('target-d2')).not.toHaveTextContent('Kisi aur ne badla');
    expect(box('Pizza')).toHaveValue('32');
    await user.click(saveButton());
    expect(vi.mocked(reportsApi.saveFoodCostTargets).mock.calls.at(-1)![0]).toEqual([{ department_id: 'd1', target_pct: '32', expected_pct: '28.0' }]);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('another error keeps what was typed; leaving with it asks first', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getFoodCostTargets).mockResolvedValue(targets('30.0', null));
    vi.mocked(reportsApi.saveFoodCostTargets).mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'no'));
    openTargets();
    await user.type(await screen.findByRole('textbox', { name: 'Juice Bar ka target' }), '25');
    await user.click(saveButton());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(box('Juice Bar')).toHaveValue('25');
    await user.click(screen.getByRole('link', { name: 'Food cost' }));
    expect(await screen.findByText('Leave without saving?')).toBeInTheDocument();
  });

  it('read only when the server says so', async () => {
    vi.mocked(reportsApi.getFoodCostTargets).mockResolvedValue(targets('30.0', null, false));
    openTargets();
    expect(await screen.findByTestId('target-d1')).toHaveTextContent('Pizza30%2');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Target mehfooz karo' })).not.toBeInTheDocument();
    expect(screen.getByText(/Target sirf Owner ya Manager badal sakte hain/)).toBeInTheDocument();
  });
});
