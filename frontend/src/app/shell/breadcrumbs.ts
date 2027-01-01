interface Breadcrumb {
  title: string;
  crumbs: string[];
  /** The address of a crumb above the page, where the design makes it a link (Mahir 11.1). */
  links?: Readonly<Record<string, string>>;
}

export function getBreadcrumb(pathname: string): Breadcrumb {
  if (pathname === '/dashboard') return { title: 'Dashboard', crumbs: ['Dashboard'] };
  if (pathname === '/items') return { title: 'Item Master', crumbs: ['Store', 'Item Master'] };
  if (pathname === '/items/new') return { title: 'New item', crumbs: ['Store', 'Item Master', 'New item'] };
  if (/^\/items\/[^/]+\/edit$/.test(pathname)) {
    return { title: 'Edit item', crumbs: ['Store', 'Item Master', 'Edit item'] };
  }
  if (pathname === '/catalog-settings') return { title: 'Catalog Settings', crumbs: ['Settings', 'Catalog Settings'] };
  if (pathname === '/suppliers') return { title: 'Suppliers', crumbs: ['Purchase', 'Suppliers'] };
  // Mahir 4.4 (mahir-4.4-supplier-ledger-contract 7).
  if (pathname === '/supplier-balances') return { title: 'Supplier balances', crumbs: ['Purchase', 'Supplier balances'] };
  if (/^\/supplier-balances\/[^/]+$/.test(pathname)) {
    return { title: 'Statement', crumbs: ['Purchase', 'Supplier balances', 'Statement'] };
  }
  if (pathname === '/supplier-payments') return { title: 'Supplier payments', crumbs: ['Purchase', 'Supplier payments'] };
  if (pathname === '/price-list') return { title: 'Price list', crumbs: ['Purchase', 'Price list'] };
  if (pathname === '/purchases') return { title: 'Purchases & Rates', crumbs: ['Purchase', 'Purchases & Rates'] };
  if (pathname === '/purchase-orders') return { title: 'Purchase Orders', crumbs: ['Purchase', 'Purchase Orders'] };
  if (pathname === '/repeating-orders') return { title: 'Repeating orders', crumbs: ['Purchase', 'Repeating orders'] };
  if (/^\/purchase-orders\/[^/]+$/.test(pathname)) {
    return { title: 'Purchase order', crumbs: ['Purchase', 'Purchase Orders', 'Purchase order'] };
  }
  if (pathname === '/stock/locations') return { title: 'Stock Locations', crumbs: ['Store', 'Stock Locations'] };
  if (pathname === '/stock/ledger') return { title: 'Stock Ledger', crumbs: ['Store', 'Stock Ledger'] };
  if (pathname === '/receiving') return { title: 'Goods Receiving', crumbs: ['Purchase', 'Goods Receiving'] };
  if (pathname === '/transfers') return { title: 'Stock Transfers', crumbs: ['Store', 'Stock Transfers'] };
  if (pathname === '/stock/negative') return { title: 'Minus stock', crumbs: ['Store', 'Minus stock'] };
  if (pathname === '/stock/demands') return { title: 'Kitchen demands', crumbs: ['Store', 'Kitchen demands'] };
  if (/^\/stock\/demands\/[^/]+$/.test(pathname)) return { title: 'Demand', crumbs: ['Store', 'Kitchen demands', 'Demand'] };
  if (pathname === '/stock/pending') return { title: 'Items to send', crumbs: ['Store', 'Items to send'] };
  if (pathname === '/stock/department-stock') return { title: 'Department stock', crumbs: ['Store', 'Department stock'] };
  // Mahir 4.7 (mahir-4.7-closing-contract).
  if (pathname === '/stock/counts') return { title: 'Closing Inventory', crumbs: ['Store', 'Closing Inventory'] };
  if (pathname === '/stock/counts/new') return { title: 'New count', crumbs: ['Store', 'Closing Inventory', 'New count'] };
  if (pathname === '/stock/count-day') return { title: 'Daily reconciliation', crumbs: ['Store', 'Daily reconciliation'] };
  if (pathname === '/stock/counts/daily-list') return { title: 'Daily count list', crumbs: ['Store', 'Closing Inventory', 'Daily count list'] };
  if (/^\/stock\/counts\/[^/]+$/.test(pathname)) return { title: 'Count', crumbs: ['Store', 'Closing Inventory', 'Count'] };
  if (pathname === '/stock/count-reasons') return { title: 'Variance reasons', crumbs: ['Settings', 'Variance reasons'] };
  // RCP-1 / PRD-0 (rcp-1-prd-0-contract 12).
  if (pathname === '/stock/recipes') return { title: 'Recipes', crumbs: ['Kitchen & recipes', 'Recipes'] };
  if (/^\/stock\/recipes\/[^/]+$/.test(pathname)) return { title: 'Recipe', crumbs: ['Kitchen & recipes', 'Recipes', 'Recipe'] };
  // Mahir 5.3 (mahir-5.3-batch-recipe-contract.md 4).
  if (pathname === '/stock/batch-recipes') return { title: 'Batch recipes', crumbs: ['Kitchen & recipes', 'Batch recipes'] };
  if (/^\/stock\/batch-recipes\/[^/]+$/.test(pathname)) return { title: 'Batch recipe', crumbs: ['Kitchen & recipes', 'Batch recipes', 'Batch recipe'] };
  if (pathname === '/stock/recipe-approvals') return { title: 'Recipe approvals', crumbs: ['Kitchen & recipes', 'Recipe approvals'] };
  // Mahir 5.4 (mahir-5.4-production-contract 5).
  if (pathname === '/stock/production' || /^\/stock\/production\/[^/]+$/.test(pathname)) return { title: 'Production', crumbs: ['Kitchen & recipes', 'Production'] };
  // Mahir 4.6 (mahir-4.6-adjustment-contract 1).
  if (pathname === '/stock/adjustments') return { title: 'Stock Adjustments', crumbs: ['Store', 'Stock Adjustments'] };
  if (pathname === '/stock/adjustments/new') return { title: 'New adjustment', crumbs: ['Store', 'Stock Adjustments', 'New adjustment'] };
  if (pathname === '/stock/adjustment-reasons') return { title: 'Adjustment reasons', crumbs: ['Settings', 'Adjustment reasons'] };
  // Mahir 5.5 (mahir-5.5-wastage-contract 5).
  if (pathname === '/stock/wastage') return { title: 'Wastage', crumbs: ['Kitchen & recipes', 'Wastage'] };
  // POS-6 (pos-6-contract 11).
  if (pathname === '/stock/sales-usage') return { title: 'Sales usage', crumbs: ['Store', 'Sales usage'] };
  // Mahir 6.1.
  if (pathname === '/stock/reports') return { title: 'Stock reports', crumbs: ['Store', 'Stock reports'] };
  if (pathname === '/stock/reports/value') return { title: 'Stock value', crumbs: ['Store', 'Stock reports', 'Stock value'] };
  if (pathname === '/stock/reports/stock-report') return { title: 'Stock report', crumbs: ['Store', 'Stock reports', 'Stock report'] };
  if (pathname === '/stock/reports/ingredient-usage') return { title: 'Ingredient usage', crumbs: ['Store', 'Stock reports', 'Ingredient usage'] };
  if (pathname === '/stock/reports/where-used') return { title: 'Where used', crumbs: ['Store', 'Stock reports', 'Where used'] };
  if (pathname === '/stock/reports/daily-movement' || pathname === '/stock/reports/day-movement') return { title: 'Daily movement', crumbs: ['Store', 'Stock reports', 'Daily movement'] };
  if (pathname === '/stock/reports/purchases') return { title: 'Purchase reports', crumbs: ['Store', 'Stock reports', 'Purchase reports'] };
  if (pathname === '/stock/reports/food-cost') return { title: 'Food cost', crumbs: ['Store', 'Stock reports', 'Food cost'] };
  if (pathname === '/stock/reports/food-cost/targets') return { title: 'Target food cost %', crumbs: ['Store', 'Stock reports', 'Food cost', 'Target %'] };
  if (pathname === '/stock/reports/low-stock') return { title: 'Low stock', crumbs: ['Store', 'Stock reports', 'Low stock'] };
  if (pathname === '/stock/reports/demand-sheet') return { title: 'Purchase demand sheet', crumbs: ['Store', 'Stock reports', 'Purchase demand sheet'] };
  if (pathname === '/stock/reports/daily-variance') return { title: 'Daily variance', crumbs: ['Store', 'Stock reports', 'Daily variance'] };
  if (pathname === '/stock/reports/daily-variance/item') return { title: 'Daily variance', crumbs: ['Store', 'Stock reports', 'Daily variance', 'One item'] };
  if (pathname === '/stock/reports/cost-history') return { title: 'Average cost history', crumbs: ['Store', 'Stock reports', 'Average cost history'] };
  // Mahir 4.1 F-6.
  if (pathname === '/stock/reorder') return { title: 'Reorder list', crumbs: ['Purchase', 'Reorder list'] };
  // Mahir 4.2 F-3.
  if (pathname === '/stock/purchase-bills') return { title: 'Purchase bills', crumbs: ['Purchase', 'Purchase bills'] };
  // Mahir 4.3 F-1, F-3, F-5.
  if (pathname === '/stock/purchase-demands') return { title: 'Purchase demands', crumbs: ['Purchase', 'Purchase demands'] };
  if (/^\/stock\/purchase-demands\/[^/]+$/.test(pathname)) {
    return { title: 'Purchase demand', crumbs: ['Purchase', 'Purchase demands', 'Purchase demand'] };
  }
  if (pathname === '/stock/purchase-returns') return { title: 'Purchase returns', crumbs: ['Purchase', 'Purchase returns'] };
  if (pathname === '/admin/users') return { title: 'Users', crumbs: ['Users'] };
  // Mahir 11.5.
  if (pathname === '/admin/staff') return { title: 'Staff', crumbs: ['Users', 'Staff'] };
  if (pathname === '/admin/staff/positions') return { title: 'Positions', crumbs: ['Users', 'Staff', 'Positions'], links: { Staff: '/admin/staff' } };
  if (/^\/admin\/staff\/[^/]+$/.test(pathname)) {
    const title = pathname.endsWith('/new') ? 'Add staff' : 'Edit staff';
    return { title, crumbs: ['Users', 'Staff', title], links: { Staff: '/admin/staff' } };
  }
  if (pathname === '/admin/permissions') {
    return { title: 'Roles & permissions', crumbs: ['Users', 'Roles & permissions'] };
  }
  // Mahir 7.3.
  if (pathname === '/admin/devices') return { title: 'Devices and logins', crumbs: ['Users', 'Devices and logins'] };
  // Mahir 11.1.
  if (pathname === '/admin/activity') return { title: 'Activity', crumbs: ['Users', 'Activity'] };
  if (pathname === '/admin/activity/order-trail') return { title: 'Order trail', crumbs: ['Users', 'Activity', 'Order trail'], links: { Activity: '/admin/activity' } };
  // Mahir 7.1 (mahir-7.1-custom-roles-contract 7).
  if (pathname === '/admin/permissions/compare') {
    return { title: 'Compare all roles', crumbs: ['Users', 'Roles & permissions', 'Compare all roles'] };
  }
  // Mahir 7.2 (mahir-7.2-who-can-do-what-contract 2).
  if (pathname === '/admin/permissions/who') {
    return { title: 'Who can do what', crumbs: ['Users', 'Roles & permissions', 'Who can do what'] };
  }
  if (/^\/admin\/permissions\/roles\/[^/]+$/.test(pathname)) {
    const title = pathname.endsWith('/new') ? 'New role' : 'Edit role';
    return { title, crumbs: ['Users', 'Roles & permissions', title] };
  }
  if (pathname === '/admin/import') return { title: 'Data import', crumbs: ['Settings', 'Data import'] };
  // POS-2 (pos-2-contract 11.1).
  if (pathname === '/pos') return { title: 'Counter', crumbs: ['POS', 'Counter'] };
  // Mahir 9.2 (mahir-9.2-halls-bookings-contract 8).
  if (pathname === '/pos/floor') return { title: 'Hall status', crumbs: ['POS', 'Hall status'] };
  if (pathname === '/pos/bookings') return { title: 'Bookings', crumbs: ['POS', 'Bookings'] };
  if (/^\/pos\/bookings\/[^/]+$/.test(pathname)) {
    const title = pathname.endsWith('/new') ? 'New booking' : 'Edit booking';
    return { title, crumbs: ['POS', 'Bookings', title] };
  }
  if (pathname === '/pos/days') return { title: 'Business days', crumbs: ['POS', 'Business days'] };
  // POS-3 (pos-3-contract 13.1).
  if (pathname === '/pos/shift') return { title: 'My shift', crumbs: ['POS', 'My shift'] };
  if (pathname === '/pos/shifts') return { title: 'Shifts', crumbs: ['POS', 'Shifts'] };
  if (pathname === '/pos/customers') return { title: 'Customers', crumbs: ['Customers'] };
  // CRM-2 (crm-2-customer-lists-contract 5).
  if (pathname === '/pos/customer-lists') return { title: 'Customer lists', crumbs: ['Customers', 'Customer lists'] };
  // CRM-3 (crm-3-follow-up-calls-contract 5).
  if (pathname === '/pos/follow-up-calls') return { title: 'Follow-up calls', crumbs: ['Customers', 'Follow-up calls'] };
  // CRM-4 (crm-4-special-days-contract 5).
  if (pathname === '/pos/special-days') return { title: 'Special days', crumbs: ['Customers', 'Special days'] };
  // CRM-5 (crm-5-reports-contract 1).
  if (pathname === '/pos/crm-reports') return { title: 'CRM reports', crumbs: ['Customers', 'CRM reports'] };
  // CRM-1 (crm-1-customer-page-contract 4).
  if (/^\/pos\/customers\/[^/]+$/.test(pathname)) return { title: 'Customer', crumbs: ['Customers', 'Customer'] };
  // Mahir 9.1 (mahir-9.1-complaints-reviews-contract 6).
  if (pathname === '/pos/complaints') return { title: 'Complaints', crumbs: ['Customers', 'Complaints'] };
  if (pathname === '/pos/complaints/new') return { title: 'New complaint', crumbs: ['Customers', 'Complaints', 'New complaint'] };
  if (pathname === '/pos/reviews') return { title: 'Customer reviews', crumbs: ['Customers', 'Reviews'] };
  if (pathname === '/pos/credit-approvals') return { title: 'Credit approvals', crumbs: ['Customers', 'Credit approvals'] };
  // POS-5 (pos-5-contract 14.1).
  if (pathname === '/pos/approvals') return { title: 'Approvals', crumbs: ['POS', 'Approvals'] };
  if (pathname === '/pos/reports/z') return { title: 'Z-report', crumbs: ['Sale reports', 'Z-report'] };
  if (pathname === '/pos/reports/registers') return { title: 'Registers', crumbs: ['Sale reports', 'Registers'] };
  if (pathname === '/pos/reports/pack') return { title: 'Daily pack', crumbs: ['Sale reports', 'Daily pack'] };
  if (pathname === '/pos/reports/sales') return { title: 'Sale report', crumbs: ['Sale reports', 'Sale report'] };
  if (pathname === '/pos/reports/bills') return { title: 'Bill wise', crumbs: ['Sale reports', 'Bill wise'] };
  if (pathname === '/pos/reports/items') return { title: 'Item sale', crumbs: ['Sale reports', 'Item sale'] };
  if (pathname === '/pos/reports/categories') return { title: 'Category & department', crumbs: ['Sale reports', 'Category & department'] };
  if (pathname === '/pos/reports/hours') return { title: 'Hourly sales', crumbs: ['Sale reports', 'Hourly sales'] };
  if (pathname === '/pos/reports/cancellations') return { title: 'Cancellations', crumbs: ['Sale reports', 'Cancellations'] };
  if (pathname === '/pos/reports/discounts') return { title: 'Discounts', crumbs: ['Sale reports', 'Discounts'] };
  if (pathname === '/pos/reports/menu-engineering') return { title: 'Menu engineering', crumbs: ['Sale reports', 'Menu engineering'] };
  if (pathname === '/pos/reports/timing') return { title: 'Kitchen & delivery time', crumbs: ['Sale reports', 'Kitchen & delivery time'] };
  if (pathname === '/pos/reports/waiters') return { title: 'Waiter', crumbs: ['Sale reports', 'Waiter'] };
  if (pathname === '/pos/reports/day') return { title: 'Day report', crumbs: ['Sale reports', 'Day report'] };
  if (pathname === '/pos/billing') return { title: 'Billing setup', crumbs: ['Settings', 'Billing setup'] };
  // POS-4 (pos-4-contract 14.1).
  if (pathname === '/pos/riders') return { title: 'Riders', crumbs: ['Delivery', 'Riders'] };
  if (pathname === '/pos/rider-hub') return { title: 'Rider hub', crumbs: ['Delivery', 'Rider hub'] };
  if (pathname === '/pos/delivery-setup') return { title: 'Delivery setup', crumbs: ['Settings', 'Delivery setup'] };
  if (pathname === '/kds') return { title: 'Kitchen screens', crumbs: ['POS', 'Kitchen screens'] };
  // Mahir 10.1 (mahir-10.1-ledger-core-contract 7).
  if (pathname === '/accounts/entries') return { title: 'Manual entries', crumbs: ['Accounting', 'Manual entries'] };
  if (pathname === '/accounts/ledger') return { title: 'Ledger', crumbs: ['Accounting', 'Ledger'] };
  if (pathname === '/accounts/trial-balance') return { title: 'Trial balance', crumbs: ['Accounting', 'Trial balance'] };
  if (pathname === '/accounts/chart') return { title: 'Chart of accounts', crumbs: ['Accounting', 'Chart of accounts'] };
  // Mahir 10.3.
  if (pathname === '/accounts/to-sort') return { title: 'To sort', crumbs: ['Accounting', 'To sort'] };
  if (pathname === '/accounts/checks') return { title: 'Checks', crumbs: ['Accounting', 'Checks'] };
  if (pathname === '/accounts/automatic') return { title: 'Automatic entries', crumbs: ['Accounting', 'Automatic entries'] };
  if (pathname === '/accounts/years') return { title: 'Years & months', crumbs: ['Accounting', 'Years & months'] };
  const pos = posBreadcrumb(pathname);
  if (pos) return pos;
  if (pathname === '/notifications') return { title: 'Notifications', crumbs: ['Notifications'] };
  if (/^\/notifications\/[^/]+$/.test(pathname)) return { title: 'Notification', crumbs: ['Notifications', 'Notification'] };
  if (pathname === '/settings') return { title: 'All settings', crumbs: ['Settings', 'All settings'] };
  if (pathname === '/settings/this-computer') return { title: 'This computer', crumbs: ['Settings', 'All settings', 'This computer'] };
  if (pathname === '/settings/notifications') return { title: 'Phone notifications', crumbs: ['Settings', 'Phone notifications'] };
  return { title: 'Ideal Tasty Point ERP', crumbs: [] };
}

