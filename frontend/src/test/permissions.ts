import type { PermissionCode, Role } from '../lib/auth-types';

/**
 * Test fixture: the ADR-0015 permission catalog, in ADR order, in the
 * `PermissionInfo` shape of docs/engineering/identity-1b-contract.md. The app
 * itself never hard-codes this list — it reads `GET /api/permissions`.
 */
export interface CatalogEntry {
  code: PermissionCode;
  group: string;
  label: string;
  owner_only: boolean;
  requires: PermissionCode[];
}

/** ADR-0015 "Required permissions" table. */
export const REQUIRES: Record<PermissionCode, PermissionCode[]> = {
  'item.create': ['item.view'],
  'item.edit': ['item.view'],
  'uom.manage': ['uom.view'],
  'brand.manage': ['brand.view'],
  'pack_variant.view': ['item.view', 'brand.view', 'uom.view'],
  'pack_variant.manage': ['pack_variant.view'],
  'supplier.manage': ['supplier.view'],
  'purchase.view': ['supplier.view', 'item.view'],
  'purchase.record': ['purchase.view'],
  'po.view': ['supplier.view', 'item.view'],
  'po.manage': ['po.view'],
  'receipt.view': ['supplier.view', 'item.view', 'location.view'],
  'receipt.create': ['receipt.view', 'po.view'],
  'location.manage': ['location.view'],
  'stock.view': ['location.view', 'item.view'],
  'stock.opening': ['stock.view'],
  'stock.adjust': ['stock.view'],
  // Mahir 4.6 (docs/engineering/mahir-4.6-adjustment-contract.md 6).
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
  'count.view': ['location.view', 'item.view'],
  'count.enter': ['count.view'],
  'count.finalise': ['count.view', 'stock.view'],
  // Mahir 4.7 (mahir-4.7-closing-contract 6).
  'count.reason.manage': ['count.view'],
  // POS-1 (docs/engineering/pos-1-contract.md section 4).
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
  // Mahir 9.4 (docs/engineering/mahir-9.4-groups-levels-contract.md 5).
  'customer.export': ['customer.credit.manage'],
  // CRM-3 (docs/engineering/crm-3-follow-up-calls-contract.md 2).
  'crm.followup.view': ['customer.view'],
  'crm.followup.manage': ['crm.followup.view'],
  // POS-4 (docs/engineering/pos-4-contract.md 4.1).
  'pos.rider.view': ['pos.order.view'],
  'pos.rider.manage': ['pos.rider.view'],
  'pos.delivery.handover': ['pos.rider.view', 'pos.order.done'],
  'pos.rider.receive': ['pos.rider.view', 'pos.payment.take'],
  'pos.rider.alert': ['pos.rider.view'],
  'pos.delivery.charge.edit': ['pos.order.create'],
  'pos.day.close.override': ['pos.day.manage'],
  // RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 4.1).
  'recipe.view': ['item.view'],
  'recipe.manage': ['recipe.view', 'pack_variant.view'],
  'recipe.approve': ['recipe.view'],
  'production.batch.view': ['location.view', 'item.view'],
  'production.batch.record': ['production.batch.view'],
  // Mahir 5.5 (docs/engineering/mahir-5.5-wastage-contract.md 2).
  'wastage.view': ['location.view', 'item.view'],
  'wastage.record': ['wastage.view'],
  'wastage.approve': ['wastage.view'],
  // POS-5 (docs/engineering/pos-5-contract.md 4.1).
  'pos.discount.request': ['pos.order.view'],
  'pos.discount.approve': ['pos.order.view'],
  'pos.cancel.request': ['pos.order.view'],
  'pos.cancel.approve': ['pos.order.view'],
  'pos.refund.request': ['pos.order.view'],
  'pos.refund.approve': ['pos.order.view'],
  'pos.rider.writeoff': ['pos.rider.view'],
  // Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 6): `pos.report.view` requires nothing any more.
  'supplier.payment.clear': ['supplier.payment.view'],
  'supplier.payment.reverse': ['supplier.payment.view'],
  'supplier.balance.total': ['supplier.payment.record'],
  // Mahir 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 6).
  'supplier.price.view': ['purchase.view'],
  'supplier.price.manage': ['supplier.price.view'],
  // DASH-1 (docs/engineering/dash-1-contract.md 6).
  'dashboard.supplier.view': ['supplier.balance.view'],
  'pos.writeoff.alert': ['pos.rider.view'],
  'pos.refund.cash_alert': ['pos.order.view'],
  // Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 4).
  'complaint.view': ['pos.order.view', 'customer.view'],
  'complaint.manage': ['complaint.view'],
  'review.view': ['pos.order.view', 'customer.view'],
  'review.manage': ['review.view'],
  // Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 4).
  'staff.manage': ['staff.view'],
  // Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 6).
  'booking.view': ['pos.order.view'],
  'booking.manage': ['booking.view'],
};

