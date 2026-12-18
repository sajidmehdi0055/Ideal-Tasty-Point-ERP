import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError } from '../../catalog-settings/__tests__/fetch-routes';
import { describePosError } from '../messages';
import { ApiError } from '../../../lib/api-client';
import { ENTRY_PROBLEM_TEXT, entryProblem, indexMenu, snapshotPrices, toCartLine, type CartDealEntry, type CartItemEntry } from '../order/cart';
import { draftLines } from '../order/drafts';
import { PosPage } from '../order/PosPage';
import { repeatNotice, repeatOrder } from '../order/repeat-order';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { resetReadySound } from '../order/sound';
import { PosMenuPage } from '../setup/MenuPages';
import { PosItemFormPage } from '../setup/ItemFormPage';
import { isWithinTiming, karachiClock, timingText, type LocalClock, type SellTiming } from '../timing';
import type { CategoryRow, CreateDeal, CreateItem, DraftLine, MenuItem, PosDraft, SellingMenu } from '../types';
import { ALL_POS, CAT_DEALS, CAT_DRINKS, CAT_PIZZA, DEAL, PIZZA, PRICE_MEDIUM } from './fixtures';
import { createdOrder, json, menuHolder, POS2_MENU, stubCounterApi } from './pos2-fixtures';
import { fake, posJson, stubPosApi } from './pos-fake-api';

/*
 * Mahir 3.4 food timing (docs/engineering/mahir-3.4-food-timing-contract.md, frontend): the one "is within timing"
 * function (edges, midnight crossing, Sunday → Monday), the Counter greying a tile "Abhi nahi", the override with and
 * without `menu.availability`, the flag on the order body, a held draft re-checked, 409 ITEM_OUTSIDE_TIME, and the
 * setup forms' timing payloads.
 */

const BREAKFAST: SellTiming = { days: [1, 2, 3, 4, 5, 6, 7], from: '07:00', to: '11:30' };
const LATE_FRI: SellTiming = { days: [5], from: '22:00', to: '02:00' };
const SUN_NIGHT: SellTiming = { days: [7], from: '23:00', to: '01:00' };
const at = (isoDay: number, hhmm: string): LocalClock => ({ isoDay, minute: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });

describe('Mahir 3.4: isWithinTiming (D-3) and the Karachi clock', () => {
  it('from < to: start inclusive, end exclusive, only on the chosen days', () => {
    expect(isWithinTiming(BREAKFAST, at(3, '06:59'))).toBe(false);
    expect(isWithinTiming(BREAKFAST, at(3, '07:00'))).toBe(true);
    expect(isWithinTiming(BREAKFAST, at(3, '11:29'))).toBe(true);
    expect(isWithinTiming(BREAKFAST, at(3, '11:30'))).toBe(false);
    const weekdays: SellTiming = { ...BREAKFAST, days: [1, 2, 3, 4, 5] };
    expect(isWithinTiming(weekdays, at(6, '08:00'))).toBe(false);
    expect(isWithinTiming(weekdays, at(5, '08:00'))).toBe(true);
  });

  it('from > to crosses midnight and belongs to the day it starts on', () => {
    expect(isWithinTiming(LATE_FRI, at(5, '21:59'))).toBe(false);
    expect(isWithinTiming(LATE_FRI, at(5, '22:00'))).toBe(true);
    expect(isWithinTiming(LATE_FRI, at(5, '23:59'))).toBe(true);
    expect(isWithinTiming(LATE_FRI, at(6, '00:00'))).toBe(true);
    expect(isWithinTiming(LATE_FRI, at(6, '01:59'))).toBe(true);
    expect(isWithinTiming(LATE_FRI, at(6, '02:00'))).toBe(false);
    // Friday early morning belongs to Thursday night (not chosen).
    expect(isWithinTiming(LATE_FRI, at(5, '01:00'))).toBe(false);
    expect(isWithinTiming(LATE_FRI, at(6, '22:30'))).toBe(false);
  });

  it('Sunday night runs into Monday morning', () => {
    expect(isWithinTiming(SUN_NIGHT, at(7, '23:30'))).toBe(true);
    expect(isWithinTiming(SUN_NIGHT, at(1, '00:30'))).toBe(true);
    expect(isWithinTiming(SUN_NIGHT, at(1, '01:00'))).toBe(false);
    expect(isWithinTiming(SUN_NIGHT, at(7, '00:30'))).toBe(false); // Saturday night: not chosen
  });

  it('from = to is the whole chosen day', () => {
    const allDayTue: SellTiming = { days: [2], from: '09:00', to: '09:00' };
    expect(isWithinTiming(allDayTue, at(2, '00:00'))).toBe(true);
    expect(isWithinTiming(allDayTue, at(2, '23:59'))).toBe(true);
    expect(isWithinTiming(allDayTue, at(3, '00:00'))).toBe(false);
    expect(timingText(allDayTue)).toBe('Tue · Poora din');
  });

  it('karachiClock reads the Asia/Karachi wall clock whatever the device zone (UTC+5, across midnight)', () => {
    expect(karachiClock(Date.parse('2026-12-13T12:00:00.000Z'))).toEqual({ isoDay: 7, minute: 17 * 60 }); // Sunday 17:00
    expect(karachiClock(Date.parse('2026-12-13T19:30:00.000Z'))).toEqual({ isoDay: 1, minute: 30 }); // Monday 00:30
    expect(karachiClock(Number.NaN)).toBeNull();
    expect(timingText(BREAKFAST)).toBe('07:00–11:30');
    expect(timingText(LATE_FRI)).toBe('Fri · 22:00–02:00');
  });
});

