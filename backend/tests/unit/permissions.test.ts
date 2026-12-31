import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hasPermission, requirePermission } from '../../src/auth/context.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import {
  ALL_PERMISSION_CODES, closeUnderRequirements, defaultRolePermissions, effectivePermissions, GRANTABLE_CODES, missingRequirements,
  KITCHEN_STARTING_CODES, OWNER_MANAGER_ONLY_CODES, OWNER_ONLY_CODES, PERMISSION_CATALOG, requiredBy, STORE_KEEPER_COUNT_CODES, STORE_KEEPER_DEMAND_CODES, STORE_KEEPER_STARTING_CODES,
  ACCOUNTANT_STARTING_CODES, CASHIER_STARTING_CODES, MANAGER_NOT_STARTING_CODES, MANAGER_STARTING_CODES, STATION_STARTING_CODES,
} from '../../src/identity/domain/permissions.js';

/** The code plus everything it requires, transitively. */
function withRequirements(code: string): Set<string> {
  const result = new Set<string>();
  const visit = (c: string) => { if (result.has(c)) return; result.add(c); requiredBy(c).forEach(visit); };
  visit(code);
  return result;
}
import { addUser, identityApp } from './helpers/identity-app.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const PASSWORD = 'good-password-1';
const ID = 'e0a8f673-2a55-4c83-8831-a6c4b6358245';
let passwordHash: string;
const apps: FastifyInstance[] = [];
beforeAll(async () => { passwordHash = await hashPassword(PASSWORD); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ADR_ORDER = [
  'item.view', 'item.create', 'item.edit', 'item.cost.view', 'uom.view', 'uom.manage', 'brand.view', 'brand.manage', 'pack_variant.view',
  'pack_variant.manage', 'supplier.view', 'supplier.manage', 'supplier.deactivate', 'purchase.view', 'purchase.record',
  'po.view', 'po.manage', 'receipt.view', 'receipt.create', 'purchase.demand.view', 'purchase.demand.create', 'purchase.return',
  'supplier.payment.record', 'supplier.payment.view', 'supplier.payment.clear', 'supplier.payment.reverse',
  'supplier.balance.total', 'supplier.balance.view', 'supplier.payment.approve', 'supplier.opening.manage',
  'supplier.price.view', 'supplier.price.manage',
  'location.view', 'location.manage', 'location.deactivate',
  'stock.view', 'stock.opening', 'stock.adjust', 'stock.adjust.request', 'stock.adjust.reason.manage', 'stock.negative.view', 'stock.level.alert', 'transfer.view', 'transfer.send', 'transfer.receive',
  'transfer.receive_excess', 'transfer.cancel',
  'requisition.view', 'requisition.create', 'requisition.approve', 'requisition.fulfil', 'requisition.cancel',
  'count.view', 'count.enter', 'count.finalise', 'count.reason.manage',
  'recipe.view', 'recipe.manage', 'recipe.approve', 'production.batch.view', 'production.batch.record',
  'wastage.view', 'wastage.record', 'wastage.approve',
  'menu.view', 'menu.manage', 'menu.price', 'menu.availability', 'pos.setup',
  'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage', 'pos.day.close.override',
  'booking.view', 'booking.manage',
  'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup',
  'pos.credit.approve', 'customer.view', 'customer.credit.manage', 'customer.credit.collect', 'customer.export', 'crm.followup.view', 'crm.followup.manage',
  'complaint.view', 'complaint.manage', 'review.view', 'review.manage',
  'pos.discount.request', 'pos.discount.approve', 'pos.cancel.request', 'pos.cancel.approve', 'pos.refund.request', 'pos.refund.approve',
  'pos.refund.cash_alert',
  'pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert', 'pos.delivery.charge.edit',
  'pos.rider.writeoff', 'pos.writeoff.alert', 'pos.report.view',
  'kds.ticket.view', 'kds.ticket.ready',
  'accounts.entry.record', 'accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock', 'accounts.entry.approve', 'accounts.period.reopen',
  'dashboard.view', 'dashboard.supplier.view',
  'staff.view', 'staff.manage',
  'users.manage', 'data.import', 'activity.view',
];
/** Mahir 10.1 grantable codes (mahir-10.1-ledger-core-contract.md 7), in catalog order; the Manager starts with the first only (PKQ-192). */
const ACCOUNTS_CODES = ['accounts.entry.record', 'accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock'];
/** Mahir 4.4 grantable codes (mahir-4.4-supplier-ledger-contract.md 6), in catalog order. */
const LEDGER_CODES = ['supplier.payment.record', 'supplier.payment.view', 'supplier.payment.clear', 'supplier.payment.reverse',
  'supplier.balance.total', 'supplier.balance.view'];
/** The codes of the removed Purchaser module (PUR-1 4.2, PUR-2 4.1; owner decision 2026-12-15, migration 202612220010). */
const REMOVED_PURCHASER_CODES = ['po.assign', 'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
  'purchaser.purchase.view_all', 'purchaser.purchase.manage', 'purchaser.account.own', 'purchaser.expense.record', 'purchaser.account.view_all',
  'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view', 'purchaser.match.review', 'purchaser.advance.drawer'];
/** POS-3 codes (pos-3-contract.md 4.1). */
const POS3_CODES = ['pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint', 'pos.shift.manage', 'pos.bill.setup',
  'pos.credit.approve', 'customer.view', 'customer.credit.manage', 'customer.credit.collect'];
/** POS-4 codes (pos-4-contract.md 4.1), in catalog order (pos.day.close.override sits after pos.day.manage). */
const POS4_CODES = ['pos.day.close.override', 'pos.rider.view', 'pos.rider.manage', 'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.alert',
  'pos.delivery.charge.edit'];
/** POS-5 grantable codes (pos-5-contract.md 4.1), in catalog order (the two Owner-only alert codes are not grantable). */
const POS5_APPROVAL_CODES = ['pos.discount.request', 'pos.discount.approve', 'pos.cancel.request', 'pos.cancel.approve', 'pos.refund.request',
  'pos.refund.approve'];
const POS5_CODES = [...POS5_APPROVAL_CODES, 'pos.rider.writeoff', 'pos.report.view'];
/** Mahir 9.1 codes (mahir-9.1-complaints-reviews-contract.md 4), in catalog order. */
const FEEDBACK_CODES = ['complaint.view', 'complaint.manage', 'review.view', 'review.manage'];
/** Mahir 9.2 codes (mahir-9.2-halls-bookings-contract.md 6), in catalog order. */
const BOOKING_CODES = ['booking.view', 'booking.manage'];
/** POS-1 … POS-5 codes guard POS routes, not Inventory ones. */
const POS_CODES = ['menu.view', 'menu.manage', 'menu.price', 'menu.availability', 'pos.setup', 'pos.order.view', 'pos.order.create', 'pos.order.done',
  'pos.day.manage', 'pos.day.close.override', ...BOOKING_CODES, ...POS3_CODES, 'customer.export', 'crm.followup.view', 'crm.followup.manage', ...FEEDBACK_CODES, ...POS5_APPROVAL_CODES, ...POS4_CODES.slice(1), 'pos.rider.writeoff',
  'pos.report.view', 'kds.ticket.view', 'kds.ticket.ready'];

/** The Manager list of the in-memory repository of these tests (helpers/in-memory-identity-repository.ts): not the starting list, which is MANAGER_STARTING_CODES. */
const MANAGER_CODES = GRANTABLE_CODES.filter(code => code !== 'dashboard.supplier.view');

describe('permission catalog (ADR-0015)', () => {
  it('lists every code once, in ADR order, with contiguous groups and labels', () => {
    expect(ALL_PERMISSION_CODES).toEqual(ADR_ORDER);
    expect(new Set(ALL_PERMISSION_CODES).size).toBe(ALL_PERMISSION_CODES.length);
    const groups = PERMISSION_CATALOG.map(d => d.group).filter((group, i, all) => i === 0 || all[i - 1] !== group);
    expect(groups).toEqual(['Items', 'Catalog', 'Suppliers', 'Purchases', 'Purchase orders', 'Receiving', 'Purchase demands', 'Purchase returns', 'Supplier payments', 'Price list', 'Locations', 'Stock', 'Transfers', 'Kitchen demands', 'Stock count', 'Recipes', 'Production', 'Wastage', 'POS menu', 'POS setup', 'POS orders', 'Tables and bookings', 'POS payments', 'Customers and credit', 'Complaints and reviews', 'POS approvals', 'Riders and delivery', 'POS reports', 'Kitchen screens', 'Accounts', 'Dashboard', 'Staff', 'Administration']);
    expect(PERMISSION_CATALOG.every(d => d.label.length > 0 && /^[a-z_]+(\.[a-z_]+)+$/.test(d.code))).toBe(true);
  });

  it('marks exactly the thirteen Owner-only codes (RCP-1: recipe.approve, PKQ-26; POS-5: the two alerts; Mahir 4.4: supplier approval and opening balance; Mahir 4.6: adjustment reasons; Mahir 4.7: count-difference reasons; Mahir 10.1: entry approval, set-up and reopening)', () => {
    expect([...OWNER_ONLY_CODES].sort()).toEqual(['accounts.entry.approve', 'accounts.period.reopen', 'count.reason.manage', 'data.import', 'location.deactivate', 'pos.refund.cash_alert', 'pos.writeoff.alert', 'recipe.approve',
      'stock.adjust.reason.manage', 'supplier.deactivate', 'supplier.opening.manage', 'supplier.payment.approve', 'users.manage']);
    expect(GRANTABLE_CODES).toHaveLength(112);
  });

  it('starting values: Owner all, Manager every grantable code but three of Accounts, Store Keeper its OQ-5 set, Kitchen its ADR-0019 D-02 set', () => {
    expect(defaultRolePermissions('OWNER')).toEqual(ALL_PERMISSION_CODES);
    // Mahir 10.1 (contract status block, PKQ-192 Q-16 a): the Manager writes entries; ledger, chart and month lock start with the Owner only. DASH-1 (PKQ-280): nor the dashboard's supplier figure.
    expect(defaultRolePermissions('MANAGER')).toEqual(GRANTABLE_CODES.filter(code => !ACCOUNTS_CODES.slice(1).includes(code) && code !== 'dashboard.supplier.view' && code !== 'customer.export' && code !== 'activity.view'));
    expect(defaultRolePermissions('MANAGER')).toEqual(MANAGER_STARTING_CODES);
    expect(defaultRolePermissions('MANAGER')).toContain('accounts.entry.record');
    expect([...MANAGER_NOT_STARTING_CODES].sort()).toEqual([...ACCOUNTS_CODES.slice(1), 'customer.export', 'dashboard.supplier.view', 'activity.view'].sort());
    expect(defaultRolePermissions('STORE_KEEPER')).toEqual(['item.view', 'item.create', 'purchase.demand.view', 'purchase.demand.create', 'location.view', 'stock.adjust.request', 'transfer.view',
      'transfer.send', 'requisition.view', 'requisition.fulfil', 'count.view', 'count.enter', 'wastage.view', 'wastage.record']);
    expect(defaultRolePermissions('KITCHEN')).toEqual(['item.view', 'location.view', 'stock.adjust.request', 'transfer.view', 'transfer.receive', 'requisition.view',
      'requisition.create', 'count.view', 'count.enter', 'production.batch.view', 'wastage.view', 'wastage.record']);
    // Mahir 4.7 (PKQ-206): Kitchen enters its closing count; posting stays with the finaliser.
    expect(defaultRolePermissions('KITCHEN')).not.toContain('count.finalise');
    expect(defaultRolePermissions('KITCHEN')).not.toContain('transfer.receive_excess');
    expect(defaultRolePermissions('CASHIER')).toEqual(['supplier.payment.record', 'supplier.balance.total', 'menu.view', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
      ...BOOKING_CODES, 'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint', 'customer.view',
      'customer.credit.collect', 'crm.followup.view', ...FEEDBACK_CODES, 'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
      'pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive', 'pos.delivery.charge.edit']);
    // Mahir 4.4 (contract 6, PKQ-165): no item cost, stock, POS order, shift or customer code.
    expect(defaultRolePermissions('ACCOUNTANT')).toEqual(['item.view', 'uom.view', 'brand.view', 'pack_variant.view', 'supplier.view', 'purchase.view', 'receipt.view',
      ...LEDGER_CODES, 'supplier.price.view', 'location.view', 'pos.report.view', 'accounts.entry.record', 'accounts.ledger.view', 'dashboard.supplier.view']);
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION']) expect(defaultRolePermissions(role).filter(code => code.startsWith('accounts.'))).toEqual([]);
    expect(defaultRolePermissions('STATION')).toEqual(['kds.ticket.view', 'kds.ticket.ready']);
    expect(defaultRolePermissions('STAFF')).toEqual([]);
    // The retired PURCHASER role (Purchaser module removed, owner 2026-12-15): nothing, and nothing a grant could add.
    expect(defaultRolePermissions('PURCHASER')).toEqual([]);
    expect(effectivePermissions('PURCHASER', ['item.view'], [{ code: 'item.view', effect: 'GRANT' }])).toEqual([]);
  });

  /** Codes a migration's Up seeds for a role: `('ROLE', 'code')` rows and `(n, 'ROLE', 'code', ARRAY[...])` seed steps. */
  const seededFor = (role: string, files: string[]) => [...new Set(files.flatMap(file => {
    const up = readFileSync(resolve('migrations', file), 'utf8').split('-- Down Migration')[0]!;
    return [...up.matchAll(new RegExp(`'${role}', '([a-z_.]+)'`, 'g'))].map(m => m[1]!);
  }))];

  it('the Store Keeper count seed (migration 202612090040) equals STORE_KEEPER_COUNT_CODES and is closed under requires; Kitchen gets no count code', () => {
    const up = readFileSync(resolve('migrations', '202612090040_inventory_stock_count.sql'), 'utf8').split('-- Down Migration')[0]!;
    const seeded = [...up.matchAll(/\('STORE_KEEPER', '([a-z_.]+)'\)/g)].map(m => m[1]);
    expect(seeded.sort()).toEqual([...STORE_KEEPER_COUNT_CODES].sort());
    expect(missingRequirements(STORE_KEEPER_COUNT_CODES)).toEqual([]);
    expect(STORE_KEEPER_COUNT_CODES).not.toContain('count.finalise');
    expect(up).not.toMatch(/\('KITCHEN'/);
  });

  it('the Kitchen seeds (migrations 202612090020 + 202612090050 + RCP-1 202612160030) equal KITCHEN_STARTING_CODES and are closed under requires', () => {
    const seeded = seededFor('KITCHEN', ['202612090020_identity_kitchen_role.sql', '202612090050_inventory_kitchen_demand.sql',
      '202612160030_inventory_recipes_production.sql', '202612310070_inventory_wastage.sql', '202612310450_inventory_stock_adjustment.sql',
      '202612310620_inventory_closing_reconciliation.sql']);
    expect(seeded.sort()).toEqual([...KITCHEN_STARTING_CODES].sort());
    expect(missingRequirements(KITCHEN_STARTING_CODES)).toEqual([]);
  });

  it('the Store Keeper demand seed (migration 202612090050, OQ-5) equals STORE_KEEPER_DEMAND_CODES and is closed under requires', () => {
    const seeded = seededFor('STORE_KEEPER', ['202612090050_inventory_kitchen_demand.sql']);
    expect(seeded.sort()).toEqual([...STORE_KEEPER_DEMAND_CODES].sort());
    expect(missingRequirements(STORE_KEEPER_DEMAND_CODES)).toEqual([]);
  });

  it('STORE_KEEPER_STARTING_CODES is what the S2 and S3 seeds give together, closed under requires', () => {
    const seeded = seededFor('STORE_KEEPER', ['202612090040_inventory_stock_count.sql', '202612090050_inventory_kitchen_demand.sql',
      '202612310070_inventory_wastage.sql', '202612310370_inventory_purchase_demand_return.sql', '202612310450_inventory_stock_adjustment.sql',
      '202612310735_identity_store_keeper_item_create.sql']);
    expect(seeded.sort()).toEqual([...STORE_KEEPER_STARTING_CODES].sort());
    expect(missingRequirements(STORE_KEEPER_STARTING_CODES)).toEqual([]);
  });

  it('every requires list written in the 202612090050 seed steps matches the catalog', () => {
    const up = readFileSync(resolve('migrations', '202612090050_inventory_kitchen_demand.sql'), 'utf8').split('-- Down Migration')[0]!;
    const steps = [...up.matchAll(/\(\d+, '([A-Z_]+)', '([a-z_.]+)', ARRAY\[([^\]]*)\]/g)];
    expect(steps.length).toBe(15);
    for (const [, role, code, list] of steps) {
      const requires = [...list!.matchAll(/'([a-z_.]+)'/g)].map(m => m[1]);
      expect({ role, code, requires }).toEqual({ role, code, requires: [...requiredBy(code!)] });
    }
  });

  it('the migrations seed MANAGER with exactly its starting codes: every grantable code but three of Accounts (1B seed + ADR-0018 + S1 + S3 count codes + S2 requisition codes + POS-1 … Mahir 10.1)', () => {
    const seeded = seededFor('MANAGER', ['202612090003_identity_permissions.sql', '202612090010_inventory_negative_stock_transfers.sql',
      '202612090020_identity_kitchen_role.sql', '202612090040_inventory_stock_count.sql', '202612090050_inventory_kitchen_demand.sql',
      '202612120010_pos_menu_setup.sql', '202612130010_pos_orders_kds.sql', '202612140010_pos_bills_payments_shifts.sql',
      '202612150010_pos_riders_delivery.sql', '202612160030_inventory_recipes_production.sql',
      '202612200010_pos_discounts_cancels_refunds.sql', '202612310040_inventory_prices_levels.sql', '202612310070_inventory_wastage.sql',
      '202612310370_inventory_purchase_demand_return.sql', '202612310390_inventory_supplier_ledger.sql',
      '202612310400_inventory_supplier_price_list.sql', '202612310450_inventory_stock_adjustment.sql', '202612310500_accounts_ledger_core.sql', '202612310600_pos_complaints_reviews.sql', '202612310610_pos_halls_bookings.sql', '202612310650_identity_dashboard_permissions.sql', '202612310760_pos_follow_up_call.sql', '202612310900_staff_record.sql']);
    expect(seeded.sort()).toEqual([...MANAGER_STARTING_CODES].sort());
    expect(seededFor('MANAGER', ['202612310500_accounts_ledger_core.sql'])).toEqual(['accounts.entry.record']);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN', 'STATION']) expect(seededFor(role, ['202612310500_accounts_ledger_core.sql'])).toEqual([]);
  });

  it('Mahir 4.4 (contract 6): the Accountant seed equals ACCOUNTANT_STARTING_CODES, closed; never purchase.return, never an Owner-only code', () => {
    expect(seededFor('ACCOUNTANT', ['202612310390_inventory_supplier_ledger.sql', '202612310400_inventory_supplier_price_list.sql',
      '202612310500_accounts_ledger_core.sql', '202612310650_identity_dashboard_permissions.sql']).sort())
      .toEqual([...ACCOUNTANT_STARTING_CODES].sort());
    expect(missingRequirements(ACCOUNTANT_STARTING_CODES)).toEqual([]);
    expect(effectivePermissions('ACCOUNTANT', ACCOUNTANT_STARTING_CODES, [{ code: 'purchase.return', effect: 'GRANT' },
      { code: 'supplier.payment.approve', effect: 'GRANT' }])).toEqual(defaultRolePermissions('ACCOUNTANT'));
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'STATION']) expect(seededFor(role, ['202612310390_inventory_supplier_ledger.sql'])).toEqual([]);
    for (const code of ['supplier.payment.clear', 'supplier.payment.reverse']) expect(requiredBy(code)).toEqual(['supplier.payment.view']);
    expect(requiredBy('supplier.balance.total')).toEqual(['supplier.payment.record']);
    for (const code of ['supplier.payment.record', 'supplier.payment.view', 'supplier.balance.view', 'pos.report.view']) expect(requiredBy(code)).toEqual([]);
  });

  it('Mahir 4.4 Part B (contract 6): price list codes, requires, seeds; .manage only for Owner and Manager, never effective for an Accountant', () => {
    expect(PERMISSION_CATALOG.filter(d => d.group === 'Price list').map(d => [d.code, d.owner_only, [...d.requires]])).toEqual([
      ['supplier.price.view', false, ['purchase.view']], ['supplier.price.manage', false, ['supplier.price.view']],
    ]);
    expect(OWNER_MANAGER_ONLY_CODES.has('supplier.price.manage')).toBe(true);
    expect(OWNER_MANAGER_ONLY_CODES.has('supplier.price.view')).toBe(false);
    const file = ['202612310400_inventory_supplier_price_list.sql'];
    expect(seededFor('MANAGER', file).sort()).toEqual(['supplier.price.manage', 'supplier.price.view']);
    expect(seededFor('ACCOUNTANT', file)).toEqual(['supplier.price.view']);
    for (const role of ['CASHIER', 'STORE_KEEPER', 'KITCHEN', 'STATION']) expect(seededFor(role, file)).toEqual([]);
    expect(effectivePermissions('ACCOUNTANT', ACCOUNTANT_STARTING_CODES, [{ code: 'supplier.price.manage', effect: 'GRANT' }]))
      .toEqual(defaultRolePermissions('ACCOUNTANT'));
    expect(effectivePermissions('MANAGER', GRANTABLE_CODES, [{ code: 'supplier.price.view', effect: 'DENY' }]))
      .not.toContain('supplier.price.manage');
    for (const role of ['CASHIER', 'STORE_KEEPER']) expect(defaultRolePermissions(role)).not.toContain('supplier.price.view');
  });

  it('Purchaser removed (202612220010): no code of it in the catalog; its Up deletes every grant PUR-1 / PUR-2 seeded', () => {
    expect(ALL_PERMISSION_CODES.filter(code => REMOVED_PURCHASER_CODES.includes(code) || code.startsWith('purchaser.'))).toEqual([]);
    const pur = ['202612170010_purchaser_pur1.sql', '202612190010_purchaser_pur2.sql'];
    const seeded = [...new Set(['MANAGER', 'PURCHASER', 'CASHIER', 'STORE_KEEPER', 'KITCHEN', 'STATION'].flatMap(role => seededFor(role, pur)))];
    expect(seeded.sort()).toEqual([...REMOVED_PURCHASER_CODES].sort());
    const up = readFileSync(resolve('migrations', '202612220010_remove_purchaser.sql'), 'utf8').split('-- Down Migration')[0]!;
    const deletes = [...up.matchAll(/DELETE FROM (role_permission|user_permission_override) WHERE[^;]*;/g)];
    expect(deletes.map(m => m[1]).sort()).toEqual(['role_permission', 'user_permission_override']);
    for (const [statement] of deletes) {
      expect([...statement.matchAll(/'([a-z_.]+)'/g)].map(m => m[1]).sort()).toEqual([...REMOVED_PURCHASER_CODES].sort());
    }
    expect(deletes.find(m => m[1] === 'role_permission')![0]).toContain("role = 'PURCHASER'");
  });

  it('POS-2 (pos-2-contract.md 4.2): the seven codes, their groups and requires; Cashier / Station seeds = their starting codes', () => {
    const pos2 = PERMISSION_CATALOG.filter(d => ['menu.availability', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
      'kds.ticket.view', 'kds.ticket.ready'].includes(d.code));
    expect(pos2.map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['POS menu', 'menu.availability', false, ['menu.view']],
      ['POS orders', 'pos.order.view', false, []],
      ['POS orders', 'pos.order.create', false, ['menu.view', 'pos.order.view']],
      ['POS orders', 'pos.order.done', false, ['pos.order.view']],
      ['POS orders', 'pos.day.manage', false, ['pos.order.view']],
      ['Kitchen screens', 'kds.ticket.view', false, []],
      ['Kitchen screens', 'kds.ticket.ready', false, ['kds.ticket.view']],
    ]);
    const file = ['202612130010_pos_orders_kds.sql'];
    expect(seededFor('CASHIER', [...file, '202612140010_pos_bills_payments_shifts.sql', '202612150010_pos_riders_delivery.sql',
      '202612200010_pos_discounts_cancels_refunds.sql', '202612310390_inventory_supplier_ledger.sql', '202612310600_pos_complaints_reviews.sql', '202612310610_pos_halls_bookings.sql', '202612310760_pos_follow_up_call.sql']).sort())
      .toEqual([...CASHIER_STARTING_CODES].sort());
    expect(seededFor('STATION', file).sort()).toEqual([...STATION_STARTING_CODES].sort());
    expect(missingRequirements(CASHIER_STARTING_CODES)).toEqual([]);
    expect(missingRequirements(STATION_STARTING_CODES)).toEqual([]);
    expect(seededFor('STORE_KEEPER', file)).toEqual([]);
    expect(seededFor('KITCHEN', file)).toEqual([]);
  });

  it('POS-3 (pos-3-contract.md 4.1): the eleven codes, their groups and requires; Manager all, Cashier its seven, Store Keeper / Kitchen / Station none', () => {
    const pos3 = PERMISSION_CATALOG.filter(d => POS3_CODES.includes(d.code));
    expect(pos3.map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['POS payments', 'pos.shift.own', false, ['pos.order.view']],
      ['POS payments', 'pos.cash.inout', false, ['pos.shift.own']],
      ['POS payments', 'pos.payment.take', false, ['pos.order.view', 'pos.shift.own']],
      ['POS payments', 'pos.payment.credit', false, ['pos.payment.take', 'customer.view']],
      ['POS payments', 'pos.bill.reprint', false, ['pos.order.view']],
      ['POS payments', 'pos.shift.manage', false, ['pos.order.view']],
      ['POS payments', 'pos.bill.setup', false, []],
      ['Customers and credit', 'pos.credit.approve', false, ['customer.view']],
      ['Customers and credit', 'customer.view', false, []],
      ['Customers and credit', 'customer.credit.manage', false, ['customer.view']],
      ['Customers and credit', 'customer.credit.collect', false, ['customer.view', 'pos.shift.own']],
    ]);
    const file = ['202612140010_pos_bills_payments_shifts.sql'];
    expect(seededFor('MANAGER', file).sort()).toEqual([...POS3_CODES].sort());
    expect(seededFor('CASHIER', file).sort()).toEqual(['customer.credit.collect', 'customer.view', 'pos.bill.reprint', 'pos.cash.inout', 'pos.payment.credit',
      'pos.payment.take', 'pos.shift.own']);
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'STATION']) {
      expect(seededFor(role, file)).toEqual([]);
      for (const code of POS3_CODES) expect(defaultRolePermissions(role)).not.toContain(code);
    }
    expect(effectivePermissions('STATION', POS3_CODES, POS3_CODES.map(code => ({ code, effect: 'GRANT' as const })))).toEqual([]);
  });

  it('POS-4 (pos-4-contract.md 4.1): the seven codes, their groups and requires; Manager all, Cashier four (not the day-close override), others none', () => {
    const pos4 = PERMISSION_CATALOG.filter(d => POS4_CODES.includes(d.code));
    expect(pos4.map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['POS orders', 'pos.day.close.override', false, ['pos.day.manage']],
      ['Riders and delivery', 'pos.rider.view', false, ['pos.order.view']],
      ['Riders and delivery', 'pos.rider.manage', false, ['pos.rider.view']],
      ['Riders and delivery', 'pos.delivery.handover', false, ['pos.rider.view', 'pos.order.done']],
      ['Riders and delivery', 'pos.rider.receive', false, ['pos.rider.view', 'pos.payment.take']],
      ['Riders and delivery', 'pos.rider.alert', false, ['pos.rider.view']],
      ['Riders and delivery', 'pos.delivery.charge.edit', false, ['pos.order.create']],
    ]);
    const file = ['202612150010_pos_riders_delivery.sql'];
    expect(seededFor('MANAGER', file).sort()).toEqual([...POS4_CODES].sort());
    expect(seededFor('CASHIER', file).sort()).toEqual(['pos.delivery.charge.edit', 'pos.delivery.handover', 'pos.rider.receive', 'pos.rider.view']);
    expect(defaultRolePermissions('CASHIER')).not.toContain('pos.day.close.override');
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'STATION']) {
      expect(seededFor(role, file)).toEqual([]);
      for (const code of POS4_CODES) expect(defaultRolePermissions(role)).not.toContain(code);
    }
    expect(effectivePermissions('STATION', POS4_CODES, POS4_CODES.map(code => ({ code, effect: 'GRANT' as const })))).toEqual([]);
  });

  it('POS-5 (pos-5-contract.md 4.1): the ten codes, their groups and requires; Manager eight, Cashier the three request codes, two Owner-only alerts', () => {
    const pos5 = PERMISSION_CATALOG.filter(d => [...POS5_CODES, 'pos.writeoff.alert', 'pos.refund.cash_alert'].includes(d.code));
    expect(pos5.map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['POS approvals', 'pos.discount.request', false, ['pos.order.view']],
      ['POS approvals', 'pos.discount.approve', false, ['pos.order.view']],
      ['POS approvals', 'pos.cancel.request', false, ['pos.order.view']],
      ['POS approvals', 'pos.cancel.approve', false, ['pos.order.view']],
      ['POS approvals', 'pos.refund.request', false, ['pos.order.view']],
      ['POS approvals', 'pos.refund.approve', false, ['pos.order.view']],
      ['POS approvals', 'pos.refund.cash_alert', true, ['pos.order.view']],
      ['Riders and delivery', 'pos.rider.writeoff', false, ['pos.rider.view']],
      ['Riders and delivery', 'pos.writeoff.alert', true, ['pos.rider.view']],
      ['POS reports', 'pos.report.view', false, []],
    ]);
    const file = ['202612200010_pos_discounts_cancels_refunds.sql'];
    expect(seededFor('MANAGER', file).sort()).toEqual([...POS5_CODES].sort());
    expect(seededFor('CASHIER', file).sort()).toEqual(['pos.cancel.request', 'pos.discount.request', 'pos.refund.request']);
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'STATION']) {
      expect(seededFor(role, file)).toEqual([]);
      for (const code of POS5_CODES) expect(defaultRolePermissions(role)).not.toContain(code);
    }
    expect(defaultRolePermissions('MANAGER')).not.toContain('pos.writeoff.alert');
    expect(defaultRolePermissions('MANAGER')).not.toContain('pos.refund.cash_alert');
    expect(effectivePermissions('STATION', POS5_CODES, POS5_CODES.map(code => ({ code, effect: 'GRANT' as const })))).toEqual([]);
  });

  it('Mahir 9.1 (contract 4, PKQ-193): the four codes, their requires; Manager and Cashier get them, nobody else, a STATION never', () => {
    expect(PERMISSION_CATALOG.filter(d => FEEDBACK_CODES.includes(d.code)).map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['Complaints and reviews', 'complaint.view', false, ['pos.order.view', 'customer.view']],
      ['Complaints and reviews', 'complaint.manage', false, ['complaint.view']],
      ['Complaints and reviews', 'review.view', false, ['pos.order.view', 'customer.view']],
      ['Complaints and reviews', 'review.manage', false, ['review.view']],
    ]);
    const file = ['202612310600_pos_complaints_reviews.sql'];
    for (const role of ['MANAGER', 'CASHIER']) expect(seededFor(role, file).sort()).toEqual([...FEEDBACK_CODES].sort());
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'ACCOUNTANT', 'STATION']) {
      expect(seededFor(role, file)).toEqual([]);
      for (const code of FEEDBACK_CODES) expect(defaultRolePermissions(role)).not.toContain(code);
    }
    expect(effectivePermissions('STATION', FEEDBACK_CODES, FEEDBACK_CODES.map(code => ({ code, effect: 'GRANT' as const })))).toEqual([]);
  });

  it('CRM-3 (contract 2, PKQ-366): Manager both, Cashier only his own calls; managing stays with Owner and Manager, a STATION never', () => {
    const codes = ['crm.followup.view', 'crm.followup.manage'];
    expect(PERMISSION_CATALOG.filter(d => codes.includes(d.code)).map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['Customers and credit', 'crm.followup.view', false, ['customer.view']],
      ['Customers and credit', 'crm.followup.manage', false, ['crm.followup.view']],
    ]);
    const file = ['202612310760_pos_follow_up_call.sql'];
    expect(seededFor('MANAGER', file).sort()).toEqual([...codes].sort());
    expect(seededFor('CASHIER', file)).toEqual(['crm.followup.view']);
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'ACCOUNTANT', 'STATION']) expect(seededFor(role, file)).toEqual([]);
    const all = [...codes, 'customer.view'];
    const granted = (role: string) => effectivePermissions(role, all, all.map(code => ({ code, effect: 'GRANT' as const })));
    expect(granted('MANAGER')).toEqual(expect.arrayContaining(codes));
    expect(granted('CASHIER')).toContain('crm.followup.view');
    expect(granted('CASHIER')).not.toContain('crm.followup.manage');
    for (const code of codes) expect(granted('STATION')).not.toContain(code);
  });

  it('Mahir 9.2 (contract 6, PKQ-236): the two codes, their requires; Manager and Cashier get them, nobody else, a STATION never', () => {
    expect(PERMISSION_CATALOG.filter(d => BOOKING_CODES.includes(d.code)).map(d => [d.group, d.code, d.owner_only, [...d.requires]])).toEqual([
      ['Tables and bookings', 'booking.view', false, ['pos.order.view']],
      ['Tables and bookings', 'booking.manage', false, ['booking.view']],
    ]);
    const file = ['202612310610_pos_halls_bookings.sql'];
    for (const role of ['MANAGER', 'CASHIER']) expect(seededFor(role, file).sort()).toEqual([...BOOKING_CODES].sort());
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'ACCOUNTANT', 'STATION']) {
      expect(seededFor(role, file)).toEqual([]);
      for (const code of BOOKING_CODES) expect(defaultRolePermissions(role)).not.toContain(code);
    }
    expect(effectivePermissions('STATION', BOOKING_CODES, BOOKING_CODES.map(code => ({ code, effect: 'GRANT' as const })))).toEqual([]);
  });

  it('STATION (4.3 point 1): effective permissions keep only kds.* codes, whatever the role list or a GRANT says', () => {
    expect(effectivePermissions('STATION', [...GRANTABLE_CODES], [])).toEqual(['kds.ticket.view', 'kds.ticket.ready']);
    expect(effectivePermissions('STATION', ['kds.ticket.view'], [{ code: 'menu.view', effect: 'GRANT' }, { code: 'kds.ticket.ready', effect: 'GRANT' }]))
      .toEqual(['kds.ticket.view', 'kds.ticket.ready']);
    expect(effectivePermissions('STATION', ['kds.ticket.ready'], [])).toEqual([]);
    expect(effectivePermissions('CASHIER', ['menu.view', 'kds.ticket.view'], [])).toEqual(['menu.view', 'kds.ticket.view']);
  });

  it('POS-1: the four codes in their groups with the contract labels; Manager starts with them, Store Keeper and Kitchen do not', () => {
    const pos = PERMISSION_CATALOG.filter(d => ['menu.view', 'menu.manage', 'menu.price', 'pos.setup'].includes(d.code));
    expect(pos.map(d => [d.group, d.code, d.owner_only])).toEqual([
      ['POS menu', 'menu.view', false], ['POS menu', 'menu.manage', false], ['POS menu', 'menu.price', false], ['POS setup', 'pos.setup', false],
    ]);
    expect(pos.map(d => d.label)).toEqual([
      'See the menu, deals, add-ons, prices and departments',
      "Create and edit categories, items, sizes, add-ons and deals; switch them on or off; set an item's department",
      'Set and change prices of sizes, deals and add-ons; see price history',
      'Departments, POS counters and tables',
    ]);
    for (const code of ['menu.view', 'menu.manage', 'menu.price', 'pos.setup']) {
      expect(defaultRolePermissions('MANAGER')).toContain(code);
      expect(defaultRolePermissions('STORE_KEEPER')).not.toContain(code);
      expect(defaultRolePermissions('KITCHEN')).not.toContain(code);
    }
    const seeded = seededFor('MANAGER', ['202612120010_pos_menu_setup.sql']);
    expect(seeded.sort()).toEqual(['menu.manage', 'menu.price', 'menu.view', 'pos.setup']);
    expect(seededFor('STORE_KEEPER', ['202612120010_pos_menu_setup.sql'])).toEqual([]);
    expect(seededFor('KITCHEN', ['202612120010_pos_menu_setup.sql'])).toEqual([]);
  });

  it('requires: only existing grantable codes, no cycles, ADR table, Manager seed closed', () => {
    for (const definition of PERMISSION_CATALOG) {
      for (const required of definition.requires) {
        expect(ALL_PERMISSION_CODES).toContain(required);
        expect(OWNER_ONLY_CODES.has(required)).toBe(false);
      }
      // No cycles: a code never (transitively) requires itself.
      const reachable = new Set<string>();
      const visit = (c: string) => { for (const r of requiredBy(c)) if (!reachable.has(r)) { reachable.add(r); visit(r); } };
      visit(definition.code);
      expect(reachable.has(definition.code)).toBe(false);
    }
    expect(requiredBy('receipt.create')).toEqual(['receipt.view', 'po.view']);
    expect(requiredBy('pack_variant.view')).toEqual(['item.view', 'brand.view', 'uom.view']);
    expect(requiredBy('stock.view')).toEqual(['location.view', 'item.view']);
    expect(requiredBy('purchase.view')).toEqual(['supplier.view', 'item.view', 'pack_variant.view']);
    expect(requiredBy('po.view')).toEqual(['supplier.view', 'item.view', 'pack_variant.view']);
    expect(requiredBy('receipt.view')).toEqual(['supplier.view', 'item.view', 'location.view', 'pack_variant.view']);
    expect(requiredBy('stock.negative.view')).toEqual(['stock.view']);
    expect(requiredBy('transfer.receive_excess')).toEqual(['transfer.receive']);
    expect(requiredBy('requisition.view')).toEqual(['location.view', 'item.view']);
    expect(requiredBy('requisition.fulfil')).toEqual(['requisition.view', 'transfer.send']);
    for (const code of ['requisition.create', 'requisition.approve', 'requisition.cancel']) expect(requiredBy(code)).toEqual(['requisition.view']);
    expect(requiredBy('count.view')).toEqual(['location.view', 'item.view']);
    expect(requiredBy('count.enter')).toEqual(['count.view']);
    expect(requiredBy('count.finalise')).toEqual(['count.view', 'stock.view']);
    // POS-1 (pos-1-contract.md section 4).
    expect(requiredBy('menu.manage')).toEqual(['menu.view']);
    expect(requiredBy('menu.price')).toEqual(['menu.view']);
    expect(requiredBy('menu.view')).toEqual([]);
    expect(requiredBy('pos.setup')).toEqual([]);
    // POS-2 (pos-2-contract.md 4.2).
    expect(requiredBy('pos.order.create')).toEqual(['menu.view', 'pos.order.view']);
    for (const code of ['pos.order.done', 'pos.day.manage']) expect(requiredBy(code)).toEqual(['pos.order.view']);
    expect(requiredBy('menu.availability')).toEqual(['menu.view']);
    expect(requiredBy('kds.ticket.ready')).toEqual(['kds.ticket.view']);
    // RCP-1 / PRD-0 (rcp-1-prd-0-contract.md 4.1).
    expect(requiredBy('recipe.view')).toEqual(['item.view']);
    expect(requiredBy('recipe.manage')).toEqual(['recipe.view', 'pack_variant.view']);
    expect(requiredBy('recipe.approve')).toEqual(['recipe.view']);
    expect(requiredBy('production.batch.view')).toEqual(['location.view', 'item.view']);
    expect(requiredBy('production.batch.record')).toEqual(['production.batch.view']);
    // Mahir 5.5 (mahir-5.5-wastage-contract.md 2).
    expect(requiredBy('wastage.view')).toEqual(['location.view', 'item.view']);
    for (const code of ['wastage.record', 'wastage.approve']) expect(requiredBy(code)).toEqual(['wastage.view']);
    // Mahir 4.1 (contract D-8).
    expect(requiredBy('item.cost.view')).toEqual(['item.view']);
    expect(requiredBy('stock.level.alert')).toEqual(['stock.view']);
        // Mahir 4.3 (contract B-6).
    expect(requiredBy('purchase.demand.view')).toEqual(['item.view', 'location.view']);
    expect(requiredBy('purchase.demand.create')).toEqual(['purchase.demand.view']);
    expect(requiredBy('purchase.return')).toEqual(['receipt.view', 'purchase.view']);
    // Mahir 4.6 (mahir-4.6-adjustment-contract.md 6).
    expect(requiredBy('stock.adjust.request')).toEqual(['item.view', 'location.view']);
    expect(requiredBy('stock.adjust.reason.manage')).toEqual(['stock.view']);
    // Mahir 4.7 (mahir-4.7-closing-contract.md 6).
    expect(requiredBy('count.reason.manage')).toEqual(['count.view']);
    expect(PERMISSION_CATALOG.filter(d => d.requires.length > 0)).toHaveLength(95);
    expect(missingRequirements(GRANTABLE_CODES)).toEqual([]);
    expect(closeUnderRequirements(GRANTABLE_CODES)).toEqual([...GRANTABLE_CODES]);
    expect(defaultRolePermissions('MANAGER')).toEqual(MANAGER_STARTING_CODES);
    // Mahir 10.1 (contract 7): the Accounts codes need no other code.
    for (const code of ALL_PERMISSION_CODES.filter(c => c.startsWith('accounts.'))) expect(requiredBy(code)).toEqual([]);
  });

  it('closure: a DENY of item.view drops everything that needs it', () => {
    const effective = effectivePermissions('MANAGER', GRANTABLE_CODES, [{ code: 'item.view', effect: 'DENY' }]);
    for (const dropped of ['item.view', 'item.create', 'item.edit', 'pack_variant.view', 'pack_variant.manage', 'purchase.view', 'purchase.record',
      'po.view', 'po.manage', 'receipt.view', 'receipt.create', 'stock.view', 'stock.opening', 'stock.adjust',
      'transfer.view', 'transfer.send', 'transfer.receive', 'transfer.cancel']) {
      expect(effective).not.toContain(dropped);
    }
    // POS-1 codes need nothing from Inventory and stay.
    expect(effective).toEqual(['uom.view', 'uom.manage', 'brand.view', 'brand.manage', 'supplier.view', 'supplier.manage', ...LEDGER_CODES, 'location.view',
      'location.manage', ...POS_CODES, ...ACCOUNTS_CODES, 'dashboard.view', 'dashboard.supplier.view', 'staff.view', 'staff.manage', 'activity.view']);
  });

  it('closure: GRANT receipt.create alone gives nothing; with its requirements it is effective', () => {
    expect(effectivePermissions('STORE_KEEPER', [], [{ code: 'receipt.create', effect: 'GRANT' }])).toEqual([]);
    expect(effectivePermissions('STORE_KEEPER', [], [{ code: 'receipt.create', effect: 'GRANT' }, { code: 'receipt.view', effect: 'GRANT' }])).toEqual([]);
    const withoutPacks = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view'];
    expect(effectivePermissions('STORE_KEEPER', [], withoutPacks.map(code => ({ code, effect: 'GRANT' as const }))))
      .toEqual(['item.view', 'supplier.view', 'location.view']);
    const grants = [...withoutPacks, 'pack_variant.view', 'brand.view', 'uom.view'];
    expect(effectivePermissions('STORE_KEEPER', [], grants.map(code => ({ code, effect: 'GRANT' as const }))))
      .toEqual(['item.view', 'uom.view', 'brand.view', 'pack_variant.view', 'supplier.view', 'po.view', 'receipt.view', 'receipt.create', 'location.view']);
    expect(missingRequirements(['receipt.create', 'receipt.view'])).toEqual([
      { code: 'receipt.view', requires: ['supplier.view', 'item.view', 'location.view', 'pack_variant.view'] },
      { code: 'receipt.create', requires: ['po.view'] },
    ]);
  });

  it('effective = (role ∪ GRANT) − DENY; Owner always everything; Owner-only never for others', () => {
    expect(effectivePermissions('STORE_KEEPER', ['item.view'], [{ code: 'supplier.view', effect: 'GRANT' }, { code: 'item.view', effect: 'DENY' }]))
      .toEqual(['supplier.view']);
    expect(effectivePermissions('MANAGER', ['stock.adjust', 'item.view'], [])).toEqual(['item.view']);
    expect(effectivePermissions('MANAGER', ['stock.adjust', 'stock.view', 'location.view', 'item.view'], [])).toEqual(['item.view', 'location.view', 'stock.view', 'stock.adjust']);
    expect(effectivePermissions('OWNER', [], [{ code: 'item.view', effect: 'DENY' }])).toEqual(ALL_PERMISSION_CODES);
    expect(effectivePermissions('MANAGER', ['users.manage'], [{ code: 'supplier.deactivate', effect: 'GRANT' }])).toEqual([]);
  });

  it('requirePermission: 401 without context; fail closed without a permission set, whatever the role; the set when present', () => {
    expect(() => requirePermission(null, 'item.view')).toThrow(expect.objectContaining({ status: 401, code: 'UNAUTHENTICATED' }));
    for (const role of ['OWNER', 'MANAGER', 'STORE_KEEPER']) {
      const bare = { userId: 'u', role, branchId: 'b' };
      expect(hasPermission(bare, 'item.view')).toBe(false);
      expect(() => requirePermission(bare, 'item.view')).toThrow(expect.objectContaining({ status: 403, code: 'FORBIDDEN' }));
    }
    const manager = withRoleDefaults({ userId: 'm', role: 'MANAGER', branchId: 'b' });
    expect(requirePermission(manager, 'item.view')).toEqual(manager);
    expect(() => requirePermission(manager, 'supplier.deactivate')).toThrow(expect.objectContaining({ status: 403, code: 'FORBIDDEN' }));
    // Owner 2026-12-30 (PKQ-325): the Store Keeper adds a stock item and never changes one.
    expect(requirePermission(withRoleDefaults({ userId: 'k', role: 'STORE_KEEPER', branchId: 'b' }), 'item.create').userId).toBe('k');
    expect(() => requirePermission(withRoleDefaults({ userId: 'k', role: 'STORE_KEEPER', branchId: 'b' }), 'item.edit')).toThrow(expect.objectContaining({ status: 403 }));
    expect(requirePermission(withRoleDefaults({ userId: 'o', role: 'OWNER', branchId: 'b' }), 'users.manage').userId).toBe('o');
    const keeper = { userId: 'k', role: 'STORE_KEEPER', branchId: 'b', permissions: new Set(['receipt.create']) };
    expect(hasPermission(keeper, 'receipt.create')).toBe(true);
    expect(() => requirePermission({ ...manager, permissions: new Set<string>() }, 'item.view')).toThrow(expect.objectContaining({ status: 403 }));
    expect(() => requirePermission(manager, 'not.a_code')).toThrow(/Unknown permission/);
  });
});

