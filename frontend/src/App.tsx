import { Suspense, useState } from 'react';
import { createBrowserRouter, Navigate, Route, RouterProvider, Routes } from 'react-router-dom';
import { AppShell } from './app/shell/AppShell';
import { HomeRedirect } from './app/shell/HomeRedirect';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { LoadingState, ToastProvider } from './design-system/components';
import { FullPageLoading } from './features/auth/AuthLayout';
import { isStationUser, StationAwareLoginPage, StationScreen } from './features/kitchen-screen/station-gate';
import { ChangePasswordPage } from './features/auth/ChangePassword';
import { NotificationsProvider } from './features/notifications/NotificationsProvider';
import { usePushSync } from './features/notifications/push/usePushSync';
import { Screens } from './app/routes';
import { RouteError } from './app/RouteError';
import { PurchaserShell } from './features/purchaser/PurchaserShell';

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
  const { user } = useAuth();
  // P1b: taps on phone notifications route here; the device's subscription follows each new login.
  usePushSync();
  // PUR-1 (pur-1-contract 4.1, 13.1): a PURCHASER gets the phone-first shell, whatever extra codes he holds.
  if (user?.role === 'PURCHASER') return <PurchaserApp />;
  return (
    // P1a live notifications: one stream per tab for the signed-in user (bell, toasts, centre).
    <NotificationsProvider>
      <AppShell>
        {/* ADR-0021 D-01.4: each screen's code loads when it is opened (app/routes.ts). */}
        <Suspense fallback={<LoadingState label="Loading…" />}>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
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
          <Route path="/purchases" element={<Screens.PurchasesPage />} />
          <Route path="/purchase-orders" element={<Screens.PurchaseOrdersPage />} />
          <Route path="/purchase-orders/:id" element={<Screens.PurchaseOrderDetailPage />} />
          {/* PUR-1 (pur-1-contract 13.6). */}
          <Route path="/purchaser-purchases" element={<Screens.PurchaserPurchasesPage />} />
          {/* PUR-2 (pur-2-contract 13.2). */}
          <Route path="/purchaser-accounts" element={<Screens.PurchaserAccountsPage />} />
          <Route path="/purchaser-accounts/:userId" element={<Screens.PurchaserAccountDetailPage />} />
          <Route path="/purchaser-matching" element={<Screens.PurchaserMatchingPage />} />
          <Route path="/stock/locations" element={<Screens.StockLocationsPage />} />
          <Route path="/stock/ledger" element={<Screens.StockLedgerPage />} />
          <Route path="/receiving" element={<Screens.GoodsReceivingPage />} />
          <Route path="/transfers" element={<Screens.StockTransfersPage />} />
          <Route path="/stock/negative" element={<Screens.MinusStockPage />} />
          <Route path="/stock/demands" element={<Screens.DemandsPage />} />
          <Route path="/stock/demands/:id" element={<Screens.DemandDetailPage />} />
          <Route path="/stock/counts" element={<Screens.StockCountsPage />} />
          <Route path="/stock/counts/:id" element={<Screens.StockCountPage />} />
          {/* RCP-1 / PRD-0 (docs/engineering/rcp-1-prd-0-contract.md 12). */}
          <Route path="/stock/recipes" element={<Screens.RecipesListPage />} />
          <Route path="/stock/recipes/:targetId" element={<Screens.RecipeEditorPage />} />
          <Route path="/stock/recipe-approvals" element={<Screens.RecipeApprovalsPage />} />
          <Route path="/stock/batches" element={<Screens.BatchesPage />} />
          <Route path="/stock/sales-usage" element={<Screens.SalesUsagePage />} />
          <Route path="/admin/users" element={<Screens.UsersPage />} />
          <Route path="/admin/permissions" element={<Screens.RolesPermissionsPage />} />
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
          <Route path="/pos-setup/preview" element={<Screens.PosPreviewPage />} />

          {/* POS-2 (docs/engineering/pos-2-contract.md 11.1): the Counter, business days, the Kitchen screens view. */}
          <Route path="/pos" element={<Screens.PosPage />} />
          <Route path="/pos/days" element={<Screens.PosDaysPage />} />
          {/* POS-3 (docs/engineering/pos-3-contract.md 13.1). */}
          <Route path="/pos/shift" element={<Screens.PosMyShiftPage />} />
          <Route path="/pos/shifts" element={<Screens.PosShiftsPage />} />
          <Route path="/pos/customers" element={<Screens.PosCustomersPage />} />
          <Route path="/pos/credit-approvals" element={<Screens.PosCreditApprovalsPage />} />
          <Route path="/pos/billing" element={<Screens.PosBillingSetupPage />} />
          {/* POS-4 (docs/engineering/pos-4-contract.md 14.1). */}
          <Route path="/pos/riders" element={<Screens.PosRidersPage />} />
          <Route path="/pos/delivery-setup" element={<Screens.PosDeliverySetupPage />} />
          {/* POS-5 (docs/engineering/pos-5-contract.md 14.1). */}
          <Route path="/pos/approvals" element={<Screens.PosApprovalsPage />} />
          <Route path="/pos/reports/day" element={<Screens.PosDayReportPage />} />
          <Route path="/kds" element={<Screens.KdsPage />} />

          <Route path="/notifications" element={<Screens.NotificationCentrePage />} />
          <Route path="/notifications/:id" element={<Screens.NotificationPage />} />
          <Route path="/settings/notifications" element={<Screens.PhoneNotificationsPage />} />

          <Route path="*" element={<HomeRedirect />} />
        </Routes>
        </Suspense>
      </AppShell>
    </NotificationsProvider>
  );
}

/**
 * PUR-1 (docs/engineering/pur-1-contract.md 13.1): the Purchaser's app — the
 * phone-first shell with My orders and My purchases (lazy chunk `purchaser`),
 * plus the notification screens so the bell's links work. Any other URL goes
 * to /buy. Inside the NotificationsProvider: one stream, the bell and toasts.
 */
function PurchaserApp() {
  return (
    <NotificationsProvider>
      <PurchaserShell>
        <Suspense fallback={<LoadingState label="Loading…" />}>
          <Routes>
            <Route path="/buy" element={<Screens.PurchaserMyOrdersPage />} />
            <Route path="/buy/orders/:poId" element={<Screens.PurchaserOrderPage />} />
            <Route path="/buy/orders/:poId/new" element={<Screens.PurchaserNewPurchasePage />} />
            <Route path="/buy/purchases" element={<Screens.PurchaserMyPurchasesPage />} />
            <Route path="/buy/purchases/:id" element={<Screens.PurchaserMyPurchaseDetailPage />} />
            <Route path="/buy/purchases/:id/edit" element={<Screens.PurchaserEditPurchasePage />} />
            {/* PUR-2 (pur-2-contract 13.1). */}
            <Route path="/buy/account" element={<Screens.PurchaserMyAccountPage />} />
            <Route path="/buy/account/expense" element={<Screens.PurchaserAddExpensePage />} />
            <Route path="/notifications" element={<Screens.NotificationCentrePage />} />
            <Route path="/notifications/:id" element={<Screens.NotificationPage />} />
            <Route path="/settings/notifications" element={<Screens.PhoneNotificationsPage />} />
            <Route path="*" element={<Navigate to="/buy" replace />} />
          </Routes>
        </Suspense>
      </PurchaserShell>
    </NotificationsProvider>
  );
}
