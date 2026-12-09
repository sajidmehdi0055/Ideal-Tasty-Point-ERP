import { useState } from 'react';
import { createBrowserRouter, Navigate, Route, RouterProvider, Routes } from 'react-router-dom';
import { AppShell } from './app/shell/AppShell';
import { HomeRedirect } from './app/shell/HomeRedirect';
import { AuthProvider, useAuth } from './lib/auth';
import { ThemeProvider } from './lib/theme';
import { ToastProvider } from './design-system/components';
import { ItemListPage } from './features/items/ItemListPage';
import { ItemFormPage } from './features/items/ItemFormPage';
import { CatalogSettingsPage } from './features/catalog-settings/CatalogSettingsPage';
import { StockLedgerPage, StockLocationsPage } from './features/stock';
import { GoodsReceivingPage } from './features/stock/receiving/GoodsReceivingPage';
import { StockTransfersPage } from './features/stock/transfers/StockTransfersPage';
import { MinusStockPage } from './features/stock/negative/MinusStockPage';
import { DemandsPage } from './features/stock/demands/DemandsPage';
import { DemandDetailPage } from './features/stock/demands/DemandDetailPage';
import { StockCountsPage } from './features/stock/counts/StockCountsPage';
import { StockCountPage } from './features/stock/counts/StockCountPage';
import { FullPageLoading } from './features/auth/AuthLayout';
import { LoginPage } from './features/auth/LoginPage';
import { ChangePasswordPage } from './features/auth/ChangePassword';
import { UsersPage } from './features/users/UsersPage';
import { RolesPermissionsPage } from './features/permissions/RolesPermissionsPage';
import { SuppliersPage } from './features/suppliers/SuppliersPage';
import { PurchaseOrderDetailPage, PurchaseOrdersPage, PurchasesPage } from './features/purchasing';
import { DataImportPage } from './features/data-import/DataImportPage';
import { NotificationsProvider } from './features/notifications/NotificationsProvider';
import { NotificationCentrePage } from './features/notifications/NotificationCentrePage';
import { NotificationPage } from './features/notifications/NotificationPage';

export default function App() {
  // A data router (not <BrowserRouter>) so screens can guard unsaved changes
  // with useBlocker (Roles & permissions). The app's own routes stay in <Routes> below.
  const [router] = useState(() => createBrowserRouter([{ path: '*', element: <AuthGate /> }]));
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
  if (status === 'signed-out' || !user) return <LoginPage />;
  if (user.must_change_password) return <ChangePasswordPage />;
  return <SignedInApp />;
}

function SignedInApp() {
  return (
    // P1a live notifications: one stream per tab for the signed-in user (bell, toasts, centre).
    <NotificationsProvider>
      <AppShell>
        <Routes>
          <Route path="/" element={<HomeRedirect />} />
          <Route path="/items" element={<ItemListPage />} />
          <Route path="/items/new" element={<ItemFormPage />} />
          <Route path="/items/:id/edit" element={<ItemFormPage />} />

          <Route path="/catalog-settings" element={<CatalogSettingsPage />} />
          {/* Pre-UI-UOM-001 routes, kept as redirects so old links/bookmarks still land on the right tab. */}
          <Route path="/uom" element={<Navigate to="/catalog-settings" state={{ tab: 'uom' }} replace />} />
          <Route path="/brands" element={<Navigate to="/catalog-settings" state={{ tab: 'brands' }} replace />} />
          <Route
            path="/pack-variants"
            element={<Navigate to="/catalog-settings" state={{ tab: 'pack-variants' }} replace />}
          />

          <Route path="/suppliers" element={<SuppliersPage />} />
          <Route path="/purchases" element={<PurchasesPage />} />
          <Route path="/purchase-orders" element={<PurchaseOrdersPage />} />
          <Route path="/purchase-orders/:id" element={<PurchaseOrderDetailPage />} />
          <Route path="/stock/locations" element={<StockLocationsPage />} />
          <Route path="/stock/ledger" element={<StockLedgerPage />} />
          <Route path="/receiving" element={<GoodsReceivingPage />} />
          <Route path="/transfers" element={<StockTransfersPage />} />
          <Route path="/stock/negative" element={<MinusStockPage />} />
          <Route path="/stock/demands" element={<DemandsPage />} />
          <Route path="/stock/demands/:id" element={<DemandDetailPage />} />
          <Route path="/stock/counts" element={<StockCountsPage />} />
          <Route path="/stock/counts/:id" element={<StockCountPage />} />
          <Route path="/admin/users" element={<UsersPage />} />
          <Route path="/admin/permissions" element={<RolesPermissionsPage />} />
          <Route path="/admin/import" element={<DataImportPage />} />

          <Route path="/notifications" element={<NotificationCentrePage />} />
          <Route path="/notifications/:id" element={<NotificationPage />} />

          <Route path="*" element={<HomeRedirect />} />
        </Routes>
      </AppShell>
    </NotificationsProvider>
  );
}
