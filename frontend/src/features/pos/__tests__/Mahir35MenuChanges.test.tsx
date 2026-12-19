import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { dispatchLiveData, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { describePosError } from '../messages';
import { ApiError } from '../../../lib/api-client';
import { Route, Routes } from 'react-router-dom';
import { PosItemFormPage } from '../setup/ItemFormPage';
import { PosMenuChangesPage } from '../setup/MenuChangesPage';
import { posTabsFor } from '../setup/shared';
import type { MenuChangeRow, MenuUndoResult } from '../types';
import { ALL_POS, PIZZA } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

const BASE: Omit<MenuChangeRow, 'id' | 'entity_type' | 'changes'> = {
  source: 'AUDIT',
  changed_at: '2026-12-19T09:32:00.000Z',
  changed_by: 'u-sajid',
  changed_by_name: 'Sajid',
  changed_by_role: 'OWNER',
  action: 'UPDATE',
  entity_id: 'e1',
  price_target: null,
  parent_name: null,
  name: null,
  count: null,
  undo_of: null,
  undone_by: null,
  undo_state: 'AVAILABLE',
};
const change = (field: string, old: unknown, next: unknown, labels: { old_label?: string; new_label?: string } = {}) => ({
  field,
  old,
  new: next,
  old_label: labels.old_label ?? null,
  new_label: labels.new_label ?? null,
});

const PRICE_ROW: MenuChangeRow = {
  ...BASE,
  source: 'PRICE',
  id: 'p1',
  entity_type: 'PRICE',
  price_target: 'SIZE',
  parent_name: 'Chicken Tikka Pizza',
  name: 'L',
  changes: [change('price', '1550.00', '1600.00')],
};
const NAME_ROW: MenuChangeRow = {
  ...BASE,
  id: 'a1',
  changed_by: 'u-imran',
  changed_by_name: 'Imran',
  changed_by_role: 'MANAGER',
  entity_type: 'ITEM',
  name: 'Supreme Pizza',
  changes: [change('name_ur', null, 'سپریم پیزا'), change('category_id', 'c1', 'c2', { old_label: 'Pizza', new_label: 'Deals' })],
};
const TIMING_ROW: MenuChangeRow = {
  ...BASE,
  id: 'a2',
  entity_type: 'ITEM',
  name: 'Halwa Puri',
  changes: [change('timing', null, { days: [1, 2, 3, 4, 5, 6, 7], from: '07:00', to: '11:30' })],
  undo_state: 'CHANGED_SINCE',
};
const CREATE_ROW: MenuChangeRow = { ...BASE, id: 'a3', entity_type: 'CATEGORY', action: 'CREATE', name: 'Drinks', changes: [], undo_state: 'NOT_UNDOABLE' };

const render = (permissions = ALL_POS, route = '/pos-setup/changes') => renderWithAuth(<PosMenuChangesPage />, { route, permissions });

function stubChanges(rows: MenuChangeRow[] = [PRICE_ROW, NAME_ROW, TIMING_ROW, CREATE_ROW], routes = {}) {
  return stubPosApi({ 'GET /api/pos/menu/changes': () => posJson(rows), ...routes });
}

describe('Menu changes (Mahir 3.5)', () => {
  beforeEach(() => {
    fake.version = '70';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lists who changed what, old → new with labels, timing and money, and the state of each row', async () => {
    const api = stubChanges();
    render();
    const price = await screen.findByTestId('change-p1');
    expect(price).toHaveTextContent('Chicken Tikka Pizza · L');
    expect(price).toHaveTextContent('Sajid');
    expect(price).toHaveTextContent('Owner');
    expect(price).toHaveTextContent('qeemat: Rs 1,550 → Rs 1,600');
    expect(within(price).getByRole('button', { name: 'Undo: Chicken Tikka Pizza · L' })).toBeInTheDocument();
    const name = screen.getByTestId('change-a1');
    expect(name).toHaveTextContent('Manager');
    expect(name).toHaveTextContent('Urdu naam: — → سپریم پیزا');
    expect(name).toHaveTextContent('category: Pizza → Deals');
    const timing = screen.getByTestId('change-a2');
    expect(timing).toHaveTextContent('timing: Har waqt → 07:00–11:30');
    expect(within(timing).getByText('Baad mein badla')).toBeInTheDocument();
    expect(within(timing).queryByRole('button', { name: /Undo/ })).not.toBeInTheDocument();
    const created = screen.getByTestId('change-a3');
    expect(created).toHaveTextContent('Naya banaya');
    expect(within(created).getByText('Undo nahi hota')).toBeInTheDocument();
    // Default: today (from / to with the Karachi offset), no other filter.
    const url = api.calls('GET', '/api/pos/menu/changes')[0]!.url;
    expect(url.searchParams.get('from')).toMatch(/T00:00:00\+05:00$/);
    expect(url.searchParams.get('to')).toMatch(/T23:59:59\.999\+05:00$/);
    expect(url.searchParams.has('type')).toBe(false);
    expect(url.searchParams.get('limit')).toBe('100');
  });

  it('shows loading, then an empty state; an error state with retry', async () => {
    stubChanges([]);
    render();
    expect(screen.getByText('Loading menu changes…')).toBeInTheDocument();
    expect(await screen.findByText('Is waqt mein menu mein koi tabdeeli nahi')).toBeInTheDocument();
    vi.unstubAllGlobals();
    stubPosApi({ 'GET /api/pos/menu/changes': () => posError(500, 'INTERNAL_ERROR') });
    render();
    expect(await screen.findByText("Couldn't load the menu changes")).toBeInTheDocument();
  });

  it('gating: the tab and the page need menu.manage or menu.price (menu.view alone is not enough)', async () => {
    const tabs = (permissions: string[]) => posTabsFor({ permissions } as never).map(tab => tab.label);
    expect(tabs(['menu.view'])).not.toContain('Menu changes');
    expect(tabs(['menu.view', 'menu.manage'])).toContain('Menu changes');
    expect(tabs(['menu.view', 'menu.price'])).toContain('Menu changes');
    const api = stubChanges();
    render(['menu.view']);
    expect(await screen.findByText("You don't have access to menu changes")).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/changes')).toHaveLength(0);
  });

  it('without menu.price the "Qeematein" type is not offered', async () => {
    stubChanges([NAME_ROW]);
    render(['menu.view', 'menu.manage']);
    await screen.findByTestId('change-a1');
    const type = screen.getByLabelText('Kya');
    expect(within(type).queryByRole('option', { name: 'Qeematein' })).not.toBeInTheDocument();
    expect(within(type).getByRole('option', { name: 'Sizes' })).toBeInTheDocument();
  });

  it('filters go to the query: when, who (people seen), type and search', async () => {
    const api = stubChanges();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('change-p1');
    await user.selectOptions(screen.getByLabelText('Kab'), 'all');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/changes')).toHaveLength(2));
    expect(api.calls('GET', '/api/pos/menu/changes')[1]!.url.searchParams.has('from')).toBe(false);
    await user.selectOptions(screen.getByLabelText('Kis ne'), 'u-imran');
    await user.selectOptions(screen.getByLabelText('Kya'), 'PRICE');
    await user.type(screen.getByLabelText('Search changes'), 'Pizza');
    await waitFor(() => {
      const last = api.calls('GET', '/api/pos/menu/changes').at(-1)!.url.searchParams;
      expect(last.get('search')).toBe('Pizza');
      expect(last.get('actor_id')).toBe('u-imran');
      expect(last.get('type')).toBe('PRICE');
    });
    await user.selectOptions(screen.getByLabelText('Kab'), 'week');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/changes').at(-1)!.url.searchParams.get('from')).toMatch(/T00:00:00\+05:00$/));
  });

  it('a custom range longer than 31 days is refused on the screen, without a request', async () => {
    const api = stubChanges();
    const user = userEvent.setup();
    render();
    await screen.findByTestId('change-p1');
    await user.selectOptions(screen.getByLabelText('Kab'), 'custom');
    const from = screen.getByLabelText('From');
    await user.clear(from);
    await user.type(from, '2026-10-01T00:00');
    expect(await screen.findByText('Pick a From time before the To time, at most 31 days apart.')).toBeInTheDocument();
    expect(screen.getByText('Tareekh theek karein, phir list aayegi.')).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/changes')).toHaveLength(1);
  });

  it('the item page link pre-fills the search over all time', async () => {
    const api = stubChanges([NAME_ROW]);
    render(ALL_POS, '/pos-setup/changes?search=Supreme%20Pizza');
    await screen.findByTestId('change-a1');
    const url = api.calls('GET', '/api/pos/menu/changes')[0]!.url;
    expect(url.searchParams.get('search')).toBe('Supreme Pizza');
    expect(url.searchParams.has('from')).toBe(false);
    expect(screen.getByLabelText('Search changes')).toHaveValue('Supreme Pizza');
  });

  it('the item page has a "Changes" link with the item name (menu.manage or menu.price only)', async () => {
    stubPosApi();
    const item = (
      <Routes>
        <Route path="/pos-setup/menu/:id" element={<PosItemFormPage />} />
      </Routes>
    );
    const first = renderWithAuth(item, { route: '/pos-setup/menu/a1', permissions: ALL_POS });
    expect(await screen.findByRole('link', { name: 'Changes' })).toHaveAttribute('href', `/pos-setup/changes?search=${encodeURIComponent(PIZZA.name)}`);
    first.unmount();
    renderWithAuth(item, { route: '/pos-setup/menu/a1', permissions: ['menu.view'] });
    await screen.findByTestId('size-row-b1');
    expect(screen.queryByRole('link', { name: 'Changes' })).not.toBeInTheDocument();
  });

  it('Undo: the dialog shows what is written back; success marks the row undone and puts the new row first, without a re-read', async () => {
    const undo: MenuChangeRow = {
      ...PRICE_ROW,
      id: 'p9',
      changed_at: '2026-12-19T10:00:00.000Z',
      changes: [change('price', '1600.00', '1550.00')],
      undo_of: 'p1',
    };
    const result: MenuUndoResult = { menu_version: '71', already_undone: false, undo, undone: { ...PRICE_ROW, undone_by: 'p9', undo_state: 'UNDONE' } };
    const api = stubChanges(undefined, { 'POST /api/pos/menu/changes/price/p1/undo': () => posJson(result, { menuVersion: '71' }) });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: 'Undo: Chicken Tikka Pizza · L' }));
    const dialog = screen.getByRole('dialog', { name: 'Undo karein?' });
    expect(within(dialog).getByRole('list', { name: 'Wapas likha jayega' })).toHaveTextContent('qeemat: Rs 1,600 → Rs 1,550');
    await user.click(within(dialog).getByRole('button', { name: 'Undo karein' }));
    const undone = screen.getByTestId('change-p1');
    await waitFor(() => expect(within(undone).getByText('Undo ho chuka')).toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/menu/changes/price/p1/undo')[0]!.body).toEqual({});
    const rows = screen.getAllByTestId(/^change-/);
    expect(rows[0]).toHaveAttribute('data-testid', 'change-p9');
    expect(rows[0]).toHaveTextContent('qeemat: Rs 1,600 → Rs 1,550');
    expect(within(rows[0]!).getByRole('button', { name: 'Undo of — dekhein' })).toBeInTheDocument();
    expect(within(undone).getByRole('button', { name: 'Undone by — dekhein' })).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/changes')).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('409 MENU_CHANGED_SINCE: a clear message naming the fields; the row shows "Baad mein badla"', async () => {
    stubChanges(undefined, { 'POST /api/pos/menu/changes/audit/a1/undo': () => posError(409, 'MENU_CHANGED_SINCE', { fields: ['name_ur', 'category_id'] }) });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: 'Undo: Supreme Pizza' }));
    await user.click(screen.getByRole('button', { name: 'Undo karein' }));
    expect(
      await screen.findByText('Yeh cheez baad mein phir badli gayi (Urdu naam, category), is liye Undo band hai. Nayi tabdeeli list mein upar hai. (409 · MENU_CHANGED_SINCE)'),
    ).toBeInTheDocument();
    expect(within(screen.getByTestId('change-a1')).getByText('Baad mein badla')).toBeInTheDocument();
  });

  it.each([
    ['CREATE', 'Nayi banayi hui cheez ka Undo nahi hota'],
    ['IMPORT', 'Import ka Undo nahi hota'],
    ['BULK', 'Ikathi tabdeeli'],
    ['DEAL_PARTS', 'Deal ke parts ka Undo nahi hota'],
    ['AVAILABILITY', 'Counter par usay wapas chalu karein'],
    ['OLD_VALUE_INVALID', 'Purani value aaj ke qaide par poori nahi utarti'],
  ])('409 MENU_CHANGE_NOT_UNDOABLE %s has its own message', (reason, text) => {
    const message = describePosError(new ApiError(409, 'MENU_CHANGE_NOT_UNDOABLE', 'x', undefined, { error: 'MENU_CHANGE_NOT_UNDOABLE', reason }));
    expect(message).toContain(text);
    expect(message).toContain('(409 · MENU_CHANGE_NOT_UNDOABLE)');
  });

  it('409 MENU_CHANGE_NOT_UNDOABLE in the dialog marks the row; a write-path error (duplicate name) is shown as is', async () => {
    stubChanges(undefined, {
      'POST /api/pos/menu/changes/price/p1/undo': () => posError(409, 'MENU_CHANGE_NOT_UNDOABLE', { reason: 'OLD_VALUE_INVALID' }),
      'POST /api/pos/menu/changes/audit/a1/undo': () => posError(409, 'DUPLICATE_MENU_ITEM_NAME'),
    });
    const user = userEvent.setup();
    render();
    await user.click(await screen.findByRole('button', { name: 'Undo: Chicken Tikka Pizza · L' }));
    await user.click(screen.getByRole('button', { name: 'Undo karein' }));
    expect(await screen.findByText(/Purani value aaj ke qaide par poori nahi utarti/)).toBeInTheDocument();
    expect(within(screen.getByTestId('change-p1')).getByText('Undo nahi hota')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Rehne dein' }));
    await user.click(screen.getByRole('button', { name: 'Undo: Supreme Pizza' }));
    await user.click(screen.getByRole('button', { name: 'Undo karein' }));
    expect(await screen.findByText(/A menu item or deal with this name already exists/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo: Supreme Pizza' })).toBeInTheDocument();
  });

  it('live: a newer MENU event (someone else) re-reads the list with the rows kept on screen; its own version does not', async () => {
    const api = stubChanges();
    render();
    await screen.findByTestId('change-p1');
    vi.useFakeTimers();
    const menuEvent = (version: string) =>
      act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version, op: 'UPSERT', fields: { menu_version: version, live_version: version } }));
    menuEvent('70');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
    });
    expect(api.calls('GET', '/api/pos/menu/changes')).toHaveLength(1);
    menuEvent('72');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
    });
    expect(api.calls('GET', '/api/pos/menu/changes')).toHaveLength(2);
    expect(screen.getByTestId('change-p1')).toBeInTheDocument();
  });

  it('"Load more" asks for the next page with the cursor and appends it', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/changes': ({ url }) =>
        url.searchParams.get('cursor') === 'c2' ? posJson([CREATE_ROW]) : posJson([PRICE_ROW, NAME_ROW], { headers: { 'X-Next-Cursor': 'c2' } }),
    });
    const user = userEvent.setup();
    render();
    await screen.findByTestId('change-p1');
    expect(screen.queryByTestId('change-a3')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Load more/ }));
    expect(await screen.findByTestId('change-a3')).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/changes')[1]!.url.searchParams.get('cursor')).toBe('c2');
    expect(screen.getAllByTestId(/^change-/)).toHaveLength(3);
  });
});