const POS_TAB_TITLES: Record<string, string> = {
  menu: 'Menu',
  deals: 'Deals',
  addons: 'Add-ons',
  prices: 'Prices',
  departments: 'Departments',
  counters: 'POS counters',
  tables: 'Tables',
  waiters: 'Waiters',
  'ready-notes': 'Ready notes',
  variants: 'Variants',
  customers: 'Groups & levels',
  'customer-lists': 'Customer lists',
  'time-limits': 'Time limits',
  'prep-times': 'Preparation time',
  preview: 'Preview',
  changes: 'Menu changes',
  bulk: 'Bulk edit',
  'price-groups': 'Price groups',
};

/** POS-1: "POS setup › Menu", "POS setup › Menu › New item" … */
function posBreadcrumb(pathname: string): Breadcrumb | null {
  const match = /^\/pos-setup(?:\/([^/]+)(?:\/([^/]+))?)?\/?$/.exec(pathname);
  if (!match) return null;
  const [, tab, sub] = match;
  if (!tab) return { title: 'POS setup', crumbs: ['Settings', 'POS setup'] };
  const tabTitle = POS_TAB_TITLES[tab];
  if (!tabTitle) return null;
  if (!sub) return { title: tabTitle, crumbs: ['Settings', 'POS setup', tabTitle] };
  if (tab !== 'menu' && tab !== 'deals') return null;
  const title = sub === 'new' ? (tab === 'menu' ? 'New item' : 'New deal') : tab === 'menu' ? 'Menu item' : 'Deal';
  return { title, crumbs: ['Settings', 'POS setup', tabTitle, title] };
}
