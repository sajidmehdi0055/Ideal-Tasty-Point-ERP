import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../../design-system/components';
import type { CurrentUser, PermissionCode } from '../../../../lib/auth-types';
import { fakeUser } from '../../../../test/auth';
import { TestAuthProvider } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { BatchesRedirect } from '../../../../app/legacy-redirects';
import { apiError, json, stubApi, type RouteHandler } from '../../../catalog-settings/__tests__/fetch-routes';
import { stockItem } from '../../../recipes/__tests__/fixtures';
import { location } from '../../__tests__/fixtures';
import { checkShare, quickSizes, scalePercent, shareSummary } from '../model';
import { ProductionPage } from '../ProductionPage';
import type { CreateBody, EditBody, ProductionDetail, ProductionItem, ProductionPlan, ProductionRow } from '../types';

/* Mahir 5.4 Production (docs/engineering/mahir-5.4-production-contract.md 5; PKQ-121, PKQ-122). */

const T = '2026-12-19T05:30:00.000Z';
const STORE = location('loc-main', 'Main Store', 'STORE');
const UPPER = location('loc-upper-kitchen', 'Upper Kitchen', 'KITCHEN');
const FREEZER = location('loc-freezer', 'Freezer', 'FREEZER');
const LOCATIONS = [STORE, UPPER, FREEZER];

const RICE: ProductionItem = {
  item_id: 'item-rice', code: 'WIP-100', name: 'Biryani rice', name_ur: null, base_uom: 'KG', packs: [],
  recipe: { version_id: 'rv-1', output_quantity: '20.000000' }, recent_make: ['12.000000'],
};
const BONELESS: ProductionItem = { item_id: 'item-boneless', code: 'WIP-200', name: 'Boneless', name_ur: null, base_uom: 'KG', packs: [], recipe: null, recent_make: [] };
const HADDI: ProductionItem = { item_id: 'item-haddi', code: 'WIP-201', name: 'Haddi', name_ur: null, base_uom: 'KG', packs: [], recipe: null, recent_make: [] };

function omit<T extends object, K extends keyof T>(value: T, keys: K[]): Omit<T, K> {
  const copy = { ...value };
  for (const key of keys) delete copy[key];
  return copy;
}

function plan(make: string): ProductionPlan {
  const scale = Number(make) / 20;
  return {
    version_id: 'rv-1', output_quantity: '20.000000', scale: scale.toFixed(6),
    lines: [
      { recipe_line_no: 1, item: { id: 'item-basmati', code: 'RM-1', name: 'Basmati rice', base_uom: 'KG', is_wip: false }, planned_quantity_base: (8.16 * scale).toFixed(6), packs: [], stock_now: '42.000000', rate: '300.00', line_cost: '4896.00' },
      { recipe_line_no: 2, item: { id: 'item-onion', code: 'RM-2', name: 'Onion', base_uom: 'KG', is_wip: false }, planned_quantity_base: (3.3 * scale).toFixed(6), packs: [], stock_now: '4.000000', rate: '100.00', line_cost: '660.00' },
    ],
  };
}
/** The server leaves out stock_now / rate / line_cost without stock.view / purchase.view. */
function planWithout(make: string): ProductionPlan {
  const full = plan(make);
  return { ...full, lines: full.lines.map(line => omit(line, ['stock_now', 'rate', 'line_cost'])) };
}

