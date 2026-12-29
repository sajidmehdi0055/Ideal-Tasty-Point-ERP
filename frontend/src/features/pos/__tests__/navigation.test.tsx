import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { firstAllowedPath } from '../../../app/shell/HomeRedirect';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { PosSetupHome, PosSetupTabs } from '../setup/shared';
import { ALL_POS } from './fixtures';

const posEntry = (permissions: string[], role?: 'KITCHEN' | 'STORE_KEEPER' | 'MANAGER' | 'OWNER') =>
  navSectionsFor(permissions, role)
    .find(section => section.label === 'POS')
    ?.items.find(item => item.to === '/pos-setup');

const tabsOf = () =>
  within(screen.getByRole('navigation', { name: 'POS setup' }))
    .getAllByRole('link')
    .map(link => link.textContent);

describe('POS setup navigation (contract 8.1, 10.3)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('the sidebar shows "POS setup" (section POS, after Stock) with menu.view or pos.setup only, never to Kitchen', () => {
    expect(posEntry(['menu.view'])?.label).toBe('POS setup');
    expect(posEntry(['pos.setup'])).toBeDefined();
    expect(posEntry(['item.view', 'stock.view'])).toBeUndefined();
    expect(posEntry(['menu.view', 'pos.setup'], 'KITCHEN')).toBeUndefined();
    expect(posEntry(defaultPermissions('MANAGER'), 'MANAGER')).toBeDefined();
    expect(posEntry(defaultPermissions('STORE_KEEPER'), 'STORE_KEEPER')).toBeUndefined();
    const labels = navSectionsFor(defaultPermissions('OWNER'), 'OWNER').map(section => section.label);
    expect(labels.indexOf('POS')).toBe(labels.indexOf('Stock') + 1);
    // Home stays the first Inventory screen; a POS-only user lands on POS setup.
    expect(firstAllowedPath(defaultPermissions('OWNER'), 'OWNER')).toBe('/dashboard'); // DASH-1
    expect(firstAllowedPath(['pos.setup'])).toBe('/pos-setup');
  });

  it('the tab bar shows only the tabs the user may see, in order; Import menu only with data.import', () => {
    const view = renderWithAuth(<PosSetupTabs />, { role: 'OWNER', route: '/pos-setup/menu' });
    expect(tabsOf()).toEqual(['Menu', 'Deals', 'Add-ons studio', 'Variants', 'Prices', 'Bulk edit', 'Price groups', 'Departments', 'Counters', 'Tables', 'Waiters', 'Ready notes', 'Groups aur levels', 'Waqt ki hadein', 'Tayyari ka waqt', 'Preview', 'Menu changes']);
    expect(screen.getByRole('link', { name: 'Import menu' })).toHaveAttribute('href', '/admin/import');
    view.unmount();

    renderWithAuth(<PosSetupTabs />, { permissions: ALL_POS, role: 'MANAGER', route: '/pos-setup/menu' });
    expect(screen.queryByRole('link', { name: 'Import menu' })).not.toBeInTheDocument();
  });

  it('menu.view only: no counters / tables tabs; pos.setup only: departments, counters, tables', () => {
    const first = renderWithAuth(<PosSetupTabs />, { permissions: ['menu.view'], route: '/pos-setup/menu' });
    expect(tabsOf()).toEqual(['Menu', 'Deals', 'Add-ons studio', 'Variants', 'Prices', 'Price groups', 'Departments', 'Preview']);
    first.unmount();
    renderWithAuth(<PosSetupTabs />, { permissions: ['pos.setup'], route: '/pos-setup/departments' });
    expect(tabsOf()).toEqual(['Departments', 'Counters', 'Tables', 'Waiters', 'Ready notes', 'Groups aur levels', 'Waqt ki hadein']);
  });

  it('/pos-setup opens the first tab the user may see', async () => {
    const ui = (
      <Routes>
        <Route path="/pos-setup" element={<PosSetupHome />} />
        <Route path="/pos-setup/menu" element={<p>Menu screen</p>} />
        <Route path="/pos-setup/departments" element={<p>Departments screen</p>} />
      </Routes>
    );
    const view = renderWithAuth(ui, { permissions: ['menu.view'], route: '/pos-setup' });
    expect(await screen.findByText('Menu screen')).toBeInTheDocument();
    view.unmount();
    renderWithAuth(ui, { permissions: ['pos.setup'], route: '/pos-setup' });
    expect(await screen.findByText('Departments screen')).toBeInTheDocument();
  });

  it('breadcrumbs: POS setup › Menu …', () => {
    expect(getBreadcrumb('/pos-setup/menu')).toEqual({ title: 'Menu', crumbs: ['POS setup', 'Menu'] });
    expect(getBreadcrumb('/pos-setup/menu/new')).toEqual({ title: 'New item', crumbs: ['POS setup', 'Menu', 'New item'] });
    expect(getBreadcrumb('/pos-setup/deals/de1')).toEqual({ title: 'Deal', crumbs: ['POS setup', 'Deals', 'Deal'] });
    expect(getBreadcrumb('/pos-setup/counters').crumbs).toEqual(['POS setup', 'POS counters']);
    expect(getBreadcrumb('/pos-setup/customers')).toEqual({ title: 'Groups aur levels', crumbs: ['POS setup', 'Groups aur levels'] });
    expect(getBreadcrumb('/pos-setup/nothing').crumbs).toEqual([]);
  });

  it('every POS setup screen is a lazy route: nothing in the shell imports features/pos statically', () => {
    const src = resolve(__dirname, '../../..');
    const routes = readFileSync(resolve(src, 'app/routes.ts'), 'utf8');
    for (const module of ['MenuPages', 'ItemFormPage', 'AddonsPage', 'PricesPage', 'PlacesPages', 'PreviewPage']) {
      expect(routes).toContain(`import('../features/pos/setup/${module}')`);
    }
    for (const file of ['App.tsx', 'app/routes.ts', 'app/shell/nav-items.ts', 'app/shell/breadcrumbs.ts', 'app/shell/AppShell.tsx', 'main.tsx']) {
      const text = readFileSync(resolve(src, file), 'utf8');
      expect(text, file).not.toMatch(/^import[^;]*features\/pos/m);
    }
  });
});
