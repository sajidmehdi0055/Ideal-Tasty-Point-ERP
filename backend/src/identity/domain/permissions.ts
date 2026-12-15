/**
 * Permission catalog (ADR-0015). The single source of truth for permission
 * codes, their order, labels and which are Owner-only. New Inventory actions
 * must add their code here in the same change.
 */
export interface PermissionDefinition {
  code: string;
  group: string;
  label: string;
  /** Never grantable: only Owners have it. */
  owner_only: boolean;
  /** Codes that must also be effective for this one to count (ADR-0015 "Required permissions"). */
  requires: readonly string[];
}

const p = (group: string, code: string, label: string, ownerOnly = false): PermissionDefinition =>
  ({ code, group, label, owner_only: ownerOnly, requires: REQUIRES[code] ?? [] });

/** ADR-0015 "Required permissions" table. */
const REQUIRES: Readonly<Record<string, readonly string[]>> = {
  'item.create': ['item.view'],
  'item.edit': ['item.view'],
  'uom.manage': ['uom.view'],
  'brand.manage': ['brand.view'],
  'pack_variant.view': ['item.view', 'brand.view', 'uom.view'],
  'pack_variant.manage': ['pack_variant.view'],
  'supplier.manage': ['supplier.view'],
  'purchase.view': ['supplier.view', 'item.view', 'pack_variant.view'],
  'purchase.record': ['purchase.view'],
  'po.view': ['supplier.view', 'item.view', 'pack_variant.view'],
  'po.manage': ['po.view'],
  'receipt.view': ['supplier.view', 'item.view', 'location.view', 'pack_variant.view'],
  'receipt.create': ['receipt.view', 'po.view'],
  'location.manage': ['location.view'],
  'stock.view': ['location.view', 'item.view'],
  'stock.opening': ['stock.view'],
  'stock.adjust': ['stock.view'],
  'stock.negative.view': ['stock.view'],
  'transfer.view': ['location.view', 'item.view'],
  'transfer.send': ['transfer.view'],
  'transfer.receive': ['transfer.view'],
  'transfer.receive_excess': ['transfer.receive'],
  'transfer.cancel': ['transfer.view'],
  'requisition.view': ['location.view', 'item.view'],
  'requisition.create': ['requisition.view'],
  'requisition.approve': ['requisition.view'],
  'requisition.fulfil': ['requisition.view', 'transfer.send'],
  'requisition.cancel': ['requisition.view'],
  // Stock count (ADR-0019 D-04, slice S3).
  'count.view': ['location.view', 'item.view'],
  'count.enter': ['count.view'],
  'count.finalise': ['count.view', 'stock.view'],
  // Recipes and batch entry (RCP-1 / PRD-0, docs/engineering/rcp-1-prd-0-contract.md 4.1).
  'recipe.view': ['item.view'],
  'recipe.manage': ['recipe.view', 'pack_variant.view'],
  'recipe.approve': ['recipe.view'],
  'production.batch.view': ['location.view', 'item.view'],
  'production.batch.record': ['production.batch.view'],
  // POS menu (POS-1, docs/engineering/pos-1-contract.md section 4).
  'menu.manage': ['menu.view'],
  'menu.price': ['menu.view'],
  // POS-2 (docs/engineering/pos-2-contract.md 4.2).
  'pos.order.create': ['menu.view', 'pos.order.view'],
  'pos.order.done': ['pos.order.view'],
  'pos.day.manage': ['pos.order.view'],
  'menu.availability': ['menu.view'],
  'kds.ticket.ready': ['kds.ticket.view'],
  // POS-3 (docs/engineering/pos-3-contract.md 4.1).
  'pos.shift.own': ['pos.order.view'],
  'pos.cash.inout': ['pos.shift.own'],
  'pos.payment.take': ['pos.order.view', 'pos.shift.own'],
  'pos.payment.credit': ['pos.payment.take', 'customer.view'],
  'pos.bill.reprint': ['pos.order.view'],
  'pos.shift.manage': ['pos.order.view'],
  'pos.credit.approve': ['customer.view'],
  'customer.credit.manage': ['customer.view'],
  'customer.credit.collect': ['customer.view', 'pos.shift.own'],
  // POS-4 (docs/engineering/pos-4-contract.md 4.1).
  'pos.day.close.override': ['pos.day.manage'],
  'pos.rider.view': ['pos.order.view'],
  'pos.rider.manage': ['pos.rider.view'],
  'pos.delivery.handover': ['pos.rider.view', 'pos.order.done'],
  'pos.rider.receive': ['pos.rider.view', 'pos.payment.take'],
  'pos.rider.alert': ['pos.rider.view'],
  'pos.delivery.charge.edit': ['pos.order.create'],
  // PUR-1 (docs/engineering/pur-1-contract.md 4.2).
  'po.assign': ['po.view'],
  'purchaser.purchase.record': ['purchaser.po.view'],
  'purchaser.price.view': ['purchaser.po.view'],
  'purchaser.stock.view': ['purchaser.po.view'],
  'purchaser.purchase.view_all': ['po.view'],
  'purchaser.purchase.manage': ['purchaser.purchase.view_all', 'receipt.view'],
  // PUR-2 (docs/engineering/pur-2-contract.md 4.1).
  'purchaser.expense.record': ['purchaser.account.own'],
  'purchaser.advance.give': ['purchaser.account.view_all'],
  'purchaser.advance.drawer': ['pos.cash.inout'],
  'purchaser.account.settle': ['purchaser.account.view_all'],
  'purchaser.match.view': ['po.view'],
  'purchaser.match.review': ['purchaser.match.view'],
  // POS-5 (pos-5-contract.md 4.1).
  'pos.discount.request': ['pos.order.view'],
  'pos.discount.approve': ['pos.order.view'],
  'pos.cancel.request': ['pos.order.view'],
  'pos.cancel.approve': ['pos.order.view'],
  'pos.refund.request': ['pos.order.view'],
  'pos.refund.approve': ['pos.order.view'],
  'pos.rider.writeoff': ['pos.rider.view'],
  'pos.report.view': ['pos.order.view'],
  'pos.writeoff.alert': ['pos.rider.view'],
  'pos.refund.cash_alert': ['pos.order.view'],
};

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = Object.freeze([
  p('Items', 'item.view', 'List and open items'),
  p('Items', 'item.create', 'Create items'),
  p('Items', 'item.edit', 'Edit items'),
  p('Catalog', 'uom.view', 'List units'),
  p('Catalog', 'uom.manage', 'Create, edit, activate and deactivate units'),
  p('Catalog', 'brand.view', 'List brands'),
  p('Catalog', 'brand.manage', 'Create, edit, activate and deactivate brands'),
  p('Catalog', 'pack_variant.view', 'List pack variants'),
  p('Catalog', 'pack_variant.manage', 'Create, edit, activate and deactivate pack variants'),
  p('Suppliers', 'supplier.view', 'List suppliers'),
  p('Suppliers', 'supplier.manage', 'Create and edit suppliers (not active status)'),
  p('Suppliers', 'supplier.deactivate', "Change a supplier's active status", true),
  p('Purchases', 'purchase.view', 'List purchase records and rate comparison'),
  p('Purchases', 'purchase.record', 'Create a purchase record'),
  p('Purchase orders', 'po.view', 'List and open purchase orders'),
  p('Purchase orders', 'po.manage', 'Create, edit, cancel and close purchase orders'),
  // PUR-1 (docs/engineering/pur-1-contract.md 4.2).
  p('Purchase orders', 'po.assign', 'Assign a purchase order to a purchaser, change or remove the assignment'),
  p('Receiving', 'receipt.view', 'List and open goods receipts'),
  p('Receiving', 'receipt.create', 'Receive goods (direct or against a PO)'),
  p('Locations', 'location.view', 'List stock locations'),
  p('Locations', 'location.manage', 'Create and edit locations (not active status)'),
  p('Locations', 'location.deactivate', "Change a location's active status", true),
  p('Stock', 'stock.view', 'Balances and movements'),
  p('Stock', 'stock.opening', 'Enter opening stock'),
  p('Stock', 'stock.adjust', 'Stock adjustments'),
  p('Stock', 'stock.negative.view', 'See items below zero'),
  p('Transfers', 'transfer.view', 'List and open transfers'),
  p('Transfers', 'transfer.send', 'Send a transfer'),
  p('Transfers', 'transfer.receive', 'Receive a transfer'),
  p('Transfers', 'transfer.receive_excess', 'Receive more than was sent'),
  p('Transfers', 'transfer.cancel', 'Cancel a transfer before receipt'),
  p('Kitchen demands', 'requisition.view', 'List and open kitchen demands'),
  p('Kitchen demands', 'requisition.create', 'Create a demand; cancel own demand while nothing is sent'),
  p('Kitchen demands', 'requisition.approve', 'Approve or reject demand lines that need approval'),
  p('Kitchen demands', 'requisition.fulfil', 'Send stock from a demand; close an open remainder'),
  p('Kitchen demands', 'requisition.cancel', 'Cancel any demand while nothing is sent'),
  // Stock count (ADR-0019 D-04, slice S3; design section 2).
  p('Stock count', 'count.view', 'List and open stock counts (without book quantities)'),
  p('Stock count', 'count.enter', 'Start a count, enter counted quantities and submit'),
  p('Stock count', 'count.finalise', 'See book quantities and differences; finalise, send back for recount or cancel a count'),
  // RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 4.1). recipe.approve is Owner-only (PKQ-26).
  p('Recipes', 'recipe.view', 'See menu recipes, their history and waiting changes'),
  p('Recipes', 'recipe.manage', "Enter and change menu recipes (after a recipe's first version, a change by anyone but an Owner waits for the Owner)"),
  p('Recipes', 'recipe.approve', 'Approve or reject recipe changes', true),
  p('Production', 'production.batch.view', 'See batch entries (a Kitchen login: its own kitchen)'),
  p('Production', 'production.batch.record', 'Record a batch made in a kitchen and reverse a wrong one'),
  // POS-1 (docs/engineering/pos-1-contract.md section 4).
  p('POS menu', 'menu.view', 'See the menu, deals, add-ons, prices and departments'),
  p('POS menu', 'menu.manage', "Create and edit categories, items, sizes, add-ons and deals; switch them on or off; set an item's department"),
  p('POS menu', 'menu.price', 'Set and change prices of sizes, deals and add-ons; see price history'),
  // POS-2 (docs/engineering/pos-2-contract.md 4.2).
  p('POS menu', 'menu.availability', 'Switch an item or deal "not available today" and back'),
  p('POS setup', 'pos.setup', 'Departments, POS counters and tables'),
  p('POS orders', 'pos.order.view', 'See the order board and orders, with prices; the POS start data (counters, tables)'),
  p('POS orders', 'pos.order.create', 'Take orders and add items to a sent order'),
  p('POS orders', 'pos.order.done', 'Mark an order Done at hand-over (also closes tickets not marked Ready, after a confirmation)'),
  p('POS orders', 'pos.day.manage', 'Start and close the business day'),
  // POS-4 (pos-4-contract.md 4.1): about the day, so right after pos.day.manage.
  p('POS orders', 'pos.day.close.override', 'Close the day while riders are still out (what they owe carries to the next day)'),
  // POS-3 (docs/engineering/pos-3-contract.md 4.1).
  p('POS payments', 'pos.shift.own', 'Open, see and close my own shift at a counter'),
  p('POS payments', 'pos.cash.inout', 'Cash in and cash out (with a reason) in my own shift'),
  p('POS payments', 'pos.payment.take', 'Take payments (Pay & Send, pay later) in my own shift'),
  p('POS payments', 'pos.payment.credit', 'Use Credit (udhaar) in a payment, and ask for approval over the limit'),
  p('POS payments', 'pos.bill.reprint', 'Reprint a receipt (printed "Duplicate")'),
  p('POS payments', 'pos.shift.manage', 'See every shift with its cash figures, close a shift left open, review closed shifts'),
  p('POS payments', 'pos.bill.setup', 'Payment methods, receipt text and the tax setting'),
  p('POS payments', 'purchaser.advance.drawer', 'Give a purchaser an advance from my own open POS drawer (a Cash out of my shift)'),   // PUR-2 4.1
  p('Customers and credit', 'pos.credit.approve', "Approve or reject a credit bill over the customer's limit"),
  p('Customers and credit', 'customer.view', 'Find customers; see their outstanding, limit and ledger'),
  p('Customers and credit', 'customer.credit.manage', 'Add and edit customers, credit allowed and limit, enter the opening balance'),
  p('Customers and credit', 'customer.credit.collect', "Receive a credit customer's payment at the counter (into my own shift)"),
  // POS-5 (docs/engineering/pos-5-contract.md 4.1): after "Customers and credit".
  p('POS approvals', 'pos.discount.request', 'Ask for a discount on an unpaid order (an Owner or Manager approves)'),
  p('POS approvals', 'pos.discount.approve', 'Give a discount directly (with a reason) and approve or reject discount requests'),
  p('POS approvals', 'pos.cancel.request', 'Ask to cancel items or a whole order (an Owner or Manager approves)'),
  p('POS approvals', 'pos.cancel.approve', 'Cancel items or orders directly (with a reason) and approve or reject cancel requests'),
  p('POS approvals', 'pos.refund.request', 'Ask to refund a paid bill (cash from my own shift; an Owner or Manager approves)'),
  p('POS approvals', 'pos.refund.approve', 'Refund a paid bill directly (with a reason; cash from my own shift) and approve or reject refund requests'),
  p('POS approvals', 'pos.refund.cash_alert', 'Get the "card / JazzCash refunded in cash" notification', true),
  // POS-4 (docs/engineering/pos-4-contract.md 4.1).
  p('Riders and delivery', 'pos.rider.view', 'See riders, what each owes and their hand-overs'),
  p('Riders and delivery', 'pos.rider.manage', 'Riders list and delivery areas (charge and return time)'),
  p('Riders and delivery', 'pos.delivery.handover', 'Hand delivery orders to a rider (and give him change from my shift)'),
  p('Riders and delivery', 'pos.rider.receive', "Receive a rider's money for his orders (into my own shift)"),
  p('Riders and delivery', 'pos.rider.alert', 'Get the "rider late" notification'),
  p('Riders and delivery', 'pos.delivery.charge.edit', 'Change or remove the delivery charge of one order (with a reason)'),
  // POS-5 (pos-5-contract.md 4.1): at the end of "Riders and delivery", then "POS reports".
  p('Riders and delivery', 'pos.rider.writeoff', 'Write off what a rider never brought back (orders and change), with a reason'),
  p('Riders and delivery', 'pos.writeoff.alert', 'Get the "rider written off" notification', true),
  p('POS reports', 'pos.report.view', 'See and print the day-close report (sales, payments and cash, discounts / cancels / refunds, items, outstanding)'),
  p('Kitchen screens', 'kds.ticket.view', 'See department tickets (a department screen: only its own department)'),
  p('Kitchen screens', 'kds.ticket.ready', 'Mark tickets or lines Ready and take a Ready back'),
  // PUR-1 (docs/engineering/pur-1-contract.md 4.2).
  p('Purchaser', 'purchaser.po.view', 'See purchase orders assigned to me, their lines and my purchases on them'),
  p('Purchaser', 'purchaser.purchase.record', 'Record my purchases (drafts, submit, cancel before receipt) and upload bill photos'),
  p('Purchaser', 'purchaser.price.view', 'See the last two purchase prices and the PO rate of the items on my orders'),
  p('Purchaser', 'purchaser.stock.view', 'See the current store stock of the items on my orders'),
  // PUR-2 (docs/engineering/pur-2-contract.md 4.1).
  p('Purchaser', 'purchaser.account.own', 'See my cash account: advances, purchases, expenses, settlements, balance'),
  p('Purchaser', 'purchaser.expense.record', 'Record my other expenses (fare, labour) with amount and reason'),
  p('Purchaser purchases', 'purchaser.purchase.view_all', 'See every purchaser\'s purchases with bill photos, the "No bill" list and the purchases on a PO'),
  p('Purchaser purchases', 'purchaser.purchase.manage', "Link a purchaser's purchase to a goods receipt; cancel a submitted purchase with a reason"),
  // PUR-2 (docs/engineering/pur-2-contract.md 4.1).
  p('Purchaser purchases', 'purchaser.match.view', 'See the matching of purchaser entries with store receipts'),
  p('Purchaser purchases', 'purchaser.match.review', 'Accept a difference or post an adjustment for it'),
  p('Purchaser accounts', 'purchaser.account.view_all', "See every purchaser's account and balance"),
  p('Purchaser accounts', 'purchaser.advance.give', 'Give a purchaser an advance from my hand'),
  p('Purchaser accounts', 'purchaser.account.settle', "Settle a purchaser's account; post an adjustment with a reason"),
  p('Administration', 'users.manage', 'Users, password resets, permissions', true),
  p('Administration', 'data.import', 'Import master data and opening stock from CSV files', true),
].map(definition => Object.freeze({ ...definition, requires: Object.freeze([...definition.requires]) })));

