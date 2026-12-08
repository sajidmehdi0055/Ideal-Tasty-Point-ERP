import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../design-system/components';
import { AuthContext, type AuthContextValue } from '../lib/auth';
import type { CurrentUser, LoginResult, Role } from '../lib/auth-types';

/**
 * Test double for the AuthProvider: renders screens as a given fake signed-in
 * user (replaces the removed DEV identity switch in tests). No network.
 */
export function fakeUser(role: Role = 'OWNER', overrides: Partial<CurrentUser> = {}): CurrentUser {
  return {
    id: `user-${role.toLowerCase()}`,
    username: role.toLowerCase().replace('_', '.'),
    display_name: { OWNER: 'Imran Ahmed', MANAGER: 'Bilal Khan', STORE_KEEPER: 'Asad Ali' }[role],
    role,
    branch_id: 'branch-main',
    must_change_password: false,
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

export interface RenderWithAuthOptions {
  role?: Role;
  user?: CurrentUser;
  route?: string;
  auth?: Partial<AuthContextValue>;
}

/** Renders `ui` with a fake signed-in user, a router and toasts. Defaults to an Owner. */
export function renderWithAuth(ui: ReactNode, { role = 'OWNER', user, route = '/', auth }: RenderWithAuthOptions = {}) {
  return render(
    <ToastProvider>
      <TestAuthProvider user={user ?? fakeUser(role)} {...(auth ? { value: auth } : {})}>
        <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
      </TestAuthProvider>
    </ToastProvider>,
  );
}

/** JSON `Response` helper for fetch stubs. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** `{ error, message }` error body in the API's shape. */
export function errorResponse(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return jsonResponse({ error, message: `${error} message`, ...extra }, status);
}
