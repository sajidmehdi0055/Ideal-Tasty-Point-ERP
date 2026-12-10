import { lazy, Suspense, useMemo } from 'react';
import { AuthContext, useAuth, type AuthContextValue } from '../../lib/auth';
import { safeStorageGet, safeStorageSet } from '../../lib/safe-storage';
import { LoginPage } from '../auth/LoginPage';
import type { CurrentUser } from '../../lib/auth-types';

/**
 * The small, eagerly loaded part of the department screen (pos-2-contract
 * 11.1, 11.4) used by App.tsx's AuthGate: the STATION check, the lazy
 * StationApp (its own `kds` chunk) and the login page that says why a
 * department screen was signed out. Keep this file free of heavy imports: it
 * is in the main chunk.
 */

/** A department screen login (role STATION, ADR-0023; lib/auth-types.ts `Role`). */
export function isStationUser(user: Pick<CurrentUser, 'role'> | null | undefined): boolean {
  return user?.role === 'STATION';
}

/**
 * Login page after a department screen's session was ended from elsewhere
 * (stream `revoked`, or a refresh answering 401): a new login of the same
 * screen user (REPLACED_BY_LOGIN), the Owner's End session, a password reset,
 * deactivation, a role or department change. Message: contract 11.4 [DEFAULT
 * wording]; the title is the Master's "clear state" for REPLACED_BY_LOGIN.
 */
export const STATION_SIGNED_OUT_TITLE = 'This screen was signed in somewhere else';
export const STATION_SIGNED_OUT_MESSAGE =
  'Signed out: this login was used on another device or ended by the Owner. If that was not you, tell the Owner.';

/**
 * Set while a department screen is signed in on this browser; cleared only by
 * the screen's own sign-out (2-second press) or a login of another role. So
 * when the screen finds itself signed out — also after a reload — it knows the
 * session was ended from elsewhere and says so.
 */
export const STATION_SCREEN_KEY = 'kds.station_screen';

export function rememberStationScreen(): void {
  safeStorageSet(window.localStorage, STATION_SCREEN_KEY, '1');
}

export function forgetStationScreen(): void {
  try {
    window.localStorage.removeItem(STATION_SCREEN_KEY);
  } catch {
    // Best effort, like lib/safe-storage.
  }
}

export function wasStationScreen(): boolean {
  return safeStorageGet(window.localStorage, STATION_SCREEN_KEY) === '1';
}

/**
 * AuthGate's login page: the usual Login screen, plus — when this browser was
 * a department screen that did not sign itself out — a red bar and the
 * "Signed out: this login was used on another device …" message.
 */
export function StationAwareLoginPage() {
  const auth = useAuth();
  const ended = wasStationScreen();
  const value = useMemo<AuthContextValue>(
    () => ({
      ...auth,
      notice: auth.notice ?? (ended ? STATION_SIGNED_OUT_MESSAGE : null),
      login: async (username, password) => {
        const user = await auth.login(username, password);
        if (!isStationUser(user)) forgetStationScreen();
        return user;
      },
    }),
    [auth, ended],
  );
  if (!ended) return <LoginPage />;
  return (
    <div className="min-h-screen bg-canvas-muted">
      <p className="bg-danger-solid px-4 py-4 text-center text-xl font-bold text-on-action">{STATION_SIGNED_OUT_TITLE}</p>
      <AuthContext.Provider value={value}>
        <LoginPage />
      </AuthContext.Provider>
    </div>
  );
}

const LazyStationApp = lazy(async () => ({ default: (await import('./index')).StationApp }));

/** The full-screen department screen app (no AppShell, no NotificationsProvider, no push). */
export function StationScreen() {
  return (
    <Suspense
      fallback={
        <div role="status" className="flex min-h-screen items-center justify-center bg-canvas-muted text-lg text-ink-secondary">
          Opening the kitchen screen…
        </div>
      }
    >
      <LazyStationApp />
    </Suspense>
  );
}
