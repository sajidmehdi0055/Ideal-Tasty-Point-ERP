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
  // POS-1 (docs/engineering/pos-1-contract.md section 4).
  'menu.manage': ['menu.view'],
  'menu.price': ['menu.view'],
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
  entry('Locations', 'location.view', 'List stock locations'),
  entry('Locations', 'location.manage', 'Create and edit locations'),
  entry('Locations', 'location.deactivate', "Change a location's active status", true),
  entry('Stock', 'stock.view', 'Balances and movements'),
  entry('Stock', 'stock.opening', 'Enter opening stock'),
  entry('Stock', 'stock.adjust', 'Stock adjustments'),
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
  entry('POS menu', 'menu.view', 'See the menu, deals, add-ons, prices and departments'),
  entry('POS menu', 'menu.manage', "Create and edit categories, items, sizes, add-ons and deals; switch them on or off; set an item's department"),
  entry('POS menu', 'menu.price', 'Set and change prices of sizes, deals and add-ons; see price history'),
  entry('POS setup', 'pos.setup', 'Departments, POS counters and tables'),
  entry('Administration', 'users.manage', 'Users, password resets, permissions', true),
  entry('Administration', 'data.import', 'Import master data and opening stock from CSV files', true),
];

export const ALL_CODES: PermissionCode[] = PERMISSION_CATALOG.map(item => item.code);
export const GRANTABLE_CODES: PermissionCode[] = PERMISSION_CATALOG.filter(item => !item.owner_only).map(item => item.code);

/** ADR-0019 D-02 Kitchen starting values (migrations 202612090020 + 202612090050). */
export const KITCHEN_CODES: PermissionCode[] = [
  'item.view', 'location.view', 'transfer.view', 'transfer.receive', 'requisition.view', 'requisition.create',
];

/** ADR-0019 OQ-5 Store Keeper starting values (migrations 202612090040 counts + 202612090050 demands). */
export const STORE_KEEPER_CODES: PermissionCode[] = [
  'item.view', 'location.view', 'transfer.view', 'transfer.send', 'requisition.view', 'requisition.fulfil', 'count.view', 'count.enter',
];

/** Starting values: Owner everything, Manager every grantable code, Store Keeper STORE_KEEPER_CODES, Kitchen KITCHEN_CODES. */
export function defaultPermissions(role: Role): PermissionCode[] {
  if (role === 'OWNER') return [...ALL_CODES];
  if (role === 'MANAGER') return [...GRANTABLE_CODES];
  if (role === 'KITCHEN') return [...KITCHEN_CODES];
  if (role === 'STORE_KEEPER') return [...STORE_KEEPER_CODES];
  return [];
}