/** Every Inventory route and the code it needs (a list = any one of them). */
const LINE_ID = '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10';
const REVERSAL_ID = '5d2f9b63-7b1a-4b60-8b54-2a8e3c7daf21';
/** `code`: one code, or a list of which any one is enough; with `all` every code of the list is needed. */
const INVENTORY_ROUTES: { method: 'GET' | 'POST' | 'PATCH' | 'PUT'; url: string; code: string | string[]; all?: true }[] = [
  { method: 'GET', url: '/api/inventory/items', code: 'item.view' },
  { method: 'GET', url: `/api/inventory/items/${ID}`, code: 'item.view' },
  { method: 'POST', url: '/api/inventory/items', code: 'item.create' },
  { method: 'PATCH', url: `/api/inventory/items/${ID}`, code: 'item.edit' },
  // Mahir 4.1 (contract 5.1, 5.3, 5.4).
  { method: 'GET', url: `/api/inventory/items/${ID}/cost-history`, code: 'item.cost.view' },
  { method: 'GET', url: '/api/inventory/item-categories', code: 'item.view' },
  { method: 'POST', url: '/api/inventory/item-categories', code: 'item.edit' },
  { method: 'PATCH', url: `/api/inventory/item-categories/${ID}`, code: 'item.edit' },
  { method: 'GET', url: '/api/inventory/reorder-list', code: ['stock.view', 'po.view'], all: true },
  { method: 'GET', url: '/api/inventory/uoms', code: 'uom.view' },
  { method: 'POST', url: '/api/inventory/uoms', code: 'uom.manage' },
  { method: 'PATCH', url: `/api/inventory/uoms/${ID}`, code: 'uom.manage' },
  { method: 'GET', url: '/api/inventory/brands', code: 'brand.view' },
  { method: 'POST', url: '/api/inventory/brands', code: 'brand.manage' },
  { method: 'PATCH', url: `/api/inventory/brands/${ID}`, code: 'brand.manage' },
  { method: 'GET', url: '/api/inventory/pack-variants', code: 'pack_variant.view' },
  { method: 'POST', url: '/api/inventory/pack-variants', code: 'pack_variant.manage' },
  { method: 'PATCH', url: `/api/inventory/pack-variants/${ID}`, code: 'pack_variant.manage' },
  { method: 'GET', url: '/api/inventory/suppliers', code: 'supplier.view' },
  { method: 'POST', url: '/api/inventory/suppliers', code: 'supplier.manage' },
  { method: 'PATCH', url: `/api/inventory/suppliers/${ID}`, code: 'supplier.manage' },
  { method: 'GET', url: '/api/inventory/purchases', code: 'purchase.view' },
  { method: 'GET', url: '/api/inventory/purchases/rate-comparison', code: 'purchase.view' },
  { method: 'POST', url: '/api/inventory/purchases', code: 'purchase.record' },
  { method: 'GET', url: '/api/inventory/purchase-orders', code: 'po.view' },
  { method: 'GET', url: `/api/inventory/purchase-orders/${ID}`, code: 'po.view' },
  { method: 'POST', url: '/api/inventory/purchase-orders', code: 'po.manage' },
  { method: 'PATCH', url: `/api/inventory/purchase-orders/${ID}`, code: 'po.manage' },
  { method: 'POST', url: `/api/inventory/purchase-orders/${ID}/cancel`, code: 'po.manage' },
  { method: 'POST', url: `/api/inventory/purchase-orders/${ID}/close`, code: 'po.manage' },
  { method: 'GET', url: '/api/inventory/receipts', code: 'receipt.view' },
  { method: 'GET', url: `/api/inventory/receipts/${ID}`, code: 'receipt.view' },
  { method: 'POST', url: '/api/inventory/receipts', code: 'receipt.create' },
  // Mahir 4.2 (D-8): the bills list. The bill file routes (own plugin) are covered in mahir-4.2-files-postgres.test.ts.
  { method: 'GET', url: '/api/inventory/purchase-bills', code: ['receipt.view', 'purchase.view'], all: true },
  // Mahir 10.4a: the accounts to choose from for the money given at receiving.
  { method: 'GET', url: '/api/inventory/purchase-bills/payment-accounts', code: ['receipt.create', 'purchase.view'], all: true },
  { method: 'GET', url: '/api/inventory/locations', code: 'location.view' },
  { method: 'POST', url: '/api/inventory/locations', code: 'location.manage' },
  { method: 'PATCH', url: `/api/inventory/locations/${ID}`, code: 'location.manage' },
  { method: 'GET', url: '/api/inventory/stock/balances', code: 'stock.view' },
  { method: 'GET', url: '/api/inventory/stock/movements', code: 'stock.view' },
  { method: 'POST', url: '/api/inventory/stock/opening', code: 'stock.opening' },
  { method: 'POST', url: '/api/inventory/stock/adjustments', code: 'stock.adjust' },
  { method: 'GET', url: '/api/stock/negative-balances', code: 'stock.negative.view' },
  { method: 'GET', url: '/api/inventory/transfers', code: 'transfer.view' },
  { method: 'GET', url: `/api/inventory/transfers/${ID}`, code: 'transfer.view' },
  { method: 'POST', url: '/api/inventory/transfers', code: 'transfer.send' },
  { method: 'POST', url: `/api/inventory/transfers/${ID}/receive`, code: 'transfer.receive' },
  { method: 'POST', url: `/api/inventory/transfers/${ID}/cancel`, code: 'transfer.cancel' },
  { method: 'GET', url: '/api/inventory/requisitions', code: 'requisition.view' },
  { method: 'GET', url: `/api/inventory/requisitions/${ID}`, code: 'requisition.view' },
  // Mahir 4.5 (mahir-4.5-issuance-contract.md 4.1 – 4.3, 4.5). "Mera stock" is role-gated (STATION), not mapped: see below.
  { method: 'GET', url: '/api/inventory/transfers/by-item', code: 'transfer.view' },
  { method: 'GET', url: '/api/inventory/transfers/by-pair', code: 'transfer.view' },
  { method: 'GET', url: '/api/inventory/transfers/export.csv', code: 'transfer.view' },
  { method: 'GET', url: '/api/inventory/requisitions/pending-lines', code: 'requisition.view' },
  { method: 'GET', url: '/api/inventory/requisitions/pending-lines/export.csv', code: 'requisition.view' },
  { method: 'GET', url: '/api/inventory/reports/department-stock?location_id=3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10', code: 'stock.view' },
  { method: 'GET', url: '/api/inventory/reports/department-stock/export.csv?location_id=3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10', code: 'stock.view' },
  { method: 'GET', url: `/api/inventory/station-stock-categories/${ID}`, code: 'pos.setup' },
  { method: 'PUT', url: `/api/inventory/station-stock-categories/${ID}`, code: 'pos.setup' },
  { method: 'POST', url: '/api/inventory/requisitions', code: 'requisition.create' },
  { method: 'POST', url: `/api/inventory/requisitions/${ID}/decisions`, code: 'requisition.approve' },
  { method: 'POST', url: `/api/inventory/requisitions/${ID}/send`, code: 'requisition.fulfil' },
  { method: 'POST', url: `/api/inventory/requisitions/${ID}/close-lines`, code: 'requisition.fulfil' },
  // The creator with requisition.create, or requisition.cancel (the creator check is in the repository).
  { method: 'POST', url: `/api/inventory/requisitions/${ID}/cancel`, code: ['requisition.create', 'requisition.cancel'] },
  { method: 'GET', url: '/api/inventory/counts', code: 'count.view' },
  { method: 'GET', url: `/api/inventory/counts/${ID}`, code: 'count.view' },
  { method: 'GET', url: '/api/inventory/counts/pending-transfers', code: 'count.enter' },
  { method: 'POST', url: '/api/inventory/counts', code: 'count.enter' },
  { method: 'POST', url: `/api/inventory/counts/${ID}/lines`, code: 'count.enter' },
  { method: 'PUT', url: `/api/inventory/counts/${ID}/entries`, code: 'count.enter' },
  { method: 'POST', url: `/api/inventory/counts/${ID}/submit`, code: 'count.enter' },
  { method: 'GET', url: `/api/inventory/counts/${ID}/lines/${LINE_ID}/movements`, code: 'count.finalise' },
  { method: 'POST', url: `/api/inventory/counts/${ID}/send-back`, code: 'count.finalise' },
  { method: 'POST', url: `/api/inventory/counts/${ID}/finalise`, code: 'count.finalise' },
  { method: 'POST', url: `/api/inventory/counts/${ID}/cancel`, code: 'count.finalise' },
  // Mahir 4.7 (mahir-4.7-closing-contract.md 5).
  { method: 'GET', url: '/api/inventory/counts/export.csv', code: 'count.view' },
  { method: 'GET', url: '/api/inventory/counts/reasons', code: 'count.view' },
  { method: 'POST', url: '/api/inventory/counts/reasons', code: 'count.reason.manage' },
  { method: 'PATCH', url: `/api/inventory/counts/reasons/${ID}`, code: 'count.reason.manage' },
  { method: 'GET', url: '/api/inventory/counts/daily-list', code: 'count.view' },
  { method: 'PUT', url: '/api/inventory/counts/daily-list', code: 'count.finalise' },
  { method: 'GET', url: '/api/inventory/counts/day', code: 'count.finalise' },
  { method: 'GET', url: '/api/inventory/counts/day/export.csv', code: 'count.finalise' },
  { method: 'PUT', url: `/api/inventory/counts/${ID}/reasons`, code: 'count.finalise' },
  // RCP-1 recipes (rcp-1-prd-0-contract.md 8.3, 8.4).
  { method: 'GET', url: '/api/inventory/recipes', code: 'recipe.view' },
  { method: 'GET', url: '/api/inventory/recipes/summary', code: 'recipe.view' },
  { method: 'GET', url: `/api/inventory/recipes/${ID}`, code: 'recipe.view' },
  { method: 'PUT', url: `/api/inventory/recipes/${ID}`, code: 'recipe.manage' },
  { method: 'GET', url: `/api/inventory/recipes/${ID}/versions`, code: 'recipe.view' },
  // Mahir 5.3 batch recipes (mahir-5.3-batch-recipe-contract.md 3).
  { method: 'GET', url: `/api/inventory/batch-recipes/${ID}`, code: 'recipe.view' },
  { method: 'PUT', url: `/api/inventory/batch-recipes/${ID}`, code: 'recipe.manage' },
  { method: 'GET', url: `/api/inventory/batch-recipes/${ID}/versions`, code: 'recipe.view' },
  // Mahir 5.2: recipe groups and the group of a recipe (no approval).
  { method: 'GET', url: '/api/inventory/recipe-groups', code: 'recipe.view' },
  { method: 'POST', url: '/api/inventory/recipe-groups', code: 'recipe.manage' },
  { method: 'PATCH', url: `/api/inventory/recipe-groups/${ID}`, code: 'recipe.manage' },
  { method: 'PUT', url: `/api/inventory/recipes/${ID}/group`, code: 'recipe.manage' },
  { method: 'PUT', url: `/api/inventory/batch-recipes/${ID}/group`, code: 'recipe.manage' },
  { method: 'GET', url: `/api/inventory/recipe-versions/${ID}`, code: 'recipe.view' },
  { method: 'POST', url: `/api/inventory/recipe-versions/${ID}/decision`, code: 'recipe.approve' },
  { method: 'POST', url: `/api/inventory/recipe-versions/${ID}/withdraw`, code: 'recipe.manage' },
  // Every change with recipe.approve (Owner), only his own with recipe.manage.
  { method: 'GET', url: '/api/inventory/recipe-changes', code: ['recipe.approve', 'recipe.manage'] },
  { method: 'GET', url: '/api/inventory/recipe-rates', code: ['recipe.view', 'purchase.view'], all: true },
  // Mahir 5.4 production (mahir-5.4-production-contract.md 4; replaces PRD-0's batch routes).
  { method: 'GET', url: '/api/inventory/productions', code: 'production.batch.view' },
  { method: 'GET', url: `/api/inventory/productions/${ID}`, code: 'production.batch.view' },
  { method: 'GET', url: '/api/inventory/production-items', code: 'production.batch.record' },
  { method: 'GET', url: '/api/inventory/production-plan', code: 'production.batch.record' },
  { method: 'POST', url: '/api/inventory/productions', code: 'production.batch.record' },
  { method: 'PUT', url: `/api/inventory/productions/${ID}`, code: 'production.batch.record' },
  { method: 'POST', url: `/api/inventory/productions/${ID}/finalize`, code: 'production.batch.record' },
  { method: 'POST', url: `/api/inventory/productions/${ID}/cancel`, code: 'production.batch.record' },
  { method: 'POST', url: `/api/inventory/productions/${ID}/reverse`, code: 'production.batch.record' },
  // POS-6 (pos-6-contract.md 7.1, 7.2)
  { method: 'GET', url: '/api/inventory/sales-without-recipe', code: 'recipe.view' },
  { method: 'GET', url: '/api/inventory/sales-usage', code: 'stock.view' },
  // Mahir 5.5 wastage (mahir-5.5-wastage-contract.md 4).
  { method: 'GET', url: '/api/inventory/wastage', code: 'wastage.view' },
  { method: 'GET', url: '/api/inventory/wastage/summary', code: 'wastage.view' },
  { method: 'GET', url: '/api/inventory/wastage/export.csv', code: 'wastage.view' },
  { method: 'GET', url: '/api/inventory/wastage/preview', code: ['wastage.record', 'wastage.approve'] },
  { method: 'GET', url: `/api/inventory/wastage/${ID}`, code: 'wastage.view' },
  { method: 'POST', url: '/api/inventory/wastage', code: 'wastage.record' },
  { method: 'POST', url: `/api/inventory/wastage/${ID}/decision`, code: 'wastage.approve' },
  // Mahir 4.3 purchase demands and returns (mahir-4.3-purchase-demand-return-contract.md 5.1, 5.3).
  { method: 'POST', url: '/api/inventory/purchase-demands', code: 'purchase.demand.create' },
  { method: 'GET', url: '/api/inventory/purchase-demands', code: 'purchase.demand.view' },
  { method: 'GET', url: '/api/inventory/purchase-demands/item-levels', code: ['stock.view', 'purchase.demand.create'] },
  { method: 'GET', url: `/api/inventory/purchase-demands/${ID}`, code: 'purchase.demand.view' },
  { method: 'POST', url: `/api/inventory/purchase-demands/${ID}/cancel`, code: ['purchase.demand.create', 'po.manage'] },
  { method: 'POST', url: `/api/inventory/purchase-demands/${ID}/lines/${LINE_ID}/reject`, code: ['po.manage', 'purchase.demand.view'], all: true },
  { method: 'GET', url: '/api/inventory/purchase-returns/draft', code: 'purchase.return' },
  { method: 'POST', url: '/api/inventory/purchase-returns', code: 'purchase.return' },
  { method: 'GET', url: '/api/inventory/purchase-returns', code: ['receipt.view', 'purchase.view'], all: true },
  { method: 'GET', url: `/api/inventory/purchase-returns/${ID}`, code: ['receipt.view', 'purchase.view'], all: true },
  // Mahir 4.4 supplier ledger (mahir-4.4-supplier-ledger-contract.md 5).
  { method: 'GET', url: '/api/inventory/supplier-payments/options', code: 'supplier.payment.record' },
  { method: 'GET', url: '/api/inventory/supplier-payments', code: ['supplier.payment.view', 'supplier.payment.record'] },
  { method: 'GET', url: '/api/inventory/supplier-payments/export.csv', code: 'supplier.payment.view' },
  { method: 'GET', url: `/api/inventory/supplier-payments/${ID}`, code: ['supplier.payment.view', 'supplier.payment.record'] },
  { method: 'POST', url: '/api/inventory/supplier-payments', code: 'supplier.payment.record' },
  { method: 'POST', url: `/api/inventory/supplier-payments/${ID}/decision`, code: 'supplier.payment.approve' },
  { method: 'POST', url: `/api/inventory/supplier-payments/${ID}/reversal`, code: 'supplier.payment.reverse' },
  { method: 'POST', url: `/api/inventory/supplier-payments/${ID}/reversal/${REVERSAL_ID}/decision`, code: 'supplier.payment.approve' },
  { method: 'POST', url: `/api/inventory/supplier-payments/${ID}/cheque`, code: 'supplier.payment.clear' },
  { method: 'POST', url: `/api/inventory/supplier-payments/receiving/${ID}/cheque`, code: 'supplier.payment.clear' },
  { method: 'GET', url: '/api/inventory/supplier-balances', code: 'supplier.balance.view' },
  { method: 'GET', url: '/api/inventory/supplier-balances/export.csv', code: 'supplier.balance.view' },
  { method: 'GET', url: `/api/inventory/supplier-balances/${ID}/total`, code: ['supplier.balance.total', 'supplier.balance.view'] },
  { method: 'GET', url: `/api/inventory/supplier-balances/${ID}/statement`, code: 'supplier.balance.view' },
  { method: 'GET', url: `/api/inventory/supplier-balances/${ID}/statement.csv`, code: 'supplier.balance.view' },
  { method: 'GET', url: `/api/inventory/supplier-balances/${ID}/opening`, code: 'supplier.balance.view' },
  { method: 'POST', url: `/api/inventory/supplier-balances/${ID}/opening`, code: 'supplier.opening.manage' },
  // Mahir 4.4 Part B (contract 4).
  { method: 'GET', url: '/api/inventory/supplier-prices', code: 'supplier.price.view' },
  { method: 'GET', url: '/api/inventory/supplier-prices/export.csv', code: 'supplier.price.view' },
  { method: 'GET', url: '/api/inventory/supplier-prices/history', code: 'supplier.price.view' },
  { method: 'GET', url: '/api/inventory/supplier-prices/in-force', code: 'supplier.price.view' },
  { method: 'POST', url: '/api/inventory/supplier-prices', code: 'supplier.price.manage' },
  { method: 'GET', url: '/api/inventory/purchases/rate-comparison/export.csv', code: 'purchase.view' },
  // Mahir 4.6 stock adjustment (mahir-4.6-adjustment-contract.md 5, 6).
  { method: 'GET', url: '/api/inventory/stock-adjustments/reasons', code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'POST', url: '/api/inventory/stock-adjustments/reasons', code: 'stock.adjust.reason.manage' },
  { method: 'PATCH', url: `/api/inventory/stock-adjustments/reasons/${ID}`, code: 'stock.adjust.reason.manage' },
  { method: 'GET', url: '/api/inventory/stock-adjustments', code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'GET', url: '/api/inventory/stock-adjustments/lines', code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'GET', url: '/api/inventory/stock-adjustments/summary', code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'GET', url: '/api/inventory/stock-adjustments/export.csv', code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'GET', url: `/api/inventory/stock-adjustments/${ID}`, code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'POST', url: '/api/inventory/stock-adjustments', code: ['stock.adjust', 'stock.adjust.request'] },
  { method: 'POST', url: `/api/inventory/stock-adjustments/${ID}/approve`, code: 'stock.adjust' },
  { method: 'POST', url: `/api/inventory/stock-adjustments/${ID}/reject`, code: 'stock.adjust' },
  // Mahir 5.6 expiry labels (mahir-5.6-expiry-label-contract.md 2, 4; D-1).
  { method: 'GET', url: '/api/inventory/settings', code: ['production.batch.view', 'item.edit'] },
  { method: 'PATCH', url: '/api/inventory/settings', code: 'item.edit' },
];
const routeAllows = (route: { code: string | string[]; all?: true }, granted: Set<string>) => {
  const codes = Array.isArray(route.code) ? route.code : [route.code];
  return route.all ? codes.every(code => granted.has(code)) : codes.some(code => granted.has(code));
};
/** Routes an Owner-only code guards (RCP-1: the recipe decision, recipe.approve). */
const ownerOnlyRoute = (route: { code: string | string[] }) => !Array.isArray(route.code) && OWNER_ONLY_CODES.has(route.code);

