import { RETIRED_ROLE } from './user.js';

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
  // Mahir 4.1 (mahir-4.1-prices-levels-contract.md D-8).
  'item.cost.view': ['item.view'],
  'stock.level.alert': ['stock.view'],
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
  // Mahir 4.3 (mahir-4.3-purchase-demand-return-contract.md B-6, PKQ-140, PKQ-145).
  'purchase.demand.view': ['item.view', 'location.view'],
  'purchase.demand.create': ['purchase.demand.view'],
  'purchase.return': ['receipt.view', 'purchase.view'],
  // Mahir 4.4 (mahir-4.4-supplier-ledger-contract.md 6).
  'supplier.payment.clear': ['supplier.payment.view'],
  'supplier.payment.reverse': ['supplier.payment.view'],
  'supplier.balance.total': ['supplier.payment.record'],
  'dashboard.supplier.view': ['supplier.balance.view'],
  // Mahir 4.4 Part B (mahir-4.4b-price-list-contract.md 6).
  'supplier.price.view': ['purchase.view'],
  'supplier.price.manage': ['supplier.price.view'],
  'location.manage': ['location.view'],
  'stock.view': ['location.view', 'item.view'],
  'stock.opening': ['stock.view'],
  'stock.adjust': ['stock.view'],
  'stock.adjust.request': ['item.view', 'location.view'],
  'stock.adjust.reason.manage': ['stock.view'],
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
  'count.reason.manage': ['count.view'],
  // Recipes and batch entry (RCP-1 / PRD-0, docs/engineering/rcp-1-prd-0-contract.md 4.1).
  'recipe.view': ['item.view'],
  'recipe.manage': ['recipe.view', 'pack_variant.view'],
  'recipe.approve': ['recipe.view'],
  'production.batch.view': ['location.view', 'item.view'],
  'production.batch.record': ['production.batch.view'],
  'wastage.view': ['location.view', 'item.view'],
  'wastage.record': ['wastage.view'],
  'wastage.approve': ['wastage.view'],
  // POS menu (POS-1, docs/engineering/pos-1-contract.md section 4).
  'menu.manage': ['menu.view'],
  'menu.price': ['menu.view'],
  // POS-2 (docs/engineering/pos-2-contract.md 4.2).
  'pos.order.create': ['menu.view', 'pos.order.view'],
  'pos.order.done': ['pos.order.view'],
  'pos.day.manage': ['pos.order.view'],
  // Mahir 9.2 (mahir-9.2-halls-bookings-contract.md 6).
  'booking.view': ['pos.order.view'],
  'booking.manage': ['booking.view'],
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
  // Mahir 9.4 (mahir-9.4-groups-levels-contract.md 5).
  'customer.export': ['customer.credit.manage'],
  // CRM-3 (crm-3-follow-up-calls-contract.md 2).
  'crm.followup.view': ['customer.view'],
  'crm.followup.manage': ['crm.followup.view'],
  // POS-4 (docs/engineering/pos-4-contract.md 4.1).
  'pos.day.close.override': ['pos.day.manage'],
  'pos.rider.view': ['pos.order.view'],
  'pos.rider.manage': ['pos.rider.view'],
  'pos.delivery.handover': ['pos.rider.view', 'pos.order.done'],
  'pos.rider.receive': ['pos.rider.view', 'pos.payment.take'],
  'pos.rider.alert': ['pos.rider.view'],
  'pos.delivery.charge.edit': ['pos.order.create'],
  // POS-5 (pos-5-contract.md 4.1).
  'pos.discount.request': ['pos.order.view'],
  'pos.discount.approve': ['pos.order.view'],
  'pos.cancel.request': ['pos.order.view'],
  'pos.cancel.approve': ['pos.order.view'],
  'pos.refund.request': ['pos.order.view'],
  'pos.refund.approve': ['pos.order.view'],
  'pos.rider.writeoff': ['pos.rider.view'],
  // pos.report.view requires nothing since Mahir 4.4 (contract 6, PKQ-165): the Accountant sees the day report without the POS orders.
  'pos.writeoff.alert': ['pos.rider.view'],
  'pos.refund.cash_alert': ['pos.order.view'],
  // Mahir 9.1 (mahir-9.1-complaints-reviews-contract.md 4).
  'complaint.view': ['pos.order.view', 'customer.view'],
  'complaint.manage': ['complaint.view'],
  'review.view': ['pos.order.view', 'customer.view'],
  'review.manage': ['review.view'],
  // Mahir 11.5 (mahir-11.5-staff-contract.md 4).
  'staff.manage': ['staff.view'],
};

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = Object.freeze([
  p('Items', 'item.view', 'List and open items'),
  p('Items', 'item.create', 'Create items'),
  p('Items', 'item.edit', 'Edit items'),
  // Mahir 4.1 (contract D-8): average cost, stock value and default price.
  p('Items', 'item.cost.view', 'See average cost, stock value and default price'),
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
  p('Receiving', 'receipt.view', 'List and open goods receipts'),
  p('Receiving', 'receipt.create', 'Receive goods (direct or against a PO)'),
  // Mahir 4.3 (contract D-3, D-13; PKQ-140, PKQ-145): purchase.return works only for Owner and Manager logins (O-14).
  p('Purchase demands', 'purchase.demand.view', 'List and open purchase demands'),
  p('Purchase demands', 'purchase.demand.create', 'Write a purchase demand; cancel own demand while nothing is ordered or rejected'),
  p('Purchase returns', 'purchase.return', 'Return goods of a receipt to the supplier (works only for Owner and Manager logins)'),
  // Mahir 4.4 (contract 6; PKQ-155, PKQ-159, PKQ-163, PKQ-165, PKQ-166): the last two are Owner-only, never grantable.
  p('Supplier payments', 'supplier.payment.record', 'Write a supplier payment (the Owner approves it); see own payments'),
  p('Supplier payments', 'supplier.payment.view', 'See all supplier payments, with CSV'),
  p('Supplier payments', 'supplier.payment.clear', 'Mark a supplier cheque cleared or bounced'),
  p('Supplier payments', 'supplier.payment.reverse', 'Ask for the reversal of a supplier payment (the Owner approves it)'),
  p('Supplier payments', 'supplier.balance.total', "See a supplier's total balance in the payment form (no details)"),
  p('Supplier payments', 'supplier.balance.view', 'See supplier balances and statements, with CSV'),
  p('Supplier payments', 'supplier.payment.approve', 'Approve or reject supplier payments and reversals', true),
  p('Supplier payments', 'supplier.opening.manage', "Enter and correct a supplier's opening balance", true),
  // Mahir 4.4 Part B (contract 6, PKQ-160): .manage works only for Owner and Manager logins (as purchase.return).
  p('Price list', 'supplier.price.view', 'See the price list and the agreed rate in PO, receiving and rate comparison'),
  p('Price list', 'supplier.price.manage', 'Set, change and stop an agreed rate (works only for Owner and Manager logins)'),
  p('Locations', 'location.view', 'List stock locations'),
  p('Locations', 'location.manage', 'Create and edit locations (not active status)'),
  p('Locations', 'location.deactivate', "Change a location's active status", true),
  p('Stock', 'stock.view', 'Balances and movements'),
  p('Stock', 'stock.opening', 'Enter opening stock'),
  p('Stock', 'stock.adjust', 'Stock adjustments (adjust at once and approve: works only for Owner and Manager logins; others write for approval)'),
  // Mahir 4.6 (docs/engineering/mahir-4.6-adjustment-contract.md 6, PKQ-191 / PKQ-200): stock.adjust = adjust at once and approve / reject, only for Owner and Manager logins.
  p('Stock', 'stock.adjust.request', 'Write a stock adjustment for approval; see the adjustment lists (a Kitchen login: its own kitchen)'),
  p('Stock', 'stock.adjust.reason.manage', 'Set up the adjustment reasons', true),
  p('Stock', 'stock.negative.view', 'See items below zero'),
  // Mahir 4.1 (contract D-8, 5.6): as pos.rider.alert.
  p('Stock', 'stock.level.alert', "Get the 'stock low' notification"),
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
  // Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md 6, PKQ-203): the reasons page "Farq ki wajahein" is Owner-only.
  p('Stock count', 'count.reason.manage', 'Set up the count-difference reasons', true),
  // RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 4.1). recipe.approve is Owner-only (PKQ-26).
  p('Recipes', 'recipe.view', 'See menu recipes, their history and waiting changes'),
  p('Recipes', 'recipe.manage', "Enter and change menu recipes (after a recipe's first version, a change by anyone but an Owner waits for the Owner)"),
  p('Recipes', 'recipe.approve', 'Approve or reject recipe changes', true),
  p('Production', 'production.batch.view', 'See production (a Kitchen login: its own kitchen)'),
  p('Production', 'production.batch.record', 'Record production at a store or kitchen, finalize and reverse it'),
  // Mahir 5.5 (docs/engineering/mahir-5.5-wastage-contract.md 2, PKQ-111): the API and the database accept a decision only from an Owner or Manager.
  p('Wastage', 'wastage.view', 'See wastage (a Kitchen login: its own kitchen)'),
  p('Wastage', 'wastage.record', 'Write wastage for approval'),
  p('Wastage', 'wastage.approve', 'Approve or reject wastage (works only for Owner and Manager logins)'),
  // POS-1 (docs/engineering/pos-1-contract.md section 4).
  p('POS menu', 'menu.view', 'See the menu, deals, add-ons, prices and departments'),
  p('POS menu', 'menu.manage', "Create and edit categories, items, sizes, add-ons and deals; switch them on or off; set an item's department"),
  p('POS menu', 'menu.price', 'Set and change prices of sizes, deals and add-ons; see price history'),
  // POS-2 (docs/engineering/pos-2-contract.md 4.2).
  p('POS menu', 'menu.availability', 'Switch an item or deal "not available today" and back; sell an item outside its food timing'),
  p('POS setup', 'pos.setup', 'Departments, POS counters and tables'),
  p('POS orders', 'pos.order.view', 'See the order board and orders, with prices; the POS start data (counters, tables)'),
  p('POS orders', 'pos.order.create', 'Take orders and add items to a sent order'),
  p('POS orders', 'pos.order.done', 'Mark an order Done at hand-over (also closes tickets not marked Ready, after a confirmation)'),
  p('POS orders', 'pos.day.manage', 'Start and close the business day'),
  // POS-4 (pos-4-contract.md 4.1): about the day, so right after pos.day.manage.
  p('POS orders', 'pos.day.close.override', 'Close the day while riders are still out (what they owe carries to the next day)'),
  // Mahir 9.2 (contract 6, PKQ-236): Cashier, Manager and Owner.
  p('Tables and bookings', 'booking.view', 'See the hall now and the bookings'),
  p('Tables and bookings', 'booking.manage', 'Write, change, seat and cancel bookings'),
  // POS-3 (docs/engineering/pos-3-contract.md 4.1).
  p('POS payments', 'pos.shift.own', 'Open, see and close my own shift at a counter'),
  p('POS payments', 'pos.cash.inout', 'Cash in and cash out (with a reason) in my own shift'),
  p('POS payments', 'pos.payment.take', 'Take payments (Pay & Send, pay later) in my own shift'),
  p('POS payments', 'pos.payment.credit', 'Use Credit (udhaar) in a payment, and ask for approval over the limit'),
  p('POS payments', 'pos.bill.reprint', 'Reprint a receipt (printed "Duplicate")'),
  p('POS payments', 'pos.shift.manage', 'See every shift with its cash figures, close a shift left open, review closed shifts'),
  p('POS payments', 'pos.bill.setup', 'Payment methods, expense heads, receipt text and the tax setting'),
  p('Customers and credit', 'pos.credit.approve', "Approve or reject a credit bill over the customer's limit"),
  p('Customers and credit', 'customer.view', 'Find customers; see their outstanding, limit and ledger'),
  p('Customers and credit', 'customer.credit.manage', 'Add and edit customers, credit allowed and limit, enter the opening balance, approve or remove a blacklist'),
  p('Customers and credit', 'customer.credit.collect', "Receive a credit customer's payment at the counter (into my own shift)"),
  // Mahir 9.4 (contract 5): every phone number at once; seeded to no role, an Owner ticks it.
  p('Customers and credit', 'customer.export', 'Take out the customer list as a file, with every phone number'),
  // CRM-3 (contract 2, PKQ-366): everybody else sees only his own calls.
  p('Customers and credit', 'crm.followup.view', 'See and answer the follow-up calls given to me'),
  p('Customers and credit', 'crm.followup.manage', 'See all follow-up calls, make, change and cancel them, and set or remove "do not contact"'),
  // Mahir 9.1 (contract 4, PKQ-193): Cashier, Manager and Owner; staff type reviews in.
  p('Complaints and reviews', 'complaint.view', 'See customer complaints, with CSV'),
  p('Complaints and reviews', 'complaint.manage', 'Write, assign, work on, close and reopen complaints'),
  p('Complaints and reviews', 'review.view', 'See customer reviews, with CSV'),
  p('Complaints and reviews', 'review.manage', 'Write customer reviews'),
  // POS-5 (docs/engineering/pos-5-contract.md 4.1): after "Customers and credit" (since Mahir 9.1: after "Complaints and reviews").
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
  // Mahir 1.11 (D-14, PENDING PKQ-152): the same code also corrects one order's area / address after send.
  p('Riders and delivery', 'pos.delivery.charge.edit', 'Change or remove the delivery charge of one order, or correct its area / address (with a reason)'),
  // POS-5 (pos-5-contract.md 4.1): at the end of "Riders and delivery", then "POS reports".
  p('Riders and delivery', 'pos.rider.writeoff', 'Write off what a rider never brought back (orders and change), with a reason'),
  p('Riders and delivery', 'pos.writeoff.alert', 'Get the "rider written off" notification', true),
  p('POS reports', 'pos.report.view', 'See and print the day-close report (sales, payments and cash, discounts / cancels / refunds, items, outstanding)'),
  p('Kitchen screens', 'kds.ticket.view', 'See department tickets (a department screen: only its own department)'),
  p('Kitchen screens', 'kds.ticket.ready', 'Mark tickets or lines Ready and take a Ready back'),
  // Mahir 10.1 (mahir-10.1-ledger-core-contract.md 7; PKQ-192): the last two are Owner-only, never grantable.
  p('Accounts', 'accounts.entry.record', 'Write an accounting entry (the Owner approves it) and ask for its reversal; see own entries; see and sort the list "To sort"'),
  p('Accounts', 'accounts.ledger.view', 'See all accounting entries, the ledger and the trial balance, with CSV (they show sales, profit and stock value)'),
  p('Accounts', 'accounts.chart.manage', 'Add, rename, renumber and switch off accounts'),
  p('Accounts', 'accounts.period.lock', 'Add the next financial year and lock a finished month'),
  p('Accounts', 'accounts.entry.approve', 'Approve or reject accounting entries', true),
  p('Accounts', 'accounts.period.reopen', 'Set up the accounts and reopen a locked month', true),
  // DASH-1 (docs/engineering/dash-1-contract.md 6; PKQ-280, PKQ-284): each part also needs the person's own view permission.
  p('Dashboard', 'dashboard.view', 'See the dashboard (sales, cash, riders, approvals)'),
  p('Dashboard', 'dashboard.supplier.view', 'See what is owed to suppliers on the dashboard'),
  // Mahir 11.5 (mahir-11.5-staff-contract.md 4; PKQ-386): the Owner and the Manager only; linking a login stays with users.manage.
  p('Staff', 'staff.view', 'See the staff list with phone numbers (works only for Owner and Manager logins)'),
  p('Staff', 'staff.manage', 'Add and change staff and positions, mark someone as left or back (works only for Owner and Manager logins)'),
  p('Administration', 'users.manage', 'Users, password resets, permissions', true),
  p('Administration', 'data.import', 'Import master data and opening stock from CSV files', true),
  // Mahir 11.1 (mahir-11.1-activity-contract.md 6; PKQ-274): each section of the log also needs the person's own view code; no role starts with it.
  p('Administration', 'activity.view', 'See the activity log (who did what) and the order trail'),
].map(definition => Object.freeze({ ...definition, requires: Object.freeze([...definition.requires]) })));

