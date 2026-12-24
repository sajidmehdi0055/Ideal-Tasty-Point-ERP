import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../design-system/components';
import { AuthContext, type AuthContextValue } from '../lib/auth';
import type { CurrentUser, LoginResult, PermissionCode, Role } from '../lib/auth-types';
import { defaultPermissions } from './permissions';

/**
 * Test double for the AuthProvider: renders screens as a given fake signed-in
 * user (replaces the removed DEV identity switch in tests). No network.
 *
 * `permissions` defaults to the role's ADR-0015 starting values (Owner all,
 * Manager every grantable code, Store Keeper none); pass an explicit list in
 * `overrides.permissions` to test anything else.
 */
export function fakeUser(role: Role = 'OWNER', overrides: Partial<CurrentUser> = {}): CurrentUser {
  return {
    id: `user-${role.toLowerCase()}`,
    username: role.toLowerCase().replace('_', '.'),
    display_name: {
      OWNER: 'Imran Ahmed', MANAGER: 'Bilal Khan', STORE_KEEPER: 'Asad Ali', KITCHEN: 'Upper Kitchen Login',
      CASHIER: 'Sana Riaz', ACCOUNTANT: 'Hina Malik', STATION: 'Pizza Screen', PURCHASER: 'Aslam Purchaser',
    }[role],
    role,
    branch_id: 'branch-main',
    ...(role === 'KITCHEN' ? { kitchen_location: { id: 'loc-upper-kitchen', name: 'Upper Kitchen' } } : {}),
    // POS-2 5.4: a Department screen login belongs to one department.
    ...(role === 'STATION' ? { pos_department: { id: 'd1', name: 'Pizza' } } : {}),
    must_change_password: false,
    permissions: defaultPermissions(role),
    ...overrides,
  };
}

export function fakeLoginResult(user: CurrentUser = fakeUser(), token = 'token-1'): LoginResult {
  return { access_token: token, expires_in: 900, user };
}

export function TestAuthProvider({
  user = fakeUser(),
  value,
  children,
}: {
  user?: CurrentUser | null;
  value?: Partial<AuthContextValue>;
  children: ReactNode;
}) {
  const context: AuthContextValue = {
    status: user ? 'signed-in' : 'signed-out',
    user,
    notice: null,
    login: async () => user ?? fakeUser(),
    logout: async () => {},
    changePassword: async () => user ?? fakeUser(),
    ...value,
  };
  return <AuthContext.Provider value={context}>{children}</AuthContext.Provider>;
}

/** A Store Keeper (or any role) with exactly these permissions. */
export function userWith(permissions: PermissionCode[], role: Role = 'STORE_KEEPER'): CurrentUser {
  return fakeUser(role, { permissions });
}

export interface RenderWithAuthOptions {
  role?: Role;
  /** Shorthand for `user: userWith(permissions, role)`. */
  permissions?: PermissionCode[];
  user?: CurrentUser;
  route?: string;
  auth?: Partial<AuthContextValue>;
}

/** Renders `ui` with a fake signed-in user, a router and toasts. Defaults to an Owner. */
export function renderWithAuth(
  ui: ReactNode,
  { role = 'OWNER', permissions, user, route = '/', auth }: RenderWithAuthOptions = {},
) {
  const signedIn = user ?? (permissions ? userWith(permissions, role) : fakeUser(role));
  // A data router, so screens using useBlocker (unsaved-changes guard) work as in the app.
  const router = createMemoryRouter(
    [
      { path: '*', element: ui },
      { path: '/elsewhere', element: <p>Elsewhere page</p> },
    ],
    { initialEntries: [route] },
  );
  return {
    router,
    ...render(
      <ToastProvider>
        <TestAuthProvider user={signedIn} {...(auth ? { value: auth } : {})}>
          <RouterProvider router={router} />
        </TestAuthProvider>
      </ToastProvider>,
    ),
  };
}

/** JSON `Response` helper for fetch stubs. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** `{ error, message }` error body in the API's shape. */
export function errorResponse(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return jsonResponse({ error, message: `${error} message`, ...extra }, status);
}
