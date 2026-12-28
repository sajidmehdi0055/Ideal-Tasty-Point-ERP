import { closeShownNotifications } from '../features/notifications/push/push-client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ApiError,
  apiClient,
  clearSession,
  refreshSession,
  setAccessToken,
  setAuthSessionHooks,
} from './api-client';
import { can as hasPermission, type CurrentUser, type LoginResult, type PermissionCode } from './auth-types';
import { formatDateTime } from './format';
import { clearPendingSendStorage, keepPendingSendOnlyFor } from './pending-send-owner';

/**
 * Real sign-in state (Identity 1A, ADR-0014; replaces the former DEV identity
 * switch). The access token is held in memory by the API client only; this
 * provider holds the signed-in user and the sign-in / sign-out actions.
 *
 * `loading`  — the start-up `POST /api/auth/refresh` is still running.
 * `signed-out` — show the Login screen.
 * `signed-in`  — `user` is set; when `user.must_change_password` is true only
 *                the change-password screen may be shown.
 */
export type AuthStatus = 'loading' | 'signed-out' | 'signed-in';

export interface AuthContextValue {
  status: AuthStatus;
  user: CurrentUser | null;
  /** Why the user was signed out (e.g. locked after wrong passwords); shown on the Login screen. */
  notice: string | null;
  login: (username: string, password: string) => Promise<CurrentUser>;
  logout: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<CurrentUser>;
  /**
   * TEST COPY ONLY: sign in as the chosen user without a password
   * (`POST /api/auth/quick-login`, exists only when the server runs with
   * TEST_QUICK_LOGIN=on on the laptop test copy). Optional so screens that
   * wrap the context keep working unchanged.
   */
  quickLogin?: (userId: string) => Promise<CurrentUser>;
  /** TEST SERVER ONLY: the login buttons are open in this browser; 'choose' right after a password sign-in. */
  testLogin?: 'open' | 'choose' | null;
  /** TEST SERVER ONLY: stay signed in as the Owner and close the list. */
  keepLogin?: () => void;
  /** TEST SERVER ONLY: end this login and show the list again. */
  switchLogin?: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export const AUTH_PATHS = {
  login: '/api/auth/login',
  logout: '/api/auth/logout',
  changePassword: '/api/auth/change-password',
  quickLoginUsers: '/api/auth/quick-login/users',
  quickLogin: '/api/auth/quick-login',
} as const;

interface State {
  status: AuthStatus;
  user: CurrentUser | null;
  notice?: string | null;
  testLogin?: 'open' | 'choose' | null;
}

/**
 * Text for 423 `ACCOUNT_LOCKED` from `POST /api/auth/change-password`: too many
 * wrong current passwords; the server has revoked every session of the user.
 */
export function lockedOutNotice(lockedUntil: unknown): string {
  const until = typeof lockedUntil === 'string' && lockedUntil ? ` until ${formatDateTime(lockedUntil)}` : '';
  return `Too many wrong passwords. Your account is locked${until}. Sign in again after that.`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading', user: null });

  const signIn = useCallback((result: LoginResult, choose = false) => {
    setAccessToken(result.access_token, result.test_login ? result.user.id : null);
    // A POS send kept for a reload belongs to the user who pressed Send (S-MINOR-3).
    keepPendingSendOnlyFor(result.user.id, result.user.branch_id);
    setState({ status: 'signed-in', user: result.user, testLogin: result.test_login ? (choose ? 'choose' : 'open') : null });
  }, []);

  const signOutLocally = useCallback(() => {
    // P1b: alerts already shown on this device belong to the person who just left.
    void closeShownNotifications();
    clearPendingSendStorage();
    clearSession();
    setState({ status: 'signed-out', user: null });
  }, []);

  useEffect(() => {
    setAuthSessionHooks({
      onRefreshed: result =>
        setState(current => ({
          status: 'signed-in', user: result.user, testLogin: result.test_login ? (current.testLogin ?? 'open') : null,
        })),
      onSessionEnded: () => {
        void closeShownNotifications();
        setState({ status: 'signed-out', user: null });
      },
      onPasswordChangeRequired: () =>
        setState(current =>
          current.user && !current.user.must_change_password
            ? { ...current, user: { ...current.user, must_change_password: true } }
            : current,
        ),
    });
    return () => setAuthSessionHooks(null);
  }, []);

  // Start-up: the refresh cookie (if any) decides whether the user is still signed in.
  useEffect(() => {
    let ignore = false;
    refreshSession().then(
      result => {
        if (!ignore) signIn(result);
      },
      () => {
        if (!ignore) setState({ status: 'signed-out', user: null });
      },
    );
    return () => {
      ignore = true;
    };
  }, [signIn]);

  const login = useCallback(
    async (username: string, password: string) => {
      const result = await apiClient.post<LoginResult>(AUTH_PATHS.login, { username, password });
      signIn(result, true);
      return result.user;
    },
    [signIn],
  );

  const quickLogin = useCallback(
    async (userId: string) => {
      const result = await apiClient.post<LoginResult>(AUTH_PATHS.quickLogin, { user_id: userId });
      signIn(result);
      return result.user;
    },
    [signIn],
  );

  const endLogin = useCallback(async (path: string) => {
    try {
      // Never fails by contract; even if the server is unreachable the local session ends.
      await apiClient.post<void>(path);
    } catch {
      // The local sign-out below still happens; the cookie expires on its own.
    }
    signOutLocally();
  }, [signOutLocally]);
  const logout = useCallback(() => endLogin(AUTH_PATHS.logout), [endLogin]);
  const switchLogin = useCallback(() => endLogin(`${AUTH_PATHS.logout}?switch=1`), [endLogin]);
  const keepLogin = useCallback(() => setState(current => ({ ...current, testLogin: current.testLogin ? 'open' : null })), []);

  const changePassword = useCallback(
    async (currentPassword: string, newPassword: string) => {
      let result: LoginResult;
      try {
        result = await apiClient.post<LoginResult>(AUTH_PATHS.changePassword, {
          current_password: currentPassword,
          new_password: newPassword,
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'ACCOUNT_LOCKED') {
          // The server already revoked all sessions: sign out here and say why on the Login screen.
          clearSession();
          setState({ status: 'signed-out', user: null, notice: lockedOutNotice(error.details?.locked_until) });
        }
        throw error;
      }
      signIn(result);
      return result.user;
    },
    [signIn],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status: state.status, user: state.user, notice: state.notice ?? null, testLogin: state.testLogin ?? null,
      login, logout, changePassword, quickLogin, keepLogin, switchLogin,
    }),
    [state, login, logout, changePassword, quickLogin, keepLogin, switchLogin],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}

/** The signed-in user. Only for screens rendered after sign-in (inside the app shell). */
export function useCurrentUser(): CurrentUser {
  const { user } = useAuth();
  if (!user) throw new Error('useCurrentUser needs a signed-in user');
  return user;
}

/** `can('item.create')` for the signed-in user (Identity 1B). */
export function useCan(): (code: PermissionCode) => boolean {
  const { user } = useAuth();
  return useCallback((code: PermissionCode) => hasPermission(user, code), [user]);
}
