import type { ComponentType, SVGProps } from 'react';
import {
  BoxesIcon,
  PackageIcon,
  ReceiptTextIcon,
  SlidersHorizontalIcon,
  TruckIcon,
  UsersIcon,
  WarehouseIcon,
} from '../../design-system/icons';
import type { Role } from '../../lib/auth-types';

export interface NavItem {
  to: string;
  label: string;
  pending: boolean;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
}

export interface NavSection {
  label: string;
  items: NavItem[];
  /** Only rendered for these roles (Identity 1A: Administration is Owner only). Absent = everyone. */
  roles?: readonly Role[];
}

// UI-UOM-001: sections match the approved Figma sidebar (node 4:2) — Item
// Master and Catalog Settings (UOM Master live, Brands/Pack Variants tabs
// pending) under Inventory, plus placeholder-only Purchasing. Stock Locations
// and Stock Ledger are live since UI-STOCK-002.
export const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Inventory',
    items: [
      { to: '/items', label: 'Item Master', pending: false, icon: PackageIcon },
      { to: '/catalog-settings', label: 'Catalog Settings', pending: false, icon: SlidersHorizontalIcon },
    ],
  },
  {
    label: 'Purchasing',
    items: [
      { to: '/suppliers', label: 'Suppliers', pending: true, icon: TruckIcon },
      { to: '/purchases', label: 'Purchases & Rates', pending: true, icon: ReceiptTextIcon },
    ],
  },
  {
    label: 'Stock',
    items: [
      { to: '/stock/locations', label: 'Stock Locations', pending: false, icon: WarehouseIcon },
      { to: '/stock/ledger', label: 'Stock Ledger', pending: false, icon: BoxesIcon },
    ],
  },
  {
    label: 'Administration',
    roles: ['OWNER'],
    items: [{ to: '/admin/users', label: 'Users', pending: false, icon: UsersIcon }],
  },
];

/** The sections the signed-in user may see. */
export function navSectionsFor(role: Role): NavSection[] {
  return NAV_SECTIONS.filter(section => !section.roles || section.roles.includes(role));
}
