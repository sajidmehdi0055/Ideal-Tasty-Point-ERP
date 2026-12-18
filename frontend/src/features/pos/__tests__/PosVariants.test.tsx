import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { PosItemFormPage } from '../setup/ItemFormPage';
import { moveCategory, PosMenuPage } from '../setup/MenuPages';
import { PosVariantsPage } from '../setup/PlacesPages';
import { SellPanel } from '../order/SellPanel';
import type { CategoryRow, CreateItem, MenuItem, VariantRow } from '../types';
import { ALL_POS, CAT_DEALS, CAT_DRINKS, CAT_PIZZA, PIZZA, SELLING_MENU, T0, T1 } from './fixtures';
import { fake, posError, posJson, stubPosApi } from './pos-fake-api';

/** Mahir 3.1 (docs/engineering/mahir-3.1-variants-categories-contract.md D-1 … D-7). */
const SMALL: VariantRow = {
  id: 'v1', name: 'Small', name_ur: 'چھوٹا', letter: 'S', sort_order: 0, active: true, items_using: 3, created_at: T0, updated_at: T0,
};
const LARGE: VariantRow = {
  id: 'v2', name: 'Large', name_ur: 'بڑا', letter: null, sort_order: 1, active: true, items_using: 0, created_at: T0, updated_at: T0,
};
const FAMILY: VariantRow = {
  id: 'v3', name: 'Family', name_ur: null, letter: 'F', sort_order: 2, active: false, items_using: 0, created_at: T0, updated_at: T0,
};

const variantRoutes = {
  'GET /api/pos/variants': () => posJson([SMALL, LARGE, FAMILY]),
};

