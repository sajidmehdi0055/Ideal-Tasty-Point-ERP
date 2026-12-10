# Phone notifications API contract (ADR-0020 D-03, slice P1b)

Status: implemented on branch `feat/notifications-p1b`.
Design: [phase-p1-notifications-design.md](phase-p1-notifications-design.md) revision 3 (3.2, 4.4, 4.5, 8.3, 8.3a, 9, 11, 13 P1b). Owner answers NQ-4, NQ-5 and 15.1. Session rules: [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md), "Update 2026-12-09: approval-phone sessions". P1a contract: [notifications-p1a-contract.md](notifications-p1a-contract.md).

**Migrations.** `202612110020_identity_approval_phone_session` and `202612110030_platform_push`. The design's numbers (202612100030 / 0040) would sort before L1's `202612110010`, which is already applied, and node-pg-migrate refuses an out-of-order migration. P1c therefore takes `202612110040` or later. Both Down migrations refuse while their data exists (see "Upgrade and rollback").

**No new dependency.** Web Push is `node:crypto` and the built-in `fetch`: RFC 8291 `aes128gcm` encryption (the Appendix A example is reproduced byte for byte in `tests/unit/push-crypto.test.ts`), RFC 8292 VAPID (ES256 JWT, `aud` = push service origin, `exp` at most 12 h, `sub` = `VAPID_SUBJECT`). Code: `backend/src/notifications/push/` (`encrypt.ts`, `vapid.ts`, `endpoint.ts`, `config.ts`, `rate-limit.ts`, `lock-screen.ts`), `application/push-{sender,service,actions}.ts`, `persistence/pg-push-store.ts`, `persistence/push-device-sql.ts`; frontend `public/sw.js`, `public/manifest.webmanifest`, `src/features/notifications/push/`.

## Settings (`backend/.env`, technical; never commit a key)

