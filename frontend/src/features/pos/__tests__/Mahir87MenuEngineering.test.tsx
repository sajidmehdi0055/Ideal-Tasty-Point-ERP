import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import type { PermissionCode } from '../../../lib/auth-types';
import { renderWithAuth } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { axis } from '../reports/MenuChart';
import { MenuEngineeringPage } from '../reports/MenuEngineeringPage';
import type { MenuCategory, MenuEngineeringReport, MenuGroup, MenuPlace, MenuRow } from '../reports/menu-engineering-types';
import { wholeRupees } from '../reports/sales-format';
import { DAY } from './pos2-fixtures';

/* Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md): Menu engineering. The Pizza figures are the design's. */

const API = '/api/pos/reports/menu-engineering';
const RANGE = 'from=2026-12-01&to=2026-12-29';
const BOTH: PermissionCode[] = ['pos.report.view', 'item.cost.view'];
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  window.history.replaceState(null, '', '/');
  vi.spyOn(window, 'print').mockImplementation(() => {
    const root = document.getElementById('pos-a4-print');
    printed.push(root?.outerHTML ?? '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const row = (key: string, name: string, size: string | null, quantity: number, price: number, cost: number, group: MenuPlace, change: Partial<MenuRow> = {}): MenuRow => ({
  key, kind: 'ITEM', category_id: 'pizza', category: 'Pizza', name, size, only_size: false, state: 'KNOWN', quantity, sale: `${quantity * price}.00`, price: `${price}.00`, cost: `${cost}.00`,
  cost_pct: ((cost / price) * 100).toFixed(1), profit_each: `${price - cost}.00`, profit: `${quantity * (price - cost)}.00`, share: '8.5', group, previous_group: group, ...change,
});
const none = { cost: null, cost_pct: null, profit_each: null, profit: null, share: null, group: null, previous_group: null } as const;
const PIZZA = [
  row('m', 'Chicken Tikka Pizza', 'Medium', 340, 980, 520, 'STAR'), row('l', 'Chicken Tikka Pizza', 'Large', 210, 1450, 720, 'STAR'), row('s', 'Chicken Tikka Pizza', 'Small', 420, 650, 390, 'SELLS'),
  row('fl', 'Fajita Pizza', 'Large', 95, 1550, 690, 'EARNS', { previous_group: 'NEITHER' }), row('fm', 'Fajita Pizza', 'Medium', 150, 1050, 600, 'NEITHER', { previous_group: 'NEW' }), row('fs', 'Fajita Pizza', 'Small', 120, 690, 410, 'NEITHER', { previous_group: 'NOT_SOLD' }),
];
const OTHERS = [
  row('d', 'Family feast', null, 10, 100, 130, 'ALONE', { kind: 'DEAL', size: 'Deal', category_id: 'deals', category: 'Deals', profit: '-300.00', profit_each: '-30.00', share: '-0.1', previous_group: null }),
  row('k', 'Chicken Karahi', 'Regular', 65, 1100, 1, 'STAR', { ...none, category_id: 'karahi', category: 'Karahi', only_size: true, state: 'NO_RECIPE' }),
  row('r', 'Egg rice', 'Full', 5, 200, 1, 'STAR', { ...none, category_id: 'karahi', category: 'Karahi', state: 'NO_RATE' }),
];
const category = (key: string, name: string, change: Partial<MenuCategory> = {}): MenuCategory => ({
  key, name, items: 6, quantity: 1335, sale: '1298250.00', cost: '696550.00', cost_pct: '53.7', profit: '601700.00', share: '100.0', profit_each: '450.71', counts: { STAR: 2, SELLS: 1, EARNS: 1, NEITHER: 2, ALONE: 0 },
  sells_from: 156, earns_from: '450.71', ...change,
});
function answer(params: URLSearchParams, change: Partial<MenuEngineeringReport> = {}): MenuEngineeringReport {
  const [id, group] = [params.get('category_id'), params.get('group')];
  const rows = [...PIZZA, ...OTHERS].filter(x => (id === null || x.category_id === id) && (group === null || (x.group ?? 'APART') === group));
  const apart = rows.filter(x => x.group === null);
  return {
    view: params.get('view') as 'summary', from: '2026-12-01', to: '2026-12-29', order_type: null, category_id: id, group: group as MenuGroup | null, days: 29, open: false,
    category_options: [{ id: 'pizza', name: 'Pizza' }, { id: 'karahi', name: 'Karahi' }], previous: { from: '2026-11-02', to: '2026-11-30', days: 29, wanted: 29 },
    totals: { quantity: 1345, sale: '1299250.00', cost: '697850.00', cost_pct: '53.7', profit: '601400.00', share: '100.0', profit_each: '447.14', profit_pct: '46.3', items: rows.length - apart.length,
      no_recipe: apart.filter(x => x.state === 'NO_RECIPE').length, no_rate: apart.filter(x => x.state === 'NO_RATE').length },
    groups: (['STAR', 'SELLS', 'EARNS', 'NEITHER', 'ALONE'] as const).map(key => { const own = rows.filter(x => x.group === key); return { key, items: own.length, profit: '309700.00', share: '50.3', rows: own.map(x => x.key) }; }),
    categories: [category('pizza', 'Pizza'), category('deals', 'Deals', { items: 1, profit: '-300.00', profit_each: '-30.00', share: '-0.1', counts: { STAR: 0, SELLS: 0, EARNS: 0, NEITHER: 0, ALONE: 1 }, earns_from: '0.00', sells_from: 7 })].filter(x => id === null || x.key === id),
    rows, apart: { items: apart.length, sale: '155500.00' }, addons: { sale: '900.00', cost: '400.00', profit: '500.00', without_cost: 0, rows: [{ key: 'a', name: 'Cheese' }] }, item_sale: '1455650.00', tax: '0.00', server_time: 'now', ...change,
  };
}
const stub = (change: Partial<MenuEngineeringReport> = {}) => stubApi({
  'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-29' }]),
  [`GET ${API}`]: (call: { url: URL }) => json(answer(call.url.searchParams, change)),
  [`GET ${API}.csv`]: () => new Response('x', { headers: { 'content-disposition': 'attachment; filename="menu.csv"' } }),
});
const open = (query: string, permissions = BOTH) => renderWithAuth(<MenuEngineeringPage />, { route: `/pos/reports/menu-engineering${query}`, permissions });
const last = (api: ReturnType<typeof stubApi>, path = API) => Object.fromEntries(api.calls('GET', path).at(-1)!.url.searchParams);
const table = (name: string) => screen.getByRole('table', { name });
const lines = (name: string) => [...table(name).querySelectorAll('tbody tr')].map(tr => [...tr.children].map(cell => cell.textContent?.trim()));
const heads = (name: string) => within(table(name)).getAllByRole('columnheader').map(cell => cell.textContent);
const field = (name: string) => screen.getByRole('combobox', { name });

