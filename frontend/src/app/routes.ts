import { lazy, type ComponentType } from 'react';

/**
 * ADR-0021 D-01.4 (audit slice C): each screen's code loads when the screen
 * is opened. `preloadRoute(path)` starts loading a screen's chunk early (a
 * sidebar link is hovered or focused), so the click usually finds it ready.
 */
type Loader = () => Promise<unknown>;

const loaders = {
  items: () => import('../features/items/ItemListPage'),
  itemForm: () => import('../features/items/ItemFormPage'),
  catalog: () => import('../features/catalog-settings/CatalogSettingsPage'),
  suppliers: () => import('../features/suppliers/SuppliersPage'),
  purchasing: () => import('../features/purchasing'),
  locations: () => import('../features/stock/locations/StockLocationsPage'),
  ledger: () => import('../features/stock/ledger/StockLedgerPage'),
  receiving: () => import('../features/stock/receiving/GoodsReceivingPage'),
  transfers: () => import('../features/stock/transfers/StockTransfersPage'),
  negative: () => import('../features/stock/negative/MinusStockPage'),
  demands: () => import('../features/stock/demands/DemandsPage'),
  demandDetail: () => import('../features/stock/demands/DemandDetailPage'),
  counts: () => import('../features/stock/counts/StockCountsPage'),
  count: () => import('../features/stock/counts/StockCountPage'),
  users: () => import('../features/users/UsersPage'),
  permissions: () => import('../features/permissions/RolesPermissionsPage'),
  dataImport: () => import('../features/data-import/DataImportPage'),
  notificationCentre: () => import('../features/notifications/NotificationCentrePage'),
  notification: () => import('../features/notifications/NotificationPage'),
  phoneNotifications: () => import('../features/notifications/push/PhoneNotificationsPage'),
  // POS-1 (docs/engineering/pos-1-contract.md 8.1): POS setup screens, own chunks.
  posMenu: () => import('../features/pos/setup/MenuPages'),
  posItemForm: () => import('../features/pos/setup/ItemFormPage'),
  posAddons: () => import('../features/pos/setup/AddonsPage'),
  posPrices: () => import('../features/pos/setup/PricesPage'),
  posPlaces: () => import('../features/pos/setup/PlacesPages'),
  posPreview: () => import('../features/pos/setup/PreviewPage'),
  // POS-2 (docs/engineering/pos-2-contract.md 11.1): the Counter and Business days share the chunk `posOrder`;
  // `/kds` (Kitchen screens) loads from the kitchen-screen chunk entry, so it shares the `kds` chunk with the STATION app.
  posOrder: () => import('../features/pos/order'),
  // POS-3 (docs/engineering/pos-3-contract.md 13.1): Shifts, Customers, Credit approvals and Billing setup (My shift is in posOrder).
  posPay: () => import('../features/pos/pay'),
  // POS-5 (docs/engineering/pos-5-contract.md 14.1): the day-close report has its own chunk.
  posReport: () => import('../features/pos/reports'),
  kds: () => import('../features/kitchen-screen'),
  // RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 12): recipes (list, editor, approvals) and batch entry.
  recipes: () => import('../features/recipes'),
  batches: () => import('../features/stock/batches/BatchesPage'),
  // POS-6 (docs/engineering/pos-6-contract.md 11): the department-location report.
  salesUsage: () => import('../features/stock/sales-usage/SalesUsagePage'),
  // PUR-1 (docs/engineering/pur-1-contract.md 13.1): the purchaser's screens and the Manager's Purchaser purchases.
  purchaser: () => import('../features/purchaser'),
} satisfies Record<string, Loader>;

type LoaderKey = keyof typeof loaders;

function screen<K extends LoaderKey>(key: K, name: string) {
  return lazy(async () => {
    const module = (await loaders[key]()) as unknown as Record<string, ComponentType>;
    const component = module[name];
    if (!component) throw new Error(`Screen ${name} is missing from its chunk`);
    return { default: component };
  });
}