// --- Counter --------------------------------------------------------------------------------------------------
/** POS2_MENU (server clock: Sunday 17:00 Karachi) with Pepsi on a breakfast window and the deal on Friday nights. */
const TIMED_MENU: SellingMenu = {
  ...POS2_MENU,
  menu_version: '62',
  categories: POS2_MENU.categories.map(category => ({
    ...category,
    items: category.items.map(item => (item.id === 'a2' ? { ...item, timing: BREAKFAST } : item.id === 'de1' ? { ...item, timing: LATE_FRI } : item)),
  })),
};
const timed = indexMenu(TIMED_MENU);
const SUNDAY_5PM = at(7, '17:00');

describe('Mahir 3.4: the cart check and the order line flag', () => {
  const pepsi = (over: Partial<CartItemEntry> = {}): CartItemEntry => {
    const base = { key: 'k1', kind: 'ITEM' as const, itemId: 'a2', sizeId: 'b3', addonIds: [], instruction: '', quantity: 1 };
    return { ...base, seen: snapshotPrices(base, timed), ...over };
  };
  const deal = (over: Partial<CartDealEntry> = {}): CartDealEntry => {
    const base = {
      key: 'k2', kind: 'DEAL' as const, itemId: 'de1', quantity: 1,
      parts: [
        { partId: 'e1', sizeId: 'b1', quantity: 1, addonIds: [], instruction: '' },
        { partId: 'e2', sizeId: 'b3', quantity: 2, addonIds: [], instruction: '' },
      ],
    };
    return { ...base, seen: snapshotPrices(base, timed), ...over };
  };

  it('outside its time → OUTSIDE_TIME; with the override or without a clock → fine; a deal follows its own timing', () => {
    expect(entryProblem(pepsi(), timed, SUNDAY_5PM)).toBe('OUTSIDE_TIME');
    expect(entryProblem(pepsi(), timed, at(7, '08:00'))).toBeNull();
    expect(entryProblem(pepsi({ outsideTime: true }), timed, SUNDAY_5PM)).toBeNull();
    expect(entryProblem(pepsi(), timed)).toBeNull();
    expect(entryProblem(deal(), timed, SUNDAY_5PM)).toBe('OUTSIDE_TIME');
    // The deal's Pepsi part is outside Pepsi's own window, but parts follow the deal (D-2).
    expect(entryProblem(deal(), timed, at(5, '23:00'))).toBeNull();
  });

  it('toCartLine sends sell_outside_time only for a line sold outside its time (ITEM and DEAL)', () => {
    expect(toCartLine(pepsi(), timed)).not.toHaveProperty('sell_outside_time');
    expect(toCartLine(pepsi({ outsideTime: true }), timed)).toMatchObject({ kind: 'ITEM', sell_outside_time: true });
    expect(toCartLine(deal({ outsideTime: true }), timed)).toMatchObject({ kind: 'DEAL', sell_outside_time: true });
  });

  it('a repeated / held order is re-checked at today\'s time: lines outside it are kept, counted and named', () => {
    const line: DraftLine = {
      line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, item_name: 'Pepsi', size_name: 'Regular',
      quantity: 1, unit_price: '120.00', addons: [], instruction: null,
    };
    const result = repeatOrder({ lines: draftLines({ snapshot: { ...HELD_SNAPSHOT, lines: [line] } }) }, timed, SUNDAY_5PM);
    expect(result.entries).toHaveLength(1);
    expect(result.outsideTime).toBe(1);
    expect(repeatNotice(result, 'hold')).toContain('1 line: abhi in ka waqt nahi');
    expect(repeatOrder({ lines: draftLines({ snapshot: { ...HELD_SNAPSHOT, lines: [line] } }) }, timed, at(7, '09:00')).outsideTime).toBe(0);
  });

  it('409 ITEM_OUTSIDE_TIME has a Roman Urdu message', () => {
    const error = new ApiError(409, 'ITEM_OUTSIDE_TIME', 'outside', undefined, { lines: [] });
    expect(describePosError(error)).toContain('waqt abhi nahi (time se bahar)');
  });
});