export type PermissionCode = string;
export const ALL_PERMISSION_CODES: readonly string[] = Object.freeze(PERMISSION_CATALOG.map(d => d.code));
export const OWNER_ONLY_CODES: ReadonlySet<string> = new Set(PERMISSION_CATALOG.filter(d => d.owner_only).map(d => d.code));
export const GRANTABLE_CODES: readonly string[] = Object.freeze(ALL_PERMISSION_CODES.filter(code => !OWNER_ONLY_CODES.has(code)));
const KNOWN_CODES: ReadonlySet<string> = new Set(ALL_PERMISSION_CODES);

/**
 * Mahir 4.3 O-14 (PKQ-145 "Sirf Owner aur Manager"): codes only an Owner or a Manager can ever hold. Seeded to the
 * Manager; the matrix refuses them for another role and a GRANT override for another role's user (400
 * MANAGER_ONLY_PERMISSION); effectivePermissions drops them for every other role, whatever is stored. The database
 * repeats the rule (purchase_return.created_role, supplier_price.created_role, staff_actor_role() of Mahir 11.5). To make one an ordinary grantable code,
 * remove it from this list.
 */
export const OWNER_MANAGER_ONLY_CODES: ReadonlySet<string> = new Set(['purchase.return', 'supplier.price.manage', 'crm.followup.manage', 'staff.view', 'staff.manage']);