const entry = (group: string, code: string, label: string, owner_only = false): CatalogEntry => ({
  code,
  group,
  label,
  owner_only,
  requires: REQUIRES[code] ?? [],
});

export const PERMISSION_CATALOG: CatalogEntry[] = [
  entry('Items', 'item.view', 'List and open items'),
  entry('Items', 'item.create', 'Create items'),
  entry('Items', 'item.edit', 'Edit items'),
  entry('Catalog', 'uom.view', 'List units'),
  entry('Catalog', 'uom.manage', 'Create, edit, activate, deactivate units'),
  entry('Catalog', 'brand.view', 'List brands'),
  entry('Catalog', 'brand.manage', 'Create, edit, activate, deactivate brands'),
  entry('Catalog', 'pack_variant.view', 'List pack variants'),
  entry('Catalog', 'pack_variant.manage', 'Create, edit, activate, deactivate pack variants'),
  entry('Suppliers', 'supplier.view', 'List suppliers'),
  entry('Suppliers', 'supplier.manage', 'Create and edit suppliers'),
  entry('Suppliers', 'supplier.deactivate', "Change a supplier's active status", true),
  entry('Purchases', 'purchase.view', 'List purchase records and rate comparison'),
  entry('Purchases', 'purchase.record', 'Create a purchase record'),
  entry('Purchase orders', 'po.view', 'List and open purchase orders'),
  entry('Purchase orders', 'po.manage', 'Create, edit, cancel, close purchase orders'),
  entry('Receiving', 'receipt.view', 'List and open goods receipts'),
  entry('Receiving', 'receipt.create', 'Receive goods'),
  entry('Supplier payments', 'supplier.payment.record', 'Write a supplier payment (the Owner approves it); see own payments'),
  entry('Supplier payments', 'supplier.payment.view', 'See all supplier payments, with CSV'),
  entry('Supplier payments', 'supplier.payment.clear', 'Mark a supplier cheque cleared or bounced'),
  entry('Supplier payments', 'supplier.payment.reverse', 'Ask for the reversal of a supplier payment (the Owner approves it)'),
  entry('Supplier payments', 'supplier.balance.total', "See a supplier's total balance in the payment form (no details)"),
  entry('Supplier payments', 'supplier.balance.view', 'See supplier balances and statements, with CSV'),
  entry('Supplier payments', 'supplier.payment.approve', 'Approve or reject supplier payments and reversals', true),
  entry('Supplier payments', 'supplier.opening.manage', "Enter and correct a supplier's opening balance", true),
  entry('Price list', 'supplier.price.view', 'See the price list and the agreed rate in PO, receiving and rate comparison'),
  entry('Price list', 'supplier.price.manage', 'Set, change and stop an agreed rate'),
  entry('Locations', 'location.view', 'List stock locations'),
  entry('Locations', 'location.manage', 'Create and edit locations'),
  entry('Locations', 'location.deactivate', "Change a location's active status", true),
  entry('Stock', 'stock.view', 'Balances and movements'),
  entry('Stock', 'stock.opening', 'Enter opening stock'),
  entry('Stock', 'stock.adjust', 'Stock adjustments'),
  entry('Stock', 'stock.adjust.request', 'Write a stock adjustment for approval; see the adjustment lists (a Kitchen login: its own kitchen)'),
  entry('Stock', 'stock.adjust.reason.manage', 'Set up the stock adjustment reasons', true),
  entry('Stock', 'stock.negative.view', 'See items below zero'),
  entry('Transfers', 'transfer.view', 'List and open transfers'),
  entry('Transfers', 'transfer.send', 'Send a transfer'),
  entry('Transfers', 'transfer.receive', 'Receive a transfer'),
  entry('Transfers', 'transfer.receive_excess', 'Receive more than was sent'),
  entry('Transfers', 'transfer.cancel', 'Cancel a transfer before receipt'),
  entry('Kitchen demands', 'requisition.view', 'List and open kitchen demands'),
  entry('Kitchen demands', 'requisition.create', 'Create a demand; cancel own demand while nothing is sent'),
  entry('Kitchen demands', 'requisition.approve', 'Approve or reject demand lines that need approval'),
  entry('Kitchen demands', 'requisition.fulfil', 'Send stock from a demand; close an open remainder'),
  entry('Kitchen demands', 'requisition.cancel', 'Cancel any demand while nothing is sent'),
  entry('Stock count', 'count.view', 'List and open stock counts (without book quantities)'),
  entry('Stock count', 'count.enter', 'Start a count, enter counted quantities and submit'),
  entry('Stock count', 'count.finalise', 'See book quantities and differences; finalise, send back for recount or cancel a count'),
  entry('Stock count', 'count.reason.manage', 'Set up the count difference reasons', true),
  entry('POS menu', 'menu.view', 'See the menu, deals, add-ons, prices and departments'),
  entry('POS menu', 'menu.manage', "Create and edit categories, items, sizes, add-ons and deals; switch them on or off; set an item's department"),
  entry('POS menu', 'menu.price', 'Set and change prices of sizes, deals and add-ons; see price history'),
  entry('POS menu', 'menu.availability', 'Switch an item or deal "not available today" and back; sell an item outside its food timing'),
  entry('POS setup', 'pos.setup', 'Departments, POS counters and tables'),
  entry('POS orders', 'pos.order.view', 'See the order board and orders, with prices; the POS start data (counters, tables)'),
  entry('POS orders', 'pos.order.create', 'Take orders and add items to a sent order'),
  entry('POS orders', 'pos.order.done', 'Mark an order Done at hand-over (also closes tickets not marked Ready, after a confirmation)'),
  entry('POS orders', 'pos.day.manage', 'Start and close the business day'),
  entry('POS orders', 'pos.day.close.override', 'Close the day while riders are still out (what they owe carries to the next day)'),
  // Mahir 9.2 (mahir-9.2-halls-bookings-contract 6): "Tables and bookings" after "POS orders".
  entry('Tables and bookings', 'booking.view', 'See the hall now and the bookings'),
  entry('Tables and bookings', 'booking.manage', 'Write, change, seat and cancel bookings'),
  entry('POS payments', 'pos.shift.own', 'Open, see and close my own shift at a counter'),
  entry('POS payments', 'pos.cash.inout', 'Cash in and cash out (with a reason) in my own shift'),
  entry('POS payments', 'pos.payment.take', 'Take payments (Pay & Send, pay later) in my own shift'),
  entry('POS payments', 'pos.payment.credit', 'Use Credit (udhaar) in a payment, and ask for approval over the limit'),
  entry('POS payments', 'pos.bill.reprint', 'Reprint a receipt (printed "Duplicate")'),
  entry('POS payments', 'pos.shift.manage', 'See every shift with its cash figures, close a shift left open, review closed shifts'),
  entry('POS payments', 'pos.bill.setup', 'Payment methods, receipt text and the tax setting'),
  entry('Customers and credit', 'pos.credit.approve', "Approve or reject a credit bill over the customer's limit"),
  entry('Customers and credit', 'customer.view', 'Find customers; see their outstanding, limit and ledger'),
  entry('Customers and credit', 'customer.credit.manage', 'Add and edit customers, credit allowed and limit, enter the opening balance, approve or remove a blacklist'),
  entry('Customers and credit', 'customer.credit.collect', "Receive a credit customer's payment at the counter (into my own shift)"),
  // Mahir 9.4 (contract 5): seeded to no role.
  entry('Customers and credit', 'customer.export', 'Take out the customer list as a file, with every phone number'),
  // CRM-3 (contract 2, PKQ-366).
  entry('Customers and credit', 'crm.followup.view', 'See and answer the follow-up calls given to me'),
  entry('Customers and credit', 'crm.followup.manage', 'See all follow-up calls, make, change and cancel them, and set or remove "do not contact"'),
  // Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 4).
  entry('Complaints and reviews', 'complaint.view', 'See customer complaints, with CSV'),
  entry('Complaints and reviews', 'complaint.manage', 'Write, assign, work on, close and reopen complaints'),
  entry('Complaints and reviews', 'review.view', 'See customer reviews, with CSV'),
  entry('Complaints and reviews', 'review.manage', 'Write customer reviews'),
  // POS-5 (pos-5-contract 4.1): "POS approvals" after "Customers and credit".
  entry('POS approvals', 'pos.discount.request', 'Ask for a discount on an unpaid order (an Owner or Manager approves)'),
  entry('POS approvals', 'pos.discount.approve', 'Give a discount directly (with a reason) and approve or reject discount requests'),
  entry('POS approvals', 'pos.cancel.request', 'Ask to cancel items or a whole order (an Owner or Manager approves)'),
  entry('POS approvals', 'pos.cancel.approve', 'Cancel items or orders directly (with a reason) and approve or reject cancel requests'),
  entry('POS approvals', 'pos.refund.request', 'Ask to refund a paid bill (cash from my own shift; an Owner or Manager approves)'),
  entry('POS approvals', 'pos.refund.approve', 'Refund a paid bill directly (with a reason; cash from my own shift) and approve or reject refund requests'),
  entry('POS approvals', 'pos.refund.cash_alert', 'Get the "card / JazzCash refunded in cash" notification', true),
  entry('Riders and delivery', 'pos.rider.view', 'See riders, what each owes and their hand-overs'),
  entry('Riders and delivery', 'pos.rider.manage', 'Riders list and delivery areas (charge and return time)'),
  entry('Riders and delivery', 'pos.delivery.handover', 'Hand delivery orders to a rider (and give him change from my shift)'),
  entry('Riders and delivery', 'pos.rider.receive', "Receive a rider's money for his orders (into my own shift)"),
  entry('Riders and delivery', 'pos.rider.alert', 'Get the "rider late" notification'),
  entry('Riders and delivery', 'pos.delivery.charge.edit', 'Change or remove the delivery charge of one order, or correct its area / address (with a reason)'),
  entry('Riders and delivery', 'pos.rider.writeoff', 'Write off what a rider never brought back (orders and change), with a reason'),
  entry('Riders and delivery', 'pos.writeoff.alert', 'Get the "rider written off" notification', true),
  entry('POS reports', 'pos.report.view', 'See and print the day-close report (sales, payments and cash, discounts / cancels / refunds, items, outstanding)'),
  entry('Kitchen screens', 'kds.ticket.view', "See department tickets (a department screen: only its own department)"),
  entry('Kitchen screens', 'kds.ticket.ready', 'Mark tickets or lines Ready and take a Ready back'),
  entry('Recipes', 'recipe.view', 'See menu recipes, their history and waiting changes'),
  entry('Recipes', 'recipe.manage', "Enter and change menu recipes (after a recipe's first version, a change by anyone but an Owner waits for the Owner)"),
  entry('Recipes', 'recipe.approve', 'Approve or reject recipe changes', true),
  entry('Production', 'production.batch.view', 'See batch entries (a Kitchen login: its own kitchen)'),
  entry('Production', 'production.batch.record', 'Record a batch made in a kitchen and reverse a wrong one'),
  entry('Wastage', 'wastage.view', 'See wastage (a Kitchen login: its own kitchen)'),
  entry('Wastage', 'wastage.record', 'Write wastage for approval'),
  entry('Wastage', 'wastage.approve', 'Approve or reject wastage (works only for Owner and Manager logins)'),
  // Mahir 10.1 (mahir-10.1-ledger-core-contract.md 7; PKQ-192): the last two are Owner-only, never grantable.
  entry('Accounts', 'accounts.entry.record', 'Write an accounting entry (the Owner approves it) and ask for its reversal; see own entries; see and sort the list "To sort"'),
  entry('Accounts', 'accounts.ledger.view', 'See all accounting entries, the ledger and the trial balance, with CSV (they show sales, profit and stock value)'),
  entry('Accounts', 'accounts.chart.manage', 'Add, rename, renumber and switch off accounts'),
  entry('Accounts', 'accounts.period.lock', 'Add the next financial year and lock a finished month'),
  entry('Accounts', 'accounts.entry.approve', 'Approve or reject accounting entries', true),
  entry('Accounts', 'accounts.period.reopen', 'Set up the accounts and reopen a locked month', true),
  entry('Dashboard', 'dashboard.view', 'See the dashboard (sales, cash, riders, approvals)'),
  entry('Dashboard', 'dashboard.supplier.view', 'See what is owed to suppliers on the dashboard'),
  entry('Staff', 'staff.view', 'See the staff list with phone numbers (works only for Owner and Manager logins)'),
  entry('Staff', 'staff.manage', 'Add and change staff and positions, mark someone as left or back (works only for Owner and Manager logins)'),
  entry('Administration', 'users.manage', 'Users, password resets, permissions', true),
  entry('Administration', 'data.import', 'Import master data and opening stock from CSV files', true),
  // Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 6): grantable, no role starts with it.
  entry('Administration', 'activity.view', 'See the activity log (who did what) and the order trail'),
];