const HELD_SNAPSHOT: PosDraft['snapshot'] = {
  v: 1, order_type: 'TAKEAWAY', customer_id: null, customer_name: null, customer_phone: null, delivery_address_id: null, delivery_address: null,
  delivery_area_id: null, pos_table_id: null, waiter_id: null, covers: null, order_reference: null, kitchen_remark: null, bill_remark: null,
  lines: [],
};

describe('Mahir 3.4: the Counter (D-5, D-6)', () => {
  const cart = () => screen.getByRole('complementary', { name: 'Cart' });
  const cartLines = () => within(cart()).queryAllByTestId(/^cart-line-/);
  const sendButton = () => screen.getByRole('button', { name: 'Quick Order' });
  const WITH_OVERRIDE = [...defaultPermissions('CASHIER'), 'menu.availability' as const];

  async function openCounter(permissions = defaultPermissions('CASHIER')) {
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos', permissions });
    await screen.findByTestId('tile-a1');
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    return user;
  }

  beforeEach(() => {
    menuHolder.menu = TIMED_MENU;
    localStorage.setItem(COUNTER_STORAGE_KEY, 'k1');
    vi.spyOn(window, 'print').mockImplementation(() => {});
    resetReadySound();
  });
  afterEach(() => {
    menuHolder.menu = POS2_MENU;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('a cashier without menu.availability sees the tile greyed "Abhi nahi · 07:00–11:30" and cannot add it', async () => {
    stubCounterApi();
    const user = await openCounter();
    const tile = screen.getByTestId('tile-a2');
    expect(tile).toBeDisabled();
    expect(tile).toHaveAttribute('data-outside', 'true');
    expect(within(tile).getByTestId('tile-outside')).toHaveTextContent('Abhi nahi · 07:00–11:30');
    expect(screen.getByTestId('tile-a3')).toBeEnabled();
    expect(screen.getByTestId('tile-a3')).not.toHaveAttribute('data-outside');
    await user.click(tile);
    expect(cartLines()).toHaveLength(0);
    expect(screen.queryByRole('dialog', { name: 'Time se bahar bechein?' })).not.toBeInTheDocument();
  });

  it('a cashier pressing Enter in the search on an item outside its time gets "abhi nahi", no dialog and no line', async () => {
    stubCounterApi();
    const user = await openCounter();
    await user.type(screen.getByPlaceholderText('Search the menu (press /)'), 'Pepsi{Enter}');
    expect(await screen.findByText(/Pepsi: abhi nahi · .*07:00–11:30/)).toBeInTheDocument();
    expect(cartLines()).toHaveLength(0);
    expect(screen.queryByRole('dialog', { name: 'Time se bahar bechein?' })).not.toBeInTheDocument();
  });

  it('with menu.availability: one confirmation adds the line marked "Time se bahar"; Send carries sell_outside_time', async () => {
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter(WITH_OVERRIDE);
    const tile = screen.getByTestId('tile-a2');
    expect(tile).toBeEnabled();
    await user.click(tile);
    const ask = screen.getByRole('dialog', { name: 'Time se bahar bechein?' });
    expect(within(ask).getByTestId('outside-ask')).toHaveTextContent('Pepsi ka waqt 07:00–11:30 hai');
    await user.click(within(ask).getByRole('button', { name: 'Nahi' }));
    expect(cartLines()).toHaveLength(0);

    await user.click(tile);
    await user.click(within(screen.getByRole('dialog', { name: 'Time se bahar bechein?' })).getByRole('button', { name: 'Haan, bechein' }));
    await user.click(screen.getByTestId('tile-a3'));
    expect(cartLines()).toHaveLength(2);
    expect(within(cartLines()[0]!).getByTestId('outside-time-mark')).toHaveTextContent('Time se bahar');
    expect(cartLines()[0]).not.toHaveAttribute('data-problem');
    expect(within(cartLines()[1]!).queryByTestId('outside-time-mark')).not.toBeInTheDocument();
    await user.click(sendButton());
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1));
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as { lines: Record<string, unknown>[] };
    expect(body.lines[0]).toMatchObject({ kind: 'ITEM', size_id: 'b3', sell_outside_time: true });
    expect(body.lines[1]).not.toHaveProperty('sell_outside_time');
  });

  it('a deal outside its time opens its sheet after the confirmation; the deal line carries the flag', async () => {
    const api = stubCounterApi({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter(WITH_OVERRIDE);
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Deals/ }));
    expect(within(screen.getByTestId('tile-de1')).getByTestId('tile-outside')).toHaveTextContent('Abhi nahi · 22:00–02:00');
    await user.click(screen.getByTestId('tile-de1'));
    expect(within(screen.getByRole('dialog', { name: 'Time se bahar bechein?' })).getByTestId('outside-ask')).toHaveTextContent('Fri · 22:00–02:00');
    await user.click(screen.getByRole('button', { name: 'Haan, bechein' }));
    const sheet = await screen.findByRole('dialog', { name: 'Deal 1' });
    await user.click(within(sheet).getByRole('button', { name: 'More: Drink: Pepsi' }));
    await user.click(within(sheet).getByRole('button', { name: 'More: Drink: 7up' }));
    await user.click(within(sheet).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(cartLines()).toHaveLength(1));
    expect(within(cartLines()[0]!).getByTestId('outside-time-mark')).toBeInTheDocument();
    await user.click(sendButton());
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1));
    expect((api.calls('POST', '/api/pos/orders')[0]!.body as { lines: Record<string, unknown>[] }).lines[0]).toMatchObject({ kind: 'DEAL', item_id: 'de1', sell_outside_time: true });
  });

  it('a held order resumed outside its time comes back marked; a cashier must remove it, a holder of menu.availability may sell it', async () => {
    const pepsiLine: DraftLine = {
      line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, item_name: 'Pepsi', size_name: 'Regular',
      quantity: 1, unit_price: '120.00', addons: [], instruction: null,
    };
    const held: PosDraft = {
      id: 'dr9', pos_counter_id: 'k1', counter_name: 'POS 1', status: 'OPEN', created_by_name: 'Sana Riaz', created_at: '2026-12-13T11:30:00.000Z',
      ended_by_name: null, ended_at: null, snapshot: { ...HELD_SNAPSHOT, lines: [pepsiLine] },
    };
    const api = stubCounterApi({
      'GET /api/pos/drafts': () => json({ items: [held] }),
      'POST /api/pos/drafts/dr9/resume': () => json({ ...held, status: 'RESUMED' }),
      'POST /api/pos/orders': () => json(createdOrder(), 201),
    });
    const user = await openCounter(WITH_OVERRIDE);
    await user.click(screen.getByTestId('hold-orders-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Hold orders' });
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    await waitFor(() => expect(cartLines()).toHaveLength(1));
    expect(within(cartLines()[0]!).getByTestId('line-problem')).toHaveTextContent(ENTRY_PROBLEM_TEXT.OUTSIDE_TIME);
    expect(screen.getByTestId('cart-notice')).toHaveTextContent('abhi in ka waqt nahi');
    expect(sendButton()).toBeDisabled();
    await user.click(within(cartLines()[0]!).getByRole('button', { name: 'Time se bahar bechein' }));
    expect(cartLines()[0]).not.toHaveAttribute('data-problem');
    expect(within(cartLines()[0]!).getByTestId('outside-time-mark')).toBeInTheDocument();
    await user.click(sendButton());
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1));
    expect((api.calls('POST', '/api/pos/orders')[0]!.body as { lines: Record<string, unknown>[] }).lines[0]).toMatchObject({ sell_outside_time: true });
  });

  it('409 ITEM_OUTSIDE_TIME marks the named line, re-reads the menu and blocks Send; a cashier gets no override button', async () => {
    menuHolder.menu = POS2_MENU; // the Counter's menu has no timing yet: the server's clock decides
    const api = stubCounterApi({
      'POST /api/pos/orders': () =>
        apiError(409, 'ITEM_OUTSIDE_TIME', 'Some lines are outside their selling time', {
          menu_version: '58', lines: [{ line_index: 1, menu_item_id: 'a3', timing: BREAKFAST }],
        }),
    });
    const user = await openCounter();
    await user.click(screen.getByTestId('tile-a2'));
    await user.click(screen.getByTestId('tile-a3'));
    const menuReads = api.calls('GET', '/api/pos/menu').length;
    await user.click(sendButton());
    await waitFor(() => expect(cartLines()[1]).toHaveAttribute('data-problem', 'true'));
    expect(within(cartLines()[1]!).getByTestId('line-problem')).toHaveTextContent(ENTRY_PROBLEM_TEXT.OUTSIDE_TIME);
    expect(cartLines()[0]).not.toHaveAttribute('data-problem');
    expect(within(cartLines()[1]!).queryByRole('button', { name: 'Time se bahar bechein' })).not.toBeInTheDocument();
    expect(await screen.findByText('Time se bahar')).toBeInTheDocument();
    expect(screen.getByText(/Laal line hatayein/)).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu').length).toBeGreaterThan(menuReads));
    await user.click(within(cart()).getByRole('button', { name: 'Remove 7up' }));
    expect(sendButton()).toBeEnabled();
  });
});

