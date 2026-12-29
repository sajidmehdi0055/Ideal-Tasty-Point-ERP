import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { ApiError } from '../../../../lib/api-client';
import type { PermissionCode } from '../../../../lib/auth-types';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as itemsApi from '../../../items/api';
import type { Item } from '../../../items/types';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as reportsApi from '../api';
import { DailyVariancePage } from '../DailyVariancePage';
import { ItemVariancePage } from '../ItemVariancePage';
import { StockReportsPage } from '../StockReportsPage';
import type { DailyVarianceReport, ItemVarianceReport, VarianceRow } from '../types';
import { coveredDays, longRange, reasonText } from '../variance-text';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/categories/api');

/* Mahir 6.6 (docs/engineering/mahir-6.6-daily-variance-contract.md 1, 3): Daily variance and one item over several days. */

const RIGHTS: PermissionCode[] = ['count.finalise', 'item.cost.view'];
const DAY_URL = '/stock/reports/daily-variance';
const ITEM_URL = '/stock/reports/daily-variance/item';
const cells = (row: HTMLElement) => [...row.children].map(cell => cell.textContent);

const row = (code: string, name: string, extra: Partial<VarianceRow> = {}): VarianceRow => ({
  status: 'COUNTED', day: '2026-12-24', item: { id: `id-${code}`, item_code: code, item_name: name, base_uom: 'KG', category_name: null },
  place: { id: 'loc-lower', name: 'Lower Kitchen' }, count: { id: `count-${code}`, number: `CNT-${code}`, type: 'DAILY', status: 'FINALISED' },
  counted_at: '2026-12-24T18:00:00.000Z', last_counted_at: '2026-12-23T18:00:00.000Z', last_day: '2026-12-23', first_count: false,
  opening: '3.200000', came_in: '6.000000', went_out: '0.000000', wasted: '0.300000', recipe: '6.400000', book: '2.500000', counted: '1.900000', used: '7.000000',
  difference: '-0.600000', difference_pct: '9.4', difference_value: '-888.00', reason: 'Recipe se zyada laga', estimated: false, ...extra,
});
const NOT_COUNTED = row('ONI', 'Onion', {
  status: 'NOT_COUNTED', count: null, counted_at: null, opening: '5.000000', came_in: '4.000000', wasted: '0.200000', recipe: '3.300000', book: '5.500000',
  counted: null, used: null, difference: null, difference_pct: null, difference_value: null, reason: null,
});
const DAY: DailyVarianceReport = {
  as_at: '2026-12-25T05:00:00.000Z', day: '2026-12-24', location_id: null, not_counted: 1,
  totals: { short_value: '-1120.00', over_value: '48.00', net_value: '-1072.00', short_rows: 3, over_rows: 1, no_cost_rows: 0, estimated_included: false },
  rows: [
    row('CHZ', 'Mozzarella cheese'),
    row('BOX', 'Pizza box', { went_out: '10.000000', difference: '0.200000', difference_pct: '5.7', difference_value: '48.00', reason: 'Recipe se kam laga' }),
    row('DOU', 'Dough ball', { difference: '0.000000', difference_pct: '0.0', difference_value: '0.00', reason: null }),
    NOT_COUNTED,
  ],
};
const ITEM: ItemVarianceReport = {
  as_at: DAY.as_at, date_from: '2026-12-18', date_to: '2026-12-24', item: DAY.rows[0]!.item, place: DAY.rows[0]!.place, left_out: 0,
  rows: [
    row('A', 'Mozzarella cheese', { day: '2026-12-20', last_day: null, last_counted_at: null, first_count: true, opening: '2.800000' }),
    row('B', 'Mozzarella cheese', { day: '2026-12-22', last_day: '2026-12-20', opening: '1.600000' }),
    row('C', 'Mozzarella cheese'),
  ],
  totals: {
    short_value: '-1924.00', over_value: '0.00', net_value: '-1924.00', short_rows: 3, over_rows: 0, no_cost_rows: 0, estimated_included: false, came_in: '45.000000',
    went_out: '0.000000', wasted: '0.900000', recipe: '43.700000', used: '45.000000', difference: '-1.300000', difference_pct: '3.0', opening: '2.800000', counted: '1.900000',
  },
};