async function setup() {
  const ctx = identityApp();
  apps.push(ctx.app);
  const owner = addUser(ctx.repository, passwordHash, { username: 'owner.one' });
  const manager = addUser(ctx.repository, passwordHash, { username: 'manager.one', role: 'MANAGER' });
  const keeper = addUser(ctx.repository, passwordHash, { username: 'keeper.one', role: 'STORE_KEEPER' });
  const tokenFor = async (username: string) => {
    const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
    expect(response.statusCode).toBe(200);
    return { authorization: `Bearer ${response.json().access_token}` };
  };
  return { ...ctx, owner, manager, keeper, tokenFor };
}

describe('Inventory enforcement', () => {
  it('maps every Inventory route registered in src/inventory/api, and uses every grantable code', () => {
    const dir = resolve('src/inventory/api');
    const registered = new Set<string>();
    for (const file of readdirSync(dir)) {
      const source = readFileSync(resolve(dir, file), 'utf8');
      for (const match of source.matchAll(/app\.(get|post|patch|put|delete)(?:<[^>]*>)?\('([^']+)'/g)) {
        registered.add(`${match[1]!.toUpperCase()} ${match[2]}`);
      }
      // A branch named list (Mahir 5.2, item categories and recipe groups): GET and POST at the path, PATCH at path/:id.
      for (const match of source.matchAll(/registerBranchNamedListRoutes\(app, '([^']+)'/g)) {
        for (const route of [`GET ${match[1]}`, `POST ${match[1]}`, `PATCH ${match[1]}/:id`]) registered.add(route);
      }
    }
    const mapped = new Set(INVENTORY_ROUTES.map(r => `${r.method} ${r.url.replace(/\?.*$/, '').replace(ID, ':id').replace(LINE_ID, ':lineId').replace(REVERSAL_ID, ':reversalId')}`));
    expect(mapped.size).toBe(INVENTORY_ROUTES.length);
    // Mahir 4.5 "Mera stock": role STATION with kds.ticket.view (403 STATION_ONLY otherwise), tested in mahir-4.5-issuance.
    registered.delete('GET /api/inventory/station-stock');
    expect([...registered].sort()).toEqual([...mapped].sort());
    // transfer.receive_excess is checked inside a receive (403 EXCESS_NOT_ALLOWED), not on a route of its own.
    // The POS-1 codes guard the POS routes (tests/integration/pos-menu-postgres.test.ts), not Inventory ones.
    // recipe.approve (Owner-only, RCP-1) guards the recipe decision route; supplier.payment.approve and supplier.opening.manage (Mahir 4.4) and stock.adjust.reason.manage (Mahir 4.6) theirs.
    // pos.setup also guards the Mahir 4.5 station-categories setup.
    // count.reason.manage (Owner-only, Mahir 4.7) guards the count-difference reason writes.
    // stock.level.alert (Mahir 4.1) only chooses who gets the "stock low" notification, as pos.rider.alert.
    // The accounts.* codes (Mahir 10.1) guard the /api/accounts routes (tests/unit/mahir-10.1-ledger-core.test.ts and its integration test).
    // activity.view (Mahir 11.1) guards the /api/activity routes, staff.* (Mahir 11.5) the /api/staff routes (their own tests).
    expect(new Set(INVENTORY_ROUTES.flatMap(r => r.code)))
      .toEqual(new Set([...GRANTABLE_CODES.filter(code => code !== 'transfer.receive_excess' && code !== 'stock.level.alert'
        && !POS_CODES.includes(code) && !ACCOUNTS_CODES.includes(code) && !code.startsWith('dashboard.') && !code.startsWith('staff.') && code !== 'activity.view'), 'recipe.approve', 'supplier.payment.approve', 'supplier.opening.manage', 'stock.adjust.reason.manage', 'pos.setup',
        'count.reason.manage']));
  });

  it('a Store Keeper holding one permission (and what it requires) can call only the matching routes', async () => {
    const ctx = await setup();
    const headers = await ctx.tokenFor('keeper.one');
    for (const code of GRANTABLE_CODES) {
      const granted = withRequirements(code);
      ctx.repository.rolePermissions = { ...ctx.repository.rolePermissions, STORE_KEEPER: granted };
      // Mahir 4.3 O-14: an Owner-and-Manager-only code stored for a Store Keeper is never effective.
      const effective = new Set([...granted].filter(c => !OWNER_MANAGER_ONLY_CODES.has(c)));
      for (const route of INVENTORY_ROUTES) {
        const response = await ctx.app.inject({ method: route.method, url: route.url, headers, ...(route.method === 'GET' ? {} : { payload: {} }) });
        const forbidden = response.statusCode === 403 && response.json().error === 'FORBIDDEN';
        expect({ code, route: `${route.method} ${route.url}`, forbidden }).toEqual({ code, route: `${route.method} ${route.url}`, forbidden: !routeAllows(route, effective) });
      }
    }
  });

  it('a stored code without its requirements is not effective (closure at request time)', async () => {
    const ctx = await setup();
    const headers = await ctx.tokenFor('keeper.one');
    ctx.repository.rolePermissions = { ...ctx.repository.rolePermissions, STORE_KEEPER: new Set(['stock.view']) };
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/stock/balances', headers })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers })).json().permissions).toEqual([]);
    ctx.repository.rolePermissions = { ...ctx.repository.rolePermissions, STORE_KEEPER: new Set(['stock.view', 'item.view', 'location.view']) };
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/stock/balances', headers })).statusCode).not.toBe(403);
  });

  it('fails closed: an injected context without a permission set is refused, even an Owner', async () => {
    const bare = identityApp(undefined, async () => ({ userId: 'owner-x', role: 'OWNER', branchId: 'branch-main' }));
    apps.push(bare.app);
    for (const route of INVENTORY_ROUTES) {
      const response = await bare.app.inject({ method: route.method, url: route.url, ...(route.method === 'GET' ? {} : { payload: {} }) });
      expect(response.statusCode === 403 && response.json().error === 'FORBIDDEN' ? 'refused' : `${route.method} ${route.url}`).toBe('refused');
    }
    const withDefaults = identityApp(undefined, async () => withRoleDefaults({ userId: 'owner-x', role: 'OWNER', branchId: 'branch-main' }));
    apps.push(withDefaults.app);
    expect((await withDefaults.app.inject({ method: 'GET', url: '/api/inventory/suppliers' })).statusCode).toBe(200);
  });

  it('with no permissions a Store Keeper is refused everywhere with the unchanged 403 shape', async () => {
    const ctx = await setup();
    const headers = await ctx.tokenFor('keeper.one');
    const response = await ctx.app.inject({ method: 'GET', url: '/api/inventory/items', headers });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: 'FORBIDDEN', message: 'This action needs the permission "item.view"' });
  });

  it('changing a supplier or location active status also needs the Owner-only deactivate code', async () => {
    const ctx = await setup();
    const manager = await ctx.tokenFor('manager.one');
    for (const url of [`/api/inventory/suppliers/${ID}`, `/api/inventory/locations/${ID}`]) {
      const response = await ctx.app.inject({ method: 'PATCH', url, headers: manager, payload: { active: false } });
      expect(response.statusCode).toBe(403);
      expect(response.json().message).toMatch(/(supplier|location)\.deactivate/);
    }
    ctx.repository.rolePermissions = { ...ctx.repository.rolePermissions, STORE_KEEPER: new Set(['supplier.deactivate', 'location.deactivate']) };
    ctx.repository.overrides.set(ctx.keeper.id, [
      { code: 'supplier.view', effect: 'GRANT' }, { code: 'supplier.manage', effect: 'GRANT' }, { code: 'supplier.deactivate', effect: 'GRANT' },
    ]);
    const keeper = await ctx.tokenFor('keeper.one');
    const refused = await ctx.app.inject({ method: 'PATCH', url: `/api/inventory/suppliers/${ID}`, headers: keeper, payload: { active: false } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toMatch(/supplier\.deactivate/);
  });

  it('a Manager keeps every grantable Inventory action by default (behaviour unchanged); the Owner-only recipe decision is refused', async () => {
    const ctx = await setup();
    const headers = await ctx.tokenFor('manager.one');
    for (const route of INVENTORY_ROUTES.filter(r => !ownerOnlyRoute(r))) {
      const response = await ctx.app.inject({ method: route.method, url: route.url, headers, ...(route.method === 'GET' ? {} : { payload: {} }) });
      expect(response.statusCode === 403 ? `${route.method} ${route.url}` : 'ok').toBe('ok');
    }
    const decision = await ctx.app.inject({ method: 'POST', url: `/api/inventory/recipe-versions/${ID}/decision`, headers, payload: { decision: 'APPROVE' } });
    expect(decision.statusCode).toBe(403);
    expect(decision.json().message).toMatch(/recipe\.approve/);
  });
});

