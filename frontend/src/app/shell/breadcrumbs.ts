interface Breadcrumb {
  title: string;
  crumbs: string[];
}

export function getBreadcrumb(pathname: string): Breadcrumb {
  if (pathname === '/items') return { title: 'Item Master', crumbs: ['Inventory', 'Item Master'] };
  if (pathname === '/items/new') return { title: 'New item', crumbs: ['Inventory', 'Item Master', 'New item'] };
  if (/^\/items\/[^/]+\/edit$/.test(pathname)) {
    return { title: 'Edit item', crumbs: ['Inventory', 'Item Master', 'Edit item'] };
  }
  if (pathname === '/catalog-settings') return { title: 'Catalog Settings', crumbs: ['Inventory', 'Catalog Settings'] };
  if (pathname === '/suppliers') return { title: 'Suppliers', crumbs: ['Purchasing', 'Suppliers'] };
  if (pathname === '/purchases') return { title: 'Purchases & Rates', crumbs: ['Purchasing', 'Purchases & Rates'] };
  if (pathname === '/purchase-orders') return { title: 'Purchase Orders', crumbs: ['Purchasing', 'Purchase Orders'] };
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
  if (pathname === '/stock/counts') return { title: 'Stock counts', crumbs: ['Stock', 'Stock counts'] };
  if (/^\/stock\/counts\/[^/]+$/.test(pathname)) return { title: 'Stock count', crumbs: ['Stock', 'Stock counts', 'Stock count'] };
  if (pathname === '/admin/users') return { title: 'Users', crumbs: ['Administration', 'Users'] };
  if (pathname === '/admin/permissions') {
    return { title: 'Roles & permissions', crumbs: ['Administration', 'Roles & permissions'] };
  }
  if (pathname === '/admin/import') return { title: 'Data import', crumbs: ['Administration', 'Data import'] };
  if (pathname === '/notifications') return { title: 'Notifications', crumbs: ['Notifications'] };
  if (/^\/notifications\/[^/]+$/.test(pathname)) return { title: 'Notification', crumbs: ['Notifications', 'Notification'] };
  if (pathname === '/settings/notifications') return { title: 'Phone notifications', crumbs: ['Settings', 'Phone notifications'] };
  return { title: 'Ideal Tasty Point ERP', crumbs: [] };
}
