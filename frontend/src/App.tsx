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
import { PlaceholderPage } from './features/shared/PlaceholderPage';
import { StockLedgerPage, StockLocationsPage } from './features/stock';
import { GoodsReceivingPage } from './features/stock/receiving/GoodsReceivingPage';
import { StockTransfersPage } from './features/stock/transfers/StockTransfersPage';
import { FullPageLoading } from './features/auth/AuthLayout';
import { LoginPage } from './features/auth/LoginPage';
import { ChangePasswordPage } from './features/auth/ChangePassword';
import { UsersPage } from './features/users/UsersPage';
import { RolesPermissionsPage } from './features/permissions/RolesPermissionsPage';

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

        <Route
          path="/suppliers"
          element={
            <PlaceholderPage
              title="Suppliers"
              description="Supplier Master's backend is live on main (S-03). This screen isn't wired up yet — frontend integration is pending."
            />
          }
        />
        <Route
          path="/purchases"
          element={
            <PlaceholderPage
              title="Purchases & Rates"
              description="Purchase Record and Rate Comparison's backend is live on main (S-03). This screen isn't wired up yet — frontend integration is pending."
            />
          }
        />
        <Route path="/stock/locations" element={<StockLocationsPage />} />
        <Route path="/stock/ledger" element={<StockLedgerPage />} />
        <Route path="/receiving" element={<GoodsReceivingPage />} />
        <Route path="/transfers" element={<StockTransfersPage />} />
        <Route path="/admin/users" element={<UsersPage />} />
        <Route path="/admin/permissions" element={<RolesPermissionsPage />} />

        <Route path="*" element={<HomeRedirect />} />
      </Routes>
    </AppShell>
  );
}