// --- Setup ----------------------------------------------------------------------------------------------------
describe('Mahir 3.4: setup timing (D-4)', () => {
  const CAT_BREAKFAST: CategoryRow = { ...CAT_PIZZA, timing: BREAKFAST };
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('the category list shows a clock badge; a new category is sent with its days and times (midnight hint shown)', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/categories': () => posJson([CAT_BREAKFAST, CAT_DEALS, CAT_DRINKS]),
      'POST /api/pos/menu/categories': ({ body }) => posJson({ ...CAT_DRINKS, id: 'c9', ...(body as object), active_item_count: 0 }, { status: 201, menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('item-row-a1');
    expect(within(screen.getByTestId('category-c1')).getByTestId('timing-badge')).toHaveTextContent('07:00–11:30');
    expect(within(screen.getByTestId('category-c3')).queryByTestId('timing-badge')).not.toBeInTheDocument();

    await user.click(within(screen.getByRole('complementary', { name: 'Categories' })).getByRole('button', { name: 'Add' }));
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    await user.type(within(dialog).getByLabelText(/^Name\*?$/), 'Late night');
    const toggle = within(dialog).getByRole('switch', { name: 'Timing' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveTextContent('Hamesha');
    await user.click(toggle);
    // Without times the save is stopped with a plain message.
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Se aur Tak ka waqt likhein');
    expect(api.calls('POST', '/api/pos/menu/categories')).toHaveLength(0);

    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Sun']) await user.click(within(dialog).getByRole('button', { name: day }));
    expect(within(dialog).getByRole('button', { name: 'Fri' })).toHaveAttribute('aria-pressed', 'true');
    await user.type(within(dialog).getByLabelText('Se'), '22:00');
    await user.type(within(dialog).getByLabelText('Tak'), '02:00');
    expect(within(dialog).getByTestId('timing-hint')).toHaveTextContent('raat 12 baje ke baad');
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await screen.findByTestId('category-c9');
    expect(api.calls('POST', '/api/pos/menu/categories')[0]!.body).toEqual({
      name: 'Late night', name_ur: null, sort_order: 0, timing: { days: [5, 6], from: '22:00', to: '02:00' },
    });
  });

  it('editing a category with a timing and switching it to "Hamesha" sends timing: null', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/categories': () => posJson([CAT_BREAKFAST, CAT_DEALS, CAT_DRINKS]),
      'PATCH /api/pos/menu/categories/c1': ({ body }) => posJson({ ...CAT_BREAKFAST, ...(body as object) }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('item-row-a1');
    await user.click(screen.getByRole('button', { name: 'Edit Pizza' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Pizza' });
    expect(within(dialog).getByLabelText('Se')).toHaveValue('07:00');
    await user.click(within(dialog).getByRole('switch', { name: 'Timing' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/categories/c1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/menu/categories/c1')[0]!.body).toEqual({ timing: null });
    await waitFor(() => expect(within(screen.getByTestId('category-c1')).queryByTestId('timing-badge')).not.toBeInTheDocument());
  });

  const ui = (
    <Routes>
      <Route path="/pos-setup/menu/new" element={<PosItemFormPage />} />
      <Route path="/pos-setup/menu/:id" element={<PosItemFormPage />} />
      <Route path="/pos-setup/deals/new" element={<PosItemFormPage />} />
      <Route path="/pos-setup/deals/:id" element={<PosItemFormPage />} />
    </Routes>
  );

  it('a new item is sent with its timing; the category timing shows as inherited while the item has none', async () => {
    const created: MenuItem = { ...PIZZA, id: 'a9', name: 'Halwa Puri', timing: { days: [6, 7], from: '07:00', to: '11:30' } };
    const api = stubPosApi({
      'GET /api/pos/menu/categories': () => posJson([CAT_BREAKFAST, CAT_DEALS, CAT_DRINKS]),
      'POST /api/pos/menu/items': () => posJson(created, { status: 201, menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(ui, { route: '/pos-setup/menu/new', permissions: ALL_POS });
    await user.type(screen.getByLabelText(/^Name\*?$/), 'Halwa Puri');
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Department/ })).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
    await user.selectOptions(screen.getByRole('combobox', { name: /Department/ }), 'd1');
    await user.type(screen.getByLabelText(/^Price\*?$/), '350');
    const timing = screen.getByRole('region', { name: 'Timing' });
    expect(within(timing).getByTestId('timing-inherited')).toHaveTextContent('Category ka waqt lagta hai: 07:00–11:30');
    await user.click(within(timing).getByRole('switch', { name: 'Timing' }));
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) await user.click(within(timing).getByRole('button', { name: day }));
    await user.type(within(timing).getByLabelText('Se'), '07:00');
    await user.type(within(timing).getByLabelText('Tak'), '11:30');
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    await screen.findByRole('heading', { name: 'Halwa Puri' });
    const body = api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateItem;
    expect(body.timing).toEqual({ days: [6, 7], from: '07:00', to: '11:30' });
  });

  it('the edit page saves the timing on its own ("Sab din" picks every day)', async () => {
    const api = stubPosApi({
      'PATCH /api/pos/menu/items/a1': ({ body }) => posJson({ ...PIZZA, ...(body as object) }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(ui, { route: '/pos-setup/menu/a1', permissions: ALL_POS });
    const timing = await screen.findByRole('region', { name: 'Timing' });
    const save = within(timing).getByRole('button', { name: 'Save timing' });
    expect(save).toBeDisabled();
    await user.click(within(timing).getByRole('switch', { name: 'Timing' }));
    await user.click(within(timing).getByRole('button', { name: 'Sun' }));
    expect(within(timing).getByRole('button', { name: 'Sun' })).toHaveAttribute('aria-pressed', 'false');
    await user.click(within(timing).getByRole('button', { name: 'Sab din' }));
    await user.type(within(timing).getByLabelText('Se'), '12:00');
    await user.type(within(timing).getByLabelText('Tak'), '12:00');
    expect(within(timing).getByTestId('timing-hint')).toHaveTextContent('poora din');
    await user.click(save);
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/items/a1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/menu/items/a1')[0]!.body).toEqual({ timing: { days: [1, 2, 3, 4, 5, 6, 7], from: '12:00', to: '12:00' } });
    expect(await screen.findByText('Timing saved')).toBeInTheDocument();
  });

  it('with menu.view only the timing is shown but cannot change', async () => {
    stubPosApi({ 'GET /api/pos/menu/items/a1': () => posJson({ ...PIZZA, timing: BREAKFAST }) });
    renderWithAuth(ui, { route: '/pos-setup/menu/a1', permissions: ['menu.view'] });
    const timing = await screen.findByRole('region', { name: 'Timing' });
    expect(within(timing).getByRole('switch', { name: 'Timing' })).toBeDisabled();
    expect(within(timing).getByLabelText('Se')).toHaveValue('07:00');
    expect(within(timing).queryByRole('button', { name: 'Save timing' })).not.toBeInTheDocument();
  });

  it('the deal wizard asks the timing with the details, shows it in the check step and sends it in the one POST', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/prices': () => posJson([PRICE_MEDIUM]),
      'POST /api/pos/menu/items': () => posJson({ ...DEAL, timing: LATE_FRI }, { status: 201, menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(ui, { route: '/pos-setup/deals/new', permissions: ALL_POS });
    await user.type(await screen.findByLabelText(/^Name\*?$/), 'Night deal');
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c2');
    const timing = screen.getByRole('region', { name: 'Timing' });
    await user.click(within(timing).getByRole('switch', { name: 'Timing' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(within(timing).getByRole('alert')).toHaveTextContent('Se aur Tak');
    for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Sat', 'Sun']) await user.click(within(timing).getByRole('button', { name: day }));
    await user.type(within(timing).getByLabelText('Se'), '22:00');
    await user.type(within(timing).getByLabelText('Tak'), '02:00');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    const fixed = await screen.findByTestId('deal-part-0');
    await user.type(within(fixed).getByLabelText(/^Label\*?$/), 'Medium pizza');
    await user.type(within(fixed).getByRole('searchbox'), 'medium');
    await user.click(await within(fixed).findByRole('button', { name: /Chicken Tikka Pizza — Medium/ }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(screen.getByLabelText(/^Deal price \(Rs\)/), '1000');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByTestId('deal-summary-timing')).toHaveTextContent('Fri · 22:00–02:00');
    await user.click(screen.getByRole('button', { name: 'Save deal' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(1));
    expect((api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateDeal).timing).toEqual(LATE_FRI);
  });
});