export const Screens = {
  ItemListPage: screen('items', 'ItemListPage'),
  ItemFormPage: screen('itemForm', 'ItemFormPage'),
  CatalogSettingsPage: screen('catalog', 'CatalogSettingsPage'),
  SuppliersPage: screen('suppliers', 'SuppliersPage'),
  PurchasesPage: screen('purchasing', 'PurchasesPage'),
  PurchaseOrdersPage: screen('purchasing', 'PurchaseOrdersPage'),
  PurchaseOrderDetailPage: screen('purchasing', 'PurchaseOrderDetailPage'),
  StockLocationsPage: screen('locations', 'StockLocationsPage'),
  StockLedgerPage: screen('ledger', 'StockLedgerPage'),
  GoodsReceivingPage: screen('receiving', 'GoodsReceivingPage'),
  StockTransfersPage: screen('transfers', 'StockTransfersPage'),
  MinusStockPage: screen('negative', 'MinusStockPage'),
  DemandsPage: screen('demands', 'DemandsPage'),
  DemandDetailPage: screen('demandDetail', 'DemandDetailPage'),
  StockCountsPage: screen('counts', 'StockCountsPage'),
  StockCountPage: screen('count', 'StockCountPage'),
  UsersPage: screen('users', 'UsersPage'),
  RolesPermissionsPage: screen('permissions', 'RolesPermissionsPage'),
  DataImportPage: screen('dataImport', 'DataImportPage'),
  NotificationCentrePage: screen('notificationCentre', 'NotificationCentrePage'),
  NotificationPage: screen('notification', 'NotificationPage'),
  PhoneNotificationsPage: screen('phoneNotifications', 'PhoneNotificationsPage'),
  PosSetupHome: screen('posMenu', 'PosSetupHome'),
  PosMenuPage: screen('posMenu', 'PosMenuPage'),
  PosDealsPage: screen('posMenu', 'PosDealsPage'),
  PosItemFormPage: screen('posItemForm', 'PosItemFormPage'),
  PosAddonsPage: screen('posAddons', 'PosAddonsPage'),
  PosPricesPage: screen('posPrices', 'PosPricesPage'),
  PosDepartmentsPage: screen('posPlaces', 'PosDepartmentsPage'),
  PosCountersPage: screen('posPlaces', 'PosCountersPage'),
  PosTablesPage: screen('posPlaces', 'PosTablesPage'),
  PosPreviewPage: screen('posPreview', 'PosPreviewPage'),
  PosPage: screen('posOrder', 'PosPage'),
  PosDaysPage: screen('posOrder', 'DaysPage'),
  PosMyShiftPage: screen('posOrder', 'MyShiftPage'),
  PosShiftsPage: screen('posPay', 'ShiftsPage'),
  PosCustomersPage: screen('posPay', 'CustomersPage'),
  PosCreditApprovalsPage: screen('posPay', 'CreditApprovalsPage'),
  PosBillingSetupPage: screen('posPay', 'BillingSetupPage'),
  // POS-4 (docs/engineering/pos-4-contract.md 14.1).
  PosRidersPage: screen('posPay', 'RidersPage'),
  PosDeliverySetupPage: screen('posPay', 'DeliverySetupPage'),
  // POS-5 (docs/engineering/pos-5-contract.md 14.1).
  PosApprovalsPage: screen('posPay', 'ApprovalsPage'),
  PosDayReportPage: screen('posReport', 'DayReportPage'),
  KdsPage: screen('kds', 'KdsPage'),
  RecipesListPage: screen('recipes', 'RecipesListPage'),
  RecipeEditorPage: screen('recipes', 'RecipeEditorPage'),
  RecipeApprovalsPage: screen('recipes', 'RecipeApprovalsPage'),
  BatchesPage: screen('batches', 'BatchesPage'),
  SalesUsagePage: screen('salesUsage', 'SalesUsagePage'),
  PurchaserMyOrdersPage: screen('purchaser', 'MyOrdersPage'),
  PurchaserOrderPage: screen('purchaser', 'OrderPage'),
  PurchaserNewPurchasePage: screen('purchaser', 'NewPurchasePage'),
  PurchaserEditPurchasePage: screen('purchaser', 'EditPurchasePage'),
  PurchaserMyPurchasesPage: screen('purchaser', 'MyPurchasesPage'),
  PurchaserMyPurchaseDetailPage: screen('purchaser', 'MyPurchaseDetailPage'),
  PurchaserPurchasesPage: screen('purchaser', 'PurchaserPurchasesPage'),
  // PUR-2 (docs/engineering/pur-2-contract.md 13.1, 13.2).
  PurchaserMyAccountPage: screen('purchaser', 'MyAccountPage'),
  PurchaserAddExpensePage: screen('purchaser', 'AddExpensePage'),
  PurchaserAccountsPage: screen('purchaser', 'PurchaserAccountsPage'),
  PurchaserAccountDetailPage: screen('purchaser', 'PurchaserAccountDetailPage'),
  PurchaserMatchingPage: screen('purchaser', 'PurchaserMatchingPage'),
};

/** Sidebar path → the chunk to preload (the first path segment decides). */
const PRELOAD: [RegExp, LoaderKey][] = [
  [/^\/items/, 'items'],
  [/^\/catalog-settings/, 'catalog'],
  [/^\/suppliers/, 'suppliers'],
  [/^\/(purchases|purchase-orders)/, 'purchasing'],
  [/^\/(purchaser-purchases|purchaser-accounts|purchaser-matching|buy)(\/|$)/, 'purchaser'],
  [/^\/stock\/locations/, 'locations'],
  [/^\/stock\/ledger/, 'ledger'],
  [/^\/receiving/, 'receiving'],
  [/^\/transfers/, 'transfers'],
  [/^\/stock\/negative/, 'negative'],
  [/^\/stock\/demands/, 'demands'],
  [/^\/stock\/counts/, 'counts'],
  [/^\/stock\/(recipes|recipe-approvals)/, 'recipes'],
  [/^\/stock\/batches/, 'batches'],
  [/^\/stock\/sales-usage/, 'salesUsage'],
  [/^\/admin\/users/, 'users'],
  [/^\/admin\/permissions/, 'permissions'],
  [/^\/admin\/import/, 'dataImport'],
  [/^\/notifications/, 'notificationCentre'],
  [/^\/pos-setup/, 'posMenu'],
  [/^\/pos\/(shifts|customers|credit-approvals|billing|riders|delivery-setup|approvals)/, 'posPay'],
  [/^\/pos\/reports/, 'posReport'],
  [/^\/pos(\/|$)/, 'posOrder'],
  [/^\/kds/, 'kds'],
];

const started = new Set<LoaderKey>();
export function preloadRoute(path: string): void {
  const match = PRELOAD.find(([pattern]) => pattern.test(path));
  if (!match || started.has(match[1])) return;
  started.add(match[1]);
  // A failed preload is ignored: the click loads the chunk again and shows any error then.
  loaders[match[1]]().catch(() => started.delete(match[1]));
}
