import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { addDays, karachiToday } from '../../../../lib/format';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS, MAIN } from '../../__tests__/fixtures';
import { ITEMS, RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { ClosingDayPage } from '../ClosingDayPage';
import { karachiBeforeNoon, paisaText, signedRs, sumPaisa } from '../closing';
import { CountReasonsPage } from '../CountReasonsPage';
import { DailyListPage } from '../DailyListPage';
import { DAY, FINALISER, FINALISER_RS, R_CLOSED, R_COUNT_ERROR, R_LESS, R_OTHER, REASONS } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

/* Mahir 4.7 frontend: Din ka hisaab, Farq ki wajahein, Roz ginne wali list (contract 5.2, 5.3, D-3 … D-5, D-12). */

describe('Mahir 4.7 helpers', () => {
  it('D-3: "kal ki" daily count only before 12:00 Asia/Karachi', () => {
    expect(karachiBeforeNoon(new Date('2026-12-25T06:59:59Z'))).toBe(true); // 11:59:59 PKT
    expect(karachiBeforeNoon(new Date('2026-12-25T07:00:00Z'))).toBe(false); // 12:00:00 PKT
    expect(karachiBeforeNoon(new Date('2026-12-24T19:30:00Z'))).toBe(true); // 00:30 PKT
  });
  it('Rs texts and exact paisa sums', () => {
    expect(signedRs('-2340.00')).toBe('− 2,340');
    expect(signedRs('180.50', true)).toBe('≈ + 180.50');
    expect(signedRs('0.00')).toBe('0');
    expect(signedRs(undefined)).toBeNull();
    expect(signedRs(null)).toBe('–');
    expect(paisaText(sumPaisa(['-0.10', '-0.20', '0.05']))).toBe('-0.25');
  });
});

describe('Daily reconciliation', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(api.getClosingDay).mockResolvedValue(DAY);
  });
  afterEach(() => vi.clearAllMocks());

  it('needs count.finalise', () => {
    renderWithAuth(<ClosingDayPage />, { route: '/stock/count-day', user: fakeUser('STORE_KEEPER') });
    expect(screen.getByText("You don't have access to Daily reconciliation")).toBeInTheDocument();
    expect(api.getClosingDay).not.toHaveBeenCalled();
  });

  it('shows each location: the count and its status, lines, Kam / Zyada / Net Rs, the biggest difference; not counted ones; totals and reasons', async () => {
    renderWithAuth(<ClosingDayPage />, { route: '/stock/count-day', permissions: FINALISER_RS });
    const table = await screen.findByRole('region', { name: 'Locations' });
    const rows = within(table).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Main Store');
    expect(rows[1]).toHaveTextContent('Jama, OK ka intezar');
    expect(rows[1]).toHaveTextContent('CNT-000058');
    expect(rows[1]).toHaveTextContent('≈ − 2,340');
    expect(rows[1]).toHaveTextContent('Chicken − 1.5 kg');
    expect(rows[2]).toHaveTextContent('Post ho gayi');
    expect(rows[2]).toHaveTextContent('− 860');
    expect(rows[3]).toHaveTextContent('Ginti nahi hui');
    expect(rows[3]).toHaveTextContent('shuru hui, jama nahi');
    expect(rows[4]).toHaveTextContent('Freezer 2Ginti nahi hui');
    expect(rows[5]).toHaveTextContent('Kul');
    expect(rows[5]).toHaveTextContent('8');
    expect(rows[5]).toHaveTextContent('≈ − 3,020');
    const cards = screen.getByLabelText('Daily reconciliation summary');
    expect(cards).toHaveTextContent('≈ Rs 3,200');
    expect(cards).toHaveTextContent('2 locations');
    expect(cards).toHaveTextContent('Freezer 1, Freezer 2');
    const reasons = screen.getByRole('region', { name: 'Wajah ke hisab se' });
    expect(reasons).toHaveTextContent('Wastage likhna reh gaya');
    expect(reasons).toHaveTextContent('2,050');
    expect(reasons).toHaveTextContent('Wajah baqi (post nahi hui)');
    const query = vi.mocked(api.getClosingDay).mock.calls[0]![0];
    expect(query.date_from).toBe(query.date_to);
  });

  it('the cards count places: a daily and a surprise count of one location are one location; a range says location-din', async () => {
    const surprise = { ...DAY.rows[0]!, count_type: 'SURPRISE' as const, count_id: 'cnt-60', count_number: 'CNT-000060', short_value: '-10.00', value_estimated: false };
    // A range of two days up to today: a fixed date would be more than 31 days back and be refused.
    const yesterday = addDays(karachiToday(), -1);
    const missing2 = { ...DAY.rows[3]!, business_date: yesterday };
    vi.mocked(api.getClosingDay).mockResolvedValue({ ...DAY, rows: [...DAY.rows, surprise, missing2], totals: { ...DAY.totals, not_counted_locations: 3 } });
    renderWithAuth(<ClosingDayPage />, { route: '/stock/count-day', permissions: FINALISER_RS });
    const cards = await screen.findByLabelText('Daily reconciliation summary');
    expect(cards).toHaveTextContent('Kam nikla≈ Rs 3,2002 locations');
    expect(cards).toHaveTextContent('Ginti nahi hui3 locations');
    const from = screen.getByLabelText('Kab se');
    await userEvent.clear(from);
    await userEvent.type(from, yesterday);
    await waitFor(() => expect(screen.getByLabelText('Daily reconciliation summary')).toHaveTextContent('3 location-din (2 locations)'));
  });

  it('filters go to the server; more than 31 days is refused before asking', async () => {
    renderWithAuth(<ClosingDayPage />, { route: '/stock/count-day', permissions: FINALISER_RS });
    await screen.findByRole('region', { name: 'Locations' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Qisam' }), 'SURPRISE');
    await waitFor(() => expect(vi.mocked(api.getClosingDay).mock.lastCall![0]).toMatchObject({ count_type: 'SURPRISE' }));
    const calls = vi.mocked(api.getClosingDay).mock.calls.length;
    const from = screen.getByLabelText('Kab se');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-01-01');
    expect(await screen.findAllByText('Zyada se zyada 31 din.')).not.toHaveLength(0);
    expect(vi.mocked(api.getClosingDay).mock.calls.length).toBe(calls);
  });

  it('without item.cost.view: no Rs columns', async () => {
    const plain = { ...DAY, rows: DAY.rows.map(row => {
      const copy = { ...row };
      delete copy.short_value;
      delete copy.over_value;
      delete copy.net_value;
      return copy;
    }), totals: { difference_lines: 8, not_counted_locations: 2 } };
    vi.mocked(api.getClosingDay).mockResolvedValue(plain);
    renderWithAuth(<ClosingDayPage />, { route: '/stock/count-day', permissions: FINALISER });
    const table = await screen.findByRole('region', { name: 'Locations' });
    expect(table).not.toHaveTextContent(/Kam Rs|Net Rs/);
  });

  it('an error shows a retry', async () => {
    vi.mocked(api.getClosingDay).mockRejectedValueOnce(new ApiError(400, 'RANGE_TOO_LONG', 'too long'));
    renderWithAuth(<ClosingDayPage />, { route: '/stock/count-day', permissions: FINALISER_RS });
    expect(await screen.findByText(/Zyada se zyada 31 din chunein/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Locations' })).toHaveTextContent('Main Store');
  });
});

describe('Variance reasons', () => {
  beforeEach(() => vi.mocked(api.listCountReasons).mockResolvedValue(REASONS));
  afterEach(() => vi.clearAllMocks());

  it.each(['MANAGER', 'STORE_KEEPER', 'KITCHEN'] as const)('is the Owner\'s only: a %s login gets no page and no request', role => {
    renderWithAuth(<CountReasonsPage />, { route: '/stock/count-reasons', user: fakeUser(role) });
    expect(screen.getByText("You don't have access to Variance reasons")).toBeInTheDocument();
    expect(api.listCountReasons).not.toHaveBeenCalled();
  });

  it('lists the reasons with closed ones; "Doosri wajah" has no "Band karein"; closing sends active false', async () => {
    vi.mocked(api.updateCountReason).mockResolvedValue({ ...R_COUNT_ERROR, active: false });
    renderWithAuth(<CountReasonsPage />, { route: '/stock/count-reasons', permissions: [...FINALISER, 'count.reason.manage'] });
    const row = within((await screen.findByTestId(`reason-${R_COUNT_ERROR.id}`)).closest('tr')!);
    expect(api.listCountReasons).toHaveBeenCalledWith(true);
    expect(row.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Ginti ki ghalti', 'Dono', 'Haan', '14', 'Band karein']);
    expect(screen.getByTestId(`reason-${R_OTHER.id}`)).toHaveTextContent('Doosri wajah (note lazmi)');
    expect(screen.queryByRole('button', { name: 'Band karein Doosri wajah' })).toBeNull();
    await userEvent.click(row.getByRole('button', { name: 'Band karein Ginti ki ghalti' }));
    expect(api.updateCountReason).toHaveBeenCalledWith(R_COUNT_ERROR.id, { active: false });
    await waitFor(() => expect(row.getAllByRole('cell')[2]).toHaveTextContent('Nahi'));
  });

  it('"Badlein" follows the server\'s can_rename: a reason chosen only as a draft cannot be renamed', async () => {
    vi.mocked(api.listCountReasons).mockResolvedValue([{ ...R_LESS, used_count: 0, can_rename: false }, { ...R_CLOSED, used_count: 0 }]);
    renderWithAuth(<CountReasonsPage />, { route: '/stock/count-reasons', permissions: [...FINALISER, 'count.reason.manage'] });
    const draft = within((await screen.findByTestId(`reason-${R_LESS.id}`)).closest('tr')!);
    expect(draft.queryByRole('button', { name: /^Badlein/ })).toBeNull();
    expect(draft.getByText('Ginti par chuni hui')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `Badlein ${R_CLOSED.name}` })).toBeInTheDocument();
  });

  it('Nayi wajah: a taken name is shown under the field', async () => {
    vi.mocked(api.createCountReason).mockRejectedValue(new ApiError(409, 'COUNT_REASON_NAME_TAKEN', 'taken'));
    renderWithAuth(<CountReasonsPage />, { route: '/stock/count-reasons', permissions: [...FINALISER, 'count.reason.manage'] });
    await userEvent.click(await screen.findByRole('button', { name: 'Nayi wajah' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Naam' }), 'Ginti ki ghalti');
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(api.createCountReason).toHaveBeenCalledWith({ name: 'Ginti ki ghalti', direction: 'DOWN', note_required: false });
    expect(await screen.findByText(/Is naam ki wajah pehle se hai/)).toBeInTheDocument();
  });
});

describe('Daily count list', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(api.getDailyList).mockResolvedValue([{ item_id: RICE.id, item_code: RICE.item_code, item_name: RICE.item_name, base_uom: 'KG', active: true }]);
    vi.mocked(itemsApi.listItems).mockImplementation(async query => {
      const term = (query?.search ?? '').toLowerCase();
      return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
    });
  });
  afterEach(() => vi.clearAllMocks());

  it.each([
    ['STORE_KEEPER', ['item.view', 'location.view', 'count.view', 'count.enter', 'count.finalise']],
    ['KITCHEN', ['count.view', 'count.enter']],
    ['MANAGER', ['count.view']],
  ] as const)('a %s login without the Owner / Manager + count.finalise pair gets no page', (role, permissions) => {
    renderWithAuth(<DailyListPage />, { route: '/stock/counts/daily-list', user: fakeUser(role, { permissions: [...permissions] }) });
    expect(screen.getByText("You don't have access to Daily count list")).toBeInTheDocument();
  });

  it('a Manager reads a location\'s list, takes an item off and adds one (PUT /daily-list)', async () => {
    vi.mocked(api.updateDailyList).mockResolvedValueOnce([{ item_id: RICE.id, item_code: RICE.item_code, item_name: RICE.item_name, base_uom: 'KG', active: false }]);
    renderWithAuth(<DailyListPage />, { route: '/stock/counts/daily-list', user: fakeUser('MANAGER', { permissions: FINALISER }) });
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Location' }), MAIN.id);
    expect(api.getDailyList).toHaveBeenCalledWith(MAIN.id);
    await userEvent.click(await screen.findByRole('button', { name: 'List se hatayein Basmati Rice' }));
    expect(api.updateDailyList).toHaveBeenCalledWith(MAIN.id, { remove: [RICE.id] });
    expect(await screen.findByRole('button', { name: 'Wapas dalein Basmati Rice' })).toBeInTheDocument();
    vi.mocked(api.updateDailyList).mockRejectedValueOnce(new ApiError(409, 'ITEM_INACTIVE', 'Item is switched off'));
    await userEvent.type(screen.getByRole('combobox', { name: 'Item' }), 'Chicken');
    await userEvent.click(await screen.findByRole('option', { name: /Chicken/ }));
    await userEvent.click(screen.getByRole('button', { name: 'List mein jodein' }));
    expect(api.updateDailyList).toHaveBeenLastCalledWith(MAIN.id, { add: ['item-chicken'] });
    expect(await screen.findByRole('alert')).toHaveTextContent('Item is switched off');
  });
});