export type PermissionCode = string;
export const ALL_PERMISSION_CODES: readonly string[] = Object.freeze(PERMISSION_CATALOG.map(d => d.code));
export const OWNER_ONLY_CODES: ReadonlySet<string> = new Set(PERMISSION_CATALOG.filter(d => d.owner_only).map(d => d.code));
export const GRANTABLE_CODES: readonly string[] = Object.freeze(ALL_PERMISSION_CODES.filter(code => !OWNER_ONLY_CODES.has(code)));
const KNOWN_CODES: ReadonlySet<string> = new Set(ALL_PERMISSION_CODES);

export const EDITABLE_ROLES = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION', 'PURCHASER'] as const;
export type EditableRole = typeof EDITABLE_ROLES[number];
export const OVERRIDE_EFFECTS = ['GRANT', 'DENY'] as const;
export type OverrideEffect = typeof OVERRIDE_EFFECTS[number];
export interface PermissionOverride { code: string; effect: OverrideEffect }

const REQUIRES_BY_CODE: ReadonlyMap<string, readonly string[]> = new Map(PERMISSION_CATALOG.map(d => [d.code, d.requires]));

export function requiredBy(code: string): readonly string[] {
  return REQUIRES_BY_CODE.get(code) ?? [];
}

/** For a role list: each code (catalog order) whose required codes are not all in the list, with the missing ones (in its `requires` order). */
export function missingRequirements(codes: Iterable<string>): { code: string; requires: string[] }[] {
  const set = new Set(codes);
  return inCatalogOrder(set)
    .map(code => ({ code, requires: requiredBy(code).filter(required => !set.has(required)) }))
    .filter(entry => entry.requires.length > 0);
}

