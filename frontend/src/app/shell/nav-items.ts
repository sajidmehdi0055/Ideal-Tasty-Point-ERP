import type { ComponentType, SVGProps } from 'react';
import {
  ArrowLeftRightIcon,
  BoxesIcon,
  ClipboardListIcon,
  PackageCheckIcon,
  PackageIcon,
  ReceiptTextIcon,
  SlidersHorizontalIcon,
  ShieldCheckIcon,
  TrendingDownIcon,
  TruckIcon,
  UploadIcon,
  UsersIcon,
  WarehouseIcon,
} from '../../design-system/icons';
import { canAny, type PermissionCode } from '../../lib/auth-types';

export interface NavItem {
  to: string;
  label: string;
  pending: boolean;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Identity 1B: shown only when the user has at least one of these (the screen's view permission). */
  permissions: readonly PermissionCode[];
}

export interface NavSection {
  label: string;
  items: NavItem[];
}

// UI-UOM-001: sections match the approved Figma sidebar (node 4:2) — Item
// Master and Catalog Settings (UOM Master live, Brands/Pack Variants tabs
// pending) under Inventory, plus placeholder-only Purchasing. Stock Locations
// and Stock Ledger are live since UI-STOCK-002.
export const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Inventory',
    items: [
      { to: '/items', label: 'Item Master', pending: false, icon: PackageIcon, permissions: ['item.view'] },
      {
        to: '/catalog-settings',
        label: 'Catalog Settings',
        pending: false,
        icon: SlidersHorizontalIcon,
        permissions: ['uom.view', 'brand.view', 'pack_variant.view'],
      },
    ],
  },
  {
    label: 'Purchasing',
    items: [
      { to: '/suppliers', label: 'Suppliers', pending: false, icon: TruckIcon, permissions: ['supplier.view'] },
      {
        to: '/purchases',
        label: 'Purchases & Rates',
        pending: false,
        icon: ReceiptTextIcon,
        permissions: ['purchase.view'],
      },
      {
        to: '/purchase-orders',
        label: 'Purchase Orders',
        pending: false,
        icon: ClipboardListIcon,
        permissions: ['po.view'],
      },
    ],
  },
  {
    label: 'Stock',
    items: [
      {
        to: '/stock/locations',
        label: 'Stock Locations',
        pending: false,
        icon: WarehouseIcon,
        permissions: ['location.view'],
      },
      { to: '/stock/ledger', label: 'Stock Ledger', pending: false, icon: BoxesIcon, permissions: ['stock.view'] },
      // Phase 2E / 2F: appended after the existing Stock entries.
      { to: '/receiving', label: 'Goods Receiving', pending: false, icon: PackageCheckIcon, permissions: ['receipt.view'] },
      { to: '/transfers', label: 'Stock Transfers', pending: false, icon: ArrowLeftRightIcon, permissions: ['transfer.view'] },
      // ADR-0018 D-03.
      { to: '/stock/negative', label: 'Minus stock', pending: false, icon: TrendingDownIcon, permissions: ['stock.negative.view'] },
    ],
  },
  {
    label: 'Administration',
    items: [
      { to: '/admin/users', label: 'Users', pending: false, icon: UsersIcon, permissions: ['users.manage'] },
      {
        to: '/admin/permissions',
        label: 'Roles & permissions',
        pending: false,
        icon: ShieldCheckIcon,
        permissions: ['users.manage'],
      },
      // ADR-0017 D-01: Owner only.
      { to: '/admin/import', label: 'Data import', pending: false, icon: UploadIcon, permissions: ['data.import'] },
    ],
  },
];

/** The entries the signed-in user may see; a section with none left is not shown. */
export function navSectionsFor(permissions: readonly PermissionCode[]): NavSection[] {
  const user = { permissions: [...permissions] };
  return NAV_SECTIONS.map(section => ({ ...section, items: section.items.filter(item => canAny(user, item.permissions)) })).filter(
    section => section.items.length > 0,
  );
}
