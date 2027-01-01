import type { ComponentType, SVGProps } from 'react';
import {
  ArrowLeftRightIcon,
  BoxesIcon,
  CalendarDaysIcon,
  CircleAlertIcon,
  ClipboardCheckIcon,
  ClipboardListIcon,
  ClipboardPenIcon,
  ClockIcon,
  Columns3Icon,
  HistoryIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  MonitorIcon,
  PackageCheckIcon,
  PackageIcon,
  ReceiptTextIcon,
  SlidersHorizontalIcon,
  ShieldCheckIcon,
  ShoppingCartIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
  TruckIcon,
  UploadIcon,
  UserIcon,
  UsersIcon,
  UtensilsIcon,
  WarehouseIcon,
} from '../../design-system/icons';
import { canAny, type PermissionCode, type Role } from '../../lib/auth-types';

export interface NavItem {
  to: string;
  label: string;
  pending: boolean;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Identity 1B: shown only when the user has at least one of these (the screen's view permission). */
  permissions: readonly PermissionCode[];
  /** Mahir 4.1: codes that must ALL be held as well (a screen needing two view permissions, e.g. the Reorder list). */
  alsoRequires?: readonly PermissionCode[];
  /**
   * ADR-0019 D-02 / design section 4: not offered to a Kitchen user in the
   * sidebar. Their view permission is held only because transfers require it
   * (item and location names); the page itself stays permission-checked.
   */
  hiddenForKitchen?: boolean;
  /** POS-2 11.1: roles that never see the entry in the sidebar ("POS setup" for a Cashier; "Kitchen screens" for a STATION). */
  hiddenForRoles?: readonly Role[];
  /**
   * Mahir 4.4 (contract 7): not the screen a user lands on while another entry is offered. A Cashier writes supplier
   * payments, but still starts on the Counter.
   */
  notLanding?: boolean;
  /** Mahir 11.2: in place of `permissions` (then empty): shown when the menu offers the user at least one of these entries. */
  offeredWith?: readonly string[];
  /** What the sidebar badge counts (lib/nav-badges), for screen readers and the tooltip; default "late" (POS-4 riders). */
  badgeNoun?: string;
}

/** A main category. With one entry left for a user it is shown as that entry, a direct link. */
export interface NavSection {
  label: string;
  icon: NavItem['icon'];
  items: NavItem[];
}

// UI-MENU-001 (owner, 2026-12-30; docs/engineering/side-menu-1-contract.md): two levels only, main category and option.
// The order here is the menu's order; the screen after login has its own order (LANDING_ORDER). Names are English.
export const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Dashboard',
    icon: LayoutDashboardIcon,
    items: [
      // DASH-1 (docs/engineering/dash-1-contract.md 1).
      { to: '/dashboard', label: 'Dashboard', pending: false, icon: LayoutDashboardIcon, permissions: ['dashboard.view', 'dashboard.supplier.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
    ],
  },
  {
    label: 'POS',
    icon: ShoppingCartIcon,
    items: [
      { to: '/pos', label: 'Counter', pending: false, icon: ShoppingCartIcon, permissions: ['pos.order.view'], hiddenForKitchen: true },
      // Mahir 9.2 (mahir-9.2-halls-bookings-contract 8): the halls now and the day's bookings, after the Counter.
      { to: '/pos/floor', label: 'Hall status', pending: false, icon: BoxesIcon, permissions: ['booking.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/bookings', label: 'Bookings', pending: false, icon: CalendarDaysIcon, permissions: ['booking.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/shift', label: 'My shift', pending: false, icon: UserIcon, permissions: ['pos.shift.own'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/shifts', label: 'Shifts', pending: false, icon: ClipboardCheckIcon, permissions: ['pos.shift.manage'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      {
        to: '/pos/days',
        label: 'Business days',
        pending: false,
        icon: CalendarDaysIcon,
        permissions: ['pos.day.manage'],
        hiddenForKitchen: true,
      },
      // POS-5 (pos-5-contract 14.1): Approvals (badge: requests the caller may decide, from the start data and the
      // approvals list) and the Day report (Owner / Manager).
      {
        to: '/pos/approvals',
        label: 'Approvals',
        pending: false,
        icon: ShieldCheckIcon,
        permissions: ['pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve', 'pos.discount.request', 'pos.cancel.request', 'pos.refund.request',
          // Mahir 1.11 amendment 1 (13.4): the approver of a Cashier's BLACKLIST request (APPROVALS_CODES).
          'customer.credit.manage'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
        badgeNoun: 'waiting',
      },
      {
        to: '/kds',
        label: 'Kitchen screens',
        pending: false,
        icon: MonitorIcon,
        permissions: ['kds.ticket.view'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
      },
    ],
  },
  {
    label: 'Delivery',
    icon: TruckIcon,
    items: [
      // POS-4 (pos-4-contract 14.1): Riders (badge: late riders, set by the Counter) and Delivery setup.
      { to: '/pos/riders', label: 'Riders', pending: false, icon: TruckIcon, permissions: ['pos.rider.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // Mahir 9.3: the rider hub (display only), right after Riders, for whoever sees riders.
      { to: '/pos/rider-hub', label: 'Rider hub', pending: false, icon: TruckIcon, permissions: ['pos.rider.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
    ],
  },
  {
    label: 'Customers',
    icon: UsersIcon,
    items: [
      { to: '/pos/customers', label: 'Customers', pending: false, icon: UsersIcon, permissions: ['customer.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // CRM-2 (crm-2-customer-lists-contract 5).
      { to: '/pos/customer-lists', label: 'Customer lists', pending: false, icon: UsersIcon, permissions: ['customer.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // CRM-3 (crm-3-follow-up-calls-contract 5).
      { to: '/pos/follow-up-calls', label: 'Follow-up calls', pending: false, icon: ClipboardCheckIcon, permissions: ['crm.followup.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // CRM-4 (crm-4-special-days-contract 5).
      { to: '/pos/special-days', label: 'Special days', pending: false, icon: CalendarDaysIcon, permissions: ['crm.followup.manage'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // CRM-5 (crm-5-reports-contract 1).
      { to: '/pos/crm-reports', label: 'CRM reports', pending: false, icon: TrendingUpIcon, permissions: ['crm.followup.manage'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // Mahir 9.1 (mahir-9.1-complaints-reviews-contract 6).
      { to: '/pos/complaints', label: 'Complaints', pending: false, icon: CircleAlertIcon, permissions: ['complaint.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reviews', label: 'Reviews', pending: false, icon: ClipboardPenIcon, permissions: ['review.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      {
        to: '/pos/credit-approvals',
        label: 'Credit approvals',
        pending: false,
        icon: ShieldCheckIcon,
        permissions: ['pos.credit.approve'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
      },
    ],
  },
  {
    label: 'Sale reports',
    icon: TrendingUpIcon,
    items: [
      // Mahir 8.1: the sales reports, before the Day report, with its permission.
      { to: '/pos/reports/z', label: 'Z-report', pending: false, icon: ReceiptTextIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/registers', label: 'Registers', pending: false, icon: MonitorIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/pack', label: 'Daily pack', pending: false, icon: CalendarDaysIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/sales', label: 'Sale report', pending: false, icon: TrendingUpIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/bills', label: 'Bill wise', pending: false, icon: HistoryIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/items', label: 'Item sale', pending: false, icon: UtensilsIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/categories', label: 'Category & department', pending: false, icon: BoxesIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/hours', label: 'Hourly sales', pending: false, icon: ClockIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // Mahir 8.6: what was cancelled, and the discounts.
      { to: '/pos/reports/cancellations', label: 'Cancellations', pending: false, icon: CircleAlertIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/discounts', label: 'Discounts', pending: false, icon: TrendingDownIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // Mahir 8.7: how each item sells and earns; it shows recipe costs, so Food cost's permission as well.
      { to: '/pos/reports/menu-engineering', label: 'Menu engineering', pending: false, icon: Columns3Icon, permissions: ['pos.report.view'], alsoRequires: ['item.cost.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      // Mahir 8.5: kitchen and delivery time, and the waiters.
      { to: '/pos/reports/timing', label: 'Kitchen & delivery time', pending: false, icon: TruckIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      { to: '/pos/reports/waiters', label: 'Waiter', pending: false, icon: UsersIcon, permissions: ['pos.report.view'], hiddenForKitchen: true, hiddenForRoles: ['STATION'] },
      {
        to: '/pos/reports/day',
        label: 'Day report',
        pending: false,
        icon: ClipboardListIcon,
        permissions: ['pos.report.view'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
      },
    ],
  },
  {
    label: 'Purchase',
    icon: ClipboardListIcon,
    items: [
      // Mahir 4.4 (contract 6): an Accountant holds item, catalog, supplier, location and receipt views only because
      // purchase.view / receipt.view require them; those five entries are not offered (the pages stay permission-checked).
      { to: '/suppliers', label: 'Suppliers', pending: false, icon: TruckIcon, permissions: ['supplier.view'], hiddenForRoles: ['ACCOUNTANT'] },
      { to: '/supplier-balances', label: 'Supplier balances', pending: false, icon: ClipboardListIcon, permissions: ['supplier.balance.view'] },
      {
        to: '/supplier-payments',
        label: 'Supplier payments',
        pending: false,
        icon: ArrowLeftRightIcon,
        permissions: ['supplier.payment.view', 'supplier.payment.record'],
        badgeNoun: 'waiting',
        notLanding: true,
      },
      // Mahir 4.4 Part B (contract 5, 6): the Accountant sees it read-only.
      { to: '/price-list', label: 'Price list', pending: false, icon: ClipboardPenIcon, permissions: ['supplier.price.view'] },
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
      // Mahir 4.4 Part C (contract 5): after Purchase Orders, same right.
      { to: '/repeating-orders', label: 'Repeating orders', pending: false, icon: CalendarDaysIcon, permissions: ['po.view'] },
      // Mahir 4.3 (contract F-1, F-5): demands need purchase.demand.view; returns list receipt.view + purchase.view.
      { to: '/stock/purchase-demands', label: 'Purchase demands', pending: false, icon: ClipboardPenIcon, permissions: ['purchase.demand.view'], hiddenForKitchen: true },
      // Mahir 4.1 F-6: the page needs stock.view and po.view.
      { to: '/stock/reorder', label: 'Reorder list', pending: false, icon: ClipboardListIcon, permissions: ['stock.view'], alsoRequires: ['po.view'], hiddenForKitchen: true },
      // Phase 2E / 2F: appended after the existing Stock entries.
      { to: '/receiving', label: 'Goods Receiving', pending: false, icon: PackageCheckIcon, permissions: ['receipt.view'], hiddenForRoles: ['ACCOUNTANT'] },
      // Mahir 4.2 F-3 (contract D-8): the page needs receipt.view and purchase.view.
      { to: '/stock/purchase-bills', label: 'Purchase bills', pending: false, icon: ReceiptTextIcon, permissions: ['receipt.view'], alsoRequires: ['purchase.view'] },
      { to: '/stock/purchase-returns', label: 'Purchase returns', pending: false, icon: ArrowLeftRightIcon, permissions: ['receipt.view'], alsoRequires: ['purchase.view'] },
    ],
  },
  {
    label: 'Store',
    icon: WarehouseIcon,
    items: [
      { to: '/items', label: 'Item Master', pending: false, icon: PackageIcon, permissions: ['item.view'], hiddenForKitchen: true, hiddenForRoles: ['ACCOUNTANT'] },
      { to: '/stock/ledger', label: 'Stock Ledger', pending: false, icon: BoxesIcon, permissions: ['stock.view'] },
      {
        to: '/stock/locations',
        label: 'Stock Locations',
        pending: false,
        icon: WarehouseIcon,
        permissions: ['location.view'],
        hiddenForKitchen: true,
        hiddenForRoles: ['ACCOUNTANT'],
      },
      { to: '/transfers', label: 'Stock Transfers', pending: false, icon: ArrowLeftRightIcon, permissions: ['transfer.view'] },
      // ADR-0019 D-03.
      { to: '/stock/demands', label: 'Kitchen demands', pending: false, icon: ClipboardPenIcon, permissions: ['requisition.view'] },
      // Mahir 4.5 (issuance contract 4.2, 4.3, 5): the lines still to send; one location's stock (Rs only with item.cost.view).
      { to: '/stock/pending', label: 'Items to send', pending: false, icon: ClipboardListIcon, permissions: ['requisition.view'] },
      { to: '/stock/department-stock', label: 'Department stock', pending: false, icon: BoxesIcon, permissions: ['stock.view'] },
      // Mahir 4.6 (mahir-4.6-adjustment-contract 6): adjust at once or write for approval; badge = waiting documents, set for
      // approvers by the page. Not a landing screen: Store Keeper and Kitchen logins keep the screen they start on today.
      {
        to: '/stock/adjustments',
        label: 'Stock Adjustments',
        pending: false,
        icon: SlidersHorizontalIcon,
        permissions: ['stock.adjust', 'stock.adjust.request'],
        badgeNoun: 'waiting',
        notLanding: true,
      },
      // ADR-0018 D-03.
      { to: '/stock/negative', label: 'Minus stock', pending: false, icon: TrendingDownIcon, permissions: ['stock.negative.view'] },
      // ADR-0019 D-04 (S3); Mahir 4.7 (mahir-4.7-closing-contract 6): "Closing Inventory" (was Stock counts). Kitchen holds
      // count.view from 4.7 (own kitchen and its freezers, D-9). Not a landing screen: every login keeps its start screen.
      { to: '/stock/counts', label: 'Closing Inventory', pending: false, icon: ClipboardCheckIcon, permissions: ['count.view'], notLanding: true },
      // Mahir 4.7: Din ka hisaab (count.finalise, Owner / Manager) and the reasons setup (Owner only).
      { to: '/stock/count-day', label: 'Daily reconciliation', pending: false, icon: CalendarDaysIcon, permissions: ['count.finalise'], notLanding: true },
      // POS-6 (pos-6-contract 11, 7.2): what sales took from each department location.
      { to: '/stock/sales-usage', label: 'Sales usage', pending: false, icon: TrendingDownIcon, permissions: ['stock.view'] },
      // Mahir 6.1: the stock reports; each report checks its own permissions.
      { to: '/stock/reports', label: 'Stock reports', pending: false, icon: TrendingUpIcon, permissions: ['item.cost.view'], hiddenForKitchen: true },
    ],
  },
  {
    label: 'Kitchen & recipes',
    icon: UtensilsIcon,
    items: [
      // RCP-1 / PRD-0 (rcp-1-prd-0-contract 12): Recipes, Recipe approvals (Owner; badge = waiting changes); Production (Mahir 5.4, was Batches).
      { to: '/stock/recipes', label: 'Recipes', pending: false, icon: UtensilsIcon, permissions: ['recipe.view'] },
      // Mahir 5.3 (mahir-5.3-batch-recipe-contract.md 4): batch recipes of WIP items.
      { to: '/stock/batch-recipes', label: 'Batch recipes', pending: false, icon: UtensilsIcon, permissions: ['recipe.view'] },
      {
        to: '/stock/recipe-approvals',
        label: 'Recipe approvals',
        pending: false,
        icon: ShieldCheckIcon,
        permissions: ['recipe.approve'],
        badgeNoun: 'waiting',
      },
      { to: '/stock/production', label: 'Production', pending: false, icon: PackageCheckIcon, permissions: ['production.batch.view'] },
      // Mahir 5.5 (mahir-5.5-wastage-contract 5): badge = waiting entries, set for approvers by the page.
      { to: '/stock/wastage', label: 'Wastage', pending: false, icon: TriangleAlertIcon, permissions: ['wastage.view'], badgeNoun: 'waiting' },
    ],
  },
  {
    label: 'Accounting',
    icon: ReceiptTextIcon,
    items: [
      { to: '/accounts/entries', label: 'Manual entries', pending: false, icon: ClipboardPenIcon, permissions: ['accounts.entry.record', 'accounts.ledger.view'] },
      // Mahir 10.3 (PKQ-260): the Manager writes sorting entries here; badge = lines still to sort, set by the page.
      { to: '/accounts/to-sort', label: 'To sort', pending: false, icon: SlidersHorizontalIcon, permissions: ['accounts.entry.record', 'accounts.ledger.view'], badgeNoun: 'to sort' },
      { to: '/accounts/ledger', label: 'Ledger', pending: false, icon: ReceiptTextIcon, permissions: ['accounts.ledger.view'] },
      { to: '/accounts/trial-balance', label: 'Trial balance', pending: false, icon: ClipboardCheckIcon, permissions: ['accounts.ledger.view'] },
      { to: '/accounts/checks', label: 'Checks', pending: false, icon: ShieldCheckIcon, permissions: ['accounts.ledger.view'] },
      { to: '/accounts/chart', label: 'Chart of accounts', pending: false, icon: ClipboardListIcon, permissions: ['accounts.ledger.view', 'accounts.chart.manage'] },
      { to: '/accounts/automatic', label: 'Automatic entries', pending: false, icon: ArrowLeftRightIcon, permissions: ['accounts.ledger.view', 'accounts.chart.manage'] },
      { to: '/accounts/years', label: 'Years & months', pending: false, icon: CalendarDaysIcon, permissions: ['accounts.ledger.view', 'accounts.period.lock'] },
    ],
  },
  {
    label: 'Settings',
    icon: SlidersHorizontalIcon,
    items: [
      // Mahir 11.2 (mahir-11.2-settings-home-contract.md): links to every setting, for whoever has another entry of this category.
      {
        to: '/settings',
        label: 'All settings',
        pending: false,
        icon: SlidersHorizontalIcon,
        permissions: [],
        offeredWith: ['/catalog-settings', '/pos-setup', '/pos/billing', '/pos/delivery-setup', '/stock/adjustment-reasons', '/stock/count-reasons', '/admin/import'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
        notLanding: true,
      },
      {
        to: '/catalog-settings',
        label: 'Catalog Settings',
        pending: false,
        icon: SlidersHorizontalIcon,
        permissions: ['uom.view', 'brand.view', 'pack_variant.view'],
        hiddenForRoles: ['ACCOUNTANT'],
      },
      {
        to: '/pos-setup',
        label: 'POS setup',
        pending: false,
        icon: UtensilsIcon,
        permissions: ['menu.view', 'pos.setup'],
        hiddenForKitchen: true,
        hiddenForRoles: ['CASHIER'],
      },
      {
        to: '/pos/billing',
        label: 'Billing setup',
        pending: false,
        icon: ReceiptTextIcon,
        permissions: ['pos.bill.setup'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
      },
      {
        to: '/pos/delivery-setup',
        label: 'Delivery setup',
        pending: false,
        icon: SlidersHorizontalIcon,
        permissions: ['pos.rider.manage'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
      },
      // Mahir 4.6: the reasons setup, Owner only.
      { to: '/stock/adjustment-reasons', label: 'Adjustment reasons', pending: false, icon: ClipboardListIcon, permissions: ['stock.adjust.reason.manage'], notLanding: true },
      { to: '/stock/count-reasons', label: 'Variance reasons', pending: false, icon: ClipboardListIcon, permissions: ['count.reason.manage'], notLanding: true },
      // ADR-0017 D-01: Owner only.
      { to: '/admin/import', label: 'Data import', pending: false, icon: UploadIcon, permissions: ['data.import'] },
    ],
  },
  {
    label: 'Users',
    icon: ShieldCheckIcon,
    items: [
      { to: '/admin/users', label: 'Users', pending: false, icon: UsersIcon, permissions: ['users.manage'] },
      // Mahir 11.5 (mahir-11.5-staff-contract.md 7): Owner and Manager; nobody starts here after login.
      { to: '/admin/staff', label: 'Staff', pending: false, icon: UserIcon, permissions: ['staff.view'], notLanding: true },
      {
        to: '/admin/permissions',
        label: 'Roles & permissions',
        pending: false,
        icon: ShieldCheckIcon,
        permissions: ['users.manage'],
      },
      // Mahir 7.3: every login of every user.
      { to: '/admin/devices', label: 'Devices and logins', pending: false, icon: KeyRoundIcon, permissions: ['users.manage'] },
      // Mahir 11.1 (mahir-11.1-activity-contract.md 6, 11): the Owner; no other role starts with the code.
      {
        to: '/admin/activity',
        label: 'Activity',
        pending: false,
        icon: HistoryIcon,
        permissions: ['activity.view'],
        hiddenForKitchen: true,
        hiddenForRoles: ['STATION'],
        notLanding: true,
      },
    ],
  },
];

/**
 * The order in which the screen after login is looked for (HomeRedirect): the menu's order before UI-MENU-001, kept so
 * that regrouping the menu moves nobody's start screen. A screen missing here comes after these, in menu order.
 */
export const LANDING_ORDER: readonly string[] = [
  '/dashboard', '/items', '/catalog-settings', '/suppliers', '/supplier-balances', '/supplier-payments',
  '/price-list', '/purchases', '/purchase-orders', '/repeating-orders', '/stock/locations', '/stock/ledger',
  '/stock/adjustments', '/stock/adjustment-reasons', '/receiving', '/stock/purchase-bills',
  '/stock/purchase-demands', '/stock/purchase-returns', '/transfers', '/stock/demands', '/stock/pending',
  '/stock/department-stock', '/stock/negative', '/stock/counts', '/stock/count-day', '/stock/count-reasons',
  '/stock/recipes', '/stock/batch-recipes', '/stock/recipe-approvals', '/stock/production', '/stock/wastage',
  '/stock/sales-usage', '/stock/reorder', '/stock/reports', '/pos', '/pos/floor', '/pos/bookings', '/pos/shift',
  '/pos/shifts', '/pos/customers', '/pos/complaints', '/pos/reviews', '/pos/credit-approvals', '/pos/approvals',
  '/pos/reports/z', '/pos/reports/registers', '/pos/reports/pack', '/pos/reports/sales', '/pos/reports/bills',
  '/pos/reports/items', '/pos/reports/categories', '/pos/reports/hours', '/pos/reports/timing',
  '/pos/reports/waiters', '/pos/reports/day', '/pos/riders', '/pos/rider-hub', '/pos/delivery-setup', '/kds',
  '/pos/days', '/pos/billing', '/pos-setup', '/accounts/entries', '/accounts/ledger', '/accounts/trial-balance',
  '/accounts/chart', '/accounts/years', '/admin/users', '/admin/permissions', '/admin/devices', '/admin/import',
];

/** The menu entry a page belongs to: the longest address that is the page itself or above it. */
export function navPathFor(pathname: string): string | null {
  return NAV_SECTIONS.flatMap(section => section.items.map(item => item.to))
    .filter(to => pathname === to || pathname.startsWith(`${to}/`))
    .reduce<string | null>((best, to) => (best === null || to.length > best.length ? to : best), null);
}

/** The main category a page belongs to, of those this user has. */
export function categoryOf(sections: readonly NavSection[], pathname: string): string | null {
  const path = navPathFor(pathname);
  return sections.find(section => section.items.some(item => item.to === path))?.label ?? null;
}

/** The entries the signed-in user may see; a section with none left is not shown. */
export function navSectionsFor(permissions: readonly PermissionCode[], role?: Role): NavSection[] {
  const user = { permissions: [...permissions] };
  const visible = (item: NavItem): boolean =>
    (item.offeredWith
      ? NAV_SECTIONS.some(section => section.items.some(other => item.offeredWith?.includes(other.to) && visible(other)))
      : canAny(user, item.permissions)) &&
    (item.alsoRequires ?? []).every(code => canAny(user, [code])) &&
    !(role === 'KITCHEN' && item.hiddenForKitchen) &&
    !(role !== undefined && item.hiddenForRoles?.includes(role));
  return NAV_SECTIONS.map(section => ({ ...section, items: section.items.filter(visible) })).filter(
    section => section.items.length > 0,
  );
}