/** Repeatedly drops codes whose required codes are not all present. */
export function closeUnderRequirements(codes: Iterable<string>): string[] {
  const result = new Set(codes);
  let changed = true;
  while (changed) {
    changed = false;
    for (const code of [...result]) {
      if (requiredBy(code).some(required => !result.has(required))) {
        result.delete(code);
        changed = true;
      }
    }
  }
  return inCatalogOrder(result);
}

export function isKnownPermission(code: string): boolean {
  return KNOWN_CODES.has(code);
}

export function isOwnerOnly(code: string): boolean {
  return OWNER_ONLY_CODES.has(code);
}

/** Codes in catalog order (unknown codes dropped). */
export function inCatalogOrder(codes: Iterable<string>): string[] {
  const set = new Set(codes);
  return ALL_PERMISSION_CODES.filter(code => set.has(code));
}

/**
 * Kitchen starting permissions (ADR-0019 D-02, seeded by migrations
 * 202612090020_identity_kitchen_role and 202612090050_inventory_kitchen_demand):
 * view items and locations, view and receive transfers, view and create
 * demands (own kitchen only). Not receiving more than was sent. RCP-1 / PRD-0
 * (migration 202612160030_inventory_recipes_production, contract 4.1, review
 * m-1): see batch entries only; the Owner grants "Record batches" per person.
 */
