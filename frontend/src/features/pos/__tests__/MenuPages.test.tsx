import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { PosDealsPage, PosMenuPage } from '../setup/MenuPages';
import { ALL_POS, CAT_DEALS, CAT_DRINKS, CAT_PIZZA, T1 } from './fixtures';
import { fake, posJson, stubPosApi } from './pos-fake-api';

describe('Menu and Deals lists (contract 8.2)', () => {
  beforeEach(() => {
    fake.version = '58';
    stubMatchMedia({ wide: true, hover: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('shows categories and items (kind=ITEM) with Urdu, sizes and prices, and the "Not on POS" reason', async () => {
    const api = stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    const pizza = await screen.findByTestId('item-row-a1');
    expect(pizza).toHaveTextContent('Chicken Tikka Pizza');
    expect(pizza).toHaveTextContent('PZ-01');
    expect(pizza).toHaveTextContent('2 sizes · 1,200 – 1,650');
    expect(pizza).toHaveTextContent('Active');
    const pepsi = screen.getByTestId('item-row-a2');
    expect(within(pepsi).getByText('پیپسی')).toHaveAttribute('dir', 'rtl');
    expect(pepsi).toHaveTextContent('Not on POS');
    expect(pepsi).toHaveTextContent('Its department is switched off');
    expect(screen.queryByTestId('item-row-de1')).not.toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/items')[0]!.url.searchParams.get('kind')).toBe('ITEM');
    const panel = screen.getByRole('complementary', { name: 'Categories' });
    expect(within(panel).getByText('پیزا')).toHaveAttribute('lang', 'ur');
    expect(api.calls('GET', '/api/pos/menu/categories')[0]!.url.searchParams.get('limit')).toBe('500');
  });

  it('a long Urdu category name truncates; Edit and Off stay in the row', async () => {
    const long = { ...CAT_PIZZA, name_ur: 'بہت لمبا اردو نام '.repeat(12).trim() };
    stubPosApi({ 'GET /api/pos/menu/categories': () => posJson([long, CAT_DEALS, CAT_DRINKS]) });
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    const row = await screen.findByTestId('category-c1');
    // jsdom has no layout: check the classes that keep the buttons in view and the name readable (the select button keeps
    // 140 px and takes the rest, the row wraps the buttons under it in a narrow panel, the Urdu truncates).
    const select = within(row).getByRole('button', { pressed: false, name: /Pizza/ });
    expect(select).toHaveClass('min-w-[140px]', 'flex-1');
    expect(row).toHaveClass('flex-wrap');
    expect(within(row).getByText(long.name_ur)).toHaveClass('truncate');
    expect(within(row).getByRole('button', { name: 'Edit Pizza' })).toBeEnabled();
    expect(within(row).getByRole('button', { name: 'Switch off Pizza' })).toBeEnabled();
  });

  it('category, department and search filters go to the server', async () => {
    const api = stubPosApi();
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('item-row-a1');
    await user.click(within(screen.getByTestId('category-c3')).getByRole('button', { name: /^Drinks/ }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/items').at(-1)!.url.searchParams.get('category_id')).toBe('c3'));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Department' }), 'd2');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/items').at(-1)!.url.searchParams.get('department_id')).toBe('d2'));
    await user.type(screen.getByRole('searchbox', { name: 'Search items' }), 'tikka');
    await waitFor(() => expect(api.calls('GET', '/api/pos/menu/items').at(-1)!.url.searchParams.get('search')).toBe('tikka'));
  });

  it('"New item" needs the price permission; read-only without menu.manage', async () => {
    stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ['menu.view', 'menu.manage'] });
    await screen.findByTestId('item-row-a1');
    expect(screen.getByRole('button', { name: 'New item' })).toBeDisabled();
    expect(screen.getByText('Needs the price permission')).toBeInTheDocument();
  });

  it('without menu.manage there is no New item and no category editing', async () => {
    stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ['menu.view'] });
    await screen.findByTestId('item-row-a1');
    expect(screen.queryByRole('button', { name: 'New item' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'New item' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Pizza' })).not.toBeInTheDocument();
  });

  it('switching off a category with items asks with the count; the panel row is replaced, nothing reloaded', async () => {
    const api = stubPosApi({
      'PATCH /api/pos/menu/categories/c3': () => posJson({ ...CAT_DRINKS, active: false, updated_at: T1 }, { menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('item-row-a1');
    await user.click(screen.getByRole('button', { name: 'Switch off Drinks' }));
    const dialog = screen.getByRole('dialog', { name: 'Switch off Drinks?' });
    expect(dialog).toHaveTextContent('2 items and deals in it (and deals that use them) will not be offered on the POS until you switch it on again.');
    await user.click(within(dialog).getByRole('button', { name: 'Switch off' }));
    await waitFor(() => expect(screen.getByTestId('category-c3')).toHaveTextContent('Off'));
    expect(api.calls('GET', '/api/pos/menu/categories')).toHaveLength(1);
    expect(api.calls('GET', '/api/pos/menu/items')).toHaveLength(1);
  });

  it('a new category is added with its Urdu name (empty Urdu → null)', async () => {
    const api = stubPosApi({
      'POST /api/pos/menu/categories': ({ body }) =>
        posJson({ ...CAT_DRINKS, id: 'c9', ...(body as object), active_item_count: 0 }, { status: 201, menuVersion: '59' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('item-row-a1');
    await user.click(within(screen.getByRole('complementary', { name: 'Categories' })).getByRole('button', { name: 'Add' }));
    const dialog = screen.getByRole('dialog', { name: 'New category' });
    const urdu = within(dialog).getByLabelText('Name (Urdu)');
    expect(urdu).toHaveAttribute('dir', 'rtl');
    expect(urdu).toHaveAttribute('lang', 'ur');
    expect(urdu).toHaveAttribute('placeholder', 'اردو نام (اختیاری)');
    await user.type(within(dialog).getByLabelText(/^Name\*?$/), 'Burgers');
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }));
    await screen.findByTestId('category-c9');
    expect(api.calls('POST', '/api/pos/menu/categories')[0]!.body).toEqual({ name: 'Burgers', name_ur: null, sort_order: 0 });
  });

  it('a newer MENU event reloads the visible lists once; its own version does nothing', async () => {
    const api = stubPosApi();
    renderWithAuth(<PosMenuPage />, { route: '/pos-setup/menu', permissions: ALL_POS });
    await screen.findByTestId('item-row-a1');
    vi.useFakeTimers();
    act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version: '58', op: 'UPSERT', fields: {} }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
    });
    expect(api.calls('GET', '/api/pos/menu/items')).toHaveLength(1);
    act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version: '59', op: 'UPSERT', fields: {} }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50);
    });
    expect(api.calls('GET', '/api/pos/menu/items')).toHaveLength(2);
    expect(api.calls('GET', '/api/pos/menu/categories')).toHaveLength(2);
  });

  it('Deals lists kind=DEAL with the one price', async () => {
    const api = stubPosApi();
    renderWithAuth(<PosDealsPage />, { route: '/pos-setup/deals', permissions: ALL_POS });
    const deal = await screen.findByTestId('item-row-de1');
    expect(deal).toHaveTextContent('Deal 1');
    expect(deal).toHaveTextContent('1,500');
    expect(screen.queryByTestId('item-row-a1')).not.toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/menu/items')[0]!.url.searchParams.get('kind')).toBe('DEAL');
    expect(screen.getByRole('link', { name: 'New deal' })).toHaveAttribute('href', '/pos-setup/deals/new');
  });

  it('empty Deals list explains deals and offers New deal', async () => {
    stubPosApi({ 'GET /api/pos/menu/items': () => posJson([]) });
    renderWithAuth(<PosDealsPage />, { route: '/pos-setup/deals', permissions: ALL_POS });
    expect(await screen.findByText('No deals yet')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'New deal' }).length).toBeGreaterThan(0);
  });
});
