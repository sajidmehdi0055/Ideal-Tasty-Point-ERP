import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ApiError, apiClient, refreshSession } from '../../lib/api-client';
import { useAuth } from '../../lib/auth';
import { can } from '../../lib/auth-types';
import { startNotificationStream, type StreamController, type StreamStatus } from '../notifications/stream';
import { ConnectionDot, NotConnectedBar, useNotConnected } from './ConnectionBar';
import { KdsBoardView } from './KdsBoardView';
import { KDS_TEXT } from './messages';
import { MyStock } from './MyStock';
import { isSoundEnabled, setSoundEnabled, unlockSound } from './sound';
import { forgetStationScreen, rememberStationScreen } from './station-gate';
import { KDS_SPARE_TOPIC, KDS_TICKET_TOPIC, useKdsBoard } from './use-kds-board';

/**
 * The department screen app for a STATION login (pos-2-contract 5, 9.5, 11.1,
 * 11.4): full screen, no AppShell, no NotificationsProvider, no push. It calls
 * only the routes a STATION may call (4.4): /api/auth/*, the stream (its own,
 * KDS_TICKET only) and /api/kds/*.
 *
 * The screen never signs itself out (owner 2026-12-11): no idle timer, nothing
 * at day close. Its own sign-out is the 2-second press on the department name.
 * When the session is ended elsewhere (stream `revoked`, or a refresh
 * answering 401), the app shows the login page with the reason.
 */

/** The board is read after the stream's first hello; if none comes this soon, it is read anyway. */
export const BOARD_WITHOUT_STREAM_MS = 3000;
/** After a failed token refresh caused by the network, try again this often. */
export const REFRESH_RETRY_MS = 5000;
/** The sign-out press (contract 11.4). */
export const SIGN_OUT_HOLD_MS = 2000;

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } };

/** True where the browser offers the Screen Wake Lock API (HTTPS / localhost only, never on the plain-HTTP LAN). */
export function wakeLockAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!(navigator as WakeLockNavigator).wakeLock && window.isSecureContext === true;
}

function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !wakeLockAvailable()) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let stopped = false;
    const request = () => {
      if (document.visibilityState !== 'visible') return;
      (navigator as WakeLockNavigator).wakeLock!.request('screen').then(
        lock => {
          if (stopped) void lock.release().catch(() => {});
          else sentinel = lock;
        },
        () => {},
      );
    };
    request();
    // The browser drops the lock when the page is hidden: ask again when it is shown.
    document.addEventListener('visibilitychange', request);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', request);
      void sentinel?.release().catch(() => {});
    };
  }, [active]);
}

/** The department name: a 2-second press signs the screen out (so a cook never does it by accident). */
function HoldToSignOut({ name, onSignOut }: { name: string; onSignOut: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  }, []);
  const start = useCallback(() => {
    if (timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setHolding(false);
      onSignOut();
    }, SIGN_OUT_HOLD_MS);
  }, [onSignOut]);
  useEffect(() => cancel, [cancel]);
  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
      event.preventDefault();
      start();
    }
  };
  return (
    <button
      type="button"
      aria-label={`${name}. ${KDS_TEXT.holdToSignOut}`}
      title={KDS_TEXT.holdToSignOut}
      onPointerDown={start}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={onKeyDown}
      onKeyUp={cancel}
      onBlur={cancel}
      onContextMenu={event => event.preventDefault()}
      className="relative min-h-[56px] select-none overflow-hidden rounded-control px-3 text-start"
    >
      <span
        aria-hidden="true"
        className={`absolute inset-y-0 left-0 bg-danger-50 ${holding ? 'w-full transition-[width] ease-linear' : 'w-0'}`}
        style={holding ? { transitionDuration: `${SIGN_OUT_HOLD_MS}ms` } : undefined}
      />
      <span className="relative flex flex-col leading-tight">
        <span className="text-[30px] font-extrabold text-ink">{name}</span>
        {holding ? <span className="text-[14px] font-semibold text-danger-700">{KDS_TEXT.signingOut}</span> : null}
      </span>
    </button>
  );
}

function SoundToggle() {
  const [on, setOn] = useState(isSoundEnabled);
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => {
        setSoundEnabled(!on);
        setOn(!on);
      }}
      className={`flex min-h-[56px] min-w-[56px] items-center gap-2 rounded-control border-2 px-3 text-[18px] font-semibold ${
        on ? 'border-success-600 text-success-700' : 'border-line-strong text-ink-secondary'
      }`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z" />
        {on ? <path d="M16 9a5 5 0 0 1 0 6M19.4 18.4a9 9 0 0 0 0-12.8" /> : <path d="m22 9-6 6M16 9l6 6" />}
      </svg>
      {on ? KDS_TEXT.soundOn : KDS_TEXT.soundOff}
    </button>
  );
}

