interface Breadcrumb {
  title: string;
  crumbs: string[];
}

export function getBreadcrumb(pathname: string): Breadcrumb {
  if (pathname === '/dashboard') return { title: 'Dashboard', crumbs: ['Dashboard'] };
  if (pathname === '/items') return { title: 'Item Master', crumbs: ['Inventory', 'Item Master'] };
  if (pathname === '/items/new') return { title: 'New item', crumbs: ['Inventory', 'Item Master', 'New item'] };
  if (/^\/items\/[^/]+\/edit$/.test(pathname)) {
    return { title: 'Edit item', crumbs: ['Inventory', 'Item Master', 'Edit item'] };
  }
  if (pathname === '/catalog-settings') return { title: 'Catalog Settings', crumbs: ['Inventory', 'Catalog Settings'] };
  if (pathname === '/suppliers') return { title: 'Suppliers', crumbs: ['Purchasing', 'Suppliers'] };
  // Mahir 4.4 (mahir-4.4-supplier-ledger-contract 7).
  if (pathname === '/supplier-balances') return { title: 'Supplier balances', crumbs: ['Purchasing', 'Supplier balances'] };
  if (/^\/supplier-balances\/[^/]+$/.test(pathname)) {
    return { title: 'Statement', crumbs: ['Purchasing', 'Supplier balances', 'Statement'] };
  }
  if (pathname === '/supplier-payments') return { title: 'Supplier payments', crumbs: ['Purchasing', 'Supplier payments'] };
  if (pathname === '/price-list') return { title: 'Price list', crumbs: ['Purchasing', 'Price list'] };
  if (pathname === '/purchases') return { title: 'Purchases & Rates', crumbs: ['Purchasing', 'Purchases & Rates'] };
  if (pathname === '/purchase-orders') return { title: 'Purchase Orders', crumbs: ['Purchasing', 'Purchase Orders'] };
  if (pathname === '/repeating-orders') return { title: 'Repeating orders', crumbs: ['Purchasing', 'Repeating orders'] };
  if (/^\/purchase-orders\/[^/]+$/.test(pathname)) {
    return { title: 'Purchase order', crumbs: ['Purchasing', 'Purchase Orders', 'Purchase order'] };
  }
  if (pathname === '/stock/locations') return { title: 'Stock Locations', crumbs: ['Stock', 'Stock Locations'] };
  if (pathname === '/stock/ledger') return { title: 'Stock Ledger', crumbs: ['Stock', 'Stock Ledger'] };
  if (pathname === '/receiving') return { title: 'Goods Receiving', crumbs: ['Stock', 'Goods Receiving'] };
  if (pathname === '/transfers') return { title: 'Stock Transfers', crumbs: ['Stock', 'Stock Transfers'] };
  if (pathname === '/stock/negative') return { title: 'Minus stock', crumbs: ['Stock', 'Minus stock'] };
  if (pathname === '/stock/demands') return { title: 'Kitchen demands', crumbs: ['Stock', 'Kitchen demands'] };
  if (/^\/stock\/demands\/[^/]+$/.test(pathname)) return { title: 'Demand', crumbs: ['Stock', 'Kitchen demands', 'Demand'] };
  if (pathname === '/stock/pending') return { title: 'Abhi bhejna hai', crumbs: ['Stock', 'Abhi bhejna hai'] };
  if (pathname === '/stock/department-stock') return { title: 'Department ka stock', crumbs: ['Stock', 'Department ka stock'] };
  // Mahir 4.7 (mahir-4.7-closing-contract).
  if (pathname === '/stock/counts') return { title: 'Closing Inventory', crumbs: ['Stock', 'Closing Inventory'] };
  if (pathname === '/stock/counts/new') return { title: 'Nayi ginti', crumbs: ['Stock', 'Closing Inventory', 'Nayi ginti'] };
  if (pathname === '/stock/count-day') return { title: 'Din ka hisaab', crumbs: ['Stock', 'Din ka hisaab'] };
  if (pathname === '/stock/counts/daily-list') return { title: 'Roz ginne wali list', crumbs: ['Stock', 'Closing Inventory', 'Roz ginne wali list'] };
  if (/^\/stock\/counts\/[^/]+$/.test(pathname)) return { title: 'Ginti', crumbs: ['Stock', 'Closing Inventory', 'Ginti'] };
  if (pathname === '/stock/count-reasons') return { title: 'Farq ki wajahein', crumbs: ['Stock', 'Closing Inventory', 'Farq ki wajahein'] };
  // RCP-1 / PRD-0 (rcp-1-prd-0-contract 12).
  if (pathname === '/stock/recipes') return { title: 'Recipes', crumbs: ['Stock', 'Recipes'] };
  if (/^\/stock\/recipes\/[^/]+$/.test(pathname)) return { title: 'Recipe', crumbs: ['Stock', 'Recipes', 'Recipe'] };
  // Mahir 5.3 (mahir-5.3-batch-recipe-contract.md 4).
  if (pathname === '/stock/batch-recipes') return { title: 'Batch recipes', crumbs: ['Stock', 'Batch recipes'] };
  if (/^\/stock\/batch-recipes\/[^/]+$/.test(pathname)) return { title: 'Batch recipe', crumbs: ['Stock', 'Batch recipes', 'Batch recipe'] };
  if (pathname === '/stock/recipe-approvals') return { title: 'Recipe approvals', crumbs: ['Stock', 'Recipe approvals'] };
  // Mahir 5.4 (mahir-5.4-production-contract 5).
  if (pathname === '/stock/production' || /^\/stock\/production\/[^/]+$/.test(pathname)) return { title: 'Production', crumbs: ['Stock', 'Production'] };
  // Mahir 4.6 (mahir-4.6-adjustment-contract 1).
  if (pathname === '/stock/adjustments') return { title: 'Stock Adjustments', crumbs: ['Stock', 'Stock Adjustments'] };
  if (pathname === '/stock/adjustments/new') return { title: 'Naya adjustment', crumbs: ['Stock', 'Stock Adjustments', 'Naya adjustment'] };
  if (pathname === '/stock/adjustment-reasons') return { title: 'Adjustment ki wajahein', crumbs: ['Stock', 'Stock Adjustments', 'Adjustment ki wajahein'] };
  // Mahir 5.5 (mahir-5.5-wastage-contract 5).
  if (pathname === '/stock/wastage') return { title: 'Wastage', crumbs: ['Stock', 'Wastage'] };
  // POS-6 (pos-6-contract 11).
  if (pathname === '/stock/sales-usage') return { title: 'Sales usage', crumbs: ['Stock', 'Sales usage'] };
  // Mahir 6.1.
  if (pathname === '/stock/reports') return { title: 'Stock reports', crumbs: ['Stock', 'Stock reports'] };
  if (pathname === '/stock/reports/value') return { title: 'Stock value', crumbs: ['Stock', 'Stock reports', 'Stock value'] };
  if (pathname === '/stock/reports/stock-report') return { title: 'Stock report', crumbs: ['Stock', 'Stock reports', 'Stock report'] };
  if (pathname === '/stock/reports/ingredient-usage') return { title: 'Ingredient usage', crumbs: ['Stock', 'Stock reports', 'Ingredient usage'] };
  if (pathname === '/stock/reports/where-used') return { title: 'Recipe mein kahan', crumbs: ['Stock', 'Stock reports', 'Recipe mein kahan'] };
  if (pathname === '/stock/reports/daily-movement' || pathname === '/stock/reports/day-movement') return { title: 'Daily movement', crumbs: ['Stock', 'Stock reports', 'Daily movement'] };
  if (pathname === '/stock/reports/purchases') return { title: 'Purchase reports', crumbs: ['Stock', 'Stock reports', 'Purchase reports'] };
  if (pathname === '/stock/reports/food-cost') return { title: 'Food cost', crumbs: ['Stock', 'Stock reports', 'Food cost'] };
  if (pathname === '/stock/reports/food-cost/targets') return { title: 'Target food cost %', crumbs: ['Stock', 'Stock reports', 'Food cost', 'Target %'] };
  if (pathname === '/stock/reports/low-stock') return { title: 'Low stock', crumbs: ['Stock', 'Stock reports', 'Low stock'] };
  if (pathname === '/stock/reports/demand-sheet') return { title: 'Purchase demand sheet', crumbs: ['Stock', 'Stock reports', 'Purchase demand sheet'] };
  if (pathname === '/stock/reports/daily-variance') return { title: 'Daily variance', crumbs: ['Stock', 'Stock reports', 'Daily variance'] };
  if (pathname === '/stock/reports/daily-variance/item') return { title: 'Daily variance', crumbs: ['Stock', 'Stock reports', 'Daily variance', 'Ek item'] };
  if (pathname === '/stock/reports/cost-history') return { title: 'Average cost history', crumbs: ['Stock', 'Stock reports', 'Average cost history'] };
  // Mahir 4.1 F-6.
  if (pathname === '/stock/reorder') return { title: 'Reorder list', crumbs: ['Stock', 'Reorder list'] };
  // Mahir 4.2 F-3.
  if (pathname === '/stock/purchase-bills') return { title: 'Purchase bills', crumbs: ['Stock', 'Purchase bills'] };
  // Mahir 4.3 F-1, F-3, F-5.
  if (pathname === '/stock/purchase-demands') return { title: 'Purchase demands', crumbs: ['Stock', 'Purchase demands'] };
  if (/^\/stock\/purchase-demands\/[^/]+$/.test(pathname)) {
    return { title: 'Purchase demand', crumbs: ['Stock', 'Purchase demands', 'Purchase demand'] };
  }
  if (pathname === '/stock/purchase-returns') return { title: 'Purchase returns', crumbs: ['Stock', 'Purchase returns'] };
  if (pathname === '/admin/users') return { title: 'Users', crumbs: ['Administration', 'Users'] };
  if (pathname === '/admin/permissions') {
    return { title: 'Roles & permissions', crumbs: ['Administration', 'Roles & permissions'] };
  }
  // Mahir 7.3.
  if (pathname === '/admin/devices') return { title: 'Devices and logins', crumbs: ['Administration', 'Devices and logins'] };
  // Mahir 7.1 (mahir-7.1-custom-roles-contract 7).
  if (pathname === '/admin/permissions/compare') {
    return { title: 'Compare all roles', crumbs: ['Administration', 'Roles & permissions', 'Compare all roles'] };
  }
  // Mahir 7.2 (mahir-7.2-who-can-do-what-contract 2).
  if (pathname === '/admin/permissions/who') {
    return { title: 'Who can do what', crumbs: ['Administration', 'Roles & permissions', 'Who can do what'] };
  }
  if (/^\/admin\/permissions\/roles\/[^/]+$/.test(pathname)) {
    const title = pathname.endsWith('/new') ? 'New role' : 'Edit role';
    return { title, crumbs: ['Administration', 'Roles & permissions', title] };
  }
  if (pathname === '/admin/import') return { title: 'Data import', crumbs: ['Administration', 'Data import'] };
  // POS-2 (pos-2-contract 11.1).
  if (pathname === '/pos') return { title: 'Counter', crumbs: ['POS', 'Counter'] };
  // Mahir 9.2 (mahir-9.2-halls-bookings-contract 8).
  if (pathname === '/pos/floor') return { title: 'Hall abhi', crumbs: ['POS', 'Hall abhi'] };
  if (pathname === '/pos/bookings') return { title: 'Bookings', crumbs: ['POS', 'Bookings'] };
  if (/^\/pos\/bookings\/[^/]+$/.test(pathname)) {
    const title = pathname.endsWith('/new') ? 'Nayi booking' : 'Booking badlein';
    return { title, crumbs: ['POS', 'Bookings', title] };
  }
  if (pathname === '/pos/days') return { title: 'Business days', crumbs: ['POS', 'Business days'] };
  // POS-3 (pos-3-contract 13.1).
  if (pathname === '/pos/shift') return { title: 'My shift', crumbs: ['POS', 'My shift'] };
  if (pathname === '/pos/shifts') return { title: 'Shifts', crumbs: ['POS', 'Shifts'] };
  if (pathname === '/pos/customers') return { title: 'Customers', crumbs: ['POS', 'Customers'] };
  // Mahir 9.1 (mahir-9.1-complaints-reviews-contract 6).
  if (pathname === '/pos/complaints') return { title: 'Shikayatein', crumbs: ['POS', 'Shikayatein'] };
  if (pathname === '/pos/complaints/new') return { title: 'Nayi shikayat', crumbs: ['POS', 'Shikayatein', 'Nayi shikayat'] };
  if (pathname === '/pos/reviews') return { title: 'Customer reviews', crumbs: ['POS', 'Reviews'] };
  if (pathname === '/pos/credit-approvals') return { title: 'Credit approvals', crumbs: ['POS', 'Credit approvals'] };
  // POS-5 (pos-5-contract 14.1).
  if (pathname === '/pos/approvals') return { title: 'Approvals', crumbs: ['POS', 'Approvals'] };
  if (pathname === '/pos/reports/z') return { title: 'Z-report', crumbs: ['POS', 'Z-report'] };
  if (pathname === '/pos/reports/registers') return { title: 'Registers', crumbs: ['POS', 'Registers'] };
  if (pathname === '/pos/reports/pack') return { title: 'Din ka pack', crumbs: ['POS', 'Din ka pack'] };
  if (pathname === '/pos/reports/sales') return { title: 'Sale report', crumbs: ['POS', 'Sale report'] };
  if (pathname === '/pos/reports/bills') return { title: 'Bill wise', crumbs: ['POS', 'Bill wise'] };
  if (pathname === '/pos/reports/items') return { title: 'Item sale', crumbs: ['POS', 'Item sale'] };
  if (pathname === '/pos/reports/categories') return { title: 'Category aur department', crumbs: ['POS', 'Category aur department'] };
  if (pathname === '/pos/reports/hours') return { title: 'Ghante ke hisaab se', crumbs: ['POS', 'Ghante ke hisaab se'] };
  if (pathname === '/pos/reports/timing') return { title: 'Kitchen aur delivery ka waqt', crumbs: ['POS', 'Kitchen aur delivery ka waqt'] };
  if (pathname === '/pos/reports/waiters') return { title: 'Waiter', crumbs: ['POS', 'Waiter'] };
  if (pathname === '/pos/reports/day') return { title: 'Day report', crumbs: ['POS', 'Day report'] };
  if (pathname === '/pos/billing') return { title: 'Billing setup', crumbs: ['POS', 'Billing setup'] };
  // POS-4 (pos-4-contract 14.1).
  if (pathname === '/pos/riders') return { title: 'Riders', crumbs: ['POS', 'Riders'] };
  if (pathname === '/pos/rider-hub') return { title: 'Rider hub', crumbs: ['POS', 'Rider hub'] };
  if (pathname === '/pos/delivery-setup') return { title: 'Delivery setup', crumbs: ['POS', 'Delivery setup'] };
  if (pathname === '/kds') return { title: 'Kitchen screens', crumbs: ['POS', 'Kitchen screens'] };
  // Mahir 10.1 (mahir-10.1-ledger-core-contract 7).
  if (pathname === '/accounts/entries') return { title: 'Hath se entry', crumbs: ['Accounting', 'Hath se entry'] };
  if (pathname === '/accounts/ledger') return { title: 'Khata (ledger)', crumbs: ['Accounting', 'Khata (ledger)'] };
  if (pathname === '/accounts/trial-balance') return { title: 'Trial balance', crumbs: ['Accounting', 'Trial balance'] };
  if (pathname === '/accounts/chart') return { title: 'Khaton ki list', crumbs: ['Accounting', 'Khaton ki list'] };
  if (pathname === '/accounts/years') return { title: 'Saal aur mahine', crumbs: ['Accounting', 'Saal aur mahine'] };
  const pos = posBreadcrumb(pathname);
  if (pos) return pos;
  if (pathname === '/notifications') return { title: 'Notifications', crumbs: ['Notifications'] };
  if (/^\/notifications\/[^/]+$/.test(pathname)) return { title: 'Notification', crumbs: ['Notifications', 'Notification'] };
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
  customers: 'Groups aur levels',
  'time-limits': 'Waqt ki hadein',
  preview: 'Preview',
  changes: 'Menu changes',
};

/** POS-1: "POS setup › Menu", "POS setup › Menu › New item" … */
function posBreadcrumb(pathname: string): Breadcrumb | null {
  const match = /^\/pos-setup(?:\/([^/]+)(?:\/([^/]+))?)?\/?$/.exec(pathname);
  if (!match) return null;
  const [, tab, sub] = match;
  if (!tab) return { title: 'POS setup', crumbs: ['POS', 'POS setup'] };
  const tabTitle = POS_TAB_TITLES[tab];
  if (!tabTitle) return null;
  if (!sub) return { title: tabTitle, crumbs: ['POS setup', tabTitle] };
  if (tab !== 'menu' && tab !== 'deals') return null;
  const title = sub === 'new' ? (tab === 'menu' ? 'New item' : 'New deal') : tab === 'menu' ? 'Menu item' : 'Deal';
  return { title, crumbs: ['POS setup', tabTitle, title] };
}
