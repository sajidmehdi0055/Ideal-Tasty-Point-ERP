import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { firstAllowedPath, HomeRedirect } from '../HomeRedirect';
import { renderWithAuth } from '../../../test/auth';
import type { Role } from '../../../lib/auth-types';
import { defaultPermissions } from '../../../test/permissions';

describe('firstAllowedPath (Identity 1B home screen)', () => {
  it('follows its own fixed order, not the order of the menu (UI-MENU-001): Item Master, Catalog Settings, Stock Locations, Stock Ledger, then Users', () => {
    // DASH-1: Owner and Manager land on the dashboard, which is above every section.
    expect(firstAllowedPath(defaultPermissions('OWNER'))).toBe('/dashboard');
    expect(firstAllowedPath(defaultPermissions('MANAGER'))).toBe('/dashboard');
    expect(firstAllowedPath(['item.view', 'brand.view'])).toBe('/items');
    expect(firstAllowedPath(['brand.view', 'stock.view'])).toBe('/catalog-settings');
    expect(firstAllowedPath(['location.view', 'stock.view'])).toBe('/stock/locations');
    expect(firstAllowedPath(['stock.view'])).toBe('/stock/ledger');
    expect(firstAllowedPath(['users.manage'])).toBe('/admin/users');
  });

  it('lands on the first live Purchasing screen in sidebar order (Phase 2B/2C/2D)', () => {
    expect(firstAllowedPath(['supplier.view', 'item.view', 'purchase.view', 'location.view'])).toBe('/items');
    expect(firstAllowedPath(['supplier.view', 'purchase.view', 'location.view'])).toBe('/suppliers');
    expect(firstAllowedPath(['purchase.view', 'location.view'])).toBe('/purchases');
    expect(firstAllowedPath(['po.view', 'location.view'])).toBe('/purchase-orders');
  });

  it('follows sidebar order and returns null when nothing is viewable', () => {
    expect(firstAllowedPath(['supplier.view', 'location.view'])).toBe('/suppliers');
    expect(firstAllowedPath([])).toBeNull();
    expect(firstAllowedPath(['item.create', 'stock.opening'])).toBeNull();
  });

  it('the Cashier still lands on the Counter, the Accountant on the Dashboard (DASH-1); without it on Supplier balances', () => {
    expect(firstAllowedPath(defaultPermissions('CASHIER'), 'CASHIER')).toBe('/pos');
    expect(firstAllowedPath(defaultPermissions('ACCOUNTANT'), 'ACCOUNTANT')).toBe('/dashboard');
    expect(firstAllowedPath(defaultPermissions('ACCOUNTANT').filter(code => code !== 'dashboard.supplier.view'), 'ACCOUNTANT')).toBe('/supplier-balances');
    // Someone with nothing but the payment form still reaches it.
    expect(firstAllowedPath(['supplier.payment.record'], 'STORE_KEEPER')).toBe('/supplier-payments');
  });

  it('Mahir 10.1: a user with only an accounting code lands on its screen', () => {
    expect(firstAllowedPath(['accounts.entry.record'], 'STORE_KEEPER')).toBe('/accounts/entries');
    expect(firstAllowedPath(['accounts.chart.manage'], 'STORE_KEEPER')).toBe('/accounts/chart');
    expect(firstAllowedPath(['accounts.period.lock'], 'STORE_KEEPER')).toBe('/accounts/years');
  });

  it('UI-MENU-001: regrouping the menu moved no role to another start screen', () => {
    const start = (role: Role) => firstAllowedPath(defaultPermissions(role), role);
    expect((['OWNER', 'MANAGER', 'ACCOUNTANT', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION'] as const).map(start)).toEqual([
      '/dashboard', '/dashboard', '/dashboard', '/items', '/transfers', '/pos', null,
    ]);
    // Menu order would give the Counter and the Suppliers here.
    expect(firstAllowedPath(['pos.order.view', 'stock.view'])).toBe('/stock/ledger');
    expect(firstAllowedPath(['supplier.view', 'item.view'])).toBe('/items');
  });

  it('a user who still has the removed PURCHASER role gets the "No screens yet" page, not a crash', () => {
    expect(firstAllowedPath(['purchaser.po.view'], 'PURCHASER')).toBeNull();
    renderWithAuth(<HomeRedirect />, { role: 'PURCHASER', permissions: ['purchaser.po.view', 'purchaser.purchase.record'] });
    expect(screen.getByText('No screens yet')).toBeInTheDocument();
  });
});