const lastDay = () => vi.mocked(reportsApi.getDailyVariance).mock.calls.at(-1)![0];
const lastItem = () => vi.mocked(reportsApi.getItemVariance).mock.calls.at(-1)![0];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-25T05:00:00.000Z'), toFake: ['Date'] });
  stubMatchMedia();
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([{ id: 'cat-1', name: 'Dairy' }] as never);
  vi.mocked(itemsApi.getItem).mockResolvedValue({ id: 'id-CHZ', item_name: 'Mozzarella cheese', item_code: 'CHZ', base_uom: 'KG', active: true } as Item);
  vi.mocked(itemsApi.listItems).mockResolvedValue({ items: [{ id: 'id-OIL', item_name: 'Oil', item_code: 'OIL', base_uom: 'LITER', active: true }], truncated: false } as never);
  vi.mocked(reportsApi.getDailyVariance).mockResolvedValue(DAY);
  vi.mocked(reportsApi.getItemVariance).mockResolvedValue(ITEM);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
/** What the browser would print, taken while the paper is on the page. */
function catchPrint() {
  const caught: { root?: HTMLElement } = {};
  vi.stubGlobal('print', vi.fn(() => { caught.root = document.getElementById('pos-a4-print')!.cloneNode(true) as HTMLElement; }));
  return caught;
}

