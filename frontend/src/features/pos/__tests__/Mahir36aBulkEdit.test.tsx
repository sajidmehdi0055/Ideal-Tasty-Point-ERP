import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { PosBulkEditPage } from '../setup/BulkEditPage';
import { PosMenuChangesPage } from '../setup/MenuChangesPage';
import { newPrice, parseChange, summaryOf, summaryText } from '../setup/bulk-price';
import { posTabsFor } from '../setup/shared';
import type { BulkItem, MenuCheck } from '../types';
import { ALL_POS } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

/**
 * Mahir 3.6a (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md B-1 – B-6, C-1 – C-4): the bulk edit grid
 * (changed cells marked, one Save with the summary, expected values sent, 409 keeps the other edits), the bulk price
 * change (preview, rounding, into the grid), the gating, live updates, and the Menu check panel (counts, recipe line
 * through RCP-1, the tidy-spaces preview and fix, and "Code bharo": the server's preview then one FILL_CODES save).
 */
const PIZZA: BulkItem = {
  id: 'i1', kind: 'ITEM', code: 'CTP', name: 'Chicken Tikka Pizza', name_ur: 'چکن تکہ پیزا', category_id: 'c1', category_name: 'Pizza',
  department_id: 'd1', department_name: 'Pizza', active: true,
  sizes: [
    { id: 's1', name: 'S', name_ur: null, price: '650.00', active: true },
    { id: 's2', name: 'M', name_ur: null, price: '1200.00', active: true },
  ],
};
const DEAL: BulkItem = {
  id: 'i2', kind: 'DEAL', code: null, name: 'Family Deal', name_ur: null, category_id: 'c2', category_name: 'Deals',
  department_id: null, department_name: null, active: true, sizes: [{ id: 's3', name: 'Regular', name_ur: null, price: '2499.00', active: true }],
};
const CHECK: MenuCheck = {
  missing_code: [{ id: 'i2', kind: 'DEAL', name: 'Family Deal' }], missing_code_total: 1,
  missing_urdu: [{ id: 'i2', kind: 'DEAL', name: 'Family Deal' }], missing_urdu_total: 1,
  same_urdu_name: [{ name_ur: 'پیزا', items: [{ id: 'a', kind: 'ITEM', name: 'A' }, { id: 'b', kind: 'ITEM', name: 'B' }] }],
  extra_spaces: [{ target: 'ITEM', id: 'i1', item_id: 'i1', item_name: 'Chicken  Tikka', field: 'name', value: 'Chicken  Tikka', tidy: 'Chicken Tikka' }],
};

function stub(routes = {}) {
  return stubPosApi({
    'GET /api/pos/menu/bulk': () => posJson({ rows: [PIZZA, DEAL], truncated: false }),
    'GET /api/pos/menu/check': () => posJson(CHECK),
    'GET /api/inventory/recipes/summary': () => posJson({ sizes: { total_active: 3, missing: 2, waiting: 0 }, addons: {}, batches: {} }),
    'POST /api/pos/menu/bulk': () => posJson({ menu_version: '71', changed: 2, summary: { ...summaryOf([{ field: 'price' }, { field: 'name_ur' }]) } }, { menuVersion: '71' }),
    ...routes,
  });
}
const render = (permissions = [...ALL_POS, 'recipe.view']) => renderWithAuth(<PosBulkEditPage />, { route: '/pos-setup/bulk', permissions });

