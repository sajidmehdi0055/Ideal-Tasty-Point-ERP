import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import { RICE } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { StockCountPage } from '../StockCountPage';
import { count, FINALISER, FINALISER_RS, line, R_COUNT_ERROR, R_LESS, R_OTHER, R_WASTAGE, REASONS, SUBMITTED, SUBMITTED_REASONED, T, withoutRs } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');

/* Mahir 4.7 frontend: Reconciliation (contract D-6 … D-8, D-11, 5.1; design Reconcile.dc.html; PKQ-204). */

function renderCount(permissions: string[] = FINALISER_RS) {
  return renderWithAuth(
    <Routes>
      <Route path="/stock/counts/:id" element={<StockCountPage />} />
    </Routes>,
    { route: '/stock/counts/cnt-1', permissions },
  );
}
const postButton = () => screen.getByRole('button', { name: 'Post karein' });
const reasonSelect = (item: string) => screen.getByRole('combobox', { name: `Wajah ${item}` });

describe('Reconciliation (Mahir 4.7)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(api.listCountReasons).mockResolvedValue(REASONS);
    vi.mocked(api.listPendingTransfersIn).mockResolvedValue([]);
  });
  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('shows System, Gini, Farq and Farq Rs ("≈" while waiting), the cards and only the difference lines; "Saari lines" shows all', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
    renderCount();
    expect(await screen.findByRole('heading', { name: 'CNT-000007: Main Store, 10 Dec (Roz ki)' })).toBeInTheDocument();
    const rice = await screen.findByTestId('review-line-l-rice');
    expect(within(rice).getAllByRole('cell').slice(1, 5).map(cell => cell.textContent)).toEqual(['50', '48', '− 2', '≈ − 640']);
    expect(screen.getByTestId('review-line-l-ghee')).toHaveTextContent('Ginti ke baad adjustment');
    expect(screen.queryByTestId('review-line-l-chicken')).not.toBeInTheDocument();
    const cards = screen.getByLabelText('Reconciliation summary').textContent;
    expect(cards).toContain('1 barabar, 2 mein farq');
    expect(cards).toContain('≈ Rs 640');
    expect(cards).toContain('≈ Rs 450');
    expect(cards).toContain('≈ − Rs 190');
    await userEvent.click(screen.getByRole('button', { name: 'Saari lines (3)' }));
    expect(screen.getByTestId('review-line-l-chicken')).toHaveTextContent('Transfer raaste mein');
    for (const box of screen.getAllByRole('checkbox', { name: /^Dobara ginein/ })) expect(box).not.toBeChecked();
  });

  it('the reason list fits the line: a kam line is not offered a "Zyada" reason; a closed reason is not offered', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    await waitFor(() => expect(within(reasonSelect('Basmati Rice')).getAllByRole('option').length).toBeGreaterThan(1));
    const kam = within(reasonSelect('Basmati Rice')).getAllByRole('option').map(option => option.textContent);
    expect(kam).toEqual(['— wajah chunein —', 'Ginti ki ghalti', 'Wastage likhna reh gaya', 'Doosri wajah']);
    const zyada = within(reasonSelect('Ghee')).getAllByRole('option').map(option => option.textContent);
    expect(zyada).toEqual(['— wajah chunein —', 'Ginti ki ghalti', 'Recipe se kam laga', 'Doosri wajah']);
  });

  it('Post stays off and says why while a difference line has no reason; choosing one saves it (PUT /reasons) and Post comes on', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
    vi.mocked(api.setCountReasons).mockImplementation(async (_id, lines) => ({
      ...SUBMITTED,
      lines: SUBMITTED.lines.map(entry => {
        const chosen = lines.find(item => item.line_id === entry.id);
        const reason = REASONS.find(item => item.id === chosen?.reason_id);
        return chosen && reason ? { ...entry, reason: { id: reason.id, name: reason.name, note: chosen.note ?? null } } : entry;
      }),
    }));
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    expect(postButton()).toBeDisabled();
    const blockers = screen.getByRole('region', { name: 'Abhi Post nahi ho sakta' });
    expect(blockers).toHaveTextContent('2 line ki wajah baqi hai: Basmati Rice, Ghee.');
    expect(within(screen.getByTestId('review-line-l-rice')).getByText('Wajah baqi')).toBeInTheDocument();
    await waitFor(() => expect(within(reasonSelect('Basmati Rice')).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(reasonSelect('Basmati Rice'), R_WASTAGE.id);
    await waitFor(() => expect(api.setCountReasons).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-rice', reason_id: R_WASTAGE.id, note: null }]));
    expect(postButton()).toBeDisabled();
    await userEvent.selectOptions(reasonSelect('Ghee'), R_COUNT_ERROR.id);
    await waitFor(() => expect(postButton()).toBeEnabled());
    expect(screen.queryByRole('region', { name: 'Abhi Post nahi ho sakta' })).toBeNull();
  });

  it('"Doosri wajah" needs a note: not saved without one, Post off; saved with the note when the field is left', async () => {
    vi.mocked(api.getCount).mockResolvedValue({ ...SUBMITTED_REASONED, lines: SUBMITTED_REASONED.lines.map(entry => (entry.id === 'l-rice' ? { ...entry, reason: null } : entry)) });
    vi.mocked(api.setCountReasons).mockResolvedValue(SUBMITTED_REASONED);
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    await waitFor(() => expect(within(reasonSelect('Basmati Rice')).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(reasonSelect('Basmati Rice'), R_OTHER.id);
    expect(api.setCountReasons).not.toHaveBeenCalled();
    expect(postButton()).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Abhi Post nahi ho sakta' })).toHaveTextContent('1 line par note lazmi hai: Basmati Rice.');
    await userEvent.type(screen.getByRole('textbox', { name: 'Note Basmati Rice' }), 'Chuhe');
    await userEvent.tab();
    await waitFor(() => expect(api.setCountReasons).toHaveBeenCalledWith('cnt-1', [{ line_id: 'l-rice', reason_id: R_OTHER.id, note: 'Chuhe' }]));
  });

  it('Post sends the reviewed round and no reason that was already saved; the answer shows the posted count', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED_REASONED);
    vi.mocked(api.finaliseCount).mockResolvedValue({ ...SUBMITTED_REASONED, status: 'FINALISED', finalised_at: T, finalised_by_name: 'Bilal Khan' });
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    await userEvent.click(postButton());
    const dialog = await screen.findByRole('dialog', { name: 'CNT-000007 post karein?' });
    expect(dialog).toHaveTextContent('Main Store par 2 stock adjustment likhe jayenge, har ek "Stock count CNT-000007" aur us ki wajah ke saath.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Post karein' }));
    expect(api.finaliseCount).toHaveBeenCalledWith('cnt-1', 1, undefined, []);
    expect(await screen.findByText(/post Bilal Khan/)).toBeInTheDocument();
  });

  it('a reason changed on screen but not saved yet (its save failed) goes with Post; the saved ones do not', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED_REASONED);
    vi.mocked(api.setCountReasons).mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', 'offline'));
    vi.mocked(api.finaliseCount).mockResolvedValue({ ...SUBMITTED_REASONED, status: 'FINALISED', finalised_at: T });
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    await waitFor(() => expect(within(reasonSelect('Ghee')).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(reasonSelect('Ghee'), R_LESS.id);
    expect(await screen.findByText('offline')).toBeInTheDocument();
    await userEvent.click(postButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post karein' }));
    expect(api.finaliseCount).toHaveBeenCalledWith('cnt-1', 1, undefined, [{ line_id: 'l-ghee', reason_id: R_LESS.id, note: null }]);
  });

  it('a side whose lines have no cost says "— (cost nahi)", not Rs 0', async () => {
    vi.mocked(api.getCount).mockResolvedValue({ ...SUBMITTED, lines: SUBMITTED.lines.map(entry => (entry.id === 'l-ghee' ? { ...entry, unit_cost: null, difference_value: null } : entry)) });
    renderCount();
    await screen.findByTestId('review-line-l-ghee');
    const cards = screen.getByLabelText('Reconciliation summary');
    expect(cards).toHaveTextContent('Zyada nikla— (cost nahi)1 line');
    expect(cards).toHaveTextContent('≈ Rs 640');
  });

  it('409 COUNT_REASON_REQUIRED names the lines; COUNT_ADJUSTMENT_NEGATIVE names the lines to recount', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED_REASONED);
    vi.mocked(api.finaliseCount).mockRejectedValueOnce(new ApiError(409, 'COUNT_REASON_REQUIRED', 'required', undefined, { error: 'COUNT_REASON_REQUIRED', details: { line_ids: ['l-ghee'] } }));
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    await userEvent.click(postButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post karein' }));
    let alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Har farq wali line par wajah chunein');
    expect(alert).toHaveTextContent('Ghee — wajah baqi');
    vi.mocked(api.finaliseCount).mockRejectedValueOnce(new ApiError(409, 'COUNT_ADJUSTMENT_NEGATIVE',
      'The adjustment would take the balance below zero for: Basmati Rice; send these lines back for recount', undefined,
      { lines: [{ line_id: 'l-rice', item_name: 'Basmati Rice', book_now: '2.000000', difference_quantity: '-5.000000' }] }));
    await userEvent.click(postButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Post karein' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Post se stock minus mein chala jata: Basmati Rice. Yeh line "Dobara ginein" kar ke ginti wapas bhejein.'));
    alert = screen.getByRole('alert');
    expect(alert).not.toHaveTextContent('below zero');
    expect(alert).toHaveTextContent('Basmati Rice — system ab 2, farq − 5');
  });

  it('"Dobara ginein" blocks Post and enables "Chuni lines dobara ginwayein"; the reason is required', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED_REASONED);
    vi.mocked(api.sendBackCount).mockResolvedValue(count('COUNTING', [line('l-rice', 1, RICE, null, { to_recount: true })], { round: 2, recount_reason: 'Dobara' }));
    renderCount();
    await screen.findByTestId('review-line-l-rice');
    expect(screen.getByRole('button', { name: 'Chuni lines dobara ginwayein' })).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Dobara ginein Basmati Rice' }));
    expect(postButton()).toBeDisabled();
    expect(screen.getByRole('region', { name: 'Abhi Post nahi ho sakta' })).toHaveTextContent('1 line dobara ginti ke liye chuni hai: Basmati Rice.');
    await userEvent.click(screen.getByRole('button', { name: 'Chuni lines dobara ginwayein (1)' }));
    const dialog = await screen.findByRole('dialog', { name: /dobara ginwayein\?/ });
    expect(dialog).toHaveTextContent('Yahan miqdar na likhein');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dobara ginwayein' }));
    expect(await within(dialog).findByText('Wajah likhein.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Wajah (lazmi)' }), 'Rice dobara ginein');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dobara ginwayein' }));
    expect(api.sendBackCount).toHaveBeenCalledWith('cnt-1', 'Rice dobara ginein', ['l-rice']);
  });

  it('"Ginti ke baad" opens the entries made after the line was counted, a 4.6 adjustment with its number', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
    vi.mocked(api.listMovementsSinceCount).mockResolvedValue([
      { id: 'm-1', movement_type: 'ADJUSTMENT', quantity_delta: '-10.000000', reason: null, created_at: T, document_type: 'ADJUSTMENT', document_number: 'ADJ-000031' },
    ]);
    renderCount();
    await userEvent.click(await screen.findByRole('button', { name: 'Ginti ke baad Basmati Rice' }));
    const dialog = await screen.findByRole('dialog', { name: /Ginti ke baad/ });
    expect(await within(dialog).findByText('Stock adjustment ADJ-000031')).toBeInTheDocument();
    expect(api.listMovementsSinceCount).toHaveBeenCalledWith('cnt-1', 'l-rice');
  });

  it('without item.cost.view: no Farq Rs column, the cards count lines', async () => {
    vi.mocked(api.getCount).mockResolvedValue(withoutRs(SUBMITTED));
    renderCount(FINALISER);
    const rice = await screen.findByTestId('review-line-l-rice');
    expect(screen.getByRole('table', { name: 'Farq' })).not.toHaveTextContent('Farq Rs');
    expect(rice).not.toHaveTextContent('640');
    expect(screen.getByLabelText('Reconciliation summary')).not.toHaveTextContent(/Rs/);
  });

  it('posted: the stored reason, note and Rs, read-only; no Post, no Ginti radd karein', async () => {
    vi.mocked(api.getCount).mockResolvedValue({
      ...SUBMITTED_REASONED,
      status: 'FINALISED',
      finalised_at: T,
      finalised_by_name: 'Bilal Khan',
      lines: SUBMITTED_REASONED.lines.map(entry => ({
        ...entry,
        value_estimated: false,
        result: { book_at_finalise: entry.book_now ?? '0', difference_quantity: entry.difference_quantity ?? '0', adjustment_movement_id: 'mv', created_at: T },
        ...(entry.id === 'l-rice' ? { reason: { id: R_WASTAGE.id, name: R_WASTAGE.name, note: 'Fryer' } } : {}),
      })),
    });
    renderCount();
    const rice = await screen.findByTestId('review-line-l-rice');
    expect(rice).toHaveTextContent('Wastage likhna reh gaya');
    expect(rice).toHaveTextContent('Fryer');
    expect(rice).toHaveTextContent('− 640');
    expect(rice).not.toHaveTextContent('≈');
    expect(screen.queryByRole('combobox', { name: 'Wajah Basmati Rice' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Post karein' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ginti radd karein' })).toBeNull();
  });

  it('Ginti radd karein needs a reason', async () => {
    vi.mocked(api.getCount).mockResolvedValue(SUBMITTED);
    vi.mocked(api.cancelCount).mockResolvedValue(count('CANCELLED', SUBMITTED.lines, { status_reason: 'Ghalat location' }));
    renderCount();
    await userEvent.click(await screen.findByRole('button', { name: 'Ginti radd karein' }));
    const dialog = await screen.findByRole('dialog', { name: 'CNT-000007 radd karein?' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Wajah (lazmi)' }), 'Ghalat location');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ginti radd karein' }));
    expect(api.cancelCount).toHaveBeenCalledWith('cnt-1', 'Ghalat location');
    expect(await screen.findByText(/Radd ki gayi — wajah:/)).toBeInTheDocument();
  });
});