describe('Variants page (D-1, D-2, D-4, D-5)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('lists Order · Name · Urdu · Letter · Items using · Status, with the never-deleted note', async () => {
    const api = stubPosApi(variantRoutes);
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    const small = await screen.findByTestId('place-row-v1');
    expect(within(small).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['0', 'Small', 'چھوٹا', 'S', '3 items', 'Active', 'EditSwitch off']);
    expect(within(small).getByText('چھوٹا')).toHaveAttribute('dir', 'rtl');
    expect(screen.getByTestId('place-row-v2')).toHaveTextContent('0 items');
    expect(screen.getByTestId('place-row-v3')).toHaveTextContent('Off');
    expect(screen.getByRole('columnheader', { name: 'Items using' })).toBeInTheDocument();
    expect(screen.getByText(/Variants are never deleted — switch one off instead/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New variant' })).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/variants')[0]!.url.searchParams.get('limit')).toBe('100');
  });

  it('loading, then empty state with "New variant"; an error offers Try again', async () => {
    let fail = true;
    stubPosApi({ 'GET /api/pos/variants': () => (fail ? posError(500, 'INTERNAL') : posJson([])) });
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    expect(screen.getByText('Loading variants…')).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load variants")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No variants yet — add Small, Medium, Large …')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New variant' })).toBeInTheDocument();
  });

  it('creates a variant with Urdu name and letter', async () => {
    const api = stubPosApi({
      ...variantRoutes,
      'POST /api/pos/variants': ({ body }) => posJson({ ...LARGE, id: 'v9', items_using: 0, ...(body as object) }, { status: 201, menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    await screen.findByTestId('place-row-v1');
    await user.click(screen.getByRole('button', { name: 'New variant' }));
    const dialog = screen.getByRole('dialog', { name: 'New variant' });
    await user.type(within(dialog).getByLabelText(/^Name\*?$/), 'Medium');
    await user.type(within(dialog).getByLabelText('Name (Urdu)'), 'درمیانہ');
    await user.type(within(dialog).getByLabelText(/^Letter/), 'M');
    await user.click(within(dialog).getByRole('button', { name: 'Add variant' }));
    expect(await screen.findByTestId('place-row-v9')).toHaveTextContent('Medium');
    expect(api.calls('POST', '/api/pos/variants')[0]!.body).toEqual({ name: 'Medium', name_ur: 'درمیانہ', letter: 'M', sort_order: 0 });
  });

  it('a bad letter is refused before sending; a letter used by another variant marks the Letter field', async () => {
    const api = stubPosApi({ ...variantRoutes, 'POST /api/pos/variants': () => posError(409, 'DUPLICATE_VARIANT_LETTER', { existing_id: 'v1' }) });
    const user = userEvent.setup();
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    await screen.findByTestId('place-row-v1');
    await user.click(screen.getByRole('button', { name: 'New variant' }));
    const dialog = screen.getByRole('dialog', { name: 'New variant' });
    await user.type(within(dialog).getByLabelText(/^Name\*?$/), 'Slice');
    const letter = within(dialog).getByLabelText(/^Letter/);
    await user.type(letter, 'S-1');
    await user.click(within(dialog).getByRole('button', { name: 'Add variant' }));
    expect(await within(dialog).findByText('Use 1 to 3 letters or digits, or leave it empty.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/variants')).toHaveLength(0);
    await user.clear(letter);
    await user.type(letter, 's');
    await user.click(within(dialog).getByRole('button', { name: 'Add variant' }));
    expect(await within(dialog).findByText(/Another variant already has this letter/)).toBeInTheDocument();
    expect(letter).toHaveAttribute('aria-invalid', 'true');
  });

  it('edit sends only the changed fields (clearing the letter sends null); switch off sends active false', async () => {
    const api = stubPosApi({
      ...variantRoutes,
      'PATCH /api/pos/variants/v1': ({ body }) => posJson({ ...SMALL, ...(body as object), updated_at: T1 }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    await screen.findByTestId('place-row-v1');
    await user.click(screen.getByRole('button', { name: 'Edit Small' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Small' });
    await user.clear(within(dialog).getByLabelText(/^Letter/));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/variants/v1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/variants/v1')[0]!.body).toEqual({ letter: null });

    await user.click(screen.getByRole('button', { name: 'Switch off Small' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/variants/v1')).toHaveLength(2));
    expect(api.calls('PATCH', '/api/pos/variants/v1')[1]!.body).toEqual({ active: false });
    await waitFor(() => expect(screen.getByTestId('place-row-v1')).toHaveTextContent('Off'));
    expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
  });

  it('menu.view only: read-only (no New, Edit, Switch or Link); without menu.view: no access', async () => {
    stubPosApi(variantRoutes);
    const first = renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ['menu.view'] });
    await screen.findByTestId('place-row-v1');
    expect(screen.queryByRole('button', { name: 'New variant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Small' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Switch off Small' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Link sizes by name' })).not.toBeInTheDocument();
    first.unmount();
    // pos.setup alone does not open the menu's variants (D-2).
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ['pos.setup'] });
    expect(screen.getByText("You don't have access to Variants")).toBeInTheDocument();
  });

  it('"Link sizes by name": counts first, confirms "names don\'t change", then links and reloads the list', async () => {
    const api = stubPosApi({
      ...variantRoutes,
      'GET /api/pos/variants/link-by-name': () => posJson({ count: 4 }, { menuVersion: null }),
      'POST /api/pos/variants/link-by-name': () => posJson({ count: 4 }, { menuVersion: '60' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    await screen.findByTestId('place-row-v1');
    await user.click(screen.getByRole('button', { name: 'Link sizes by name' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link sizes by name' });
    expect(dialog).toHaveTextContent("4 sizes will be linked to the variant with the same name. The names of the sizes don't change.");
    expect(api.calls('POST', '/api/pos/variants/link-by-name')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Link 4 sizes' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/variants/link-by-name')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/variants/link-by-name')[0]!.body).toEqual({});
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Link sizes by name' })).not.toBeInTheDocument());
    await waitFor(() => expect(api.calls('GET', '/api/pos/variants')).toHaveLength(2));
  });

  it('"Link sizes by name" with nothing to link says so and sends nothing; a failed count is shown', async () => {
    let count: Response | null = null;
    const api = stubPosApi({
      ...variantRoutes,
      'GET /api/pos/variants/link-by-name': () => count ?? posJson({ count: 0 }, { menuVersion: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosVariantsPage />, { route: '/pos-setup/variants', permissions: ALL_POS });
    await screen.findByTestId('place-row-v1');
    await user.click(screen.getByRole('button', { name: 'Link sizes by name' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link sizes by name' });
    expect(dialog).toHaveTextContent('Nothing to link.');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(api.calls('POST', '/api/pos/variants/link-by-name')).toHaveLength(0);

    count = posError(403, 'FORBIDDEN');
    await user.click(screen.getByRole('button', { name: 'Link sizes by name' }));
    expect(await screen.findByText(/Couldn't count the sizes to link/)).toBeInTheDocument();
  });
});

const itemUi = (
  <Routes>
    <Route path="/pos-setup/menu/new" element={<PosItemFormPage />} />
    <Route path="/pos-setup/menu/:id" element={<PosItemFormPage />} />
  </Routes>
);

describe('Item form: "Add size from variants" (D-3)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('new item: picking a variant adds a size with the copied names and sends its variant_id', async () => {
    const api = stubPosApi({ ...variantRoutes, 'POST /api/pos/menu/items': () => posJson({ ...PIZZA, id: 'a9' }, { status: 201 }) });
    const user = userEvent.setup();
    renderWithAuth(itemUi, { route: '/pos-setup/menu/new', permissions: ALL_POS });
    await user.type(screen.getByLabelText(/^Name\*?$/), 'Zinger');
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Department/ })).getAllByRole('option').length).toBeGreaterThan(1));
    await user.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'c1');
    await user.selectOptions(screen.getByRole('combobox', { name: /Department/ }), 'd1');
    await user.click(screen.getByLabelText('Single price (one size “Regular”)'));
    await user.click(screen.getByRole('button', { name: 'Add size from variants' }));
    const picker = await screen.findByRole('group', { name: 'Variants' });
    // Only active variants are asked for; "Large" is already a size of the form.
    expect(api.calls('GET', '/api/pos/variants')[0]!.url.searchParams.get('active')).toBe('true');
    expect(within(picker).getByRole('button', { name: 'Add size Large (already added)' })).toBeDisabled();
    await user.click(within(picker).getByRole('button', { name: 'Add size Small' }));
    expect(screen.queryByRole('group', { name: 'Variants' })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Size 3\*?$/)).toHaveValue('Small');
    expect(screen.getByLabelText('Size 3 (Urdu)')).toHaveValue('چھوٹا');
    await user.type(screen.getByLabelText(/^Size 1 price/), '500');
    await user.type(screen.getByLabelText(/^Size 2 price/), '900');
    await user.type(screen.getByLabelText(/^Size 3 price/), '350');
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/items')).toHaveLength(1));
    expect((api.calls('POST', '/api/pos/menu/items')[0]!.body as CreateItem).sizes).toEqual([
      { name: 'Medium', name_ur: null, price: '500.00', sort_order: 0 },
      { name: 'Large', name_ur: null, price: '900.00', sort_order: 1 },
      { name: 'Small', name_ur: 'چھوٹا', price: '350.00', sort_order: 2, variant_id: 'v1' },
    ]);
  });

  it('edit: a size from a variant is prefilled and POSTed with variant_id; an inactive variant error is shown', async () => {
    let refuse = true;
    const saved: MenuItem = {
      ...PIZZA,
      sizes: [...PIZZA.sizes, { id: 'b7', name: 'Small', name_ur: 'چھوٹا', price: '800.00', sort_order: 2, active: true, variant_id: 'v1', used_in_deals: 0 }],
    };
    const api = stubPosApi({
      ...variantRoutes,
      'POST /api/pos/menu/items/a1/sizes': () => (refuse ? posError(409, 'MENU_VARIANT_INACTIVE', { ids: ['v1'] }) : posJson(saved, { menuVersion: '59' })),
    });
    const user = userEvent.setup();
    renderWithAuth(itemUi, { route: '/pos-setup/menu/a1', permissions: ALL_POS });
    await screen.findByTestId('size-row-b1');
    await user.click(screen.getByRole('button', { name: 'Add size from variants' }));
    await user.click(within(await screen.findByRole('group', { name: 'Variants' })).getByRole('button', { name: 'Add size Small' }));
    const row = screen.getByRole('group', { name: 'New size' });
    expect(within(row).getByLabelText(/^New size\*?$/)).toHaveValue('Small');
    expect(within(row).getByLabelText('New size (Urdu)')).toHaveValue('چھوٹا');
    await user.type(within(row).getByLabelText(/^New size price/), '800');
    await user.click(within(row).getByRole('button', { name: 'Add size' }));
    expect(await within(row).findByText(/The chosen variant is switched off/)).toBeInTheDocument();
    refuse = false;
    await user.click(within(row).getByRole('button', { name: 'Add size' }));
    expect(await screen.findByTestId('size-row-b7')).toHaveTextContent('From variants');
    expect(api.calls('POST', '/api/pos/menu/items/a1/sizes')[1]!.body).toEqual({
      name: 'Small', name_ur: 'چھوٹا', price: '800.00', sort_order: 2, variant_id: 'v1',
    });
  });

  it('no active variants: the picker links to the Variants page', async () => {
    stubPosApi({ 'GET /api/pos/variants': () => posJson([]) });
    const user = userEvent.setup();
    renderWithAuth(itemUi, { route: '/pos-setup/menu/a1', permissions: ALL_POS });
    await screen.findByTestId('size-row-b1');
    await user.click(screen.getByRole('button', { name: 'Add size from variants' }));
    expect(await screen.findByRole('link', { name: 'Add them under Variants' })).toHaveAttribute('href', '/pos-setup/variants');
  });
});

describe('Categories: colour and order (D-6, D-7)', () => {
  beforeEach(() => {
    fake.version = '58';
    stubMatchMedia({ wide: true, hover: true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  const RED_PIZZA: CategoryRow = { ...CAT_PIZZA, color: 'red' };

  it('shows the colour mark with its name; the edit dialog sends the chosen colour only when it changed', async () => {
    const api = stubPosApi({
      'GET /api/pos/menu/categories': () => posJson([RED_PIZZA, CAT_DEALS, CAT_DRINKS]),
      'PATCH /api/pos/menu/categories/c1': ({ body }) => posJson({ ...RED_PIZZA, ...(body as object) }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    const pizza = await screen.findByTestId('category-c1');
    expect(within(pizza).getByTestId('category-color-mark')).toHaveAttribute('data-color', 'red');
    expect(within(pizza).getByText('Colour: Red')).toBeInTheDocument();
    expect(within(screen.getByTestId('category-c2')).queryByTestId('category-color-mark')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit Pizza' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Pizza' });
    expect(within(dialog).getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(dialog).getByRole('radio', { name: 'Teal' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/menu/categories/c1')).toHaveLength(1));
    expect(api.calls('PATCH', '/api/pos/menu/categories/c1')[0]!.body).toEqual({ color: 'teal' });
    await waitFor(() => expect(within(screen.getByTestId('category-c1')).getByTestId('category-color-mark')).toHaveAttribute('data-color', 'teal'));
  });

  it('a new category with a colour sends it; with None it sends no colour', async () => {
    const api = stubPosApi({
      'POST /api/pos/menu/categories': ({ body }) => posJson({ ...CAT_DRINKS, id: 'c9', ...(body as object), active_item_count: 0 }, { status: 201, menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('category-c1');
    await user.click(within(screen.getByRole('complementary', { name: 'Categories' })).getByRole('button', { name: 'Add' }));
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    expect(within(dialog).getByRole('radio', { name: 'None' })).toHaveAttribute('aria-checked', 'true');
    await user.type(within(dialog).getByLabelText(/^Name\*?$/), 'Rolls');
    await user.click(within(dialog).getByRole('radio', { name: 'Green' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/menu/categories')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/menu/categories')[0]!.body).toEqual({ name: 'Rolls', name_ur: null, sort_order: 0, color: 'green' });
  });

  it('Up / Down send one order request with the moved rows and show the new order', async () => {
    const api = stubPosApi({
      'PUT /api/pos/menu/categories/order': ({ body }) => {
        const sent = (body as { categories: { id: string; sort_order: number }[] }).categories;
        const all = [CAT_PIZZA, CAT_DEALS, CAT_DRINKS];
        return posJson({ rows: sent.map(row => ({ ...all.find(cat => cat.id === row.id)!, sort_order: row.sort_order })) }, { menuVersion: '59' });
      },
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('category-c1');
    expect(screen.getByRole('button', { name: 'Move Pizza up' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Drinks down' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Move Drinks up' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/categories/order')).toHaveLength(1));
    expect(api.calls('PUT', '/api/pos/menu/categories/order')[0]!.body).toEqual({
      categories: [
        { id: 'c3', sort_order: 1 },
        { id: 'c2', sort_order: 2 },
      ],
    });
    const panel = screen.getByRole('complementary', { name: 'Categories' });
    await waitFor(() =>
      expect(within(panel).getAllByTestId(/^category-c/).map(row => row.getAttribute('data-testid'))).toEqual(['category-c1', 'category-c3', 'category-c2']),
    );
  });

  it('drag and drop reorders; a refused order shows the error and keeps the list', async () => {
    const api = stubPosApi({ 'PUT /api/pos/menu/categories/order': () => posError(404, 'MENU_CATEGORY_NOT_FOUND', { ids: ['c1'] }) });
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    const pizza = await screen.findByTestId('category-c1');
    const drinks = screen.getByTestId('category-c3');
    expect(pizza).toHaveAttribute('draggable', 'true');
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(pizza, { dataTransfer });
    fireEvent.dragOver(drinks, { dataTransfer });
    fireEvent.drop(drinks, { dataTransfer });
    await waitFor(() => expect(api.calls('PUT', '/api/pos/menu/categories/order')).toHaveLength(1));
    expect(api.calls('PUT', '/api/pos/menu/categories/order')[0]!.body).toEqual({
      categories: [
        { id: 'c2', sort_order: 0 },
        { id: 'c3', sort_order: 1 },
        { id: 'c1', sort_order: 2 },
      ],
    });
    expect(await screen.findByText(/Couldn't change the order: This menu category no longer exists/)).toBeInTheDocument();
    const panel = screen.getByRole('complementary', { name: 'Categories' });
    expect(within(panel).getAllByTestId(/^category-c/).map(row => row.getAttribute('data-testid'))).toEqual(['category-c1', 'category-c2', 'category-c3']);
  });

  it('menu.view only: no drag, no Up / Down', async () => {
    stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ['menu.view'] });
    const pizza = await screen.findByTestId('category-c1');
    expect(pizza).toHaveAttribute('draggable', 'false');
    expect(screen.queryByRole('button', { name: 'Move Pizza down' })).not.toBeInTheDocument();
  });

  it('moveCategory renumbers 0, 1, 2 … and returns only the changed rows', () => {
    const rows = [{ ...CAT_PIZZA, sort_order: 0 }, { ...CAT_DEALS, sort_order: 0 }, { ...CAT_DRINKS, sort_order: 0 }];
    const result = moveCategory(rows, 0, 2);
    expect(result.rows.map(row => [row.id, row.sort_order])).toEqual([['c2', 0], ['c3', 1], ['c1', 2]]);
    expect(result.changes).toEqual([{ id: 'c3', sort_order: 1 }, { id: 'c1', sort_order: 2 }]);
  });
});

describe('Counter category tab colour mark (D-6)', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it('shows the colour mark (with its name) on a coloured category tab only; an unknown key shows nothing', () => {
    const menu = {
      ...SELLING_MENU,
      categories: [
        { ...SELLING_MENU.categories[0]!, color: 'blue' as const },
        { ...SELLING_MENU.categories[1]!, color: 'not-a-colour' as unknown as null },
      ],
    };
    renderWithAuth(<SellPanel menu={menu} onPick={() => undefined} />, { route: '/pos', permissions: ALL_POS });
    const nav = screen.getByRole('navigation', { name: 'Menu categories' });
    const tabs = within(nav).getAllByRole('button');
    expect(within(tabs[0]!).getByTestId('category-color-mark')).toHaveAttribute('data-color', 'blue');
    expect(within(tabs[0]!).getByText('Colour: Blue')).toHaveClass('sr-only');
    expect(within(tabs[1]!).queryByTestId('category-color-mark')).not.toBeInTheDocument();
  });
});
