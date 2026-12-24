import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { firstAllowedPath } from '../../../../app/shell/HomeRedirect';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { karachiToday } from '../../../../lib/format';
import { dispatchLiveData } from '../../../../lib/live';
import { setNavBadge, useNavBadge } from '../../../../lib/nav-badges';
import { fakeUser } from '../../../../test/auth';
import { apiError, json, stubApi } from '../../../catalog-settings/__tests__/fetch-routes';
import type { AdjustmentDocument } from '../types';
import { adjustmentRoutes, bare, BASE, lineRow, OLD_ROW, pending, posted, REJECTED, SUMMARY, SUMMARY_BARE } from './fixtures';
import { cashier, keeper, kitchen, manager, owner, renderAt } from './helpers';

/* Mahir 4.6 frontend: the list page (docs/engineering/mahir-4.6-adjustment-contract.md 1.4, 5, 6). */

afterEach(() => {
  vi.unstubAllGlobals();
  setNavBadge('/stock/adjustments', 0);
});

/** The filter form (the table's column headers carry the same words). */
const filter = () => within(screen.getByRole('form', { name: 'Filter' }));

const TODAY = karachiToday();
const stockLabels = (user: ReturnType<typeof fakeUser>) =>
  navSectionsFor(user.permissions, user.role).flatMap(section => section.items.map(item => item.label)).filter(label => /adjustment/i.test(label));

describe('Sidebar and landing by the 4.6 permissions (contract 6)', () => {
  it('Owner: both entries; Manager, Store Keeper and Kitchen: the list only; Cashier: neither', () => {
    expect(stockLabels(owner())).toEqual(['Stock Adjustments', 'Adjustment ki wajahein']);
    expect(stockLabels(manager())).toEqual(['Stock Adjustments']);
    expect(stockLabels(keeper())).toEqual(['Stock Adjustments']);
    expect(stockLabels(kitchen())).toEqual(['Stock Adjustments']);
    expect(stockLabels(cashier())).toEqual([]);
  });

  it('nobody lands on it while another screen is offered; alone, it is the landing', () => {
    expect(firstAllowedPath(keeper().permissions, 'STORE_KEEPER')).toBe('/items');
    expect(firstAllowedPath(kitchen().permissions, 'KITCHEN')).toBe('/transfers');
    expect(firstAllowedPath(cashier().permissions, 'CASHIER')).toBe('/pos');
    expect(firstAllowedPath(['item.view', 'location.view', 'stock.adjust.request'], 'KITCHEN')).toBe('/stock/adjustments');
  });
});

