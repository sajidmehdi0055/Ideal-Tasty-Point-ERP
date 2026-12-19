import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../../design-system/components';
import type { CurrentUser, PermissionCode } from '../../../../lib/auth-types';
import { fakeUser, TestAuthProvider } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { apiError, json, stubApi, type RouteHandler } from '../../../catalog-settings/__tests__/fetch-routes';
import { location } from '../../__tests__/fixtures';
import { ExpiryLabel, labelDateTime } from '../ExpiryLabel';
import { checkCopies } from '../LabelPrintDialog';
import { ProductionPage } from '../ProductionPage';
import type { DetailOutput, InventorySettings, ProductionDetail, ProductionItemRef } from '../types';

/* Mahir 5.6 expiry labels on Production (docs/engineering/mahir-5.6-expiry-label-contract.md 1.3, 1.4, 5; PKQ-112). */

const T = '2026-12-19T05:30:00.000Z'; // 10:30 Karachi
const UPPER = location('loc-upper-kitchen', 'Upper Kitchen', 'KITCHEN');
const RICE: ProductionItemRef = { id: 'item-rice', code: 'WIP-100', name: 'Biryani rice', name_ur: 'بریانی چاول', base_uom: 'KG' };
const RAITA: ProductionItemRef = { id: 'item-raita', code: 'WIP-300', name: 'Raita', name_ur: null, base_uom: 'KG' };

function output(no: number, item: ProductionItemRef, extra: Partial<DetailOutput> = {}): DetailOutput {
  return { output_no: no, item, quantity: '39.500000', quantity_base: '39.500000', pack_label: null, share_pct: null, pack_variant_id: null, ...extra };
}

function production(overrides: Partial<ProductionDetail> = {}): ProductionDetail {
  return {
    id: 'p1', batch_number: 'PB-000142', kind: 'BATCH', mode: 'MANUAL', status: 'FINALIZED', location: { id: UPPER.id, name: UPPER.name },
    item: RICE, make_quantity_base: null, quantity: '39.500000', quantity_base: '39.500000', pack_label: null,
    outputs: [
      output(1, RICE, { shelf_life: { value: 8, unit: 'HOURS' }, use_before: '2026-12-19T13:30:00.000Z' }),
      output(2, RAITA, { quantity: '5.000000', quantity_base: '5.000000', shelf_life: null, use_before: null }),
    ],
    revision: 1, note: null, reason: null, reversal_of: null, reversed_by: null, recorded_by: { id: 'u1', name: 'Imran', role: 'OWNER' }, finalized_by: null,
    created_at: T, finalized_at: T, made_at: T, business_date: '2026-12-19', can_edit: false, can_finalize: false, can_reverse: false,
    recipe: null, lines: [], costs: null,
    ...overrides,
  };
}

const settings = (on: boolean): InventorySettings => ({ expiry_label_enabled: on, updated_at: null, updated_by: null });
const VIEW: PermissionCode[] = ['item.view', 'location.view', 'production.batch.view'];
const OWNER = fakeUser('OWNER', { permissions: [...VIEW, 'production.batch.record'] });

function routes(detail: ProductionDetail, on: boolean, extra: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/inventory/locations': () => json([UPPER]),
    'GET /api/inventory/productions': () => json([]),
    'GET /api/inventory/production-items': () => json([]),
    'GET /api/inventory/items': () => json([]),
    'GET /api/inventory/settings': () => json(settings(on)),
    'GET /api/inventory/productions/p1': () => json(detail),
    ...extra,
  };
}

