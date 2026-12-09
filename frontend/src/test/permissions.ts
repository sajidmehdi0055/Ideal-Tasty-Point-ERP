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
}

const entry = (group: string, code: string, label: string, owner_only = false): CatalogEntry => ({
  code,
  group,
  label,
  owner_only,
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
  entry('Transfers', 'transfer.view', 'List and open transfers'),
  entry('Transfers', 'transfer.send', 'Send a transfer'),
  entry('Transfers', 'transfer.receive', 'Receive a transfer'),
  entry('Transfers', 'transfer.cancel', 'Cancel a transfer before receipt'),
  entry('Administration', 'users.manage', 'Users, password resets, permissions', true),
];

export const ALL_CODES: PermissionCode[] = PERMISSION_CATALOG.map(item => item.code);
export const GRANTABLE_CODES: PermissionCode[] = PERMISSION_CATALOG.filter(item => !item.owner_only).map(item => item.code);

/** ADR-0015 starting values: Owner everything, Manager every grantable code, Store Keeper none. */
export function defaultPermissions(role: Role): PermissionCode[] {
  if (role === 'OWNER') return [...ALL_CODES];
  if (role === 'MANAGER') return [...GRANTABLE_CODES];
  return [];
}