export function isOwnerManagerOnly(code: string): boolean {
  return OWNER_MANAGER_ONLY_CODES.has(code);
}

/**
 * Mahir 10.1 (contract status block and 7; PKQ-192, Q-16 a): grantable codes the Manager does not start with. The Owner
 * may tick them for a role or a person. Seeded by no migration for MANAGER (202612310500 seeds only accounts.entry.record).
 * DASH-1 (PKQ-280): nor the dashboard's supplier figure (202612310650 seeds only dashboard.view for MANAGER).
 * Mahir 9.4 (contract 5): nor the customer list as a file; no role starts with that one.
 * Mahir 11.1 (contract 6): nor the activity log; no role starts with that one either.
 */
export const MANAGER_NOT_STARTING_CODES: ReadonlySet<string> = new Set(['accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock', 'dashboard.supplier.view', 'customer.export', 'activity.view']);
/** Manager starting permissions: every grantable code except MANAGER_NOT_STARTING_CODES. */
export const MANAGER_STARTING_CODES: readonly string[] = Object.freeze(GRANTABLE_CODES.filter(code => !MANAGER_NOT_STARTING_CODES.has(code)));

export const EDITABLE_ROLES = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION'] as const;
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
 * Mahir 5.5 (migration 202612310070_inventory_wastage, PKQ-111): see and write wastage (own kitchen and its freezers).
 * Mahir 4.6 (migration 202612310450_inventory_stock_adjustment, PKQ-200): write a stock adjustment for approval (own kitchen and its freezers).
 * Mahir 4.7 (migration 202612310620_inventory_closing_reconciliation, PKQ-206): see and enter the closing count (own kitchen and its
 * freezers, blind); posting (count.finalise) is not given.
 */
