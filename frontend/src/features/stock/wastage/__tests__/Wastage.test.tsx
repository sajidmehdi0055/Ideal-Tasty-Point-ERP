import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../../design-system/components';
import type { CurrentUser } from '../../../../lib/auth-types';
import { dispatchLiveData } from '../../../../lib/live';
import { useNavBadge } from '../../../../lib/nav-badges';
import { fakeUser, TestAuthProvider } from '../../../../test/auth';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { apiError, json, stubApi } from '../../../catalog-settings/__tests__/fetch-routes';
import { MovementTypeTag } from '../../components/Tags';
import { MOVEMENT_TYPES } from '../../types';
import type { WastageRow, WastageSummary } from '../types';
import { WastagePage } from '../WastagePage';
import { detailOf, entryRow, FOOD_ROW, SUMMARY, wastageRoutes } from './fixtures';

/* Mahir 5.5 frontend (docs/engineering/mahir-5.5-wastage-contract.md 5, 7 "Frontend"). */

afterEach(() => vi.unstubAllGlobals());

function renderPage(user: CurrentUser, entry = '/stock/wastage') {
  const router = createMemoryRouter([{ path: '/stock/wastage', element: <WastagePage /> }], { initialEntries: [entry] });
  return {
    router,
    ...render(
      <ToastProvider>
        <TestAuthProvider user={user}>
          <RouterProvider router={router} />
        </TestAuthProvider>
      </ToastProvider>,
    ),
  };
}

const owner = () => fakeUser('OWNER');
const kitchen = () => fakeUser('KITCHEN');

