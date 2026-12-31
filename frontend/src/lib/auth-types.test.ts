import { describe, expect, it } from 'vitest';
import { can, canAny } from './auth-types';
import { fakeUser, userWith } from '../test/auth';
import { ALL_CODES, GRANTABLE_CODES, PERMISSION_CATALOG, MANAGER_NOT_STARTING_CODES } from '../test/permissions';

describe('can / canAny (Identity 1B)', () => {
  it('checks the effective permission list, not the role', () => {
    const keeper = userWith(['item.view', 'stock.adjust']);
    expect(can(keeper, 'item.view')).toBe(true);
    expect(can(keeper, 'stock.adjust')).toBe(true);
    expect(can(keeper, 'item.create')).toBe(false);
    // A Manager whose list lacks a code cannot do it, whatever the role.
    expect(can(fakeUser('MANAGER', { permissions: ['item.view'] }), 'item.edit')).toBe(false);
  });

  it('is false without a user or without a permissions field (older server answer)', () => {
    expect(can(null, 'item.view')).toBe(false);
    expect(can(undefined, 'item.view')).toBe(false);
    expect(can({} as { permissions: string[] }, 'item.view')).toBe(false);
  });

  it('canAny is true when one of the codes is held', () => {
    const user = userWith(['brand.view']);
    expect(canAny(user, ['uom.view', 'brand.view'])).toBe(true);
    expect(canAny(user, ['uom.view', 'pack_variant.view'])).toBe(false);
    expect(canAny(user, [])).toBe(false);
  });
});

describe('fakeUser defaults follow ADR-0015 starting values', () => {
  it('Owner has the whole catalog, including the Owner-only codes', () => {
    expect(fakeUser('OWNER').permissions).toEqual(ALL_CODES);
    expect(can(fakeUser('OWNER'), 'users.manage')).toBe(true);
    expect(can(fakeUser('OWNER'), 'location.deactivate')).toBe(true);
  });

  it('Manager has every grantable code but the three accounting codes he does not start with (Mahir 10.1), and none of the Owner-only ones', () => {
    const manager = fakeUser('MANAGER');
    expect(manager.permissions).toEqual(GRANTABLE_CODES.filter(code => !MANAGER_NOT_STARTING_CODES.includes(code)));
    expect(MANAGER_NOT_STARTING_CODES).toEqual(['accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock', 'dashboard.supplier.view', 'customer.export', 'activity.view']);
    expect(can(manager, 'accounts.entry.record')).toBe(true);
    for (const ownerOnly of PERMISSION_CATALOG.filter(item => item.owner_only)) {
      expect(can(manager, ownerOnly.code)).toBe(false);
    }
    expect(['supplier.deactivate', 'location.deactivate', 'users.manage'].every(code => !GRANTABLE_CODES.includes(code))).toBe(true);
  });

  it('Store Keeper starts with its ADR-0019 OQ-5 set; tests can pass an explicit list', () => {
    expect(fakeUser('STORE_KEEPER').permissions).toEqual([
      'item.view', 'location.view', 'transfer.view', 'transfer.send', 'requisition.view', 'requisition.fulfil', 'count.view', 'count.enter',
      // Mahir 5.5 (mahir-5.5-wastage-contract 2).
      'wastage.view', 'wastage.record',
      // Mahir 4.6 (mahir-4.6-adjustment-contract 6).
      'stock.adjust.request',
      // PKQ-325.
      'item.create',
    ]);
    expect(fakeUser('STORE_KEEPER', { permissions: ['stock.view'] }).permissions).toEqual(['stock.view']);
    expect(userWith(['item.view']).role).toBe('STORE_KEEPER');
  });

  it('the catalog fixture has the 120 codes (2 DASH-1 dashboard codes + ADR-0015 + ADR-0018 + data.import ADR-0017 + 5 requisition codes and 3 count codes ADR-0019 + 4 POS-1 codes + 7 POS-2 codes + 11 POS-3 codes + 7 POS-4 codes + 5 RCP-1 / PRD-0 codes + 10 POS-5 codes + 3 Mahir 5.5 wastage codes + 8 Mahir 4.4 supplier ledger codes + 2 Mahir 4.4 Part B price list codes + 2 Mahir 4.6 stock adjustment codes + 1 Mahir 4.7 count reason code + 6 Mahir 10.1 accounting codes + 4 Mahir 9.1 complaint and review codes + 2 Mahir 9.2 booking codes + customer.export of Mahir 9.4 + activity.view of Mahir 11.1 + 2 CRM-3 follow-up codes + 2 Mahir 11.5 staff codes; the 7 PUR-1 codes were removed with the Purchaser module), 13 of them Owner only', () => {
    expect(ALL_CODES).toHaveLength(120);
    expect(new Set(ALL_CODES).size).toBe(120);
    expect(PERMISSION_CATALOG.filter(item => item.owner_only).map(item => item.code)).toEqual([
      'supplier.deactivate',
      // Mahir 4.4 (contract 6).
      'supplier.payment.approve',
      'supplier.opening.manage',
      'location.deactivate',
      // Mahir 4.6 (contract 6).
      'stock.adjust.reason.manage',
      // Mahir 4.7 (contract 6).
      'count.reason.manage',
      // POS-5 (pos-5-contract 4.1): OWNER_ONLY_CODES.
      'pos.refund.cash_alert',
      'pos.writeoff.alert',
      'recipe.approve',
      // Mahir 10.1 (contract 7): never grantable.
      'accounts.entry.approve',
      'accounts.period.reopen',
      'users.manage',
      'data.import',
    ]);
  });
});
