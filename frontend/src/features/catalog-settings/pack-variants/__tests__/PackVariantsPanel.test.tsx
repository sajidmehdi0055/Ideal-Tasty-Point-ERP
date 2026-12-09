import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PackVariantsPanel } from '../PackVariantsPanel';
import { conversionFactorError, plainDecimal } from '../PackVariantFormDialog';
import type { PackVariantView } from '../types';
import type { Brand } from '../../brands/types';
import type { Uom } from '../../uom/types';
import type { Item } from '../../../items/types';
import { apiError, json, stubApi, type RouteHandler } from '../../__tests__/fetch-routes';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';

/* Catalog Settings → Pack variants (2A) against backend/README "Pack Variant" (S-02): only fetch is stubbed. */

const T = '2026-12-01T05:00:00.000Z';
const item = (id: string, name: string, code: string, base: string, active = true): Item => ({
  id,
  item_code: code,
  item_name: name,
  primary_item_type: 'RAW_MATERIAL',
  base_uom: base,
  brand: 'Generic / No Brand',
  branch_id: 'branch-main',
  active,
  created_at: T,
  updated_at: T,
});
const GHEE = item('i-1', 'Ghee', 'ITM-000001', 'KG');
const RICE = item('i-2', 'Basmati Rice', 'ITM-000002', 'KG');
const OIL = item('i-3', 'Cooking Oil', 'ITM-000003', 'LITER');
const brand = (id: string, name: string, active = true): Brand => ({ id, name, active, created_at: T, updated_at: T });
const DALDA = brand('b-1', 'Dalda');
const GUARD = brand('b-2', 'Guard');
const OLD = brand('b-3', 'Old Mills', false);
const uom = (id: string, name: string, unit_type: Uom['unit_type'] = 'PACKAGING', active = true): Uom => ({
  id,
  name,
  unit_type,
  active,
  created_at: T,
  updated_at: T,
});
const TIN = uom('u-tin', 'TIN');
const BAG = uom('u-bag', 'BAG');
const CARTON = uom('u-carton', 'CARTON', 'PACKAGING', false);
/** A pack variant as the API sends it (ADR-0021: with item, brand and unit names). */
const variant = (id: string, i: Item, b: Brand, u: Uom, factor: string, active = true): PackVariantView => ({
  id,
  item_id: i.id,
  brand_id: b.id,
  pack_uom_id: u.id,
  conversion_factor: factor,
  active,
  created_at: T,
  updated_at: T,
  item_code: i.item_code,
  item_name: i.item_name,
  base_uom: i.base_uom,
  item_active: i.active,
  brand_name: b.name,
  brand_active: b.active,
  pack_uom_name: u.name,
  pack_uom_active: u.active,
});
const GHEE_TIN = variant('pv-1', GHEE, DALDA, TIN, '16.000000');
const RICE_BAG = variant('pv-2', RICE, GUARD, BAG, '25.000000');
const OIL_OLD = variant('pv-3', OIL, DALDA, TIN, '4.500000', false);

let routes: Record<string, RouteHandler>;
let api: ReturnType<typeof stubApi>;

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  routes = {
    'GET /api/inventory/pack-variants': () => json([RICE_BAG, OIL_OLD, GHEE_TIN]),
    'GET /api/inventory/brands': () => json([GUARD, DALDA, OLD]),
    'GET /api/inventory/uoms': () => json([TIN, BAG, CARTON]),
    // Only the item picker of the New dialog searches items.
    'GET /api/inventory/items': ({ url }) =>
      json([GHEE, RICE, OIL].filter(i => i.item_name.toLowerCase().includes((url.searchParams.get('search') ?? '').toLowerCase()))),
  };
  api = stubApi(routes);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

async function renderPanel(canManage = true) {
  renderWithAuth(<PackVariantsPanel canManage={canManage} />);
  return screen.findByRole('table', { name: 'Pack variants' });
}

const rows = () =>
  within(screen.getByRole('table', { name: 'Pack variants' }))
    .getAllByRole('row')
    .slice(1)
    .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent));

describe('Pack variants — helpers', () => {
  it('plainDecimal drops trailing zeros of the stored NUMERIC', () => {
    expect(plainDecimal('16.000000')).toBe('16');
    expect(plainDecimal('16.500000')).toBe('16.5');
    expect(plainDecimal('25')).toBe('25');
  });

  it('conversionFactorError mirrors the backend schema (plain decimal, ≤ 6 decimals, > 0)', () => {
    expect(conversionFactorError('16')).toBeUndefined();
    expect(conversionFactorError(' 16.5 ')).toBeUndefined();
    expect(conversionFactorError('0.000001')).toBeUndefined();
    expect(conversionFactorError('')).toBe('Required');
    expect(conversionFactorError('0')).toBe('Must be greater than 0.');
    expect(conversionFactorError('1.1234567')).toMatch(/at most 6 decimals/);
    expect(conversionFactorError('1,000')).toMatch(/plain number/);
    expect(conversionFactorError('-2')).toMatch(/plain number/);
    expect(conversionFactorError('1234567890123')).toMatch(/plain number/);
  });
});

