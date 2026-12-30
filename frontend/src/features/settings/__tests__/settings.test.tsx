import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import type { CurrentUser, Role } from '../../../lib/auth-types';
import { ThemeProvider } from '../../../lib/theme';
import { useHashSection } from '../../../lib/use-hash-section';
import { fakeUser, TestAuthProvider } from '../../../test/auth';
import { ALL_CODES } from '../../../test/permissions';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { POS_TABS } from '../../pos/setup/shared';
import { AUTO_PRINT_KEY, autoPrintEnabled } from '../../pos/pay/receipt/print';
import { RIDER_SLIP_PRINT_KEY, riderSlipPrintEnabled } from '../../pos/riders/rider-math';
import { SettingsHomePage } from '../SettingsHomePage';
import { SETTING_GROUPS, searchSettings, settingGroupsFor } from '../settings-list';
import { ThisComputerPage } from '../ThisComputerPage';

/* Mahir 11.2: All settings and This computer (docs/engineering/mahir-11.2-settings-home-contract.md). */

const EVERY = ['item.cost.view', 'stock.adjust.reason.manage', 'count.reason.manage', 'count.finalise', 'count.view', 'accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock'] as const;
const owner = () => fakeUser('OWNER', { permissions: [...new Set([...ALL_CODES, ...EVERY])] });
const names = (user: CurrentUser) => settingGroupsFor(user).flatMap(group => group.items.map(entry => entry.name));