export const ALL_CODES: PermissionCode[] = PERMISSION_CATALOG.map(item => item.code);
export const GRANTABLE_CODES: PermissionCode[] = PERMISSION_CATALOG.filter(item => !item.owner_only).map(item => item.code);
/** Mahir 10.1 (contract status block, PKQ-192): grantable codes the Manager does not start with (backend MANAGER_NOT_STARTING_CODES). */
export const MANAGER_NOT_STARTING_CODES: readonly PermissionCode[] = ['accounts.ledger.view', 'accounts.chart.manage', 'accounts.period.lock', 'dashboard.supplier.view', 'customer.export', 'activity.view'];
export const MANAGER_CODES: PermissionCode[] = GRANTABLE_CODES.filter(code => !MANAGER_NOT_STARTING_CODES.includes(code));

/** ADR-0019 D-02 Kitchen starting values (migrations 202612090020 + 202612090050), RCP-1 4.1 adds production.batch.view only (m-1). */
export const KITCHEN_CODES: PermissionCode[] = [
  'item.view', 'location.view', 'transfer.view', 'transfer.receive', 'requisition.view', 'requisition.create', 'production.batch.view',
  // Mahir 5.5 (contract 2): Kitchen writes wastage for approval.
  'wastage.view', 'wastage.record',
  // Mahir 4.6 (contract 6): Kitchen writes a stock adjustment for approval.
  'stock.adjust.request',
  // Mahir 4.7 (contract D-9): Kitchen enters the closing count of its kitchen and freezers.
  'count.view', 'count.enter',
];