describe('Pack variants — list', () => {
  it('shows the names each variant carries and "1 pack = factor × base unit", from one request', async () => {
    await renderPanel();
    expect(rows()).toEqual([
      ['Basmati RiceITM-000002', 'Guard', 'BAG', '1 BAG = 25 kg', 'Active', 'EditDeactivate'],
      ['GheeITM-000001', 'Dalda', 'TIN', '1 TIN = 16 kg', 'Active', 'EditDeactivate'],
    ]);
    expect(screen.getByText('3 pack variants · 1 inactive hidden · 1 pack = conversion factor × the item\'s base unit')).toBeInTheDocument();
    // ADR-0021: one request; no item, brand or unit lists until a dialog opens.
    expect(api.fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByLabelText('Show inactive'));
    expect(rows()[1]).toEqual(['Cooking OilITM-000003', 'Dalda', 'TIN', '1 TIN = 4.5 L', 'Inactive', 'EditActivate']);

    await userEvent.type(screen.getByLabelText('Search pack variants by item, brand or pack unit'), 'guard');
    expect(rows().map(row => row[0])).toEqual(['Basmati RiceITM-000002']);
  });

  it('without pack_variant.manage: no New pack variant and no row actions', async () => {
    await renderPanel(false);
    expect(screen.queryByRole('button', { name: 'New pack variant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /actions/i })).not.toBeInTheDocument();
  });

  it('shows a load error with Try again', async () => {
    routes['GET /api/inventory/pack-variants'] = () => new Response('', { status: 502 });
    renderWithAuth(<PackVariantsPanel canManage />);
    expect(await screen.findByText(/could not reach the server/i)).toBeInTheDocument();
    routes['GET /api/inventory/pack-variants'] = () => json([GHEE_TIN]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Pack variants' })).toBeInTheDocument();
  });
});

async function openCreate() {
  await renderPanel();
  await userEvent.click(screen.getByRole('button', { name: 'New pack variant' }));
  return screen.getByRole('dialog', { name: 'New pack variant' });
}

async function fillCreate(dialog: HTMLElement, factor: string) {
  const d = within(dialog);
  await userEvent.type(d.getByRole('combobox', { name: 'Item' }), 'ghee');
  await userEvent.click(await d.findByRole('option', { name: /Ghee/ }));
  await userEvent.selectOptions(d.getByRole('combobox', { name: /brand/i }), DALDA.id);
  await userEvent.selectOptions(d.getByRole('combobox', { name: /pack unit/i }), BAG.id);
  if (factor) await userEvent.type(d.getByLabelText(/conversion factor/i), factor);
}

describe('Pack variants — create', () => {
  it('ADR-0016 D-02: offers active brands, units and items only', async () => {
    const dialog = within(await openCreate());
    expect(dialog.queryByRole('option', { name: /Old Mills/ })).not.toBeInTheDocument();
    expect(dialog.queryByRole('option', { name: /CARTON/ })).not.toBeInTheDocument();
    expect(dialog.queryByRole('option', { name: /\(inactive\)/ })).not.toBeInTheDocument();
    await userEvent.type(dialog.getByRole('combobox', { name: 'Item' }), 'oil');
    await dialog.findByRole('option', { name: /Cooking Oil/ });
    const search = api.calls('GET', '/api/inventory/items').at(-1)!.url.searchParams;
    expect(search.get('search')).toBe('oil');
    expect(search.get('active')).toBe('true');
  });

  it.each([
    ['ITEM_INACTIVE', 'This item is inactive and cannot be used for new records. (409 · ITEM_INACTIVE)'],
    ['BRAND_INACTIVE', 'This brand is inactive and cannot be used for new records. (409 · BRAND_INACTIVE)'],
    ['UOM_INACTIVE', 'This unit is inactive and cannot be used for new records. (409 · UOM_INACTIVE)'],
  ])('maps 409 %s to its field', async (code, text) => {
    routes['POST /api/inventory/pack-variants'] = () => apiError(409, code);
    const dialog = await openCreate();
    await fillCreate(dialog, '25');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create pack variant' }));
    expect(await within(dialog).findByText(text)).toBeInTheDocument();
  });

  it('checks the fields first, then sends exactly item, brand, pack unit and the factor string', async () => {
    routes['POST /api/inventory/pack-variants'] = ({ body }) =>
      json({ ...GHEE_TIN, id: 'pv-9', ...(body as object), brand_name: 'Dalda', pack_uom_name: 'BAG' }, 201);
    const dialog = await openCreate();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create pack variant' }));
    expect(within(dialog).getByText('Choose an item.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose a brand.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose a pack unit.')).toBeInTheDocument();
    expect(within(dialog).getByText('Required')).toBeInTheDocument();

    await fillCreate(dialog, '25.5');
    expect(within(dialog).getByText(/1 BAG = 25.5 kg/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create pack variant' }));

    expect(await screen.findByText('Pack variant created')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/pack-variants')[0]?.body).toEqual({
      item_id: 'i-1',
      brand_id: 'b-1',
      pack_uom_id: 'u-bag',
      conversion_factor: '25.5',
    });
    // ADR-0021 D-01.1: the new row comes from the save answer; the list is not read again.
    await waitFor(() => expect(rows().map(row => row[3])).toContain('1 BAG = 25.5 kg'));
    expect(api.calls('GET', '/api/inventory/pack-variants')).toHaveLength(1);
  });

  it('rejects a factor the backend would refuse without sending it', async () => {
    const dialog = await openCreate();
    await fillCreate(dialog, '0');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create pack variant' }));
    expect(within(dialog).getByText('Must be greater than 0.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/inventory/pack-variants')).toHaveLength(0);
  });

  it.each([
    [409, 'DUPLICATE_PACK_VARIANT', 'This pack variant already exists: same item, brand, pack unit and conversion factor.'],
    [400, 'INVALID_REFERENCE', 'The chosen brand or pack unit no longer exists.'],
    [404, 'ITEM_NOT_FOUND', 'This item was not found in your branch.'],
  ])('maps %s %s to a clear message', async (status, code, message) => {
    routes['POST /api/inventory/pack-variants'] = () => apiError(status, code);
    const dialog = await openCreate();
    await fillCreate(dialog, '16');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create pack variant' }));
    expect(await within(dialog).findByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'New pack variant' })).toBeInTheDocument();
  });

  it('maps a VALIDATION_ERROR on conversion_factor to the field', async () => {
    routes['POST /api/inventory/pack-variants'] = () =>
      json({ error: 'VALIDATION_ERROR', message: 'x', issues: [{ path: ['conversion_factor'], message: 'conversion_factor must be greater than 0' }] }, 400);
    const dialog = await openCreate();
    await fillCreate(dialog, '16');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create pack variant' }));
    expect(await within(dialog).findByText('conversion_factor must be greater than 0')).toBeInTheDocument();
  });
});

describe('Pack variants — edit and activate', () => {
  it('shows item, brand and pack unit read-only and sends only a changed factor', async () => {
    routes['PATCH /api/inventory/pack-variants/pv-1'] = ({ body }) => json({ ...GHEE_TIN, ...(body as object) });
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Ghee · TIN' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit pack variant' }));
    expect(dialog.getByLabelText('Item')).toBeDisabled();
    expect(dialog.getByLabelText('Item')).toHaveValue('Ghee · ITM-000001');
    expect(dialog.getByLabelText('Brand')).toHaveValue('Dalda');
    expect(dialog.getByLabelText('Pack unit')).toHaveValue('TIN');
    const factor = dialog.getByLabelText(/conversion factor/i);
    expect(factor).toHaveValue('16');

    await userEvent.clear(factor);
    await userEvent.type(factor, '18');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Pack variant updated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/pack-variants/pv-1')[0]?.body).toEqual({ conversion_factor: '18' });
    expect(screen.getByText('Ghee · 1 TIN = 16 kg → 1 TIN = 18 kg')).toBeInTheDocument();
    expect(rows()[1]?.[3]).toBe('1 TIN = 18 kg');
    expect(api.calls('GET', '/api/inventory/pack-variants')).toHaveLength(1);
  });

  it('treats "16.0" as the same factor as the stored "16.000000" (no request)', async () => {
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Ghee · TIN' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit pack variant' }));
    await userEvent.type(dialog.getByLabelText(/conversion factor/i), '.0');
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/pack-variants/pv-1')).toHaveLength(0);
  });

  it('maps 404 PACK_VARIANT_NOT_FOUND on save', async () => {
    routes['PATCH /api/inventory/pack-variants/pv-1'] = () => apiError(404, 'PACK_VARIANT_NOT_FOUND');
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Ghee · TIN' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Edit pack variant' }));
    await userEvent.click(dialog.getByRole('switch', { name: 'Active' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('This pack variant no longer exists.');
  });

  it('Deactivate on a row sends { active: false }', async () => {
    routes['PATCH /api/inventory/pack-variants/pv-2'] = () => json({ ...RICE_BAG, active: false });
    await renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate Basmati Rice · BAG' }));
    expect(await screen.findByText('Pack variant deactivated')).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/inventory/pack-variants/pv-2')[0]?.body).toEqual({ active: false });
    // The row turns inactive in place (hidden while "Show inactive" is off); no reload.
    await waitFor(() => expect(rows().map(row => row[0])).toEqual(['GheeITM-000001']));
    expect(api.calls('GET', '/api/inventory/pack-variants')).toHaveLength(1);
  });
});