/** "Tap to start": the tap that browsers need before any sound; also asks for full screen. */
function StartOverlay({ onStart }: { onStart: () => void }) {
  return (
    <button
      type="button"
      onClick={onStart}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-overlay p-6 text-center"
    >
      <span className="rounded-card bg-canvas px-10 py-8 shadow-modal">
        <span className="block text-[44px] font-extrabold text-ink">{KDS_TEXT.tapToStart}</span>
        <span className="mt-2 block text-[20px] text-ink-secondary">{KDS_TEXT.tapToStartHint}</span>
        {wakeLockAvailable() ? null : <span className="mt-4 block max-w-[560px] text-[18px] font-semibold text-warning-700">{KDS_TEXT.neverSleep}</span>}
      </span>
    </button>
  );
}

export function StationApp() {
  const { user, logout } = useAuth();
  const departmentName = user?.pos_department?.name ?? user?.display_name ?? 'Kitchen screen';
  const [streamStatus, setStreamStatus] = useState<StreamStatus>('connecting');
  const [started, setStarted] = useState(false);
  // Mahir 4.5 (issuance contract 4.4): Orders stays the first tab; "Mera stock" for the station's own department.
  const [tab, setTab] = useState<'orders' | 'stock'>('orders');
  const canSeeStock = user?.role === 'STATION' && Boolean(user.pos_department) && can(user, 'kds.ticket.view');
  const board = useKdsBoard({ departmentId: user?.pos_department?.id ?? null, autoLoad: false, askDepartment: false });
  const { reload } = board;
  const live = streamStatus === 'live';
  const notConnected = useNotConnected(live);
  useWakeLock(started);

  useEffect(() => {
    rememberStationScreen();
  }, []);

  // The stream first (KDS_TICKET only), then the board after its hello (contract 9.5, 11.4).
  useEffect(() => {
    let boardRequested = false;
    let recoverTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const readBoard = () => {
      boardRequested = true;
      reload();
    };
    const fallback = setTimeout(() => {
      if (!boardRequested) readBoard();
    }, BOARD_WITHOUT_STREAM_MS);
    // The session was ended elsewhere: any call now answers 401, and the app shows the login page.
    const sessionEnded = () => {
      void apiClient.get('/api/auth/me').catch(() => {});
    };
    let controller: StreamController | null = null;
    /** The stream paused because the token refresh failed: 401 = session ended; otherwise retry. */
    const recover = () => {
      if (stopped) return;
      refreshSession().then(
        () => controller?.resume(),
        (error: unknown) => {
          if (stopped) return;
          if (error instanceof ApiError && error.status === 401) sessionEnded();
          else recoverTimer = setTimeout(recover, REFRESH_RETRY_MS);
        },
      );
    };
    controller = startNotificationStream(
      {
        // Fresh = no Last-Event-ID (first connect): read the board. A resume gets the missed events instead.
        onHello: (_hello, fresh) => {
          if (fresh || !boardRequested) readBoard();
        },
        // A STATION stream carries no notifications (contract 9.2).
        onNotification: () => {},
        onReset: () => {},
        onStatus: status => {
          setStreamStatus(status);
          if (status === 'paused') recover();
        },
        onRevoked: sessionEnded,
      },
      // A department screen is always "in use": the stream refreshes its token itself (no visible break).
      { hadActivity: () => true, topics: [KDS_TICKET_TOPIC, KDS_SPARE_TOPIC] },
    );
    const wake = () => {
      if (document.visibilityState === 'visible') controller?.resume();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      stopped = true;
      clearTimeout(fallback);
      if (recoverTimer) clearTimeout(recoverTimer);
      controller?.stop();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [reload]);

  const start = () => {
    unlockSound();
    setStarted(true);
    const root = document.documentElement as HTMLElement & { requestFullscreen?: () => Promise<void> };
    if (typeof root.requestFullscreen === 'function' && !document.fullscreenElement) {
      void root.requestFullscreen().catch(() => {});
    }
  };

  const signOut = useCallback(() => {
    forgetStationScreen();
    void logout();
  }, [logout]);

  return (
    <div className="flex min-h-screen flex-col bg-canvas-muted text-ink" data-testid="station-app">
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-canvas px-3 py-1">
        <HoldToSignOut name={departmentName} onSignOut={signOut} />
        {canSeeStock ? (
          <div role="tablist" aria-label="Station" className="flex gap-1">
            {(
              [
                ['orders', 'Orders'],
                ['stock', 'Mera stock'],
              ] as const
            ).map(([key, text]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={`min-h-[52px] rounded-control px-4 text-[18px] font-bold ${tab === key ? 'bg-primary-50 text-info-700' : 'text-ink-secondary'}`}
              >
                {text}
              </button>
            ))}
          </div>
        ) : null}
        <span className="flex-1" />
        <ConnectionDot live={live} />
        <SoundToggle key={started ? 'started' : 'not-started'} />
      </header>
      <NotConnectedBar show={notConnected} />
      <main className="flex min-h-0 flex-1 flex-col">
        {tab === 'stock' && canSeeStock ? <MyStock /> : <KdsBoardView controller={board} canAct={can(user, 'kds.ticket.ready')} showDepartment={false} />}
      </main>
      {started ? null : <StartOverlay onStart={start} />}
    </div>
  );
}