describe('the tax of the bills (contract 10, T-6, T-7)', () => {
  const VIEWS = [`?view=summary&${RANGE}`, `?view=summary&${RANGE}&category_id=pizza`, `?view=items&${RANGE}`];
  it.each(VIEWS)('%s: one line on the page and its print when there was some', async query => {
    stub({ item_sale: '2000.00', tax: '204.50' });
    open(query);
    const line = 'Item sale Rs 2,000.00 − bill ka tax Rs 204.50 = Rs 1,795.50 (poori report)';
    expect((await screen.findByTestId('tax-note')).textContent).toBe(line);
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed.at(-1)).toContain(line));
  });
  it.each(VIEWS)('%s: no line without', async query => {
    stub();
    open(query);
    await screen.findByTestId('rule-note');
    expect(screen.queryByTestId('tax-note')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed.at(-1)).toContain('Yeh hisaab kaise bana'));
    expect(printed.at(-1)).not.toContain('bill ka tax');
  });
});

describe('Khulasa', () => {
  it('opens on this month: the cards, the four groups, the categories, the items apart, the add-ons and the notes', async () => {
    const api = stub();
    open('');
    expect(await screen.findByText('Tue 1 se Tue 29 Dec 2026 · 29 din · 9 items')).toBeInTheDocument();
    expect(last(api)).toEqual({ view: 'summary', from: '2026-12-01', to: '2026-12-29' });
    expect(screen.getByTestId('kpi-Sale')).toHaveTextContent('Rs 1,299,250jin items ki recipe hai');
    expect(screen.getByTestId('kpi-Khane ki lagat')).toHaveTextContent('Rs 697,85053.7% sale');
    expect(screen.getByTestId('kpi-Munafa')).toHaveTextContent('Rs 601,40046.3% sale');
    expect(screen.getByTestId('kpi-Items')).toHaveTextContent('7+ 2 baghair recipe');
    expect(screen.getByRole('region', { name: 'Star' })).toHaveTextContent('2 items · munafa Rs 309,700 · 50.3%Zyada bikta hai aur achha kamata hai. Aise hi rakhein.');
    expect(heads('Star')).toEqual(['Item', 'Bika', 'Bachat fi item', 'Munafa Rs']);
    expect(lines('Star')).toEqual([['Chicken Tikka Pizza · Medium', '340', '460', '156,400'], ['Chicken Tikka Pizza · Large', '210', '730', '153,300']]);
    // The only item of its category (PKQ-360) is in no box: a line and a column of their own.
    expect(lines('Bikta hai, munafa kam')).toEqual([['Chicken Tikka Pizza · Small', '420', '260', '109,200']]);
    expect(screen.queryByRole('region', { name: 'Muqabla nahi' })).not.toBeInTheDocument();
    expect(screen.getByTestId('alone')).toHaveTextContent('Muqabla nahi1 item (munafa Rs 309,700) apni category mein muqable ke liye akela hai, is liye kisi khane mein nahi.');
    expect(within(screen.getByTestId('alone')).getByRole('link')).toHaveAttribute('href', `/pos/reports/menu-engineering?view=items&${RANGE}&group=ALONE`);
    expect(heads('Category ke hisaab se').slice(-2)).toEqual(['Dono kam', 'Muqabla nahi']);
    expect(within(table('Star')).getByRole('link', { name: 'Chicken Tikka Pizza · Large' })).toHaveAttribute('href', '/stock/reports/food-cost?search=Chicken+Tikka+Pizza');
    expect(lines('Category ke hisaab se')).toEqual([['Pizza', '6', '1,335', '1,298,250', '53.7', '601,700', '100.0', '451', '2', '1', '1', '2', '0'],
      ['Deals', '1', '1,335', '1,298,250', '53.7', '−300', '−0.1', '−30', '0', '0', '0', '0', '1']]);
    expect([...table('Category ke hisaab se').querySelectorAll('tfoot th, tfoot td')].map(x => x.textContent)).toEqual(['Total', '7', '1,345', '1,299,250', '53.7', '601,400', '100', '447', '2', '1', '1', '2', '1']);
    expect(screen.getByTestId('no-recipe')).toHaveTextContent('Recipe nahi2 items (sale Rs 155,500) ki recipe poori nahi likhi ya kisi cheez ka rate nahi, is liye un ka munafa nahi nikal sakta');
    expect(within(screen.getByTestId('no-recipe')).getByRole('link')).toHaveAttribute('href', `/pos/reports/menu-engineering?view=items&${RANGE}&group=APART`);
    expect(screen.getByTestId('addons')).toHaveTextContent('sale Rs 900 · lagat Rs 400 · munafa Rs 500.');
    expect(screen.getByTestId('rule-note')).toHaveTextContent('Discount (bill ya item ka), delivery charge aur tax is mein nahi.');
    expect(screen.getByTestId('rule-note')).toHaveTextContent('nuqsan mein bikne wala item kabhi Star nahi hota');
    expect(screen.getByTestId('cost-note')).toHaveTextContent('bikne wale din ki nahi; pichli muddat bhi isi lagat se hai');
    expect(screen.getByTestId('category-note')).toBeInTheDocument();
  });

  it('add-ons without a complete recipe: no profit; nothing apart: no line; an empty group says so', async () => {
    stub({ addons: { sale: '900.00', cost: null, profit: null, without_cost: 2, rows: [{ key: 'a', name: 'Cheese' }] }, apart: { items: 0, sale: '0.00' },
      totals: { ...answer(new URLSearchParams()).totals, no_recipe: 0, no_rate: 0 }, groups: answer(new URLSearchParams()).groups.map(x => (x.key === 'EARNS' ? { ...x, items: 0, profit: '0.00', rows: [] } : x)) });
    open(`?view=summary&${RANGE}`);
    expect(await screen.findByTestId('addons')).toHaveTextContent('sale Rs 900. 2 add-on ki recipe poori nahi, is liye un ka munafa nahi nikal sakta.');
    expect(screen.queryByTestId('no-recipe')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Munafa hai, bikta kam' })).toHaveTextContent('Koi item nahi.');
  });

  it('a category opens its chart: every item, the two lines of the server, its table; print has it without links', async () => {
    const api = stub();
    open(`?view=summary&${RANGE}`);
    await userEvent.click(await screen.findByRole('link', { name: 'Pizza' }));
    expect(await screen.findByRole('img', { name: 'Pizza: kitna bika aur fi item kitni bachat' })).toBeInTheDocument();
    expect(last(api)).toEqual({ view: 'summary', from: '2026-12-01', to: '2026-12-29', category_id: 'pizza' });
    expect(field('Category')).toHaveValue('pizza');
    expect(screen.getByText('Tue 1 se Tue 29 Dec 2026 · 29 din · Pizza')).toBeInTheDocument();
    // The scale of the design: 0 to 500 across, 0 to 1,000 up; 156 and 451 are the lines.
    expect(Number(screen.getByTestId('sells-line').getAttribute('x1'))).toBeCloseTo(70 + (156 / 500) * 990, 1);
    expect(Number(screen.getByTestId('earns-line').getAttribute('y1'))).toBeCloseTo(410 - (450.71 / 1000) * 390, 1);
    for (const x of PIZZA) {
      const point = screen.getByTestId(`point-${x.key}`);
      expect(Number(point.querySelector('circle')!.getAttribute('cx'))).toBeCloseTo(70 + (x.quantity / 500) * 990, 1);
      expect(Number(point.querySelector('circle')!.getAttribute('cy'))).toBeCloseTo(410 - (Number(x.profit_each) / 1000) * 390, 1);
      expect(point.querySelector('text')).toHaveTextContent(`${x.name} · ${x.size}`);
    }
    expect(screen.getByTestId('lines-note')).toHaveTextContent('Khari line = 156 bikna (category ki ausat ka 70%). Leti line = Rs 451 fi item bachat (category ki ausat).');
    expect(heads('Pizza ke items')).toEqual(['Item', 'Bika', 'Ausat qeemat', 'Lagat fi item', 'Lagat %', 'Bachat fi item', 'Sale Rs', 'Munafa Rs', '% munafa', 'Kahan hai', 'Pichli muddat']);
    expect(lines('Pizza ke items')[0]).toEqual(['Chicken Tikka Pizza · Medium', '340', '980', '520', '53.1', '460', '333,200', '156,400', '8.5', 'Star', 'Star']);
    expect(screen.queryByTestId('kpi-Sale')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('<svg');
    expect(printed[0]).not.toContain('<a ');
    expect(printed[0]).toContain('Category aaj ke menu ke mutabiq hai');
  });

  it('a category at a loss: its item below the zero line, on which the line of good profit lies, and the note says why; a category without any known cost has no chart', async () => {
    const deal = OTHERS[0]!;
    stub({ rows: [{ ...deal, group: 'SELLS' }, { ...deal, key: 'd2', name: 'Office deal', group: 'SELLS' }],
      categories: [category('deals', 'Deals', { items: 2, profit: '-600.00', profit_each: '-30.00', earns_from: '0.00', sells_from: 7 })] });
    const first = open(`?view=summary&${RANGE}&category_id=deals`);
    const zero = Number((await screen.findByTestId('zero-line')).getAttribute('y1'));
    expect(Number(screen.getByTestId('point-d').querySelector('circle')!.getAttribute('cy'))).toBeGreaterThan(zero);
    expect(Number(screen.getByTestId('earns-line').getAttribute('y1'))).toBeCloseTo(zero, 5);
    expect(screen.getByTestId('lines-note')).toHaveTextContent('Leti line = Rs 0 fi item bachat (category ki ausat nuqsan mein hai, aur nuqsan achha munafa nahi).');
    first.unmount();
    stub();
    open(`?view=summary&${RANGE}&category_id=karahi`);
    expect(await screen.findByText(/Is category ke kisi item ki lagat maloom nahi/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(lines('Karahi ke items').map(x => x[9])).toEqual(['Recipe nahi', 'Rate nahi']);
  });

  it('a category with one item to compare: a sentence in place of the chart, "Muqabla nahi" in its table, its loss in red', async () => {
    stub();
    open(`?view=summary&${RANGE}&category_id=deals`);
    expect(await screen.findByTestId('alone-category')).toHaveTextContent('Is category mein muqable ke liye ek hi item hai, is liye naqsha nahi banta.');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(lines('Deals ke items')[0]![9]).toBe('Muqabla nahimuqable ke liye is category mein ek hi item hai');
    expect(within(table('Deals ke items')).getByText('−300')).toHaveClass('text-danger-700');
    expect(within(table('Deals ke items')).queryByRole('link', { name: /Family feast/ })).not.toBeInTheDocument();
  });
});

describe('the boxes and the chart after the review', () => {
  const many = Array.from({ length: 7 }, (_, index) => row(`n${index}`, `Item ${index + 1}`, null, 10, 100, 10 + index, 'STAR', { only_size: true }));
  const starOnly = (rows: MenuRow[]): Partial<MenuEngineeringReport> => ({ rows, groups: answer(new URLSearchParams()).groups.map(x => ({ ...x, items: x.key === 'STAR' ? rows.length : 0, rows: x.key === 'STAR' ? rows.map(y => y.key) : [] })) });

  it('a box shows five, the link opens the list of its group with the days and the order type; print has the count; the heading is the whole group', async () => {
    stub(starOnly(many));
    const first = open(`?view=summary&${RANGE}&order_type=DELIVERY`);
    await screen.findByRole('table', { name: 'Star' });
    expect(lines('Star').map(x => x[0])).toEqual(['Item 1', 'Item 2', 'Item 3', 'Item 4', 'Item 5']);
    expect(screen.getByRole('region', { name: 'Star' })).toHaveTextContent('7 items · munafa Rs 309,700 · 50.3%');
    const href = screen.getByRole('link', { name: 'Sab 7 dekhein' }).getAttribute('href')!;
    expect(Object.fromEntries(new URL(href, 'http://x').searchParams)).toEqual({ view: 'items', from: '2026-12-01', to: '2026-12-29', order_type: 'DELIVERY', group: 'STAR' });
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('Kul 7 items; yahan pehle 5, munafe ke hisaab se.');
    expect(printed[0]).toContain('Item 5');
    expect(printed[0]).not.toContain('Item 6');
    expect(printed[0]).not.toContain('dekhein</a>');
    first.unmount();
    stub(starOnly(many.slice(0, 5)));
    open(`?view=summary&${RANGE}`);
    await screen.findByRole('table', { name: 'Star' });
    expect(lines('Star')).toHaveLength(5);
    expect(screen.queryByTestId('more-STAR')).not.toBeInTheDocument();
  });

  it('long figures of the upright axis stay clear of its title and of the plot', async () => {
    stub({ rows: [row('big', 'Bara nuqsan', null, 10, 100, 1, 'STAR', { category_id: 'deals', category: 'Deals', profit_each: '-48000.00' })],
      categories: [category('deals', 'Deals', { earns_from: '-48000.00', sells_from: 7 })] });
    open(`?view=summary&${RANGE}&category_id=deals`);
    const text = await screen.findByText('−50,000');
    const right = Number(text.getAttribute('x'));
    expect(right - text.textContent!.length * 7.4).toBeGreaterThanOrEqual(23);
    expect(right).toBeLessThan(Number(screen.getByTestId('earns-line').getAttribute('x1')));
  });
});

describe('Items ki list', () => {
  it('every row with its category, what is not known as a dash, and where it was before', async () => {
    stub();
    open(`?view=items&${RANGE}`);
    await screen.findByRole('table', { name: 'Sab items' });
    const all = lines('Sab items');
    expect(all).toHaveLength(9);
    expect(all.map(x => x[11])).toEqual(['Star', 'Star', 'Bikta hai, munafa kam', 'Dono kam', 'Naya item', 'Nahi bika', '—', '—', '—']);
    expect(all[7]).toEqual(['Chicken Karahi', 'Karahi', '65', '1,100', '—', '—', '—', '71,500', '—', '—', 'Recipe nahi', '—']);
    expect(screen.getByTestId('list-total')).toHaveTextContent('7 items · sale Rs 1,299,250 · munafa Rs 601,400, aur 2 items alag (sale Rs 155,500)');
    expect(screen.getByTestId('list-total')).toHaveTextContent('"Pichli muddat" = itne hi din pehle woh item kahan tha: Mon 2 se Mon 30 Nov 2026.');
  });

  it.each([[{ from: '2026-11-30', to: '2026-11-30', days: 1, wanted: 29 }, 'is se pehle sirf 1 din mile (29 chahiye thay)'], [null, '"Pichli muddat" khali hai: is se pehle koi business day nahi.']])(
    'fewer days before, or none', async (previous, text) => {
      stub({ previous });
      open(`?view=items&${RANGE}`);
      expect(await screen.findByTestId('list-total')).toHaveTextContent(text);
    });

  it('the filters go to the server, the address and the CSV; the group belongs to the list only', async () => {
    const api = stub();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    open(`?view=summary&${RANGE}`);
    await screen.findByTestId('kpi-Sale');
    expect(screen.queryByRole('combobox', { name: 'Kahan hai' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Items ki list' }));
    await screen.findByRole('table', { name: 'Sab items' });
    expect(within(field('Category')).getAllByRole('option').map(x => x.textContent)).toEqual(['Sab', 'Pizza', 'Karahi', 'Deals']);
    expect(within(field('Kahan hai')).getAllByRole('option').map(x => x.textContent)).toEqual(['Sab', 'Star', 'Bikta hai, munafa kam', 'Munafa hai, bikta kam', 'Dono kam', 'Muqabla nahi', 'Recipe nahi']);
    await userEvent.selectOptions(field('Kahan hai'), 'Muqabla nahi');
    await userEvent.selectOptions(field('Category'), 'Deals');
    await userEvent.selectOptions(field('Order type'), 'Delivery');
    const asked = { view: 'items', from: '2026-12-01', to: '2026-12-29', order_type: 'DELIVERY', category_id: 'deals', group: 'ALONE' };
    await waitFor(() => expect(last(api)).toEqual(asked));
    await waitFor(() => expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual(asked));
    await screen.findByRole('table', { name: 'Deals · Muqabla nahi' });
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(last(api, `${API}.csv`)).toEqual(asked));
    await userEvent.click(screen.getByRole('button', { name: 'Khulasa' }));
    const { group: _group, ...summary } = asked;
    void _group;
    await waitFor(() => expect(last(api)).toEqual({ ...summary, view: 'summary' }));
  });
});

describe('states and access', () => {
  it('no business day, nothing sold, an error', async () => {
    stub({ days: 0, rows: [] });
    const first = open(`?view=summary&${RANGE}`);
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    first.unmount();
    stub({ rows: [] });
    const second = open(`?view=summary&${RANGE}`);
    expect(await screen.findByText('In dinon mein koi item nahi bika.')).toBeInTheDocument();
    second.unmount();
    stubApi({ 'GET /api/pos/days': () => json([DAY]), [`GET ${API}`]: () => new Response('{}', { status: 500 }) });
    open(`?view=summary&${RANGE}`);
    expect(await screen.findByText('Menu engineering nahi ban saki')).toBeInTheDocument();
  });

  it('both permissions, on the page and in the menu, after Discounts; never a kitchen login', async () => {
    const api = stub();
    for (const permissions of [['pos.report.view'], ['item.cost.view'], []] as PermissionCode[][]) {
      const page = open(`?${RANGE}`, permissions);
      expect(await screen.findByText("You don't have access to Menu engineering")).toBeInTheDocument();
      page.unmount();
      expect(navSectionsFor(permissions, 'MANAGER').flatMap(x => x.items).some(x => x.label === 'Menu engineering')).toBe(false);
    }
    renderWithAuth(<MenuEngineeringPage />, { route: '/pos/reports/menu-engineering', permissions: BOTH, role: 'KITCHEN' });
    expect(await screen.findByText("You don't have access to Menu engineering")).toBeInTheDocument();
    expect(api.calls('GET', API)).toHaveLength(0);
    expect(navSectionsFor(BOTH, 'KITCHEN').flatMap(x => x.items).some(x => x.label === 'Menu engineering')).toBe(false);
    const sale = navSectionsFor(BOTH, 'MANAGER').find(x => x.label === 'Sale reports')!.items.map(x => x.label);
    expect(sale[sale.indexOf('Discounts') + 1]).toBe('Menu engineering');
    expect(getBreadcrumb('/pos/reports/menu-engineering')).toEqual({ title: 'Menu engineering', crumbs: ['Sale reports', 'Menu engineering'] });
  });
});

it('the axis has round steps from 0, or from below a loss; an average of a loss is rounded away from zero', () => {
  expect(axis(0, 420, true)).toEqual([0, 100, 200, 300, 400, 500]);
  expect(axis(260, 860)).toEqual([0, 200, 400, 600, 800, 1000]);
  expect(axis(-31, 168)).toEqual([-50, 0, 50, 100, 150, 200]);
  expect(axis(0, 1, true)).toEqual([0, 1]);
  expect(axis(-5, -5)).toEqual([-5, -4, -3, -2, -1, 0]);
  expect([wholeRupees('-150.00'), wholeRupees('-0.50'), wholeRupees('450.71'), wholeRupees('0.49')]).toEqual(['−150', '−1', '451', '0']);
});
