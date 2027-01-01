import { lazy, type ComponentType } from 'react';

/**
 * ADR-0021 D-01.4 (audit slice C): each screen's code loads when the screen
 * is opened. `preloadRoute(path)` starts loading a screen's chunk early (a
 * sidebar link is hovered or focused), so the click usually finds it ready.
 */
type Loader = () => Promise<unknown>;

const loaders = {
  // DASH-1 (docs/engineering/dash-1-contract.md): the owner's dashboard.
  dashboard: () => import('../features/dashboard/DashboardPage'),
  items: () => import('../features/items/ItemListPage'),
  itemForm: () => import('../features/items/ItemFormPage'),
  catalog: () => import('../features/catalog-settings/CatalogSettingsPage'),
  suppliers: () => import('../features/suppliers/SuppliersPage'),
  purchasing: () => import('../features/purchasing'),
  // Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 7): balances, statement and payments share a chunk.
  supplierLedger: () => import('../features/purchasing/supplier-ledger'),
  // Mahir 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 5).
  priceList: () => import('../features/purchasing/price-list'),
  // Mahir 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 5).
  repeatingOrders: () => import('../features/purchasing/repeating-orders'),
  locations: () => import('../features/stock/locations/StockLocationsPage'),
  ledger: () => import('../features/stock/ledger/StockLedgerPage'),
  receiving: () => import('../features/stock/receiving/GoodsReceivingPage'),
  transfers: () => import('../features/stock/transfers/StockTransfersPage'),
  negative: () => import('../features/stock/negative/MinusStockPage'),
  demands: () => import('../features/stock/demands/DemandsPage'),
  demandDetail: () => import('../features/stock/demands/DemandDetailPage'),
  // Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 4.2, 4.3).
  pending: () => import('../features/stock/pending/PendingLinesPage'),
  departmentStock: () => import('../features/stock/department-stock/DepartmentStockPage'),
  // Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md): the closing screens share one chunk.
  counts: () => import('../features/stock/counts'),
  users: () => import('../features/users/UsersPage'),
  permissions: () => import('../features/permissions'),
  devices: () => import('../features/users/DevicesPage'),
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
  // Mahir 9.4: customer groups and levels.
  posCustomerLabels: () => import('../features/pos/setup/CustomerLabelsPage'),
  posCustomerListLimits: () => import('../features/pos/setup/CustomerListLimitsPage'),
  posTimeLimits: () => import('../features/pos/setup/TimeLimitsPage'),
  posPrepTimes: () => import('../features/pos/setup/PrepTimesPage'),
  posPreview: () => import('../features/pos/setup/PreviewPage'),
  // Mahir 3.5: Menu changes and undo.
  posMenuChanges: () => import('../features/pos/setup/MenuChangesPage'),
  // Mahir 3.6a: Bulk edit and Menu check.
  posBulkEdit: () => import('../features/pos/setup/BulkEditPage'),
  // Mahir 3.6b: Price groups.
  posPriceGroups: () => import('../features/pos/setup/PriceGroupsPage'),
  // POS-2 (docs/engineering/pos-2-contract.md 11.1): the Counter and Business days share the chunk `posOrder`;
  // `/kds` (Kitchen screens) loads from the kitchen-screen chunk entry, so it shares the `kds` chunk with the STATION app.
  posOrder: () => import('../features/pos/order'),
  // POS-3 (docs/engineering/pos-3-contract.md 13.1): Shifts, Customers, Credit approvals and Billing setup (My shift is in posOrder).
  posPay: () => import('../features/pos/pay'),
  // POS-5 (docs/engineering/pos-5-contract.md 14.1): the day-close report has its own chunk.
  posReport: () => import('../features/pos/reports'),
  // Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 6): complaints and reviews.
  posFeedback: () => import('../features/pos/feedback'),
  // Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md): the rider hub.
  posRiderHub: () => import('../features/pos/rider-hub'),
  // Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 8): Hall abhi, Bookings and the booking form.
  posBookings: () => import('../features/pos/bookings'),
  kds: () => import('../features/kitchen-screen'),
  // RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 12): recipes (list, editor, approvals) and batch entry.
  recipes: () => import('../features/recipes'),
  // Mahir 5.4: Production (replaces PRD-0 batch entry).
  production: () => import('../features/stock/production/ProductionPage'),
  // POS-6 (docs/engineering/pos-6-contract.md 11): the department-location report.
  salesUsage: () => import('../features/stock/sales-usage/SalesUsagePage'),
  // Mahir 6.1 (docs/engineering/mahir-6.1-stock-value-contract.md 3): the stock reports.
  stockReports: () => import('../features/stock/reports'),
  // Mahir 5.5 (docs/engineering/mahir-5.5-wastage-contract.md 5): wastage entry and list.
  wastage: () => import('../features/stock/wastage/WastagePage'),
  // Mahir 4.6 (docs/engineering/mahir-4.6-adjustment-contract.md 1): stock adjustments (list, new, reasons).
  adjustments: () => import('../features/stock/adjustments'),
  // Mahir 4.1 (docs/engineering/mahir-4.1-prices-levels-contract.md F-6): the Reorder list.
  reorder: () => import('../features/stock/reorder/ReorderPage'),
  // Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md F-3): the Purchase bills list.
  purchaseBills: () => import('../features/stock/purchase-bills/PurchaseBillsPage'),
  // Mahir 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md F-1, F-3, F-5).
  purchaseDemands: () => import('../features/stock/purchase-demands/PurchaseDemandsPage'),
  purchaseDemand: () => import('../features/stock/purchase-demands/PurchaseDemandDetailPage'),
  purchaseReturns: () => import('../features/stock/purchase-returns/PurchaseReturnsPage'),
  // Mahir 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 7): the five Accounting screens share a chunk.
  accounts: () => import('../features/accounts'),
  // Mahir 11.2 (docs/engineering/mahir-11.2-settings-home-contract.md): All settings and This computer.
  settings: () => import('../features/settings'),
  // Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md): Activity and Order trail.
  activity: () => import('../features/activity'),
  // Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md): Staff, the form and Positions.
  staff: () => import('../features/staff'),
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
  DashboardPage: screen('dashboard', 'DashboardPage'),
  ItemListPage: screen('items', 'ItemListPage'),
  ItemFormPage: screen('itemForm', 'ItemFormPage'),
  CatalogSettingsPage: screen('catalog', 'CatalogSettingsPage'),
  SuppliersPage: screen('suppliers', 'SuppliersPage'),
  PurchasesPage: screen('purchasing', 'PurchasesPage'),
  PurchaseOrdersPage: screen('purchasing', 'PurchaseOrdersPage'),
  PurchaseOrderDetailPage: screen('purchasing', 'PurchaseOrderDetailPage'),
  SupplierBalancesPage: screen('supplierLedger', 'SupplierBalancesPage'),
  SupplierStatementPage: screen('supplierLedger', 'SupplierStatementPage'),
  SupplierPaymentsPage: screen('supplierLedger', 'SupplierPaymentsPage'),
  PriceListPage: screen('priceList', 'PriceListPage'),
  RepeatingOrdersPage: screen('repeatingOrders', 'RepeatingOrdersPage'),
  StockLocationsPage: screen('locations', 'StockLocationsPage'),
  StockLedgerPage: screen('ledger', 'StockLedgerPage'),
  GoodsReceivingPage: screen('receiving', 'GoodsReceivingPage'),
  StockTransfersPage: screen('transfers', 'StockTransfersPage'),
  MinusStockPage: screen('negative', 'MinusStockPage'),
  DemandsPage: screen('demands', 'DemandsPage'),
  DemandDetailPage: screen('demandDetail', 'DemandDetailPage'),
  PendingLinesPage: screen('pending', 'PendingLinesPage'),
  DepartmentStockPage: screen('departmentStock', 'DepartmentStockPage'),
  StockCountsPage: screen('counts', 'StockCountsPage'),
  StockCountPage: screen('counts', 'StockCountPage'),
  NewCountPage: screen('counts', 'NewCountPage'),
  ClosingDayPage: screen('counts', 'ClosingDayPage'),
  DailyListPage: screen('counts', 'DailyListPage'),
  CountReasonsPage: screen('counts', 'CountReasonsPage'),
  UsersPage: screen('users', 'UsersPage'),
  RolesPermissionsPage: screen('permissions', 'RolesPermissionsPage'),
  RoleEditorPage: screen('permissions', 'RoleEditorPage'),
  CompareRolesPage: screen('permissions', 'CompareRolesPage'),
  WhoCanDoWhatPage: screen('permissions', 'WhoCanDoWhatPage'),
  DevicesPage: screen('devices', 'DevicesPage'),
  StaffPage: screen('staff', 'StaffPage'),
  StaffFormPage: screen('staff', 'StaffFormPage'),
  PositionsPage: screen('staff', 'PositionsPage'),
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
  PosWaitersPage: screen('posPlaces', 'PosWaitersPage'),
  PosReadyNotesPage: screen('posPlaces', 'PosReadyNotesPage'),
  PosVariantsPage: screen('posPlaces', 'PosVariantsPage'),
  PosCustomerLabelsPage: screen('posCustomerLabels', 'PosCustomerLabelsPage'),
  PosCustomerListLimitsPage: screen('posCustomerListLimits', 'CustomerListLimitsPage'),
  PosTimeLimitsPage: screen('posTimeLimits', 'PosTimeLimitsPage'),
  PosPrepTimesPage: screen('posPrepTimes', 'PosPrepTimesPage'),
  PosPreviewPage: screen('posPreview', 'PosPreviewPage'),
  PosMenuChangesPage: screen('posMenuChanges', 'PosMenuChangesPage'),
  PosBulkEditPage: screen('posBulkEdit', 'PosBulkEditPage'),
  PosPriceGroupsPage: screen('posPriceGroups', 'PosPriceGroupsPage'),
  PosPage: screen('posOrder', 'PosPage'),
  PosDaysPage: screen('posOrder', 'DaysPage'),
  PosMyShiftPage: screen('posOrder', 'MyShiftPage'),
  PosShiftsPage: screen('posPay', 'ShiftsPage'),
  PosFollowUpCallsPage: screen('posPay', 'FollowUpCallsPage'),
  PosSpecialDaysPage: screen('posPay', 'SpecialDaysPage'),
  PosCrmReportsPage: screen('posPay', 'CrmReportsPage'),
  PosCustomerListsPage: screen('posPay', 'CustomerListsPage'),
  PosCustomersPage: screen('posPay', 'CustomersPage'),
  PosCustomerPage: screen('posPay', 'CustomerPage'),
  PosCreditApprovalsPage: screen('posPay', 'CreditApprovalsPage'),
  PosBillingSetupPage: screen('posPay', 'BillingSetupPage'),
  // POS-4 (docs/engineering/pos-4-contract.md 14.1).
  PosRidersPage: screen('posPay', 'RidersPage'),
  PosRiderHubPage: screen('posRiderHub', 'RiderHubPage'),
  PosDeliverySetupPage: screen('posPay', 'DeliverySetupPage'),
  // POS-5 (docs/engineering/pos-5-contract.md 14.1).
  PosApprovalsPage: screen('posPay', 'ApprovalsPage'),
  PosDayReportPage: screen('posReport', 'DayReportPage'),
  // Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md).
  PosZReportPage: screen('posReport', 'ZReportPage'),
  PosRegistersPage: screen('posReport', 'RegistersPage'),
  PosSaleReportPage: screen('posReport', 'SaleReportPage'),
  PosBillWisePage: screen('posReport', 'BillWisePage'),
  PosItemSalePage: screen('posReport', 'ItemSalePage'),
  PosCategorySalePage: screen('posReport', 'CategorySalePage'),
  PosHourSalePage: screen('posReport', 'HourSalePage'),
  // Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md).
  PosTimingPage: screen('posReport', 'TimingPage'),
  PosWaiterSalePage: screen('posReport', 'WaiterSalePage'),
  // Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md).
  PosCancellationsPage: screen('posReport', 'CancellationsPage'),
  PosDiscountsPage: screen('posReport', 'DiscountsPage'),
  // Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md).
  PosMenuEngineeringPage: screen('posReport', 'MenuEngineeringPage'),
  PosDayPackPage: screen('posReport', 'DayPackPage'),
  PosComplaintsPage: screen('posFeedback', 'ComplaintsPage'),
  PosNewComplaintPage: screen('posFeedback', 'NewComplaintPage'),
  PosReviewsPage: screen('posFeedback', 'ReviewsPage'),
  // Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 8).
  PosFloorPage: screen('posBookings', 'FloorPage'),
  PosBookingsPage: screen('posBookings', 'BookingsPage'),
  PosBookingFormPage: screen('posBookings', 'BookingFormPage'),
  KdsPage: screen('kds', 'KdsPage'),
  RecipesListPage: screen('recipes', 'RecipesListPage'),
  RecipeEditorPage: screen('recipes', 'RecipeEditorPage'),
  RecipeApprovalsPage: screen('recipes', 'RecipeApprovalsPage'),
  // Mahir 5.3: the same chunk (the recipe pages with mode BATCH).
  BatchRecipesListPage: screen('recipes', 'BatchRecipesListPage'),
  BatchRecipeEditorPage: screen('recipes', 'BatchRecipeEditorPage'),
  ProductionPage: screen('production', 'ProductionPage'),
  SalesUsagePage: screen('salesUsage', 'SalesUsagePage'),
  StockReportsPage: screen('stockReports', 'StockReportsPage'),
  StockValuePage: screen('stockReports', 'StockValuePage'),
  CostHistoryPage: screen('stockReports', 'CostHistoryPage'),
  StockReportPage: screen('stockReports', 'StockReportPage'),
  IngredientUsagePage: screen('stockReports', 'IngredientUsagePage'),
  WhereUsedPage: screen('stockReports', 'WhereUsedPage'),
  DailyMovementPage: screen('stockReports', 'DailyMovementPage'),
  DayMovementPage: screen('stockReports', 'DayMovementPage'),
  PurchaseReportsPage: screen('stockReports', 'PurchaseReportsPage'),
  FoodCostPage: screen('stockReports', 'FoodCostPage'),
  FoodCostTargetsPage: screen('stockReports', 'FoodCostTargetsPage'),
  LowStockPage: screen('stockReports', 'LowStockPage'),
  DemandSheetPage: screen('stockReports', 'DemandSheetPage'),
  DailyVariancePage: screen('stockReports', 'DailyVariancePage'),
  ItemVariancePage: screen('stockReports', 'ItemVariancePage'),
  WastagePage: screen('wastage', 'WastagePage'),
  StockAdjustmentsPage: screen('adjustments', 'StockAdjustmentsPage'),
  NewAdjustmentPage: screen('adjustments', 'NewAdjustmentPage'),
  AdjustmentReasonsPage: screen('adjustments', 'AdjustmentReasonsPage'),
  ReorderPage: screen('reorder', 'ReorderPage'),
  PurchaseBillsPage: screen('purchaseBills', 'PurchaseBillsPage'),
  PurchaseDemandsPage: screen('purchaseDemands', 'PurchaseDemandsPage'),
  PurchaseDemandDetailPage: screen('purchaseDemand', 'PurchaseDemandDetailPage'),
  PurchaseReturnsPage: screen('purchaseReturns', 'PurchaseReturnsPage'),
  AccountsEntriesPage: screen('accounts', 'EntriesPage'),
  AccountsLedgerPage: screen('accounts', 'LedgerPage'),
  AccountsTrialBalancePage: screen('accounts', 'TrialBalancePage'),
  AccountsChartPage: screen('accounts', 'ChartPage'),
  AccountsYearsPage: screen('accounts', 'YearsPage'),
  AccountsAutomaticEntriesPage: screen('accounts', 'AutomaticEntriesPage'),
  AccountsToSortPage: screen('accounts', 'ToSortPage'),
  AccountsChecksPage: screen('accounts', 'ChecksPage'),
  SettingsHomePage: screen('settings', 'SettingsHomePage'),
  ThisComputerPage: screen('settings', 'ThisComputerPage'),
  ActivityPage: screen('activity', 'ActivityPage'),
  OrderTrailPage: screen('activity', 'OrderTrailPage'),
};

