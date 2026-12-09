import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSession } from './api-client';
import { forgetMaster, getMaster, patchMaster } from './master-data';

/** ADR-0021 D: session cache of master lists, revalidated with the ETag. */
describe('master-data store', () => {
  let calls: { url: string; ifNoneMatch: string | null }[];
  let body: { id: string; name: string }[];
  let etag: string;

  beforeEach(() => {
    forgetMaster();
    calls = [];
    body = [{ id: 'u1', name: 'KG' }];
    etag = 'W/"v1"';
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const sent = headers['If-None-Match'] ?? null;
      calls.push({ url: String(input), ifNoneMatch: sent });
      if (sent === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ETag: etag } });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('revalidates with the stored ETag and serves the held copy on 304', async () => {
    expect(await getMaster('uoms')).toEqual(body);
    const again = await getMaster('uoms');
    expect(again).toEqual([{ id: 'u1', name: 'KG' }]);
    expect(calls).toEqual([
      { url: '/api/inventory/uoms', ifNoneMatch: null },
      { url: '/api/inventory/uoms', ifNoneMatch: 'W/"v1"' },
    ]);
  });

  it('a change elsewhere (new ETag) is read at the next use', async () => {
    await getMaster('brands');
    body = [{ id: 'b1', name: 'Dalda' }, { id: 'b2', name: 'Guard' }];
    etag = 'W/"v2"';
    expect(await getMaster('brands')).toEqual(body);
  });

  it('screens opening together share one request', async () => {
    const [a, b] = await Promise.all([getMaster('locations'), getMaster('locations')]);
    expect(a).toBe(b);
    expect(calls).toHaveLength(1);
  });

  it('a save here patches the held copy and drops its ETag (the server list changed)', async () => {
    await getMaster('suppliers');
    patchMaster('suppliers', { id: 'u2', name: 'Metro' });
    body = [{ id: 'u1', name: 'KG' }, { id: 'u2', name: 'Metro' }];
    etag = 'W/"v2"';
    expect(await getMaster('suppliers')).toEqual(body);
    expect(calls.at(-1)?.ifNoneMatch).toBeNull();
  });

  it('sign-out drops every copy', async () => {
    await getMaster('uoms');
    clearSession();
    await getMaster('uoms');
    expect(calls.at(-1)?.ifNoneMatch).toBeNull();
  });
});
