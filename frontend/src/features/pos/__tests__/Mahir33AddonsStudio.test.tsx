import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError } from '../../catalog-settings/__tests__/fetch-routes';
import { addonRule, ruleText } from '../addon-rules';
import { ENTRY_PROBLEM_TEXT, entryProblem, indexMenu, snapshotPrices, type CartDealEntry, type CartItemEntry } from '../order/cart';
import { DealSheet, type DealChoice } from '../order/DealSheet';
import { draftLines } from '../order/drafts';
import { ItemSheet, type ItemChoice } from '../order/ItemSheet';
import { PosPage } from '../order/PosPage';
import { repeatNotice, repeatOrder } from '../order/repeat-order';
import { COUNTER_STORAGE_KEY } from '../order/send-store';
import { resetReadySound } from '../order/sound';
import { PosAddonsPage } from '../setup/AddonsPage';
import type { AddonGroupRow, DraftLine, MenuItemRow, PosDraft, SellingMenu } from '../types';
import { ALL_POS, EXTRAS, PEPSI_ROW, PIZZA_ROW, SAUCES } from './fixtures';
import { json, menuHolder, POS2_MENU, stubCounterApi } from './pos2-fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

/*
 * Mahir 3.3 (docs/engineering/mahir-3.3-addons-studio-contract.md 4, frontend): the Add-ons studio (rule text, rule
 * fields, item ticks, category tick, one Save, read-only with menu.view) and the Counter enforcing the group rules
 * (lazmi mark, Add disabled until met, no tick past max, deal parts, a held draft breaking a rule, 409 ADDON_RULE_BROKEN).
 */

type User = ReturnType<typeof userEvent.setup>;

// --- Studio --------------------------------------------------------------------------------------------------
const UP_TO_3: AddonGroupRow = { ...EXTRAS, min_select: 0, max_select: 3 };
const ONE_LAZMI: AddonGroupRow = {
  ...SAUCES, min_select: 1, max_select: 1, item_count: 0, item_ids: [],
  addons: [{ id: 'f6', name: 'Garlic mayo', name_ur: null, price: '80.00', sort_order: 0, active: true }],
};
const FREE: AddonGroupRow = { ...SAUCES, id: 'f7', name: 'Toppings', name_ur: null, addons: [] };
const SEVEN_UP_ROW: MenuItemRow = { ...PEPSI_ROW, id: 'a3', name: '7up', name_ur: null };

function stubStudio(routes: Parameters<typeof stubPosApi>[0] = {}) {
  return stubPosApi({
    'GET /api/pos/menu/addon-groups': () => posJson([UP_TO_3, ONE_LAZMI, FREE]),
    'GET /api/pos/menu/items': ({ url }) => {
      expect(url.searchParams.get('kind')).toBe('ITEM');
      expect(url.searchParams.get('active')).toBe('true');
      return posJson([PIZZA_ROW, PEPSI_ROW, SEVEN_UP_ROW]);
    },
    ...routes,
  });
}
const renderStudio = (permissions = ALL_POS) => renderWithAuth(<PosAddonsPage />, { route: '/pos-setup/addons', permissions });
const studio = () => screen.getByTestId('addon-studio');
const box = (name: string) => within(studio()).getByRole('checkbox', { name });

