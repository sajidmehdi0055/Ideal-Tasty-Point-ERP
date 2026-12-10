import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import { clearSession } from '../../../lib/api-client';
import { dispatchLiveData, dispatchLiveReset } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { heldSellingMenu, MENU_REFRESH_DEBOUNCE_MS, readSellingMenu } from '../menu-cache';
import { PosPreviewPage } from '../setup/PreviewPage';
import { ALL_POS, SELLING_MENU } from './fixtures';
import { fake, menuEtag, posJson, stubPosApi } from './pos-fake-api';

const menuEvent = (version: string) =>
  act(() => dispatchLiveData({ type: 'MENU', id: 'MENU', version, op: 'UPSERT', fields: { menu_version: version, live_version: version } }));

const ifNoneMatch = (call: unknown[]) => ((call[1] as RequestInit | undefined)?.headers as Record<string, string> | undefined)?.['If-None-Match'];

describe('selling-menu cache (contract 6.3)', () => {
  beforeEach(() => {
    fake.version = '58';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reads first without If-None-Match, then with the ETag; a 304 keeps the copy', async () => {
    const api = stubPosApi();
    const first = await readSellingMenu();
    expect(first.menu_version).toBe('58');
    const second = await readSellingMenu();
    expect(second).toBe(first);
    const menuCalls = api.fetchMock.mock.calls.filter(call => String(call[0]) === '/api/pos/menu');
    expect(menuCalls).toHaveLength(2);
    expect(ifNoneMatch(menuCalls[0]!)).toBeUndefined();
    expect(ifNoneMatch(menuCalls[1]!)).toBe(menuEtag('58'));
  });

  it('readers at the same time share one request', async () => {
    const api = stubPosApi();
    await Promise.all([readSellingMenu(), readSellingMenu(), readSellingMenu()]);
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(1);
  });

  it('sign-out drops the copy', async () => {
    stubPosApi();
    await readSellingMenu();
    expect(heldSellingMenu()).not.toBeNull();
    clearSession();
    expect(heldSellingMenu()).toBeNull();
  });

  it('a read still on its way when the session changes is not reused by the next session', async () => {
    let release: (() => void) | null = null;
    let first = true;
    const api = stubPosApi({
      'GET /api/pos/menu': async () => {
        const version = fake.version;
        if (first) {
          first = false;
          await new Promise<void>(resolve => { release = resolve; });
        }
        return posJson({ ...SELLING_MENU, menu_version: version }, { menuVersion: version, headers: { ETag: menuEtag(version) } });
      },
    });
    const oldRead = readSellingMenu().catch(() => null);
    await vi.waitFor(() => expect(release).not.toBeNull());
    clearSession();
    fake.version = '59';
    const fresh = await readSellingMenu();
    expect(fresh.menu_version).toBe('59');
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(2);
    release!();
    await oldRead;
    // The old session's answer never becomes the new session's copy.
    expect(heldSellingMenu()?.menu_version).toBe('59');
  });

  it('Preview renders the selling menu: deals with parts and options, no option price, the version', async () => {
    stubPosApi();
    renderWithAuth(<PosPreviewPage />, { route: '/pos-setup/preview', permissions: ALL_POS });
    expect(await screen.findByTestId('menu-version')).toHaveTextContent('Menu version 58');
    const pizza = screen.getByTestId('preview-item-a1');
    expect(pizza).toHaveTextContent('Medium');
    expect(pizza).toHaveTextContent('1,200');
    expect(pizza).toHaveTextContent('1,650');
    expect(pizza).toHaveTextContent('Add-ons: Extras');
    const deal = screen.getByTestId('preview-item-de1');
    expect(deal).toHaveTextContent('1,500');
    const parts = within(deal).getByRole('list', { name: 'Parts of Deal 1' });
    expect(parts).toHaveTextContent('1 × Medium pizza');
    expect(parts).toHaveTextContent('Chicken Tikka Pizza — Medium');
    expect(parts).toHaveTextContent('2 × Drink');
    expect(parts).toHaveTextContent('Pepsi — Regular / 7up — Regular');
    // R-17: a deal option carries no price (the pizza's own 1,200 is not shown in the deal).
    expect(parts).not.toHaveTextContent('1,200');
    expect(parts).not.toHaveTextContent('120');
    expect(screen.getByRole('region', { name: 'Add-on groups' })).toHaveTextContent('Extra cheese150');
  });

  it('Preview shows Urdu size, add-on and part names under the English ones (8.3)', async () => {
    const menu = structuredClone(SELLING_MENU);
    menu.categories[0]!.items[0]!.sizes[0]!.name_ur = 'درمیانہ';
    menu.categories[1]!.items[0]!.deal_parts![1]!.label_ur = 'مشروب';
    menu.addon_groups[0]!.addons[0]!.name_ur = 'اضافی پنیر';
    stubPosApi({ 'GET /api/pos/menu': () => posJson(menu, { headers: { ETag: menuEtag('58') } }) });
    renderWithAuth(<PosPreviewPage />, { route: '/pos-setup/preview', permissions: ALL_POS });
    const medium = await screen.findByTestId('preview-size-b1');
    const urdu = within(medium).getByText('درمیانہ');
    expect(urdu).toHaveAttribute('dir', 'rtl');
    expect(urdu).toHaveAttribute('lang', 'ur');
    expect(medium).toHaveTextContent('Medium');
    expect(within(screen.getByRole('list', { name: 'Parts of Deal 1' })).getByText('مشروب')).toHaveAttribute('lang', 'ur');
    expect(within(screen.getByRole('region', { name: 'Add-on groups' })).getByText('اضافی پنیر')).toHaveAttribute('dir', 'rtl');
  });

  it('three MENU events within the debounce → one request; an event not newer → none', async () => {
    const api = stubPosApi();
    renderWithAuth(<PosPreviewPage />, { route: '/pos-setup/preview', permissions: ALL_POS });
    await screen.findByTestId('menu-version');
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(1);
    vi.useFakeTimers();

    menuEvent('58'); // the version held: nothing to do
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MENU_REFRESH_DEBOUNCE_MS + 50);
    });
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(1);

    fake.version = '61';
    menuEvent('59');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    menuEvent('60');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    menuEvent('61');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MENU_REFRESH_DEBOUNCE_MS - 10);
    });
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(api.calls('GET', '/api/pos/menu')).toHaveLength(2);
    expect(screen.getByTestId('menu-version')).toHaveTextContent('Menu version 61');
  });

  it('a data_reset with MENU → one request (a 304 keeps the copy shown)', async () => {
    const api = stubPosApi();
    renderWithAuth(<PosPreviewPage />, { route: '/pos-setup/preview', permissions: ALL_POS });
    await screen.findByTestId('menu-version');
    vi.useFakeTimers();
    act(() => dispatchLiveReset(['MENU']));
    act(() => dispatchLiveReset(['MENU']));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MENU_REFRESH_DEBOUNCE_MS + 10);
    });
    const calls = api.calls('GET', '/api/pos/menu');
    expect(calls).toHaveLength(2);
    expect(ifNoneMatch(api.fetchMock.mock.calls.filter(call => String(call[0]) === '/api/pos/menu')[1]!)).toBe(menuEtag('58'));
    expect(screen.getByTestId('menu-version')).toHaveTextContent('Menu version 58');
  });

  it('shows an error with Retry when the menu cannot be read', async () => {
    let fail = true;
    stubPosApi({
      'GET /api/pos/menu': () =>
        fail
          ? new Response(JSON.stringify({ error: 'FORBIDDEN', message: 'no' }), { status: 403, headers: { 'Content-Type': 'application/json' } })
          : new Response(JSON.stringify({ menu_version: '1', departments: [], categories: [], addon_groups: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json', ETag: menuEtag('1') },
            }),
    });
    renderWithAuth(<PosPreviewPage />, { route: '/pos-setup/preview', permissions: ALL_POS });
    expect(await screen.findByText("Couldn't load the selling menu")).toBeInTheDocument();
    fail = false;
    act(() => screen.getByRole('button', { name: 'Try again' }).click());
    expect(await screen.findByText('Nothing is offered on the POS yet')).toBeInTheDocument();
  });
});