describe('Daily variance', () => {
  const open = (route = `${DAY_URL}?day=2026-12-24&place=loc-lower`, permissions = RIGHTS) => renderWithAuth(<DailyVariancePage />, { route, permissions });

  it('cards, the rows as in the design, "Nahi gina", the total; a name opens that item for the week', async () => {
    open();
    const cheese = await screen.findByTestId('variance-CHZ');
    expect(lastDay()).toEqual({ day: '2026-12-24', location_id: 'loc-lower', count_type: 'DAILY' });
    expect(screen.getByText(/^Lower Kitchen, 24 December: hisaab se kitna saamaan hona chahiye tha/)).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['Item', 'Pichli ginti', 'Aaya', 'Bahar gaya', 'Zaya', 'Recipe se laga',
      'Hona chahiye tha', 'Gina gaya', 'Farq', 'Farq %', 'Farq (Rs)', 'Wajah']);
    expect(cells(cheese)).toEqual(['Mozzarella cheesekg', '3.2', '6', '–', '0.3', '6.4', '2.5', '1.9', '−0.6', '9.4%', '−888', 'Recipe se zyada laga']);
    expect(cells(screen.getByTestId('variance-BOX')).slice(3, 4)).toEqual(['10']);
    expect(cells(screen.getByTestId('variance-BOX')).slice(8)).toEqual(['+0.2', '5.7%', '+48', 'Recipe se kam laga']);
    expect(cells(screen.getByTestId('variance-DOU')).slice(8)).toEqual(['0', '0%', '0', '–']);
    expect(cells(screen.getByTestId('variance-ONI'))).toEqual(['Onionkg', '5', '4', '–', '0.2', '3.3', '5.5', 'Nahi gina', '–', '–', '–', '–']);
    expect(['Kam nikla', 'Zyada nikla', 'Kul farq', 'Ginti nahi hui'].map(title => screen.getByTestId(`variance-card-${title}`).textContent))
      .toEqual(['Rs 1,120', 'Rs 48', '−Rs 1,072', '1']);
    expect(screen.getByTestId('variance-total')).toHaveTextContent('−1,072');
    // A zero difference is not bold.
    const bold = (code: string) => [...screen.getByTestId(`variance-${code}`).children].map(cell => cell.className.includes('font-extrabold')).slice(8, 11);
    expect([bold('CHZ'), bold('DOU')]).toEqual([[true, false, true], [false, false, false]]);
    expect(within(cheese).getByRole('link')).toHaveAttribute('href', `${ITEM_URL}?item=id-CHZ&place=loc-lower&from=2026-12-18&to=2026-12-24`);
    expect(screen.getByRole('link', { name: 'Daily variance' })).toHaveAttribute('aria-current', 'page');
    expect(getBreadcrumb(DAY_URL).title).toBe('Daily variance');
    // No red limit (PKQ-310).
    expect(document.querySelector('table')!.outerHTML).not.toContain('danger');
  });

  it('opens on today, all places, the daily count; the filters ask the server; the "Jagah" column only for all places', async () => {
    const user = userEvent.setup();
    open(DAY_URL);
    await screen.findByTestId('variance-CHZ');
    expect(lastDay()).toEqual({ day: '2026-12-25', count_type: 'DAILY' });
    expect(cells(screen.getByTestId('variance-CHZ'))[1]).toBe('Lower Kitchen');
    for (const label of ['Tareekh', 'Jagah', 'Ginti', 'Category', 'Dikhao', 'Item']) expect(screen.getByText(label, { selector: 'label' })).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Jagah'), 'Lower Kitchen');
    await user.selectOptions(screen.getByLabelText('Ginti'), 'Dono');
    await user.selectOptions(screen.getByLabelText('Category'), 'Dairy');
    await user.selectOptions(screen.getByLabelText('Dikhao'), 'Sirf kam nikle');
    await user.type(screen.getByLabelText('Item'), 'moz');
    fireEvent.change(screen.getByLabelText('Tareekh'), { target: { value: '2026-12-20' } });
    await waitFor(() => expect(lastDay()).toEqual({ day: '2026-12-20', location_id: 'loc-lower', category_id: 'cat-1', search: 'moz', show: 'SHORT' }));
    expect(await screen.findByTestId('variance-CHZ')).toHaveTextContent('kg · Rozana');
    expect(screen.queryByRole('columnheader', { name: 'Jagah' })).not.toBeInTheDocument();
    const asked = vi.mocked(reportsApi.getDailyVariance).mock.calls.length;
    fireEvent.change(screen.getByLabelText('Tareekh'), { target: { value: '2026-12-26' } });
    expect(screen.getByText('Aane wala din nahi ho sakta.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    expect(vi.mocked(reportsApi.getDailyVariance).mock.calls).toHaveLength(asked);
  });

  it('a waiting count is marked ≈; no Rs, first count and a missing reason say so', async () => {
    const waiting = row('EST', 'Waiting', { estimated: true, count: { id: 'c', number: 'CNT-1', type: 'DAILY', status: 'SUBMITTED' }, reason: null });
    const old = row('OLD', 'Old', { difference_value: null, reason: null, difference_pct: null, first_count: true, last_day: null });
    vi.mocked(reportsApi.getDailyVariance).mockResolvedValue({ ...DAY, rows: [waiting, old], totals: { ...DAY.totals, estimated_included: true, no_cost_rows: 1 } });
    open();
    expect(cells(await screen.findByTestId('variance-EST')).slice(8)).toEqual(['−0.6', '9.4%', '≈ −888', 'Wajah baqi']);
    expect(cells(screen.getByTestId('variance-OLD'))[1]).toBe('3.2system ka stock');
    expect(cells(screen.getByTestId('variance-OLD')).slice(8)).toEqual(['−0.6', '–', '–', 'Purani ginti']);
    expect(screen.getByTestId('variance-card-Kul farq')).toHaveTextContent('≈ −Rs 1,072');
    expect(screen.getByText(/andaza: ginti jama hai/)).toBeInTheDocument();
    expect(screen.getByText(/^1 farq ke Rs nahi/)).toBeInTheDocument();
    expect(screen.getByText(/^Pehli ginti: /)).toBeInTheDocument();
    // The paper has the same marks and notes.
    const caught = catchPrint();
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(caught.root).toBeDefined());
    for (const text of ['3.2 (system ka stock)', '≈ −888', 'andaza: ginti jama hai', '1 farq ke Rs nahi', 'Pehli ginti: ']) expect(caught.root).toHaveTextContent(text);
  });

  it('the cards count items, not lines: one item short in two counts is one item', async () => {
    const again = row('CHZ', 'Mozzarella cheese', { count: { id: 'c2', number: 'CNT-2', type: 'SURPRISE', status: 'FINALISED' } });
    vi.mocked(reportsApi.getDailyVariance).mockResolvedValue({ ...DAY, rows: [...DAY.rows, again], totals: { ...DAY.totals, short_rows: 2 } });
    open();
    const note = async (title: string) => (await screen.findByTestId(`variance-card-${title}`)).nextElementSibling!.textContent;
    expect([await note('Kam nikla'), await note('Zyada nikla')]).toEqual(['1 item', '1 item']);
  });

  it('both rights are needed; an error has a retry; an empty day says so; print has every row and the total', async () => {
    const user = userEvent.setup();
    for (const right of RIGHTS) {
      const { unmount } = open(undefined, [right]);
      expect(screen.getByText("You don't have access to Daily variance")).toBeInTheDocument();
      unmount();
    }
    expect(reportsApi.getDailyVariance).not.toHaveBeenCalled();
    vi.mocked(reportsApi.getDailyVariance).mockRejectedValueOnce(new ApiError(400, 'STOCK_REPORT_TOO_LARGE', 'x'));
    const { unmount } = open();
    expect(await screen.findByText('Report bohat bari hai. Filter laga kar dobara dekhen.')).toBeInTheDocument();
    vi.mocked(reportsApi.getDailyVariance).mockResolvedValueOnce({ ...DAY, rows: [], not_counted: 0 });
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByText('Is din ki koi ginti nahi mili')).toBeInTheDocument();
    unmount();
    const caught = catchPrint();
    open();
    await screen.findByTestId('variance-CHZ');
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(caught.root).toBeDefined());
    expect(caught.root).toHaveTextContent('Daily variance: 24 December');
    expect(caught.root).toHaveTextContent('Lower Kitchen · Rozana ginti · Sab items');
    const printed = within(caught.root!).getAllByRole('row');
    expect(printed).toHaveLength(6);
    expect(cells(printed[4]!)[7]).toBe('Nahi gina');
    // Nothing to note here; "Kul" stands at the end, not on every page.
    for (const note of [/andaza/, /farq ke Rs nahi/, /Pehli ginti:/]) expect(caught.root!.textContent).not.toMatch(note);
    expect(caught.root!.querySelector('tfoot')!.style.display).toBe('table-row-group');
    expect(cells(printed[5]!)).toEqual(['Kul (Rs)', '', '', '', '', '', '', '', '', '', '−1,072', '']);
    await user.click(screen.getByRole('button', { name: /CSV/ }));
    expect(reportsApi.downloadDailyVarianceCsv).toHaveBeenCalledWith(lastDay());
  });

  it('the Stock reports page opens it for whoever may', () => {
    const { unmount } = renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: RIGHTS });
    expect(screen.getByRole('link', { name: /Daily variance.*Kholen/ })).toHaveAttribute('href', DAY_URL);
    unmount();
    renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: ['item.cost.view'] });
    expect(screen.queryByText('Ginti aur recipe ka farq')).not.toBeInTheDocument();
  });
});

