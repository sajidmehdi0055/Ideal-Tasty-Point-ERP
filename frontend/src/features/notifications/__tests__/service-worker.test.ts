import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/**
 * The real `public/sw.js` (P1b, design 3.2 / 4.4), run in a fake service-worker
 * global: push → notification, Approve with a token → POST push-actions with
 * no login and the answer shown, every other tap → the app on this origin only.
 */
const SOURCE = readFileSync(resolve(__dirname, '../../../../public/sw.js'), 'utf8');
const ORIGIN = 'https://erp.example.test';
const ID = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';

type Listener = (event: Record<string, unknown>) => void;

function load(options: { fetch?: (url: string, init: RequestInit) => Promise<Response>; windows?: { url: string }[]; subscription?: { endpoint: string } | null } = {}) {
  const listeners = new Map<string, Listener>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const messages: unknown[] = [];
  const waits: Promise<unknown>[] = [];
  const windows = (options.windows ?? []).map(w => ({ ...w, postMessage: (m: unknown) => messages.push(m), focus: vi.fn(async () => {}) }));
  const fetchStub = vi.fn(options.fetch ?? (async () => new Response('{}', { status: 200 })));
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: vi.fn(),
    registration: {
      showNotification: vi.fn(async (title: string, opts: Record<string, unknown>) => { shown.push({ title, options: opts }); }),
      pushManager: { getSubscription: async () => (options.subscription === undefined ? { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' } : options.subscription) },
    },
    clients: { claim: vi.fn(async () => {}), matchAll: vi.fn(async () => windows), openWindow: vi.fn(async (url: string) => { opened.push(url); }) },
  } as Record<string, unknown>;
  runInNewContext(SOURCE, { self, fetch: fetchStub, URL, Response, setTimeout, Promise, JSON, console });
  const fire = async (type: string, event: Record<string, unknown>) => {
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  const api = self.__itpServiceWorker as { safePath: (l: unknown) => string; targetOf: (d: unknown, p: string | null) => string };
  return { fire, shown, opened, messages, fetchStub, api, windows };
}

const notification = (data: Record<string, unknown>) => ({ data, body: 'REQ-000042 Upper Kitchen: 2 items need approval', close: vi.fn() });

describe('service worker (public/sw.js)', () => {
  it('opens only same-origin paths: absolute URLs, protocol-relative, backslashes and junk go to /notifications', () => {
    const { api } = load();
    expect(api.safePath('/stock/demands/7?x=1')).toBe('/stock/demands/7?x=1');
    for (const bad of ['https://evil.test/x', '//evil.test/x', '/\\evil.test', 'javascript:alert(1)', '', null, 42, 'stock']) {
      expect(api.safePath(bad)).toBe('/notifications');
    }
    expect(api.targetOf({ kind: 'ACTION', id: ID, link: '/stock/demands/7' }, 'reject')).toBe(`/notifications/${ID}?via=push&do=reject`);
    expect(api.targetOf({ kind: 'INFO', id: ID, link: '//evil.test' }, null)).toBe('/notifications?via=push');
    expect(api.targetOf({ kind: 'ACTION', id: '../../x', link: '/stock/demands/7' }, null)).toBe('/stock/demands/7?via=push');
  });

  it('push: short text, tag = id (a re-send replaces), Approve / Reject buttons, stays until handled; the token kept only in the notification', async () => {
    const sw = load();
    await sw.fire('push', { data: { json: () => ({ id: ID, kind: 'ACTION', title: 'Approval needed', body: 'REQ-000042 Upper Kitchen: 2 items need approval',
      link: '/stock/demands/7', actions: ['APPROVE', 'REJECT'], action_token: 't'.repeat(43) }) } });
    expect(sw.shown).toHaveLength(1);
    expect(sw.shown[0]!.title).toBe('Approval needed');
    expect(sw.shown[0]!.options).toMatchObject({
      tag: ID, requireInteraction: true, body: 'REQ-000042 Upper Kitchen: 2 items need approval',
      actions: [{ action: 'approve', title: 'Approve' }, { action: 'reject', title: 'Reject' }],
      data: { id: ID, kind: 'ACTION', token: 't'.repeat(43) },
    });
    await sw.fire('push', { data: { json: () => { throw new Error('bad'); } } });
    expect(sw.shown[1]!.title).toBe('Ideal Tasty Point ERP');
    expect(sw.shown[1]!.options.actions).toEqual([]);
  });

  it('Approve with a token: POST push-actions with the device endpoint, no login, no cookie; the notification becomes the answer', async () => {
    const sw = load({ fetch: async () => new Response(JSON.stringify({ outcome: 'APPLIED', message: 'Approved: REQ-000042' }), { status: 200 }) });
    await sw.fire('notificationclick', { action: 'approve', notification: notification({ id: ID, kind: 'ACTION', token: 'tok', link: '/x' }) });
    const [url, init] = sw.fetchStub.mock.calls[0]!;
    expect(url).toBe('/api/notifications/push-actions');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
    expect(JSON.parse(String(init.body))).toEqual({ token: 'tok', endpoint: 'https://fcm.googleapis.com/fcm/send/abc' });
    expect(sw.shown[0]).toMatchObject({ title: 'Approved: REQ-000042', options: { tag: ID, actions: [], data: { token: null, answered: true } } });
    expect(sw.opened).toEqual([]);
  });

  it('refusals, ALREADY_DONE and a network failure are shown honestly; 503 PUSH_ACTION_RETRY is retried once', async () => {
    let sw = load({ fetch: async () => new Response(JSON.stringify({ outcome: 'REFUSED', error: 'SESSION_ENDED', message: 'Log in on this phone to approve' }), { status: 401 }) });
    await sw.fire('notificationclick', { action: 'approve', notification: notification({ id: ID, kind: 'ACTION', token: 'tok' }) });
    expect(sw.shown[0]).toMatchObject({ title: 'Not approved', options: { body: 'Log in on this phone to approve' } });

    sw = load({ fetch: async () => new Response(JSON.stringify({ outcome: 'ALREADY_DONE', message: 'Already handled by Imran Ahmed' }), { status: 200 }) });
    await sw.fire('notificationclick', { action: 'approve', notification: notification({ id: ID, kind: 'ACTION', token: 'tok' }) });
    expect(sw.shown[0]!.title).toBe('Already handled by Imran Ahmed');

    sw = load({ fetch: async () => { throw new TypeError('offline'); } });
    await sw.fire('notificationclick', { action: 'approve', notification: notification({ id: ID, kind: 'ACTION', token: 'tok' }) });
    expect(sw.shown[0]).toMatchObject({ title: 'Not approved', options: { body: 'Could not reach the ERP — tap to open' } });

    vi.useFakeTimers();
    try {
      const answers = [new Response(JSON.stringify({ outcome: 'REFUSED', error: 'PUSH_ACTION_RETRY', message: 'Busy' }), { status: 503 }),
        new Response(JSON.stringify({ outcome: 'APPLIED', message: 'Approved: REQ-000042' }), { status: 200 })];
      sw = load({ fetch: async () => answers.shift()! });
      const done = sw.fire('notificationclick', { action: 'approve', notification: notification({ id: ID, kind: 'ACTION', token: 'tok' }) });
      await vi.advanceTimersByTimeAsync(2000);
      await done;
      expect(sw.fetchStub).toHaveBeenCalledTimes(2);
      expect(sw.shown[0]!.title).toBe('Approved: REQ-000042');
    } finally {
      vi.useRealTimers();
    }
  });

  it('iPhone / no token / Reject / a tap on the text: the app opens at the notification (open-then-tap); an open tab is reused', async () => {
    let sw = load();
    const n = notification({ id: ID, kind: 'ACTION', token: null, link: '/stock/demands/7' });
    await sw.fire('notificationclick', { action: 'approve', notification: n });
    expect(sw.fetchStub).not.toHaveBeenCalled();
    expect(n.close).toHaveBeenCalled();
    expect(sw.opened).toEqual([`${ORIGIN}/notifications/${ID}?via=push&do=approve`]);

    sw = load();
    await sw.fire('notificationclick', { action: 'reject', notification: notification({ id: ID, kind: 'ACTION', token: 'tok' }) });
    expect(sw.fetchStub).not.toHaveBeenCalled();
    expect(sw.opened).toEqual([`${ORIGIN}/notifications/${ID}?via=push&do=reject`]);

    sw = load({ windows: [{ url: 'https://other.test/' }, { url: `${ORIGIN}/items` }] });
    await sw.fire('notificationclick', { action: '', notification: notification({ id: ID, kind: 'INFO', link: '/transfers' }) });
    expect(sw.opened).toEqual([]);
    expect(sw.messages).toEqual([{ type: 'itp-open', path: '/transfers?via=push' }]);
    expect(sw.windows[1]!.focus).toHaveBeenCalled();
  });
});
