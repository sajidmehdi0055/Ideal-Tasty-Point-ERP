import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearSession, setAccessToken } from '../../../lib/api-client';
import { jsonResponse, renderWithAuth } from '../../../test/auth';
import { PhoneNotificationsPage } from '../push/PhoneNotificationsPage';
import { base64UrlToBytes, closeShownNotifications, defaultDeviceLabel, isIos, pushSupport, rememberedDevice, safeAppPath } from '../push/push-client';
import { DevicesDialog } from '../../users/DevicesDialog';
import { decisionByText } from '../../stock/demands/DemandDetailPage';
import type { UserSummary } from '../../users/types';

const KEY = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

interface Call { url: string; method: string; body: unknown; credentials: RequestCredentials | undefined }

function device(overrides: Record<string, unknown> = {}) {
  return { id: 'sub-1', device_label: 'Android phone, Chrome', endpoint_host: 'fcm.googleapis.com', lock_screen_ack: false, lock_screen_approve: false,
    approval_phone_eligible: false, this_device: true, created_at: '2026-12-10T05:00:00.000Z', last_success_at: null, ...overrides };
}

/** A browser with the Push API: a service-worker registration whose pushManager hands out one subscription. */
function stubBrowser(userAgent = ANDROID, permission: NotificationPermission = 'default') {
  let subscription: { endpoint: string; options: { applicationServerKey: ArrayBuffer }; toJSON: () => unknown; unsubscribe: () => Promise<boolean> } | null = null;
  const pushManager = {
    getSubscription: vi.fn(async () => subscription),
    subscribe: vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      subscription = {
        endpoint: ENDPOINT, options: { applicationServerKey: applicationServerKey.buffer as ArrayBuffer },
        toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }),
        unsubscribe: vi.fn(async () => { subscription = null; return true; }),
      };
      return subscription;
    }),
  };
  const registration = { pushManager };
  vi.stubGlobal('navigator', Object.create(navigator, {
    userAgent: { value: userAgent },
    maxTouchPoints: { value: userAgent === IPHONE ? 5 : 0 },
    serviceWorker: { value: { register: vi.fn(async () => registration), getRegistration: vi.fn(async () => registration), addEventListener: vi.fn(), removeEventListener: vi.fn() } },
  }) as Navigator);
  vi.stubGlobal('PushManager', function PushManager() {});
  const NotificationStub = Object.assign(function NotificationStub() {}, { permission, requestPermission: vi.fn(async () => 'granted' as NotificationPermission) });
  vi.stubGlobal('Notification', NotificationStub);
  return { pushManager, NotificationStub };
}

function stubApi(options: { enabled?: boolean; devices?: unknown[]; subscribed?: unknown; eligible?: boolean } = {}) {
  const calls: Call[] = [];
  let devices = options.devices ?? [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined, credentials: init?.credentials });
    if (url === '/api/notifications/push/config') return jsonResponse({ enabled: options.enabled ?? true, public_key: options.enabled === false ? null : KEY });
    if (url === '/api/notifications/push/subscriptions' && method === 'GET') return jsonResponse(devices);
    if (url === '/api/notifications/push/subscriptions' && method === 'POST') {
      const body = JSON.parse(String(init!.body)) as { lock_screen_ack?: boolean; device_label?: string };
      const row = device({ device_label: body.device_label, lock_screen_ack: body.lock_screen_ack === true, lock_screen_approve: body.lock_screen_ack === true,
        approval_phone_eligible: body.lock_screen_ack === true && options.eligible !== false });
      devices = [row];
      return jsonResponse(row, 201);
    }
    if (url === '/api/auth/session/approval-phone') {
      return jsonResponse({ access_token: 'token-2', expires_in: 900, user: { id: 'user-manager' }, session_class: 'APPROVAL_PHONE' });
    }
    if (url.endsWith('/disable')) { devices = []; return jsonResponse({ disabled: true }); }
    if (url === '/api/notifications/push/test') return jsonResponse({ devices: 1 }, 202);
    return new Response('', { status: 404 });
  }));
  return calls;
}

