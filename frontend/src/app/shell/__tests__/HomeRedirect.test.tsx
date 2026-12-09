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

  it('skips pending placeholder screens and returns null when nothing is viewable', () => {
    expect(firstAllowedPath(['supplier.view', 'purchase.view', 'location.view'])).toBe('/stock/locations');
    expect(firstAllowedPath(['supplier.view', 'purchase.view'])).toBeNull();
    expect(firstAllowedPath([])).toBeNull();
    expect(firstAllowedPath(['item.create', 'stock.adjust'])).toBeNull();
  });
});