/** ADR-0019 OQ-5 Store Keeper starting values (migrations 202612090040 counts + 202612090050 demands). */
export const STORE_KEEPER_CODES: PermissionCode[] = [
  'item.view', 'location.view', 'transfer.view', 'transfer.send', 'requisition.view', 'requisition.fulfil', 'count.view', 'count.enter',
  // Mahir 5.5 (contract 2): Store Keeper writes wastage for approval.
  'wastage.view', 'wastage.record',
  // Mahir 4.6 (contract 6): Store Keeper writes a stock adjustment for approval.
  'stock.adjust.request',
  // Owner 2026-12-30 (PKQ-325): adds a stock item, never changes one.
  'item.create',
];

/**
 * POS-2 4.1 Cashier starting values (migration 202612130010 part 16; pos.day.manage by owner O-2, 2026-12-11),
 * POS-3 4.1 additions (migration 202612140010 part 16), POS-4 4.1 additions (not pos.day.close.override).
 */
export const CASHIER_CODES: PermissionCode[] = [
  'menu.view', 'pos.order.view', 'pos.order.create', 'pos.order.done', 'pos.day.manage',
  'pos.shift.own', 'pos.cash.inout', 'pos.payment.take', 'pos.payment.credit', 'pos.bill.reprint', 'customer.view', 'customer.credit.collect',
  // CRM-3 (contract 2).
  'crm.followup.view',
  'pos.rider.view', 'pos.delivery.handover', 'pos.rider.receive', 'pos.delivery.charge.edit',
  // POS-5 4.1 (PKQ-10: a Cashier always asks).
  'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
  // Mahir 4.4 (contract 6): writes supplier payments and sees the supplier's total.
  'supplier.payment.record', 'supplier.balance.total',
  // Mahir 9.1 (contract 4).
  'complaint.view', 'complaint.manage', 'review.view', 'review.manage',
  // Mahir 9.2 (contract 6): sees the hall and writes bookings.
  'booking.view', 'booking.manage',
];