export const KITCHEN_STARTING_CODES: readonly string[] = Object.freeze([
  'item.view', 'location.view', 'transfer.view', 'transfer.receive', 'requisition.view', 'requisition.create', 'production.batch.view',
]);

/**
 * Store Keeper starting permissions for kitchen demands (ADR-0019 OQ-5, seeded
 * by migration 202612090050_inventory_kitchen_demand, closed under `requires`):
 * view demands and send from them / close a remainder, with what those require.
 */
export const STORE_KEEPER_DEMAND_CODES: readonly string[] = Object.freeze([
  'item.view', 'location.view', 'transfer.view', 'transfer.send', 'requisition.view', 'requisition.fulfil',
]);

/**
 * Store Keeper starting permissions for the stock count (ADR-0019 OQ-5, seeded
 * by migration 202612090040_inventory_stock_count, closed under `requires`).
 */
export const STORE_KEEPER_COUNT_CODES: readonly string[] = Object.freeze(['item.view', 'location.view', 'count.view', 'count.enter']);

/**
 * Store Keeper starting permissions (ADR-0019 OQ-5): what the S2 and S3
 * migrations seed together, in catalog order.
 */
export const STORE_KEEPER_STARTING_CODES: readonly string[] = Object.freeze(
  inCatalogOrder([...STORE_KEEPER_DEMAND_CODES, ...STORE_KEEPER_COUNT_CODES]),
);