describe('Phone notifications page (P1b, design 4.4 / 9)', () => {
  beforeEach(() => setAccessToken('token-1'));
  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
    localStorage.clear();
  });

  it('an approver sees the exact screen-lock text, including that the ERP cannot check it; a Manager also sees the approval-phone text', async () => {
    stubBrowser();
    stubApi();
    renderWithAuth(<PhoneNotificationsPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Approve from the lock screen.')).toBeInTheDocument();
    expect(screen.getByText(/Your phone must have a screen lock \(PIN, pattern or fingerprint\)\. This is the Owner’s rule; the ERP cannot check it\./)).toBeInTheDocument();
    expect(screen.getByText(/on some Android phones even the locked phone, may be able to press Approve/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'My phone has a screen lock.' })).not.toBeChecked();
    expect(screen.getByText(/stays logged in for up to 12 hours without use \(at most 7 days\)/)).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
  });

  it('a Store Keeper (no requisition.approve) gets no screen-lock box', async () => {
    stubBrowser();
    stubApi();
    renderWithAuth(<PhoneNotificationsPage />, { role: 'STORE_KEEPER' });
    expect(await screen.findByRole('button', { name: 'Turn on' })).toBeEnabled();
    expect(screen.queryByText('Approve from the lock screen.')).not.toBeInTheDocument();
  });

  it('Turn on with the tick: browser permission after the tap, subscription with the tick, then the approval-phone login', async () => {
    const { pushManager, NotificationStub } = stubBrowser();
    const calls = stubApi();
    renderWithAuth(<PhoneNotificationsPage />, { role: 'MANAGER' });
    await userEvent.click(await screen.findByRole('checkbox', { name: 'My phone has a screen lock.' }));
    expect(NotificationStub.requestPermission).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(await screen.findByText('Approval phone')).toBeInTheDocument();
    expect(NotificationStub.requestPermission).toHaveBeenCalledTimes(1);
    expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(KEY) });
    const subscribe = calls.find(c => c.url === '/api/notifications/push/subscriptions' && c.method === 'POST')!;
    expect(subscribe.body).toEqual({ endpoint: ENDPOINT, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) }, device_label: 'Android phone, Chrome', lock_screen_ack: true });
    const phone = calls.find(c => c.url === '/api/auth/session/approval-phone')!;
    expect(phone.credentials).toBe('same-origin');
    expect(rememberedDevice()).toEqual({ userId: 'user-manager', ack: true, label: 'Android phone, Chrome' });
    expect(screen.getByRole('button', { name: 'Send test' })).toBeInTheDocument();
  });

  it('push off on the server, iPhone outside the Home Screen, and a blocked permission each say so and offer no Turn on', async () => {
    stubBrowser();
    stubApi({ enabled: false });
    const first = renderWithAuth(<PhoneNotificationsPage />, { role: 'OWNER' });
    expect(await screen.findByText('Not set up on the server yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeDisabled();
    first.unmount();

    stubBrowser(IPHONE);
    stubApi();
    const second = renderWithAuth(<PhoneNotificationsPage />, { role: 'OWNER' });
    expect(await screen.findByText('iPhone: add to Home Screen first')).toBeInTheDocument();
    expect(screen.getByText(/On an iPhone the notification has no buttons: a tap opens the app, then one tap on Approve/)).toBeInTheDocument();
    second.unmount();

    stubBrowser(ANDROID, 'denied');
    stubApi();
    renderWithAuth(<PhoneNotificationsPage />, { role: 'OWNER' });
    expect(await screen.findByText('Blocked in browser settings')).toBeInTheDocument();
  });

  it('unticking on an active device asks first, then clears the tick on the server', async () => {
    stubBrowser(ANDROID, 'granted');
    const calls = stubApi({ devices: [device({ lock_screen_ack: true, lock_screen_approve: true })] });
    // The page sees this browser's subscription.
    await (await navigator.serviceWorker.getRegistration('/'))!.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(KEY) });
    localStorage.setItem('itp-erp:push-device', JSON.stringify({ userId: 'user-owner', ack: true, label: 'Android phone, Chrome' }));
    vi.mocked(fetch).mockImplementationOnce(async () => jsonResponse({ enabled: true, public_key: KEY }));
    renderWithAuth(<PhoneNotificationsPage />, { role: 'OWNER' });
    const tick = await screen.findByRole('checkbox', { name: 'My phone has a screen lock.' });
    expect(tick).toBeChecked();
    await userEvent.click(tick);
    const dialog = await screen.findByRole('dialog', { name: 'Remove the screen-lock tick?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove the tick' }));
    await waitFor(() => expect(calls.some(c => c.url === '/api/notifications/push/subscriptions/sub-1/lock-screen-ack')).toBe(true));
    expect(calls.find(c => c.url.endsWith('/lock-screen-ack'))!.body).toEqual({ ack: false });
  });
});

describe('push client helpers', () => {
  it('support, iPhone detection, device names and safe paths', () => {
    const env = { userAgent: ANDROID, maxTouchPoints: 0, standalone: false, hasServiceWorker: true, hasPushManager: true, hasNotification: true };
    expect(pushSupport(env)).toBe('supported');
    expect(pushSupport({ ...env, userAgent: IPHONE, maxTouchPoints: 5 })).toBe('ios-add-to-home-screen');
    expect(pushSupport({ ...env, userAgent: IPHONE, maxTouchPoints: 5, standalone: true })).toBe('supported');
    expect(pushSupport({ ...env, hasPushManager: false })).toBe('unsupported');
    expect(isIos({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 })).toBe(true);
    expect(defaultDeviceLabel(ANDROID)).toBe('Android phone, Chrome');
    expect(defaultDeviceLabel(IPHONE)).toBe('iPhone, Safari');
    expect(safeAppPath('/notifications/1?via=push')).toBe('/notifications/1?via=push');
    for (const bad of ['//evil.test', 'https://evil.test', '/\\evil', 7, null]) expect(safeAppPath(bad)).toBeNull();
    expect(base64UrlToBytes(KEY)).toHaveLength(65);
  });
});

