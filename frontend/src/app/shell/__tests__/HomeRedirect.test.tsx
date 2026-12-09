import { describe, expect, it } from 'vitest';
import { firstAllowedPath } from '../HomeRedirect';
import { defaultPermissions } from '../../../test/permissions';

describe('firstAllowedPath (Identity 1B home screen)', () => {
  it('follows sidebar order: Item Master, Catalog Settings, Stock Locations, Stock Ledger, then Administration', () => {
    expect(firstAllowedPath(defaultPermissions('OWNER'))).toBe('/items');
    expect(firstAllowedPath(defaultPermissions('MANAGER'))).toBe('/items');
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
    expect(firstAllowedPath(['item.create', 'stock.adjust'])).toBeNull();
  });
});