/**
 * Cashier starting permissions (POS-2, pos-2-contract.md 4.1; seeded by
 * migration 202612130010_pos_orders_kds): the menu, the order codes and the
 * business day (owner O-2, 2026-12-11); POS-3 (pos-3-contract.md 4.1, seeded
 * by 202612140010_pos_bills_payments_shifts): own shift, cash in / out,
 * payments incl. credit, reprint, customers (view) and credit collection;
 * POS-4 (pos-4-contract.md 4.1, seeded by 202612150010_pos_riders_delivery):
 * riders (view), hand-over, rider receipt and the delivery charge change.
 */
export const CASHIER_STARTING_CODES: readonly string[] = Object.freeze([
  'menu.view', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
  'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint',
  // PUR-2 (pur-2-contract.md 4.1, PKQ-83; seeded by 202612190010_purchaser_pur2): the drawer advance only (catalog order).
  'purchaser.advance.drawer',
  'customer.view', 'customer.credit.collect',
  // POS-5 (pos-5-contract.md 4.1, PKQ-10: a Cashier always asks; seeded by 202612200010).
  'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
  'pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive', 'pos.delivery.charge.edit',
]);

/** Department screen starting permissions (ADR-0023 D-01; seeded by 202612130010): the two kds.* codes. */
export const STATION_STARTING_CODES: readonly string[] = Object.freeze(['kds.ticket.view', 'kds.ticket.ready']);