function detail(overrides: Partial<ProductionDetail> = {}): ProductionDetail {
  return {
    id: 'p1', batch_number: 'PB-000200', kind: 'BATCH', mode: 'RECIPE', status: 'DRAFT', location: { id: UPPER.id, name: UPPER.name },
    item: { id: 'item-rice', code: 'WIP-100', name: 'Biryani rice', name_ur: null, base_uom: 'KG' },
    make_quantity_base: '40.000000', quantity: '39.500000', quantity_base: '39.500000', pack_label: null,
    outputs: [{ output_no: 1, item: { id: 'item-rice', code: 'WIP-100', name: 'Biryani rice', name_ur: null, base_uom: 'KG' }, quantity: '39.500000', quantity_base: '39.500000', pack_label: null, share_pct: '100.00', pack_variant_id: null }],
    revision: 0, note: null, reason: null, reversal_of: null, reversed_by: null, recorded_by: { id: 'user-owner', name: 'Imran Ahmed', role: 'OWNER' }, finalized_by: null,
    created_at: T, finalized_at: null, business_date: '2026-12-19', can_edit: true, can_finalize: true, can_reverse: false,
    recipe: { version_id: 'rv-1', version_no: 3, output_quantity: '20.000000', scale: '2.000000' },
    lines: [
      { line_no: 1, item: { id: 'item-basmati', code: 'RM-1', name: 'Basmati rice', base_uom: 'KG' }, recipe_line_no: 1, planned_quantity_base: '16.320000', pack_variant_id: null, pack_label: null, quantity: '16.500000', quantity_base: '16.500000', stock_now: '42.000000' },
      { line_no: 2, item: { id: 'item-onion', code: 'RM-2', name: 'Onion', base_uom: 'KG' }, recipe_line_no: 2, planned_quantity_base: '6.600000', pack_variant_id: null, pack_label: null, quantity: '6.600000', quantity_base: '6.600000', stock_now: '4.000000' },
    ],
    costs: null,
    ...overrides,
  };
}
function row(overrides: Partial<ProductionRow> = {}): ProductionRow {
  return { ...(omit(detail(), ['recipe', 'lines', 'costs']) as unknown as ProductionRow), ...overrides };
}
const OLD_ROW = row({
  id: 'old', batch_number: 'PB-000100', mode: null, status: 'FINALIZED', make_quantity_base: null, finalized_at: null, can_edit: false, can_finalize: false, can_reverse: true,
  item: { id: 'item-dough', code: 'WIP-001', name: 'Dough ball', name_ur: null, base_uom: 'PCS' }, quantity: '20.000000', quantity_base: '20.000000',
  outputs: [{ output_no: 1, item: { id: 'item-dough', code: 'WIP-001', name: 'Dough ball', name_ur: null, base_uom: 'PCS' }, quantity: '20.000000', quantity_base: '20.000000', pack_label: null, share_pct: null }],
});

function user(role: CurrentUser['role'], permissions: PermissionCode[]): CurrentUser {
  return fakeUser(role, { permissions });
}
const RECORD: PermissionCode[] = ['item.view', 'location.view', 'production.batch.view', 'production.batch.record'];
const OWNER_ALL = user('OWNER', [...RECORD, 'stock.view', 'purchase.view', 'transfer.send']);
const OWNER_PLAIN = user('OWNER', RECORD);

function routes(extra: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/inventory/locations': () => json(LOCATIONS),
    'GET /api/inventory/productions': () => json([]),
    'GET /api/inventory/production-items': ({ url }) => json(url.searchParams.get('mode') === 'MANUAL' ? [BONELESS, HADDI] : [RICE]),
    'GET /api/inventory/production-plan': ({ url }) => json(plan(url.searchParams.get('make_quantity') ?? '20')),
    'GET /api/inventory/items': () => json([]),
    ...extra,
  };
}

function renderAt(who: CurrentUser, entry: string) {
  const router = createMemoryRouter(
    [
      { path: '/stock/production', element: <ProductionPage /> },
      { path: '/stock/production/:id', element: <ProductionPage /> },
      { path: '/stock/batches', element: <BatchesRedirect /> },
    ],
    { initialEntries: [entry] },
  );
  render(
    <ToastProvider>
      <TestAuthProvider user={who}>
        <RouterProvider router={router} />
      </TestAuthProvider>
    </ToastProvider>,
  );
  return router;
}