function renderAt(who: CurrentUser, entry = '/stock/production/p1') {
  const router = createMemoryRouter(
    [
      { path: '/stock/production', element: <ProductionPage /> },
      { path: '/stock/production/:id', element: <ProductionPage /> },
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
}

beforeEach(() => {
  stubMatchMedia({ wide: true });
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Label print button (setting PKQ-112, default OFF)', () => {
  it('setting OFF: no "Label print" on a finalized production', async () => {
    const api = stubApi(routes(production(), false));
    renderAt(OWNER);
    expect(await screen.findByTestId('view-output-1')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/inventory/settings')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: 'Label print' })).not.toBeInTheDocument();
  });

  it('the setting cannot be read: treated as OFF, the screen works as before', async () => {
    stubApi(routes(production(), true, { 'GET /api/inventory/settings': () => apiError(403, 'FORBIDDEN') }));
    renderAt(OWNER);
    expect(await screen.findByTestId('view-output-1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Label print' })).not.toBeInTheDocument();
  });

  it('setting ON: shown on a FINALIZED batch (also an old PRD-0 row) for a production.batch.view caller', async () => {
    stubApi(routes(production({ mode: null }), true));
    renderAt(fakeUser('MANAGER', { permissions: VIEW }));
    expect(await screen.findByRole('button', { name: 'Label print' })).toBeInTheDocument();
  });

  it.each([
    ['a reversed production', production({ reversed_by: { id: 'r1', batch_number: 'PB-000150', at: T, by_name: 'Imran' } })],
    ['a reversal row', production({ kind: 'REVERSAL', reversal_of: { id: 'p0', batch_number: 'PB-000100' } })],
    ['a cancelled draft', production({ status: 'CANCELLED' })],
  ])('setting ON: no button on %s', async (_name, detail) => {
    const api = stubApi(routes(detail, true));
    renderAt(OWNER);
    expect(await screen.findByTestId('view-output-1')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/inventory/settings')).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByRole('button', { name: 'Label print' })).not.toBeInTheDocument();
  });

  it('without production.batch.view: no access (and no settings read)', () => {
    const api = stubApi(routes(production(), true));
    renderAt(fakeUser('CASHIER', { permissions: ['item.view'] }));
    expect(screen.getByText("You don't have access to Production")).toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/settings')).toHaveLength(0);
  });

  it('right after Finalize of a draft the button is there', async () => {
    const draft = production({ status: 'DRAFT', mode: 'MANUAL', can_edit: true, can_finalize: true, finalized_at: null, outputs: [output(1, RICE, { share_pct: '100.00' })],
      lines: [{ line_no: 1, item: { id: 'item-chicken', code: 'RM-9', name: 'Whole chicken', base_uom: 'KG' }, recipe_line_no: null, planned_quantity_base: null, pack_variant_id: null, pack_label: null, quantity: '8.000000', quantity_base: '8.000000' }] });
    stubApi(
      routes(draft, true, {
        'GET /api/inventory/production-items': () => json([{ item_id: RICE.id, code: RICE.code, name: RICE.name, name_ur: RICE.name_ur, base_uom: 'KG', packs: [], recipe: null, recent_make: [] }, { item_id: 'item-chicken', code: 'RM-9', name: 'Whole chicken', name_ur: null, base_uom: 'KG', packs: [], recipe: null, recent_make: [] }]),
        'PUT /api/inventory/productions/p1': () => json(draft),
        'POST /api/inventory/productions/p1/finalize': () => json(production({ outputs: [output(1, RICE, { use_before: '2026-12-19T13:30:00.000Z' })] })),
      }),
    );
    const u = userEvent.setup();
    renderAt(OWNER);
    const finalize = await screen.findByRole('button', { name: 'Finalize' });
    expect(screen.queryByRole('button', { name: 'Label print' })).not.toBeInTheDocument();
    await waitFor(() => expect(finalize).toBeEnabled());
    await u.click(finalize);
    await u.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Finalize' }));
    expect(await screen.findByRole('button', { name: 'Label print' })).toBeInTheDocument();
  });
});

describe('Label print dialog', () => {
  it('one row per output, copies default 1; 0 … 20; total 0 or a bad number disables Print', async () => {
    stubApi(routes(production(), true));
    const u = userEvent.setup();
    renderAt(OWNER);
    await u.click(await screen.findByRole('button', { name: 'Label print' }));
    const dialog = screen.getByRole('dialog');
    const rice = within(dialog).getByLabelText('Copies Biryani rice');
    const raita = within(dialog).getByLabelText('Copies Raita');
    expect(rice).toHaveValue('1');
    expect(raita).toHaveValue('1');
    expect(within(dialog).getByRole('button', { name: 'Print (2)' })).toBeEnabled();
    await u.clear(rice);
    await u.type(rice, '21');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('0 to 20');
    expect(within(dialog).getByRole('button', { name: /^Print/ })).toBeDisabled();
    await u.clear(rice);
    await u.type(rice, '0');
    await u.clear(raita);
    await u.type(raita, '0');
    expect(within(dialog).getByText('Choose at least one label.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Print/ })).toBeDisabled();
    await u.clear(rice);
    await u.type(rice, '20');
    expect(within(dialog).getByRole('button', { name: 'Print (20)' })).toBeEnabled();
  });

  it('Print draws the labels in the print portal and calls window.print once; no server write', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const api = stubApi(routes(production(), true));
    const u = userEvent.setup();
    renderAt(OWNER);
    await u.click(await screen.findByRole('button', { name: 'Label print' }));
    const dialog = screen.getByRole('dialog');
    await u.clear(within(dialog).getByLabelText('Copies Biryani rice'));
    await u.type(within(dialog).getByLabelText('Copies Biryani rice'), '3');
    const posts = api.fetchMock.mock.calls.length;
    await u.click(within(dialog).getByRole('button', { name: 'Print (4)' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    // the dialog closes after printing (onDone)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.fetchMock.mock.calls.length).toBe(posts);
  });

  it('copies check', () => {
    expect(checkCopies('0')).toBe(0);
    expect(checkCopies('20')).toBe(20);
    expect(checkCopies('21')).toBeNull();
    expect(checkCopies('-1')).toBeNull();
    expect(checkCopies('1.5')).toBeNull();
    expect(checkCopies('')).toBeNull();
  });
});

describe('ExpiryLabel content (contract 1.4)', () => {
  it('item upper case, Urdu name, PB- number and quantity, Karachi made at and use before, location', () => {
    const detail = production();
    render(<ExpiryLabel production={detail} output={detail.outputs[0]!} />);
    const label = screen.getByTestId('expiry-label');
    expect(label).toHaveTextContent('BIRYANI RICE');
    expect(label).toHaveTextContent('بریانی چاول');
    expect(label).toHaveTextContent('Batch: PB-000142 · 39.5 kg');
    expect(label).toHaveTextContent('Bana: 19-12-2026 10:30');
    expect(label).toHaveTextContent('Use before: 19-12-2026 18:30');
    expect(label).toHaveTextContent('By: Upper Kitchen');
    expect(label).not.toHaveTextContent(/Rs/);
  });

  it('"—" when the item has no shelf life; an old row without made_at uses created_at', () => {
    const detail = production({ finalized_at: null, created_at: '2026-12-18T05:30:00.000Z' });
    delete detail.made_at;
    render(<ExpiryLabel production={detail} output={detail.outputs[1]!} />);
    const label = screen.getByTestId('expiry-label');
    expect(label).toHaveTextContent('RAITA');
    expect(label).toHaveTextContent('Use before: —');
    expect(label).toHaveTextContent('Bana: 18-12-2026 10:30');
  });

  it('date format dd-mm-yyyy hh:mm in Asia/Karachi', () => {
    expect(labelDateTime('2026-12-20T19:30:00.000Z')).toBe('21-12-2026 00:30');
  });
});