describe('bulk price maths (B-6)', () => {
  it('% and Rs in paisa, rounded to the nearest 5 / 10 (half up); below 0 or above the limit refused', () => {
    const pct = (text: string) => (parseChange('PERCENT', text) as { value: bigint }).value;
    expect(newPrice('650.00', 'PERCENT', pct('10'), 0)).toBe('715.00');
    expect(newPrice('1199.00', 'PERCENT', pct('7.5'), 0)).toBe('1288.93');
    expect(newPrice('1199.00', 'PERCENT', pct('7.5'), 5)).toBe('1290.00');
    expect(newPrice('1202.00', 'PERCENT', pct('0.1'), 10)).toBe('1200.00');
    expect(newPrice('1205.00', 'RS', 0n, 10)).toBe('1210.00');
    // One exact half-up rounding: 494.99 − 50% = 247.495 → 245, not 247.50 → 250 (review NOTE).
    expect(newPrice('494.99', 'PERCENT', pct('-50'), 5)).toBe('245.00');
    expect(newPrice('100.00', 'RS', -15000n, 0)).toBeNull();
    expect(newPrice('9999999.00', 'RS', 100n, 0)).toBeNull();
    expect(parseChange('PERCENT', '-100')).toEqual({ error: 'Use a % from -99 to 1000.' });
    expect(parseChange('RS', '0')).toEqual({ error: 'Enter a change other than 0.' });
    expect('error' in parseChange('RS', '1.234')).toBe(true);
    expect(summaryText(summaryOf([{ field: 'price' }, { field: 'price' }, { field: 'name_ur' }]))).toBe('2 qeematein, 1 Urdu naam');
  });
});