describe('GET /api/permissions and PUT /api/permissions/roles/:role', () => {
  it('returns the catalog and the role lists', async () => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'GET', url: '/api/permissions', headers: await ctx.tokenFor('owner.one') });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.catalog.map((d: { code: string }) => d.code)).toEqual(ADR_ORDER);
    expect(body.catalog[0]).toEqual({ code: 'item.view', group: 'Items', label: 'List and open items', owner_only: false, requires: [] });
    expect(body.catalog.find((d: { code: string }) => d.code === 'receipt.create').requires).toEqual(['receipt.view', 'po.view']);
    expect(body.catalog.find((d: { code: string }) => d.code === 'users.manage').owner_only).toBe(true);
    expect(body.roles).toEqual({
      OWNER: ADR_ORDER, MANAGER: [...MANAGER_CODES], STORE_KEEPER: [], KITCHEN: [...KITCHEN_STARTING_CODES],
      CASHIER: [...CASHIER_STARTING_CODES], ACCOUNTANT: defaultRolePermissions('ACCOUNTANT'), STATION: [...STATION_STARTING_CODES],
    });
  });

  it('is refused to a Manager and a Store Keeper (users.manage), including the PUTs', async () => {
    const ctx = await setup();
    for (const username of ['manager.one', 'keeper.one']) {
      const headers = await ctx.tokenFor(username);
      for (const request of [
        { method: 'GET' as const, url: '/api/permissions' },
        { method: 'PUT' as const, url: '/api/permissions/roles/STORE_KEEPER', payload: { permissions: [] } },
        { method: 'GET' as const, url: `/api/users/${ctx.keeper.id}/permissions` },
        { method: 'PUT' as const, url: `/api/users/${ctx.keeper.id}/permissions`, payload: { overrides: [] } },
        { method: 'GET' as const, url: '/api/users' },
      ]) {
        const response = await ctx.app.inject({ ...request, headers });
        expect(response.statusCode).toBe(403);
        expect(response.json().error).toBe('FORBIDDEN');
      }
    }
    expect((await ctx.app.inject({ method: 'GET', url: '/api/permissions' })).statusCode).toBe(401);
  });

  it('replaces a role list, audits added/removed, and applies on the next request', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const keeper = await ctx.tokenFor('keeper.one');
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: keeper })).statusCode).toBe(403);
    const response = await ctx.app.inject({
      method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: owner, payload: { permissions: ['supplier.view', 'item.view'] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().roles.STORE_KEEPER).toEqual(['item.view', 'supplier.view']);
    expect(ctx.repository.audit.filter(e => e.event_type === 'PERMISSIONS_CHANGED')).toEqual([expect.objectContaining({
      actor: expect.objectContaining({ userId: ctx.owner.id, role: 'OWNER' }), target_user_id: null,
      details: { scope: 'ROLE', role: 'STORE_KEEPER', added: ['item.view', 'supplier.view'], removed: [] },
    })]);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: keeper })).statusCode).toBe(200);
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers: keeper });
    expect(me.json().permissions).toEqual(['item.view', 'supplier.view']);

    const shrink = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: owner, payload: { permissions: ['item.view'] } });
    expect(shrink.statusCode).toBe(200);
    expect(ctx.repository.audit.at(-1)!.details).toEqual({ scope: 'ROLE', role: 'STORE_KEEPER', added: [], removed: ['supplier.view'] });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: keeper })).statusCode).toBe(403);
  });

  it('a PUT that changes nothing answers 200 and writes no audit row', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const before = ctx.repository.audit.length;
    const response = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/MANAGER', headers: owner, payload: { permissions: [...MANAGER_CODES].reverse() } });
    expect(response.statusCode).toBe(200);
    expect(ctx.repository.audit.length).toBe(before);
  });

  it.each([
    ['OWNER', { permissions: [] }, 409, 'ROLE_NOT_EDITABLE'],
    ['ADMIN', { permissions: [] }, 409, 'ROLE_NOT_EDITABLE'],
    ['manager', { permissions: [] }, 409, 'ROLE_NOT_EDITABLE'],
    ['MANAGER', {}, 400, 'VALIDATION_ERROR'],
    ['MANAGER', { permissions: 'item.view' }, 400, 'VALIDATION_ERROR'],
    ['MANAGER', { permissions: ['item.view', 'item.view'] }, 400, 'VALIDATION_ERROR'],
    ['MANAGER', { permissions: [], extra: true }, 400, 'VALIDATION_ERROR'],
  ])('PUT role %s with %j → %i %s', async (role, payload, status, code) => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'PUT', url: `/api/permissions/roles/${role}`, headers: await ctx.tokenFor('owner.one'), payload });
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toBe(code);
  });

  it('refuses a role list that lacks required codes with PERMISSION_REQUIRES', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const response = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: owner, payload: { permissions: ['receipt.create', 'receipt.view', 'item.view'] } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: 'PERMISSION_REQUIRES', message: expect.any(String),
      missing: [{ code: 'receipt.view', requires: ['supplier.view', 'location.view', 'pack_variant.view'] }, { code: 'receipt.create', requires: ['po.view'] }],
    });
    const manager = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/MANAGER', headers: owner, payload: { permissions: MANAGER_CODES.filter(c => c !== 'item.view') } });
    expect(manager.statusCode).toBe(400);
    expect(manager.json().missing.map((m: { code: string }) => m.code)).toEqual(expect.arrayContaining(['item.create', 'item.edit', 'stock.view', 'pack_variant.view']));
    expect(ctx.repository.rolePermissions.MANAGER.size).toBe(MANAGER_CODES.length);
    expect(ctx.repository.audit.some(e => e.event_type === 'PERMISSIONS_CHANGED')).toBe(false);
  });

  it('drops stored codes no longer in the catalog when a role is saved, and names them in the audit row', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    ctx.repository.rolePermissions = { ...ctx.repository.rolePermissions, MANAGER: new Set([...MANAGER_CODES, 'item.retired', 'old.code']) };
    const response = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/MANAGER', headers: owner, payload: { permissions: [...MANAGER_CODES] } });
    expect(response.statusCode).toBe(200);
    expect([...ctx.repository.rolePermissions.MANAGER].sort()).toEqual([...MANAGER_CODES].sort());
    expect(ctx.repository.audit.filter(e => e.event_type === 'PERMISSIONS_CHANGED').map(e => e.details)).toEqual([
      { scope: 'ROLE', role: 'MANAGER', added: [], removed: [], removed_unknown: ['item.retired', 'old.code'] },
    ]);
    // Saved again: nothing left to change, no audit row.
    await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/MANAGER', headers: owner, payload: { permissions: [...MANAGER_CODES] } });
    expect(ctx.repository.audit.filter(e => e.event_type === 'PERMISSIONS_CHANGED')).toHaveLength(1);
  });

  it('refuses unknown and Owner-only codes with the offending codes', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const unknown = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/MANAGER', headers: owner, payload: { permissions: ['item.view', 'item.delete'] } });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({ error: 'UNKNOWN_PERMISSION', codes: ['item.delete'] });
    const ownerOnly = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/STORE_KEEPER', headers: owner, payload: { permissions: ['users.manage', 'supplier.deactivate'] } });
    expect(ownerOnly.statusCode).toBe(400);
    expect(ownerOnly.json()).toMatchObject({ error: 'OWNER_ONLY_PERMISSION', codes: ['supplier.deactivate', 'users.manage'] });
    expect(ctx.repository.audit.some(e => e.event_type === 'PERMISSIONS_CHANGED')).toBe(false);
  });
});

