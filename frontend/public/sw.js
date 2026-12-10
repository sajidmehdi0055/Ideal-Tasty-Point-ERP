/*
 * Ideal Tasty Point ERP service worker (P1b, design 3.2 and 4.4).
 * Hand-written, no build step, no dependency. It does three things:
 *   1. `push`: shows the phone notification (short lock-screen text; tag = notification id,
 *      so a re-send or a newer version replaces it instead of adding a second one).
 *   2. `notificationclick` on "Approve" with an action token (Android / desktop Chrome):
 *      redeems the single-use token at POST /api/notifications/push-actions, with no login
 *      header and no cookie, and replaces the notification with the answer.
 *   3. Every other tap (the notification itself, "Reject", Approve without a token, iPhone,
 *      which shows no buttons): opens the app at the notification, where one more tap decides.
 * A link from a payload is only ever opened on this origin (`^/(?!/)`, no backslash),
 * so a forged or corrupted payload cannot send a tap to another site.
 * It caches nothing: the app needs the server anyway.
 */
'use strict';

const FALLBACK_PATH = '/notifications';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTION_PATH = '/api/notifications/push-actions';
const NETWORK_MESSAGE = 'Could not reach the ERP — tap to open';
const RETRY_DELAY_MS = 2000;

/** The path to open for a link from a payload: same origin, `^/(?!/)`, no backslash; else the notification centre. */
function safePath(link) {
  if (typeof link !== 'string' || !/^\/(?!\/)/.test(link) || link.includes('\\')) return FALLBACK_PATH;
  try {
    const url = new URL(link, self.location.origin);
    if (url.origin !== self.location.origin) return FALLBACK_PATH;
    return url.pathname + url.search + url.hash;
  } catch {
    return FALLBACK_PATH;
  }
}

/** Where a tap goes: an ACTION notification opens its landing page (fresh lines, Approve / Reject); INFO its record. */
function targetOf(data, doParam) {
  const base = data && data.kind === 'ACTION' && typeof data.id === 'string' && UUID.test(data.id)
    ? `/notifications/${data.id}`
    : safePath(data && data.link);
  const url = new URL(base, self.location.origin);
  url.searchParams.set('via', 'push');
  if (doParam) url.searchParams.set('do', doParam);
  return url.pathname + url.search + url.hash;
}

function buttonsOf(data) {
  if (!data || data.kind !== 'ACTION' || !Array.isArray(data.actions)) return [];
  const buttons = [];
  if (data.actions.includes('APPROVE')) buttons.push({ action: 'approve', title: 'Approve' });
  if (data.actions.includes('REJECT')) buttons.push({ action: 'reject', title: 'Reject' });
  return buttons;
}

function show(title, options) {
  return self.registration.showNotification(title, { icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', ...options });
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', event => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Ideal Tasty Point ERP';
  const body = typeof data.body === 'string' ? data.body : '';
  const options = {
    body,
    data: {
      id: typeof data.id === 'string' ? data.id : null,
      kind: data.kind === 'ACTION' ? 'ACTION' : 'INFO',
      link: typeof data.link === 'string' ? data.link : null,
      actions: Array.isArray(data.actions) ? data.actions : [],
      // The single-use lock-screen token (4.4); only in this notification, never stored elsewhere.
      token: typeof data.action_token === 'string' ? data.action_token : null,
    },
    actions: buttonsOf(data),
    requireInteraction: data.kind === 'ACTION',
  };
  if (options.data.id) options.tag = options.data.id;
  event.waitUntil(show(title, options));
});

async function postToken(token, endpoint) {
  const response = await fetch(ACTION_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    body: JSON.stringify({ token, endpoint }),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

/** Approve on the notification (4.4): redeem the token, then replace the notification with the answer. */
async function approveFromNotification(notification) {
  const data = notification.data || {};
  const done = (title, body) => show(title, {
    body, tag: data.id || undefined, requireInteraction: false, actions: [],
    // The answer keeps the way into the app, but never the used token.
    data: { ...data, token: null, answered: true },
  });
  const subscription = await self.registration.pushManager.getSubscription();
  if (!subscription) return done('Not approved', 'This phone has no notifications any more — tap to open');
  let answer;
  try {
    answer = await postToken(data.token, subscription.endpoint);
    // A deadlock twice in a row: the token was not used. Try once more after 2 seconds.
    if (answer.status === 503 && answer.body && answer.body.error === 'PUSH_ACTION_RETRY') {
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
      answer = await postToken(data.token, subscription.endpoint);
    }
  } catch {
    return done('Not approved', NETWORK_MESSAGE);
  }
  const body = answer.body || {};
  const message = typeof body.message === 'string' ? body.message : '';
  if (answer.status === 200 && body.outcome === 'APPLIED') return done(message || 'Approved', notification.body || '');
  if (answer.status === 200 && body.outcome === 'ALREADY_DONE') return done(message || 'Already handled', 'Tap to open');
  if (answer.status >= 500 && !message) return done('Not approved', NETWORK_MESSAGE);
  return done('Not approved', message || 'Not approved — tap to open');
}

async function openApp(path) {
  const url = new URL(path, self.location.origin);
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) {
    if (new URL(client.url).origin !== self.location.origin) continue;
    // An open ERP tab: bring it forward and let the app route there (features/notifications/push/push-client.ts).
    client.postMessage({ type: 'itp-open', path: url.pathname + url.search + url.hash });
    if ('focus' in client) await client.focus();
    return;
  }
  await self.clients.openWindow(url.href);
}

self.addEventListener('notificationclick', event => {
  const notification = event.notification;
  const data = notification.data || {};
  if (event.action === 'approve' && data.token && !data.answered) {
    event.waitUntil(approveFromNotification(notification));
    return;
  }
  notification.close();
  // Reject always opens the app at the reason dialog; Approve without a token opens it at the lines.
  const doParam = event.action === 'reject' ? 'reject' : event.action === 'approve' ? 'approve' : null;
  event.waitUntil(openApp(targetOf(data, doParam)));
});

// For the unit test (frontend/src/features/notifications/__tests__/service-worker.test.ts).
self.__itpServiceWorker = { safePath, targetOf, buttonsOf };
