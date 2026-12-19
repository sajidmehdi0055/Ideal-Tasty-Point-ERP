import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, type InitialEntry } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import type { CurrentUser } from '../../../lib/auth-types';
import { TestAuthProvider } from '../../../test/auth';
import { ProductionPage } from '../../stock/production/ProductionPage';
import { RecipeApprovalsPage } from '../RecipeApprovalsPage';
import { BatchRecipeEditorPage, RecipeEditorPage } from '../RecipeEditorPage';
import { BatchRecipesListPage, RecipesListPage } from '../RecipesListPage';

/** The RCP-1 screens and Mahir 5.4 Production on their real paths (the editor needs `:targetId`). */
export function renderRcp(user: CurrentUser, entry: InitialEntry) {
  const router = createMemoryRouter(
    [
      { path: '/stock/recipes', element: <RecipesListPage /> },
      { path: '/stock/recipes/:targetId', element: <RecipeEditorPage /> },
      { path: '/stock/recipe-approvals', element: <RecipeApprovalsPage /> },
      { path: '/stock/batch-recipes', element: <BatchRecipesListPage /> },
      { path: '/stock/batch-recipes/:itemId', element: <BatchRecipeEditorPage /> },
      { path: '/stock/production', element: <ProductionPage /> },
      { path: '/stock/production/:id', element: <ProductionPage /> },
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
