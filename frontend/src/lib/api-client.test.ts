import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiClient,
  ApiError,
  clearSession,
  getAccessToken,
  REFRESH_LOCK_NAME,
  refreshSession,
  SERVER_UNREACHABLE_MESSAGE,
  setAccessToken,
  setAuthSessionHooks,
  type AuthSessionHooks,
} from './api-client';
import { fakeLoginResult, fakeUser } from '../test/auth';

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the promise to reject with an ApiError');
}

describe('apiClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves with the parsed JSON body on success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 201 })));
    await expect(apiClient.post('/api/x', { a: 1 })).resolves.toEqual({ ok: true });
  });

  it('getWithHeaders returns the parsed body and the response headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('[1]', { status: 200, headers: { 'X-Result-Truncated': 'true' } })),
    );
    const result = await apiClient.getWithHeaders<number[]>('/api/x');
    expect(result.data).toEqual([1]);
    expect(result.headers.get('x-result-truncated')).toBe('true');
  });

  it('throws an ApiError carrying the server status/code/message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'FORBIDDEN', message: 'nope' }), { status: 403 })),
    );
    const error = await captureError(apiClient.post('/api/x', {}));
    expect(error).toMatchObject({ status: 403, code: 'FORBIDDEN', message: 'nope' });
  });

  it('carries Zod validation issues through for field-level mapping', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ error: 'VALIDATION_ERROR', issues: [{ path: ['item_name'], message: 'Required' }] }),
          { status: 400 },
        ),
      ),
    );
    const error = await captureError(apiClient.post('/api/x', {}));
    expect(error.issues).toEqual([{ path: ['item_name'], message: 'Required' }]);
  });

  it('maps an unreachable backend to a NETWORK_ERROR ApiError instead of an unhandled rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const error = await captureError(apiClient.get('/api/x'));
    expect(error.code).toBe('NETWORK_ERROR');
  });

  it('uses the same server-unreachable message when fetch itself fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ status: 0, code: 'NETWORK_ERROR', message: SERVER_UNREACHABLE_MESSAGE });
  });

  it('maps an empty 500 body (Vite dev proxy with the backend down) to NETWORK_ERROR', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 500 })));
    const error = await captureError(apiClient.post('/api/inventory/items', {}));
    expect(error).toMatchObject({ status: 500, code: 'NETWORK_ERROR', message: SERVER_UNREACHABLE_MESSAGE });
    expect(error.message).not.toBe('Something went wrong.');
  });

  it('maps an HTML 502 (gateway / broken proxy) to NETWORK_ERROR instead of throwing a raw SyntaxError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>502 Bad Gateway</html>', { status: 502 })));
    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ status: 502, code: 'NETWORK_ERROR', message: SERVER_UNREACHABLE_MESSAGE });
  });

  it('keeps a JSON 500 error body from the API unchanged', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'INTERNAL_ERROR', message: 'Operation failed' }), { status: 500 }),
      ),
    );
    const error = await captureError(apiClient.post('/api/x', {}));
    expect(error).toMatchObject({ status: 500, code: 'INTERNAL_ERROR', message: 'Operation failed' });
  });

  it('keeps the status text for an empty 4xx body (only 5xx means "server not reachable")', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })));
    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ status: 404, code: 'UNKNOWN_ERROR', message: 'Not found.' });
  });

  it('keeps INVALID_RESPONSE for a non-JSON 4xx body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>404</html>', { status: 404 })));
    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ status: 404, code: 'INVALID_RESPONSE' });
  });

  it('still resolves an empty 2xx body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 200 })));
    await expect(apiClient.get('/api/x')).resolves.toBeUndefined();
  });

  it('still classifies a non-JSON body on a non-5xx status as INVALID_RESPONSE', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>ok</html>', { status: 200 })));
    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ status: 200, code: 'INVALID_RESPONSE' });
  });
});

// ---------------------------------------------------------------------------
// Identity 1A: bearer token, 401 → refresh → retry, PASSWORD_CHANGE_REQUIRED
// ---------------------------------------------------------------------------

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

const unauthenticated = () => json({ error: 'UNAUTHENTICATED', message: 'Not signed in' }, 401);

function headersOf(call: unknown[]): Record<string, string> {
  return ((call[1] as RequestInit | undefined)?.headers ?? {}) as Record<string, string>;
}

function stubHooks(): AuthSessionHooks & { [K in keyof AuthSessionHooks]: ReturnType<typeof vi.fn> } {
  const hooks = { onRefreshed: vi.fn(), onSessionEnded: vi.fn(), onPasswordChangeRequired: vi.fn() };
  setAuthSessionHooks(hooks);
  return hooks;
}