/** Sidebar path → the chunk to preload (the first path segment decides). */
const PRELOAD: [RegExp, LoaderKey][] = [
  [/^\/dashboard/, 'dashboard'],
  [/^\/items/, 'items'],
  [/^\/catalog-settings/, 'catalog'],
  [/^\/suppliers/, 'suppliers'],
  [/^\/supplier-(balances|payments)/, 'supplierLedger'],
  [/^\/price-list/, 'priceList'],
  [/^\/repeating-orders/, 'repeatingOrders'],
  [/^\/(purchases|purchase-orders)/, 'purchasing'],
  [/^\/stock\/locations/, 'locations'],
  [/^\/stock\/ledger/, 'ledger'],
  [/^\/receiving/, 'receiving'],
  [/^\/transfers/, 'transfers'],
  [/^\/stock\/negative/, 'negative'],
  [/^\/stock\/demands/, 'demands'],
  [/^\/stock\/pending/, 'pending'],
  [/^\/stock\/department-stock/, 'departmentStock'],
  [/^\/stock\/(counts|count-reasons|count-day)/, 'counts'],
  [/^\/stock\/(recipes|recipe-approvals|batch-recipes)/, 'recipes'],
  [/^\/stock\/(production|batches)/, 'production'],
  [/^\/stock\/sales-usage/, 'salesUsage'],
  [/^\/stock\/reports/, 'stockReports'],
  [/^\/stock\/wastage/, 'wastage'],
  [/^\/stock\/(adjustments|adjustment-reasons)/, 'adjustments'],
  [/^\/stock\/reorder/, 'reorder'],
  [/^\/stock\/purchase-bills/, 'purchaseBills'],
  [/^\/stock\/purchase-demands/, 'purchaseDemands'],
  [/^\/stock\/purchase-returns/, 'purchaseReturns'],
  [/^\/admin\/users/, 'users'],
  [/^\/admin\/staff/, 'staff'],
  [/^\/admin\/permissions/, 'permissions'],
  [/^\/admin\/devices/, 'devices'],
  [/^\/admin\/import/, 'dataImport'],
  [/^\/admin\/activity/, 'activity'],
  [/^\/notifications/, 'notificationCentre'],
  [/^\/pos-setup\/customer-lists/, 'posCustomerListLimits'],
  [/^\/settings(\/this-computer)?$/, 'settings'],
  [/^\/pos-setup\/time-limits/, 'posTimeLimits'],
  [/^\/pos-setup\/prep-times/, 'posPrepTimes'],
  [/^\/pos-setup/, 'posMenu'],
  [/^\/pos\/(shifts|customers|customer-lists|follow-up-calls|special-days|crm-reports|credit-approvals|billing|riders|delivery-setup|approvals)/, 'posPay'],
  [/^\/pos\/reports/, 'posReport'],
  [/^\/pos\/(complaints|reviews)/, 'posFeedback'],
  [/^\/pos\/rider-hub/, 'posRiderHub'],
  [/^\/pos\/(floor|bookings)/, 'posBookings'],
  [/^\/pos(\/|$)/, 'posOrder'],
  [/^\/kds/, 'kds'],
  [/^\/accounts\//, 'accounts'],
];

const started = new Set<LoaderKey>();
export function preloadRoute(path: string): void {
  const match = PRELOAD.find(([pattern]) => pattern.test(path));
  if (!match || started.has(match[1])) return;
  started.add(match[1]);
  // A failed preload is ignored: the click loads the chunk again and shows any error then.
  loaders[match[1]]().catch(() => started.delete(match[1]));
}