beforeEach(() => {
  stubMatchMedia({ wide: true });
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('model (contract 1.2, 1.5)', () => {
  it('shares: 70 + 30 = 100 ok; 70 + 29 = 99 not; format 0.01 … 100 with two decimals', () => {
    expect(shareSummary(['70', '30'])).toMatchObject({ ok: true, text: '70 + 30 = 100%' });
    expect(shareSummary(['70', '29'])).toMatchObject({ ok: false, complete: true, text: '70 + 29 = 99%' });
    expect(shareSummary(['33.33', '33.33', '33.34']).ok).toBe(true);
    expect(shareSummary(['70', ''])).toMatchObject({ ok: false, complete: false });
    expect(checkShare('0')).toHaveProperty('error');
    expect(checkShare('100.5')).toHaveProperty('error');
    expect(checkShare('12.345')).toHaveProperty('error');
  });
  it('scale and quick sizes: 40 of a 20 kg recipe = 200 %; × 0.5, × 1, × 2 then the recent amounts', () => {
    expect(scalePercent('40', '20.000000')).toBe('200%');
    expect(scalePercent('6', '8')).toBe('75%');
    expect(quickSizes('20.000000', ['12.000000', '20.000000'])).toEqual(['10', '20', '40', '12']);
  });
});

describe('Production list', () => {
  it('tabs Aaj / Draft / Finalized / Reversed / Cancelled; chips; old PRD-0 rows as "Batch (old)"; several outputs as "+ n"', async () => {
    const api = stubApi(
      routes({
        'GET /api/inventory/productions': () =>
          json([
            row(),
            row({ id: 'p2', batch_number: 'PB-000201', mode: 'MANUAL', status: 'FINALIZED', can_edit: false, reversed_by: { id: 'r1', batch_number: 'PB-000202', at: T, by_name: 'Imran' },
              outputs: [
                { output_no: 1, item: { id: 'item-boneless', code: 'WIP-200', name: 'Boneless', name_ur: null, base_uom: 'KG' }, quantity: '6.000000', quantity_base: '6.000000', pack_label: null, share_pct: '70.00' },
                { output_no: 2, item: { id: 'item-haddi', code: 'WIP-201', name: 'Haddi', name_ur: null, base_uom: 'KG' }, quantity: '1.000000', quantity_base: '1.000000', pack_label: null, share_pct: '30.00' },
              ] }),
            row({ id: 'p3', batch_number: 'PB-000203', status: 'CANCELLED', can_edit: false }),
            OLD_ROW,
          ]),
      }),
    );
    renderAt(OWNER_PLAIN, '/stock/production');
    const list = await screen.findByRole('region', { name: 'Production list' });
    expect(await within(list).findByTestId('production-PB-000200')).toHaveTextContent('Biryani rice 39.5 kg');
    expect(within(list).getByTestId('production-PB-000200')).toHaveTextContent('Draft');
    expect(within(list).getByTestId('production-PB-000201')).toHaveTextContent('Boneless 6 kg + 1');
    expect(within(list).getByTestId('production-PB-000201')).toHaveTextContent('Reversed');
    expect(within(list).getByTestId('production-PB-000203')).toHaveTextContent('Cancelled');
    expect(within(list).getByTestId('production-PB-000100')).toHaveTextContent('Batch (old)');
    expect(within(list).getByTestId('production-PB-000100')).toHaveTextContent('Finalized');
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Aaj', 'Draft', 'Finalized', 'Reversed', 'Cancelled']);
    const first = api.calls('GET', '/api/inventory/productions')[0]!.url.searchParams;
    expect(first.has('status')).toBe(false);
    expect(first.get('date_from')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Draft' }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/productions').at(-1)!.url.searchParams.get('status')).toBe('DRAFT'));
    expect(api.calls('GET', '/api/inventory/productions').at(-1)!.url.searchParams.has('date_from')).toBe(false);
    await userEvent.click(screen.getByRole('tab', { name: 'Reversed' }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/productions').at(-1)!.url.searchParams.get('status')).toBe('REVERSED'));
  });

  it('a viewer without production.batch.record sees no form and no "+ Nayi production"; without view: no access', async () => {
    stubApi(routes());
    renderAt(user('KITCHEN', ['production.batch.view', 'location.view']), '/stock/production');
    expect(await screen.findByText('Choose a production from the list to see it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Nayi production' })).not.toBeInTheDocument();
  });

  it('no production.batch.view: no access', () => {
    stubApi(routes());
    renderAt(user('CASHIER', []), '/stock/production');
    expect(screen.getByText("You don't have access to Production")).toBeInTheDocument();
  });

  it('a list error shows Retry', async () => {
    stubApi(routes({ 'GET /api/inventory/productions': () => apiError(500, 'INTERNAL') }));
    renderAt(OWNER_PLAIN, '/stock/production');
    expect(await screen.findByText("Couldn't load production")).toBeInTheDocument();
  });

  it('/stock/batches redirects to Production keeping the ledger query', async () => {
    const api = stubApi(routes({ 'GET /api/inventory/productions': () => json([OLD_ROW]) }));
    const router = renderAt(OWNER_PLAIN, '/stock/batches?kitchen=loc-upper-kitchen&date=2026-12-10&batch=PB-000100');
    await waitFor(() => expect(router.state.location.pathname).toBe('/stock/production'));
    expect(router.state.location.search).toBe('?kitchen=loc-upper-kitchen&date=2026-12-10&batch=PB-000100');
    expect(await screen.findByTestId('production-PB-000100')).toHaveAttribute('aria-current', 'true');
    const query = api.calls('GET', '/api/inventory/productions')[0]!.url.searchParams;
    expect(query.get('location_id')).toBe('loc-upper-kitchen');
    expect(query.get('date_from')).toBe('2026-12-10');
  });
});

describe('Production form — Recipe se', () => {
  it('scales to "Kitna banana hai", shows planned vs actual, red "Stock abhi" below zero (stock.view), finalize still allowed; one POST with finalize', async () => {
    let body: CreateBody | undefined;
    let key: string | undefined;
    const api = stubApi(
      routes({
        'POST /api/inventory/productions': ({ body: sent, init }) => {
          body = sent as CreateBody;
          key = (init?.headers as Record<string, string>)['Idempotency-Key'];
          return json(detail({ status: 'FINALIZED', can_edit: false, location: { id: STORE.id, name: STORE.name } }), 201);
        },
      }),
    );
    const u = userEvent.setup();
    renderAt(OWNER_ALL, '/stock/production');
    const form = await screen.findByRole('region', { name: 'Nayi production' });
    await waitFor(() => expect(within(form).getByRole('combobox', { name: 'Tayyar cheez' })).toHaveTextContent('Biryani rice'));
    await u.selectOptions(within(form).getByRole('combobox', { name: 'Tayyar cheez' }), 'item-rice');
    // quick sizes × 0.5, × 1, × 2 and the recent amount
    const sizes = within(form).getByTestId('quick-sizes');
    expect(within(sizes).getAllByRole('button').map(button => button.textContent)).toEqual(['10 kg', '20 kg', '40 kg', '12 kg']);
    await u.click(within(sizes).getByRole('button', { name: '40 kg' }));
    expect(within(form).getByTestId('scale-text')).toHaveTextContent('= recipe (20 kg) × 200%');
    expect(await within(form).findByTestId('line-1', {}, { timeout: 2000 })).toHaveTextContent('Basmati rice');
    expect(api.calls('GET', '/api/inventory/production-plan').at(-1)!.url.searchParams.get('make_quantity')).toBe('40');
    expect(within(form).getByTestId('line-1')).toHaveTextContent('16.32 kg');
    expect(within(form).getByLabelText('Asal laga Basmati rice')).toHaveValue('16.32');
    // Onion: 6.6 planned against 4 in stock → red, finalize still allowed (PKQ-122)
    expect(within(form).getByTestId('stock-now-2')).toHaveTextContent('stock minus mein jayega');
    expect(within(form).getByTestId('stock-now-1')).not.toHaveTextContent('minus');
    expect(within(form).getByTestId('below-zero-warning')).toBeInTheDocument();
    // actual editable; 0 = not used
    await u.clear(within(form).getByLabelText('Asal laga Basmati rice'));
    await u.type(within(form).getByLabelText('Asal laga Basmati rice'), '16.5');
    const finalize = within(form).getByRole('button', { name: 'Finalize' });
    expect(finalize).toBeDisabled(); // the actual output is still empty
    // The unit beside it is never squeezed (it was about 11 px wide inside at 1366).
    expect(within(form).getByRole('combobox', { name: 'Asal output unit' })).toHaveClass('min-w-28');
    await u.type(within(form).getByRole('textbox', { name: 'Asal output' }), '39.5');
    expect(finalize).toBeEnabled();
    await u.click(finalize);
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Finalize' }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body).toEqual({
      location_id: 'loc-main', mode: 'RECIPE', recipe_version_id: 'rv-1', make_quantity: '40',
      outputs: [{ item_id: 'item-rice', quantity: '39.5' }],
      lines: [
        { item_id: 'item-basmati', quantity: '16.5', recipe_line_no: 1 },
        { item_id: 'item-onion', quantity: '6.6', recipe_line_no: 2 },
      ],
      finalize: true,
    });
    expect(key).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(await screen.findByTestId('production-notice')).toHaveTextContent('Production finalized.');
  });

  it('without stock.view / purchase.view: no "Stock abhi" column, no Rs, no warning', async () => {
    stubApi(routes({ 'GET /api/inventory/production-plan': ({ url }) => json(planWithout(url.searchParams.get('make_quantity') ?? '20')) }));
    const u = userEvent.setup();
    renderAt(OWNER_PLAIN, '/stock/production');
    const form = await screen.findByRole('region', { name: 'Nayi production' });
    await waitFor(() => expect(within(form).getByRole('combobox', { name: 'Tayyar cheez' })).toHaveTextContent('Biryani rice'));
    await u.selectOptions(within(form).getByRole('combobox', { name: 'Tayyar cheez' }), 'item-rice');
    await u.type(within(form).getByRole('textbox', { name: 'Kitna banana hai' }), '40');
    expect(await within(form).findByTestId('line-2', {}, { timeout: 2000 })).toHaveTextContent('Onion');
    expect(within(form).queryByText('Stock abhi')).not.toBeInTheDocument();
    expect(within(form).queryByTestId('stock-now-2')).not.toBeInTheDocument();
    expect(within(form).queryByTestId('below-zero-warning')).not.toBeInTheDocument();
    expect(within(form).queryByText('Rs (recipe)')).not.toBeInTheDocument();
  });
});

