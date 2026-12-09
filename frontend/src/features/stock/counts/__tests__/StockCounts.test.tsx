import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS, LOWER, MAIN, location } from '../../__tests__/fixtures';
import { CHICKEN, ITEMS, RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { StockCountPage } from '../StockCountPage';
import { StockCountsPage } from '../StockCountsPage';
import type { StockCount, StockCountLine, StockCountSummary } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

const T = '2026-12-10T05:00:00Z';
const COUNTER = ['item.view', 'location.view', 'count.view', 'count.enter'];
const FINALISER = [...COUNTER, 'count.finalise', 'stock.view'];
const HIDDEN_TEXT = /book|difference|balance after|moved since/i;

function summary(id: string, number: string, status: StockCountSummary['status'], counted = 1, lines = 2): StockCountSummary {
  return {
    id, count_number: number, location_id: MAIN.id, location_name: MAIN.name, scope: 'ALL', status, round: 1,
    line_count: lines, counted_line_count: counted, started_by: 'u-1', started_by_name: 'Asad Ali', created_at: T, updated_at: T,
    submitted_at: null, finalised_at: null,
  };
}

function line(id: string, no: number, item: { id: string; item_name: string; item_code: string }, counted: string | null, extra: Partial<StockCountLine> = {}): StockCountLine {
  return {
    id, line_no: no, item_id: item.id, item_code: item.item_code, item_name: item.item_name, base_uom: 'KG',
    counted_quantity: counted, counted_at: counted ? '2026-12-10T05:12:40Z' : null, counted_by: counted ? 'u-1' : null,
    counted_by_name: counted ? 'Asad Ali' : null, note: null, to_recount: false, ...extra,
  };
}

function count(status: StockCount['status'], lines: StockCountLine[], extra: Partial<StockCount> = {}): StockCount {
  return {
    id: 'cnt-1', count_number: 'CNT-000007', branch_id: 'branch-main', location_id: MAIN.id, location_name: MAIN.name, scope: 'ALL',
    status, round: 1, status_reason: null, recount_reason: null, note: null, started_by: 'u-1', started_by_name: 'Asad Ali',
    submitted_by: null, submitted_by_name: null, submitted_at: null, finalised_by: null, finalised_by_name: null, finalised_at: null,
    created_at: T, updated_at: T, lines, ...extra,
  };
}

/** A counter's view: no book figures at all (as the API sends it). */
const COUNTING = count('COUNTING', [line('l-rice', 1, RICE, '48.000000'), line('l-chicken', 2, CHICKEN, null)]);

/** A finaliser's view of a submitted count (design 5.3 example on rice). */
const SUBMITTED = count('SUBMITTED', [
  line('l-rice', 1, RICE, '48.000000', {
    book_at_count: '50.000000', book_now: '40.000000', moved_since_count: '-10.000000', movements_since_count: 1,
    difference_quantity: '-2.000000', balance_after_finalise: '38.000000', adjustment_blocked: false, incoming_transfers_pending: 0, result: null,
  }),
  line('l-chicken', 2, CHICKEN, '12.000000', {
    book_at_count: '12.000000', book_now: '12.000000', moved_since_count: '0.000000', movements_since_count: 0,
    difference_quantity: '0.000000', balance_after_finalise: '12.000000', adjustment_blocked: false, incoming_transfers_pending: 1, result: null,
  }),
], { submitted_by: 'u-1', submitted_by_name: 'Asad Ali', submitted_at: T });

function renderList(permissions: string[] = COUNTER, route = '/stock/counts', role: 'STORE_KEEPER' | 'KITCHEN' = 'STORE_KEEPER') {
  const user = role === 'KITCHEN'
    ? fakeUser('KITCHEN', { permissions, kitchen_location: { id: LOWER.id, name: LOWER.name } })
    : fakeUser('STORE_KEEPER', { permissions });
  return renderWithAuth(
    <Routes>
      <Route path="/stock/counts" element={<StockCountsPage />} />
      <Route path="/stock/counts/:id" element={<p>Count page {window.location.pathname}</p>} />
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

describe('Stock counts (ADR-0019 D-04, slice S3)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(api.listCounts).mockResolvedValue([summary('cnt-1', 'CNT-000007', 'COUNTING'), summary('cnt-2', 'CNT-000006', 'FINALISED', 2)]);
    vi.mocked(api.listPendingTransfersIn).mockResolvedValue([]);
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
    it('Stock counts is in the Stock group only with count.view, with breadcrumbs for list and count', () => {
      const labels = (codes: string[]) => navSectionsFor(codes).flatMap(section => section.items.map(item => item.label));
      expect(labels(COUNTER)).toContain('Stock counts');
      expect(labels(['item.view', 'location.view'])).not.toContain('Stock counts');
      expect(labels(['item.view', 'location.view', 'count.view'])).toContain('Stock counts');
      expect(getBreadcrumb('/stock/counts')).toEqual({ title: 'Stock counts', crumbs: ['Stock', 'Stock counts'] });
      expect(getBreadcrumb('/stock/counts/cnt-1').crumbs).toEqual(['Stock', 'Stock counts', 'Stock count']);
    });
  });

  describe('list', () => {
    it('shows the no-access state without count.view and requests nothing', () => {
      renderList(['item.view', 'location.view']);
      expect(screen.getByText("You don't have access to Stock counts")).toBeInTheDocument();
      expect(api.listCounts).not.toHaveBeenCalled();
    });

    it('lists counts with lines counted / total and no difference figure; Start count only with count.enter', async () => {
      renderList(['item.view', 'location.view', 'count.view']);
      const row = await screen.findByTestId('count-row-cnt-1');
      expect(row).toHaveTextContent('CNT-000007');
      expect(row).toHaveTextContent('Counting');
      expect(row).toHaveTextContent('1 / 2');
      expect(screen.getByRole('table', { name: 'Stock counts' })).not.toHaveTextContent(HIDDEN_TEXT);
      expect(screen.queryByRole('button', { name: 'Start count' })).not.toBeInTheDocument();
    });

    it('a ledger link (?q=CNT-…) opens the list filtered to that count', async () => {
      renderList(COUNTER, '/stock/counts?q=CNT-000006');
      expect(await screen.findByTestId('count-row-cnt-2')).toBeInTheDocument();
      expect(screen.queryByTestId('count-row-cnt-1')).not.toBeInTheDocument();
    });

    it('shows an error state with retry', async () => {
      vi.mocked(api.listCounts).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'Operation failed'));
      renderList();
      expect(await screen.findByText("Couldn't load stock counts")).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByTestId('count-row-cnt-1')).toBeInTheDocument();
    });

    it('shows the empty state with Start count', async () => {
      vi.mocked(api.listCounts).mockResolvedValue([]);
      renderList();
      expect(await screen.findByText('No stock counts yet')).toBeInTheDocument();
    });
  });

  describe('Start count dialog', () => {
    it('whole location: warns about transfers waiting to be received, starts with no item list and opens the count', async () => {
      vi.mocked(api.listPendingTransfersIn).mockResolvedValue([{ id: 't-9', transfer_number: 'TRF-000311', from_location_name: 'Second Store', created_at: T }]);
      vi.mocked(api.startCount).mockResolvedValue({ ...COUNTING, id: 'cnt-9' });
      renderList();
      await userEvent.click(await screen.findByRole('button', { name: 'Start count' }));
      const dialog = await screen.findByRole('dialog', { name: 'Start stock count' });
      // Only active locations are offered.
      const select = within(dialog).getByRole('combobox', { name: 'Location' });
      expect(within(select).queryByRole('option', { name: 'Old Store' })).not.toBeInTheDocument();
      await userEvent.selectOptions(select, MAIN.id);
      expect(await within(dialog).findByRole('status')).toHaveTextContent(/TRF-000311.*finalising the count is blocked/);
      expect(api.listPendingTransfersIn).toHaveBeenCalledWith(MAIN.id);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Start count' }));
      expect(api.startCount).toHaveBeenCalledWith({ location_id: MAIN.id });
      expect(await screen.findByText(/Count page/)).toBeInTheDocument();
    });

    it('chosen items: needs at least one item, sends item_ids', async () => {
      vi.mocked(api.startCount).mockResolvedValue(COUNTING);
      renderList();
      await userEvent.click(await screen.findByRole('button', { name: 'Start count' }));
      const dialog = await screen.findByRole('dialog', { name: 'Start stock count' });
      await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Location' }), MAIN.id);
      await userEvent.click(within(dialog).getByRole('radio', { name: /Choose items/ }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Start count' }));
      expect(await within(dialog).findByText('Choose at least one item, or count the whole location.')).toBeInTheDocument();
      expect(api.startCount).not.toHaveBeenCalled();
      await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'Rice');
      await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
      expect(within(dialog).getByRole('list', { name: 'Items to count' })).toHaveTextContent('Basmati Rice');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Start count' }));
      expect(api.startCount).toHaveBeenCalledWith({ location_id: MAIN.id, item_ids: [RICE.id] });
    });

    it('shows the server answer when a count is already open for the location', async () => {
      vi.mocked(api.startCount).mockRejectedValue(new ApiError(409, 'COUNT_ALREADY_OPEN', 'Count CNT-000007 is still open for this location; finish or cancel it first'));
      renderList();
      await userEvent.click(await screen.findByRole('button', { name: 'Start count' }));
      const dialog = await screen.findByRole('dialog', { name: 'Start stock count' });
      await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Location' }), MAIN.id);
      await userEvent.click(within(dialog).getByRole('button', { name: 'Start count' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('CNT-000007 is still open');
    });

    it('a Kitchen user (if granted counts) is offered only their kitchen and its freezers', async () => {
      const lowerFreezer = location('loc-lf-a', 'Lower Freezer A', 'FREEZER', LOWER.id);
      vi.mocked(stockApi.listLocations).mockResolvedValue([...LOCATIONS, lowerFreezer]);
      renderList(COUNTER, '/stock/counts', 'KITCHEN');
      await userEvent.click(await screen.findByRole('button', { name: 'Start count' }));
      const select = within(await screen.findByRole('dialog', { name: 'Start stock count' })).getByRole('combobox', { name: 'Location' });
      const offered = within(select).getAllByRole('option').map(option => option.textContent).filter(text => text !== 'Choose a location');
      expect(offered).toEqual(['Lower Kitchen', 'Lower Freezer A · Lower Kitchen']);
    });
  });

  describe('count sheet (Store Keeper, counter view)', () => {
    it('shows item, unit and counted quantity but never a book figure; saves a line when leaving the field', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.saveCountEntries).mockResolvedValue({
        ...COUNTING, lines: [COUNTING.lines[0]!, { ...COUNTING.lines[1]!, counted_quantity: '12.500000', counted_by_name: 'Asad Ali', counted_at: T }],
      });
      renderCount(COUNTER);
      const sheet = await screen.findByRole('region', { name: 'Count sheet' });
      expect(sheet).toHaveTextContent('1 of 2 lines counted');
      expect(sheet).not.toHaveTextContent(HIDDEN_TEXT);
      expect(screen.queryByRole('button', { name: 'Finalise' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel count' })).not.toBeInTheDocument();
      const input = screen.getByRole('textbox', { name: 'Counted Chicken' });
      await userEvent.type(input, '12.5');
      await userEvent.tab();
      await waitFor(() => expect(api.saveCountEntries).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-chicken', counted_quantity: '12.5' }]));
      expect(await screen.findByText('2 of 2')).toBeInTheDocument();
    });

    it('refuses a negative or malformed quantity without calling the server', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      renderCount(COUNTER);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Counted Chicken' }), '-3');
      await userEvent.tab();
      expect(await screen.findByText('Enter 0 or more, with at most 6 decimals.')).toBeInTheDocument();
      expect(api.saveCountEntries).not.toHaveBeenCalled();
    });

    it('submit: COUNT_INCOMPLETE shows the message and filters to the lines not counted yet', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      vi.mocked(api.submitCount).mockRejectedValue(new ApiError(400, 'COUNT_INCOMPLETE', '1 line(s) have no counted quantity yet'));
      renderCount(COUNTER);
      await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }));
      expect(await screen.findByText(/Every line needs a counted quantity/)).toBeInTheDocument();
      expect(screen.queryByTestId('sheet-line-l-rice')).not.toBeInTheDocument();
      expect(screen.getByTestId('sheet-line-l-chicken')).toBeInTheDocument();
    });

    it('submitted: the counter sees a read-only sheet and a waiting note', async () => {
      vi.mocked(api.getCount).mockResolvedValue(count('SUBMITTED', [line('l-rice', 1, RICE, '48.000000')], { submitted_at: T }));
      renderCount(COUNTER);
      expect(await screen.findByText(/A Manager or Owner will review it/)).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Counted Basmati Rice' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Submit for review' })).not.toBeInTheDocument();
    });

    it('sent back for recount: banner with the reason; the chosen lines are highlighted and empty', async () => {
      vi.mocked(api.getCount).mockResolvedValue(count('COUNTING', [
        line('l-rice', 1, RICE, null, { to_recount: true }), line('l-chicken', 2, CHICKEN, '12.000000'),
      ], { round: 2, recount_reason: 'Count the rice bags again' }));
      renderCount(COUNTER);
      expect(await screen.findByRole('status')).toHaveTextContent('Sent back for recount: Count the rice bags again');
      expect(within(screen.getByTestId('sheet-line-l-rice')).getByText('Count again')).toBeInTheDocument();
      expect(within(screen.getByTestId('sheet-line-l-chicken')).queryByText('Count again')).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Counted Basmati Rice' })).toHaveValue('');
    });

    it('a viewer (count.view only) sees the sheet read-only', async () => {
      vi.mocked(api.getCount).mockResolvedValue(COUNTING);
      renderCount(['item.view', 'location.view', 'count.view']);
      expect(await screen.findByRole('region', { name: 'Count sheet' })).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Counted Chicken' })).not.toBeInTheDocument();
    });

    it('a count of another branch / kitchen shows not found', async () => {
      vi.mocked(api.getCount).mockRejectedValue(new ApiError(404, 'COUNT_NOT_FOUND', 'Stock count not found'));
      renderCount(COUNTER);
      expect(await screen.findByText('Count not found')).toBeInTheDocument();
    });
  });

  describe('review (Manager, finaliser view)', () => {
    it('shows book at count, moved since count, book now, difference and balance after; nothing is ticked for recount', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      renderCount(FINALISER);
      const rice = await screen.findByTestId('review-line-l-rice');
      expect(rice).toHaveTextContent('48');
      expect(rice).toHaveTextContent('50');
      expect(rice).toHaveTextContent('−10');
      expect(rice).toHaveTextContent('40');
      expect(rice).toHaveTextContent('−2');
      expect(rice).toHaveTextContent('38');
      expect(within(screen.getByTestId('review-line-l-chicken')).getByText('Transfer waiting')).toBeInTheDocument();
      for (const box of screen.getAllByRole('checkbox', { name: /again$/ })) expect(box).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Send back for recount' })).toBeDisabled();
    });

    it('moved since count opens the list of movements entered after the line was counted', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      vi.mocked(api.listMovementsSinceCount).mockResolvedValue([
        { id: 'm-1', movement_type: 'TRANSFER_OUT', quantity_delta: '-10.000000', reason: null, created_at: T, document_type: 'TRANSFER', document_number: 'TRF-000312' },
      ]);
      renderCount(FINALISER);
      await userEvent.click(await screen.findByRole('button', { name: 'Movements of Basmati Rice since count' }));
      const dialog = await screen.findByRole('dialog', { name: /Moved since count/ });
      expect(await within(dialog).findByText('Transfer TRF-000312')).toBeInTheDocument();
      expect(api.listMovementsSinceCount).toHaveBeenCalledWith('cnt-1', 'l-rice');
    });

    it('send back: the finaliser ticks lines and gives a reason', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      vi.mocked(api.sendBackCount).mockResolvedValue(count('COUNTING', [line('l-rice', 1, RICE, null, { to_recount: true })], { round: 2, recount_reason: 'Again' }));
      renderCount(FINALISER);
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Count Basmati Rice again' }));
      await userEvent.click(screen.getByRole('button', { name: 'Send back for recount (1)' }));
      const dialog = await screen.findByRole('dialog', { name: /back for recount/ });
      expect(dialog).toHaveTextContent('Do not write quantities here');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
      expect(await within(dialog).findByText('A reason is required.')).toBeInTheDocument();
      await userEvent.type(within(dialog).getByRole('textbox', { name: 'Reason (required)' }), 'Count the rice again');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
      expect(api.sendBackCount).toHaveBeenCalledWith('cnt-1', 'Count the rice again', ['l-rice']);
    });

    it('finalise sends the reviewed round; COUNT_ADJUSTMENT_NEGATIVE is shown with the lines to recount', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      vi.mocked(api.finaliseCount).mockRejectedValue(new ApiError(409, 'COUNT_ADJUSTMENT_NEGATIVE',
        'The adjustment would take the balance below zero for: Basmati Rice; send these lines back for recount', undefined,
        { lines: [{ line_id: 'l-rice', item_name: 'Basmati Rice', book_now: '2.000000', difference_quantity: '-5.000000' }] }));
      renderCount(FINALISER);
      await userEvent.click(await screen.findByRole('button', { name: 'Finalise' }));
      const dialog = await screen.findByRole('dialog', { name: 'Finalise CNT-000007?' });
      expect(dialog).toHaveTextContent('1 adjustment will be written at Main Store, each with the reason “Stock count CNT-000007”');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Finalise' }));
      expect(api.finaliseCount).toHaveBeenCalledWith('cnt-1', 1, undefined);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('below zero');
      expect(alert).toHaveTextContent('Basmati Rice — book now 2, difference −5');
    });

    it('PENDING_TRANSFERS_TO_LOCATION names the transfers to receive first', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      vi.mocked(api.finaliseCount).mockRejectedValue(new ApiError(409, 'PENDING_TRANSFERS_TO_LOCATION',
        'Stock sent to this location is still waiting to be received (TRF-000311); receive it first', undefined,
        { lines: [{ line_id: 'l-chicken', item_name: 'Chicken', transfer_numbers: ['TRF-000311'] }] }));
      renderCount(FINALISER);
      await userEvent.click(await screen.findByRole('button', { name: 'Finalise' }));
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Finalise' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Chicken — waiting: TRF-000311');
    });

    it('Q-046: 403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY shows the rule and the items, not "no permission"', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      vi.mocked(api.finaliseCount).mockRejectedValue(new ApiError(403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY',
        'Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer: Chicken', undefined,
        { lines: [{ line_id: 'l-chicken', item_id: 'i-chicken', item_name: 'Chicken' }] }));
      renderCount(FINALISER);
      await userEvent.click(await screen.findByRole('button', { name: 'Finalise' }));
      await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Finalise' }));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer: Chicken. (403 · APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY)');
      expect(alert).not.toHaveTextContent(/don't have permission/i);
    });

    it('finalised: shows the result read-only (book at finalise, adjusted lines), no actions', async () => {
      vi.mocked(api.getCount).mockResolvedValue(count('FINALISED', [
        { ...SUBMITTED.lines[0]!, result: { book_at_finalise: '40.000000', difference_quantity: '-2.000000', adjustment_movement_id: 'mv-1', created_at: T } },
      ], { finalised_at: T, finalised_by: 'u-2', finalised_by_name: 'Bilal Khan' }));
      renderCount(FINALISER);
      const rice = await screen.findByTestId('review-line-l-rice');
      expect(rice).toHaveTextContent('Adjusted');
      expect(screen.getByRole('table', { name: 'Count review lines' })).toHaveTextContent('At finalise');
      expect(screen.queryByRole('button', { name: 'Finalise' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel count' })).not.toBeInTheDocument();
      expect(screen.getByText(/finalised by Bilal Khan/)).toBeInTheDocument();
    });

    it('cancel count needs a reason', async () => {
      vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
      vi.mocked(api.cancelCount).mockResolvedValue(count('CANCELLED', SUBMITTED.lines, { status_reason: 'Wrong location' }));
      renderCount(FINALISER);
      await userEvent.click(await screen.findByRole('button', { name: 'Cancel count' }));
      const dialog = await screen.findByRole('dialog', { name: 'Cancel CNT-000007?' });
      await userEvent.type(within(dialog).getByRole('textbox', { name: 'Reason (required)' }), 'Wrong location');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel count' }));
      expect(api.cancelCount).toHaveBeenCalledWith('cnt-1', 'Wrong location');
      expect(await screen.findByText(/Cancelled — reason:/)).toBeInTheDocument();
    });
  });
});