describe('Stock Adjustments list', () => {
  it('shows no page, and asks the server nothing, without stock.adjust or stock.adjust.request', () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(cashier());
    expect(screen.getByText("You don't have access to Stock Adjustments")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('Owner: cards with Rs, documents with Rs, OK karein / Radd on waiting rows, this month by default; the nav badge shows the waiting count', async () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(owner());
    const cards = await screen.findByLabelText('Adjustment summary');
    expect(cards).toHaveTextContent('Aap ki OK ka intezar2');
    expect(cards).toHaveTextContent('Is mahine kam kiyaRs 18,45014 lines');
    expect(cards).toHaveTextContent('Is mahine zyada kiyaRs 3,1205 lines');
    // Other dates: the cards follow them and no longer say "this month".
    await userEvent.clear(filter().getByLabelText('Kab se'));
    await userEvent.type(filter().getByLabelText('Kab se'), '2026-01-01');
    await waitFor(() => expect(screen.getByLabelText('Adjustment summary')).toHaveTextContent('Kam kiyaRs 18,450'));
    expect(screen.getByLabelText('Adjustment summary')).not.toHaveTextContent('Is mahine');
    expect(api.calls('GET', `${BASE}/summary`).at(-1)!.url.searchParams.get('date_from')).toBe('2026-01-01');
    await userEvent.clear(filter().getByLabelText('Kab se'));
    await userEvent.type(filter().getByLabelText('Kab se'), `${TODAY.slice(0, 8)}01`);

    const waiting = await screen.findByTestId('adjustment-row-a30');
    expect(waiting).toHaveTextContent('ADJ-000030');
    expect(waiting).toHaveTextContent('Main Store');
    expect(waiting).toHaveTextContent('− kam');
    expect(waiting).toHaveTextContent('Doosri wajahChuhon ne kaata');
    // Waiting: today's cost, marked "≈".
    expect(waiting).toHaveTextContent('≈ Rs 3,600');
    expect(waiting).toHaveTextContent('Asad Ali');
    expect(waiting).toHaveTextContent('OK ka intezar');
    expect(within(waiting).getByRole('button', { name: 'OK karein ADJ-000030' })).toBeInTheDocument();
    expect(within(waiting).getByRole('button', { name: 'Radd ADJ-000030' })).toBeInTheDocument();

    const done = screen.getByTestId('adjustment-row-a29');
    expect(done).toHaveTextContent('Ginti mein kam nikla+1 aur');
    expect(done).toHaveTextContent('Rs 2,905');
    expect(done).not.toHaveTextContent('≈');
    expect(within(done).getAllByRole('cell')[5]).not.toHaveClass('overflow-hidden');
    expect(done).toHaveTextContent('Lag gaya');
    expect(within(done).queryByRole('button', { name: /OK karein|Radd/ })).toBeNull();

    const rejected = screen.getByTestId('adjustment-row-a27');
    expect(rejected).toHaveTextContent('Radd');
    expect(rejected).toHaveTextContent('Imran Ahmed: tasveer bhejo');
    expect(within(rejected).queryByRole('button', { name: /OK karein/ })).toBeNull();

    const query = api.calls('GET', BASE)[0]!.url.searchParams;
    expect(query.get('status')).toBeNull();
    expect(query.get('date_from')).toBe(`${TODAY.slice(0, 8)}01`);
    expect(query.get('date_to')).toBe(TODAY);
    // Only the view on screen is read.
    expect(api.calls('GET', `${BASE}/lines`)).toHaveLength(0);
    const badge = renderHook(() => useNavBadge('/stock/adjustments'));
    await waitFor(() => expect(badge.result.current).toBe(2));
    expect(screen.getByRole('link', { name: 'Wajahein' })).toHaveAttribute('href', '/stock/adjustment-reasons');
    expect(screen.getByRole('link', { name: 'Naya adjustment' })).toHaveAttribute('href', '/stock/adjustments/new');
  });

  it('a Manager decides too; a Store Keeper given stock.adjust by hand does not (D-4)', async () => {
    stubApi(adjustmentRoutes());
    const first = renderAt(manager());
    expect(await screen.findByRole('button', { name: 'OK karein ADJ-000030' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Wajahein' })).toBeNull();
    first.unmount();

    // The server says who may decide (`can_decide`): not this login, whatever codes it holds.
    stubApi(adjustmentRoutes({ [`GET ${BASE}`]: () => json([pending({ can_decide: false })]) }));
    renderAt(fakeUser('STORE_KEEPER', { permissions: [...keeper().permissions, 'stock.view', 'stock.adjust'] }));
    await screen.findByTestId('adjustment-row-a30');
    expect(screen.queryByRole('button', { name: /OK karein|Radd/ })).toBeNull();
    expect(screen.getByLabelText('Adjustment summary')).toHaveTextContent('OK ka intezar2');
    expect(screen.getByLabelText('Adjustment summary')).not.toHaveTextContent('Aap ki');
  });

  it.each([
    ['Store Keeper', keeper],
    ['Kitchen', kitchen],
  ])('%s (no cost, no stock view): every optional figure absent — no Rs anywhere, no Rs column, no decide buttons, no badge', async (_name, user) => {
    stubApi(
      adjustmentRoutes({
        [`GET ${BASE}`]: () => json([bare(pending()), bare(posted()), bare(REJECTED)]),
        [`GET ${BASE}/summary`]: () => json(SUMMARY_BARE),
      }),
    );
    renderAt(user());
    const cards = await screen.findByLabelText('Adjustment summary');
    expect(cards).toHaveTextContent('Is mahine kam kiya14lines');
    expect(cards).toHaveTextContent('Is mahine zyada kiya5lines');
    const row = await screen.findByTestId('adjustment-row-a30');
    expect(row).toHaveTextContent('ADJ-000030');
    expect(document.body).not.toHaveTextContent('Rs');
    expect(screen.queryByRole('columnheader', { name: 'Rs' })).toBeNull();
    expect(screen.queryByRole('button', { name: /OK karein|Radd/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Wajahein' })).toBeNull();
    expect(renderHook(() => useNavBadge('/stock/adjustments')).result.current).toBe(0);
  });

  it('null figures and texts are shown as "—", never as a number or "null"', async () => {
    const noCost: AdjustmentDocument = posted({ id: 'a40', number: 'ADJ-000040', total_down: null, total_up: null });
    noCost.lines = noCost.lines.map(entry => ({ ...entry, value: null, balance_after: null, stock_now: null, stock_after: null, note: null }));
    const silent: AdjustmentDocument = { ...REJECTED, id: 'a41', number: 'ADJ-000041', decision: { ...REJECTED.decision!, reason: null } };
    stubApi(
      adjustmentRoutes({
        [`GET ${BASE}`]: () => json([noCost, silent]),
        [`GET ${BASE}/summary`]: () => json({ ...SUMMARY, month: { down: { lines: 2, value: null }, up: { lines: 0, value: null } } }),
        [`GET ${BASE}/a40`]: () => json(noCost),
      }),
    );
    renderAt(owner());
    const row = await screen.findByTestId('adjustment-row-a40');
    expect(within(row).getAllByRole('cell')[5]).toHaveTextContent(/^—$/);
    expect(screen.getByTestId('adjustment-row-a41')).toHaveTextContent('Imran Ahmed');
    expect(screen.getByTestId('adjustment-row-a41')).not.toHaveTextContent('Imran Ahmed:');
    expect(screen.getByLabelText('Adjustment summary')).toHaveTextContent('Is mahine kam kiya—2 lines');
    expect(document.body).not.toHaveTextContent(/null|undefined|NaN/);

    await userEvent.click(within(row).getByRole('button', { name: 'ADJ-000040' }));
    const detail = await screen.findByTestId('adjustment-detail');
    // Sent as null: the columns exist and say "—".
    expect(within(detail).getByRole('columnheader', { name: 'Baad mein' })).toBeInTheDocument();
    expect(within(detail).getAllByRole('row')[1]).toHaveTextContent(/Ginti mein kam nikla———$/);
    expect(within(detail).getByTestId('adjustment-totals')).toHaveTextContent(/^Kam: —$/);
    expect(detail).not.toHaveTextContent(/null|undefined|NaN/);
  });

  it('OK karein opens the document with stock now (D-9); the OK posts once with an Idempotency-Key and the row shows the answer', async () => {
    const approved = posted({ id: 'a30', number: 'ADJ-000030' });
    const api = stubApi(adjustmentRoutes({ [`POST ${BASE}/a30/approve`]: () => json(approved) }));
    renderAt(owner());
    await userEvent.click(await screen.findByRole('button', { name: 'OK karein ADJ-000030' }));
    const dialog = await screen.findByRole('dialog', { name: 'ADJ-000030' });
    const detail = await within(dialog).findByTestId('adjustment-detail');
    expect(detail).toHaveTextContent('Abhi nahi badla');
    // Stock now → after are the server's figures (D-9); the screen adds nothing.
    expect(within(detail).getByRole('columnheader', { name: 'Ab hai' })).toBeInTheDocument();
    expect(within(detail).getByRole('columnheader', { name: 'Baad mein' })).toBeInTheDocument();
    expect(within(detail).getAllByRole('row')[1]).toHaveTextContent('Basmati rice RM-001− kam4 kgDoosri wajahChuhon ne kaata3−1Minus ho jayega≈ Rs 3,600');
    expect(within(detail).getByTestId('adjustment-totals')).toHaveTextContent('Kam: ≈ Rs 3,600');

    await userEvent.click(within(dialog).getByRole('button', { name: 'OK karein' }));
    await waitFor(() => expect(api.calls('POST', `${BASE}/a30/approve`)).toHaveLength(1));
    const [, init] = api.fetchMock.mock.calls.find(([input]) => String(input).endsWith('/a30/approve'))!;
    expect(new Headers(init?.headers).get('Idempotency-Key')).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(api.calls('POST', `${BASE}/a30/approve`)[0]!.body).toEqual({});
    await waitFor(() => expect(screen.getByTestId('adjustment-row-a30')).toHaveTextContent('Lag gaya'));
    expect(within(screen.getByTestId('adjustment-row-a30')).queryByRole('button', { name: /OK karein/ })).toBeNull();
    expect(screen.getByText('ADJ-000030 lag gaya')).toBeInTheDocument();
  });

  it('a refused approval stays waiting, names the lines, and a Retry keeps its key (D-3)', async () => {
    const api = stubApi(adjustmentRoutes({ [`POST ${BASE}/a30/approve`]: () => apiError(409, 'NEGATIVE_BALANCE', 'below zero', { details: { line_nos: [1] } }) }));
    renderAt(owner());
    await userEvent.click(await screen.findByRole('button', { name: 'OK karein ADJ-000030' }));
    const dialog = await screen.findByRole('dialog', { name: 'ADJ-000030' });
    await within(dialog).findByTestId('adjustment-detail');
    await userEvent.click(within(dialog).getByRole('button', { name: 'OK karein' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not enough stock: a "kam" line would take the stock below zero. (line 1) (409 · NEGATIVE_BALANCE)');
    expect(within(dialog).getAllByRole('row')[1]).toHaveClass('bg-danger-50');
    await userEvent.click(within(dialog).getByRole('button', { name: 'OK karein' }));
    await waitFor(() => expect(api.calls('POST', `${BASE}/a30/approve`)).toHaveLength(2));
    const keys = api.fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/a30/approve')).map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'));
    expect(keys[1]).toBe(keys[0]);
    expect(screen.getByTestId('adjustment-row-a30')).toHaveTextContent('OK ka intezar');
  });

  it('Radd needs a reason of 3 to 200 characters, sends it, and the row shows who rejected and why', async () => {
    const rejected = pending({ status: 'REJECTED', decision: { decided_by: { id: 'user-owner', name: 'Imran Ahmed', role: 'OWNER' }, decided_at: new Date().toISOString(), reason: 'Tasveer bhejo' } });
    const api = stubApi(adjustmentRoutes({ [`POST ${BASE}/a30/reject`]: () => json(rejected) }));
    renderAt(owner());
    await userEvent.click(await screen.findByRole('button', { name: 'Radd ADJ-000030' }));
    const dialog = screen.getByRole('dialog', { name: 'ADJ-000030: radd karein?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Radd karein' }));
    expect(within(dialog).getByText('Radd ki wajah likhein.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText(/Radd ki wajah/), 'ab');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Radd karein' }));
    expect(within(dialog).getByText('Write at least 3 characters.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Radd ki wajah/)).toHaveAttribute('maxlength', '200');
    expect(api.calls('POST', `${BASE}/a30/reject`)).toHaveLength(0);

    await userEvent.type(within(dialog).getByLabelText(/Radd ki wajah/), 'c  ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Radd karein' }));
    await waitFor(() => expect(api.calls('POST', `${BASE}/a30/reject`)[0]!.body).toEqual({ reason: 'abc' }));
    await waitFor(() => expect(screen.getByTestId('adjustment-row-a30')).toHaveTextContent('Imran Ahmed: Tasveer bhejo'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('ADJ-000030 radd')).toBeInTheDocument();
  });

  it('decided by someone else meanwhile (409 ADJUSTMENT_ALREADY_DECIDED): the row is read again and says so', async () => {
    let decided = false;
    stubApi(
      adjustmentRoutes({
        [`POST ${BASE}/a30/approve`]: () => {
          decided = true;
          return apiError(409, 'ADJUSTMENT_ALREADY_DECIDED', 'decided');
        },
        [`GET ${BASE}/a30`]: () => json(decided ? { ...REJECTED, id: 'a30', number: 'ADJ-000030' } : pending()),
      }),
    );
    renderAt(owner());
    await userEvent.click(await screen.findByRole('button', { name: 'OK karein ADJ-000030' }));
    const dialog = await screen.findByRole('dialog', { name: 'ADJ-000030' });
    await within(dialog).findByTestId('adjustment-detail');
    await userEvent.click(within(dialog).getByRole('button', { name: 'OK karein' }));
    expect(await screen.findByText('Already decided')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('adjustment-row-a30')).toHaveTextContent('Imran Ahmed: tasveer bhejo'));
  });

  it('"Item ke hisab se": lines with the same filters; an old free-text entry is "Purani entry" with its text and cannot be opened', async () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(owner());
    await screen.findByTestId('adjustment-row-a30');
    await userEvent.selectOptions(filter().getByLabelText('Halat'), 'POSTED');
    await userEvent.click(screen.getByRole('button', { name: 'Item ke hisab se' }));
    const row = await screen.findByTestId('adjustment-line-l1');
    expect(row).toHaveTextContent('Basmati rice RM-001ADJ-000029');
    expect(row).toHaveTextContent('4 kg');
    expect(row).toHaveTextContent('Rs 1,240');
    const old = screen.getByTestId('adjustment-line-old-1');
    expect(old).toHaveTextContent('Purani entry');
    expect(old).toHaveTextContent('Spilled tin');
    expect(old).toHaveTextContent('+ zyada');
    expect(old).toHaveTextContent('Lag gaya');
    expect(within(old).queryByRole('button')).toBeNull();
    expect(within(old).getAllByRole('cell')[6]).toHaveTextContent(/^—$/);
    const query = api.calls('GET', `${BASE}/lines`)[0]!.url.searchParams;
    expect(query.get('status')).toBe('POSTED');
    expect(query.get('date_to')).toBe(TODAY);

    await userEvent.click(within(row).getByRole('button', { name: 'ADJ-000029' }));
    expect(await screen.findByRole('dialog', { name: 'ADJ-000029' })).toBeInTheDocument();
  });

  it('"Item ke hisab se" without cost: a line without its optional figures, and a line with a null reason text', async () => {
    const plain = lineRow();
    delete plain.value;
    delete plain.value_estimated;
    delete plain.balance_after;
    stubApi(adjustmentRoutes({ [`GET ${BASE}`]: () => json([]), [`GET ${BASE}/lines`]: () => json([plain, { ...OLD_ROW, id: 'old-2', reason_text: null }]), [`GET ${BASE}/summary`]: () => json(SUMMARY_BARE) }));
    renderAt(keeper());
    expect(await screen.findByText('In filters mein koi adjustment nahi')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Item ke hisab se' }));
    expect(await screen.findByTestId('adjustment-line-l1')).toHaveTextContent('Ginti mein kam nikla');
    expect(screen.getByTestId('adjustment-line-old-2')).toHaveTextContent('Purani entry');
    expect(document.body).not.toHaveTextContent(/Rs|null|undefined/);
  });

  it('"Wajah ke hisab se": the server\'s summary per reason; Rs and last month only when sent; no totals are added here', async () => {
    const api = stubApi(adjustmentRoutes());
    const first = renderAt(owner());
    await screen.findByTestId('adjustment-row-a30');
    await userEvent.click(screen.getByRole('button', { name: 'Wajah ke hisab se' }));
    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows[0]).toHaveTextContent('WajahTarafLinesMiqdarRsPichle mahine');
    expect(rows[1]).toHaveTextContent('Ginti mein kam nikla− kam612.5 kg · 3 LRs 8,140Rs 6,920');
    expect(rows[2]).toHaveTextContent('Wapas aaya+ zyada36 pcsRs 1,780—');
    expect(rows[3]).toHaveTextContent(/^Purani entry− kam1———$/);
    expect(rows).toHaveLength(4);
    // One rule: the cards and this view follow the page's filters, in every view.
    const query = api.calls('GET', `${BASE}/summary`)[0]!.url.searchParams;
    expect([query.get('date_from'), query.get('date_to'), query.get('status')]).toEqual([`${TODAY.slice(0, 8)}01`, TODAY, null]);
    await userEvent.selectOptions(filter().getByLabelText('Halat'), 'POSTED');
    await waitFor(() => expect(api.calls('GET', `${BASE}/summary`).at(-1)!.url.searchParams.get('status')).toBe('POSTED'));
    await userEvent.selectOptions(filter().getByLabelText('Location'), 'loc-store');
    await waitFor(() => expect(api.calls('GET', `${BASE}/summary`).at(-1)!.url.searchParams.get('location_id')).toBe('loc-store'));
    first.unmount();

    stubApi(adjustmentRoutes({ [`GET ${BASE}`]: () => json([]), [`GET ${BASE}/summary`]: () => json(SUMMARY_BARE) }));
    renderAt(kitchen());
    await screen.findByLabelText('Adjustment summary');
    await userEvent.click(screen.getByRole('button', { name: 'Wajah ke hisab se' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')[0]).toHaveTextContent(/^WajahTarafLinesMiqdar$/);
    expect(document.body).not.toHaveTextContent('Rs');
  });

  it('filters go to the server; a wrong date range says so and sends no dates', async () => {
    const api = stubApi(adjustmentRoutes());
    renderAt(owner());
    await screen.findByTestId('adjustment-row-a30');
    await userEvent.selectOptions(filter().getByLabelText('Halat'), 'PENDING');
    await userEvent.selectOptions(filter().getByLabelText('Location'), 'loc-store');
    // Closed reasons stay in the filter (old lines keep them).
    await userEvent.selectOptions(filter().getByLabelText('Wajah'), 'r-closed');
    await waitFor(() => {
      const query = api.calls('GET', BASE).at(-1)!.url.searchParams;
      expect([query.get('status'), query.get('location_id'), query.get('reason_id')]).toEqual(['PENDING', 'loc-store', 'r-closed']);
    });
    expect(api.calls('GET', `${BASE}/reasons`)[0]!.url.searchParams.get('include_closed')).toBe('true');

    // QA MAJOR 1: the filters sit above the table's sticky header (z-10 / z-20), so the suggestions open over the rows.
    expect(screen.getByRole('form', { name: 'Filter' })).toHaveClass('relative', 'z-30');
    await userEvent.click(screen.getByRole('combobox', { name: 'Item' }));
    await userEvent.click(await screen.findByRole('option', { name: /Cooking oil/ }));
    await waitFor(() => expect(api.calls('GET', BASE).at(-1)!.url.searchParams.get('item_id')).toBe('item-oil'));

    await userEvent.clear(screen.getByLabelText('Kab tak'));
    await userEvent.type(screen.getByLabelText('Kab tak'), '2020-01-01');
    expect(await screen.findByText('"Kab se" pehle ka din ho.')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', BASE).at(-1)!.url.searchParams.get('date_from')).toBeNull());
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
  });

  it('a Kitchen login filters by its own kitchen and freezers; a Store Keeper by stores only (D-5)', async () => {
    stubApi(adjustmentRoutes());
    const names = () => within(filter().getByLabelText('Location')).getAllByRole('option').map(option => option.textContent);
    const first = renderAt(kitchen());
    await waitFor(() => expect(names()).toEqual(['Sab', 'Upper Kitchen', 'Upper Freezer']));
    first.unmount();
    renderAt(keeper());
    await waitFor(() => expect(names()).toEqual(['Sab', 'Main Store', 'Old Store']));
  });

  it('CSV (Excel) downloads the view on screen with its filters; Print / PDF prints the rows', async () => {
    const createUrl = vi.fn(() => 'blob:adjustments');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const api = stubApi(
      adjustmentRoutes({
        [`GET ${BASE}/export.csv`]: () => new Response('a,b\n', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="adjustments.csv"' } }),
      }),
    );
    renderAt(owner());
    await screen.findByTestId('adjustment-row-a30');
    await userEvent.selectOptions(filter().getByLabelText('Halat'), 'POSTED');
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(createUrl).toHaveBeenCalled());
    const query = api.calls('GET', `${BASE}/export.csv`)[0]!.url.searchParams;
    expect([query.get('view'), query.get('status'), query.get('date_to')]).toEqual(['documents', 'POSTED', TODAY]);

    let printed = '';
    print.mockImplementation(() => {
      printed = document.querySelector('[data-testid="a4-print-root"]')!.textContent!;
    });
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(printed).toContain('Stock Adjustments');
    expect(printed).toContain('Har adjustment');
    expect(printed).toContain('ADJ-000029');
    expect(printed).toContain('Rs 2,905');

    await userEvent.click(screen.getByRole('button', { name: 'Wajah ke hisab se' }));
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(api.calls('GET', `${BASE}/export.csv`)).toHaveLength(2));
    const reasons = api.calls('GET', `${BASE}/export.csv`)[1]!.url.searchParams;
    expect([reasons.get('view'), reasons.get('status'), reasons.get('date_to')]).toEqual(['reasons', 'POSTED', TODAY]);
  });

  it('?open=<id> opens that document; closing it drops the parameter', async () => {
    stubApi(adjustmentRoutes());
    const { router } = renderAt(keeper(), '/stock/adjustments?open=a29');
    const dialog = await screen.findByRole('dialog', { name: 'ADJ-000029' });
    const detail = await within(dialog).findByTestId('adjustment-detail');
    expect(within(detail).getByRole('columnheader', { name: 'Baad mein' })).toBeInTheDocument();
    expect(within(detail).getAllByRole('row')[2]).toHaveTextContent('Cooking oil CO-001− kam1.5 LStaff ka khanaFryer bharna40.5Rs 1,665');
    // Not an approver: no decision buttons.
    expect(within(dialog).queryByRole('button', { name: /OK karein|Radd/ })).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Wapas' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('a stock change elsewhere re-reads the list and the cards once (debounced); load and read errors can be retried', async () => {
    let fail = true;
    const api = stubApi(
      adjustmentRoutes({
        [`GET ${BASE}`]: () => (fail ? apiError(500, 'INTERNAL_ERROR', 'Operation failed') : json([pending()])),
      }),
    );
    renderAt(owner());
    expect(await screen.findByText("Couldn't load adjustments")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Try again|Retry/ }));
    await screen.findByTestId('adjustment-row-a30');
    const before = api.calls('GET', BASE).length;
    const cards = api.calls('GET', `${BASE}/summary`).length;
    act(() => {
      for (const version of ['5', '6']) dispatchLiveData({ type: 'STOCK_POSITION', id: 'item-rice:loc-store', version, op: 'UPSERT', fields: { item_id: 'item-rice', location_id: 'loc-store', quantity: '1' } });
    });
    await waitFor(() => expect(api.calls('GET', BASE)).toHaveLength(before + 1));
    await waitFor(() => expect(api.calls('GET', `${BASE}/summary`)).toHaveLength(cards + 1));
  });
});