describe('Production form — Manual, several outputs (PKQ-121)', () => {
  it('70 / 30 shares total 100 → Finalize allowed and sent; 70 / 29 = 99 → red "kul 100% hona zaroori" and Finalize disabled', async () => {
    let body: CreateBody | undefined;
    stubApi(
      routes({
        'GET /api/inventory/items': () =>
          json([stockItem('item-chicken', 'RM-9', 'Whole chicken', 'RAW_MATERIAL', 'KG'), stockItem('item-boneless', 'WIP-200', 'Boneless', 'WIP_SEMI_FINISHED', 'KG')]),
        'POST /api/inventory/productions': ({ body: sent }) => {
          body = sent as CreateBody;
          return json(detail({ mode: 'MANUAL', status: 'FINALIZED', can_edit: false }), 201);
        },
      }),
    );
    const u = userEvent.setup();
    renderAt(OWNER_PLAIN, '/stock/production');
    const form = await screen.findByRole('region', { name: 'Nayi production' });
    await u.click(within(form).getByRole('radio', { name: 'Manual' }));
    await waitFor(() => expect(within(form).getByRole('combobox', { name: 'Kya bana 1' })).toHaveTextContent('Boneless'));
    await u.selectOptions(within(form).getByRole('combobox', { name: 'Kya bana 1' }), 'item-boneless');
    await u.type(within(form).getByRole('textbox', { name: 'Miqdar 1' }), '6');
    // one output: no % shown
    expect(within(form).queryByRole('textbox', { name: 'Kharcha % 1' })).not.toBeInTheDocument();
    await u.click(within(form).getByRole('button', { name: '+ aur cheez' }));
    // an item already in the list is not offered again
    const second = within(form).getByRole('combobox', { name: 'Kya bana 2' });
    expect(within(second).queryByRole('option', { name: /Boneless/ })).not.toBeInTheDocument();
    await u.selectOptions(second, 'item-haddi');
    await u.type(within(form).getByRole('textbox', { name: 'Miqdar 2' }), '1');
    // input
    await u.click(within(form).getByRole('button', { name: '+ cheez' }));
    await u.click(within(form).getByRole('combobox', { name: 'Kacha maal 1' }));
    const chicken = await screen.findByRole('option', { name: /Whole chicken/ });
    expect(within(screen.getByRole('listbox', { name: 'Stock items' })).queryByRole('option', { name: /Boneless/ })).not.toBeInTheDocument(); // an output is never an input
    await u.click(chicken);
    await u.type(within(form).getByLabelText('Asal laga Whole chicken'), '8');

    await u.type(within(form).getByRole('textbox', { name: 'Kharcha % 1' }), '70');
    await u.type(within(form).getByRole('textbox', { name: 'Kharcha % 2' }), '29');
    expect(within(form).getByTestId('share-total')).toHaveTextContent('Kul: 70 + 29 = 99% · kul 100% hona zaroori');
    expect(within(form).getByRole('button', { name: 'Finalize' })).toBeDisabled();
    await u.click(within(form).getByRole('button', { name: 'Draft save karein' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Kul 100% hona zaroori.');
    expect(body).toBeUndefined();

    await u.clear(within(form).getByRole('textbox', { name: 'Kharcha % 2' }));
    await u.type(within(form).getByRole('textbox', { name: 'Kharcha % 2' }), '30');
    expect(within(form).getByTestId('share-total')).toHaveTextContent('Kul: 70 + 30 = 100%');
    expect(within(form).getByTestId('share-total')).not.toHaveTextContent('zaroori');
    await u.click(within(form).getByRole('button', { name: 'Finalize' }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Finalize' }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body).toEqual({
      location_id: 'loc-main', mode: 'MANUAL',
      outputs: [
        { item_id: 'item-boneless', quantity: '6', share_pct: '70' },
        { item_id: 'item-haddi', quantity: '1', share_pct: '30' },
      ],
      lines: [{ item_id: 'item-chicken', quantity: '8' }],
      finalize: true,
    });
  });
});

describe('Drafts', () => {
  it('editing a draft sends PUT with the revision; 409 PRODUCTION_CHANGED shows the current draft with a message', async () => {
    let edit: EditBody | undefined;
    const current = detail({ revision: 2, note: 'Changed by Bilal', lines: detail().lines.map(line => (line.line_no === 1 ? { ...line, quantity: '17.000000', quantity_base: '17.000000' } : line)) });
    stubApi(
      routes({
        'GET /api/inventory/productions/p1': () => json(detail({ revision: 1 })),
        'PUT /api/inventory/productions/p1': ({ body: sent }) => {
          edit = sent as EditBody;
          return apiError(409, 'PRODUCTION_CHANGED', 'changed', { current });
        },
      }),
    );
    const u = userEvent.setup();
    renderAt(OWNER_ALL, '/stock/production/p1');
    const form = await screen.findByRole('region', { name: 'Production PB-000200' });
    expect(within(form).getByTestId('location-fixed')).toHaveTextContent('Upper Kitchen');
    expect(within(form).getByRole('radio', { name: 'Manual' })).toBeDisabled();
    const actual = within(form).getByLabelText('Asal laga Basmati rice');
    expect(actual).toHaveValue('16.5');
    await u.clear(actual);
    await u.type(actual, '16.4');
    await u.click(within(form).getByRole('button', { name: 'Draft save karein' }));
    await waitFor(() => expect(edit).toBeDefined());
    expect(edit).toEqual({
      revision: 1, make_quantity: '40', outputs: [{ item_id: 'item-rice', quantity: '39.5' }], note: null,
      lines: [
        { item_id: 'item-basmati', quantity: '16.4', recipe_line_no: 1 },
        { item_id: 'item-onion', quantity: '6.6', recipe_line_no: 2 },
      ],
    });
    expect(await screen.findByTestId('production-notice')).toHaveTextContent('Someone changed this draft first');
    expect(within(screen.getByRole('region', { name: 'Production PB-000200' })).getByLabelText('Asal laga Basmati rice')).toHaveValue('17');
    expect(screen.getByRole('textbox', { name: /Note/ })).toHaveValue('Changed by Bilal');
  });

  it('Cancel draft posts the revision and shows the cancelled record', async () => {
    let cancelled: unknown;
    stubApi(
      routes({
        'GET /api/inventory/productions/p1': () => json(detail({ revision: 1 })),
        'POST /api/inventory/productions/p1/cancel': ({ body: sent }) => {
          cancelled = sent;
          return json(detail({ revision: 1, status: 'CANCELLED', can_edit: false, can_finalize: false }));
        },
      }),
    );
    const u = userEvent.setup();
    renderAt(OWNER_PLAIN, '/stock/production/p1');
    await screen.findByRole('region', { name: 'Production PB-000200' });
    await u.click(screen.getByRole('button', { name: 'Draft khatam karein' }));
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Draft khatam karein' }));
    expect(await screen.findByTestId('production-notice')).toHaveTextContent('Draft cancelled.');
    expect(cancelled).toEqual({ revision: 1 });
    expect(screen.queryByRole('region', { name: 'Production PB-000200' })).not.toBeInTheDocument();
  });
});

describe('Finalized record: costs and reversal', () => {
  const FINAL = detail({
    status: 'FINALIZED', mode: 'MANUAL', can_edit: false, can_reverse: true, finalized_at: T, recipe: null,
    outputs: [
      { output_no: 1, item: { id: 'item-boneless', code: 'WIP-200', name: 'Boneless', name_ur: null, base_uom: 'KG' }, quantity: '6.000000', quantity_base: '6.000000', pack_label: null, share_pct: '70.00', pack_variant_id: null, cost: '2333.31', unit_cost: '388.885000' },
      { output_no: 2, item: { id: 'item-haddi', code: 'WIP-201', name: 'Haddi', name_ur: null, base_uom: 'KG' }, quantity: '1.000000', quantity_base: '1.000000', pack_label: null, share_pct: '30.00', pack_variant_id: null, cost: '999.99', unit_cost: '999.990000' },
    ],
    lines: [{ line_no: 1, item: { id: 'item-chicken', code: 'RM-9', name: 'Whole chicken', base_uom: 'KG' }, recipe_line_no: null, planned_quantity_base: null, pack_variant_id: null, pack_label: null, quantity: '8.000000', quantity_base: '8.000000', rate: '416.66', cost: '3333.30' }],
    costs: { input_cost: '3333.30', extra_cost: '0.00', total_cost: '3333.30', unpriced_lines: 0 },
  });

  it('with purchase.view each output shows its cost and cost per unit, and the total', async () => {
    stubApi(routes({ 'GET /api/inventory/productions/p1': () => json(FINAL) }));
    renderAt(OWNER_ALL, '/stock/production/p1');
    expect(await screen.findByTestId('view-output-1')).toHaveTextContent('Rs 2,333.31');
    expect(screen.getByTestId('view-output-1')).toHaveTextContent('70.00%');
    expect(screen.getByTestId('view-output-2')).toHaveTextContent('Rs 999.99');
    expect(screen.getByTestId('production-costs')).toHaveTextContent('Kul cost Rs 3,333.30');
  });

  it('a finalized line says when its Rs came from the old rule, and why a line has none', async () => {
    const line = FINAL.lines[0]!;
    const mixed = { ...FINAL, costs: { ...FINAL.costs!, total_cost: null, unpriced_lines: 1 }, lines: [{ ...line, rate_source: 'PURCHASE' as const },
      { ...line, line_no: 2, item: { ...line.item, id: 'item-salt', name: 'Salt' }, rate: null, rate_source: null, cost: null }] };
    stubApi(routes({ 'GET /api/inventory/productions/p1': () => json(mixed) }));
    renderAt(OWNER_ALL, '/stock/production/p1');
    const table = await screen.findByRole('table', { name: 'Kacha maal' });
    expect(within(table).getByText('Whole chicken').closest('tr')).toHaveTextContent('Rs 3,333.30purana: aakhri khareed ka rate');
    expect(within(table).getByText('Salt').closest('tr')).toHaveTextContent('no rate');
    expect(screen.getByTestId('no-rate-note')).toHaveTextContent('us waqt is cheez ki receiving ya default price nahi thi');
  });

  it('without purchase.view no Rs (the server also leaves the fields out)', async () => {
    stubApi(routes({ 'GET /api/inventory/productions/p1': () => json({ ...omit(FINAL, ['costs']), outputs: FINAL.outputs.map(output => omit(output, ['cost', 'unit_cost'])) }) }));
    renderAt(OWNER_PLAIN, '/stock/production/p1');
    expect(await screen.findByTestId('view-output-1')).toHaveTextContent('Boneless');
    expect(screen.queryByText(/Rs/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('production-costs')).not.toBeInTheDocument();
  });

  it('Reverse asks a reason, posts it with an Idempotency-Key and marks the row Reversed', async () => {
    let sent: unknown;
    stubApi(
      routes({
        'GET /api/inventory/productions': () => json([row({ ...FINAL, outputs: FINAL.outputs } as unknown as Partial<ProductionRow>)]),
        'GET /api/inventory/productions/p1': () => json(FINAL),
        'POST /api/inventory/productions/p1/reverse': ({ body }) => {
          sent = body;
          return json(detail({ id: 'r1', batch_number: 'PB-000210', kind: 'REVERSAL', status: 'FINALIZED', can_edit: false, reversal_of: { id: 'p1', batch_number: 'PB-000200' } }), 201);
        },
      }),
    );
    const u = userEvent.setup();
    renderAt(OWNER_PLAIN, '/stock/production');
    const item = await screen.findByTestId('production-PB-000200');
    await u.click(within(item).getByRole('button', { name: 'Reverse PB-000200' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Boneless 6 kg + 1');
    await u.type(within(dialog).getByRole('textbox'), 'Ghalat miqdar');
    await u.click(within(dialog).getByRole('button', { name: 'Wapas lein' }));
    await waitFor(() => expect(sent).toEqual({ reason: 'Ghalat miqdar' }));
    expect(await screen.findByTestId('production-PB-000200')).toHaveTextContent('Reversed');
    expect(screen.getByTestId('production-PB-000210')).toHaveTextContent('Reversal');
  });
});