describe('GET/PUT /api/users/:id/permissions', () => {
  it('a per-user DENY removes item.view for one Manager on the next request', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const manager = await ctx.tokenFor('manager.one');
    const response = await ctx.app.inject({
      method: 'PUT', url: `/api/users/${ctx.manager.id}/permissions`, headers: owner,
      payload: { overrides: [{ code: 'item.view', effect: 'DENY' }, { code: 'stock.view', effect: 'DENY' }] },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      user_id: ctx.manager.id, role: 'MANAGER', custom_role: null, role_permissions: [...MANAGER_CODES],
      overrides: [{ code: 'item.view', effect: 'DENY' }, { code: 'stock.view', effect: 'DENY' }],
      effective: closeUnderRequirements(MANAGER_CODES.filter(code => code !== 'item.view' && code !== 'stock.view')),
    });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/items', headers: manager })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: manager })).statusCode).toBe(200);
    expect(ctx.repository.audit.filter(e => e.event_type === 'PERMISSIONS_CHANGED')).toEqual([expect.objectContaining({
      target_user_id: ctx.manager.id,
      details: { scope: 'USER', user_id: ctx.manager.id, role: 'MANAGER', added: [{ code: 'item.view', effect: 'DENY' }, { code: 'stock.view', effect: 'DENY' }], removed: [] },
    })]);

    // Changing one effect and dropping another; then a no-op; then clearing.
    const changed = await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.manager.id}/permissions`, headers: owner, payload: { overrides: [{ code: 'item.view', effect: 'GRANT' }] } });
    expect(changed.json().overrides).toEqual([{ code: 'item.view', effect: 'GRANT' }]);
    expect(ctx.repository.audit.at(-1)!.details).toMatchObject({
      added: [{ code: 'item.view', effect: 'GRANT' }], removed: [{ code: 'item.view', effect: 'DENY' }, { code: 'stock.view', effect: 'DENY' }],
    });
    const count = ctx.repository.audit.length;
    expect((await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.manager.id}/permissions`, headers: owner, payload: { overrides: [{ code: 'item.view', effect: 'GRANT' }] } })).statusCode).toBe(200);
    expect(ctx.repository.audit.length).toBe(count);
    const cleared = await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.manager.id}/permissions`, headers: owner, payload: { overrides: [] } });
    expect(cleared.json().overrides).toEqual([]);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/items', headers: manager })).statusCode).not.toBe(403);
  });

  it('drops stored overrides of codes no longer in the catalog when a user is saved', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    ctx.repository.overrides.set(ctx.manager.id, [{ code: 'old.code', effect: 'GRANT' }, { code: 'item.view', effect: 'DENY' }]);
    const response = await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.manager.id}/permissions`, headers: owner, payload: { overrides: [{ code: 'item.view', effect: 'DENY' }] } });
    expect(response.statusCode).toBe(200);
    expect(response.json().overrides).toEqual([{ code: 'item.view', effect: 'DENY' }]);
    expect(ctx.repository.overrides.get(ctx.manager.id)).toEqual([{ code: 'item.view', effect: 'DENY' }]);
    expect(ctx.repository.audit.at(-1)!.details).toEqual({
      scope: 'USER', user_id: ctx.manager.id, role: 'MANAGER', added: [], removed: [], removed_unknown: [{ code: 'old.code', effect: 'GRANT' }],
    });
  });

  it('changing a user\'s role clears their personal Allow/Block settings and records it', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    ctx.repository.overrides.set(ctx.manager.id, [{ code: 'item.view', effect: 'DENY' }]);
    const renamed = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.manager.id}`, headers: owner, payload: { display_name: 'Renamed' } });
    expect(renamed.statusCode).toBe(200);
    expect(ctx.repository.overrides.get(ctx.manager.id)).toEqual([{ code: 'item.view', effect: 'DENY' }]);
    expect(ctx.repository.audit.at(-1)!.details).not.toHaveProperty('overrides_cleared');

    const response = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.manager.id}`, headers: owner, payload: { role: 'STORE_KEEPER' } });
    expect(response.statusCode).toBe(200);
    expect(ctx.repository.overrides.get(ctx.manager.id) ?? []).toEqual([]);
    expect(ctx.repository.audit.at(-1)).toMatchObject({
      event_type: 'USER_UPDATED', details: { before: { role: 'MANAGER' }, after: { role: 'STORE_KEEPER' }, overrides_cleared: [{ code: 'item.view', effect: 'DENY' }] },
    });
    const read = await ctx.app.inject({ method: 'GET', url: `/api/users/${ctx.manager.id}/permissions`, headers: owner });
    expect(read.json()).toMatchObject({ role: 'STORE_KEEPER', overrides: [], effective: [] });
    // Role change without overrides still records an empty list.
    await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.manager.id}`, headers: owner, payload: { role: 'MANAGER' } });
    expect(ctx.repository.audit.at(-1)!.details).toMatchObject({ overrides_cleared: [] });
  });

  it('a GRANT gives a Store Keeper one action', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.keeper.id}/permissions`, headers: owner, payload: { overrides: [{ code: 'supplier.view', effect: 'GRANT' }] } });
    const read = await ctx.app.inject({ method: 'GET', url: `/api/users/${ctx.keeper.id}/permissions`, headers: owner });
    expect(read.json()).toEqual({ user_id: ctx.keeper.id, role: 'STORE_KEEPER', custom_role: null, role_permissions: [], overrides: [{ code: 'supplier.view', effect: 'GRANT' }], effective: ['supplier.view'] });
    const keeper = await ctx.tokenFor('keeper.one');
    const login = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'keeper.one', password: PASSWORD } });
    expect(login.json().user.permissions).toEqual(['supplier.view']);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/suppliers', headers: keeper })).statusCode).toBe(200);
  });

  it('describes an Owner as having everything and refuses to edit an Owner', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const read = await ctx.app.inject({ method: 'GET', url: `/api/users/${ctx.owner.id}/permissions`, headers: owner });
    expect(read.json()).toEqual({ user_id: ctx.owner.id, role: 'OWNER', custom_role: null, role_permissions: ADR_ORDER, overrides: [], effective: ADR_ORDER });
    const put = await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.owner.id}/permissions`, headers: owner, payload: { overrides: [{ code: 'item.view', effect: 'DENY' }] } });
    expect(put.statusCode).toBe(409);
    expect(put.json().error).toBe('OWNER_PERMISSIONS_FIXED');
  });

  it.each([
    [{ overrides: [{ code: 'item.view', effect: 'DENY' }, { code: 'item.view', effect: 'GRANT' }] }, 400, 'VALIDATION_ERROR'],
    [{ overrides: [{ code: 'item.view', effect: 'MAYBE' }] }, 400, 'VALIDATION_ERROR'],
    [{ overrides: [{ code: 'item.view' }] }, 400, 'VALIDATION_ERROR'],
    [{}, 400, 'VALIDATION_ERROR'],
    [{ overrides: [{ code: 'item.fly', effect: 'GRANT' }] }, 400, 'UNKNOWN_PERMISSION'],
    [{ overrides: [{ code: 'users.manage', effect: 'GRANT' }] }, 400, 'OWNER_ONLY_PERMISSION'],
    [{ overrides: [{ code: 'location.deactivate', effect: 'DENY' }] }, 400, 'OWNER_ONLY_PERMISSION'],
  ])('PUT %j → %i %s', async (payload, status, code) => {
    const ctx = await setup();
    const response = await ctx.app.inject({ method: 'PUT', url: `/api/users/${ctx.manager.id}/permissions`, headers: await ctx.tokenFor('owner.one'), payload });
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toBe(code);
  });

  it('answers 404 USER_NOT_FOUND for an unknown user', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    for (const method of ['GET', 'PUT'] as const) {
      const response = await ctx.app.inject({ method, url: `/api/users/${ID}/permissions`, headers: owner, ...(method === 'PUT' ? { payload: { overrides: [] } } : {}) });
      expect(response.statusCode).toBe(404);
      expect(response.json().error).toBe('USER_NOT_FOUND');
    }
  });
});

describe('retired PURCHASER role (Purchaser module removed, owner decision 2026-12-15)', () => {
  it('an existing Purchaser user signs in and holds no permission; Inventory routes answer 403, nothing crashes', async () => {
    const ctx = await setup();
    const purchaser = addUser(ctx.repository, passwordHash, { username: 'old.purchaser', role: 'PURCHASER' });
    const owner = await ctx.tokenFor('owner.one');
    // Even an Owner's GRANT does not give the retired role anything.
    expect((await ctx.app.inject({ method: 'PUT', url: `/api/users/${purchaser.id}/permissions`, headers: owner,
      payload: { overrides: [{ code: 'item.view', effect: 'GRANT' }] } })).statusCode).toBe(200);
    const headers = await ctx.tokenFor('old.purchaser');
    const me = await ctx.app.inject({ method: 'GET', url: '/api/auth/me', headers });
    expect(me.statusCode).toBe(200);
    expect(me.json().permissions).toEqual([]);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/items', headers })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/purchaser/orders', headers })).statusCode).toBe(404);
  });

  it('the role can no longer be given (create or change) and its matrix is not editable; the list omits it', async () => {
    const ctx = await setup();
    const owner = await ctx.tokenFor('owner.one');
    const created = await ctx.app.inject({ method: 'POST', url: '/api/users', headers: owner,
      payload: { username: 'new.buyer', display_name: 'New Buyer', role: 'PURCHASER', temporary_password: PASSWORD } });
    expect(created.statusCode).toBe(400);
    expect(created.json().error).toBe('VALIDATION_ERROR');
    const changed = await ctx.app.inject({ method: 'PATCH', url: `/api/users/${ctx.keeper.id}`, headers: owner, payload: { role: 'PURCHASER' } });
    expect(changed.statusCode).toBe(400);
    const matrix = await ctx.app.inject({ method: 'PUT', url: '/api/permissions/roles/PURCHASER', headers: owner, payload: { permissions: [] } });
    expect(matrix.statusCode).toBe(409);
    expect(matrix.json().error).toBe('ROLE_NOT_EDITABLE');
    expect(Object.keys((await ctx.app.inject({ method: 'GET', url: '/api/permissions', headers: owner })).json().roles)).not.toContain('PURCHASER');
  });
});
