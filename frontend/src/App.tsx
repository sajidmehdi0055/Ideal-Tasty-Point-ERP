import { Suspense, useState } from 'react';
import { createBrowserRouter, Navigate, Route, RouterProvider, Routes } from 'react-router-dom';
import { AppShell } from './app/shell/AppShell';
import { HomeRedirect } from './app/shell/HomeRedirect';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { LoadingState, ToastProvider } from './design-system/components';
import { FullPageLoading } from './features/auth/AuthLayout';
import { isStationUser, StationAwareLoginPage, StationScreen } from './features/kitchen-screen/station-gate';
import { TestLoginChooser, TestLoginTab } from './features/auth/QuickLoginPanel';
import { ChangePasswordPage } from './features/auth/ChangePassword';
import { NotificationsProvider } from './features/notifications/NotificationsProvider';
import { usePushSync } from './features/notifications/push/usePushSync';
import { Screens } from './app/routes';
import { RouteError } from './app/RouteError';
import { BatchesRedirect } from './app/legacy-redirects';

export default function App() {
  // A data router (not <BrowserRouter>) so screens can guard unsaved changes
  // with useBlocker (Roles & permissions). The app's own routes stay in <Routes> below.
  const [router] = useState(() => createBrowserRouter([{ path: '*', element: <AuthGate />, errorElement: <RouteError /> }]));
  return (
    <ThemeProvider>
      {/* Toasts (UI-REFRESH-001): any screen can call useToast(). */}
      <ToastProvider>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

/**
 * Identity 1A: while the start-up session check runs → loading; nobody signed
 * in → Login; `must_change_password` → only the change-password screen;
 * otherwise the app. Login keeps the current URL, so the user lands on the
 * page they asked for after signing in.
 */
function AuthGate() {
  const { status, user, testLogin } = useAuth();
  const signedIn = status === 'signed-in' && user !== null;
  if (signedIn && testLogin === 'choose' && !user.must_change_password) return <TestLoginChooser />;
  return (
    <>
      <AuthScreens />
      {signedIn ? <TestLoginTab /> : null}
    </>
  );
}

function AuthScreens() {
  const { status, user } = useAuth();
  if (status === 'loading') return <FullPageLoading />;
  // POS-2 (pos-2-contract 11.1, 11.4): a department screen signed out from elsewhere says why on the Login screen.
  if (status === 'signed-out' || !user) return <StationAwareLoginPage />;
  if (user.must_change_password) return <ChangePasswordPage />;
  // POS-2: a STATION login gets the full-screen department screen at every URL — no AppShell,
  // no NotificationsProvider, no push (its own `kds` chunk; it calls only the routes of 4.4).
  if (isStationUser(user)) return <StationScreen />;
  return <SignedInApp />;
}

function SignedInApp() {
  // P1b: taps on phone notifications route here; the device's subscription follows each new login.
  usePushSync();
  return (
    // P1a live notifications: one stream per tab for the signed-in user (bell, toasts, centre).
    <NotificationsProvider>
      <AppShell>
        {/* ADR-0021 D-01.4: each screen's code loads when it is opened (app/routes.ts). */}
        <Suspense fallback={<LoadingState label="Loading…" />}>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/dashboard" element={<Screens.DashboardPage />} />
          <Route path="/items" element={<Screens.ItemListPage />} />
          <Route path="/items/new" element={<Screens.ItemFormPage />} />
          <Route path="/items/:id/edit" element={<Screens.ItemFormPage />} />

          <Route path="/catalog-settings" element={<Screens.CatalogSettingsPage />} />
          {/* Pre-UI-UOM-001 routes, kept as redirects so old links/bookmarks still land on the right tab. */}
          <Route path="/uom" element={<Navigate to="/catalog-settings" state={{ tab: 'uom' }} replace />} />
          <Route path="/brands" element={<Navigate to="/catalog-settings" state={{ tab: 'brands' }} replace />} />
          <Route
            path="/pack-variants"
            element={<Navigate to="/catalog-settings" state={{ tab: 'pack-variants' }} replace />}
          />

          <Route path="/suppliers" element={<Screens.SuppliersPage />} />
          {/* Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 7). */}
          <Route path="/supplier-balances" element={<Screens.SupplierBalancesPage />} />
          <Route path="/supplier-balances/:supplierId" element={<Screens.SupplierStatementPage />} />
          <Route path="/supplier-payments" element={<Screens.SupplierPaymentsPage />} />
          {/* Mahir 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 7). */}
          <Route path="/accounts/entries" element={<Screens.AccountsEntriesPage />} />
          <Route path="/accounts/ledger" element={<Screens.AccountsLedgerPage />} />
          <Route path="/accounts/trial-balance" element={<Screens.AccountsTrialBalancePage />} />
          <Route path="/accounts/chart" element={<Screens.AccountsChartPage />} />
          <Route path="/accounts/years" element={<Screens.AccountsYearsPage />} />
          <Route path="/accounts/automatic" element={<Screens.AccountsAutomaticEntriesPage />} />
          <Route path="/accounts/to-sort" element={<Screens.AccountsToSortPage />} />
          <Route path="/accounts/checks" element={<Screens.AccountsChecksPage />} />
          <Route path="/price-list" element={<Screens.PriceListPage />} />
          <Route path="/purchases" element={<Screens.PurchasesPage />} />
          <Route path="/purchase-orders" element={<Screens.PurchaseOrdersPage />} />
          <Route path="/purchase-orders/:id" element={<Screens.PurchaseOrderDetailPage />} />
          <Route path="/repeating-orders" element={<Screens.RepeatingOrdersPage />} />
          <Route path="/stock/locations" element={<Screens.StockLocationsPage />} />
          <Route path="/stock/ledger" element={<Screens.StockLedgerPage />} />
          <Route path="/receiving" element={<Screens.GoodsReceivingPage />} />
          <Route path="/transfers" element={<Screens.StockTransfersPage />} />
          <Route path="/stock/negative" element={<Screens.MinusStockPage />} />
          <Route path="/stock/demands" element={<Screens.DemandsPage />} />
          <Route path="/stock/demands/:id" element={<Screens.DemandDetailPage />} />
          {/* Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 4.2, 4.3). */}
          <Route path="/stock/pending" element={<Screens.PendingLinesPage />} />
          <Route path="/stock/department-stock" element={<Screens.DepartmentStockPage />} />
          {/* Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md): Closing Inventory, new count, Din ka hisaab, daily list, reasons. */}
          <Route path="/stock/counts" element={<Screens.StockCountsPage />} />
          <Route path="/stock/counts/new" element={<Screens.NewCountPage />} />
          <Route path="/stock/count-day" element={<Screens.ClosingDayPage />} />
          <Route path="/stock/counts/daily-list" element={<Screens.DailyListPage />} />
          <Route path="/stock/counts/:id" element={<Screens.StockCountPage />} />
          <Route path="/stock/count-reasons" element={<Screens.CountReasonsPage />} />
          {/* RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 12). */}
          <Route path="/stock/recipes" element={<Screens.RecipesListPage />} />
          <Route path="/stock/recipes/:targetId" element={<Screens.RecipeEditorPage />} />
          {/* Mahir 5.3 (docs/engineering/mahir-5.3-batch-recipe-contract.md 4). */}
          <Route path="/stock/batch-recipes" element={<Screens.BatchRecipesListPage />} />
          <Route path="/stock/batch-recipes/:itemId" element={<Screens.BatchRecipeEditorPage />} />
          <Route path="/stock/recipe-approvals" element={<Screens.RecipeApprovalsPage />} />
          {/* Mahir 5.4 (docs/engineering/mahir-5.4-production-contract.md 5): Production replaces PRD-0 batch entry; old links keep their query. */}
          <Route path="/stock/production" element={<Screens.ProductionPage />} />
          <Route path="/stock/production/:id" element={<Screens.ProductionPage />} />
          <Route path="/stock/batches" element={<BatchesRedirect />} />
          <Route path="/stock/sales-usage" element={<Screens.SalesUsagePage />} />
          <Route path="/stock/reports" element={<Screens.StockReportsPage />} />
          <Route path="/stock/reports/value" element={<Screens.StockValuePage />} />
          <Route path="/stock/reports/cost-history" element={<Screens.CostHistoryPage />} />
          <Route path="/stock/reports/stock-report" element={<Screens.StockReportPage />} />
          <Route path="/stock/reports/ingredient-usage" element={<Screens.IngredientUsagePage />} />
          <Route path="/stock/reports/where-used" element={<Screens.WhereUsedPage />} />
          <Route path="/stock/reports/daily-movement" element={<Screens.DailyMovementPage />} />
          <Route path="/stock/reports/day-movement" element={<Screens.DayMovementPage />} />
          <Route path="/stock/reports/purchases" element={<Screens.PurchaseReportsPage />} />
          <Route path="/stock/reports/food-cost" element={<Screens.FoodCostPage />} />
          <Route path="/stock/reports/food-cost/targets" element={<Screens.FoodCostTargetsPage />} />
          <Route path="/stock/reports/low-stock" element={<Screens.LowStockPage />} />
          <Route path="/stock/reports/demand-sheet" element={<Screens.DemandSheetPage />} />
          <Route path="/stock/reports/daily-variance" element={<Screens.DailyVariancePage />} />
          <Route path="/stock/reports/daily-variance/item" element={<Screens.ItemVariancePage />} />
          <Route path="/stock/wastage" element={<Screens.WastagePage />} />
          {/* Mahir 4.6 (docs/engineering/mahir-4.6-adjustment-contract.md 1). */}
          <Route path="/stock/adjustments" element={<Screens.StockAdjustmentsPage />} />
          <Route path="/stock/adjustments/new" element={<Screens.NewAdjustmentPage />} />
          <Route path="/stock/adjustment-reasons" element={<Screens.AdjustmentReasonsPage />} />
          <Route path="/stock/reorder" element={<Screens.ReorderPage />} />
          <Route path="/stock/purchase-bills" element={<Screens.PurchaseBillsPage />} />
          {/* Mahir 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md 6). */}
          <Route path="/stock/purchase-demands" element={<Screens.PurchaseDemandsPage />} />
          <Route path="/stock/purchase-demands/:id" element={<Screens.PurchaseDemandDetailPage />} />
          <Route path="/stock/purchase-returns" element={<Screens.PurchaseReturnsPage />} />
          <Route path="/admin/users" element={<Screens.UsersPage />} />
          {/* Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 7): `:id` is "new" or a staff id. */}
          <Route path="/admin/staff" element={<Screens.StaffPage />} />
          <Route path="/admin/staff/positions" element={<Screens.PositionsPage />} />
          <Route path="/admin/staff/:id" element={<Screens.StaffFormPage />} />
          <Route path="/admin/permissions" element={<Screens.RolesPermissionsPage />} />
          {/* Mahir 7.1 (docs/engineering/mahir-7.1-custom-roles-contract.md 7): `:role` is "new", a built-in role code or a custom role id. */}
          <Route path="/admin/permissions/compare" element={<Screens.CompareRolesPage />} />
          {/* Mahir 7.2 (docs/engineering/mahir-7.2-who-can-do-what-contract.md 2). */}
          <Route path="/admin/permissions/who" element={<Screens.WhoCanDoWhatPage />} />
          <Route path="/admin/permissions/roles/:role" element={<Screens.RoleEditorPage />} />
          {/* Mahir 7.3 (docs/engineering/mahir-7.3-devices-and-logins-contract.md 2). */}
          <Route path="/admin/devices" element={<Screens.DevicesPage />} />
          {/* Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 11). */}
          <Route path="/admin/activity" element={<Screens.ActivityPage />} />
          <Route path="/admin/activity/order-trail" element={<Screens.OrderTrailPage />} />
          <Route path="/admin/import" element={<Screens.DataImportPage />} />

          {/* POS-1 (docs/engineering/pos-1-contract.md 8.1): POS setup. */}
          <Route path="/pos-setup" element={<Screens.PosSetupHome />} />
          <Route path="/pos-setup/menu" element={<Screens.PosMenuPage />} />
          <Route path="/pos-setup/menu/new" element={<Screens.PosItemFormPage />} />
          <Route path="/pos-setup/menu/:id" element={<Screens.PosItemFormPage />} />
          <Route path="/pos-setup/deals" element={<Screens.PosDealsPage />} />
          <Route path="/pos-setup/deals/new" element={<Screens.PosItemFormPage />} />
          <Route path="/pos-setup/deals/:id" element={<Screens.PosItemFormPage />} />
          <Route path="/pos-setup/addons" element={<Screens.PosAddonsPage />} />
          <Route path="/pos-setup/prices" element={<Screens.PosPricesPage />} />
          <Route path="/pos-setup/departments" element={<Screens.PosDepartmentsPage />} />
          <Route path="/pos-setup/counters" element={<Screens.PosCountersPage />} />
          <Route path="/pos-setup/tables" element={<Screens.PosTablesPage />} />
          <Route path="/pos-setup/waiters" element={<Screens.PosWaitersPage />} />
          <Route path="/pos-setup/ready-notes" element={<Screens.PosReadyNotesPage />} />
          <Route path="/pos-setup/customers" element={<Screens.PosCustomerLabelsPage />} />
          <Route path="/pos-setup/variants" element={<Screens.PosVariantsPage />} />
          <Route path="/pos-setup/customer-lists" element={<Screens.PosCustomerListLimitsPage />} />
          <Route path="/pos-setup/time-limits" element={<Screens.PosTimeLimitsPage />} />
          <Route path="/pos-setup/prep-times" element={<Screens.PosPrepTimesPage />} />
          <Route path="/pos-setup/preview" element={<Screens.PosPreviewPage />} />
          <Route path="/pos-setup/changes" element={<Screens.PosMenuChangesPage />} />
          <Route path="/pos-setup/bulk" element={<Screens.PosBulkEditPage />} />
          <Route path="/pos-setup/price-groups" element={<Screens.PosPriceGroupsPage />} />

          {/* POS-2 (docs/engineering/pos-2-contract.md 11.1): the Counter, business days, the Kitchen screens view. */}
          <Route path="/pos" element={<Screens.PosPage />} />
          <Route path="/pos/days" element={<Screens.PosDaysPage />} />
          {/* POS-3 (docs/engineering/pos-3-contract.md 13.1). */}
          <Route path="/pos/shift" element={<Screens.PosMyShiftPage />} />
          <Route path="/pos/shifts" element={<Screens.PosShiftsPage />} />
          <Route path="/pos/follow-up-calls" element={<Screens.PosFollowUpCallsPage />} />
          <Route path="/pos/special-days" element={<Screens.PosSpecialDaysPage />} />
          <Route path="/pos/crm-reports" element={<Screens.PosCrmReportsPage />} />
          <Route path="/pos/customer-lists" element={<Screens.PosCustomerListsPage />} />
          <Route path="/pos/customers" element={<Screens.PosCustomersPage />} />
          <Route path="/pos/customers/:id" element={<Screens.PosCustomerPage />} />
          <Route path="/pos/credit-approvals" element={<Screens.PosCreditApprovalsPage />} />
          <Route path="/pos/billing" element={<Screens.PosBillingSetupPage />} />
          {/* POS-4 (docs/engineering/pos-4-contract.md 14.1). */}
          <Route path="/pos/riders" element={<Screens.PosRidersPage />} />
          {/* Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md). */}
          <Route path="/pos/rider-hub" element={<Screens.PosRiderHubPage />} />
          <Route path="/pos/delivery-setup" element={<Screens.PosDeliverySetupPage />} />
          {/* POS-5 (docs/engineering/pos-5-contract.md 14.1). */}
          <Route path="/pos/approvals" element={<Screens.PosApprovalsPage />} />
          <Route path="/pos/reports/day" element={<Screens.PosDayReportPage />} />
          {/* Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md). */}
          <Route path="/pos/reports/z" element={<Screens.PosZReportPage />} />
          <Route path="/pos/reports/registers" element={<Screens.PosRegistersPage />} />
          <Route path="/pos/reports/pack" element={<Screens.PosDayPackPage />} />
          <Route path="/pos/reports/sales" element={<Screens.PosSaleReportPage />} />
          <Route path="/pos/reports/bills" element={<Screens.PosBillWisePage />} />
          <Route path="/pos/reports/items" element={<Screens.PosItemSalePage />} />
          <Route path="/pos/reports/categories" element={<Screens.PosCategorySalePage />} />
          <Route path="/pos/reports/hours" element={<Screens.PosHourSalePage />} />
          <Route path="/pos/reports/timing" element={<Screens.PosTimingPage />} />
          <Route path="/pos/reports/waiters" element={<Screens.PosWaiterSalePage />} />
          <Route path="/pos/reports/cancellations" element={<Screens.PosCancellationsPage />} />
          <Route path="/pos/reports/discounts" element={<Screens.PosDiscountsPage />} />
          <Route path="/pos/reports/menu-engineering" element={<Screens.PosMenuEngineeringPage />} />
          {/* Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 6). */}
          <Route path="/pos/complaints" element={<Screens.PosComplaintsPage />} />
          <Route path="/pos/complaints/new" element={<Screens.PosNewComplaintPage />} />
          <Route path="/pos/reviews" element={<Screens.PosReviewsPage />} />
          {/* Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 8). */}
          <Route path="/pos/floor" element={<Screens.PosFloorPage />} />
          <Route path="/pos/bookings" element={<Screens.PosBookingsPage />} />
          <Route path="/pos/bookings/new" element={<Screens.PosBookingFormPage />} />
          <Route path="/pos/bookings/:id" element={<Screens.PosBookingFormPage />} />
          <Route path="/kds" element={<Screens.KdsPage />} />

          <Route path="/notifications" element={<Screens.NotificationCentrePage />} />
          <Route path="/notifications/:id" element={<Screens.NotificationPage />} />
          <Route path="/settings" element={<Screens.SettingsHomePage />} />
          <Route path="/settings/this-computer" element={<Screens.ThisComputerPage />} />
          <Route path="/settings/notifications" element={<Screens.PhoneNotificationsPage />} />

          <Route path="*" element={<HomeRedirect />} />
        </Routes>
        </Suspense>
      </AppShell>
    </NotificationsProvider>
  );
}