/** ADR-0023 D-01 (pos-2-contract.md 4.3): the only codes a STATION user can ever hold. */
export function isStationCode(code: string): boolean {
  return code.startsWith('kds.');
}

/**
 * Purchaser starting permissions (PUR-1, pur-1-contract.md 4.1; seeded by
 * migration 202612170010_purchaser_pur1; owner 2026-12-10): sees his POs,
 * records purchases, sees stock and prices.
 */
export const PURCHASER_STARTING_CODES: readonly string[] = Object.freeze([
  'purchaser.po.view', 'purchaser.purchase.record', 'purchaser.price.view', 'purchaser.stock.view',
  // PUR-2 (pur-2-contract.md 4.1, PKQ-15; seeded by 202612190010_purchaser_pur2): his own account and expenses.
  'purchaser.account.own', 'purchaser.expense.record',
]);

/**
 * Starting values (ADR-0015, ADR-0019): Owner everything, Manager every
 * grantable code, Store Keeper STORE_KEEPER_STARTING_CODES (OQ-5), Kitchen
 * KITCHEN_STARTING_CODES, Cashier CASHIER_STARTING_CODES, Station
 * STATION_STARTING_CODES (POS-2), Purchaser PURCHASER_STARTING_CODES (PUR-1). Never applied implicitly at request time (contexts
 * without permissions get none); tests use it explicitly to build contexts.
 */
export function defaultRolePermissions(role: string): readonly string[] {
  if (role === 'OWNER') return ALL_PERMISSION_CODES;
  if (role === 'MANAGER') return closeUnderRequirements(GRANTABLE_CODES);
  if (role === 'KITCHEN') return closeUnderRequirements(KITCHEN_STARTING_CODES);
  if (role === 'STORE_KEEPER') return closeUnderRequirements(STORE_KEEPER_STARTING_CODES);
  if (role === 'CASHIER') return closeUnderRequirements(CASHIER_STARTING_CODES);
  if (role === 'STATION') return closeUnderRequirements(STATION_STARTING_CODES);
  if (role === 'PURCHASER') return closeUnderRequirements(PURCHASER_STARTING_CODES);
  return [];
}

/**
 * Effective = (role permissions ∪ GRANT) − DENY, then codes whose required
 * codes are not all effective are dropped, repeatedly; Owner always has every
 * code. Owner-only codes are never effective for anyone else, whatever is stored.
 * A STATION user keeps only kds.* codes, whatever the matrix or an override
 * says (ADR-0023 D-01, pos-2-contract.md 4.3 point 1).
 */
export function effectivePermissions(role: string, rolePermissions: Iterable<string>, overrides: Iterable<PermissionOverride>): string[] {
  if (role === 'OWNER') return [...ALL_PERMISSION_CODES];
  const result = new Set<string>(rolePermissions);
  const list = [...overrides];
  for (const override of list) if (override.effect === 'GRANT') result.add(override.code);
  for (const override of list) if (override.effect === 'DENY') result.delete(override.code);
  return closeUnderRequirements([...result].filter(code => !OWNER_ONLY_CODES.has(code) && (role !== 'STATION' || isStationCode(code))));
}
