import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../../design-system/components';
import type { CurrentUser, Role } from '../../../../lib/auth-types';
import { fakeUser, TestAuthProvider } from '../../../../test/auth';
import { ALL_CODES } from '../../../../test/permissions';
import { AdjustmentReasonsPage } from '../AdjustmentReasonsPage';
import { NewAdjustmentPage } from '../NewAdjustmentPage';
import { StockAdjustmentsPage } from '../StockAdjustmentsPage';

/** The three 4.6 routes in a data router (the form's leave guard needs one). */
export function renderAt(user: CurrentUser, entry = '/stock/adjustments') {
  const router = createMemoryRouter(
    [
      { path: '/stock/adjustments', element: <StockAdjustmentsPage /> },
      { path: '/stock/adjustments/new', element: <NewAdjustmentPage /> },
      { path: '/stock/adjustment-reasons', element: <AdjustmentReasonsPage /> },
    ],
    { initialEntries: [entry] },
  );
  return {
    router,
    ...render(
      <ToastProvider>
        <TestAuthProvider user={user}>
          <RouterProvider router={router} />
        </TestAuthProvider>
      </ToastProvider>,
    ),
  };
}

/** The fixture catalog has no `item.cost.view`: the Owner and Manager of these tests hold it, as in production. */
export const owner = () => fakeUser('OWNER', { permissions: [...ALL_CODES, 'item.cost.view'] });
export const manager = () => fakeUser('MANAGER', { permissions: [...fakeUser('MANAGER').permissions, 'item.cost.view'] });
export const keeper = () => fakeUser('STORE_KEEPER');
export const kitchen = () => fakeUser('KITCHEN');
export const cashier = () => fakeUser('CASHIER');
export const ROLES_WITHOUT_SETUP: Role[] = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER'];
