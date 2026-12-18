import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../../../App';
import { clearSession } from '../../../lib/api-client';
import { stubMatchMedia } from '../../../test/media';
import { apiError, json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { resetSoundForTests } from '../sound';
import { STATION_SCREEN_KEY, STATION_SIGNED_OUT_MESSAGE, STATION_SIGNED_OUT_TITLE } from '../station-gate';
import { SIGN_OUT_HOLD_MS } from '../StationApp';
import { helloFrame, kdsBoard, loginResult, openSse, stationUser } from './fixtures';

/*
 * pos-2-contract 13.4 through <App/>: the STATION branch of AuthGate, the
 * routes a department screen calls (4.4), the stream before the board, and
 * the screen's session: signed out only by the 2-second press or from
 * elsewhere (then the login page says why), never by a timer.
 */

type Sse = ReturnType<typeof openSse>;
let streams: Sse[];
let refreshAnswers: (() => Response)[];

function routes(extra: Record<string, RouteHandler> = {}) {
  return stubApi({
    'POST /api/auth/refresh': () => (refreshAnswers.shift() ?? (() => apiError(401, 'SESSION_EXPIRED')))(),
    'GET /api/notifications/stream': () => {
      const sse = openSse();
      streams.push(sse);
      return sse.response;
    },
    'GET /api/kds/board': () => json(kdsBoard()),
    'GET /api/auth/me': () => apiError(401, 'UNAUTHENTICATED'),
    'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    ...extra,
  });
}

function startApp(path = '/') {
  window.history.pushState({}, '', path);
  return render(<App />);
}

async function openScreen() {
  await screen.findByRole('button', { name: /Tap to start/ });
  await waitFor(() => expect(streams).toHaveLength(1));
  act(() => streams[0]!.push(helloFrame()));
  return screen.findByRole('article', { name: /Token 23/ });
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  streams = [];
  refreshAnswers = [() => json(loginResult(stationUser()))];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearSession();
  resetSoundForTests();
  window.localStorage.clear();
  window.history.pushState({}, '', '/');
});

describe('AuthGate STATION branch (contract 11.1)', () => {
  it('renders the department screen without AppShell, notifications or push: only auth, stream and kds routes', async () => {
    const { fetchMock } = routes();
    startApp('/items');
    await openScreen();

    expect(screen.getByTestId('station-app')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /User menu/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Notifications/ })).not.toBeInTheDocument();
    // The department name is the header (the 2-second press target).
    expect(screen.getByRole('button', { name: /^Pizza\. Hold for 2 seconds to sign out/ })).toBeInTheDocument();

    const requests = fetchMock.mock.calls.map(([input, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request).toMatch(/^(POST \/api\/auth\/(refresh|login|logout)|GET \/api\/auth\/me|GET \/api\/notifications\/stream|(GET|POST) \/api\/kds\/.+)$/);
    }
    expect(requests).not.toContain('GET /api/notifications');
  });

  it('opens its own stream with X-Live-Topics: KDS_TICKET (and KDS_SPARE) before the one board request', async () => {
    const { fetchMock, calls } = routes();
    startApp();
    await openScreen();

    const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
    expect(paths.indexOf('/api/notifications/stream')).toBeLessThan(paths.indexOf('/api/kds/board'));
    const headers = (fetchMock.mock.calls[paths.indexOf('/api/notifications/stream')]![1] as RequestInit).headers as Record<string, string>;
    // POS-5 (pos-5-contract 10.4): + KDS_SPARE (the spares strip).
    expect(headers['X-Live-Topics']).toBe('KDS_TICKET,KDS_SPARE');
    expect(headers.Authorization).toBe('Bearer token-1');
    expect(calls('GET', '/api/kds/board')).toHaveLength(1);
    // A STATION reads its own department: no department_id is sent.
    expect(calls('GET', '/api/kds/board')[0]!.url.search).toBe('');
  });

  it('a STATION that must change its password sees only the change-password page, then the screen', async () => {
    refreshAnswers = [() => json(loginResult(stationUser({ must_change_password: true })))];
    const { calls } = routes({
      'POST /api/auth/change-password': () => json(loginResult(stationUser(), 'token-2')),
    });
    startApp();
    expect(await screen.findByLabelText('Current password')).toBeInTheDocument();
    expect(calls('GET', '/api/notifications/stream')).toHaveLength(0);
    expect(calls('GET', '/api/kds/board')).toHaveLength(0);
  });
});

describe('the screen signs out only by itself or from elsewhere (owner 2026-12-11)', () => {
  it('stream `revoked` → the login page says the login was used on another device', async () => {
    routes();
    startApp();
    await openScreen();
    expect(window.localStorage.getItem(STATION_SCREEN_KEY)).toBe('1');

    act(() => {
      streams[0]!.push('event: revoked\ndata: {}\n\n');
      streams[0]!.close();
    });

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText(STATION_SIGNED_OUT_TITLE)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(STATION_SIGNED_OUT_MESSAGE);
    expect(screen.queryByTestId('station-app')).not.toBeInTheDocument();
  });

  it('a 401 that a refresh cannot fix (session replaced) → the same message, also after a reload', async () => {
    const { fetchMock } = routes({ 'POST /api/kds/tickets/ticket-1/ready': () => apiError(401, 'UNAUTHENTICATED') });
    const view = startApp();
    await openScreen();
    await userEvent.click(screen.getByRole('button', { name: /Tap to start/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));

    expect(await screen.findByText(STATION_SIGNED_OUT_MESSAGE)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/auth/refresh')).toBe(true);

    // A reload of the page (start-up refresh fails): the screen still says why.
    view.unmount();
    routes();
    startApp();
    expect(await screen.findByText(STATION_SIGNED_OUT_MESSAGE)).toBeInTheDocument();
  });

  it('signs out only after a 2-second press on the department name; then a plain login page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = routes();
    startApp();
    await openScreen();
    const name = screen.getByRole('button', { name: /^Pizza\. Hold for 2 seconds/ });

    // A short press (a cook brushing the header) does nothing.
    fireEvent.pointerDown(name);
    await act(() => vi.advanceTimersByTimeAsync(SIGN_OUT_HOLD_MS - 300));
    fireEvent.pointerUp(name);
    await act(() => vi.advanceTimersByTimeAsync(SIGN_OUT_HOLD_MS));
    expect(calls('POST', '/api/auth/logout')).toHaveLength(0);
    expect(screen.getByTestId('station-app')).toBeInTheDocument();

    fireEvent.pointerDown(name);
    expect(screen.getByText('Keep holding to sign out…')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(SIGN_OUT_HOLD_MS));
    await waitFor(() => expect(calls('POST', '/api/auth/logout')).toHaveLength(1));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByText(STATION_SIGNED_OUT_MESSAGE)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(STATION_SCREEN_KEY)).toBeNull();
  });

  it('no timer ever signs the screen out: 24 hours later it is still signed in, no logout sent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = routes();
    startApp();
    await openScreen();
    for (let hour = 0; hour < 24; hour += 1) await act(() => vi.advanceTimersByTimeAsync(60 * 60 * 1000));
    expect(screen.getByTestId('station-app')).toBeInTheDocument();
    expect(calls('POST', '/api/auth/logout')).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
  });
});
