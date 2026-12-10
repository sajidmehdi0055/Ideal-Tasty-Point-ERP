import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';

/**
 * The browser side of phone notifications (P1b, design 3.2): the service
 * worker (`public/sw.js`), the Push API and what this device remembers.
 * Everything here is a no-op where the browser lacks the API (jsdom, old
 * browsers), so the rest of the app never depends on it.
 */

export const SERVICE_WORKER_URL = '/sw.js';
const DEVICE_KEY = 'itp-erp:push-device';

/** What this browser can do (the Phone notifications page shows one line for each). */
export type PushSupport =
  | 'supported'
  /** iPhone / iPad in Safari: web push works only from the Home Screen app (iOS 16.4+). */
  | 'ios-add-to-home-screen'
  | 'unsupported';

export interface BrowserEnv {
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
}

export function browserEnv(): BrowserEnv {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;
  return {
    userAgent: nav?.userAgent ?? '',
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    standalone: Boolean(win?.matchMedia?.('(display-mode: standalone)')?.matches || (nav as { standalone?: boolean } | undefined)?.standalone),
    hasServiceWorker: Boolean(nav && 'serviceWorker' in nav),
    hasPushManager: Boolean(win && 'PushManager' in win),
    hasNotification: Boolean(win && 'Notification' in win),
  };
}

export function isIos(env: Pick<BrowserEnv, 'userAgent' | 'maxTouchPoints'>): boolean {
  return /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);
}

export function pushSupport(env: BrowserEnv = browserEnv()): PushSupport {
  if (isIos(env) && !env.standalone) return 'ios-add-to-home-screen';
  return env.hasServiceWorker && env.hasPushManager && env.hasNotification ? 'supported' : 'unsupported';
}

/** A first name for this device ("Android phone, Chrome"); the person can change it. */
export function defaultDeviceLabel(userAgent: string): string {
  const device = /iPhone/.test(userAgent) ? 'iPhone' : /iPad/.test(userAgent) ? 'iPad' : /Android/.test(userAgent)
    ? (/Mobile/.test(userAgent) ? 'Android phone' : 'Android tablet')
    : /Windows/.test(userAgent) ? 'Windows computer' : /Mac OS X|Macintosh/.test(userAgent) ? 'Mac' : 'Computer';
  const browser = /Edg\//.test(userAgent) ? 'Edge' : /Firefox\//.test(userAgent) ? 'Firefox' : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Safari\//.test(userAgent) ? 'Safari' : 'browser';
  return `${device}, ${browser}`;
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Registers `public/sw.js` once at start-up (scope `/`). Errors are logged, never thrown. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!browserEnv().hasServiceWorker) return null;
  try {
    return await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: '/' });
  } catch (error) {
    console.warn('Service worker not registered', error);
    return null;
  }
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!browserEnv().hasServiceWorker) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? (await registerServiceWorker());
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await registration();
  return reg?.pushManager ? reg.pushManager.getSubscription() : null;
}

/**
 * Asks the browser for a push subscription. Must be called from a tap (iOS
 * refuses otherwise; Chrome shows its permission prompt here). A different
 * server key (a new VAPID pair) needs a fresh subscription.
 */
export async function createSubscription(publicKey: string): Promise<PushSubscription> {
  const reg = await registration();
  if (!reg?.pushManager) throw new Error('This browser cannot receive notifications.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new PermissionDeniedError(permission);
  const key = base64UrlToBytes(publicKey);
  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    const current = existing.options.applicationServerKey;
    const same = current && new Uint8Array(current).every((byte, i) => byte === key[i]) && new Uint8Array(current).length === key.length;
    if (same) return existing;
    await existing.unsubscribe();
  }
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

export class PermissionDeniedError extends Error {
  constructor(public readonly permission: NotificationPermission) {
    super(permission === 'denied' ? 'Notifications are blocked in this browser.' : 'Notifications were not allowed.');
  }
}

export function subscriptionInput(subscription: PushSubscription): { endpoint: string; keys: { p256dh: string; auth: string } } {
  const json = subscription.toJSON();
  return { endpoint: json.endpoint ?? subscription.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } };
}

/**
 * Sign-out on this device (logout, or the session ended): phone notifications already on screen are closed, so the
 * next person at a shared device does not read the previous user's alerts or find their Approve buttons. Best effort.
 */
export async function closeShownNotifications(): Promise<number> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return 0;
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg || typeof reg.getNotifications !== 'function') return 0;
    const shown = await reg.getNotifications();
    shown.forEach(notification => notification.close());
    return shown.length;
  } catch {
    return 0;
  }
}

/** What this device remembers about its opt-in, per user (a shared tablet is re-sent only for the same person). */
export interface RememberedDevice {
  userId: string;
  ack: boolean;
  label: string | null;
}

export function rememberedDevice(): RememberedDevice | null {
  const raw = typeof localStorage !== 'undefined' ? safeStorageGet(localStorage, DEVICE_KEY) : null;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RememberedDevice>;
    return typeof value.userId === 'string' ? { userId: value.userId, ack: value.ack === true, label: typeof value.label === 'string' ? value.label : null } : null;
  } catch {
    return null;
  }
}

export function rememberDevice(device: RememberedDevice | null): void {
  if (typeof localStorage === 'undefined') return;
  if (device) safeStorageSet(localStorage, DEVICE_KEY, JSON.stringify(device));
  else {
    try {
      localStorage.removeItem(DEVICE_KEY);
    } catch {
      // Best-effort only.
    }
  }
}

/** A path from the service worker (`itp-open`): same origin only (`^/(?!/)`, no backslash). */
export function safeAppPath(path: unknown): string | null {
  return typeof path === 'string' && /^\/(?!\/)/.test(path) && !path.includes('\\') ? path : null;
}

// ---------------------------------------------------------------------------
// Install prompt (Chrome / Edge / Android): `beforeinstallprompt` is kept so
// the Phone notifications page can offer "Install app" from a tap.
// ---------------------------------------------------------------------------

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installPrompt: InstallPromptEvent | null = null;
const installListeners = new Set<() => void>();

export function installAvailable(): boolean {
  return installPrompt !== null;
}

export function onInstallAvailabilityChange(listener: () => void): () => void {
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = installPrompt;
  if (!event) return 'unavailable';
  installPrompt = null;
  installListeners.forEach(listener => listener());
  await event.prompt();
  return (await event.userChoice).outcome;
}

/** Called once from main.tsx: registers the service worker and keeps the install prompt. */
export function installPwaSupport(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event as InstallPromptEvent;
    installListeners.forEach(listener => listener());
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    installListeners.forEach(listener => listener());
  });
  void registerServiceWorker();
}
