import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useParams } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { KITCHEN_CODES } from '../../../../test/permissions';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { firstAllowedPath } from '../../../../app/shell/HomeRedirect';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS, LOWER, MAIN, location } from '../../__tests__/fixtures';
import { CHICKEN, ITEMS, RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { NewCountPage } from '../NewCountPage';
import { StockCountPage } from '../StockCountPage';
import { StockCountsPage } from '../StockCountsPage';
import { COUNTER, COUNTING, count, DAY, FINALISER, FINALISER_RS, HIDDEN_TEXT, line, summary, T } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

/* Mahir 4.7 frontend: Closing Inventory list, Nayi ginti, count sheet (docs/engineering/mahir-4.7-closing-contract.md 5.1, 6; design docs/design/mahir-4.7). */

function CountPageProbe() {
  const { id } = useParams();
  return <p>Count page {id}</p>;
}

function renderList(permissions: string[] = COUNTER, route = '/stock/counts', role: 'OWNER' | 'STORE_KEEPER' | 'KITCHEN' = 'STORE_KEEPER') {
  const user = role === 'KITCHEN'
    ? fakeUser('KITCHEN', { permissions, kitchen_location: { id: LOWER.id, name: LOWER.name } })
    : fakeUser(role, { permissions });
  return renderWithAuth(
    <Routes>
      <Route path="/stock/counts" element={<StockCountsPage />} />
      <Route path="/stock/counts/new" element={<NewCountPage />} />
      <Route path="/stock/counts/:id" element={<CountPageProbe />} />
    </Routes>,
    { route, user },
  );
}

function renderCount(permissions: string[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/stock/counts/:id" element={<StockCountPage />} />
    </Routes>,
    { route: '/stock/counts/cnt-1', permissions },
  );
}

const LIST = [
  summary('cnt-1', 'CNT-000007', 'COUNTING'),
  summary('cnt-2', 'CNT-000006', 'SUBMITTED', { counted_line_count: 2, count_type: 'SURPRISE' }),
  summary('cnt-3', 'CNT-000005', 'FINALISED', { counted_line_count: 2, count_type: null, business_date: null }),
];
const LIST_RS = [
  LIST[0]!,
  { ...LIST[1]!, difference_line_count: 2, short_value: '-2340.00', over_value: '180.00', value_estimated: true },
  { ...LIST[2]!, difference_line_count: 1, short_value: '0.00', over_value: '95.00', value_estimated: false },
];

describe('Closing Inventory (Mahir 4.7)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(api.listCounts).mockResolvedValue(LIST);
    vi.mocked(api.listPendingTransfersIn).mockResolvedValue([]);
    vi.mocked(api.getDailyList).mockResolvedValue([
      { item_id: RICE.id, item_code: RICE.item_code, item_name: RICE.item_name, base_uom: 'KG', active: true },
      { item_id: CHICKEN.id, item_code: CHICKEN.item_code, item_name: CHICKEN.item_name, base_uom: 'KG', active: false },
    ]);
    vi.mocked(api.getClosingDay).mockResolvedValue(DAY);
    vi.mocked(itemsApi.listItems).mockImplementation(async query => {
      const term = (query?.search ?? '').toLowerCase();
      return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
    });
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe('navigation', () => {
    const labels = (codes: string[], role?: Parameters<typeof navSectionsFor>[1]) => navSectionsFor(codes, role).flatMap(section => section.items.map(item => item.label));
    it('Closing Inventory with count.view, Daily reconciliation with count.finalise, Variance reasons with count.reason.manage; breadcrumbs', () => {
      expect(labels(COUNTER)).toContain('Closing Inventory');
      expect(labels(COUNTER)).not.toContain('Daily reconciliation');
      expect(labels(['item.view', 'location.view'])).not.toContain('Closing Inventory');
      expect(labels(FINALISER)).toContain('Daily reconciliation');
      expect(labels(FINALISER)).not.toContain('Variance reasons');
      expect(labels([...FINALISER, 'count.reason.manage'])).toContain('Variance reasons');
      expect(getBreadcrumb('/stock/counts')).toEqual({ title: 'Closing Inventory', crumbs: ['Store', 'Closing Inventory'] });
      expect(getBreadcrumb('/stock/counts/new').crumbs).toEqual(['Store', 'Closing Inventory', 'New count']);
      expect(getBreadcrumb('/stock/counts/cnt-1').crumbs).toEqual(['Store', 'Closing Inventory', 'Count']);
      expect(getBreadcrumb('/stock/count-day')).toEqual({ title: 'Daily reconciliation', crumbs: ['Store', 'Daily reconciliation'] });
      expect(getBreadcrumb('/stock/counts/daily-list').crumbs).toEqual(['Store', 'Closing Inventory', 'Daily count list']);
      expect(getBreadcrumb('/stock/count-reasons').title).toBe('Variance reasons');
    });

    it("Kitchen's starting codes now show Closing Inventory in its Stock menu; its landing screen does not change", () => {
      expect(KITCHEN_CODES).toEqual(expect.arrayContaining(['count.view', 'count.enter']));
      expect(labels(KITCHEN_CODES, 'KITCHEN')).toContain('Closing Inventory');
      expect(labels(KITCHEN_CODES, 'KITCHEN')).not.toContain('Daily reconciliation');
      expect(firstAllowedPath(KITCHEN_CODES, 'KITCHEN')).not.toBe('/stock/counts');
    });
  });

  describe('list', () => {
    it('shows the no-access state without count.view and requests nothing', () => {
      renderList(['item.view', 'location.view']);
      expect(screen.getByText("You don't have access to Closing Inventory")).toBeInTheDocument();
      expect(api.listCounts).not.toHaveBeenCalled();
    });

    it('a counter sees number, day, type, lines counted / total — never Rs, no strip, no "Dekhein aur post karein"', async () => {
      renderList(COUNTER);
      const row = await screen.findByTestId('count-row-cnt-1');
      expect(row).toHaveTextContent('CNT-000007');
      expect(row).toHaveTextContent('10 Dec');
      expect(row).toHaveTextContent('Roz ki');
      expect(row).toHaveTextContent('1 / 2');
      expect(row).toHaveTextContent('Ginti chal rahi');
      expect(screen.getByTestId('count-row-cnt-2')).toHaveTextContent('Achanak');
      expect(screen.getByTestId('count-row-cnt-3')).toHaveTextContent('Purani ginti');
      const table = screen.getByRole('table', { name: 'Closing counts' });
      expect(table).not.toHaveTextContent(/Kam Rs|Zyada Rs/);
      expect(screen.queryByRole('link', { name: /Dekhein aur post karein/ })).not.toBeInTheDocument();
      expect(api.getClosingDay).not.toHaveBeenCalled();
      expect(screen.getByRole('link', { name: 'New count' })).toHaveAttribute('href', '/stock/counts/new');
      expect(screen.queryByRole('link', { name: 'Roz ki list' })).not.toBeInTheDocument();
    });

    it('"New count" only with count.enter', async () => {
      renderList(['item.view', 'location.view', 'count.view']);
      await screen.findByTestId('count-row-cnt-1');
      expect(screen.queryByRole('link', { name: 'New count' })).not.toBeInTheDocument();
    });

    it('an Owner with cost sees Kam Rs / Zyada Rs as sent ("≈" for a waiting count), "Dekhein aur post karein", the "Aaj ginti nahi hui" strip and the daily list link', async () => {
      vi.mocked(api.listCounts).mockResolvedValue(LIST_RS);
      renderList(FINALISER_RS, '/stock/counts', 'OWNER');
      const waiting = await screen.findByTestId('count-row-cnt-2');
      expect(waiting).toHaveTextContent('≈ − 2,340');
      expect(waiting).toHaveTextContent('≈ + 180');
      expect(within(waiting).getByRole('link', { name: 'Dekhein aur post karein CNT-000006' })).toHaveAttribute('href', '/stock/counts/cnt-2');
      expect(screen.getByTestId('count-row-cnt-3')).toHaveTextContent('+ 95');
      expect(screen.getByTestId('count-row-cnt-1')).toHaveTextContent('–');
      const strip = await screen.findByRole('status');
      expect(strip).toHaveTextContent('ginti nahi hui: Freezer 1, Freezer 2.');
      expect(within(strip).getByRole('link', { name: 'Abhi ginti shuru karein' })).toHaveAttribute('href', '/stock/counts/new');
      expect(api.getClosingDay).toHaveBeenCalledWith({ date_from: expect.any(String), date_to: expect.any(String) });
      expect(screen.getByRole('link', { name: 'Roz ki list' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Daily reconciliation' })).toHaveAttribute('href', '/stock/count-day');
    });

    it('CSV (Excel) asks the server\'s export with the same filters; COUNT_EXPORT_TOO_LARGE is said plainly', async () => {
      vi.mocked(api.downloadCountsCsv).mockRejectedValue(new ApiError(400, 'COUNT_EXPORT_TOO_LARGE', 'too large', undefined, { error: 'COUNT_EXPORT_TOO_LARGE', max_rows: 5000 }));
      renderList(COUNTER);
      await screen.findByTestId('count-row-cnt-1');
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Qisam' }), 'SURPRISE');
      await userEvent.click(screen.getByRole('button', { name: /CSV \(Excel\)/ }));
      expect(api.downloadCountsCsv).toHaveBeenCalledWith({ business_date: undefined, location_id: undefined, count_type: 'SURPRISE', status: undefined });
      expect(await screen.findByText(/File bohat bari ban rahi hai/)).toBeInTheDocument();
    });

    it('a finaliser without item.cost.view gets no Rs columns', async () => {
      renderList(FINALISER, '/stock/counts', 'OWNER');
      await screen.findByTestId('count-row-cnt-2');
      expect(screen.getByRole('table', { name: 'Closing counts' })).not.toHaveTextContent(/Kam Rs|Zyada Rs/);
    });

    it('the filters go to the server (Din, Location, Qisam, Halat)', async () => {
      renderList(COUNTER);
      await screen.findByTestId('count-row-cnt-1');
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Qisam' }), 'DAILY');
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Halat' }), 'SUBMITTED');
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Location' }), MAIN.id);
      await waitFor(() =>
        expect(api.listCounts).toHaveBeenLastCalledWith({ business_date: undefined, location_id: MAIN.id, count_type: 'DAILY', status: 'SUBMITTED' }),
      );
    });

    it('a ledger link (?q=CNT-…) shows that count; "Sab dikhayein" clears it', async () => {
      renderList(COUNTER, '/stock/counts?q=CNT-000006');
      expect(await screen.findByTestId('count-row-cnt-2')).toBeInTheDocument();
      expect(screen.queryByTestId('count-row-cnt-1')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Sab dikhayein' }));
      expect(await screen.findByTestId('count-row-cnt-1')).toBeInTheDocument();
    });

    it('shows an error state with retry, and the empty state', async () => {
      vi.mocked(api.listCounts).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
      renderList();
      expect(await screen.findByText("Couldn't load the counts")).toBeInTheDocument();
      vi.mocked(api.listCounts).mockResolvedValue([]);
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('Abhi koi ginti nahi')).toBeInTheDocument();
    });

    it('a Kitchen login is offered only its kitchen and freezers in the Location filter', async () => {
      const lowerFreezer = location('loc-lf-a', 'Lower Freezer A', 'FREEZER', LOWER.id);
      vi.mocked(stockApi.listLocations).mockResolvedValue([...LOCATIONS, lowerFreezer]);
      renderList(COUNTER, '/stock/counts', 'KITCHEN');
      await screen.findByTestId('count-row-cnt-1');
      const offered = within(screen.getByRole('combobox', { name: 'Location' })).getAllByRole('option').map(option => option.textContent);
      expect(offered).toEqual(['Sab', 'Lower Kitchen', 'Lower Freezer A · Lower Kitchen', 'Lower Kitchen Freezer B · Lower Kitchen']);
    });
  });

  describe('New count', () => {
    it('a "Roz ki" count of the daily list for today: warns about transfers on the way, sends type, date and use_daily_list, opens the count', async () => {
      vi.mocked(api.listPendingTransfersIn).mockResolvedValue([{ id: 't-9', transfer_number: 'TR-000311', from_location_name: 'Second Store', created_at: T }]);
      vi.mocked(api.startCount).mockResolvedValue({ ...COUNTING, id: 'cnt-9' });
      renderList(COUNTER, '/stock/counts/new');
      const select = await screen.findByRole('combobox', { name: 'Location' });
      expect(within(select).queryByRole('option', { name: 'Old Store' })).not.toBeInTheDocument();
      await userEvent.selectOptions(select, MAIN.id);
      expect(await screen.findByRole('heading', { name: /^New count: Main Store, / })).toBeInTheDocument();
      expect(await screen.findByRole('status')).toHaveTextContent('Main Store ke liye 1 transfer abhi raaste mein hai (TR-000311)');
      expect(await screen.findByRole('option', { name: 'Location ki roz wali list (1)' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Qisam' })).toHaveValue('DAILY');
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      expect(api.startCount).toHaveBeenCalledWith({ location_id: MAIN.id, count_type: 'DAILY', business_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), use_daily_list: true });
      expect(await screen.findByText('Count page cnt-9')).toBeInTheDocument();
    });

    it('"Achanak" is for today only; chosen items need at least one item and send item_ids', async () => {
      vi.mocked(api.startCount).mockResolvedValue(COUNTING);
      renderList(COUNTER, '/stock/counts/new');
      await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Qisam' }), 'SURPRISE');
      expect(screen.getByRole('combobox', { name: 'Din' })).toBeDisabled();
      expect(within(screen.getByRole('combobox', { name: 'Din' })).getAllByRole('option')).toHaveLength(1);
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Items' }), 'SELECTED');
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      expect(await screen.findByText('Kam az kam ek item chunein, ya "Saare items".')).toBeInTheDocument();
      expect(api.startCount).not.toHaveBeenCalled();
      await userEvent.type(screen.getByRole('combobox', { name: 'Item' }), 'Rice');
      await userEvent.click(await screen.findByRole('option', { name: /Basmati Rice/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Jodein' }));
      expect(screen.getByRole('list', { name: 'Ginne wale items' })).toHaveTextContent('Basmati Rice');
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      const body = vi.mocked(api.startCount).mock.calls[0]![0];
      expect(body).toEqual({ location_id: MAIN.id, count_type: 'SURPRISE', business_date: expect.any(String), item_ids: [RICE.id] });
      expect(body.use_daily_list).toBeUndefined();
    });

    it('a LIST start names the items the server left out (skipped)', async () => {
      vi.mocked(api.startCount).mockResolvedValue({ ...COUNTING, id: 'cnt-9', count_number: 'CNT-000009', skipped: [{ item_id: CHICKEN.id, item_name: 'Chicken' }] });
      renderList(COUNTER, '/stock/counts/new');
      await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
      await screen.findByRole('option', { name: 'Location ki roz wali list (1)' });
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      expect(await screen.findByText('CNT-000009 shuru ho gayi; 1 item list se nahi aaye')).toBeInTheDocument();
      expect(screen.getByText(/Chicken: yahan stock record nahi/)).toBeInTheDocument();
    });

    it('"Saare items" sends neither item_ids nor use_daily_list (scope ALL)', async () => {
      vi.mocked(api.startCount).mockResolvedValue(COUNTING);
      renderList(COUNTER, '/stock/counts/new');
      await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Items' }), 'ALL');
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      expect(api.startCount).toHaveBeenCalledWith({ location_id: MAIN.id, count_type: 'DAILY', business_date: expect.any(String) });
    });

    it('DAILY_COUNT_EXISTS names the day\'s count and links to it', async () => {
      vi.mocked(api.startCount).mockRejectedValue(new ApiError(409, 'DAILY_COUNT_EXISTS', 'exists', undefined, { error: 'DAILY_COUNT_EXISTS', details: { count_id: 'cnt-58', count_number: 'CNT-000058' } }));
      renderList(COUNTER, '/stock/counts/new');
      await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('"Roz ki" ginti pehle se hai (CNT-000058)');
      expect(within(alert).getByRole('link', { name: 'CNT-000058 kholein' })).toHaveAttribute('href', '/stock/counts/cnt-58');
    });

    it('an empty daily list: "Saare items" is chosen for you; choosing the list anyway stops before the server', async () => {
      vi.mocked(api.getDailyList).mockResolvedValue([]);
      renderList(COUNTER, '/stock/counts/new');
      await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
      expect(await screen.findByRole('option', { name: 'Location ki roz wali list (khali)' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Items' })).toHaveValue('ALL');
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Items' }), 'LIST');
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      expect(await screen.findByText(/roz wali list khali hai/)).toBeInTheDocument();
      expect(api.startCount).not.toHaveBeenCalled();
    });

    it('COUNT_DATE_NOT_ALLOWED is said in plain words', async () => {
      vi.mocked(api.startCount).mockRejectedValue(new ApiError(400, 'COUNT_DATE_NOT_ALLOWED', 'not allowed'));
      renderList(COUNTER, '/stock/counts/new');
      await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
      await userEvent.click(screen.getByRole('button', { name: 'Ginti shuru karein' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('dopahar 12 baje tak kal ki');
    });

    it('a Kitchen login is offered only its kitchen and its freezers', async () => {
      const lowerFreezer = location('loc-lf-a', 'Lower Freezer A', 'FREEZER', LOWER.id);
      vi.mocked(stockApi.listLocations).mockResolvedValue([...LOCATIONS, lowerFreezer]);
      renderList(COUNTER, '/stock/counts/new', 'KITCHEN');
      const select = await screen.findByRole('combobox', { name: 'Location' });
      await waitFor(() => expect(within(select).getAllByRole('option').length).toBeGreaterThan(1));
      const offered = within(select).getAllByRole('option').map(option => option.textContent).filter(text => text !== 'Location chunein');
      expect(offered).toEqual(['Lower Kitchen', 'Lower Freezer A · Lower Kitchen']);
    });

    it('needs count.enter', () => {
      renderList(['item.view', 'location.view', 'count.view'], '/stock/counts/new');
      expect(screen.getByText("You don't have access to New count")).toBeInTheDocument();
    });
  });

  describe('count sheet (counter view)', () => {
    it('shows item, unit and counted quantity but never a book figure or Rs; saves a line when leaving the field', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockResolvedValue({
        ...COUNTING, lines: [COUNTING.lines[0]!, { ...COUNTING.lines[1]!, counted_quantity: '12.500000', counted_by_name: 'Asad Ali', counted_at: T }],
      });
      renderCount(COUNTER);
      expect(await screen.findByRole('heading', { name: 'CNT-000007: Main Store, 10 Dec (Roz ki)' })).toBeInTheDocument();
      const sheet = screen.getByRole('region', { name: 'Count' });
      expect(sheet).toHaveTextContent('2 mein se 1 likhe gaye');
      expect(screen.getByRole('table', { name: 'Ginti lines' })).not.toHaveTextContent(HIDDEN_TEXT);
      expect(screen.queryByRole('button', { name: 'Post karein' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Ginti radd karein' })).not.toBeInTheDocument();
      const input = screen.getByRole('textbox', { name: 'Gini hui miqdar Chicken' });
      await userEvent.type(input, '12.5');
      await userEvent.tab();
      await waitFor(() => expect(api.saveCountEntries).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-chicken', counted_quantity: '12.5' }]));
      expect(await screen.findByText('2 mein se 2')).toBeInTheDocument();
    });

    it('refuses a negative or malformed quantity without calling the server', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' }), '-3');
      await userEvent.tab();
      expect(await screen.findByText('0 ya zyada likhein, zyada se zyada 6 decimal.')).toBeInTheDocument();
      expect(api.saveCountEntries).not.toHaveBeenCalled();
    });

    it('"Jama karein": COUNT_INCOMPLETE shows the message and filters to the lines not written yet', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.submitCount).mockRejectedValue(new ApiError(400, 'COUNT_INCOMPLETE', '1 line(s) have no counted quantity yet'));
      renderCount(COUNTER);
      await userEvent.click(await screen.findByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Every line needs a counted quantity/)).toBeInTheDocument();
      expect(screen.queryByTestId('sheet-line-l-rice')).not.toBeInTheDocument();
      expect(screen.getByTestId('sheet-line-l-chicken')).toBeInTheDocument();
    });

    it('"Jama karein" in one click: the field just typed is saved first, then the count is submitted', async () => {
      const saved = { ...COUNTING, lines: [COUNTING.lines[0]!, { ...COUNTING.lines[1]!, counted_quantity: '12.500000', counted_by_name: 'Asad Ali', counted_at: T }] };
      const order: string[] = [];
      let finishSave!: () => void;
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockImplementation(async () => {
        order.push('save start');
        await new Promise<void>(resolve => (finishSave = resolve));
        order.push('save end');
        return saved;
      });
      vi.mocked(api.submitCount).mockImplementation(async () => {
        order.push('submit');
        return { ...saved, status: 'SUBMITTED', submitted_at: T };
      });
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' }), '12.5');
      // The click itself leaves the field (blur), which starts the save.
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      await waitFor(() => expect(order).toEqual(['save start']));
      expect(api.submitCount).not.toHaveBeenCalled();
      finishSave();
      await waitFor(() => expect(order).toEqual(['save start', 'save end', 'submit']));
      expect(api.saveCountEntries).toHaveBeenCalledTimes(1);
      expect(api.saveCountEntries).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-chicken', counted_quantity: '12.5' }]);
      expect(api.submitCount).toHaveBeenCalledTimes(1);
      expect(api.submitCount).toHaveBeenCalledWith('cnt-1');
    });

    it('"Jama karein" in one click: a field that fails to save stops the submit and shows its error', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' }), '12.5');
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi ho saki/)).toBeInTheDocument();
      expect(within(screen.getByTestId('sheet-line-l-chicken')).getByRole('alert')).toBeInTheDocument();
      expect(api.saveCountEntries).toHaveBeenCalledTimes(1);
      expect(api.submitCount).not.toHaveBeenCalled();
    });

    it('"Jama karein" again after a save the server failed: the save is tried again, and the count is submitted when it succeeds', async () => {
      const saved = { ...COUNTING, lines: [COUNTING.lines[0]!, { ...COUNTING.lines[1]!, counted_quantity: '12.500000', counted_by_name: 'Asad Ali', counted_at: T }] };
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed')).mockResolvedValue(saved);
      vi.mocked(api.submitCount).mockResolvedValue({ ...saved, status: 'SUBMITTED', submitted_at: T });
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' }), '12.5');
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi ho saki.*Dobara "Jama karein" dabayein\./)).toBeInTheDocument();
      expect(screen.queryByText(/Theek kar ke/)).not.toBeInTheDocument();
      expect(api.saveCountEntries).toHaveBeenCalledTimes(1);
      expect(api.submitCount).not.toHaveBeenCalled();
      // The second click: nothing was typed again, the same value is sent again, then the submit.
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      await waitFor(() => expect(api.submitCount).toHaveBeenCalledTimes(1));
      expect(api.saveCountEntries).toHaveBeenCalledTimes(2);
      expect(api.saveCountEntries).toHaveBeenLastCalledWith('cnt-1', [{ line_id: 'l-chicken', counted_quantity: '12.5' }]);
      expect(vi.mocked(api.saveCountEntries).mock.invocationCallOrder[1]!).toBeLessThan(vi.mocked(api.submitCount).mock.invocationCallOrder[0]!);
    });

    it('"Jama karein" again while the server still fails: no submit, the text stays', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' }), '12.5');
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi ho saki/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      await waitFor(() => expect(api.saveCountEntries).toHaveBeenCalledTimes(2));
      expect(await screen.findByText(/Ek line save nahi ho saki/)).toBeInTheDocument();
      expect(api.submitCount).not.toHaveBeenCalled();
    });

    it('a quantity refused on the screen is not sent by a second "Jama karein"; correcting it lifts the block and clears the text at once', async () => {
      const saved = { ...COUNTING, lines: [COUNTING.lines[0]!, { ...COUNTING.lines[1]!, counted_quantity: '4.000000', counted_by_name: 'Asad Ali', counted_at: T }] };
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockResolvedValue(saved);
      vi.mocked(api.submitCount).mockResolvedValue({ ...saved, status: 'SUBMITTED', submitted_at: T });
      renderCount(COUNTER);
      const input = await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' });
      await userEvent.type(input, '-4');
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi hui.*Theek kar ke/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi hui.*Theek kar ke/)).toBeInTheDocument();
      expect(api.saveCountEntries).not.toHaveBeenCalled();
      expect(api.submitCount).not.toHaveBeenCalled();
      // Corrected and saved by leaving the field: the text goes without another click on "Jama karein".
      await userEvent.clear(input);
      await userEvent.type(input, '4');
      await userEvent.tab();
      await waitFor(() => expect(api.saveCountEntries).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-chicken', counted_quantity: '4' }]));
      await waitFor(() => expect(screen.queryByText(/Ek line save nahi/)).not.toBeInTheDocument());
      expect(api.submitCount).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      await waitFor(() => expect(api.submitCount).toHaveBeenCalledTimes(1));
    });

    it('"Jama karein": a quantity refused on the screen stops the submit too', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Gini hui miqdar Chicken' }), '-3');
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi hui/)).toBeInTheDocument();
      expect(api.saveCountEntries).not.toHaveBeenCalled();
      expect(api.submitCount).not.toHaveBeenCalled();
    });

    it('"Sirf jo abhi nahi likhe" never hides a counted line that is not saved: its error stays in view while "Jama karein" is stopped', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      renderCount(COUNTER);
      const only = await screen.findByRole('checkbox', { name: 'Sirf jo abhi nahi likhe' });
      // A counted line without an error is hidden by the tick, as before.
      await userEvent.click(only);
      expect(screen.queryByTestId('sheet-line-l-rice')).not.toBeInTheDocument();
      expect(screen.getByTestId('sheet-line-l-chicken')).toBeInTheDocument();
      await userEvent.click(only);
      // The counted line gets a quantity the screen refuses, then the tick is set.
      const rice = screen.getByRole('textbox', { name: 'Gini hui miqdar Basmati Rice' });
      await userEvent.clear(rice);
      await userEvent.type(rice, '-4');
      await userEvent.tab();
      await userEvent.click(only);
      expect(only).toBeChecked();
      expect(within(screen.getByTestId('sheet-line-l-rice')).getByRole('alert')).toHaveTextContent('0 ya zyada likhein');
      await userEvent.click(screen.getByRole('button', { name: 'Jama karein' }));
      expect(await screen.findByText(/Ek line save nahi hui: us ki ghalti line par likhi hai/)).toBeInTheDocument();
      expect(within(screen.getByTestId('sheet-line-l-rice')).getByRole('alert')).toBeInTheDocument();
      // Nothing else is saved or submitted because of the tick.
      expect(api.saveCountEntries).not.toHaveBeenCalled();
      expect(api.submitCount).not.toHaveBeenCalled();
      // Corrected and saved with the tick still on: the line is written now, so it leaves the list.
      vi.mocked(api.saveCountEntries).mockResolvedValue({ ...COUNTING, lines: [{ ...COUNTING.lines[0]!, counted_quantity: '50.000000' }, COUNTING.lines[1]!] });
      const again = screen.getByRole('textbox', { name: 'Gini hui miqdar Basmati Rice' });
      await userEvent.clear(again);
      await userEvent.type(again, '50');
      await userEvent.tab();
      await waitFor(() => expect(api.saveCountEntries).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-rice', counted_quantity: '50' }]));
      await waitFor(() => expect(screen.queryByText(/Ek line save nahi/)).not.toBeInTheDocument());
      expect(only).toBeChecked();
      expect(screen.queryByTestId('sheet-line-l-rice')).not.toBeInTheDocument();
      expect(screen.getByTestId('sheet-line-l-chicken')).toBeInTheDocument();
    });

    it('"Sirf jo abhi nahi likhe" keeps a counted line whose save the server refused', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
      renderCount(COUNTER);
      const rice = await screen.findByRole('textbox', { name: 'Gini hui miqdar Basmati Rice' });
      await userEvent.clear(rice);
      await userEvent.type(rice, '7');
      await userEvent.tab();
      expect(await within(screen.getByTestId('sheet-line-l-rice')).findByRole('alert')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('checkbox', { name: 'Sirf jo abhi nahi likhe' }));
      expect(within(screen.getByTestId('sheet-line-l-rice')).getByRole('alert')).toBeInTheDocument();
      // Only the typed value was ever sent (leaving the line's fields tries it again, as before); nothing is submitted.
      for (const call of vi.mocked(api.saveCountEntries).mock.calls) expect(call).toEqual(['cnt-1', [{ line_id: 'l-rice', counted_quantity: '7' }]]);
      expect(api.submitCount).not.toHaveBeenCalled();
    });

    it('the sheet warns about transfers still on the way to the location', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.listPendingTransfersIn).mockResolvedValue([{ id: 't-9', transfer_number: 'TR-000311', from_location_name: 'Second Store', created_at: T }]);
      renderCount(COUNTER);
      expect(await screen.findByRole('status')).toHaveTextContent('1 transfer abhi raaste mein hai (TR-000311)');
    });

    it('submitted: the counter sees a read-only sheet and a waiting note', async () => {
      vi.mocked(api.getCount).mockResolvedValue(count('SUBMITTED', [line('l-rice', 1, RICE, '48.000000')], { submitted_at: T }));
      renderCount(COUNTER);
      expect(await screen.findByText(/Owner ya Manager dekh kar post karenge/)).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Gini hui miqdar Basmati Rice' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Jama karein' })).not.toBeInTheDocument();
    });

    it('sent back for recount: banner with the reason; the chosen lines are marked and empty', async () => {
      vi.mocked(api.getCount).mockResolvedValue(count('COUNTING', [
        line('l-rice', 1, RICE, null, { to_recount: true }), line('l-chicken', 2, CHICKEN, '12.000000'),
      ], { round: 2, recount_reason: 'Rice ki bori dobara ginein' }));
      renderCount(COUNTER);
      expect(await screen.findByText(/Dobara ginti ke liye wapas aayi:/)).toBeInTheDocument();
      expect(screen.getByText(/Rice ki bori dobara ginein/)).toBeInTheDocument();
      expect(within(screen.getByTestId('sheet-line-l-rice')).getByText('Dobara ginein')).toBeInTheDocument();
      expect(within(screen.getByTestId('sheet-line-l-chicken')).queryByText('Dobara ginein')).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Gini hui miqdar Basmati Rice' })).toHaveValue('');
    });

    it('a viewer (count.view only) sees the sheet read-only; an old count says "Purani ginti"', async () => {
      vi.mocked(api.getCount).mockResolvedValue({ ...COUNTING, count_type: null, business_date: null });
      renderCount(['item.view', 'location.view', 'count.view']);
      expect(await screen.findByRole('region', { name: 'Count' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'CNT-000007: Main Store, 10 Dec' })).toBeInTheDocument();
      expect(screen.getByText(/Purani ginti/)).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Gini hui miqdar Chicken' })).not.toBeInTheDocument();
    });

    it('a count of another branch / kitchen shows not found', async () => {
      vi.mocked(api.getCount).mockRejectedValue(new ApiError(404, 'COUNT_NOT_FOUND', 'Stock count not found'));
      renderCount(COUNTER);
      expect(await screen.findByText('Ginti nahi mili')).toBeInTheDocument();
    });
  });
});