describe('Mahir 3.3: Add-ons studio (D-1, D-2)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => vi.unstubAllGlobals());

  it('rule text: "0 se 3 · ikhtiyari", "1 · lazmi", no limit "Marzi se, jitne chahein · ikhtiyari"', () => {
    expect(ruleText(addonRule({ min_select: 0, max_select: 3 }))).toBe('0 se 3 · ikhtiyari');
    expect(ruleText(addonRule({ min_select: 1, max_select: 1 }))).toBe('1 · lazmi');
    expect(ruleText(addonRule({}))).toBe('Marzi se, jitne chahein · ikhtiyari');
    expect(ruleText(addonRule({ min_select: 2, max_select: null }))).toBe('Kam se kam 2 · lazmi');
  });

  it('lists the groups with their rule; the first group opens in the studio with its rule and ticked items', async () => {
    stubStudio();
    renderStudio();
    const extras = await screen.findByTestId('addon-group-f1');
    expect(within(extras).getByTestId('addon-rule-text')).toHaveTextContent('0 se 3 · ikhtiyari');
    expect(within(screen.getByTestId('addon-group-f3')).getByTestId('addon-rule-text')).toHaveTextContent('1 · lazmi');
    expect(within(screen.getByTestId('addon-group-f7')).getByTestId('addon-rule-text')).toHaveTextContent('Marzi se, jitne chahein · ikhtiyari');
    expect(screen.getByRole('button', { name: 'Open Extras in the studio' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(studio()).getByLabelText('Kam se kam')).toHaveValue('0');
    expect(within(studio()).getByLabelText('Zyada se zyada')).toHaveValue('3');
    expect(within(studio()).getByLabelText('Lazmi chunna')).toHaveValue('no');
    expect(await within(studio()).findByRole('checkbox', { name: 'Chicken Tikka Pizza' })).toBeChecked();
    expect(box('Pepsi')).not.toBeChecked();
    expect(screen.getByTestId('studio-item-count')).toHaveTextContent('Kin items par (1 chune)');
    expect(within(studio()).getByText(/lazmi.*group ka add-on chune baghair item cart mein nahi jata/)).toBeInTheDocument();
    expect(within(studio()).getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('Lazmi Haan sets min 1; "Poori category" ticks every item of it; search narrows; one Save sends rule + items', async () => {
    const api = stubStudio({
      'PUT /api/pos/menu/addon-groups/f1/studio': ({ body }) => {
        const sent = body as { min_select: number; max_select: number | null; item_ids: string[] };
        return posJson({ ...UP_TO_3, ...sent, item_count: sent.item_ids.length }, { menuVersion: '59' });
      },
    });
    const user = userEvent.setup();
    renderStudio();
    await within(await screen.findByTestId('addon-studio')).findByRole('checkbox', { name: 'Pepsi' });
    await user.selectOptions(within(studio()).getByLabelText('Lazmi chunna'), 'yes');
    expect(within(studio()).getByLabelText('Kam se kam')).toHaveValue('1');
    // Max offers only values ≥ min; min only values ≤ max.
    const maxOptions = within(within(studio()).getByLabelText('Zyada se zyada')).getAllByRole('option').map(option => option.textContent);
    expect(maxOptions[0]).toBe('Koi had nahi');
    expect(maxOptions[1]).toBe('1');
    expect(within(within(studio()).getByLabelText('Kam se kam')).getAllByRole('option').map(option => option.textContent)).toEqual(['0', '1', '2', '3']);

    await user.click(within(studio()).getByRole('button', { name: 'Poori category: Drinks' }));
    expect(box('Pepsi')).toBeChecked();
    expect(box('7up')).toBeChecked();
    expect(screen.getByTestId('studio-item-count')).toHaveTextContent('(3 chune)');
    await user.type(within(studio()).getByLabelText('Search items'), '7u');
    expect(within(studio()).queryByRole('checkbox', { name: 'Pepsi' })).not.toBeInTheDocument();
    expect(box('7up')).toBeChecked();

    await user.click(within(studio()).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Extras saved')).toBeInTheDocument();
    expect(api.calls('PUT', '/api/pos/menu/addon-groups/f1/studio')[0]!.body).toEqual({ min_select: 1, max_select: 3, item_ids: ['a1', 'a2', 'a3'] });
    await waitFor(() => expect(within(screen.getByTestId('addon-group-f1')).getByTestId('addon-rule-text')).toHaveTextContent('1 se 3 · lazmi'));
  });

  it('a refused Save shows why (409 ADDON_GROUP_MIN_TOO_HIGH) and keeps the changes', async () => {
    stubStudio({
      'PUT /api/pos/menu/addon-groups/f1/studio': () =>
        posError(409, 'ADDON_GROUP_MIN_TOO_HIGH', { addon_group_id: 'f1', min_select: 2, active_addon_count: 1 }),
    });
    const user = userEvent.setup();
    renderStudio();
    await within(await screen.findByTestId('addon-studio')).findByRole('checkbox', { name: 'Pepsi' });
    await user.selectOptions(within(studio()).getByLabelText('Kam se kam'), '2');
    await user.click(within(studio()).getByRole('button', { name: 'Save' }));
    expect(await within(studio()).findByRole('alert')).toHaveTextContent('abhi 1');
    expect(within(studio()).getByLabelText('Kam se kam')).toHaveValue('2');
  });

  it('another group opens in the studio; the item list failing to load offers a retry', async () => {
    let fail = true;
    stubStudio({
      'GET /api/pos/menu/items': () => (fail ? posError(500, 'INTERNAL_ERROR') : posJson([PIZZA_ROW, PEPSI_ROW])),
    });
    const user = userEvent.setup();
    renderStudio();
    await user.click(await screen.findByRole('button', { name: 'Open Sauces in the studio' }));
    expect(within(studio()).getByRole('heading', { name: 'Sauces' })).toBeInTheDocument();
    expect(within(studio()).getByLabelText('Lazmi chunna')).toHaveValue('yes');
    expect(await within(studio()).findByText("Couldn't load the items")).toBeInTheDocument();
    fail = false;
    await user.click(within(studio()).getByRole('button', { name: /Try again|Retry/ }));
    expect(await within(studio()).findByRole('checkbox', { name: 'Pepsi' })).not.toBeChecked();
  });

  it('the group dialog edits the rule too (PATCH sends the rule only when it changed)', async () => {
    const api = stubStudio({
      'PATCH /api/pos/menu/addon-groups/f1': ({ body }) => posJson({ ...UP_TO_3, ...(body as object) }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderStudio();
    await user.click(await screen.findByRole('button', { name: 'Edit Extras' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Extras' });
    await user.selectOptions(within(dialog).getByLabelText('Zyada se zyada'), '');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls('PATCH', '/api/pos/menu/addon-groups/f1')[0]!.body).toEqual({ min_select: 0, max_select: null });
  });

  it('with menu.view only: the rule and ticks are shown but cannot change; no Save', async () => {
    stubStudio();
    renderStudio(['menu.view']);
    expect(await within(await screen.findByTestId('addon-studio')).findByRole('checkbox', { name: 'Chicken Tikka Pizza' })).toBeDisabled();
    expect(within(studio()).getByLabelText('Kam se kam')).toBeDisabled();
    expect(within(studio()).getByLabelText('Zyada se zyada')).toBeDisabled();
    expect(within(studio()).getByLabelText('Lazmi chunna')).toBeDisabled();
    expect(within(studio()).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(within(studio()).queryByRole('button', { name: /Poori category/ })).not.toBeInTheDocument();
  });

  it('without menu.view the page is not shown', async () => {
    stubStudio();
    renderStudio(['pos.setup']);
    expect(await screen.findByText("You don't have access to the add-ons studio")).toBeInTheDocument();
  });
});

const HELD_SNAPSHOT: PosDraft['snapshot'] = {
  v: 1, order_type: 'TAKEAWAY', customer_id: null, customer_name: null, customer_phone: null, delivery_address_id: null, delivery_address: null,
  delivery_area_id: null, pos_table_id: null, waiter_id: null, covers: null, order_reference: null, kitchen_remark: null, bill_remark: null,
  lines: [],
};

// --- Counter -------------------------------------------------------------------------------------------------
/** POS2_MENU with Extras (f1) "1 se 2 · lazmi" and three add-ons; the pizza and the deal's pizza part offer it. */
const RULED_MENU: SellingMenu = {
  ...POS2_MENU,
  menu_version: '61',
  addon_groups: [
    {
      id: 'f1', name: 'Extras', name_ur: null, min_select: 1, max_select: 2,
      addons: [
        { id: 'f2', name: 'Extra cheese', name_ur: null, price: '150.00' },
        { id: 'f4', name: 'Olives', name_ur: null, price: '80.00' },
        { id: 'f5', name: 'Jalapeno', name_ur: null, price: '60.00' },
      ],
    },
  ],
};
const ruled = indexMenu(RULED_MENU);

describe('Mahir 3.3: Counter item window (D-3)', () => {
  it('shows the rule and a Lazmi mark; Add waits for the minimum; no tick past the maximum', async () => {
    const onAdd = vi.fn<(choice: ItemChoice) => void>();
    const user = userEvent.setup();
    render(<ItemSheet item={ruled.items.get('a1')!} index={ruled} onAdd={onAdd} onClose={() => undefined} />);
    const group = screen.getByTestId('addon-group-f1');
    expect(within(group).getByTestId('addon-rule')).toHaveTextContent('1 se 2');
    expect(within(group).getByText('Lazmi')).toBeInTheDocument();
    expect(within(group).getByTestId('addon-rule-hint')).toHaveTextContent('1 aur chunein');
    await user.click(screen.getByRole('button', { name: 'Medium 1,200' }));
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Extra cheese + 150' }));
    expect(within(group).queryByTestId('addon-rule-hint')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Olives + 80' }));
    expect(screen.getByRole('button', { name: 'Jalapeno + 60' })).toBeDisabled();
    // A ticked one can always be unticked; then the third is free again.
    await user.click(screen.getByRole('button', { name: 'Olives + 80' }));
    expect(screen.getByRole('button', { name: 'Jalapeno + 60' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith({ sizeId: 'b1', addonIds: ['f2'], instruction: '', quantity: 1 });
  });

  it('a menu cached before 3.3 (no min / max) works as before: no Lazmi, Add without add-ons', async () => {
    const old = indexMenu(POS2_MENU);
    const user = userEvent.setup();
    render(<ItemSheet item={old.items.get('a1')!} index={old} onAdd={() => undefined} onClose={() => undefined} />);
    expect(screen.queryByText('Lazmi')).not.toBeInTheDocument();
    expect(screen.getByTestId('addon-rule')).toHaveTextContent('Marzi se, jitne chahein');
    await user.click(screen.getByRole('button', { name: 'Medium 1,200' }));
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
  });
});

describe('Mahir 3.3: Counter deal window — part add-ons (D-3)', () => {
  it('a part whose item has a lazmi group: Add waits until it is chosen; the choice is sent per part', async () => {
    const onAdd = vi.fn<(choice: DealChoice) => void>();
    const user = userEvent.setup();
    render(<DealSheet deal={ruled.items.get('de1')!} index={ruled} onAdd={onAdd} onClose={() => undefined} />);
    await user.click(screen.getByRole('button', { name: 'More: Drink: Pepsi' }));
    await user.click(screen.getByRole('button', { name: 'More: Drink: 7up' }));
    const group = screen.getByTestId('addon-group-e1-b1-f1');
    expect(within(group).getByText('Lazmi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Chicken Tikka Pizza Medium: Extra cheese + 150' }));
    await user.click(screen.getByRole('button', { name: 'Chicken Tikka Pizza Medium: Olives + 80' }));
    expect(screen.getByRole('button', { name: 'Chicken Tikka Pizza Medium: Jalapeno + 60' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd.mock.calls[0]![0].parts[0]).toMatchObject({ partId: 'e1', sizeId: 'b1', addonIds: ['f2', 'f4'] });
  });
});

describe('Mahir 3.3: the cart check (one helper for sheets, cart and drafts)', () => {
  const item = (addonIds: string[]): CartItemEntry => {
    const entry = { key: 'i', kind: 'ITEM' as const, itemId: 'a1', sizeId: 'b1', addonIds, instruction: '', quantity: 1 };
    return { ...entry, seen: snapshotPrices(entry, ruled) };
  };
  const deal = (addonIds: string[]): CartDealEntry => {
    const entry = {
      key: 'd', kind: 'DEAL' as const, itemId: 'de1', quantity: 1,
      parts: [
        { partId: 'e1', sizeId: 'b1', quantity: 1, addonIds, instruction: '' },
        { partId: 'e2', sizeId: 'b3', quantity: 2, addonIds: [], instruction: '' },
      ],
    };
    return { ...entry, seen: snapshotPrices(entry, ruled) };
  };

  it('under min or over max → ADDON_RULE; within → fine; a menu without rules never complains', () => {
    expect(entryProblem(item([]), ruled)).toBe('ADDON_RULE');
    expect(entryProblem(item(['f2', 'f4', 'f5']), ruled)).toBe('ADDON_RULE');
    expect(entryProblem(item(['f2']), ruled)).toBeNull();
    expect(entryProblem(deal([]), ruled)).toBe('ADDON_RULE');
    expect(entryProblem(deal(['f2', 'f4']), ruled)).toBeNull();
    expect(entryProblem(item([]), indexMenu(POS2_MENU))).toBeNull();
  });

  it('a held order breaking a rule today is kept (not left out), counted and named in the notice', () => {
    const pizza: DraftLine = {
      line_kind: 'ITEM', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: null, item_name: 'Chicken Tikka Pizza', size_name: 'Medium',
      quantity: 1, unit_price: '1200.00', addons: [], instruction: null,
    };
    const result = repeatOrder({ lines: draftLines({ snapshot: { ...HELD_SNAPSHOT, lines: [pizza] } }) }, ruled);
    expect(result.entries).toHaveLength(1);
    expect(result.ruleBroken).toBe(1);
    expect(repeatNotice(result, 'hold')).toBe('1 line: add-on ka qaida poora nahi — line par tap karke theek karein, phir bhejein.');
  });
});

describe('Mahir 3.3: the Counter with rules (held draft, 409 ADDON_RULE_BROKEN)', () => {
  const T = '2026-12-13T11:30:00.000Z';
  const PIZZA_PLAIN: DraftLine = {
    line_kind: 'ITEM', menu_item_id: 'a1', menu_item_size_id: 'b1', deal_part_id: null, item_name: 'Chicken Tikka Pizza', size_name: 'Medium',
    quantity: 1, unit_price: '1200.00', addons: [], instruction: null,
  };
  const HELD: PosDraft = {
    id: 'dr9', pos_counter_id: 'k1', counter_name: 'POS 1', status: 'OPEN', created_by_name: 'Sana Riaz', created_at: T, ended_by_name: null, ended_at: null,
    snapshot: { ...HELD_SNAPSHOT, lines: [PIZZA_PLAIN] },
  };
  const cart = () => screen.getByRole('complementary', { name: 'Cart' });
  const cartLines = () => within(cart()).queryAllByTestId(/^cart-line-/);
  const sendButton = () => screen.getByRole('button', { name: 'Quick Order' });

  async function openCounter(): Promise<User> {
    const user = userEvent.setup();
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    await screen.findByTestId('tile-a1');
    return user;
  }

  beforeEach(() => {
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

  it('a held order that now breaks a rule comes back marked; Send waits until the cashier fixes the line', async () => {
    menuHolder.menu = RULED_MENU;
    stubCounterApi({
      'GET /api/pos/drafts': () => json({ items: [HELD] }),
      'POST /api/pos/drafts/dr9/resume': () => json({ ...HELD, status: 'RESUMED' }),
    });
    const user = await openCounter();
    await user.click(screen.getByTestId('hold-orders-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Hold orders' });
    await user.click(await within(dialog).findByRole('button', { name: 'Wapas laayen' }));
    await waitFor(() => expect(cartLines()).toHaveLength(1));
    expect(within(cartLines()[0]!).getByTestId('line-problem')).toHaveTextContent(ENTRY_PROBLEM_TEXT.ADDON_RULE);
    expect(screen.getByTestId('cart-notice')).toHaveTextContent('add-on ka qaida poora nahi');
    expect(sendButton()).toBeDisabled();

    await user.click(within(cart()).getByRole('button', { name: 'Change Chicken Tikka Pizza' }));
    const sheet = screen.getByRole('dialog', { name: 'Chicken Tikka Pizza' });
    expect(within(sheet).getByRole('button', { name: 'Save line' })).toBeDisabled();
    await user.click(within(sheet).getByRole('button', { name: 'Extra cheese + 150' }));
    await user.click(within(sheet).getByRole('button', { name: 'Save line' }));
    expect(cartLines()[0]).not.toHaveAttribute('data-problem');
    expect(sendButton()).toBeEnabled();
  });

  it('409 ADDON_RULE_BROKEN marks the named line with a friendly message and blocks Send until it is changed', async () => {
    const api = stubCounterApi({
      'POST /api/pos/orders': () =>
        apiError(409, 'ADDON_RULE_BROKEN', 'Some lines do not follow their add-on group rules', {
          menu_version: '58', lines: [{ line_index: 1, addon_group_id: 'f1', min_select: 1, max_select: 2, chosen: 0 }],
        }),
    });
    const user = await openCounter();
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    await user.click(screen.getByTestId('tile-a2'));
    await user.click(screen.getByTestId('tile-a3'));
    await user.click(sendButton());
    await waitFor(() => expect(cartLines()[1]).toHaveAttribute('data-problem', 'true'));
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);
    expect(within(cartLines()[1]!).getByTestId('line-problem')).toHaveTextContent(ENTRY_PROBLEM_TEXT.ADDON_RULE);
    expect(cartLines()[0]).not.toHaveAttribute('data-problem');
    expect(await screen.findByText('Add-on ka qaida poora nahi')).toBeInTheDocument();
    expect(screen.getByText(/Laal line par tap karke add-on theek karein/)).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
  });
});