describe('Bulk edit (Mahir 3.6a)', () => {
  beforeEach(() => {
    fake.version = '70';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gating: the tab and the page need menu.manage; prices are read-only without menu.price', async () => {
    const tabs = (permissions: string[]) => posTabsFor({ permissions } as never).map(tab => tab.label);
    expect(tabs(['menu.view'])).not.toContain('Bulk edit');
    expect(tabs(['menu.view', 'menu.manage'])).toContain('Bulk edit');
    const api = stub();
    const first = render(['menu.view']);
    expect(await screen.findByText("You don't have access to bulk edit")).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/bulk')).toHaveLength(0);
    first.unmount();
    render(['menu.view', 'menu.manage']);
    await screen.findByTestId('bulk-row-s1');
    expect(screen.queryByLabelText('Chicken Tikka Pizza S price')).not.toBeInTheDocument();
    expect(screen.getByTestId('bulk-row-s1')).toHaveTextContent('650');
    expect(screen.queryByRole('button', { name: 'Sab qeematein +/− % ya Rs' })).not.toBeInTheDocument();
    // Without recipe.view the recipe line says so (no recipe request).
    expect(await screen.findByText(/Recipe nahi: dekhne ke liye/)).toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/recipes/summary')).toHaveLength(0);
  });

  it('one line per item × size; filters go to the query', async () => {
    const api = stub();
    const user = userEvent.setup();
    render();
    const row = await screen.findByTestId('bulk-row-s1');
    expect(within(row).getByLabelText('Chicken Tikka Pizza code')).toHaveValue('CTP');
    expect(within(row).getByLabelText('Chicken Tikka Pizza Urdu name')).toHaveValue('چکن تکہ پیزا');
    expect(screen.getByLabelText('Chicken Tikka Pizza M price')).toHaveValue('1200.00');
    expect(screen.getByLabelText('Family Deal Regular on')).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Department'), 'd1');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/bulk').at(-1)!.url.searchParams.get('department_id')).toBe('d1'));
    await user.selectOptions(screen.getByLabelText('Kind'), 'DEAL');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/bulk').at(-1)!.url.searchParams.get('kind')).toBe('DEAL'));
  });

  it('changed cells are marked; the footer counts them; Save shows the summary and sends ONE request with the expected values', async () => {
    const api = stub();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('bulk-row-s1');
    const price = screen.getByLabelText('Chicken Tikka Pizza M price');
    await user.clear(price);
    await user.type(price, '1250');
    await user.type(screen.getByLabelText('Family Deal Urdu name'), 'فیملی ڈیل');
    await user.click(screen.getByLabelText('Chicken Tikka Pizza S on'));
    expect(screen.getByTestId('bulk-footer')).toHaveTextContent('3 tabdeeliyan: 1 qeemat, 1 Urdu naam, 1 on / off');
    // Typing a value back to the stored one removes the change.
    await user.click(screen.getByLabelText('Chicken Tikka Pizza S on'));
    expect(screen.getByTestId('bulk-footer')).toHaveTextContent('2 tabdeeliyan: 1 qeemat, 1 Urdu naam');
    await user.click(screen.getByRole('button', { name: 'Save sab' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('2 tabdeeliyan: 1 qeemat, 1 Urdu naam');
    expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/menu/bulk')[0]!.body).toEqual({ tool: 'GRID', cells: expect.arrayContaining([
      { target: 'SIZE', id: 's2', field: 'price', expected: '1200.00', value: '1250.00' },
      { target: 'ITEM', id: 'i2', field: 'name_ur', expected: null, value: 'فیملی ڈیل' },
    ]) });
    expect(await screen.findByText('Saved: 1 qeemat, 1 Urdu naam')).toBeInTheDocument();
    expect(screen.queryByTestId('bulk-footer')).not.toBeInTheDocument();
    // The grid is read again after the save.
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/bulk').length).toBeGreaterThanOrEqual(2));
  });

  it('an invalid cell blocks Save; "Chhoro" drops every change', async () => {
    stub();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('bulk-row-s1');
    const code = screen.getByLabelText('Chicken Tikka Pizza code');
    await user.clear(code);
    await user.type(code, 'bad code');
    expect(screen.getByRole('alert')).toHaveTextContent('Code: 1–20 letters');
    expect(screen.getByRole('button', { name: 'Save sab' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Chhoro' }));
    expect(screen.getByLabelText('Chicken Tikka Pizza code')).toHaveValue('CTP');
  });

  it('409 MENU_BULK_CHANGED: nothing saved, the changed cells are listed and marked, the other edits stay', async () => {
    const api = stub({
      'POST /api/pos/menu/bulk': () => posError(409, 'MENU_BULK_CHANGED', {
        rows: [{ target: 'SIZE', id: 's2', field: 'price', expected: '1200.00', current: '1300.00', item_id: 'i1', item_name: 'Chicken Tikka Pizza', size_name: 'M' }],
      }),
    });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('bulk-row-s1');
    const price = screen.getByLabelText('Chicken Tikka Pizza M price');
    await user.clear(price);
    await user.type(price, '1250');
    await user.type(screen.getByLabelText('Family Deal code'), 'FD');
    await user.click(screen.getByRole('button', { name: 'Save sab' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Chicken Tikka Pizza · M \(qeemat\)/)).toBeInTheDocument();
    expect(screen.getByTestId('bulk-footer')).toHaveTextContent('1 tabdeeli: 1 code');
    expect(screen.getByLabelText('Family Deal code')).toHaveValue('FD');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/bulk').length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText('Changed by someone else')).toBeInTheDocument();
  });

  it('bulk price change: a preview first, then the new prices go into the grid; Save sends tool PRICE_CHANGE', async () => {
    const api = stub();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('bulk-row-s1');
    await user.click(screen.getByRole('button', { name: 'Sab qeematein +/− % ya Rs' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Amount'), '10');
    await user.selectOptions(within(dialog).getByLabelText('Rounding'), '10');
    expect(within(dialog).getByTestId('preview-s1')).toHaveTextContent('650 → 720');
    expect(within(dialog).getByTestId('preview-s3')).toHaveTextContent('2,499 → 2,750');
    expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Grid mein daalo (3)' }));
    expect(screen.getByLabelText('Chicken Tikka Pizza S price')).toHaveValue('720.00');
    expect(screen.getByTestId('bulk-footer')).toHaveTextContent('3 tabdeeliyan: 3 qeematein');
    await user.click(screen.getByRole('button', { name: 'Save sab' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(1));
    const body = api.calls('POST', '/api/pos/menu/bulk')[0]!.body as { tool: string; cells: unknown[] };
    expect(body.tool).toBe('PRICE_CHANGE');
    expect(body.cells).toContainEqual({ target: 'SIZE', id: 's1', field: 'price', expected: '650.00', value: '720.00' });
  });

  it('a newer MENU event (someone else) reads the grid and the check again', async () => {
    const api = stub();
    render();
    await screen.findByTestId('bulk-row-s1');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/check')).toHaveLength(1));
    vi.useFakeTimers();
    act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version: '75', op: 'UPSERT', fields: { menu_version: '75', live_version: '75' } }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
    });
    vi.useRealTimers();
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/bulk')).toHaveLength(2));
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/check')).toHaveLength(2));
  });

  it('Menu check: counts, the recipe line from RCP-1, and "Theek karo" previews then saves TIDY_SPACES', async () => {
    const api = stub({
      'GET /api/inventory/recipes': () => posJson([{ target: { kind: 'SIZE', id: 's9', item_id: 'i9', item_name: 'Zinger', item_name_ur: null, name: 'Regular',
        name_ur: null, category_name: null, department_id: null, department_name: null, active: true }, recipe_id: null, active_version: null,
        waiting_change: null, has_inactive_item: false, group: null }]),
      'POST /api/pos/menu/bulk': () => posJson({ menu_version: '71', changed: 1, summary: summaryOf([{ field: 'name' }]) }, { menuVersion: '71' }),
    });
    const user = userEvent.setup();
    render();
    const panel = await screen.findByRole('complementary', { name: 'Menu check' });
    await within(panel).findByText(/Code nahi/);
    expect(panel).toHaveTextContent('Code nahi: 1');
    expect(panel).toHaveTextContent('Urdu naam nahi: 1');
    expect(panel).toHaveTextContent('Aik naam do dafa: 1');
    expect(panel).toHaveTextContent('Naam mein faltu space: 1');
    await waitFor(() => expect(panel).toHaveTextContent('Recipe nahi: 2'));
    await user.click(within(panel).getAllByRole('button', { name: 'Dikhao' })[0]!);
    expect(panel).toHaveTextContent('Family Deal');
    await user.click(within(panel).getAllByRole('button', { name: 'Dikhao' })[2]!);
    expect(await within(panel).findByText(/Zinger · Regular/)).toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/recipes')[0]!.url.searchParams.get('state')).toBe('MISSING');
    await user.click(within(panel).getByRole('button', { name: 'Theek karo' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Tidy preview')).toHaveTextContent('“Chicken  Tikka” → “Chicken Tikka”', { normalizeWhitespace: false });
    expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Theek karo (1)' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/menu/bulk')[0]!.body).toEqual({ tool: 'TIDY_SPACES',
      cells: [{ target: 'ITEM', id: 'i1', field: 'name', expected: 'Chicken  Tikka', value: 'Chicken Tikka' }] });
    expect(await screen.findByText('Tidied: 1 naam')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/check')).toHaveLength(2));
  });

  it('"Code bharo" (C-4, PKQ-134): the server\'s preview (item → code), then one FILL_CODES save expecting empty codes', async () => {
    const api = stub({
      'GET /api/pos/menu/check/codes': () => posJson({ rows: [
        { id: 'i2', kind: 'DEAL', name: 'Family Deal', category_id: 'c2', category_name: 'Deals', code: 'DL-01' },
        { id: 'i5', kind: 'ITEM', name: 'Fajita Pizza', category_id: 'c1', category_name: 'Pizza', code: 'PZ-08' },
      ], total: 2, truncated: false }),
      'POST /api/pos/menu/bulk': () => posJson({ menu_version: '71', changed: 2, summary: summaryOf([{ field: 'code' }, { field: 'code' }]) }, { menuVersion: '71' }),
    });
    const user = userEvent.setup();
    render();
    const panel = await screen.findByRole('complementary', { name: 'Menu check' });
    await user.click(await within(panel).findByRole('button', { name: 'Code bharo' }));
    const dialog = await screen.findByRole('dialog');
    const list = await within(dialog).findByLabelText('Code preview');
    expect(within(list).getByTestId('code-fill-i2')).toHaveTextContent('Family Deal · DealsDL-01');
    expect(within(list).getByTestId('code-fill-i5')).toHaveTextContent('PZ-08');
    expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Code bharo (2)' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/menu/bulk')[0]!.body).toEqual({ tool: 'FILL_CODES', cells: [
      { target: 'ITEM', id: 'i2', field: 'code', expected: null, value: 'DL-01' },
      { target: 'ITEM', id: 'i5', field: 'code', expected: null, value: 'PZ-08' }] });
    expect(await screen.findByText('Codes filled: 2 codes')).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/check')).toHaveLength(2));
  });

  it('"Code bharo": a code typed meanwhile (409) shows the error and keeps the dialog; a truncated preview says so', async () => {
    stub({
      'GET /api/pos/menu/check/codes': () => posJson({ rows: [{ id: 'i2', kind: 'DEAL', name: 'Family Deal', category_id: 'c2', category_name: 'Deals', code: 'DL-01' }],
        total: 1200, truncated: true }),
      'POST /api/pos/menu/bulk': () => posError(409, 'MENU_BULK_CHANGED'),
    });
    const user = userEvent.setup();
    render();
    const panel = await screen.findByRole('complementary', { name: 'Menu check' });
    await user.click(await within(panel).findByRole('button', { name: 'Code bharo' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/kul 1200/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Code bharo (1)' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('"Code bharo": no button when every item has a code', async () => {
    stub({ 'GET /api/pos/menu/check': () => posJson({ ...CHECK, missing_code: [], missing_code_total: 0 }) });
    render();
    const panel = await screen.findByRole('complementary', { name: 'Menu check' });
    await within(panel).findByText(/Code nahi/);
    expect(panel).toHaveTextContent('Code nahi: 0');
    expect(within(panel).queryByRole('button', { name: 'Code bharo' })).not.toBeInTheDocument();
  });

  it('"Code bharo": an empty preview (codes typed meanwhile) says so and cannot be saved', async () => {
    const api = stub({ 'GET /api/pos/menu/check/codes': () => posJson({ rows: [], total: 0, truncated: false }) });
    const user = userEvent.setup();
    render();
    const panel = await screen.findByRole('complementary', { name: 'Menu check' });
    await user.click(await within(panel).findByRole('button', { name: 'Code bharo' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Har item ka code maujood hai.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Code bharo (0)' })).toBeDisabled();
    expect(api.calls('POST', '/api/pos/menu/bulk')).toHaveLength(0);
  });

  it('the Menu changes list shows a bulk save as one row with its count, not undoable', async () => {
    stubPosApi({ 'GET /api/pos/menu/changes': () => posJson([{ source: 'AUDIT', id: 'b1', changed_at: '2026-12-19T09:32:00.000Z', changed_by: 'u1',
      changed_by_name: 'Sajid', changed_by_role: 'OWNER', entity_type: 'BULK_EDIT', action: 'UPDATE', entity_id: null, price_target: null,
      parent_name: null, name: null, changes: [], count: 7, undo_of: null, undone_by: null, undo_state: 'NOT_UNDOABLE' }]) });
    renderWithAuth(<PosMenuChangesPage />, { route: '/pos-setup/changes', permissions: ALL_POS });
    const row = await screen.findByTestId('change-b1');
    expect(row).toHaveTextContent('Bulk edit');
    expect(row).toHaveTextContent('7 tabdeeliyan ek save mein');
    expect(within(row).getByText('Undo nahi hota')).toBeInTheDocument();
  });

  it('a failed grid read shows an error with retry', async () => {
    stub({ 'GET /api/pos/menu/bulk': () => posError(500, 'INTERNAL_ERROR') });
    render();
    expect(await screen.findByText("Couldn't load the menu")).toBeInTheDocument();
  });
});
