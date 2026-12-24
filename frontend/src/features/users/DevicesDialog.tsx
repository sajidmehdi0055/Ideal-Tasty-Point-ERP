import { useEffect, useState } from 'react';
import { Badge, Button, LoadingState, Modal } from '../../design-system/components';
import { ApiError } from '../../lib/api-client';
import { formatDateTime } from '../../lib/format';
import { endUserSession, listUserSessions, type UserSessionView } from './api';
import { describeUsersError } from './messages';
import type { UserSummary } from './types';

/** "Android phone, Chrome" from a user agent, when the device has no name (no push). */
export function browserOf(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const device = /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Android/.test(userAgent) ? 'Android'
    : /Windows/.test(userAgent) ? 'Windows' : /Mac OS X|Macintosh/.test(userAgent) ? 'Mac' : /Linux/.test(userAgent) ? 'Linux' : 'Device';
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /Firefox\//.test(userAgent) ? 'Firefox' : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Safari\//.test(userAgent) ? 'Safari' : 'browser';
  return `${device}, ${browser}`;
}

/** The device as the Owner knows it: the name its user gave it, else its browser. */
export function deviceNameOf(session: UserSessionView): string {
  return session.device_label ?? browserOf(session.user_agent);
}

/** "Approval phone" / "Department screen"; nothing for an ordinary login. */
export function SessionKindBadge({ session }: { session: UserSessionView }) {
  if (session.session_class === 'APPROVAL_PHONE') return <Badge tone="info">Approval phone</Badge>;
  if (session.session_class === 'STATION_SCREEN') return <Badge tone="info">Department screen</Badge>;
  return null;
}

export function ExpiredLoginBadge({ session }: { session: UserSessionView }) {
  return session.login_expired ? <Badge tone="warning">Login expired, still receives alerts</Badge> : null;
}

/** When the login ends by itself; a Department screen (POS-2 5.4: end times null) never does. */
export function sessionEndText(session: UserSessionView): string {
  if (session.login_expired) return 'Logged out (unused too long). End session to stop its phone notifications.';
  if (session.idle_expires_at === null || session.absolute_expires_at === null) return 'Until signed out';
  return `Logged out at ${formatDateTime(session.idle_expires_at)} if unused; at the latest ${formatDateTime(session.absolute_expires_at)}`;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; sessions: UserSessionView[] };

/**
 * Users → a user → "Devices and logins" (P1b, design 4.5 / 9, Owner): the
 * active logins (and expired ones whose phone still receives alerts) with device name, "Approval phone", notifications on / off,
 * the screen-lock tick, last use and when each will be logged out. "End
 * session" logs that one device out at once (its open streams close and its
 * phone notifications stop); the other devices stay logged in.
 */
export function DevicesDialog({ user, onClose }: { user: UserSummary; onClose: () => void }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [reloadToken, setReloadToken] = useState(0);
  const [confirming, setConfirming] = useState<UserSessionView | null>(null);
  const [ending, setEnding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listUserSessions(user.id).then(
      sessions => { if (!cancelled) setLoad({ status: 'ready', sessions }); },
      (error: unknown) => { if (!cancelled) setLoad({ status: 'error', message: describeUsersError(error) }); },
    );
    return () => { cancelled = true; };
  }, [user.id, reloadToken]);

  async function end(session: UserSessionView) {
    setEnding(true);
    setProblem(null);
    try {
      await endUserSession(user.id, session.id);
    } catch (error) {
      // Already ended (or not this user's): the list is simply out of date.
      if (!(error instanceof ApiError && error.code === 'SESSION_NOT_FOUND')) setProblem(describeUsersError(error));
    } finally {
      setEnding(false);
      setConfirming(null);
      setReloadToken(t => t + 1);
    }
  }

  return (
    <>
      <Modal open={confirming === null} size="lg" title={`Devices and logins — ${user.display_name}`} onClose={onClose}
        footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
        {problem ? <p role="alert" className="mb-2 text-[13px] font-semibold text-danger-700">{problem}</p> : null}
        {load.status === 'loading' ? <LoadingState label="Loading logins…" rows={2} /> : null}
        {load.status === 'error' ? <p role="alert" className="text-[13px] text-danger-700">{load.message}</p> : null}
        {load.status === 'ready' && load.sessions.length === 0 ? (
          <p className="text-[13px] text-ink-muted">{user.display_name} is not logged in anywhere.</p>
        ) : null}
        {load.status === 'ready' && load.sessions.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line" aria-label="Active logins">
            {load.sessions.map(session => (
              <li key={session.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-[13px]">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-1.5 font-semibold text-ink">
                    {deviceNameOf(session)}
                    <SessionKindBadge session={session} />
                    <Badge tone={session.push_on ? 'success' : 'neutral'} dot>{session.push_on ? 'Notifications on' : 'Notifications off'}</Badge>
                    {session.lock_screen_ack ? <Badge tone="neutral">Screen-lock tick</Badge> : null}
                    <ExpiredLoginBadge session={session} />
                  </span>
                  <span className="text-ink-muted">
                    Logged in {formatDateTime(session.created_at)} · last used {formatDateTime(session.last_used_at)}
                  </span>
                  <span className="text-ink-muted">
                    {sessionEndText(session)}
                  </span>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setConfirming(session)} disabled={ending}
                  aria-label={`End session on ${deviceNameOf(session)}`}>
                  End session
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </Modal>
      <Modal open={confirming !== null} size="small" title="End this session?" onClose={() => setConfirming(null)} dismissible={!ending}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirming(null)} disabled={ending}>Cancel</Button>
            <Button variant="danger" onClick={() => confirming && void end(confirming)} loading={ending}>End session</Button>
          </>
        )}>
        <p className="text-[13.5px] text-ink-secondary">Log this device out now? It also stops its phone notifications.</p>
      </Modal>
    </>
  );
}
