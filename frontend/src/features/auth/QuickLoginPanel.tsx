import { useEffect, useState } from 'react';
import { Button } from '../../design-system/components';
import { apiClient } from '../../lib/api-client';
import { AUTH_PATHS, useAuth } from '../../lib/auth';
import { ROLE_LABELS, ROLES, type Role } from '../../lib/auth-types';
import { AuthLayout, FormAlert } from './AuthLayout';
import { describeLoginError } from './messages';

interface QuickLoginUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
}

/**
 * TEST COPY ONLY: one sign-in button per active user, grouped by role. The
 * server has the list only when it runs with TEST_QUICK_LOGIN=on on the
 * laptop test copy; anywhere else the list answers 404 and this panel shows
 * nothing at all (the real install looks exactly as before). On the test server
 * (TEST_OWNER_LOGIN) it answers only where an Owner signed in with his password.
 */
export function QuickLoginPanel() {
  const { quickLogin, logout, status } = useAuth();
  const [users, setUsers] = useState<QuickLoginUser[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!quickLogin) return;
    let ignore = false;
    apiClient.get<{ users: QuickLoginUser[] }>(AUTH_PATHS.quickLoginUsers).then(
      result => {
        if (!ignore && Array.isArray(result?.users)) setUsers(result.users);
      },
      // 404 (quick login off) or no answer: no panel; the normal form reports server problems itself.
      () => undefined,
    );
    return () => {
      ignore = true;
    };
  }, [quickLogin]);

  if (!quickLogin || !users) return null;

  async function signInAs(user: QuickLoginUser) {
    if (busy || !quickLogin) return;
    setBusy(user.id);
    setError(undefined);
    try {
      await quickLogin(user.id);
      // Signed in: the app replaces the login screen.
    } catch (failure) {
      setError(describeLoginError(failure));
      setBusy(null);
    }
  }

  const groups = [...ROLES, ...[...new Set(users.map(user => user.role))].filter(role => !ROLES.includes(role))]
    .map(role => ({ role, people: users.filter(user => user.role === role).sort((a, b) => a.display_name.localeCompare(b.display_name)) }))
    .filter(group => group.people.length > 0);

  return (
    <section
      aria-labelledby="quick-login-title"
      className="mb-5 rounded-control border-2 border-dashed border-danger-600 bg-danger-50 p-3"
    >
      <h2 id="quick-login-title" className="text-sm font-bold text-danger-700">
        TEST COPY – quick login (no password)
      </h2>
      <p className="mt-0.5 text-xs text-ink-secondary">Sirf test copy (dummy data). Naam par click karein, usi ka login khul jayega.</p>
      {error ? <div className="mt-2"><FormAlert>{error}</FormAlert></div> : null}
      {status === 'signed-out' ? (
        <button
          type="button"
          className="mt-1 text-xs font-semibold text-danger-700 underline"
          // "Log out" also closes the list in this browser (test server); on the laptop copy it stays.
          onClick={() => void logout().then(() => setUsers(null))}
        >
          Yeh list is browser mein band karein
        </button>
      ) : null}
      {groups.length === 0 ? <p className="mt-2 text-xs text-ink-secondary">No active users.</p> : null}
      {groups.map(group => (
        <div key={group.role} className="mt-3">
          <h3 className="text-xs font-semibold uppercase text-ink-muted">{ROLE_LABELS[group.role] ?? group.role}</h3>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {group.people.map(user => (
              <Button
                key={user.id}
                type="button"
                size="xs"
                variant="secondary"
                loading={busy === user.id}
                disabled={busy !== null && busy !== user.id}
                onClick={() => void signInAs(user)}
                title={user.username}
              >
                {user.display_name}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}

/** TEST SERVER ONLY: right after the Owner's password, before the app opens. */
export function TestLoginChooser() {
  const { user, keepLogin } = useAuth();
  return (
    <AuthLayout title="Kis ka login kholna hai?" description="Test copy: password dobara nahi likhna.">
      <QuickLoginPanel />
      <Button type="button" className="w-full" onClick={keepLogin}>
        {user?.display_name} ke login mein jaari rakhein
      </Button>
    </AuthLayout>
  );
}

/** TEST SERVER ONLY: on every screen, at the right edge, out of the way of the screens' own bars. */
export function TestLoginTab() {
  const { user, testLogin, switchLogin } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!testLogin || !switchLogin) return null;
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void switchLogin().finally(() => setBusy(false));
      }}
      title={`TEST: abhi ${user?.display_name ?? ''}. Doosra login kholein.`}
      className="fixed right-0 top-1/2 z-[60] -translate-y-1/2 rounded-l-control bg-danger-600 px-0.5 py-3 text-xs font-semibold text-white shadow-md [writing-mode:vertical-rl] disabled:opacity-60 print:hidden"
    >
      Login badlein
    </button>
  );
}
