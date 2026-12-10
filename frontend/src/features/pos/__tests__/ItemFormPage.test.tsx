import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { dispatchLiveData, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { PosItemFormPage } from '../setup/ItemFormPage';
import type { CreateDeal, CreateItem, MenuItem } from '../types';
import { ALL_POS, DEAL, PIZZA, PRICE_7UP, PRICE_LARGE, PRICE_MEDIUM, PRICE_PEPSI, T1 } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

const ui = (
  <Routes>
    <Route path="/pos-setup/menu/new" element={<PosItemFormPage />} />
    <Route path="/pos-setup/menu/:id" element={<PosItemFormPage />} />
    <Route path="/pos-setup/deals/new" element={<PosItemFormPage />} />
    <Route path="/pos-setup/deals/:id" element={<PosItemFormPage />} />
  </Routes>
);

const open = (route: string, permissions = ALL_POS) => renderWithAuth(ui, { route, permissions });
const field = (label: RegExp | string, container: HTMLElement = document.body) => within(container).getByLabelText(label);

describe('Item form (contract 8.2)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('create an item', () => {
    it('department is required: no request is sent without it', async () => {
      const api = stubPosApi();
      const user = userEvent.setup();
      open('/pos-setup/menu/new');
      await user.type(field(/^Name\*?$/), 'Zinger Burger');
      await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getAllByRole('option').length).toBeGreaterThan(1));
      await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
      await user.type(field(/^Price\*?$/), '650');
      await user.click(screen.getByRole('button', { name: 'Add item' }));
      expect(await screen.findByText('Choose a department — it decides which kitchen gets the slip.')).toBeInTheDocument();
      expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(0);
    });

    it('offers only active departments; Urdu inputs are right to left', async () => {
      stubPosApi();
      open('/pos-setup/menu/new');
      const department = await screen.findByRole('combobox', { name: /Department/ });
      await waitFor(() => expect(within(department).getAllByRole('option').map(option => option.textContent)).toContain('Pizza'));
      expect(within(department).queryByRole('option', { name: 'Tandoor' })).not.toBeInTheDocument();
      const urdu = field('Name (Urdu)');
      expect(urdu).toHaveAttribute('dir', 'rtl');
      expect(urdu).toHaveAttribute('lang', 'ur');
    });

    it('single price sends `price`; then the edit page shows the answer without reading it again', async () => {
      const created: MenuItem = { ...PIZZA, id: 'a9', name: 'Zinger Burger', sizes: [{ ...PIZZA.sizes[0]!, id: 'b9', name: 'Regular', price: '650.00', used_in_deals: 0 }] };
      const api = stubPosApi({ 'POST /api/pos/menu/items': () => posJson(created, { status: 201, menuVersion: '59' }) });
      const user = userEvent.setup();
      open('/pos-setup/menu/new');
      await user.type(field(/^Name\*?$/), ' Zinger Burger ');
      await user.type(field('Name (Urdu)'), 'زنگر');
      await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Department/ })).getAllByRole('option').length).toBeGreaterThan(1));
      await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
      await user.selectOptions(screen.getByRole('combobox', { name: /Department/ }), 'd1');
      await user.type(field(/^Price\*?$/), '650');
      await user.click(await screen.findByRole('button', { name: 'Extras', pressed: false }));
      const scrolled = vi.spyOn(window, 'scrollTo');
      await user.click(screen.getByRole('button', { name: 'Add item' }));
      await screen.findByRole('heading', { name: 'Zinger Burger' });
      // The edit page starts at its top, not where the create form was scrolled to.
      await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 0 }));
      scrolled.mockRestore();
      const body = api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateItem;
      expect(body).toEqual({
        kind: 'ITEM', code: null, name: 'Zinger Burger', name_ur: 'زنگر', category_id: 'c1', sort_order: 0,
        department_id: 'd1', price: '650.00', addon_group_ids: ['f1'],
      });
      expect(api.calls('GET', '/api/pos/menu/items/a9')).toHaveLength(0);
    });

    it('sizes mode sends `sizes` (names unique, each with a price ≥ 0 and 2 decimals at most)', async () => {
      const api = stubPosApi({ 'POST /api/pos/menu/items': () => posJson({ ...PIZZA, id: 'a9' }, { status: 201 }) });
      const user = userEvent.setup();
      open('/pos-setup/menu/new');
      await user.type(field(/^Name\*?$/), 'Chicken Tikka Pizza');
      await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Department/ })).getAllByRole('option').length).toBeGreaterThan(1));
      await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
      await user.selectOptions(screen.getByRole('combobox', { name: /Department/ }), 'd1');
      await user.click(screen.getByLabelText('Single price (one size “Regular”)'));
      await user.type(field(/^Size 1 price/), '1200.555');
      await user.type(field(/^Size 2 price/), '-1');
      await user.click(screen.getByRole('button', { name: 'Add item' }));
      expect(await screen.findByText('A price has at most 2 decimals (paisa).')).toBeInTheDocument();
      expect(screen.getByText('A price cannot be below 0.')).toBeInTheDocument();
      expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(0);

      await user.clear(field(/^Size 1 price/));
      await user.type(field(/^Size 1 price/), '1200');
      await user.clear(field(/^Size 2 price/));
      await user.type(field(/^Size 2 price/), '1650.5');
      await user.click(screen.getByRole('button', { name: 'Add item' }));
      await waitFor(() => expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(1));
      const body = api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateItem;
      expect(body.price).toBeUndefined();
      expect(body.sizes).toEqual([
        { name: 'Medium', name_ur: null, price: '1200.00', sort_order: 0 },
        { name: 'Large', name_ur: null, price: '1650.50', sort_order: 1 },
      ]);
    });

    it('a duplicate name marks the field and offers the existing item', async () => {
      stubPosApi({ 'POST /api/pos/menu/items': () => posError(409, 'DUPLICATE_MENU_ITEM_NAME', { existing_id: 'a1' }) });
      const user = userEvent.setup();
      open('/pos-setup/menu/new');
      await user.type(field(/^Name\*?$/), 'chicken tikka pizza');
      await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Department/ })).getAllByRole('option').length).toBeGreaterThan(1));
      await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
      await user.selectOptions(screen.getByRole('combobox', { name: /Department/ }), 'd1');
      await user.type(field(/^Price\*?$/), '1200');
      await user.click(screen.getByRole('button', { name: 'Add item' }));
      expect(await screen.findByText(/A menu item or deal with this name already exists/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open the existing one' })).toHaveAttribute('href', '/pos-setup/menu/a1');
    });

    it('creating needs the price permission too (12 O-3)', () => {
      stubPosApi();
      open('/pos-setup/menu/new', ['menu.view', 'menu.manage']);
      expect(screen.getByText("You can't add menu items")).toBeInTheDocument();
    });
  });

  describe('edit an item', () => {
    it('without menu.price there are no price inputs (read-only prices)', async () => {
      stubPosApi();
      open('/pos-setup/menu/a1', ['menu.view', 'menu.manage']);
      const row = await screen.findByTestId('size-row-b1');
      expect(within(row).queryByLabelText('Medium size price')).not.toBeInTheDocument();
      expect(screen.getByTestId('size-price-b1')).toHaveTextContent('1,200');
      expect(screen.queryByRole('button', { name: 'Add size' })).not.toBeInTheDocument();
      expect(screen.getByText('Prices are read-only: changing them needs the price permission.')).toBeInTheDocument();
    });

    it('menu.view only: everything is read-only', async () => {
      stubPosApi();
      open('/pos-setup/menu/a1', ['menu.view']);
      await screen.findByTestId('size-row-b1');
      expect(field(/^Name\*?$/)).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Save details' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Switch off' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Extras', pressed: true })).toBeDisabled();
    });

    it('the last active size cannot be switched off', async () => {
      const single: MenuItem = { ...PIZZA, sizes: [PIZZA.sizes[0]!, { ...PIZZA.sizes[1]!, active: false }] };
      const api = stubPosApi({ 'GET /api/pos/menu/items/a1': () => posJson(single) });
      open('/pos-setup/menu/a1');
      await screen.findByTestId('size-row-b1');
      expect(screen.getByRole('button', { name: 'Switch off Medium size' })).toBeDisabled();
      expect(screen.getByText('The last active size cannot be switched off — switch off the item instead.')).toBeInTheDocument();
      expect(api.calls('PATCH', '/api/pos/menu/items/a1/sizes/b1')).toHaveLength(0);
    });

    it('size rows keep the same columns when one row has the "In 1 deal" badge', async () => {
      stubPosApi();
      open('/pos-setup/menu/a1');
      await screen.findByTestId('size-row-b1');
      expect(screen.getByTestId('size-row-b1')).toHaveTextContent('In 1 deal');
      expect(screen.getByTestId('size-row-b2')).not.toHaveTextContent('In 1 deal');
      // Each row is its own grid: the columns must be fixed (no "auto" sized by the badges).
      const columns = (id: string) => [...screen.getByTestId(`size-grid-${id}`).classList].filter(name => name.startsWith('md:grid-cols-'));
      expect(columns('b1')).toEqual(columns('b2'));
      expect(columns('b1').join(' ')).not.toContain('auto');
    });

    it('switching off a size used in deals warns first', async () => {
      const api = stubPosApi({
        'PATCH /api/pos/menu/items/a1/sizes/b1': () =>
          posJson({ ...PIZZA, sizes: [{ ...PIZZA.sizes[0]!, active: false, used_in_deals: 0 }, PIZZA.sizes[1]!] }, { menuVersion: '59' }),
      });
      const user = userEvent.setup();
      open('/pos-setup/menu/a1');
      await screen.findByTestId('size-row-b1');
      await user.click(screen.getByRole('button', { name: 'Switch off Medium size' }));
      const dialog = screen.getByRole('dialog', { name: 'Switch off Medium?' });
      expect(dialog).toHaveTextContent('This size is an option in 1 deal.');
      expect(api.calls('PATCH', '/api/pos/menu/items/a1/sizes/b1')).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: 'Switch off' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Switch on Medium size' })).toBeInTheDocument());
      expect(api.calls('PATCH', '/api/pos/menu/items/a1/sizes/b1')[0]!.body).toEqual({ active: false });
    });

    it('a size price saves with PUT /prices and expected_price; 409 PRICE_CHANGED shows the price now', async () => {
      let conflict = true;
      const api = stubPosApi({
        'PUT /api/pos/menu/prices': () =>
          conflict
            ? posError(409, 'PRICE_CHANGED', { targets: [{ target: 'SIZE', id: 'b2', current_price: '1680.00' }] })
            : posJson({ menu_version: '60', changed: [{ target: 'SIZE', id: 'b2', old_price: '1680.00', new_price: '1700.00' }], unchanged: [], rows: [] }),
      });
      const user = userEvent.setup();
      open('/pos-setup/menu/a1');
      const price = await screen.findByLabelText('Large size price');
      await user.clear(price);
      await user.type(price, '1700');
      await user.click(screen.getByRole('button', { name: 'Save Large size' }));
      expect(await screen.findByText(/Someone else changed this price while you were editing/)).toBeInTheDocument();
      expect(screen.getByLabelText('Large size price')).toHaveValue('1680.00');
      expect(api.calls('PUT', '/api/pos/menu/prices')[0]!.body).toEqual({
        changes: [{ target: 'SIZE', id: 'b2', price: '1700.00', expected_price: '1650.00' }],
      });

      conflict = false;
      await user.clear(screen.getByLabelText('Large size price'));
      await user.type(screen.getByLabelText('Large size price'), '1700');
      await user.click(screen.getByRole('button', { name: 'Save Large size' }));
      await waitFor(() => expect(screen.getByLabelText('Large size price')).toHaveValue('1700.00'));
      expect(api.calls('PUT', '/api/pos/menu/prices')[1]!.body).toEqual({
        changes: [{ target: 'SIZE', id: 'b2', price: '1700.00', expected_price: '1680.00' }],
      });
      expect(api.calls('GET', '/api/pos/menu/items/a1')).toHaveLength(1);
    });

    it('add-on groups are saved with PUT …/addon-groups when a chip is tapped', async () => {
      const api = stubPosApi({
        'PUT /api/pos/menu/items/a1/addon-groups': () =>
          posJson({ ...PIZZA, addon_groups: [...PIZZA.addon_groups, { addon_group_id: 'f3', name: 'Sauces', name_ur: null, sort_order: 1, group_active: true }] }),
      });
      const user = userEvent.setup();
      open('/pos-setup/menu/a1');
      await user.click(await screen.findByRole('button', { name: 'Sauces', pressed: false }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Sauces', pressed: true })).toBeInTheDocument());
      expect(api.calls('PUT', '/api/pos/menu/items/a1/addon-groups')[0]!.body).toEqual({ addon_group_ids: ['f1', 'f3'] });
    });

    it('a newer MENU event with the form open shows "Changed by someone else"; Reload reads the one record', async () => {
      const api = stubPosApi();
      const user = userEvent.setup();
      open('/pos-setup/menu/a1');
      await screen.findByTestId('size-row-b1');
      vi.useFakeTimers({ shouldAdvanceTime: true });
      act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version: '58', op: 'UPSERT', fields: {} }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
      });
      expect(screen.queryByText(/Changed by someone else/)).not.toBeInTheDocument();
      act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version: '59', op: 'UPSERT', fields: {} }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
      });
      expect(screen.getByText(/Changed by someone else/)).toBeInTheDocument();
      expect(api.calls('GET', '/api/pos/menu/items/a1')).toHaveLength(1);
      vi.useRealTimers();
      await user.click(screen.getByRole('button', { name: 'Reload' }));
      await waitFor(() => expect(screen.queryByText(/Changed by someone else/)).not.toBeInTheDocument());
      expect(api.calls('GET', '/api/pos/menu/items/a1')).toHaveLength(2);
    });

    it('details save sends only the changed fields; department cannot be emptied', async () => {
      const api = stubPosApi({
        'PATCH /api/pos/menu/items/a1': ({ body }) => posJson({ ...PIZZA, ...(body as object), updated_at: T1 }, { menuVersion: '59' }),
      });
      const user = userEvent.setup();
      open('/pos-setup/menu/a1');
      await screen.findByTestId('size-row-b1');
      const code = field(/^Code/);
      await user.clear(code);
      await user.type(code, 'PZ-02');
      await user.click(screen.getByRole('button', { name: 'Save details' }));
      await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/items/a1')).toHaveLength(1));
      expect(api.calls('PATCH', '/api/pos/menu/items/a1')[0]!.body).toEqual({ code: 'PZ-02' });
      const department = screen.getByRole('combobox', { name: /Department/ });
      expect(within(department).getByRole('option', { name: 'Choose a department' })).toBeDisabled();
    });
  });

  describe('deals', () => {
    async function pick(part: HTMLElement, search: string, option: RegExp) {
      const user = userEvent.setup();
      await user.type(within(part).getByRole('searchbox'), search);
      await user.click(await within(part).findByRole('button', { name: option }));
    }

    it('FIXED takes exactly one option, CHOICE needs two; the POST has a price, parts and no department', async () => {
      const api = stubPosApi({
        'GET /api/pos/menu/prices': ({ url }) => {
          expect(url.searchParams.get('item_kind')).toBe('ITEM');
          expect(url.searchParams.get('active')).toBe('true');
          expect(url.searchParams.get('limit')).toBe('20');
          return posJson([PRICE_MEDIUM, PRICE_LARGE, PRICE_PEPSI, PRICE_7UP].filter(row =>
            `${row.parent_name} ${row.name}`.toLowerCase().includes(url.searchParams.get('search')!.toLowerCase())));
        },
        'POST /api/pos/menu/items': () => posJson(DEAL, { status: 201, menuVersion: '59' }),
      });
      const user = userEvent.setup();
      open('/pos-setup/deals/new');
      expect(screen.queryByRole('combobox', { name: /Department/ })).not.toBeInTheDocument();
      await user.type(field(/^Name\*?$/), 'Deal 1');
      await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getAllByRole('option').length).toBeGreaterThan(1));
      await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c2');
      await user.type(screen.getByRole('textbox', { name: /^Deal price/ }), '1500');

      const fixed = screen.getByTestId('deal-part-0');
      await user.type(within(fixed).getByLabelText(/^Label\*?$/), 'Medium pizza');
      await pick(fixed, 'tikka', /Chicken Tikka Pizza — Medium/);
      await pick(fixed, 'large', /Chicken Tikka Pizza — Large/);
      // FIXED holds one option: the second pick replaced the first.
      expect(within(fixed).queryByText('Chicken Tikka Pizza — Medium')).not.toBeInTheDocument();
      expect(within(fixed).getByText('Chicken Tikka Pizza — Large')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Add choice part' }));
      const choice = screen.getByTestId('deal-part-1');
      await user.type(within(choice).getByLabelText(/^Label\*?$/), 'Drink');
      await user.clear(within(choice).getByLabelText('Quantity'));
      await user.type(within(choice).getByLabelText('Quantity'), '2');
      await pick(choice, 'pepsi', /Pepsi — Regular/);
      await user.click(screen.getByRole('button', { name: 'Add deal' }));
      expect(await within(choice).findByText('A choice part needs at least two options.')).toBeInTheDocument();
      expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(0);

      await pick(choice, '7up', /7up — Regular/);
      await user.click(screen.getByRole('button', { name: 'Add deal' }));
      await screen.findByRole('heading', { name: 'Deal 1' });
      const body = api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateDeal;
      expect(body).toEqual({
        kind: 'DEAL', code: null, name: 'Deal 1', name_ur: null, category_id: 'c2', sort_order: 0, price: '1500.00',
        parts: [
          { label: 'Medium pizza', label_ur: null, quantity: 1, kind: 'FIXED', option_size_ids: ['b2'] },
          { label: 'Drink', label_ur: null, quantity: 2, kind: 'CHOICE', option_size_ids: ['b3', 'b4'] },
        ],
      });
      expect('department_id' in body).toBe(false);
    });

    it('saving parts is one PUT …/deal-parts keeping part ids; DEAL_PART_OPTIONS_INVALID marks the part', async () => {
      let refuse = true;
      const api = stubPosApi({
        'PUT /api/pos/menu/items/de1/deal-parts': () => (refuse ? posError(400, 'DEAL_PART_OPTIONS_INVALID', { parts: [1] }) : posJson(DEAL, { menuVersion: '59' })),
      });
      const user = userEvent.setup();
      open('/pos-setup/deals/de1');
      const choice = await screen.findByTestId('deal-part-1');
      expect(within(choice).getByLabelText(/^Kind/)).toBeDisabled();
      // Nothing changed yet: nothing to save. A space only is not a change either.
      const save = screen.getByRole('button', { name: 'Save parts' });
      expect(save).toBeDisabled();
      const label = within(screen.getByTestId('deal-part-0')).getByLabelText(/^Label\*?$/);
      await user.type(label, ' ');
      expect(save).toBeDisabled();
      await user.type(label, 's');
      expect(save).toBeEnabled();
      await user.click(save);
      expect(await screen.findByText(/A fixed part needs exactly one option and a choice part at least two/)).toBeInTheDocument();
      expect(screen.getByTestId('deal-part-1')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByTestId('deal-part-0')).not.toHaveAttribute('aria-invalid');
      expect(api.calls('PUT', '/api/pos/menu/items/de1/deal-parts')[0]!.body).toEqual({
        parts: [
          { id: 'e1', label: 'Medium pizza s', label_ur: null, quantity: 1, kind: 'FIXED', option_size_ids: ['b1'] },
          { id: 'e2', label: 'Drink', label_ur: null, quantity: 2, kind: 'CHOICE', option_size_ids: ['b3', 'b4'] },
        ],
      });
      refuse = false;
      await user.click(screen.getByRole('button', { name: 'Save parts' }));
      await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/items/de1/deal-parts')).toHaveLength(2));
      // Saved: the parts equal the answer again, so the button is disabled until the next change.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Save parts' })).toBeDisabled());
    });

    it('a deal shows its one price; options not on the POS are marked; a deal not sellable shows the reason', async () => {
      const deal: MenuItem = {
        ...DEAL,
        sellable: false,
        not_sellable_reason: 'DEAL_PART_UNAVAILABLE',
        deal_parts: DEAL.deal_parts!.map(part => ({ ...part, options: part.options.map(option => ({ ...option, offered: option.size_id !== 'b1' })) })),
      };
      stubPosApi({ 'GET /api/pos/menu/items/de1': () => posJson(deal) });
      open('/pos-setup/deals/de1', ['menu.view']);
      expect(await screen.findByTestId('deal-price')).toHaveTextContent('1,500');
      expect(within(screen.getByTestId('deal-part-0')).getByText('Not on POS')).toBeInTheDocument();
      expect(screen.getByText(/Not offered on the POS now: A part of this deal has no option that can be sold now/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save parts' })).not.toBeInTheDocument();
    });
  });
});