function renderAt(user: CurrentUser, path = '/settings') {
  const router = createMemoryRouter(
    [
      { path: '/settings', element: <SettingsHomePage /> },
      { path: '/settings/this-computer', element: <ThisComputerPage /> },
      { path: '*', element: <p>another screen</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <ThemeProvider>
      <ToastProvider>
        <TestAuthProvider user={user}>
          <RouterProvider router={router} />
        </TestAuthProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return router;
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('settings list', () => {
  it('shows the Owner every setting', () => {
    expect(names(owner())).toEqual(SETTING_GROUPS.flatMap(group => group.items.map(entry => entry.name)));
  });

  it('every POS setup entry names a real tab, so its permissions are the tab\'s own', () => {
    const tabs = SETTING_GROUPS.flatMap(group => group.items).filter(entry => entry.to.startsWith('/pos-setup/'));
    expect(tabs).toHaveLength(10);
    for (const entry of tabs) expect(POS_TABS.find(tab => tab.to === entry.to.split('#')[0])?.permissions).toEqual(entry.permissions);
  });

  it.each<Role>(['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION'])('a %s login gets only settings whose screen its menu offers', role => {
    const user = fakeUser(role);
    const offered = new Set(navSectionsFor(user.permissions, role).flatMap(section => section.items.map(item => item.to)));
    for (const entry of settingGroupsFor(user).flatMap(group => group.items)) {
      if (entry.screen !== undefined) expect(offered).toContain(entry.screen);
    }
  });

  it('a login without permissions gets only this computer\'s own settings, without Printing', () => {
    expect(names(fakeUser('CASHIER', { permissions: [] }))).toEqual(['Light or dark', 'Phone notifications']);
  });

  it.each<Role>(['OWNER', 'MANAGER', 'STORE_KEEPER', 'CASHIER', 'ACCOUNTANT'])('the menu offers All settings to a %s exactly when another Settings screen is offered', role => {
    const setupScreens = ['/catalog-settings', '/pos-setup', '/pos/billing', '/pos/delivery-setup', '/stock/adjustment-reasons', '/stock/count-reasons', '/admin/import'];
    for (const codes of [[], ...owner().permissions.map(code => [code])]) {
      const paths = navSectionsFor(codes, role).flatMap(section => section.items.map(item => item.to));
      expect([codes, paths.includes('/settings')]).toEqual([codes, setupScreens.some(path => paths.includes(path))]);
    }
  });

  it('the menu never offers it to a Kitchen or station login', () => {
    for (const role of ['KITCHEN', 'STATION'] as const) {
      expect(navSectionsFor(owner().permissions, role).flatMap(section => section.items.map(item => item.to))).not.toContain('/settings');
    }
  });

  it('the menu offering a screen is not enough: each part keeps its own permission', () => {
    const units = names(fakeUser('STORE_KEEPER', { permissions: ['uom.view'] }));
    expect(units).toContain('Units');
    for (const name of ['Brands', 'Pack variants', 'Item categories', 'Expiry label']) expect(units).not.toContain(name);
    // The daily list is an Owner / Manager login's (keepsDailyList), whatever is ticked.
    expect(names(fakeUser('STORE_KEEPER', { permissions: ['count.view', 'count.finalise'] }))).not.toContain('Daily count list');
    expect(names(fakeUser('MANAGER', { permissions: ['count.view', 'count.finalise'] }))).toContain('Daily count list');
    // Food cost is never a Kitchen login's.
    expect(names(fakeUser('KITCHEN', { permissions: ['item.cost.view'] }))).not.toContain('Food cost target');
    // Menu readers see Departments, not the counters.
    const menu = names(fakeUser('MANAGER', { permissions: ['menu.view'] }));
    expect(menu).toContain('Departments');
    expect(menu).not.toContain('Counters');
    // Car Service is read with pos.order.view.
    const setup = names(fakeUser('MANAGER', { permissions: ['pos.setup'] }));
    expect(setup).toContain('Counters');
    expect(setup).not.toContain('Car Service');
    expect(names(fakeUser('MANAGER', { permissions: ['pos.setup', 'pos.order.view'] }))).toContain('Car Service');
  });

  it('searches name, note, other words and group; every word must match', () => {
    const find = (query: string) => searchSettings(SETTING_GROUPS, query).flatMap(group => group.items.map(entry => entry.name));
    expect(find('GST')).toEqual(['Tax']);
    expect(find('gari')).toEqual(['Car Service']);
    expect(find('expiry label')).toEqual(['Expiry label']);
    expect(find('accounting')).toEqual(['Chart of accounts', 'Automatic entries', 'Years & months']);
    expect(find('zzz')).toEqual([]);
    expect(find('  ')).toHaveLength(SETTING_GROUPS.flatMap(group => group.items).length);
  });
});

describe('All settings', () => {
  it('opens the screen that owns a setting, at its section or tab, and sends no request itself', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const router = renderAt(owner());
    expect(screen.getByRole('link', { name: /^Units/ })).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Setting talash karein' }), 'gst');
    expect(screen.getAllByRole('link')).toHaveLength(1);
    await userEvent.click(within(screen.getByRole('region', { name: 'Bill and payment' })).getByRole('link', { name: /^Tax/ }));
    expect(router.state.location).toMatchObject({ pathname: '/pos/billing', hash: '#tax' });
    await router.navigate('/settings');
    await userEvent.click(await screen.findByRole('link', { name: /^Delivery areas/ }));
    expect(router.state.location).toMatchObject({ pathname: '/pos/delivery-setup', state: { tab: 'AREAS' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says so when nothing matches', async () => {
    renderAt(owner());
    await userEvent.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('Is naam ki koi setting nahi mili')).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('This computer', () => {
  it('the two print switches are the stored values the Pay and Rider out windows read', async () => {
    window.localStorage.setItem(RIDER_SLIP_PRINT_KEY, 'off');
    renderAt(owner(), '/settings/this-computer');
    const bill = screen.getByRole('checkbox', { name: 'Payment ke baad bill khud print ho' });
    const slip = screen.getByRole('checkbox', { name: 'Rider ko order dete waqt slip khud print ho' });
    expect(bill).toBeChecked();
    expect(slip).not.toBeChecked();
    await userEvent.click(bill);
    await userEvent.click(slip);
    expect(window.localStorage.getItem(AUTO_PRINT_KEY)).toBe('off');
    expect([autoPrintEnabled(), riderSlipPrintEnabled()]).toEqual([false, true]);
  });

  it('changes the theme; no Printing for a login without the Counter', async () => {
    renderAt(fakeUser('STORE_KEEPER', { permissions: ['item.view'] }), '/settings/this-computer');
    expect(screen.queryByText('Printing')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    await userEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});

describe('useHashSection', () => {
  function Page({ ready }: { ready: boolean }) {
    useHashSection(ready);
    return ready ? <section id="tax" tabIndex={-1} aria-label="Tax" /> : null;
  }
  it.each([
    ['/x#tax', true, true],
    ['/x#tax', false, false],
    ['/x#nothing', true, false],
    ['/x', true, false],
  ])('%s, ready %s: focus on the section %s', (entry, ready, focused) => {
    render(<RouterProvider router={createMemoryRouter([{ path: '/x', element: <Page ready={ready} /> }], { initialEntries: [entry] })} />);
    expect(document.activeElement?.id === 'tax').toBe(focused);
  });

  it('leaves focus alone when the user acted before the page was ready', async () => {
    function Slow() {
      const [ready, setReady] = useState(false);
      return (
        <>
          <input aria-label="Search" />
          <button onClick={() => setReady(true)}>load</button>
          <Page ready={ready} />
        </>
      );
    }
    render(<RouterProvider router={createMemoryRouter([{ path: '/x', element: <Slow /> }], { initialEntries: ['/x#tax'] })} />);
    await userEvent.type(screen.getByRole('textbox', { name: 'Search' }), 'po');
    screen.getByRole('textbox', { name: 'Search' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'load' }));
    expect(screen.getByRole('region', { name: 'Tax' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus();
  });

  it('keeps the section in place when a list above it loads later, until the user acts', async () => {
    const scroll = vi.fn();
    let resized: () => void = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback; } observe() {} disconnect = disconnect; });
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      render(<RouterProvider router={createMemoryRouter([{ path: '/x', element: <Page ready /> }], { initialEntries: ['/x#tax'] })} />);
      expect(scroll).toHaveBeenCalledTimes(1);
      resized();
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(disconnect).not.toHaveBeenCalled();
      await userEvent.keyboard('a');
      expect(disconnect).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
});