describe('sign-out closes the notifications already shown on this device', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('closes each shown notification; no service worker is a quiet no-op', async () => {
    expect(await closeShownNotifications()).toBe(0);
    const shown = [{ close: vi.fn() }, { close: vi.fn() }];
    vi.stubGlobal('navigator', Object.create(navigator, {
      serviceWorker: { value: { getRegistration: vi.fn(async () => ({ getNotifications: async () => shown })) } },
    }) as Navigator);
    expect(await closeShownNotifications()).toBe(2);
    expect(shown.every(n => n.close.mock.calls.length === 1)).toBe(true);
  });
});

describe('Users → Devices and logins (Owner, design 4.5)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists each login and ends one after confirmation', async () => {
    const sessions = [
      { id: 's-1', session_class: 'APPROVAL_PHONE', device_label: "Bilal's phone", push_on: true, lock_screen_ack: true, user_agent: ANDROID,
        created_at: '2026-12-09T05:00:00.000Z', last_used_at: '2026-12-10T05:00:00.000Z', idle_expires_at: '2026-12-10T17:00:00.000Z', absolute_expires_at: '2026-12-16T05:00:00.000Z' },
      { id: 's-3', session_class: 'STANDARD', device_label: 'Old tablet', push_on: true, lock_screen_ack: false, login_expired: true, user_agent: ANDROID,
        created_at: '2026-12-08T05:00:00.000Z', last_used_at: '2026-12-08T06:00:00.000Z', idle_expires_at: '2026-12-08T06:30:00.000Z', absolute_expires_at: '2026-12-08T17:00:00.000Z' },
      { id: 's-2', session_class: 'STANDARD', device_label: null, push_on: false, lock_screen_ack: false, user_agent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131.0',
        created_at: '2026-12-10T04:00:00.000Z', last_used_at: '2026-12-10T05:00:00.000Z', idle_expires_at: '2026-12-10T05:30:00.000Z', absolute_expires_at: '2026-12-10T16:00:00.000Z' },
    ];
    const calls: string[] = [];
    let list = sessions;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === '/api/users/u-1/sessions') return jsonResponse(list);
      if (url === '/api/users/u-1/sessions/s-1/revoke') { list = sessions.slice(1); return new Response(null, { status: 204 }); }
      return new Response('', { status: 404 });
    }));
    const user = { id: 'u-1', display_name: 'Bilal Khan' } as UserSummary;
    renderWithAuth(<DevicesDialog user={user} onClose={() => {}} />, { role: 'OWNER' });
    expect(await screen.findByText("Bilal's phone")).toBeInTheDocument();
    expect(screen.getByText('Approval phone')).toBeInTheDocument();
    expect(screen.getByText('Windows, Chrome')).toBeInTheDocument();
    expect(screen.getByText('Login expired, still receives alerts')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End session on Old tablet' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: "End session on Bilal's phone" }));
    const confirm = await screen.findByRole('dialog', { name: 'End this session?' });
    expect(confirm).toHaveTextContent('Log this device out now? It also stops its phone notifications.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'End session' }));
    await waitFor(() => expect(screen.queryByText("Bilal's phone")).not.toBeInTheDocument());
    expect(calls).toContain('POST /api/users/u-1/sessions/s-1/revoke');
  });
});

describe('demand detail: where a decision came from (design 4.4 "Audit")', () => {
  it('names the phone for a lock-screen approval', () => {
    expect(decisionByText({ decided_by_name: 'Bilal Khan', decided_via: { channel: 'LOCK_SCREEN', device_label: "Bilal's phone" } }))
      .toBe("by Bilal Khan — from phone notification (Bilal's phone)");
    // The device name is sent only to holders of users.manage.
    expect(decisionByText({ decided_by_name: 'Bilal Khan', decided_via: { channel: 'LOCK_SCREEN', device_label: null } })).toBe('by Bilal Khan — from phone notification');
    expect(decisionByText({ decided_by_name: 'Bilal Khan', decided_via: { channel: 'CENTRE', device_label: null } })).toBe('by Bilal Khan — from notification');
    expect(decisionByText({ decided_by_name: 'Bilal Khan', decided_via: null })).toBe('by Bilal Khan');
    expect(decisionByText({ decided_by_name: null, decided_via: null })).toBeNull();
  });
});