export const KITCHEN_STARTING_CODES: readonly string[] = Object.freeze([
  'item.view', 'location.view', 'stock.adjust.request', 'transfer.view', 'transfer.receive', 'requisition.view', 'requisition.create',
  'count.view', 'count.enter', 'production.batch.view', 'wastage.view', 'wastage.record',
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

/** Store Keeper starting permissions for wastage (Mahir 5.5, seeded by migration 202612310070_inventory_wastage, PKQ-111). */
export const STORE_KEEPER_WASTAGE_CODES: readonly string[] = Object.freeze(['item.view', 'location.view', 'wastage.view', 'wastage.record']);

/** Store Keeper starting permissions for stock adjustments (Mahir 4.6, seeded by migration 202612310450_inventory_stock_adjustment, PKQ-200). */
export const STORE_KEEPER_ADJUSTMENT_CODES: readonly string[] = Object.freeze(['item.view', 'location.view', 'stock.adjust.request']);

/** Store Keeper starting permissions for purchase demands (Mahir 4.3, seeded by migration 202612310370, PKQ-140). */
export const STORE_KEEPER_PURCHASE_DEMAND_CODES: readonly string[] = Object.freeze([
  'item.view', 'location.view', 'purchase.demand.view', 'purchase.demand.create',
]);

/** Store Keeper may add a stock item, not change one (owner 2026-12-30, PKQ-325; seeded by migration 202612310735). */
export const STORE_KEEPER_ITEM_CODES: readonly string[] = Object.freeze(['item.view', 'item.create']);

/**
 * Store Keeper starting permissions (ADR-0019 OQ-5): what the S2, S3,
 * Mahir 5.5, Mahir 4.3, Mahir 4.6 and PKQ-325 migrations seed together, in catalog order.
 */
export const STORE_KEEPER_STARTING_CODES: readonly string[] = Object.freeze(
  inCatalogOrder([...STORE_KEEPER_DEMAND_CODES, ...STORE_KEEPER_COUNT_CODES, ...STORE_KEEPER_WASTAGE_CODES,
    ...STORE_KEEPER_PURCHASE_DEMAND_CODES, ...STORE_KEEPER_ADJUSTMENT_CODES, ...STORE_KEEPER_ITEM_CODES]),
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
  // Mahir 4.4 (contract 6, PKQ-155, PKQ-166; seeded by 202612310390).
  'supplier.payment.record', 'supplier.balance.total',
  'menu.view', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
  // Mahir 9.2 (contract 6, PKQ-236; seeded by 202612310610).
  'booking.view', 'booking.manage',
  'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint',
  'customer.view', 'customer.credit.collect',
  // CRM-3 (contract 2, PKQ-366; seeded by 202612310760).
  'crm.followup.view',
  // Mahir 9.1 (contract 4, PKQ-193; seeded by 202612310600).
  'complaint.view', 'complaint.manage', 'review.view', 'review.manage',
  // POS-5 (pos-5-contract.md 4.1, PKQ-10: a Cashier always asks; seeded by 202612200010).
  'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
  'pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive', 'pos.delivery.charge.edit',
]);

/**
 * Accountant starting permissions (Mahir 4.4, contract 6, PKQ-162, PKQ-163, PKQ-165; seeded by migration
 * 202612310390_inventory_supplier_ledger): the supplier ledger, and the view codes that the bills, returns, purchase
 * rates and day report pages require. No write code of another module, no item.cost.view, no pos.order.view.
 */
export const ACCOUNTANT_STARTING_CODES: readonly string[] = Object.freeze([
  'supplier.payment.record', 'supplier.payment.view', 'supplier.payment.clear', 'supplier.payment.reverse', 'supplier.balance.total',
  'supplier.balance.view', 'item.view', 'uom.view', 'brand.view', 'pack_variant.view', 'supplier.view', 'location.view', 'purchase.view',
  'receipt.view', 'pos.report.view',
  // Mahir 4.4 Part B (contract 6; seeded by 202612310400).
  'supplier.price.view',
  // Mahir 10.1 (contract 7, PKQ-192 Q-7 a, Q-8 a; seeded by 202612310500).
  'accounts.entry.record', 'accounts.ledger.view',
  // DASH-1 (contract 6, PKQ-284; seeded by 202612310650).
  'dashboard.supplier.view',
]);

/** Department screen starting permissions (ADR-0023 D-01; seeded by 202612130010): the two kds.* codes. */
export const STATION_STARTING_CODES: readonly string[] = Object.freeze(['kds.ticket.view', 'kds.ticket.ready']);

/** ADR-0023 D-01 (pos-2-contract.md 4.3): the only codes a STATION user can ever hold. */
export function isStationCode(code: string): boolean {
  return code.startsWith('kds.');
}

/**
 * Starting values (ADR-0015, ADR-0019): Owner everything, Manager every
 * grantable code except MANAGER_NOT_STARTING_CODES (Mahir 10.1), Store Keeper STORE_KEEPER_STARTING_CODES (OQ-5), Kitchen
 * KITCHEN_STARTING_CODES, Cashier CASHIER_STARTING_CODES, Accountant ACCOUNTANT_STARTING_CODES (Mahir 4.4), Station
 * STATION_STARTING_CODES (POS-2); the retired PURCHASER role none. Never applied implicitly at request time
 * (contexts without permissions get none); tests use it explicitly to build contexts.
 */
export function defaultRolePermissions(role: string): readonly string[] {
  if (role === 'OWNER') return ALL_PERMISSION_CODES;
  // Mahir 10.1 and DASH-1 (PKQ-280: the Manager does not start with the supplier figure): MANAGER_NOT_STARTING_CODES.
  if (role === 'MANAGER') return closeUnderRequirements(MANAGER_STARTING_CODES);
  if (role === 'KITCHEN') return closeUnderRequirements(KITCHEN_STARTING_CODES);
  if (role === 'STORE_KEEPER') return closeUnderRequirements(STORE_KEEPER_STARTING_CODES);
  if (role === 'CASHIER') return closeUnderRequirements(CASHIER_STARTING_CODES);
  if (role === 'ACCOUNTANT') return closeUnderRequirements(ACCOUNTANT_STARTING_CODES);
  if (role === 'STATION') return closeUnderRequirements(STATION_STARTING_CODES);
  return [];
}

/**
 * Effective = (role permissions ∪ GRANT) − DENY, then codes whose required
 * codes are not all effective are dropped, repeatedly; Owner always has every
 * code. Owner-only codes are never effective for anyone else, whatever is stored;
 * Owner-and-Manager-only codes (Mahir 4.3 O-14) never for a role other than MANAGER.
 * A STATION user keeps only kds.* codes, whatever the matrix or an override
 * says (ADR-0023 D-01, pos-2-contract.md 4.3 point 1). A user still holding
 * the retired PURCHASER role (Purchaser module removed, owner 2026-12-15) has
 * no permission at all, whatever is stored: he can sign in and sees nothing.
 */
export function effectivePermissions(role: string, rolePermissions: Iterable<string>, overrides: Iterable<PermissionOverride>): string[] {
  if (role === 'OWNER') return [...ALL_PERMISSION_CODES];
  if (role === RETIRED_ROLE) return [];
  const result = new Set<string>(rolePermissions);
  const list = [...overrides];
  for (const override of list) if (override.effect === 'GRANT') result.add(override.code);
  for (const override of list) if (override.effect === 'DENY') result.delete(override.code);
  return closeUnderRequirements([...result].filter(code => !OWNER_ONLY_CODES.has(code) && (role !== 'STATION' || isStationCode(code))
    && (role === 'MANAGER' || !OWNER_MANAGER_ONLY_CODES.has(code))));
}