/** Mahir 4.4 (contract 6) Accountant starting values. */
export const ACCOUNTANT_CODES: PermissionCode[] = [
  'supplier.payment.record', 'supplier.payment.view', 'supplier.payment.clear', 'supplier.payment.reverse', 'supplier.balance.total', 'supplier.balance.view',
  'item.view', 'uom.view', 'brand.view', 'pack_variant.view', 'supplier.view', 'location.view', 'purchase.view', 'receipt.view', 'pos.report.view',
  // Mahir 4.4 Part B (contract 6).
  'supplier.price.view',
  // Mahir 10.1 (contract 7; PKQ-192 Q-7 a, Q-8 a).
  'accounts.entry.record', 'accounts.ledger.view',
  // DASH-1 (contract 6).
  'dashboard.supplier.view',
];

/** POS-2 4.1 Department screen (STATION) starting values: only kds.* codes, ever (4.3). */
export const STATION_CODES: PermissionCode[] = ['kds.ticket.view', 'kds.ticket.ready'];

/** Starting values: Owner everything, Manager every grantable code but MANAGER_NOT_STARTING_CODES, Store Keeper, Kitchen, Cashier, Accountant and Station their lists. */
export function defaultPermissions(role: Role): PermissionCode[] {
  if (role === 'OWNER') return [...ALL_CODES];
  if (role === 'MANAGER') return [...MANAGER_CODES];
  if (role === 'KITCHEN') return [...KITCHEN_CODES];
  if (role === 'STORE_KEEPER') return [...STORE_KEEPER_CODES];
  if (role === 'CASHIER') return [...CASHIER_CODES];
  if (role === 'ACCOUNTANT') return [...ACCOUNTANT_CODES];
  if (role === 'STATION') return [...STATION_CODES];
  return [];
}
