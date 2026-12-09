import { vi } from 'vitest';

/**
 * Test helper (2A/2B): stubs `fetch` with a small router keyed by
 * "METHOD /path" (query string ignored for matching, passed to the handler).
 * An unexpected request throws, so tests notice calls they did not plan for.
 */
export type RouteHandler = (request: { url: URL; body: unknown; init: RequestInit | undefined }) => Response | Promise<Response>;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function apiError(status: number, error: string, message = `${error} message`, extra: Record<string, unknown> = {}): Response {
  return json({ error, message, ...extra }, status);
}

export function stubApi(routes: Record<string, RouteHandler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    const handler = routes[key];
    if (!handler) throw new Error(`Unexpected request ${key}${url.search}`);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    return handler({ url, body, init });
  });
  vi.stubGlobal('fetch', fetchMock);
  const calls = (method: string, path: string) =>
    fetchMock.mock.calls
      .filter(([input, init]) => {
        const url = new URL(String(input), 'http://localhost');
        return `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url.pathname}` === `${method} ${path}`;
      })
      .map(([input, init]) => ({
        url: new URL(String(input), 'http://localhost'),
        body: typeof (init as RequestInit | undefined)?.body === 'string' ? (JSON.parse(String((init as RequestInit).body)) as unknown) : undefined,
      }));
  return { fetchMock, calls };
}