describe('Wastage list (contract 5)', () => {
  it('shows no page without wastage.view', () => {
    stubApi(wastageRoutes());
    renderPage(fakeUser('CASHIER'));
    expect(screen.getByText("You don't have access to Wastage")).toBeInTheDocument();
  });

  it('Owner: three cards with Rs, rows with Rs, spare rows read-only, today by default; the nav badge shows the waiting count', async () => {
    const api = stubApi(wastageRoutes());
    renderPage(owner());
    const summary = await screen.findByLabelText('Wastage summary');
    expect(summary).toHaveTextContent('Aaj ki wastage');
    expect(summary).toHaveTextContent('Rs 3,180');
    expect(summary).toHaveTextContent('7 entries');
    expect(summary).toHaveTextContent('Manzoori baqi');
    expect(summary).toHaveTextContent('stock abhi kam nahi hua');
    expect(summary).toHaveTextContent('Kharab');

    const pending = await screen.findByTestId('wastage-row-w1');
    expect(pending).toHaveTextContent('Mozzarella cheese');
    expect(pending).toHaveTextContent('2 kg');
    expect(pending).toHaveTextContent('≈ Rs 1,100');
    expect(pending).toHaveTextContent('Baqi');
    expect(within(pending).getByRole('button', { name: 'Approve WST-000001' })).toBeInTheDocument();

    const food = screen.getByTestId('wastage-row-w2');
    expect(food).toHaveTextContent('Tikka Pizza · Large');
    expect(food).toHaveTextContent('2 plate · Dine-in');
    expect(food).toHaveTextContent('Rs 340');
    expect(food).toHaveTextContent('Manzoor');
    expect(within(food).queryByRole('button', { name: /Approve/ })).toBeNull();

    const spare = screen.getByTestId('wastage-row-sp1');
    expect(spare).toHaveTextContent('Spare (cancel)');
    expect(spare).toHaveTextContent('Cancel #45');
    expect(spare).toHaveTextContent('POS-5');
    expect(spare).not.toHaveTextContent('Rs');
    expect(within(spare).queryAllByRole('button')).toHaveLength(0);

    const query = api.calls('GET', '/api/inventory/wastage')[0]!.url.searchParams;
    expect(query.get('status')).toBeNull();
    expect(query.get('date_from')).toBe(SUMMARY.date);
    expect(query.get('date_to')).toBe(SUMMARY.date);
    const badge = renderHook(() => useNavBadge('/stock/wastage'));
    await waitFor(() => expect(badge.result.current).toBe(2));
  });

  it('without purchase.view: no Rs anywhere (cards count entries); a Kitchen login cannot decide', async () => {
    stubApi(
      wastageRoutes({
        'GET /api/inventory/wastage': () => {
          const row: Partial<WastageRow> = entryRow({ can_decide: false });
          delete row.value;
          delete row.value_is_estimate;
          return json([row]);
        },
        'GET /api/inventory/wastage/summary': () => {
          const rest: Partial<WastageSummary> = { ...SUMMARY };
          delete rest.value_today;
          return json(rest);
        },
      }),
    );
    renderPage(kitchen());
    const summary = await screen.findByLabelText('Wastage summary');
    expect(summary).toHaveTextContent('entries today');
    expect(summary).not.toHaveTextContent('Rs');
    const row = await screen.findByTestId('wastage-row-w1');
    expect(row).not.toHaveTextContent('Rs');
    expect(screen.queryByRole('columnheader', { name: /Rs/ })).toBeNull();
    expect(within(row).queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(screen.getByText(/Spare \(cancel\)" POS-5/)).not.toHaveTextContent('average rate');
  });

  it('tabs and filters go to the server; Manzoori baqi ignores the dates', async () => {
    const api = stubApi(wastageRoutes());
    renderPage(owner());
    await screen.findByTestId('wastage-row-w1');
    await userEvent.click(screen.getByRole('tab', { name: 'Manzoori baqi' }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/wastage')).toHaveLength(2));
    let query = api.calls('GET', '/api/inventory/wastage')[1]!.url.searchParams;
    expect(query.get('status')).toBe('PENDING');
    expect(query.get('date_from')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Range' })).toBeNull();

    await userEvent.click(screen.getByRole('tab', { name: 'Rad' }));
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'FOOD');
    await userEvent.selectOptions(screen.getByLabelText('Reason'), 'BURNT');
    await userEvent.selectOptions(await screen.findByLabelText('Location'), 'loc-upper-kitchen');
    await waitFor(() => {
      query = api.calls('GET', '/api/inventory/wastage').at(-1)!.url.searchParams;
      expect(query.get('location_id')).toBe('loc-upper-kitchen');
    });
    expect(query.get('status')).toBe('REJECTED');
    expect(query.get('kind')).toBe('FOOD');
    expect(query.get('reason')).toBe('BURNT');
    expect(query.get('date_from')).toBe(SUMMARY.date);
  });

  it('loading, error with Retry, and the empty waiting tab', async () => {
    let fail = true;
    stubApi(
      wastageRoutes({
        'GET /api/inventory/wastage': ({ url }) =>
          fail ? apiError(500, 'INTERNAL', 'Server error') : json(url.searchParams.get('status') === 'PENDING' ? [] : [entryRow()]),
      }),
    );
    renderPage(owner());
    expect(screen.getByText('Loading wastage…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load wastage")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Retry|Try again/ }));
    await screen.findByTestId('wastage-row-w1');
    await userEvent.click(screen.getByRole('tab', { name: 'Manzoori baqi' }));
    expect(await screen.findByText('Nothing is waiting for approval')).toBeInTheDocument();
  });

  it('Export Excel downloads the CSV of the same filters', async () => {
    const createUrl = vi.fn(() => 'blob:wastage');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const api = stubApi(
      wastageRoutes({
        'GET /api/inventory/wastage/export.csv': () =>
          new Response('a,b\n', { status: 200, headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="wastage-today.csv"' } }),
      }),
    );
    renderPage(owner());
    await screen.findByTestId('wastage-row-w1');
    await userEvent.click(screen.getByRole('tab', { name: 'Manzoor' }));
    await userEvent.click(screen.getByRole('button', { name: /Export Excel/ }));
    await waitFor(() => expect(createUrl).toHaveBeenCalled());
    const query = api.calls('GET', '/api/inventory/wastage/export.csv')[0]!.url.searchParams;
    expect(query.get('status')).toBe('APPROVED');
    expect(query.get('date_from')).toBe(SUMMARY.date);
  });

  it('a too-large export says so', async () => {
    stubApi(wastageRoutes({ 'GET /api/inventory/wastage/export.csv': () => apiError(400, 'WASTAGE_EXPORT_TOO_LARGE', 'Too many', { max_rows: 5000 }) }));
    renderPage(owner());
    await screen.findByTestId('wastage-row-w1');
    await userEvent.click(screen.getByRole('button', { name: /Export Excel/ }));
    expect(await screen.findByText(/at most 5,000/)).toBeInTheDocument();
  });

  it('a live WASTAGE change re-reads the page and the cards once (debounced)', async () => {
    const api = stubApi(wastageRoutes());
    renderPage(owner());
    await screen.findByTestId('wastage-row-w1');
    await waitFor(() => expect(api.calls('GET', '/api/inventory/wastage/summary')).toHaveLength(1));
    act(() => {
      dispatchLiveData({ type: 'WASTAGE', id: 'w9', version: '1', op: 'UPSERT', fields: { id: 'w9', status: 'PENDING', location_ids: ['loc-upper-kitchen'], live_version: '1' } });
      dispatchLiveData({ type: 'WASTAGE', id: 'w1', version: '2', op: 'UPSERT', fields: { id: 'w1', status: 'APPROVED', location_ids: ['loc-lower-kitchen'], live_version: '2' } });
    });
    await waitFor(() => expect(api.calls('GET', '/api/inventory/wastage')).toHaveLength(2));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/wastage/summary')).toHaveLength(2));
  });
});

describe('Decide (contract 1.2, 5)', () => {
  it('Manzoor sends APPROVE with an Idempotency-Key; the row shows the answer', async () => {
    const api = stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage/w1/decision': () => json(detailOf(entryRow({ status: 'APPROVED', can_decide: false, value_is_estimate: false, live_version: '2' }))),
      }),
    );
    renderPage(owner());
    const row = await screen.findByTestId('wastage-row-w1');
    // The buttons' column is pinned to the right edge (as Item Master's Actions), header and cell: in view at 1280 and 1366.
    expect(screen.getByRole('columnheader', { name: 'Actions' })).toHaveClass('sticky', 'right-0');
    expect(within(row).getByRole('button', { name: 'Approve WST-000001' }).closest('td')).toHaveClass('sticky', 'right-0');
    expect(within(row).getByRole('button', { name: 'Reject WST-000001' }).closest('td')).toHaveClass('sticky', 'right-0');
    await userEvent.click(within(row).getByRole('button', { name: 'Approve WST-000001' }));
    await waitFor(() => expect(row).toHaveTextContent('Manzoor'));
    expect(within(row).queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(api.calls('POST', '/api/inventory/wastage/w1/decision')[0]!.body).toEqual({ decision: 'APPROVE' });
    const init = api.fetchMock.mock.calls.find(([url]) => String(url).endsWith('/decision'))![1] as RequestInit;
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(await screen.findByText('WST-000001 approved')).toBeInTheDocument();
  });

  it('Rad needs a note (3 to 200), then sends REJECT with it', async () => {
    const api = stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage/w1/decision': () => json(detailOf(entryRow({ status: 'REJECTED', can_decide: false, decision_note: 'Not wasted' }))),
      }),
    );
    renderPage(owner());
    const row = await screen.findByTestId('wastage-row-w1');
    await userEvent.click(within(row).getByRole('button', { name: 'Reject WST-000001' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rad karo' }));
    expect(within(dialog).getByText(/The note is required/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/wastage/w1/decision')).toHaveLength(0);
    await userEvent.type(within(dialog).getByLabelText('Note (required)'), '  Not wasted ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rad karo' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls('POST', '/api/inventory/wastage/w1/decision')[0]!.body).toEqual({ decision: 'REJECT', note: 'Not wasted' });
    expect(row).toHaveTextContent('Rad');
  });

  it('409 WASTAGE_NOT_PENDING reloads the row from `current` and says someone decided first', async () => {
    stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage/w1/decision': () =>
          apiError(409, 'WASTAGE_NOT_PENDING', 'Already decided', { current: entryRow({ status: 'REJECTED', can_decide: false, live_version: '3' }) }),
      }),
    );
    renderPage(owner());
    const row = await screen.findByTestId('wastage-row-w1');
    await userEvent.click(within(row).getByRole('button', { name: 'Approve WST-000001' }));
    expect(await screen.findByText(/already decided by someone else/)).toBeInTheDocument();
    await waitFor(() => expect(row).toHaveTextContent('Rad'));
    expect(within(row).queryByRole('button', { name: /Approve/ })).toBeNull();
  });

  it('409 WASTAGE_COUNT_OPEN keeps the row pending and says to approve after the count is finalised or cancelled', async () => {
    stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage/w1/decision': () => apiError(409, 'WASTAGE_COUNT_OPEN', 'A stock count is still open'),
      }),
    );
    renderPage(owner());
    const row = await screen.findByTestId('wastage-row-w1');
    await userEvent.click(within(row).getByRole('button', { name: 'Approve WST-000001' }));
    expect(await screen.findByText(/stock count of this item at this place is still open\. Approve this wastage after the count is finalised or cancelled/)).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Approve WST-000001' })).toBeInTheDocument();
  });

  it('?open=<id> opens the entry: lines, stock now, Rs, a line covered by a count, and Manzoor', async () => {
    const detail = detailOf(entryRow(), {
      lines: [
        { line_no: 1, item: { id: 'item-cheese', code: 'RM-010', name: 'Mozzarella cheese', base_uom: 'KG' }, quantity_base: '2.000000', stock_now: '5.000000', rate: '550.00', rate_source: 'AVERAGE', cost: '1100.00', covered_by_count: { count_number: 'CNT-000045' } },
      ],
    });
    const api = stubApi(
      wastageRoutes({
        'GET /api/inventory/wastage/w1': () => json(detail),
        'POST /api/inventory/wastage/w1/decision': () => json({ ...detail, status: 'APPROVED', can_decide: false }),
      }),
    );
    renderPage(owner(), '/stock/wastage?open=w1');
    const dialog = await screen.findByRole('dialog');
    const body = await within(dialog).findByTestId('wastage-detail');
    expect(body).toHaveTextContent('Fridge raat ko band raha');
    expect(body).toHaveTextContent('Upper Kitchen Login (Kitchen)');
    expect(within(body).getByTestId('wastage-line-1')).toHaveTextContent('Already in stock count CNT-000045');
    expect(within(body).getByTestId('wastage-line-1')).toHaveTextContent('5 kg');
    expect(within(body).getByTestId('wastage-detail-total')).toHaveTextContent('≈ Rs 1,100');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Manzoor' }));
    await waitFor(() => expect(api.calls('POST', '/api/inventory/wastage/w1/decision')).toHaveLength(1));
  });

  it('an approved entry says which rate each Rs came from (old, default, batch; nothing for the average) and why one is missing', async () => {
    const stored = (line_no: number, name: string, rate_source: 'PURCHASE' | 'DEFAULT' | 'BATCH_RECIPE' | 'AVERAGE' | null) => ({
      line_no, item: { id: `i${line_no}`, code: `RM-${line_no}`, name, base_uom: 'KG' }, quantity_base: '1.000000', rate: rate_source && '100.00', rate_source,
      cost: rate_source && '100.00', covered_by_count: null,
    });
    const detail = detailOf(entryRow({ status: 'APPROVED', can_decide: false, value: null, value_is_estimate: false }), { unpriced_lines: 1,
      lines: [stored(1, 'Onion', 'PURCHASE'), stored(2, 'Tomato', 'DEFAULT'), stored(3, 'Dough', 'BATCH_RECIPE'), stored(4, 'Cheese', 'AVERAGE'), stored(5, 'Spice', null)] });
    stubApi(wastageRoutes({ 'GET /api/inventory/wastage/w1': () => json(detail) }));
    renderPage(owner(), '/stock/wastage?open=w1');
    const body = await within(await screen.findByRole('dialog')).findByTestId('wastage-detail');
    const texts = [1, 2, 3, 4, 5].map(no => within(body).getByTestId(`wastage-line-${no}`).lastElementChild!.textContent);
    expect(texts).toEqual(['Rs 100purana: aakhri khareed ka rate', 'Rs 100default price', 'Rs 100batch recipe', 'Rs 100', 'no rate']);
    expect(within(body).getByTestId('no-rate-note')).toHaveTextContent('Rate nahi: us waqt is cheez ki receiving ya default price nahi thi');
  });
});

describe('Wastage likhein (contract 5)', () => {
  it('Kitchen: its kitchen preselected, its freezer selectable, no other location; RAW item, below-zero warning, send for approval', async () => {
    const api = stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage': () => json(detailOf(entryRow({ id: 'w5', wastage_number: 'WST-000005', can_decide: false })), 201),
      }),
    );
    renderPage(fakeUser('KITCHEN', { permissions: [...fakeUser('KITCHEN').permissions, 'stock.view'] }));
    const form = await screen.findByRole('form', { name: 'Wastage likhein' });
    const where = within(form).getByLabelText(/Jagah/) as HTMLSelectElement;
    expect(where.value).toBe('loc-upper-kitchen');
    expect([...where.options].map(option => option.textContent)).toEqual(['Choose…', 'Upper Kitchen', 'Upper Freezer']);
    expect(within(form).getByRole('button', { name: 'Manzoori ke liye bhejo' })).toBeInTheDocument();

    await userEvent.click(within(form).getByRole('button', { name: 'Manzoori ke liye bhejo' }));
    expect(within(form).getByText('Choose the stock item.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/wastage')).toHaveLength(0);

    // Kacha maal offers no WIP item.
    await userEvent.type(within(form).getByRole('combobox', { name: 'Stock item' }), 'i');
    const options = await within(await within(form).findByRole('listbox', { name: 'Stock items' })).findAllByRole('option');
    expect(options.some(option => option.textContent?.includes('Dough ball'))).toBe(false);
    await userEvent.click(options.find(option => option.textContent?.includes('Mozzarella cheese'))!);
    await userEvent.type(within(form).getByLabelText('Miqdar'), '2');
    await userEvent.selectOptions(within(form).getByLabelText('Wajah'), 'SPOILED');

    const preview = await within(form).findByTestId('wastage-preview');
    expect(preview).toHaveTextContent('Stock se kam hoga:');
    expect(within(preview).getByTestId('stock-now-item-cheese')).toHaveTextContent('Stock abhi 1.5 kg');
    expect(within(preview).getByTestId('below-zero-warning')).toBeInTheDocument();
    expect(preview).not.toHaveTextContent('Rs');
    const previewQuery = api.calls('GET', '/api/inventory/wastage/preview').at(-1)!.url.searchParams;
    expect(previewQuery.get('kind')).toBe('RAW');
    expect(previewQuery.get('item_id')).toBe('item-cheese');
    expect(previewQuery.get('location_id')).toBe('loc-upper-kitchen');

    await userEvent.click(within(form).getByRole('button', { name: 'Manzoori ke liye bhejo' }));
    await waitFor(() => expect(api.calls('POST', '/api/inventory/wastage')).toHaveLength(1));
    expect(api.calls('POST', '/api/inventory/wastage')[0]!.body).toEqual({
      kind: 'RAW', location_id: 'loc-upper-kitchen', item_id: 'item-cheese', pack_variant_id: null, quantity: '2', reason: 'SPOILED',
    });
    expect(await screen.findByText('WST-000005 sent for approval')).toBeInTheDocument();
    expect(await screen.findByTestId('wastage-row-w5')).toBeInTheDocument();
  });

  it('Tayyar cheez offers only WIP items', async () => {
    stubApi(wastageRoutes());
    renderPage(owner());
    const form = await screen.findByRole('form', { name: 'Wastage likhein' });
    await userEvent.click(within(form).getByRole('radio', { name: 'Tayyar cheez (batch)' }));
    await userEvent.type(within(form).getByRole('combobox', { name: 'Batch item' }), 'i');
    const options = await within(await within(form).findByRole('listbox', { name: 'Stock items' })).findAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) expect(option).toHaveTextContent('WIP');
  });

  it('Food: kitchens only, menu size with a recipe, order type, recipe preview with Rs; Doosri needs a note; the Owner saves and approves', async () => {
    const api = stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage': () => json(detailOf(FOOD_ROW, { id: 'w6', wastage_number: 'WST-000006' }), 201),
      }),
    );
    renderPage(owner());
    const form = await screen.findByRole('form', { name: 'Wastage likhein' });
    await userEvent.click(within(form).getByRole('radio', { name: 'Food item (bana khana)' }));
    const where = within(form).getByLabelText(/Jagah/) as HTMLSelectElement;
    expect([...where.options].map(option => option.textContent)).toEqual(['Choose…', 'Upper Kitchen', 'Lower Kitchen']);
    expect(where.value).toBe('loc-upper-kitchen');

    await userEvent.click(await within(form).findByRole('button', { name: /Tikka Pizza · Large/ }));
    await userEvent.click(within(form).getByRole('radio', { name: 'Takeaway' }));
    await userEvent.type(within(form).getByLabelText(/Miqdar/), '2');
    await userEvent.selectOptions(within(form).getByLabelText('Wajah'), 'OTHER');
    const preview = await within(form).findByTestId('wastage-preview');
    expect(preview).toHaveTextContent('Recipe se kam hoga (2 plate, Takeaway):');
    expect(preview).toHaveTextContent('Mozzarella cheese 0.36 kg');
    expect(within(preview).getByTestId('wastage-preview-total')).toHaveTextContent('1 line without rate');
    expect(within(preview).getByTestId('no-rate-note')).toHaveTextContent('Rate nahi: receiving ya default price chahiye');
    const previewQuery = api.calls('GET', '/api/inventory/wastage/preview').at(-1)!.url.searchParams;
    expect(previewQuery.get('menu_item_size_id')).toBe('size-tikka-l');
    expect(previewQuery.get('order_type')).toBe('TAKEAWAY');

    const save = within(form).getByRole('button', { name: 'Likho aur manzoor karo' });
    await userEvent.click(save);
    expect(within(form).getByText(/Note is required/)).toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText(/Note/), 'Customer ne wapas kar diya');
    await userEvent.click(save);
    await waitFor(() => expect(api.calls('POST', '/api/inventory/wastage')).toHaveLength(1));
    expect(api.calls('POST', '/api/inventory/wastage')[0]!.body).toEqual({
      kind: 'FOOD', location_id: 'loc-upper-kitchen', menu_item_size_id: 'size-tikka-l', order_type: 'TAKEAWAY', quantity: '2', reason: 'OTHER', note: 'Customer ne wapas kar diya',
    });
  });

  it('a failed save keeps its Idempotency-Key for Retry; the server message is shown', async () => {
    let calls = 0;
    const api = stubApi(
      wastageRoutes({
        'POST /api/inventory/wastage': () => {
          calls += 1;
          return calls === 1 ? apiError(409, 'WASTAGE_LOCATION_INVALID') : json(detailOf(entryRow({ id: 'w7', wastage_number: 'WST-000007' })), 201);
        },
      }),
    );
    renderPage(fakeUser('STORE_KEEPER'));
    const form = await screen.findByRole('form', { name: 'Wastage likhein' });
    await userEvent.selectOptions(within(form).getByLabelText(/Jagah/), 'loc-store');
    await userEvent.type(within(form).getByRole('combobox', { name: 'Stock item' }), 'moz');
    await userEvent.click(await within(form).findByRole('option', { name: /Mozzarella cheese/ }));
    await userEvent.type(within(form).getByLabelText('Miqdar'), '1.5');
    await userEvent.selectOptions(within(form).getByLabelText('Wajah'), 'EXPIRED');
    await userEvent.click(within(form).getByRole('button', { name: 'Manzoori ke liye bhejo' }));
    expect(await within(form).findByText(/Food wastage is written at a kitchen/)).toBeInTheDocument();
    await userEvent.click(within(form).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls).toBe(2));
    const keys = api.fetchMock.mock.calls
      .filter(([url, init]) => String(url) === '/api/inventory/wastage' && (init as RequestInit).method === 'POST')
      .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']);
    expect(keys[0]).toBe(keys[1]);
  });
});

describe('Shared pieces (contract 5)', () => {
  it('the sidebar has Wastage for wastage.view after Production', () => {
    const stock = navSectionsFor(fakeUser('OWNER').permissions, 'OWNER').find(section => section.label === 'Kitchen & recipes')!;
    const labels = stock.items.map(item => item.label);
    expect(labels.indexOf('Wastage')).toBe(labels.indexOf('Production') + 1);
    expect(navSectionsFor(['item.view'], 'CASHIER').flatMap(section => section.items).some(item => item.to === '/stock/wastage')).toBe(false);
  });

  it('the ledger knows the WASTAGE movement (filter option and danger tag)', () => {
    expect(MOVEMENT_TYPES).toContain('WASTAGE');
    render(<MovementTypeTag type="WASTAGE" />);
    expect(screen.getByText('Wastage')).toHaveClass('text-danger-700');
  });
});