describe('One item over several days', () => {
  const URL = `${ITEM_URL}?item=id-CHZ&place=loc-lower&from=2026-12-18&to=2026-12-24`;
  const open = (route = URL, permissions = RIGHTS) => renderWithAuth(<ItemVariancePage />, { route, permissions });

  it('title, cards, a row per count with the days it covers, the sums; "Bahar gaya" only when something went out', async () => {
    open();
    const second = await screen.findByTestId('item-variance-CNT-B');
    expect(lastItem()).toEqual({ item_id: 'id-CHZ', location_id: 'loc-lower', date_from: '2026-12-18', date_to: '2026-12-24', count_type: 'DAILY' });
    expect(screen.getByRole('heading', { name: 'Mozzarella cheese: 18 se 24 December' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map(head => head.textContent)).toEqual(['Ginti ka din', 'Pichli ginti', 'Aaya', 'Zaya', 'Recipe se laga',
      'Asal mein laga', 'Hona chahiye tha', 'Gina gaya', 'Farq', 'Farq (Rs)', 'Wajah']);
    expect(cells(second)).toEqual(['21 aur 22 Dec', '1.6', '6', '0.3', '6.4', '7', '2.5', '1.9', '−0.6', '−888', 'Recipe se zyada laga']);
    expect(cells(screen.getByTestId('item-variance-CNT-A')).slice(0, 2)).toEqual(['20 Dec', '2.8system ka stock']);
    expect(cells(screen.getByTestId('item-variance-total'))).toEqual(['Kul', '2.8', '45', '0.9', '43.7', '45', '', '1.9', '−1.3', '−1,924', '']);
    expect(['Recipe se laga', 'Asal mein laga', 'Farq', 'Farq (Rs)'].map(title => screen.getByTestId(`item-variance-card-${title}`).textContent))
      .toEqual(['43.7 kg', '45 kg', '−1.3 kg', '−Rs 1,924']);
    expect(screen.getByText('3.0% recipe ke muqable mein')).toBeInTheDocument();
    expect(screen.getByText('7 din mein')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Item' })).toHaveValue('Mozzarella cheese · CHZ'));
    // The tab of Daily variance stays lit.
    expect(screen.getByRole('link', { name: 'Daily variance' }).className).toContain('border-action');
    expect(getBreadcrumb(ITEM_URL).crumbs.at(-1)).toBe('One item');
  });

  it('goods that went out get their column; counts left out are named, and no first and last figure then', async () => {
    vi.mocked(reportsApi.getItemVariance).mockResolvedValue({ ...ITEM, left_out: 2, rows: [row('A', 'x', { went_out: '1.500000' })],
      totals: { ...ITEM.totals, went_out: '1.500000', opening: null, counted: null } });
    open();
    expect(cells(await screen.findByTestId('item-variance-total'))).toEqual(['Kul', '', '45', '1.5', '0.9', '43.7', '45', '', '', '−1.3', '−1,924', '']);
    expect(screen.getByText(/^2 doosri qism ki ginti yahan nahi dikhayi gayi/)).toBeInTheDocument();
    expect(screen.getByText(/aaya − bahar gaya − zaya/)).toBeInTheDocument();
  });

  it('filters; at most 31 days, in order, not after today; another item from the list; no item or place asks nothing', async () => {
    const user = userEvent.setup();
    const { unmount } = open();
    await screen.findByTestId('item-variance-total');
    await user.selectOptions(screen.getByLabelText('Ginti'), 'Achanak ginti');
    await waitFor(() => expect(lastItem().count_type).toBe('SURPRISE'));
    const asked = vi.mocked(reportsApi.getItemVariance).mock.calls.length;
    for (const [from, message] of [['2026-11-23', 'Zyada se zyada 31 din.'], ['2026-12-25', 'Pehla din aakhri din ke baad nahi ho sakta.'], ['', 'Dono din chunein.']]) {
      fireEvent.change(screen.getByLabelText('Kab se'), { target: { value: from } });
      expect(screen.getByText(message!)).toBeInTheDocument();
    }
    expect(vi.mocked(reportsApi.getItemVariance).mock.calls).toHaveLength(asked);
    fireEvent.change(screen.getByLabelText('Kab se'), { target: { value: '2026-11-24' } });
    await waitFor(() => expect(lastItem().date_from).toBe('2026-11-24'));
    const picker = screen.getByRole('combobox', { name: 'Item' });
    await waitFor(() => expect(picker).toHaveValue('Mozzarella cheese · CHZ'));
    await user.clear(picker);
    await user.type(picker, 'oil');
    await user.click(await screen.findByRole('option', { name: /Oil/ }));
    expect(itemsApi.listItems).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'oil' }));
    await waitFor(() => expect(lastItem().item_id).toBe('id-OIL'));
    expect(screen.getByRole('combobox', { name: 'Item' })).toHaveValue('Oil · OIL');
    unmount();
    vi.mocked(reportsApi.getItemVariance).mockClear();
    open(ITEM_URL);
    expect(screen.getByText('Item aur jagah chunein')).toBeInTheDocument();
    expect(reportsApi.getItemVariance).not.toHaveBeenCalled();
  });

  it('needs both rights; prints with the sums', async () => {
    const { unmount } = open(undefined, ['count.finalise']);
    expect(screen.getByText("You don't have access to Daily variance")).toBeInTheDocument();
    unmount();
    const caught = catchPrint();
    open();
    await screen.findByTestId('item-variance-total');
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(caught.root).toBeDefined());
    expect(caught.root).toHaveTextContent('Daily variance: Mozzarella cheese (kg)');
    expect(caught.root).toHaveTextContent('2.8 (system ka stock)');
    expect(caught.root).toHaveTextContent('Pehli ginti: ');
    expect(caught.root!.querySelector('tfoot')!.style.display).toBe('table-row-group');
    expect(cells(within(caught.root!).getAllByRole('row').at(-1)!)).toEqual(['Kul', '2.8', '45', '0.9', '43.7', '45', '', '1.9', '−1.3', '−1,924', '']);
  });

  it('the texts of days and reasons', () => {
    expect(coveredDays({ day: '2026-12-22', last_day: '2026-12-18' })).toBe('19 se 22 Dec');
    expect(coveredDays({ day: '2026-12-01', last_day: '2026-11-29' })).toBe('30 Nov aur 01 Dec');
    expect(coveredDays({ day: '2026-12-22', last_day: '2026-12-22' })).toBe('22 Dec');
    expect(longRange('2026-11-28', '2026-12-04')).toBe('28 November se 4 December');
    expect(longRange('2026-12-04', '2026-12-04')).toBe('4 December');
    expect(reasonText(row('X', 'x', { difference: '0.000000', reason: null }))).toBe('–');
  });
});
