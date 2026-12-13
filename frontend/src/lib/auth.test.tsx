import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from './auth';
import { apiClient, clearSession, getAccessToken } from './api-client';
import { PENDING_SEND_KEY, PUR1_FORM_PREFIX } from './pending-send-owner';
import { errorResponse, fakeLoginResult, fakeUser, jsonResponse } from '../test/auth';

type Handler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function stubFetch(handler: Handler) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const current: { api: ReturnType<typeof useAuth> | null } = { api: null };

function Probe() {
  const api = useAuth();
  useEffect(() => {
    current.api = api;
  });
  return (
    <p data-testid="probe">
      {api.status}
      {api.user ? ` · ${api.user.display_name} · ${api.user.role}${api.user.must_change_password ? ' · must change' : ''}` : ''}
    </p>
  );
}

function renderProvider() {
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

const probe = () => screen.getByTestId('probe');

afterEach(() => {
  vi.unstubAllGlobals();
  clearSession();
});

describe('AuthProvider start-up', () => {
  it('is loading while POST /api/auth/refresh runs, then signed in with the returned user and token', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const fetchMock = stubFetch(async url => {
      expect(url).toBe('/api/auth/refresh');
      await gate;
      return jsonResponse(fakeLoginResult(fakeUser('MANAGER'), 'start-token'));
    });
    renderProvider();
    expect(probe()).toHaveTextContent('loading');

    release();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in · Bilal Khan · MANAGER'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(getAccessToken()).toBe('start-token');
  });

  it('is signed out when the refresh fails (no or expired cookie)', async () => {
    stubFetch(() => errorResponse(401, 'SESSION_EXPIRED'));
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-out'));
    expect(getAccessToken()).toBeNull();
  });

  it('is signed out when the server cannot be reached at start-up', async () => {
    stubFetch(() => {
      throw new TypeError('fetch failed');
    });
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-out'));
  });

  it('keeps the access token out of localStorage and sessionStorage', async () => {
    stubFetch(() => jsonResponse(fakeLoginResult(fakeUser(), 'secret-token')));
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));
    const stored = [
      ...Object.keys(window.localStorage).map(key => window.localStorage.getItem(key)),
      ...Object.keys(window.sessionStorage).map(key => window.sessionStorage.getItem(key)),
    ].join('|');
    expect(stored).not.toContain('secret-token');
  });
});