| Setting | Default | Meaning |
|---|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | unset = push off | The installation's key pair, from `npm run push:keys`. Both or neither (the API refuses to start with only one). Generated **once** per installation and backed up with the other secrets: a new pair makes every phone turn notifications on again. |
| `VAPID_SUBJECT` | — (required with keys) | `mailto:` or `https:` contact of the restaurant, sent to the push services. |
| `PUSH_ENDPOINT_HOSTS` | `fcm.googleapis.com,*.push.services.mozilla.com,*.notify.windows.com,web.push.apple.com` | Allow-list of push services (exact host, or `*.` = whole-label suffix). |
| `PUSH_ACTION_TOKEN_MINUTES` | 15 (1–60) | Life of a lock-screen Approve token (never past the push TTL or the session's absolute expiry). |
| `PUSH_DELAY_SECONDS` | 3 (0–60) | A push waits this long; an open, visible app that confirms the alert live cancels it. |
| `PUSH_ACTION_RATE_PER_MINUTE` | 20 | Lock-screen actions per IP per minute. |
| `PUSH_ACTION_INVALID_PER_10_MIN` | 10 | Unknown tokens per IP in 10 minutes, then that IP is refused for 10 minutes. |
| `AUTH_APPROVAL_PHONE_IDLE_HOURS` | 12 (1–12) | Approval-phone idle life; may be lower, never higher. |
| `AUTH_APPROVAL_PHONE_MAX_DAYS` | 7 (1–7) | Approval-phone absolute life from login; may be lower, never higher. |

Without the keys the API starts, `GET /api/notifications/push/config` answers `enabled: false`, subscribing answers `503 PUSH_NOT_CONFIGURED`, and everything of P1a works unchanged.

## Endpoints

### Push (any logged-in user, own devices only)

| Method and path | Body | Success |
|---|---|---|
| `GET /api/notifications/push/config` | — | 200 `{ enabled, public_key }` |
| `POST /api/notifications/push/subscriptions` | `{ endpoint, keys: { p256dh, auth }, device_label?, lock_screen_ack? }` (`PushSubscription.toJSON()` plus a name ≤ 80 and the screen-lock tick; the tick is kept only for a user who holds `requisition.approve`) | 201 the device; 200 when this user already has that endpoint (same keys): it moves to the current login (`DEVICE_MOVED` ends an approval phone on the old one). The same endpoint active for **another** user disables that row (`REPLACED`). |
| `GET /api/notifications/push/subscriptions` | — | 200 my active devices |
| `POST /api/notifications/push/subscriptions/:id/lock-screen-ack` | `{ ack }` | 200 the device. `ack: true` needs `requisition.approve` (403 `FORBIDDEN`); `ack: false` ends the approval phone of that login (`ACK_REMOVED`). |
| `POST /api/notifications/push/subscriptions/:id/disable` | `{ reason?: "LOGGED_OUT" }` or none | 200 `{ disabled: true }` (`USER_TURNED_OFF`) |
| `POST /api/notifications/push/test` | — | 202 `{ devices }`; at most once a minute (`429 PUSH_TEST_TOO_SOON`) |
| `POST /api/notifications/push-actions` | `{ token, endpoint }`, **no Authorization header, no cookie** | see "Lock-screen Approve" |

Device object: `{ id, device_label, endpoint_host, lock_screen_ack, lock_screen_approve, approval_phone_eligible, this_device, created_at, last_success_at }`. Never the keys or the full endpoint. `lock_screen_approve` = the Approve button will work on this device's notifications; `approval_phone_eligible` = the app should call `POST /api/auth/session/approval-phone` next.

### Sessions (identity)

| Method and path | Who | Success |
|---|---|---|
| `POST /api/auth/session/approval-phone` | the session itself: Bearer token **and** its refresh cookie | 200 the login answer plus `session_class: "APPROVAL_PHONE"`, with a rotated refresh cookie whose `Max-Age` covers the new life (up to 7 days). Already an approval phone → a plain refresh. |
| `GET /api/users/:id/sessions` | `users.manage` (Owner) | 200 `[{ id, session_class, device_label, push_on, lock_screen_ack, login_expired, user_agent, created_at, last_used_at, idle_expires_at, absolute_expires_at }]`: active logins, plus logins that expired by themselves while their device still receives alerts (`login_expired: true`, so the Owner can End them, which turns the device off); never a token or hash |
| `POST /api/users/:id/sessions/:sessionId/revoke` | `users.manage` (Owner) | 204: that login revoked (`REVOKED_BY_OWNER`), its devices disabled (`SESSIONS_REVOKED`), audit `SESSION_REVOKED`, and `identity_changed` closes its open streams at once (measured within 1 s; the next request answers 401). |

**Known single-branch assumption:** like the rest of user management (list, edit, reset, Sign out everywhere), the session routes are not limited to the Owner's own branch. The ERP runs one branch today; a multi-branch rollout must scope all of user management together.

### Demand lines

Each demand line (detail and every action that returns the demand) gains `decided_via: { channel, device_label } | null`. It is set for a decision made with **Approve on a phone notification** (`LOCK_SCREEN`) and is linked to that exact decision: the `notification_action` row stores the ids of the decisions it wrote (`decision_ids`, same transaction), never a match on person and time. `device_label` is returned only to holders of `users.manage` (Owner); everyone else gets `null` and the screen says "from phone notification". Decisions from normal screens and from the in-app notification buttons have `decided_via: null`.

## Delivery

- One `push_delivery` per active device per notification version, queued in the worker's transaction with `not_before = now + PUSH_DELAY_SECONDS`. A visible app's `POST /api/notifications/delivered` marks still-pending deliveries `SKIPPED`; so does a resolved notification, a newer version, a disabled device or a recipient who lost the permission or, for a Kitchen user, is no longer in that kitchen (the same Kitchen-scope rule as recipient selection, re-checked at send time).
- Sender loop in every API process (with the worker): one due delivery per short transaction (`FOR UPDATE SKIP LOCKED`, 60 s lease), the HTTPS call outside the transaction, the result in a second one. The stored endpoint is checked against the allow-list again before every POST; `redirect: 'error'`; 10 s timeout.
- Answers: 201 → `SENT`; 404 / 410 → `GONE`, device disabled; 413 → `FAILED` (logged); 429 / 5xx / network → retried after 5 s, 30 s, 2 min, 10 min (honouring `Retry-After`), at most 5 attempts within the TTL, then `FAILED`; 10 failures in a row disable the device (`TOO_MANY_FAILURES`).
- Headers: `TTL` 14400 (ACTION) or 3600 (INFO), `Urgency` high / normal, `Topic` = the notification id in 22 base64url characters (a re-send replaces an undelivered older one), `Content-Encoding: aes128gcm`, `Authorization: vapid t=…, k=…`.
- Payload (encrypted): `{ id, seq, kind, title, body, link, actions, action_token? }`. Lock-screen text is short (NQ-4): "Approval needed" / "REQ-000042 Upper Kitchen: 2 items need approval" ("1 item needs approval") — no item names, no quantities.

## Lock-screen Approve (owner NQ-5)

- **Token:** 32 random bytes (43 base64url characters), only inside the encrypted payload; the database keeps its SHA-256 hash. Single-use, bound to the user, the login, the device, the notification version and the exact decision (these lines, APPROVE, the requested quantities). Minted by the sender just before the POST, only when: `requisition.approval_needed`, 1–10 waiting lines, the device has the screen-lock tick, the bound login is active at send time, and the endpoint is not Apple's (iOS shows no buttons).
- **Re-send after a lost lease:** the old unused token is revoked and a new one minted (at most one live token per delivery, partial unique index). The old one answers `409 ACTION_TOKEN_REPLACED`. If a token of that delivery was already APPLIED the re-send is skipped.
- **Redeem** `POST /api/notifications/push-actions`: per-IP limits first (the token is not looked up, so not used up; when the table of 10 000 addresses is full the oldest unblocked ones are dropped, so new addresses are never refused for that reason), then one transaction (`runInSharedTransaction`): lock the token row; a used token replays its first answer; expired → `410 ACTION_TOKEN_EXPIRED`; the login checked like every request (`resolveSessionById`: not revoked, not expired, user active, permissions read fresh, approval-phone rule) → `401 SESSION_ENDED` ("Log in on this phone to approve"; checked **before** the device, so after logout or End session the right phone gets this answer); another device or a disabled one → `403 ACTION_TOKEN_DEVICE_MISMATCH`, audited but **not using the token up** (the right phone can still approve; no guessing risk, because the caller already holds the 256-bit token and the decision is fixed in it, and each such attempt counts toward the per-IP unknown-token limit); resolved → `200 ALREADY_DONE`; newer version → `409 NOTIFICATION_CHANGED`; then `RequisitionService.decide()` with the approver's own context under `SAVEPOINT push_action`. The four "already handled" refusals and a unique violation → `200 ALREADY_DONE` ("Already handled by Imran Ahmed — 1 more item waiting, tap to open"); another refusal → its status (e.g. 403 after a Block); `40001` / `40P01` retried once, then `503 PUSH_ACTION_RETRY` with the token **unused**. Every attempt writes `notification_action` (channel `LOCK_SCREEN`, device, session, user agent); an applied one also `via` in `stock_requisition_audit.after_data`.
- Answer body: `{ outcome: "APPLIED" | "ALREADY_DONE" | "REFUSED", message, requisition_number, error?, resolution?, still_waiting? }`.

## Approval-phone session (owner 15.1)

Granted only to an Owner or Manager with `requisition.approve`, whose login has an active device with the screen-lock tick. Idle 12 h, absolute 7 days from login; refresh rotation, grace and reuse detection unchanged. Falls back to the 30-minute / 12-hour rule in place, in the same transaction, audited `APPROVAL_PHONE_ENDED` with the reason: `SUBSCRIPTION_DISABLED` (turned off, logout, `GONE`, `REPLACED`, too many failures), `ACK_REMOVED`, `DEVICE_MOVED`, `ROLE_CHANGED`, `PERMISSION_CHANGED` (matrix or per-user Block), `NOT_ELIGIBLE_AT_USE` (backstop at refresh / touch / lock-screen action). The database guard caps it (7 days, 12 h idle, Owner / Manager role on entry; the absolute life otherwise only goes down). Logout disables the session's devices (`LOGGED_OUT`); deactivation, reset and "Sign out everywhere" disable all of the user's devices.

## Browser side

- `public/manifest.webmanifest` (standalone, 192 / 512 / maskable icons, Apple touch icon) makes the app installable; "Install app" appears on the Phone notifications page where the browser offers it (`beforeinstallprompt`); on an iPhone the page explains Share → "Add to Home Screen".
- `public/sw.js` (hand-written, no build step, caches nothing): `push` → notification with `tag` = id, `requireInteraction` for ACTION, Approve / Reject buttons. **Approve with a token** posts `{ token, endpoint }` with `credentials: 'omit'` and replaces the notification with the answer ("Approved: REQ-000042", "Not approved" + reason, "Could not reach the ERP — tap to open"; `PUSH_ACTION_RETRY` retried once after 2 s). **Every other tap** (Reject, Approve without a token, the iPhone, a tap on the text) opens the app at `/notifications/<id>?via=push&do=approve|reject`: the landing page reads the demand fresh; Reject opens the reason dialog; Approve shows the lines and one Approve button (sent with `X-Notification-Channel: PUSH`). An open tab is reused (`postMessage`, then focus). Links from a payload are opened only on this origin (`^/(?!/)`, no backslash), otherwise `/notifications`.
- User menu → **Phone notifications** (`/settings/notifications`): state of this device (On / Off / Blocked in browser settings / Not supported / "iPhone: add to Home Screen first" / not set up on the server), device name, **Turn on** (the permission prompt only after this tap), **Send test**, **Turn off**, "My devices". For approvers the 4.4 box: "Approve from the lock screen. … **Your phone must have a screen lock (PIN, pattern or fingerprint). This is the Owner's rule; the ERP cannot check it.** …", tick "My phone has a screen lock." (unticking asks first); Owners and Managers also read the approval-phone text. Signing out (or a session that ended) closes the phone notifications already shown on that device. After every login on a device that this same user turned on, the app sends the subscription again (bound to the new login, with the remembered tick) and asks for the approval phone again.
- Users → **Devices** ("Devices and logins"): each active login with device name, "Approval phone", notifications on / off, the tick, last use and logout times; **End session** asks "Log this device out now? It also stops its phone notifications."

**Served by the local server (ADR-0022).** With `FRONTEND_DIST` the API serves `/sw.js` (`text/javascript`, `no-cache`, `Service-Worker-Allowed: /`), `/manifest.webmanifest` (`application/manifest+json`, `no-cache`) and the icons; the page's Content-Security-Policy adds `worker-src 'self'` and `manifest-src 'self'` and keeps `script-src` at `'self'` plus the inline-script hashes (`connect-src 'self'` covers the push-actions call). Closing the app (SIGTERM or `STOP_FILE`) stops the push delivery loop with the worker. The installer writes the VAPID settings empty: push stays off on the plain-HTTP LAN ([LOCAL-SERVER.md](LOCAL-SERVER.md) section 14).

## Errors (new)

`503 PUSH_NOT_CONFIGURED`, `400 PUSH_ENDPOINT_NOT_ALLOWED`, `404 PUSH_SUBSCRIPTION_NOT_FOUND`, `429 PUSH_TEST_TOO_SOON`, `404 ACTION_TOKEN_INVALID`, `410 ACTION_TOKEN_EXPIRED`, `403 ACTION_TOKEN_DEVICE_MISMATCH`, `401 SESSION_ENDED`, `409 NOTIFICATION_CHANGED`, `409 ACTION_TOKEN_REPLACED`, `429 PUSH_ACTION_RATE_LIMITED` (`Retry-After`), `503 PUSH_ACTION_RETRY`, `403 APPROVAL_PHONE_NOT_ELIGIBLE`, `403 SESSION_MISMATCH`, `404 SESSION_NOT_FOUND`. The `ACTION_TOKEN_*`, `SESSION_ENDED`, `NOTIFICATION_CHANGED` and `PUSH_ACTION_*` codes are answer bodies of the push-actions route, not thrown `AppError`s, so `docs/reference/ERROR-CODES.md` lists only the others.

## Upgrade and rollback

Stop the API, run `npm run migrate` with the migration-owner `DATABASE_URL` (owner approval needed for `erp_local`), re-run `scripts/runtime-grants.sql` (new: `UPDATE (session_class, class_changed_at, absolute_expires_at)` on `user_session`, and the push tables; without them **logout, Sign out everywhere, password reset, deactivation and End session fail**, because they disable the login's devices in the same transaction), add the VAPID settings if phone push is wanted, then start the new API and frontend together. Down: `202612110030` refuses while any device, delivery or token exists or any notification action has a device; `202612110020` refuses while any session is or was an approval phone or an audit row uses `APPROVAL_PHONE_*` / `SESSION_REVOKED`.

## Tested here, and what only real phones can show

Tested on this machine (no HTTPS hosting yet): integration tests against PostgreSQL with a local push-service stub that decrypts every message (allow-list, delivery answers, retries, live-confirm skip, token binding, refusals, concurrency, forced 23505 / 40P01, revoke-and-mint, rate limit, approval-phone grant / lifetimes / fallbacks / guard, Owner End session with the stream closed within 1 s); frontend unit tests (the real `public/sw.js` run in a fake worker scope); and a Playwright run on Chromium at `http://127.0.0.1` with the **real** service worker: install manifest, Turn on with the tick → approval phone, push received with the app closed, Approve on the notification → "Approved" without opening the app, demand shows "from phone notification (Bilal's phone)", Reject → app at the reason dialog, open app → no push, stale push → "Already handled by …", End session → login screen, iPhone notice. Simulated there: the browser's push subscription (headless Chromium has no push service) and the taps (a dispatched `notificationclick`; Chromium allows `clients.openWindow` only after a real tap, so that path ran with the app open in the background and is unit-tested).

**BLOCKED until P3 HTTPS hosting — check on each phone the restaurant uses (Android Chrome, installed and not; iPhone Home Screen app, iOS 16.4+):**
1. Install: "Install app" / Add to Home Screen works and the icon opens the ERP standalone.
2. Turn on: the browser permission prompt appears after the tap; the subscription is accepted (endpoint host on `PUSH_ENDPOINT_HOSTS`: FCM for Android, `web.push.apple.com` for iPhone); Send test arrives within a minute with the app closed and the phone locked.
3. Lock-screen text: only "Approval needed" and "REQ-… <kitchen>: N items need approval" are visible on the lock screen; no item names or quantities.
4. Android: Approve and Reject buttons appear; **record whether Approve works from the locked screen without unlocking, or asks for the PIN first** (varies by phone and lock-screen settings); the notification then shows "Approved: REQ-…"; the demand shows "from phone notification (<device name>)".
5. Android: Reject and a tap on the text open the app (also when it was fully closed) at the reason dialog / the waiting lines.
6. iPhone: no buttons; a tap opens the app (Face ID / passcode as the phone requires) at the lines; one tap on Approve decides.
7. A second alert for the same demand replaces the first (tag / Topic), not a second notification; a phone with the ERP open on screen gets the alert in the app and no push.
8. Approval phone: still logged in after a night unused (under 12 h); logged out after more than 12 h unused, and 7 days after login; Turn off or untick → the 30-minute rule again.
9. Owner End session from Users: the phone shows the login screen at once (open app) or at its next use; its notifications stop.
10. Behind the P3 reverse proxy: Fastify `trustProxy` names the proxy so the per-IP limit sees phone addresses; `AUTH_COOKIE_SECURE=true`.