describe('apiClient session handling (Identity 1A)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
    setAuthSessionHooks(null);
  });

  it('sends Authorization: Bearer <token> when signed in, and no Authorization header otherwise', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json([]));
    vi.stubGlobal('fetch', fetchMock);

    await apiClient.get('/api/x');
    expect(headersOf(fetchMock.mock.calls[0]!)).not.toHaveProperty('Authorization');

    setAccessToken('abc');
    await apiClient.get('/api/x');
    expect(headersOf(fetchMock.mock.calls[1]!)).toMatchObject({ Authorization: 'Bearer abc' });
  });

  it('caller headers cannot replace Authorization or Content-Type (any case); other headers such as Idempotency-Key pass', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json({}));
    vi.stubGlobal('fetch', fetchMock);
    setAccessToken('abc');
    await apiClient.post('/api/x', { a: 1 }, {
      headers: {
        Authorization: 'Bearer forged',
        'content-type': 'text/plain',
        AUTHORIZATION: 'Basic x',
        'Idempotency-Key': 'key-1',
      },
    });
    const sent = headersOf(fetchMock.mock.calls[0]!);
    expect(sent).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer abc', 'Idempotency-Key': 'key-1' });

    clearSession();
    await apiClient.post('/api/x', undefined, { headers: { authorization: 'Bearer forged' } });
    expect(headersOf(fetchMock.mock.calls[1]!)).toEqual({});
  });

  it('sends the refresh cookie with /api/auth/* calls (credentials: same-origin) and JSON content type only with a body', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json({}));
    vi.stubGlobal('fetch', fetchMock);

    await apiClient.post('/api/auth/logout');
    await apiClient.post('/api/auth/login', { username: 'a', password: 'b' });
    await apiClient.get('/api/x');

    const [logout, login, other] = fetchMock.mock.calls as [[string, RequestInit], [string, RequestInit], [string, RequestInit]];
    expect(logout[1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(logout[1].body).toBeUndefined();
    expect(headersOf(logout)).not.toHaveProperty('Content-Type');
    expect(login[1]).toMatchObject({ credentials: 'same-origin' });
    expect(headersOf(login)).toMatchObject({ 'Content-Type': 'application/json' });
    expect(other[1]).not.toHaveProperty('credentials');
  });

  it('on 401 UNAUTHENTICATED refreshes once, stores the new token and repeats the call with it', async () => {
    const hooks = stubHooks();
    setAccessToken('old');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(unauthenticated())
      .mockResolvedValueOnce(json(fakeLoginResult(fakeUser('MANAGER'), 'new')))
      .mockResolvedValueOnce(json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiClient.get('/api/x')).resolves.toEqual({ ok: true });

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual(['/api/x', '/api/auth/refresh', '/api/x']);
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(headersOf(fetchMock.mock.calls[2]!)).toMatchObject({ Authorization: 'Bearer new' });
    expect(getAccessToken()).toBe('new');
    expect(hooks.onRefreshed).toHaveBeenCalledWith(fakeLoginResult(fakeUser('MANAGER'), 'new'));
    expect(hooks.onSessionEnded).not.toHaveBeenCalled();
  });

  it('shares one in-flight refresh between two concurrent calls that both get 401', async () => {
    stubHooks();
    setAccessToken('old');
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>(resolve => {
      releaseRefresh = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/refresh') {
        await refreshGate;
        return json(fakeLoginResult(fakeUser(), 'new'));
      }
      const auth = (init?.headers as Record<string, string>).Authorization;
      return auth === 'Bearer new' ? json({ url }) : unauthenticated();
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = apiClient.get('/api/a');
    const second = apiClient.get('/api/b');
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter(call => call[0] === '/api/auth/refresh')).toHaveLength(1));
    releaseRefresh();

    await expect(first).resolves.toEqual({ url: '/api/a' });
    await expect(second).resolves.toEqual({ url: '/api/b' });
    expect(fetchMock.mock.calls.filter(call => call[0] === '/api/auth/refresh')).toHaveLength(1);
  });

  it('when the refresh fails, ends the session (Login screen), clears the token and rejects with the original 401', async () => {
    const hooks = stubHooks();
    setAccessToken('old');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(unauthenticated())
      .mockResolvedValueOnce(json({ error: 'SESSION_EXPIRED', message: 'Session expired' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    const error = await captureError(apiClient.get('/api/x'));

    expect(error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(hooks.onSessionEnded).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2); // no repeat of the original call
  });

  it('repeats the call only once: a second 401 after a successful refresh is returned as is', async () => {
    const hooks = stubHooks();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(unauthenticated())
      .mockResolvedValueOnce(json(fakeLoginResult(fakeUser(), 'new')))
      .mockResolvedValueOnce(unauthenticated());
    vi.stubGlobal('fetch', fetchMock);

    const error = await captureError(apiClient.get('/api/x'));
    expect(error.code).toBe('UNAUTHENTICATED');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(hooks.onSessionEnded).not.toHaveBeenCalled();
  });

  it('keeps the user signed in and reports "server unreachable" when the refresh cannot reach the server', async () => {
    const hooks = stubHooks();
    setAccessToken('old');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(unauthenticated()).mockRejectedValueOnce(new TypeError('fetch failed')),
    );

    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ code: 'NETWORK_ERROR', message: SERVER_UNREACHABLE_MESSAGE });
    expect(hooks.onSessionEnded).not.toHaveBeenCalled();
    expect(getAccessToken()).toBe('old');
  });

  it('does not try to refresh for other 401 codes (e.g. INVALID_CREDENTIALS on login)', async () => {
    const hooks = stubHooks();
    const fetchMock = vi.fn().mockResolvedValue(json({ error: 'INVALID_CREDENTIALS', message: 'x' }, 401));
    vi.stubGlobal('fetch', fetchMock);

    const error = await captureError(apiClient.post('/api/auth/login', { username: 'a', password: 'b' }));
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hooks.onSessionEnded).not.toHaveBeenCalled();
  });

  it('reports 403 PASSWORD_CHANGE_REQUIRED to the AuthProvider and still rejects', async () => {
    const hooks = stubHooks();
    setAccessToken('t');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ error: 'PASSWORD_CHANGE_REQUIRED', message: 'Change your password' }, 403)),
    );

    const error = await captureError(apiClient.get('/api/x'));
    expect(error).toMatchObject({ status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    expect(hooks.onPasswordChangeRequired).toHaveBeenCalledTimes(1);
  });

  it('carries extra error fields such as locked_until (423 ACCOUNT_LOCKED)', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          json({ error: 'ACCOUNT_LOCKED', message: 'Locked', locked_until: '2026-12-09T10:15:00Z' }, 423),
        ),
    );
    const error = await captureError(apiClient.post('/api/auth/login', { username: 'a', password: 'b' }));
    expect(error.details).toMatchObject({ locked_until: '2026-12-09T10:15:00Z' });
  });

  it('a refresh that finishes after sign-out does not sign the user back in', async () => {
    const hooks = stubHooks();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await gate;
        return json(fakeLoginResult(fakeUser(), 'late'));
      }),
    );

    const pending = refreshSession();
    clearSession();
    release();

    await expect(pending).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(getAccessToken()).toBeNull();
    expect(hooks.onRefreshed).not.toHaveBeenCalled();
  });

  it('sends no Content-Type for body-less POSTs (refresh, revoke-sessions): Fastify rejects an empty JSON body', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      url === '/api/auth/refresh' ? json(fakeLoginResult()) : new Response(null, { status: 204 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await refreshSession();
    await apiClient.post('/api/users/u-1/revoke-sessions');

    for (const call of fetchMock.mock.calls) {
      expect((call[1] as RequestInit).body).toBeUndefined();
      expect(headersOf(call)).not.toHaveProperty('Content-Type');
    }
  });

  describe('cross-tab refresh lock (Web Locks API)', () => {
    afterEach(() => {
      Reflect.deleteProperty(navigator, 'locks');
    });

    it('runs the refresh request inside navigator.locks.request("itp-erp-auth-refresh")', async () => {
      let held = false;
      const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => {
        held = true;
        try {
          return await callback();
        } finally {
          held = false;
        }
      });
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      const fetchMock = vi.fn(async () => {
        expect(held).toBe(true); // the cookie is only sent while this tab holds the lock
        return json(fakeLoginResult(fakeUser(), 'locked-token'));
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(refreshSession()).resolves.toMatchObject({ access_token: 'locked-token' });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]![0]).toBe(REFRESH_LOCK_NAME);
      expect(REFRESH_LOCK_NAME).toBe('itp-erp-auth-refresh');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getAccessToken()).toBe('locked-token');
    });

    it('waits for another tab that holds the lock before sending the refresh cookie', async () => {
      // Fake lock manager: one holder at a time, the others queue (like the browser's).
      let queue = Promise.resolve();
      let releaseOtherTab!: () => void;
      const request = vi.fn((_name: string, callback: () => Promise<unknown>) => {
        const run = queue.then(callback);
        queue = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      });
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      // "Another tab" takes the lock first and keeps it until released.
      void navigator.locks.request(
        REFRESH_LOCK_NAME,
        () =>
          new Promise<void>(resolve => {
            releaseOtherTab = resolve;
          }),
      );
      const fetchMock = vi.fn(async () => json(fakeLoginResult(fakeUser(), 'after-other-tab')));
      vi.stubGlobal('fetch', fetchMock);

      const pending = refreshSession();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(fetchMock).not.toHaveBeenCalled();

      releaseOtherTab();
      await expect(pending).resolves.toMatchObject({ access_token: 'after-other-tab' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('a 401 retry in a tab with the lock still refreshes once and repeats the call', async () => {
      const request = vi.fn(async (_name: string, callback: () => Promise<unknown>) => callback());
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      setAccessToken('old');
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(unauthenticated())
          .mockResolvedValueOnce(json(fakeLoginResult(fakeUser(), 'new')))
          .mockResolvedValueOnce(json({ ok: true })),
      );
      await expect(apiClient.get('/api/x')).resolves.toEqual({ ok: true });
      expect(request).toHaveBeenCalledTimes(1);
    });
  });
});