describe('AuthProvider actions', () => {
  it('login stores the token and user; later calls send it', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/auth/refresh') return errorResponse(401, 'SESSION_EXPIRED');
      if (url === '/api/auth/login') {
        expect(JSON.parse(String(init?.body))).toEqual({ username: 'owner', password: 'pass-1234' });
        return jsonResponse(fakeLoginResult(fakeUser(), 'login-token'));
      }
      return jsonResponse([]);
    });
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-out'));

    await act(() => current.api!.login('owner', 'pass-1234'));
    expect(probe()).toHaveTextContent('signed-in · Imran Ahmed · OWNER');

    await apiClient.get('/api/inventory/items');
    const last = fetchMock.mock.calls.at(-1)!;
    expect((last[1]?.headers as Record<string, string>).Authorization).toBe('Bearer login-token');
  });

  it('logout calls POST /api/auth/logout, forgets the token and signs out', async () => {
    const fetchMock = stubFetch(url => {
      if (url === '/api/auth/refresh') return jsonResponse(fakeLoginResult());
      if (url === '/api/auth/logout') return new Response(null, { status: 204 });
      return jsonResponse({});
    });
    // P1b: a phone notification of this user is on the device's screen.
    const shown = [{ close: vi.fn() }];
    vi.stubGlobal('navigator', Object.create(navigator, {
      serviceWorker: { value: { getRegistration: vi.fn(async () => ({ getNotifications: async () => shown })) } },
    }) as Navigator);
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));

    await act(() => current.api!.logout());
    expect(probe()).toHaveTextContent('signed-out');
    expect(getAccessToken()).toBeNull();
    await waitFor(() => expect(shown[0]!.close).toHaveBeenCalledTimes(1));
    const logoutCall = fetchMock.mock.calls.find(call => call[0] === '/api/auth/logout')!;
    expect(logoutCall[1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect((logoutCall[1]?.headers as Record<string, string>).Authorization).toBe('Bearer token-1');
  });

  describe('the POS send kept for a reload belongs to its user (review fix S-MINOR-3)', () => {
    const kept = (userId: string, branchId = 'branch-main') => JSON.stringify({ userId, branchId, key: 'k', kind: 'CREATE', orderId: null, label: 'New order', body: {} });
    afterEach(() => sessionStorage.clear());

    it('logout removes it', async () => {
      stubFetch(url => (url === '/api/auth/refresh' ? jsonResponse(fakeLoginResult(fakeUser('CASHIER'))) : new Response(null, { status: 204 })));
      renderProvider();
      await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));
      sessionStorage.setItem(PENDING_SEND_KEY, kept('user-cashier'));
      await act(() => current.api!.logout());
      expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    });

    it('a different user signing in removes it; the same user (and branch) keeps it', async () => {
      stubFetch(url => {
        if (url === '/api/auth/refresh') return errorResponse(401, 'SESSION_EXPIRED');
        return jsonResponse(fakeLoginResult(url === '/api/auth/login' ? fakeUser('CASHIER') : fakeUser()));
      });
      renderProvider();
      await waitFor(() => expect(probe()).toHaveTextContent('signed-out'));
      sessionStorage.setItem(PENDING_SEND_KEY, kept('user-cashier'));
      await act(() => current.api!.login('cashier', 'pass-1234'));
      expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBe(kept('user-cashier'));

      sessionStorage.setItem(PENDING_SEND_KEY, kept('user-manager'));
      await act(() => current.api!.login('cashier', 'pass-1234'));
      expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();

      sessionStorage.setItem(PENDING_SEND_KEY, kept('user-cashier', 'branch-two'));
      await act(() => current.api!.login('cashier', 'pass-1234'));
      expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    });
  });

  it('logout removes the kept purchase forms (itp.pur1.form.*) and nothing else (PUR-1 21)', async () => {
    stubFetch(url => (url === '/api/auth/refresh' ? jsonResponse(fakeLoginResult(fakeUser('PURCHASER'))) : new Response(null, { status: 204 })));
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));
    sessionStorage.setItem(`${PUR1_FORM_PREFIX}po-1`, '{"v":1}');
    sessionStorage.setItem(`${PUR1_FORM_PREFIX}purchase-2`, '{"v":1}');
    sessionStorage.setItem('other.key', 'kept');
    await act(() => current.api!.logout());
    expect([sessionStorage.getItem(`${PUR1_FORM_PREFIX}po-1`), sessionStorage.getItem(`${PUR1_FORM_PREFIX}purchase-2`)]).toEqual([null, null]);
    expect(sessionStorage.getItem('other.key')).toBe('kept');
    sessionStorage.clear();
  });

  it('a session that ends on its own (idle logout) keeps the purchase forms (PUR-1 13.4)', async () => {
    let refreshes = 0;
    stubFetch(url => {
      if (url === '/api/auth/refresh') {
        refreshes += 1;
        return refreshes === 1 ? jsonResponse(fakeLoginResult(fakeUser('PURCHASER'))) : errorResponse(401, 'SESSION_EXPIRED');
      }
      return errorResponse(401, 'UNAUTHENTICATED');
    });
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));
    sessionStorage.setItem(`${PUR1_FORM_PREFIX}po-1`, '{"v":1}');
    await act(async () => {
      await apiClient.get('/api/purchaser/orders').catch(() => undefined);
    });
    expect(probe()).toHaveTextContent('signed-out');
    expect(sessionStorage.getItem(`${PUR1_FORM_PREFIX}po-1`)).toBe('{"v":1}');
    sessionStorage.clear();
  });

  it('logout still signs out locally when the server cannot be reached', async () => {
    stubFetch(url => {
      if (url === '/api/auth/refresh') return jsonResponse(fakeLoginResult());
      throw new TypeError('fetch failed');
    });
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));
    await act(() => current.api!.logout());
    expect(probe()).toHaveTextContent('signed-out');
  });

  it('changePassword sends current/new password and stores the fresh tokens and user', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/auth/refresh') return jsonResponse(fakeLoginResult(fakeUser('OWNER', { must_change_password: true })));
      if (url === '/api/auth/change-password') {
        expect(JSON.parse(String(init?.body))).toEqual({ current_password: 'temp-pass', new_password: 'my-new-pass' });
        return jsonResponse(fakeLoginResult(fakeUser(), 'fresh-token'));
      }
      return jsonResponse({});
    });
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('must change'));

    await act(() => current.api!.changePassword('temp-pass', 'my-new-pass'));
    expect(probe()).toHaveTextContent('signed-in · Imran Ahmed · OWNER');
    expect(probe()).not.toHaveTextContent('must change');
    expect(getAccessToken()).toBe('fresh-token');
    expect(fetchMock.mock.calls.find(call => call[0] === '/api/auth/change-password')![1]).toMatchObject({
      credentials: 'same-origin',
    });
  });

  it('changePassword answered 423 ACCOUNT_LOCKED signs out locally, forgets the token and sets a notice', async () => {
    stubFetch(url =>
      url === '/api/auth/refresh'
        ? jsonResponse(fakeLoginResult())
        : errorResponse(423, 'ACCOUNT_LOCKED', { locked_until: '2026-12-09T10:15:00.000Z' }),
    );
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));

    await act(async () => {
      await expect(current.api!.changePassword('wrong', 'new-pass-12')).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED' });
    });
    expect(probe()).toHaveTextContent('signed-out');
    expect(getAccessToken()).toBeNull();
    expect(current.api!.notice).toBe(
      'Too many wrong passwords. Your account is locked until 09 Dec 2026, 15:15. Sign in again after that.',
    );
  });

  it('signs out when an API 401 cannot be fixed by a refresh', async () => {
    let refreshes = 0;
    stubFetch(url => {
      if (url === '/api/auth/refresh') {
        refreshes += 1;
        return refreshes === 1 ? jsonResponse(fakeLoginResult()) : errorResponse(401, 'SESSION_EXPIRED');
      }
      return errorResponse(401, 'UNAUTHENTICATED');
    });
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));

    await act(async () => {
      await apiClient.get('/api/inventory/items').catch(() => undefined);
    });
    expect(probe()).toHaveTextContent('signed-out');
  });

  it('marks the user as must-change-password when an API answers 403 PASSWORD_CHANGE_REQUIRED', async () => {
    stubFetch(url =>
      url === '/api/auth/refresh' ? jsonResponse(fakeLoginResult()) : errorResponse(403, 'PASSWORD_CHANGE_REQUIRED'),
    );
    renderProvider();
    await waitFor(() => expect(probe()).toHaveTextContent('signed-in'));

    await act(async () => {
      await apiClient.get('/api/inventory/items').catch(() => undefined);
    });
    expect(probe()).toHaveTextContent('must change');
  });
});
