# Phase P1 — Notifications design

Date: 2026-12-09. Author: Architect / Database (design only, no code). Branch: `feat/notifications-design`.
Status: **DRAFT design for the Master**, revision 3. Revision 2 worked in the owner's answers to NQ-1 … NQ-7 (section 15), the biggest being NQ-5, approving straight from the lock-screen notification (4.4). Revision 3 fixes the findings of the independent security design review of c8f4ffa (PASS WITH NOTES): the approval-phone session of 15.1 is designed (new 4.5, proposed ADR-0014 update in section 16); escalation timers lock in the same order as resolve (5.3); resolve events are ordered by a per-record sequence (2.6); the lock-screen approval runs under a SAVEPOINT (4.4 step 7); a re-sent push gets a fresh token (4.4); S2 error codes and the Q-047 hook follow the merged code (4.2, 6.2); `link` cannot leave the ERP (2.2, 3.2); the push-actions route is rate-limited and the endpoint allow-list refuses ports and user names (3.2, 4.4). Nothing here is built or migrated.

Contents: 1 Scope and sources · 2 Event model · 3 Delivery · 4 Actions from a notification (4.4 lock-screen approval, 4.5 approval-phone session) · 5 Escalation · 6 First events and producer hooks · 7 Offline constraints for P4 · 8 API contract · 9 Screens · 10 Permission codes · 11 Migration plan · 12 Risks · 13 Slice plan and acceptance criteria · 14 Owner questions · 15 Owner answers · 16 Proposed ADR-0014 update

## 1. Scope and sources

**Binding owner decisions** ([ADR-0020](../decisions/ADR-0020-plan-v2-platform-modules-purchaser-app.md)):
- D-03: in-app live notifications (under a second) with **Approve / Reject** buttons; **phone push** when the app is closed; inside the restaurant notifications keep working over WiFi through the local server when the internet is down.
- D-02 + Q-040: local restaurant server + hosted server, two-way sync, every record has one home.
- Q-041: phone apps are installable web apps first. Q-042: P1 comes right after kitchen demand (ADR-0019 S2).
- The owner's words: "kisi cheez ki approval leni hai to fauran wo authorize person ke paas uska notification jayega … fastest tareeqe se".

**PROPOSED in ADR-0020, now answered by the owner** (section 15, 2026-12-09): the six first events are confirmed (NQ-1). Every authorised person is told at once (NQ-2). Escalation is built but starts switched off (NQ-3). The lock screen shows short text (NQ-4). Approvers can **approve directly from the lock screen** (NQ-5, 4.4). WhatsApp / SMS comes later (NQ-6). The 30-minute logout stays (NQ-7).

**Checked against:** ADR-0014 (access token: HS256 JWT, 15 minutes, `Authorization: Bearer`, session and user re-read from the database on every request; refresh cookie `itp_refresh` on `Path=/api/auth` with `Max-Age` = the session's remaining absolute life; rotation on every refresh with reuse detection), ADR-0015 (effective permissions = role ∪ Allow − Block, `requires`, Owner has everything), ADR-0018 (minus stock, `stock.negative.view`, balances hidden without `stock.view`), ADR-0019 with its Q-046 and Q-047 updates and [phase4-kitchen-demand-count-design.md](phase4-kitchen-demand-count-design.md) revision 2 (demand approvals, lock order 1.6, Kitchen scoping that fails closed, blind count 5.6), ADR-0021 (speed first; D-02: this SSE channel will also carry data-change events, see 3.1), [stock-count-contract.md](stock-count-contract.md), and the code on main d61ad34: kitchen demand S2 (migration `202612090050_inventory_kitchen_demand.sql`, view `stock_requisition_line_progress`, `pg-requisition-repository.ts`, `pg-stock-transfer-repository.ts` cancel with Q-047), stock count S3 (migration `202612090040_inventory_stock_count.sql`, `pg-stock-count-repository.ts`), `identity/*` (`auth-service.ts` refresh / `resolveAccess`, `api/cookies.ts`, migration `202612090002` `user_session` and its guard), `inventory/persistence/transaction.ts` (`withTransaction` joins a `runInSharedTransaction` without a savepoint of its own).

**Not in P1:** WhatsApp / SMS (only the adapter seam), notifications for POS / delivery events (they come with those modules), per-user mute settings, email.

Words used below:
- **event**: a business fact written once to the outbox by the module where it happened (e.g. "demand REQ-000042 has lines waiting for approval").
- **notification**: one row per recipient per event, the thing a person sees, reads and acts on.
- **actionable** event: one that asks someone to do something (approve, send, review). It is **resolved** when the business record no longer needs that action, whoever did it.
- **home node**: the server (local or hosted) that owns a record (ADR-0020 D-02). Until P4 there is one node.

---

## 2. Event model

### 2.1 Flow

```
business transaction (e.g. create demand)              notification worker (in every API process)
  ├─ normal inventory writes                             ├─ claims due outbox_event rows (SKIP LOCKED)
  ├─ INSERT outbox_event  ── same transaction ──┐        ├─ resolves recipients from permissions NOW
  └─ pg_notify('outbox')  (delivered at COMMIT) └──────► ├─ INSERT / UPDATE notification per recipient
                                                         ├─ queues push_delivery rows (P1b)
                                                         └─ pg_notify('notification_user', user_id)
                                                                      │
open apps ◄── SSE stream (GET /api/notifications/stream) ◄────────────┘   closed apps ◄── Web Push (P1b)
```

The business change and its event commit or roll back together (transactional outbox). Nothing about recipients, texts or delivery is decided inside the business transaction, so a slow push service can never slow down or fail a stock operation.

### 2.2 Tables (migration P1a)

All follow the project rules (phase4 design 1.1): server time `clock_timestamp()`, `uuid` ids generated by the API, no `DELETE` / `TRUNCATE` (trigger `platform_reject_history_mutation()`, same body as the inventory one), fixed columns guarded by a `BEFORE UPDATE` trigger, the runtime role gets only the column grants listed in 11.2.

```sql
-- Per-record order of events (2.6). Drawn by the writer while the record's own lock is held (6.2).
CREATE SEQUENCE outbox_entity_seq AS bigint START WITH 1 NO CYCLE;

-- The outbox. One row per business event, written in the business transaction.
CREATE TABLE outbox_event (
  id uuid PRIMARY KEY,
  event_type text NOT NULL CHECK (event_type ~ '^[a-z_]+\.[a-z_]+$'),     -- e.g. 'requisition.approval_needed'
  home_node text NOT NULL CHECK (length(home_node) BETWEEN 1 AND 40),       -- NODE_ID setting; 'main' until P4
  branch_id text NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('REQUISITION','TRANSFER','COUNT','STOCK_POSITION')),
  entity_id uuid NOT NULL,                     -- STOCK_POSITION: the item id; the location is in location_id
  location_id uuid REFERENCES stock_location(id) ON DELETE RESTRICT,       -- used for Kitchen / location scoping
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object' AND octet_length(facts::text) <= 4096),
  dedupe_key text NOT NULL UNIQUE CHECK (length(dedupe_key) <= 200),
  actor_id text,                               -- who caused it (excluded from recipients, 2.4)
  entity_seq bigint NOT NULL,                  -- nextval('outbox_entity_seq') under the record's lock (2.6)
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- processing state (worker only)
  processed_at timestamptz,
  resolved_at timestamptz,                     -- actionable events: when the action was no longer needed
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 200)   -- an error CODE, never data
);
CREATE INDEX outbox_event_due_idx ON outbox_event (next_attempt_at) WHERE processed_at IS NULL;
CREATE INDEX outbox_event_entity_idx ON outbox_event (entity_type, entity_id, event_type, entity_seq) WHERE resolved_at IS NULL;

-- Per-user change counter: gives each user's notification changes a gap-free, commit-ordered number.
CREATE TABLE notification_user_cursor (
  user_id uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE RESTRICT,
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);

-- One row per recipient per event (collapsed, see 2.5).
CREATE TABLE notification (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES outbox_event(id) ON DELETE RESTRICT,   -- the latest event folded into it
  recipient_user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  home_node text NOT NULL,
  branch_id text NOT NULL,
  event_type text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  location_id uuid,
  entity_seq bigint NOT NULL,                  -- entity_seq of the event folded in last (2.5, 2.6)
  required_permission text NOT NULL,           -- re-checked on every read and every delivery (2.4)
  kind text NOT NULL CHECK (kind IN ('ACTION','INFO')),
  actions text[] NOT NULL DEFAULT '{}' CHECK (actions <@ ARRAY['APPROVE','REJECT']::text[]),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (length(body) <= 400),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 2048),      -- ids and display params, rule 2.3
  link text NOT NULL CHECK (link ~ '^/(?!/)[A-Za-z0-9/_?=&.-]*$'),       -- in-app path only (2.2 rule on links)
  occurrences integer NOT NULL DEFAULT 1 CHECK (occurrences > 0),
  escalation_step integer NOT NULL DEFAULT 0 CHECK (escalation_step >= 0),
  change_seq bigint NOT NULL,                  -- from notification_user_cursor; bumped on every change
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  live_delivered_at timestamptz,               -- a visible open app confirmed it (3.2 push suppression)
  acted_at timestamptz,
  resolved_at timestamptz,
  resolution jsonb CHECK (resolution IS NULL OR octet_length(resolution::text) <= 512),
                                               -- {"outcome":"APPROVED","by_name":"Ali","at":"…"} (4.3)
  UNIQUE (recipient_user_id, change_seq),
  CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);
CREATE UNIQUE INDEX notification_one_open_action
  ON notification (recipient_user_id, event_type, entity_id) WHERE kind = 'ACTION' AND resolved_at IS NULL;
CREATE INDEX notification_inbox_idx  ON notification (recipient_user_id, created_at DESC);
CREATE INDEX notification_unread_idx ON notification (recipient_user_id) WHERE read_at IS NULL;
CREATE INDEX notification_entity_open_idx ON notification (entity_type, entity_id) WHERE resolved_at IS NULL;

-- Append-only audit of actions taken FROM a notification (section 4).
CREATE TABLE notification_action (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notification(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER','MANAGER','STORE_KEEPER','KITCHEN')),
  action text NOT NULL CHECK (action IN ('APPROVE','REJECT')),
  channel text NOT NULL CHECK (channel IN ('LIVE','CENTRE','PUSH','LOCK_SCREEN')),  -- PUSH = opened from a push, then tapped; LOCK_SCREEN = 4.4
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('APPLIED','ALREADY_DONE','REFUSED')),
  http_status integer NOT NULL,
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 60),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
  -- P1b adds: subscription_id, session_id, device_label, user_agent (the device of a LOCK_SCREEN / PUSH action, 4.4)
);
CREATE INDEX notification_action_notification_idx ON notification_action (notification_id);
```

Database backstops:
1. `outbox_event` update: only `processed_at`, `resolved_at`, `attempts`, `next_attempt_at`, `lease_until`, `last_error` may change (`entity_seq` is fixed); `processed_at` and `resolved_at` are set once (never back to NULL, never changed).
2. `notification` update: only `event_id`, `entity_seq`, `title`, `body`, `payload`, `occurrences`, `escalation_step`, `change_seq`, `updated_at`, `read_at`, `live_delivered_at`, `acted_at`, `resolved_at`, `resolution` may change. `change_seq` must grow; `entity_seq` must not go down. `read_at`, `acted_at`, `resolved_at` are set once. A resolved notification is frozen except `read_at`.
3. `notification_action`: `BEFORE UPDATE / DELETE / TRUNCATE` reject, even for the schema owner (same as the inventory audit tables). The runtime role has INSERT only.
4. `notification_user_cursor`: `last_seq` only grows.

**Links stay inside the ERP.** `link` is a path on the ERP's own origin: it starts with exactly one `/` (`^/(?!/)`, so `//evil.example` is refused; PostgreSQL regular expressions support the `(?!…)` lookahead) and uses only the characters in the class above (no `\`, `:`, `@`, `%` or spaces). The same regular expression is the zod rule in `notifications/domain/templates.ts`, so a bad link fails the worker's transaction before it reaches the table (the event is retried and then reported as stuck, 5.3). Links are built only by the templates from ids, never copied from user input. The service worker checks again before it opens anything (3.2), because the push payload is the one place a link leaves the server.

**Module placement.** `outbox_event` and its writer are platform code (`backend/src/platform/outbox/`), not Notifications code, because P4 sync may later read the same outbox. Each producing module defines its own event types and fact schemas (`backend/src/inventory/domain/events.ts`, zod). The Notifications module (`backend/src/notifications/{api,application,domain,persistence}`) consumes events. It never reads inventory tables: everything it shows comes from `facts` (2.3), and resolution comes from resolve events (2.6). It reads identity only through one new identity repository method (2.4).

### 2.3 What may be in an event or a notification (privacy rule)

`facts`, `title`, `body`, `payload` and `resolution` are copied to phones and lock screens and stay in the database after permissions change. So they hold **only what every eligible recipient may always see**, checked by a zod schema per event type (unknown keys refused) and a unit test per type that lists the allowed keys:

| Allowed | Never |
|---|---|
| Ids, document numbers (`REQ-…`, `TRF-…`, `CNT-…`), item code and name, location name, unit | Stock balances, book quantities, `balance_after`, anything from `stock_movement` sums (ADR-0018 update, blind count 5.6) |
| Quantities that are **part of the document** the recipient acts on: requested quantity on a demand line, sent / received quantity on a transfer | Count quantities and count differences (`count.submitted` carries line count and round only) |
| Names of people (who created, who approved) and times | Prices, costs, supplier rates (Purchaser app rules, ADR-0020 D-05) |
| Counts of lines ("3 items waiting") | Passwords, tokens, push keys, reasons typed by users (free text may contain anything; the screen shows them after opening the record) |

Anything beyond that is fetched **when the notification is opened**, through the normal API with the normal permission checks. A notification is a pointer plus a summary, never a second copy of the record.

### 2.4 Recipients, resolved at send time

The worker resolves recipients when it processes the event, from the permissions in force **at that moment** (not when the event was written, not when the notification is read):

1. Candidate users: `app_user.active` in the event's `branch_id`.
2. Effective permissions computed exactly like login (ADR-0015: role ∪ Allow − Block, `requires`, Owner = all), by a new identity repository method `listUsersWithPermission(branchId, code): {userId, role, kitchenLocationId}[]` that reuses `effectivePermissions()` from `identity/domain/permissions.ts`, so there is one rule.
3. Keep users holding the event type's `required_permission` (table in 6.1).
4. **Location scope** (phase4 design 1.3): a Kitchen user is kept only when the event's `location_id` is in their kitchen set, tested in the same query with the S2 SQL function `inventory_kitchen_of(location_id) = app_user.kitchen_location_id` (the same rule as the `allowedLocationIds` helper in `inventory/persistence/kitchen-scope.ts`, so there is still one definition of a kitchen set); a Kitchen user without a link, or an event without a location, never matches (fails closed). Other roles are not location-limited, as today. Events of a kitchen's demand use the demand's kitchen as `location_id`.
5. Drop the actor (`actor_id`): nobody is notified of their own action.
6. If an Owner has set escalation tiers for this event type (section 5; off by default, NQ-3), keep only the first-tier roles; otherwise everybody left gets it at once (the owner's words: "fauran … authorize person"; confirmed NQ-2).

If nobody is left, the event is processed with no notification and the worker logs `NO_RECIPIENTS` (event type and id only), so a mis-set permission matrix is visible in the logs.

**Permissions change later.** Every read, every SSE delivery and every push (re)send re-checks that the recipient still holds `required_permission` (and scope). If not, the notification is not shown or sent (it stays in the table, hidden). A user who gains a permission later does not receive old notifications; the record itself is in the normal lists.

### 2.5 Dedupe and collapse

- **Event level:** `outbox_event.dedupe_key` is UNIQUE and built from the business fact that caused it, e.g. `requisition.approval_needed:<requisition_id>:create`, `stock.went_negative:<item>:<location>:<ledger_seq>`. The writer uses `INSERT … ON CONFLICT (dedupe_key) DO NOTHING`, so a repeated producer call (or, in P4, a replayed sync batch) cannot create a second event. A rolled-back business transaction removes its event with it.
- **Recipient level:** the same record can raise the same need twice (e.g. more lines become waiting, OQ-2), which would give a person two open alerts for one demand. The partial unique index `notification_one_open_action` allows **one open actionable notification per recipient, event type and record**. For a second event of the same kind on the same record, the worker first compares `entity_seq`: an event whose `entity_seq` is lower than the open notification's (two need events processed out of order) changes nothing, because the newer one already shows the current state. Otherwise it:
  - if the open row is still **unread**: updates it in place (new `event_id` and `entity_seq`, new text, `occurrences + 1`, new `change_seq`) and queues a new push;
  - if it was **already read**: resolves it with outcome `SUPERSEDED` and inserts a fresh unread row (the index allows it because the old one is resolved). This keeps `read_at` set-once and still alerts the person again.

  INFO notifications are not collapsed; their dedupe is at event level only.
- **Device level:** the SSE event id and the push `tag` / `Topic` are the notification id + `change_seq`, so a device that receives the same version twice (live and push, or a push retried after a lost lease) shows it once (3.2).

### 2.6 Resolution (stale notifications)

Each actionable event type has a matching **resolve** event, written by the producer in the same transaction as the change that ends the need (6.2), e.g. `requisition.approval_resolved` when no line needs approval any more (decided, closed, no longer needing approval, or the demand cancelled). A need can come back after it was resolved (a line becomes WAITING again: OQ-2 setting switched on, or a Q-047 transfer cancel reopens a closed waiting line, 6.2). The worker may process events out of order (retries, several processes), so "resolve everything open on this record" could close a newer need. Events of one record are therefore **ordered**:

- **The order number.** `appendOutboxEvent` sets `entity_seq = nextval('outbox_entity_seq')`. Every producer calls it while it holds the record's own lock until commit: the demand header `FOR UPDATE` for `requisition.*`, the transfer header for `transfer.*`, the count header for `count.*` (lock order 1.6 of the phase4 design; a newly inserted transfer is invisible to others until commit, which is as good as a lock). Two events of one record are therefore numbered in the order their transactions committed, whichever process handles them later. The sequence is global; only the order within one record matters.
- **What a resolve event resolves.** Only need events and notifications of its record and paired type whose `entity_seq` is **lower** than its own. It ignores a higher one: that need arose after the resolve and is still current.

The worker then, in one transaction:
- locks, `FOR UPDATE` and in `entity_seq` order, the open need events of that record and paired type with `entity_seq` < the resolve event's, and sets their `resolved_at` (a need event not yet processed is then skipped when its turn comes: it creates nothing);
- sets `resolved_at` and `resolution` (`outcome`, `by_name`, `at` from the resolve event's facts) on every open notification of that record and type with `entity_seq` < the resolve event's, bumping each `change_seq`;
- cancels the pending escalation timers of the need events it resolved (section 5; same lock order as the timer transaction, 5.3);
- `pg_notify` for each affected user, so open apps update at once (4.3).

### 2.7 Retention

Nothing is deleted in P1. Notifications are not stock or accounting history, but `notification_action` is an audit table and references them, and the volume is small (estimate: a few hundred notifications a day for one restaurant, about 100 000 rows a year, a few tens of MB). Lists read only recent rows through `notification_inbox_idx` (the centre shows 30 days by default and pages further back on request). Processed outbox rows are kept for the same reason. If archiving is ever needed, it is a separate change with the owner's approval (AGENTS.md guardrail 7). Push subscriptions are disabled, never deleted (3.2).

---

## 3. Delivery

### 3.1 Live channel to open apps: Server-Sent Events (SSE)

**Choice: SSE over a `fetch()` stream, not WebSocket.**

| Point | SSE | WebSocket |
|---|---|---|
| Direction needed | Server → app only. Actions (Approve / Reject, mark read) go through the normal REST API with its permission checks, which section 4 requires anyway. | Two-way, which we do not need, and a second way to send commands would need its own permission layer. |
| Dependency | None. Fastify 5 can stream a response (`reply.hijack()` and write to `reply.raw`); the browser reads it with `fetch()` and `ReadableStream`. | Fastify has no built-in WebSocket server; it needs `@fastify/websocket` / `ws`, a **new dependency** (owner approval, guardrail 6). |
| Auth with the existing token | `fetch()` sends `Authorization: Bearer <access token>` exactly like every other call (frontend `api-client.ts` keeps the token in memory). No token in the URL, so none in logs. | The browser WebSocket API cannot set headers; the token would go in the URL or a first message. |
| Proxies, local server, hosting | Plain HTTP response; works through nginx / Caddy / a cloud load balancer with buffering off and a heartbeat. Same code on the local server (P4). | Needs `Upgrade` support at every hop. |
| Reconnect and catch-up | Built into the format: every message has an `id`; the client resends the last one (`Last-Event-ID`). | Must be built by hand. |
| Limits | Under HTTP/1.1 a browser allows 6 connections per origin; one stream per tab is fine for staff devices. HTTP/2 at the hosting proxy (P3) removes the limit. | — |

The browser `EventSource` object is **not** used, because it cannot send the `Authorization` header; the frontend reads the stream with `fetch()` (about 60 lines, no library).

**Endpoint.** `GET /api/notifications/stream` (no permission code; any logged-in user, through the normal `AuthContextProvider`, so `PASSWORD_CHANGE_REQUIRED` and deactivated users are refused like everywhere else).

- Response headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, `Connection: keep-alive`.
- Messages:

  | Event | Data | When |
  |---|---|---|
  | `hello` | `{ node, last_seq, unread_count, action_count }` | first message of every connection |
  | `notification` (with `id: v1:<node>:<change_seq>`) | the `Notification` object of section 8 | a notification was created or changed (new, updated, read on another device, resolved) |
  | `reset` | `{}` | the catch-up gap is too large (more than 200 changes) or the `Last-Event-ID` belongs to another node (P4); the client reloads the list with `GET /api/notifications` |
  | `reauth` | `{}` | the access token used to open the stream expires; the server closes the stream after sending it |
  | `revoked` | `{}` | the session or user is no longer active; the client goes to the login screen |
  | comment `: ping` | — | every 25 seconds, so proxies and phones keep the connection open |

- **Catch-up:** the client sends `Last-Event-ID: v1:<node>:<seq>` (header) when it reconnects. The server sends, in order, every notification of this user with `change_seq > seq` (latest state of each row), then switches to live. Because a user's `change_seq` is drawn from `notification_user_cursor` under a row lock held until commit, numbers commit in order and a reconnect can never skip a change (the same reasoning as the ledger sequence in the count design 1.5).
- **Fan-out across API processes:** each API process keeps **one** dedicated PostgreSQL connection with `LISTEN notification_user`. The worker calls `pg_notify('notification_user', <user_id>)` in the transaction that changes a notification, so the message arrives only after commit, on every process. A process that holds streams of that user reads the rows with `change_seq` above what each stream has sent and writes them. The `NOTIFY` payload is the user id only, never content. If the LISTEN connection drops, the process reconnects and every stream does a catch-up query; as a safety net each stream also polls every 30 seconds.
- **Security while open:** the stream is authorised when it opens, then:
  - it is closed with `reauth` when the access token's `exp` passes (at most 15 minutes, ADR-0014);
  - every 60 seconds the process re-reads the session and the user (a read that does **not** touch `last_used_at`) and the effective permissions; revoked, expired or deactivated → `revoked` and close; changed permissions are used for the next deliveries (2.4);
  - at most 5 open streams per user per process (the oldest is closed), against runaway tabs.
- **Idle logout is kept (ADR-0014, Q-013).** An open stream is not "activity": the stream never extends the session. On `reauth` the client calls the normal refresh only if the person used the page (key, click, touch) since the last refresh; otherwise it stops and shows "Live alerts paused, tap to continue". Phone push (3.2) does not depend on the session and keeps working. Owner answer NQ-7: the 30-minute logout stays everywhere for the pilot, including store and kitchen tablets; revisit with P4 / Q-013.
- **Client behaviour:** reconnect with back-off (1, 2, 5, 10, 30 seconds), and at once when the page becomes visible or the network comes back. One stream per tab. New ACTION notifications show a toast with the buttons and an optional sound (a per-device setting in the browser, off by default).
- **Room for data-change events (ADR-0021 D-02).** The same stream will later carry data-change events (entity type, id, version, branch, minimal fields) so screens patch rows in place. P1 keeps that possible without a redesign:
  - message types are open: the client ignores an event name it does not know, so a later `data` event needs no client upgrade first;
  - the SSE `id` is versioned, `v1:<node>:<seq>`; a later version can add a data-change cursor (`v2:<node>:<seq>:<data seq>`) and the server answers `reset` to an id version it does not know;
  - the permission and scope re-check of every delivery (2.4) and the 60-second session re-check below are per message, not per notification, so data events reuse them (Kitchen scope, blind count, `stock.view`);
  - the `LISTEN` fan-out carries only ids, so a second channel (`data_change`) can be added beside `notification_user`.

  P1 sends no data-change events.
- **Latency budget:** business commit → `NOTIFY outbox` → worker claims and writes notifications (one short transaction) → `NOTIFY notification_user` → stream write. Each step is milliseconds on one database; the target "under a second" (D-03) is met with room. The worker's 5-second poll only matters if a `NOTIFY` is lost.

### 3.2 Phone push for closed apps: Web Push with VAPID (slice P1b)

Installable web apps (Q-041) receive push through the browser's push service (Google FCM for Chrome / Android, Mozilla for Firefox, Apple for Safari / iOS). The standard is Web Push: RFC 8030 (protocol), RFC 8291 (payload encryption, `aes128gcm`), RFC 8292 (VAPID server identification).

**No new npm dependency: it can be done with `node:crypto` and the built-in `fetch`.** Every primitive is in Node 24:

| Step | `node:crypto` / Node built-in |
|---|---|
| VAPID key pair (P-256) | `generateKeyPairSync('ec', { namedCurve: 'prime256v1' })`; the public key is exported as the 65-byte uncompressed point (from the JWK `x`, `y`) for the browser's `applicationServerKey` |
| VAPID token (ES256 JWT, `aud` = push service origin, `exp` ≤ 12 h, `sub` = `VAPID_SUBJECT`) | `sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' })` — the JWT layout is the same small code as `identity/crypto/jwt.ts` |
| Encryption (RFC 8291): ephemeral ECDH, two HKDF steps, AES-128-GCM, the 86-byte header | `createECDH('prime256v1')`, `hkdfSync('sha256', …)`, `createCipheriv('aes-128-gcm', …)`, `randomBytes(16)` |
| Sending | global `fetch(endpoint, { method: 'POST', headers: { TTL, Urgency, Topic, 'Content-Encoding': 'aes128gcm', Authorization: 'vapid t=…, k=…' }, body })` |

About 200 lines in `backend/src/notifications/push/` (`vapid.ts`, `encrypt.ts`, `send.ts`). The alternative, the `web-push` npm package, brings its own dependencies (`http_ece`, `asn1.js`, `jws`, an HTTPS proxy agent) for code this small, and would need owner approval. **Recommendation: `node:crypto`**, made safe by tests: the RFC 8291 Appendix A example must be reproduced byte for byte (fixed keys and salt), a decrypt round trip, and a VAPID token verified with the public key. If the review finds the crypto risky, the fallback is to ask the owner for `web-push`.

**Keys and settings** (`backend/.env`, never committed): `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (a `mailto:` or `https:` contact of the restaurant), `PUSH_ENDPOINT_HOSTS` (allow-list, below). A script `npm run push:keys` prints a new pair. Without the keys, push is off (`GET /api/notifications/push/config` answers `enabled: false`) and everything else works. Changing the key pair invalidates every subscription (devices must opt in again), so the pair is generated once per installation (P3) and backed up with the other secrets.

**Subscriptions** (migration P1b):

```sql
CREATE TABLE push_subscription (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  endpoint text NOT NULL CHECK (endpoint ~ '^https://[a-z0-9.-]+/' AND length(endpoint) <= 1024),
                                                                     -- no user name, no port: see the allow-list rule
  p256dh text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),        -- browser public key (65 bytes)
  auth_secret text NOT NULL CHECK (auth_secret ~ '^[A-Za-z0-9_-]{22}$'),  -- 16 bytes; never returned by any API
  device_label text CHECK (device_label IS NULL OR length(device_label) <= 80),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_success_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  disabled_at timestamptz,
  disabled_reason text CHECK (disabled_reason IN
    ('USER_TURNED_OFF','LOGGED_OUT','REPLACED','GONE','USER_DEACTIVATED','SESSIONS_REVOKED','PASSWORD_RESET','TOO_MANY_FAILURES')),
  CHECK ((disabled_at IS NULL) = (disabled_reason IS NULL))
);
CREATE UNIQUE INDEX push_subscription_active_endpoint ON push_subscription (endpoint) WHERE disabled_at IS NULL;
CREATE INDEX push_subscription_user_idx ON push_subscription (user_id) WHERE disabled_at IS NULL;

CREATE TABLE push_delivery (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES notification(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL REFERENCES push_subscription(id) ON DELETE RESTRICT,
  change_seq bigint NOT NULL,                       -- the notification version being pushed
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','SKIPPED','FAILED','GONE')),
  attempts integer NOT NULL DEFAULT 0,
  not_before timestamptz NOT NULL,                  -- created_at + PUSH_DELAY_SECONDS
  next_attempt_at timestamptz NOT NULL,
  lease_until timestamptz,
  http_status integer,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (notification_id, subscription_id, change_seq)
);
CREATE INDEX push_delivery_due_idx ON push_delivery (next_attempt_at) WHERE status = 'PENDING';
```

Rules:
- **Endpoint allow-list (SSRF guard).** The server POSTs to a URL the browser gave it. The endpoint is parsed with the WHATWG `URL` parser and stored in its normalised form (`url.href`). It is accepted only if **all** of these hold; otherwise `400 PUSH_ENDPOINT_NOT_ALLOWED`:
  - the scheme is `https:`;
  - **no user name or password** (`url.username` and `url.password` empty), so `https://fcm.googleapis.com@10.0.0.5/` is refused;
  - **the default port** (`url.port` empty; an explicit `:443` is normalised away, any other port such as `:8443` or `:22` is refused);
  - the host is a name, not an IP address literal, and matches `PUSH_ENDPOINT_HOSTS` exactly or, for a `*.` entry, as a whole-label suffix (`*.push.services.mozilla.com` matches `updates.push.services.mozilla.com`, never `evilpush.services.mozilla.com`). Default list: `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`;
  - no fragment, at most 1024 characters.

  The `CHECK` on `push_subscription.endpoint` (`^https://[a-z0-9.-]+/`) is the database backstop: it refuses `@` and `:` in the authority. The sender checks the stored endpoint again against the current allow-list before every POST (the setting may have changed), sends with `redirect: 'error'` (redirects are never followed), and a 10-second timeout.
- **One active owner per device.** Subscribing an endpoint that is active for another user disables the old row (`REPLACED`): on a shared tablet only the person logged in last gets pushes. Logging out disables the device's subscription (`LOGGED_OUT`), so a shared device stops receiving the previous user's notifications.
- **Security events disable subscriptions:** user deactivated, Owner "revoke all sessions", password reset → all that user's subscriptions are disabled in the same transaction (identity service calls the Notifications port). The person opts in again after logging in.
- **Linked to the session that turned it on, without depending on it for plain alerts.**
  - `push_subscription.session_id` is the login session that created the subscription, or most recently renewed it: the app re-sends the subscription after every login on that phone.
  - The subscription keeps receiving alerts after that session ends, so an Owner's phone still hears about approvals.
  - The **lock-screen Approve button** (4.4) is offered and accepted only while that session is still active (NQ-5: "only on a phone where the approver's own login is active").
  - Revoking that session (logout, Owner "end session", revoke all) disables the subscription (`SESSIONS_REVOKED`).
  - The subscription is what makes the session an **approval-phone session** (4.5): disabling it, moving it to another session, or removing its screen-lock acknowledgement ends that session class in the same transaction.
- **Screen-lock acknowledgement** (`lock_screen_ack_at`) is set when the user ticks the box (4.4) and **cleared** when they untick it (`POST …/subscriptions/:id/lock-screen-ack`, 8.3). It is the only field of an active subscription that may go back to NULL; each change is written to `identity_audit` through the approval-phone port (4.5).
- **Push service answers:** 201 → `SENT`, `last_success_at`; 404 / 410 → `GONE`, subscription disabled; 413 → payload too large, logged as a bug; 429 / 5xx / network → retry with back-off (honouring `Retry-After`) up to 5 attempts within the TTL, then `FAILED`; 10 failures in a row disable the subscription (`TOO_MANY_FAILURES`).
- **Re-send after a lost lease** (5.3): the payload is encrypted again from the stored notification version. An action token cannot be re-sent, because only its hash is stored; the delivery gets a **new** token and the old one is revoked (4.4, "Re-send").
- **Headers:** `TTL` 4 hours for ACTION and 1 hour for INFO (an approval that arrives a day late is noise; it stays in the centre); `Urgency: high` for ACTION, `normal` for INFO; `Topic` = the notification id compressed to 22 base64url characters, so the push service replaces an undelivered older version.
- **Payload** (encrypted, ≤ 2 KB): `{ id, seq, kind, title, body, link, actions }`, the same fields as the in-app notification under the 2.3 rule. Lock-screen text is **short** (owner NQ-4): document number, kitchen and number of items, without item names or quantities ("REQ-000042 Upper Kitchen: 2 items need approval"). The details appear after one tap, behind the login. For an approval notification eligible for 4.4, the payload also carries `action_token` (single-use, short-lived, 4.4).
- **No double alert on a phone that has the app open.** A push is queued with `not_before = now + PUSH_DELAY_SECONDS` (technical setting, default 3). A visible app that receives a notification live confirms it (`POST /api/notifications/delivered`), which sets `live_delivered_at`; deliveries still PENDING for that version are then marked `SKIPPED`. The service worker also uses `tag = notification id`, so a duplicate replaces rather than adds.
- **Resolved before sent:** a delivery whose notification is resolved (or no longer permitted, 2.4) by `not_before` is `SKIPPED`.

**Browser side.** A small hand-written service worker `frontend/public/sw.js` and a web app manifest (no build plugin, no dependency): on `push` it shows the notification (`requireInteraction` for ACTION; Android Chrome shows up to two action buttons "Approve" / "Reject"); on `notificationclick` it focuses or opens the app at `link` with `?via=push&do=approve|reject`. Before opening, it builds `new URL(link, self.location.origin)` and checks that the result's `origin` equals `self.location.origin`, that `link` matches the same `^/(?!/)` rule as the database (2.2), and that it has no `\`; otherwise it opens `/notifications` instead. So even a forged or corrupted payload cannot send a tap to another site. P2 moves these files into the apps structure.

**Platform limits (for the owner and P3):**
- Push needs an **HTTPS** origin (localhost is the only exception), so on real phones it works once P3 hosting is up; P1b is built and tested on localhost.
- **iPhone / iPad:** web push works only after the app is added to the Home Screen (iOS 16.4 or later); the opt-in must come from a tap. iOS web notifications show **no action buttons**, so lock-screen approval (4.4) is not possible on iPhone: a tap opens the app, then one tap on Approve.
- Android: works in Chrome, installed or not; installed is recommended. Chrome shows at most two action buttons. Whether a button works on the lock screen without unlocking the phone is explained in 4.4.

### 3.3 WhatsApp / SMS (later adapter only; owner NQ-6: after the store pilot)

Not built in P1; no provider is chosen. The owner decided (NQ-6) to revisit WhatsApp / SMS after the store pilot; cost and provider are his choice then. The seam is ready:
- a `DeliveryChannel` interface in `notifications/application/channels.ts` with the push sender as its first implementation: `deliver(notification, recipient) → SENT | SKIPPED | RETRY | GONE`;
- a later adapter adds a `channel_delivery` table shaped like `push_delivery` (per notification, per channel, unique per version), a per-event-type switch ("critical only") in the settings of section 5, and the recipient's phone number (not stored today);
- the same 2.3 privacy rule applies, and more strictly: a WhatsApp / SMS text is stored by a third party in clear, so it carries the document number and a link, never quantities.

---

## 4. Actions from a notification

### 4.1 The rule: a notification is never trusted

An Approve or Reject button is a shortcut to the **normal API call** the person could make from the record's own screen. The notification gives the record id; everything else is decided by the API as usual: session, `requisition.approve`, branch and Kitchen scope, the record's current state, the ADR-0019 rules (decisions final, reason required to reject). A forged, old or foreign notification can therefore do nothing the user could not do anyway.

The one exception to "use the normal API call" is the lock-screen Approve (4.4). The phone's service worker has no login token, so it uses a short-lived, single-use action token. That token is **not** a login: the server turns it back into the approver's own active session, re-checks everything above, and then calls the **same** `RequisitionService.decide()` that the normal API route uses.

### 4.2 Approve / Reject for `requisition.approval_needed`

| Where | Approve | Reject |
|---|---|---|
| In-app (toast, bell panel, centre) | The app fetches the demand fresh (`GET /api/inventory/requisitions/:id`). If the lines now WAITING are exactly the ones named in the notification, it sends `POST /api/inventory/requisitions/:id/decisions` with every one of them `APPROVE` at the requested quantity: **one tap**. If they differ (someone decided some, or a setting change made more wait, OQ-2), it shows the fresh list and one "Approve these" button instead. | Opens a small dialog: reason (required, ADR-0019), applies to every waiting line; "Reject" sends the decisions. |
| Phone push, **lock screen** (P1b, Android / desktop; owner NQ-5) | **Approve** button on the notification approves directly, without opening the app, through the action token (4.4). If the token cannot be used (session ended, expired, something changed), the phone shows "Not approved — tap to open" and falls back to the row below. | **Reject** opens the app with the reason dialog: a reason is required (ADR-0019) and a notification cannot take typed text. |
| Phone push, tapped (iPhone always; Android when 4.4 does not apply) | Opens the app at the notification (`?via=push&do=approve`). After login if the session has ended, the app shows the fresh waiting lines and one **Approve** button. | Same, with the reason dialog. |
| Approve a lower quantity, or decide lines differently | "Open" → the demand detail screen (S2 Approve lines dialog). | |

The buttons are shown only if the user's current permissions (from `/api/auth/me`) include the notification's `required_permission`; otherwise only "Open".

**"Already handled" answers of the S2 decisions route (as merged).** `PgRequisitionRepository.decide` checks each line in this order and refuses the whole call with the first failure. Four answers mean "nobody needs to act on this any more". The notification UI and the lock-screen route (4.4) treat them as **ALREADY_DONE**, never as an error:

| S2 answer | Why it happens | Shown as |
|---|---|---|
| 409 `ALREADY_DECIDED` | another approver (or the same person's earlier tap) decided the line; a decision is final | "Already approved by Ali · 10:42" (from the 4.3 body) |
| 409 `LINE_ALREADY_CLOSED` | the Store Keeper closed the line's open quantity (ADR-0019 OQ-4 / Q-047) | "Line closed by the store" |
| 409 `APPROVAL_NOT_NEEDED` | an Owner switched off "Needs approval" for the item (OQ-2), so the line no longer waits | "No longer needs approval" |
| 409 `REQUISITION_STATUS_CONFLICT` | the demand is no longer Open or Partly sent (`CANCELLED`, `SENT`, `CLOSED`) | "Demand cancelled" / "Demand sent" / "Demand closed" |

After an ALREADY_DONE answer the app reloads the demand. If other lines of it still wait, it says so and offers "Open" (an all-or-nothing decide call may have been refused because only one of its lines was handled). Any other 4xx (`FORBIDDEN`, `REQUISITION_NOT_FOUND` after a scope change, `APPROVED_QUANTITY_INVALID`, `VALIDATION_ERROR`) is REFUSED and shown with its message.

**Linking the action to the notification (audit).** The notification UI adds two optional headers to the normal call: `X-Notification-Id: <uuid>` and `X-Notification-Channel: LIVE | CENTRE | PUSH`. A Fastify `onResponse` hook of the Notifications module, enabled only on routes registered as notification actions (in P1: the decisions route), then writes one `notification_action` row in its own short transaction:
- only if the notification exists, belongs to the caller and points to the same record as the route; otherwise the headers are ignored (log `NOTIFICATION_LINK_IGNORED`, ids only) and the business call is unaffected;
- `action` = APPROVE or REJECT (from the body; the notification UI never mixes them);
- `outcome`: 2xx → `APPLIED` (and `acted_at` set on that notification); an "already handled" answer → `ALREADY_DONE`; any other 4xx → `REFUSED`; with `http_status` and `error_code`;
- a failure to write it is logged and does not change the business response. The authoritative business record stays `stock_requisition_audit`; `notification_action` records that the decision came through a notification, on which channel, and failed attempts.

### 4.3 Idempotent, and stale notifications show the outcome

- **Double tap, retry after a lost answer, two approvers at once:** a line has at most one decision (ADR-0019 OQ-11, UNIQUE in the database), and both calls lock the demand first (lock order 1.6), so the second call waits, sees the decision and is refused with 409 `ALREADY_DECIDED`; nothing changes twice, and the app shows it as ALREADY_DONE (4.2). The button is disabled while a call is in flight.
- **Contract addition to S2** (small, in slice P1a): the 409 `ALREADY_DECIDED` body lists the existing decisions, `lines: [{ line_id, decision, approved_quantity, decided_by_name, decided_at }]` (the caller holds `requisition.approve`, which requires `requisition.view`, so nothing new is revealed). The app shows "Already approved by Ali at 10:42"; if it was the same user with the same decision (their own retry) it simply shows "Approved".
- **Someone else acted first:** the producer writes the resolve event in that same transaction (2.6); every other approver's notification is resolved within a second and their bell, toast and centre replace the buttons with the outcome ("Approved by Ali · 10:42", "Rejected by Owner", "Demand cancelled", "Superseded"). A push already on a lock screen cannot be recalled reliably; tapping it opens the notification, which shows the outcome and a link to the record.
- **Permission removed meanwhile:** the API answers 403; the app shows "You can no longer approve this" and the notification disappears at the next refresh (2.4).
- **Future action types** with no natural one-decision rule must accept an `Idempotency-Key` header (the goods-receipt pattern) before they get a button.

### 4.4 Approve from the lock screen (owner NQ-5, slice P1b)

The owner chose to approve directly from the phone notification. He accepted three safeguards:
1. it works only on a phone where the approver's own login is active;
2. the phone must have its own PIN or fingerprint lock (Owner policy);
3. every such approval is recorded as "from notification", with the device.

The design below makes the button work without putting a lasting credential on the phone.

**The action token.**
- 32 random bytes, sent only inside the encrypted push payload. The database keeps only its SHA-256 hash, as with the refresh tokens of ADR-0014.
- It is **single-use** and **short-lived**: `PUSH_ACTION_TOKEN_MINUTES`, default 15. Its life never runs past the push TTL of the delivery or the session's absolute expiry.
- It is **bound** to one user, one login session, one push subscription (device), one notification version, and the **exact** decision: these line ids, APPROVE, at the requested quantities.
- A random token stored as a hash gives everything a signed token would: it cannot be forged, and it carries no claims because the binding lives in the database row. It can also be cancelled at once by marking it used, which a signed token cannot.
- It is **minted by the push worker** in the claim transaction of that device's delivery (5.3), just before the HTTPS call. The plaintext exists only in that process's memory and inside the encrypted payload; it is never logged. At most one live token per delivery: another device, an older version or another action never shares it.
- It is offered only when all of the following hold at mint time. Otherwise the push goes out without the Approve button (tap → app):
  - the notification is `requisition.approval_needed` with at most 10 waiting lines;
  - the subscription's session is active at send time;
  - the device was turned on with the lock-screen acknowledgement (below), and it is still set.

```sql
-- migration P1b (platform_push)
CREATE TABLE notification_action_token (
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  notification_id uuid NOT NULL REFERENCES notification(id) ON DELETE RESTRICT,
  change_seq bigint NOT NULL,                                  -- the notification version it was sent with
  push_delivery_id uuid NOT NULL REFERENCES push_delivery(id) ON DELETE RESTRICT,   -- several per delivery after re-sends
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  session_id uuid NOT NULL REFERENCES user_session(id) ON DELETE RESTRICT,
  subscription_id uuid NOT NULL REFERENCES push_subscription(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action = 'APPROVE'),
  entity_type text NOT NULL CHECK (entity_type = 'REQUISITION'),
  entity_id uuid NOT NULL,
  decision jsonb NOT NULL,                                     -- [{ "line_id": …, "approved_quantity": "12" }], ≤ 10
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  outcome text CHECK (outcome IN ('APPLIED','ALREADY_DONE','REFUSED','EXPIRED','REVOKED')),
  http_status integer,                                         -- the answer given, replayed for a repeated tap
  error_code text CHECK (error_code IS NULL OR length(error_code) <= 60),
  CHECK (expires_at > created_at),
  CHECK ((used_at IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX notification_action_token_live ON notification_action_token (push_delivery_id) WHERE used_at IS NULL;
-- guards: only used_at / outcome / http_status / error_code may change, once; no DELETE / TRUNCATE.
```

**Re-send after a lost lease: revoke and mint a new token (chosen).** A push whose lease ran out before its result was recorded is sent again (5.3). The first payload's token cannot be put in the second one: only its hash is stored. Two options were weighed:
- *Send the re-send without the Approve button.* Rejected. The re-send has the same `tag` and `Topic`, so on the phone it **replaces** the first notification. If the first one did arrive, its working button would disappear exactly when delivery was flaky, and whether the owner gets one-tap approval would depend on a worker crash.
- *Revoke and mint (chosen).* In the re-send's claim transaction the worker:
  1. marks every unused token of that delivery `REVOKED` (`used_at` set);
  2. checks the offer conditions again: the session is still active, the acknowledgement is still set, the notification is still open at the same `change_seq`, and none of this delivery's tokens is `APPLIED` (if one is, the delivery is `SKIPPED`: that version was already acted on);
  3. inserts a new token (a new random value, a fresh `expires_at` within the same caps);
  4. commits, then encrypts the payload with the new plaintext and sends it.

  The partial unique index keeps **at most one usable token per delivery**, so a re-send never doubles the approval power on the phone. A tap on the replaced notification (if the phone still shows it) answers `409 ACTION_TOKEN_REPLACED` ("A newer alert replaced this one"), and the service worker shows "Not approved — tap to open". The replacement normally arrives within seconds. Token and re-send race safely: both lock the token row, so either the tap wins (APPLIED; the re-send sees it and is skipped) or the revoke wins (the tap gets ACTION_TOKEN_REPLACED).

**On the phone.** The service worker's `notificationclick` with `event.action === 'approve'` posts `{ token, endpoint }` to `POST /api/notifications/push-actions` from inside `event.waitUntil(...)`. The endpoint is its own `PushSubscription` endpoint. The request carries no Authorization header and no cookie. The service worker then replaces the notification (same `tag`) with the answer: "Approved: REQ-000042 (2 items)", or "Not approved: <reason> — tap to open". A network failure shows "Could not reach the ERP — tap to open". Retrying the same token is safe (below).

**On the server**, `POST /api/notifications/push-actions`. Steps 1–8 run in **one** transaction, opened with `runInSharedTransaction` (ADR-0017) so that the S2 code called in step 7 joins it. The token row lock is held from step 1 to the commit.
0. **Rate limit per IP, before any database work.** An in-process limiter keyed by `request.ip`:
   - at most `PUSH_ACTION_RATE_PER_MINUTE` requests per IP per minute (default 20);
   - at most `PUSH_ACTION_INVALID_PER_10_MIN` answers `ACTION_TOKEN_INVALID` per IP in 10 minutes (default 10), after which that IP is refused for 10 minutes.

   Over the limit → `429 PUSH_ACTION_RATE_LIMITED` with `Retry-After`. The token is not looked up, so it is not used up. No new dependency (a `Map` with fixed windows, swept every minute, capped at 10 000 IPs). The limit is per process; with N processes an IP gets N times the budget, which is acceptable because a token is 256 random bits. Behind the P3 reverse proxy, `request.ip` is the phone's address only if Fastify `trustProxy` names that proxy (the ADR-0014 follow-up); until then all phones share the proxy's bucket, so the defaults are generous. The limits are technical settings.
1. Validate the body (token: 43 base64url characters; endpoint: as 3.2). Hash the token and lock its row `FOR UPDATE`. Unknown token → 404 `ACTION_TOKEN_INVALID`. The answer is the same for every unknown token, and the token is too long to guess.
2. **Already used:** return the stored outcome with the stored `http_status` and the same body as the first time. A repeated tap, or a retry after a lost answer, never approves twice and cannot turn a refusal into an approval. A `REVOKED` token answers 409 `ACTION_TOKEN_REPLACED`.
3. **Expired:** mark it `EXPIRED` → 410 `ACTION_TOKEN_EXPIRED`.
4. **Device check:** the posted endpoint must equal the bound subscription's endpoint. The subscription must still be active and still belong to the bound user and session. Otherwise mark `REFUSED` → 403 `ACTION_TOKEN_DEVICE_MISMATCH`.
5. **Session check:** a new identity method `resolveSessionById(sessionId)` runs the same checks as `resolveAccess` (ADR-0014) without the JWT step:
   - session not revoked and not past its idle or absolute expiry;
   - user active and not `must_change_password`;
   - effective permissions read fresh from the database;
   - for an approval-phone session, the eligibility check of 4.5 (a session that is no longer eligible falls back to the standard rule first, and is then judged by it).

   Any failure → `REFUSED`, 401 `SESSION_ENDED` ("Log in on this phone to approve"). Like every authenticated request, a successful check touches the session.
6. **Version check:** the notification must still be open and at the token's `change_seq`. If it was resolved → `ALREADY_DONE` (200), with its `resolution`. If it was updated → `REFUSED`, 409 `NOTIFICATION_CHANGED`. Nothing is approved that the person did not see.
7. **The business call, under a savepoint.** `SAVEPOINT push_action`, then `RequisitionService.decide(entity_id, { lines: token.decision as APPROVE }, context, origin)` with the AuthContext of step 5:
   - This is the same code as `POST …/decisions`, so it applies the same checks: `requisition.approve`, branch and Kitchen scope, demand status, every line still WAITING and not closed, quantities, and one decision per line (OQ-11). It locks the demand first (lock order 1.6).
   - **Success:** `RELEASE SAVEPOINT`; the token is marked `APPLIED`; the `notification_action` row is written; `acted_at` is set on the notification (taking the recipient's `notification_user_cursor` row first, then the notification row: the same order as the worker, 3.1 / 5.3). The decision, its `stock_requisition_audit` row (with `via`), the outbox events of 6.2, the token and the audit commit together.
   - **Refused by S2** (an `AppError`): `ROLLBACK TO SAVEPOINT push_action` undoes only the business part. The token row stays locked, and the same transaction marks it `ALREADY_DONE` for the four "already handled" answers of 4.2 (`ALREADY_DECIDED`, `LINE_ALREADY_CLOSED`, `APPROVAL_NOT_NEEDED`, `REQUISITION_STATUS_CONFLICT`) and `REFUSED` for anything else (`FORBIDDEN`, `REQUISITION_NOT_FOUND`, …), writes the `notification_action` row, and commits.
   - **A database error inside the savepoint** is also rolled back to the savepoint, so the outer transaction stays usable. A unique violation on `stock_requisition_decision` counts as `ALREADY_DECIDED`. A serialization failure or deadlock (`40001`, `40P01`) is retried once from the savepoint. If it fails again, the whole transaction rolls back: the token stays **unused**, the answer is 503 `PUSH_ACTION_RETRY`, and the service worker retries once after 2 seconds.

   Result: **two approvers tapping at the same moment** (two tokens, two phones) both get a clean answer. The first to lock the demand approves. The second waits on the demand lock, gets `ALREADY_DECIDED` inside its savepoint, and answers 200 `ALREADY_DONE` "Already approved by Ali". **One token tapped twice** waits on the token row and replays the first answer (step 2). Neither case ever produces an error.
8. Answer: `{ outcome, message, requisition_number, resolution?, still_waiting? }`. `APPLIED` and `ALREADY_DONE` answer 200; `REFUSED` answers the status of its error. `still_waiting` is the number of the demand's lines that still wait after an ALREADY_DONE, so the phone can say "Already approved by Ali — 1 more item waiting, tap to open".

**What the server does not do.** It never takes a decision from the request body: the decision is the one stored with the token. It never trusts the endpoint on its own: the token is required too. It never accepts the token as a login for anything else: the route can only redeem tokens.

**Audit, "from notification" with the device (owner NQ-5).**
- `stock_requisition_audit.after_data` gains `via`. For this path it holds `{ "channel": "LOCK_SCREEN", "notification_id", "subscription_id", "device_label", "user_agent" }`; through the in-app buttons it holds `{ "channel": "LIVE" | "CENTRE" | "PUSH", "notification_id" }`; it is absent for normal screens. This is a small S2 change: `decide()` takes an optional `origin` argument.
- The demand detail screen shows it: "Approved by Ali — from phone notification (Ali's phone, Android Chrome)".
- `notification_action` gains `subscription_id`, `session_id`, `device_label` and `user_agent` (P1b `ALTER TABLE … ADD COLUMN`). Every attempt is written, including refused and expired ones.
- `push_subscription` gains `user_agent` (short, ≤ 200 characters, recorded when the device subscribes). It also gains `lock_screen_ack_at`, the moment the user ticked the acknowledgement below.

**The phone-lock rule cannot be checked by the ERP.** A web app has no way to know whether a phone has a PIN, pattern or fingerprint lock. The owner's safeguard 2 is therefore a **policy**, made visible in three places:
1. the ADR;
2. the Phone notifications screen (9), where a user who holds `requisition.approve` must tick "My phone has a screen lock (PIN, pattern or fingerprint)" before the Approve button is offered on that phone, and before an Owner's or Manager's phone can become an approval phone with the longer login (4.5);
3. the Owner's device list, which shows when each device was acknowledged.

The tick is a promise, not a check. Without it, the phone gets the same alerts, Approve opens the app, and the 30-minute logout applies. Unticking it later ends the approval-phone session class at once (4.5).

**What the phones actually do (stated honestly; verified on the restaurant's phones in P3).**

| Platform | Approve button on the notification | Runs without unlocking the phone? |
|---|---|---|
| Android, Chrome (installed app or browser) | Yes (Chrome shows up to two buttons: Approve, Reject) | **Not something the ERP controls, and not documented for web notifications.** Android decides from the notifying app and the phone's lock-screen settings, and the notifying app here is Chrome, not the ERP. Native Android apps can mark an action as needing unlock; a web page cannot. On some phones and versions the button works from the lock screen; on others Android asks for the PIN first; some lock-screen settings hide the buttons or the whole notification. **The design assumes the worst case: the button may work without unlocking.** That is why safeguard 2 matters and why the token is single-use, exact and short-lived. P3 acceptance records the behaviour on each phone actually used. |
| iPhone / iPad (Home Screen web app) | **No.** iOS web push shows no action buttons | — Tap opens the app (Face ID / passcode as the phone requires), then one tap on Approve (4.2). |
| Windows / macOS desktop browsers | Yes (Chrome, Edge) | The computer's own lock applies. |

**Interaction with the 30-minute logout (NQ-7) and the approval phone (15.1).**
- The token works only while the approver's session on that phone is active (safeguard 1).
- On an ordinary device a session ends after 30 minutes without use (Q-013 default, kept by NQ-7), so lock-screen Approve would rarely work. The owner therefore decided (15.1) that Owner / Manager phones with notifications on become **approval phones**: their session lasts up to 12 hours without use and at most 7 days. Section 4.5 designs this.
- Every other device, and every user who is not an Owner or Manager, keeps the 30-minute rule. There, the button is offered only while the session is active at send time, and the tap-to-open path applies otherwise.

### 4.5 Approval-phone session (owner 15.1; proposed ADR-0014 update in section 16)

The owner decided: "Only Owner / Manager phones with notifications switched on ('approval phones') keep the session for up to 12 hours of inactivity, at most 7 days; the Owner can end any phone's session at once from Users. All other devices keep the 30-minute rule. … the refresh-token rules of ADR-0014 (rotation, reuse detection, password change) apply unchanged."

**A server-side session class.** `user_session` gains `session_class` (`STANDARD` or `APPROVAL_PHONE`, default `STANDARD`) and `class_changed_at`. The class is decided and stored only by the server; nothing the browser sends can set it.

**Eligibility.** A session may be, and stay, `APPROVAL_PHONE` only while **all** of these hold. One function in `identity/domain/session-class.ts` decides it, so there is one rule:
1. the user is active, does not have to change their password, and their **role** is `OWNER` or `MANAGER` (15.1: "Only Owner / Manager phones");
2. their effective permissions (ADR-0015) include `requisition.approve`. The lock-screen acknowledgement is offered only to approvers (4.4), so this follows from condition 3; it is checked explicitly so a later Block takes the class away;
3. an **active push subscription bound to this session** exists (`push_subscription.session_id` = this session, `disabled_at` NULL) **with the screen-lock acknowledgement** set (`lock_screen_ack_at` NOT NULL). The binding to the session is what makes it "that device": the refresh cookie and the push subscription live in the same browser.

Identity reads condition 3 through a Notifications port, `approvalDeviceOf(sessionId): { subscriptionId, deviceLabel } | null` (one indexed query). It never reads notification tables itself (2.2 module placement).

**Lifetimes.**

| | STANDARD (every other device) | APPROVAL_PHONE |
|---|---|---|
| Idle | 30 min (`AUTH_SESSION_IDLE_MINUTES`) | **12 h** (`AUTH_APPROVAL_PHONE_IDLE_HOURS`) |
| Absolute, from login | 12 h (`AUTH_SESSION_MAX_HOURS`) | **7 days** (`AUTH_APPROVAL_PHONE_MAX_DAYS`) |
| Refresh-cookie `Max-Age` | remaining absolute life (as today) | remaining absolute life, so up to 7 days |
| Access token | 15 min | 15 min (unchanged) |
| Rotation on every refresh, 30-second grace, reuse detection revokes the whole session, password change rotates without grace | ADR-0014 | **unchanged** |

The settings may be set lower, never higher. The database caps the owner's maximums (below).

**Becoming an approval phone.** `POST /api/auth/session/approval-phone` (identity route, Bearer access token **and** the refresh cookie, which `Path=/api/auth` sends only to this path family). The app calls it after the subscription with the acknowledgement is saved (8.3 answers `approval_phone_eligible: true`), and again after every login on that phone. In one transaction:
1. lock the session by the presented refresh token (`lockSessionByRefreshHash`, the refresh path). A rotated-away token is handled exactly as in `refresh`: reuse detection, grace and `REFRESH_REUSE` revocation are unchanged;
2. the session must be the access token's `sid`; otherwise 403 `SESSION_MISMATCH`;
3. check eligibility; if it fails → 403 `APPROVAL_PHONE_NOT_ELIGIBLE`, nothing changes;
4. in **one** `UPDATE`: set `session_class = 'APPROVAL_PHONE'`, `class_changed_at = now`, `absolute_expires_at = created_at + 7 days`, `last_used_at = now`, `idle_expires_at = least(now + 12 h, absolute)`, and **rotate the refresh token** (new hash, plus the usual history row with grace). The new cookie goes out with the longer `Max-Age`. A rotation is required because the browser's cookie must get the longer life, and the plaintext of the old token is not stored;
5. write `identity_audit` `APPROVAL_PHONE_STARTED` (details: `session_id`, `subscription_id`, `device_label`; never a token).

The answer is the normal login answer (`access_token`, `expires_in`, `user`) plus `session_class`. Calling it again on an approval phone is a plain refresh.

**Re-checked at every use.** Each refresh, each session touch (`resolveAccess` touches at most once a minute) and each `resolveSessionById` (4.4 step 5) of an `APPROVAL_PHONE` session runs the eligibility check first. That adds one indexed query per touch, at most once a minute per device. Only if the session is still eligible does a touch extend idle to 12 h.

**Falling back to the 30-minute rule.** A session that is no longer eligible is **downgraded in place**:
- `session_class = 'STANDARD'`;
- `idle_expires_at = least(idle_expires_at, last_used_at + 30 min)`;
- `absolute_expires_at = least(absolute_expires_at, created_at + 12 h)`.

So it is judged exactly as if it had always been standard. A phone unused for more than 30 minutes, or logged in more than 12 hours ago, is logged out at its next request (401, then the normal login screen). The downgrade writes `identity_audit` `APPROVAL_PHONE_ENDED` with a `reason`. It happens **in the same transaction** as the change that causes it, and the per-use check above catches anything missed:

| Cause | Where | `reason` |
|---|---|---|
| Subscription disabled for any reason (turned off, logout, `REPLACED` by another user, `GONE`, `TOO_MANY_FAILURES`, deactivation, revoke, password reset) | subscription disable path (3.2) calls the identity port `endApprovalPhone(sessionId, reason)` | `SUBSCRIPTION_DISABLED` |
| Screen-lock acknowledgement removed | `POST …/lock-screen-ack { ack: false }` (8.3) | `ACK_REMOVED` |
| Subscription re-sent from a newer login (its `session_id` moves) | subscription upsert (8.3) | `DEVICE_MOVED` |
| Role changed away from Owner / Manager | `UserService.update` | `ROLE_CHANGED` |
| `requisition.approve` lost through a role matrix change or a per-user Block | `PermissionService.setRole` / `setUserOverrides`: re-check every `APPROVAL_PHONE` session of the affected users | `PERMISSION_CHANGED` |
| Found ineligible at use (backstop) | refresh / touch / `resolveSessionById` | `NOT_ELIGIBLE_AT_USE` |

User deactivation, password change or reset, account lock, "revoke all sessions", logout and refresh-token reuse **revoke** the session as today (ADR-0014). A revoked session needs no downgrade.

**The Owner ends a device's session (Users screen).** `users.manage` (Owner only) gets:
- `GET /api/users/:id/sessions`: the user's active sessions, each with `id`, `session_class`, `device_label` and `push_on` / `lock_screen_ack` (through the port), `user_agent`, `created_at`, `last_used_at`, `idle_expires_at`, `absolute_expires_at`. Never a token or hash.
- `POST /api/users/:id/sessions/:sessionId/revoke` (204): revokes that one session (`revoked_reason = 'REVOKED_BY_OWNER'`, an existing value) and disables its subscription (`SESSIONS_REVOKED`) in the same transaction. Its access token stops working at the next request (the session is re-read on every request), its open stream closes within 60 seconds (3.1), and its action tokens fail the session check (4.4 step 5). Audit `SESSION_REVOKED` (details: `session_id`, `session_class`, `device_label`). An unknown id, or another user's session, answers 404 `SESSION_NOT_FOUND`.
- The existing "revoke all sessions" stays.

**Database backstops** (identity migration of P1b, changing the ADR-0014 guard `identity_guard_session()`):
- `session_class` ∈ (`STANDARD`, `APPROVAL_PHONE`); `class_changed_at` is NULL exactly while the class was never changed.
- `absolute_expires_at` is no longer frozen, but it may only **go down** (the fallback). The one exception is the UPDATE that changes `session_class` from `STANDARD` to `APPROVAL_PHONE`, where it may grow, and even then never beyond `created_at + interval '7 days'`, the owner's maximum.
- While `APPROVAL_PHONE`: `NEW.idle_expires_at <= NEW.last_used_at + interval '12 hours'`. While `STANDARD`, idle is limited by the application setting as today.
- Entering `APPROVAL_PHONE` is refused unless the user's current `app_user.role` is `OWNER` or `MANAGER`. Permissions and the device are application checks: they live in other tables and modules.
- A revoked session stays frozen (as today).
- The runtime role gets `UPDATE (session_class, class_changed_at, absolute_expires_at)` on `user_session` (11.2). The trigger is what makes that column grant safe.

**What it does not change.** Login, the access token, the stream's `reauth` rule (an open stream never extends a session, 3.1), the lockout, and the 30-minute rule on every other device. An approval phone that is used is not logged out for 12 hours; one that is lost is ended by the Owner from Users, or by any of the security actions above.

---

## 5. Escalation (owner NQ-3: build it, starting switched off)

### 5.1 Behaviour

- **Off by default** (owner NQ-3). Until an Owner sets a rule, every authorised person gets an actionable notification at once (2.4, owner NQ-2). No timeout or tier is invented here: the Owner chooses the minutes and the people on the settings screen.
- An Owner can set, per branch and per actionable event type (6.1):
  - **First recipients:** which roles get it first (default "everyone authorised"; e.g. "Managers only").
  - **Up to three steps:** "if still not done after N minutes, also notify roles …" (e.g. Owners), with "remind the earlier recipients again" on or off. N is 1 … 1440 minutes.
- Escalation only ever reaches people who **hold the event's permission** (2.4 is applied to every step). It widens the circle; it never gives anyone a new right.
- "Not done" = the event is not resolved (2.6). Approving, rejecting, closing or cancelling stops every pending step at once.
- A rule change applies to events created after it; steps already scheduled keep their times.

### 5.2 Tables (migration P1c)

```sql
CREATE TABLE notification_rule (
  branch_id text NOT NULL,
  event_type text NOT NULL,
  first_roles text[],                                   -- NULL = everyone authorised
  updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, event_type),
  CHECK (first_roles IS NULL OR (cardinality(first_roles) > 0 AND first_roles <@ ARRAY['OWNER','MANAGER','STORE_KEEPER','KITCHEN']))
);
CREATE TABLE notification_escalation_step (
  branch_id text NOT NULL,
  event_type text NOT NULL,
  step_no integer NOT NULL CHECK (step_no BETWEEN 1 AND 3),
  after_minutes integer NOT NULL CHECK (after_minutes BETWEEN 1 AND 1440),
  add_roles text[] NOT NULL CHECK (cardinality(add_roles) > 0 AND add_roles <@ ARRAY['OWNER','MANAGER','STORE_KEEPER','KITCHEN']),
  remind_earlier boolean NOT NULL DEFAULT false,
  PRIMARY KEY (branch_id, event_type, step_no),
  FOREIGN KEY (branch_id, event_type) REFERENCES notification_rule ON DELETE RESTRICT
);
-- step N+1 must wait longer than step N (deferred check at commit)
CREATE TABLE notification_escalation_timer (
  id uuid PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES outbox_event(id) ON DELETE RESTRICT,
  step_no integer NOT NULL,
  due_at timestamptz NOT NULL,                          -- event.created_at + after_minutes, database clock
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','FIRED','CANCELLED')),
  fired_at timestamptz,
  UNIQUE (event_id, step_no)
);
CREATE INDEX notification_escalation_timer_due_idx ON notification_escalation_timer (due_at) WHERE status = 'PENDING';
CREATE TABLE notification_settings_audit ( …standard audit shape (phase4 design 1.1)…,
  action text NOT NULL CHECK (action IN ('RULE_SET','RULE_REMOVED')) );   -- before / after of rule + steps
```

Settings are configuration, not history: an Owner may replace or remove a rule (rows replaced like `role_permission`, ADR-0015), and every change is written to the append-only `notification_settings_audit` with before and after. Timers are never deleted (FIRED / CANCELLED).

### 5.3 Job runner without new infrastructure

One **notification worker** runs inside every API process (`startNotificationWorker()` in `server.ts`; `NOTIFICATION_WORKER=off` turns it off, e.g. for a read-only instance or unit tests). It needs no Redis, queue server or cron: PostgreSQL is the queue.

| Work | Claim | Processing | Safe with several processes because |
|---|---|---|---|
| Outbox events | `SELECT … FROM outbox_event WHERE processed_at IS NULL AND next_attempt_at <= clock_timestamp() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`, one event per transaction, in a loop until none is due | Inside the same transaction (database work only): recipients, notification upserts, push_delivery rows, timers, `processed_at` | A row is locked by one process; a crash rolls everything back and another process takes it. `UNIQUE` indexes stop doubles even if a bug processes twice. |
| Escalation timers | Find a due timer: `SELECT id, event_id FROM notification_escalation_timer WHERE status = 'PENDING' AND due_at <= clock_timestamp() ORDER BY due_at LIMIT 1` (no lock). Then, in one transaction and **in the same order as resolve**: (1) lock the **need event** `SELECT … FROM outbox_event WHERE id = :event_id FOR UPDATE` (waits if a resolve is running); (2) lock the timer `… WHERE id = :id AND status = 'PENDING' FOR UPDATE SKIP LOCKED` (no row → another process has it, or resolve already cancelled it: stop) | Same transaction, after both locks: need event `resolved_at` set → timer `CANCELLED`; else notify the step's recipients (`escalation_step = n`, title "Still waiting: …", their user cursors in user-id order, then the notifications), queue pushes, `FIRED` | The need-event lock serialises the timer with resolve (below), so **a timer can never add Approve buttons after a resolve has committed**: either it runs first and the resolve then resolves the notifications it created (their `entity_seq` is the need event's, lower than the resolve's), or it runs second and sees `resolved_at`. Times come from the database clock. |
| Push deliveries | `… FROM push_delivery WHERE status = 'PENDING' AND not_before <= now AND next_attempt_at <= now AND (lease_until IS NULL OR lease_until < now) FOR UPDATE SKIP LOCKED`; in the same short transaction: set `lease_until = now + 60 s`, re-check that the notification is open and permitted (else `SKIPPED`), and for an ACTION with the 4.4 button revoke any unused token of this delivery and mint a new one (4.4 "Re-send"); commit | The HTTPS call happens **outside** any transaction; the result is written in a second short transaction | A crash after sending and before recording ends the lease and the push is sent again, with a new action token; the same `Topic` and `tag` make the phone show it once. |

- **Wake-up:** producers `pg_notify('outbox')` in the business transaction; the worker also polls every 5 seconds (outbox, push) and 15 seconds (timers). Polling is a single indexed query, negligible load.
- **Order per record:** processing a resolve event locks the open need events of that record and paired type with a **lower `entity_seq`** (`FOR UPDATE`, not SKIP LOCKED, in `entity_seq` order), so it waits for a need event that is being processed at that moment and then resolves its fresh notifications. A need event processed **after** its resolve event finds `resolved_at` already set and creates nothing. A need event with a **higher** `entity_seq` (the need came back after the resolve, 2.6) is neither locked nor resolved.
- **Lock order, no deadlocks.** Every worker transaction takes its locks in this order:
  1. the claimed event: an outbox event, or, for a timer, the timer's need event;
  2. resolve events only: the need events of that record, in `entity_seq` order;
  3. escalation timers of those need events;
  4. user cursors, in user-id order;
  5. notification rows.

  The timer transaction locks its need event (1) before its timer (3), the same order as a resolve that cancels timers (2 → 3). A need event never waits for another event, and each transaction claims a single event, so no cycle can form. A batch of several events per transaction is deliberately not used: two batches could each hold the need event the other's resolve event waits for. The lock-screen transaction (4.4) takes no event or timer lock; it takes a user cursor before a notification row (4–5), the same as the worker.
- **Failures:** an event that throws gets `attempts + 1`, `last_error` (a code), and `next_attempt_at` with back-off (5 s, 30 s, 2 min, 10 min, then hourly). After 10 attempts the worker logs `NOTIFICATION_EVENT_STUCK` (event id and type only) at error level on every further attempt. The Owner's settings screen shows the number of stuck events and failed pushes (8.4).

---

## 6. First events and producer hooks (event list confirmed by the owner, NQ-1)

ADR-0020 D-03 proposed "demand approval, minus stock, excess receipt, new order, order ready, rider assigned". The last three belong to POS and Delivery and come with those modules. For the store pilot the owner confirmed (NQ-1) the six Inventory events below, with these recipients.

### 6.1 Event types, recipients and what they carry

| Event type | Kind, buttons | Recipients: required permission and scope (2.4) | Facts (2.3; never balances) | Opens | Resolved by |
|---|---|---|---|---|---|
| `requisition.approval_needed` — demand line needs approval | ACTION, Approve / Reject | `requisition.approve`; location = the demand's kitchen (Kitchen users only if that kitchen is theirs) | requisition id and number, kitchen name, created by name, needed by, waiting lines `[{ line_id, item_code, item_name, requested_quantity, unit }]` (at most 10; more → no buttons, "Open" only), total waiting count | `/stock/demands/:id` | `requisition.approval_resolved`: no line needs approval any more (decided, closed, item no longer needs approval, or demand cancelled); a later need (Q-047, OQ-2) is a new event with a higher `entity_seq` (2.6) |
| `requisition.ready_to_send` — demand ready to send (Store Keeper) | ACTION, no buttons ("Open" → Send from demand) | `requisition.fulfil`; location = the demand's kitchen | requisition id and number, kitchen name, number of lines that can be sent, needed by | `/stock/demands/:id` | `requisition.ready_resolved`: nothing left that can be sent (all sent, closed or cancelled) |
| `stock.went_negative` — stock went below zero | INFO | `stock.negative.view` (requires `stock.view`); location = where it went below zero | item code and name, location name, the document that did it (`TRF-…`) — **no balance**; the Minus stock screen shows it to people allowed to see it | `/stock/negative` | — (information) |
| `transfer.excess_received` — more received than sent | INFO | `stock.negative.view` (the people who watch the minus list, ADR-0018 D-03); location = the sending location | transfer number, from / to names, received-by name, lines `[{ item_name, sent_quantity, received_quantity, unit }]` (transfer quantities, not balances) | `/transfers?open=:id` (new query parameter that opens the transfer detail) | — (information) |
| `transfer.arrived` — transfer sent to a kitchen, waiting to be received | ACTION, no buttons ("Open" → Receive) | `transfer.receive`, **and only users linked to that kitchen** (Kitchen role), location = the destination; Store Keepers and Managers are not told about every kitchen transfer | transfer number, from location name, to location name, demand number if any, number of lines | `/transfers?open=:id` | `transfer.arrival_resolved`: received or cancelled |
| `count.submitted` — count submitted for review | ACTION, no buttons ("Open" → Review) | `count.finalise`; location = the counted location | count number, location name, round, number of lines, submitted by name — **no counted or book quantities, no differences** (blind count 5.6) | `/stock/counts/:id` | `count.review_resolved`: finalised, sent back for recount, or cancelled |

Titles (English on screen, as the rest of the ERP): "Approval needed: REQ-000042 (Upper Kitchen)", "Ready to send: REQ-000042", "Below zero: Chicken at Main Store", "More received than sent: TRF-000311", "Transfer arriving: TRF-000312 from Main Store", "Count to review: CNT-000007 (Main Store)". Texts are built in one place (`notifications/domain/templates.ts`) from the facts.

`stock.went_negative` is raised only when a balance **crosses** from zero or above to below zero, not for every further movement while it is already negative (the minus list already shows those). Confirmed with NQ-1.

### 6.2 Producer hooks (transactional outbox)

Producers call one function with the transaction's own client:

```ts
// backend/src/platform/outbox/outbox-writer.ts
appendOutboxEvent(client: PoolClient, event: {
  id, eventType, branchId, entityType, entityId, locationId, facts, dedupeKey, actorId,
}): Promise<void>   // INSERT … (entity_seq = nextval('outbox_entity_seq')) ON CONFLICT (dedupe_key) DO NOTHING;
                     // then SELECT pg_notify('outbox', '')
```

It is called inside the existing `withTransaction(pool, client => …)` blocks of the Inventory repositories, **after** the business writes, so the event exists if and only if the change committed. It is always called **while the record's own lock is held** (demand, transfer or count header `FOR UPDATE`; 2.6), which every hook below already holds at that point; the one exception that needs a change, the item setting, is described under the table.

**"Needs approval" on S2 as merged** means: a line of an Open or Partly sent demand whose `approval_state` is `WAITING` and that is **not** `closed` in the view `stock_requisition_line_progress` (migration `202612090050`). `approval_state` follows the line's snapshot **or** the item's current setting (OQ-2). `closed` means "something was closed and nothing is open", so a Q-047 transfer cancel can make a closed waiting line open, and waiting, again. The facts are validated by the producer's zod schema before the insert (an invalid event is a programming error and fails the business call in tests, never silently).

| Where (repository method) | Condition, checked on the state after the change, in the same transaction | Event(s); dedupe key |
|---|---|---|
| `PgRequisitionRepository.create` | some line needs approval | `requisition.approval_needed`; `req:<id>:approval:create` |
| | some line has `can_send_quantity > 0` | `requisition.ready_to_send`; `req:<id>:ready:create` |
| `PgRequisitionRepository.decide` | no line needs approval any more | `requisition.approval_resolved` (outcome APPROVED / REJECTED / MIXED, by name); `req:<id>:approval:resolved:<first decision id>` |
| | some lines still need approval, but fewer than before | `requisition.approval_needed` with the remaining lines (a new version: unread notifications update, 2.5; tokens of the old version answer `NOTIFICATION_CHANGED`); `req:<id>:approval:decision:<first decision id>` |
| | an APPROVE made `can_send_quantity > 0` | `requisition.ready_to_send`; `req:<id>:ready:decision:<first decision id>` |
| `PgRequisitionRepository.send` | nothing left to send | `requisition.ready_resolved` (outcome SENT); `req:<id>:ready:resolved:<transfer id>` |
| | always (it is a transfer into a kitchen) | `transfer.arrived`; `trf:<transfer id>:sent` |
| | a line's source balance crossed below zero | `stock.went_negative`; `neg:<item>:<location>:<movement id>` |
| `PgRequisitionRepository.closeLines` / `cancel` | no line needs approval / nothing left to send | `requisition.approval_resolved` / `requisition.ready_resolved` (outcome CLOSED / CANCELLED); keyed by the first closure id or `cancel` |
| `PgStockTransferRepository.send` (direct) | destination is a kitchen or kitchen freezer and the source is not that kitchen (`inventory_is_into_kitchen`) | `transfer.arrived`; `trf:<id>:sent` |
| | crossing below zero | `stock.went_negative` |
| `PgStockTransferRepository.receive` | always for a transfer that raised `transfer.arrived` | `transfer.arrival_resolved` (RECEIVED, by name); `trf:<id>:arrival:resolved` |
| | some line received above sent | `transfer.excess_received`; `trf:<id>:excess` |
| | the `TRANSFER_EXCESS_OUT` crossed the source below zero | `stock.went_negative` |
| `PgStockTransferRepository.cancel` | transfer had raised `transfer.arrived` | `transfer.arrival_resolved` (CANCELLED) |
| | linked to a demand and an approved or no-approval line has something to send again (OQ-3, Q-047) | `requisition.ready_to_send`; `req:<id>:ready:transfer_cancel:<transfer id>` |
| | linked to a demand and a line that needs approval became open again (**Q-047**: a waiting line whose remainder was closed is open again after the cancel), compared on the demand before and after, which the method already loads for its `TRANSFER_CANCELLED` audit | `requisition.approval_needed` with the lines that now need approval; `req:<id>:approval:transfer_cancel:<transfer id>`. The demand is locked first (S2 lock order), so `entity_seq` is drawn under it |
| `PgItemRepository.update` | `needs_kitchen_approval` switched **on** and undecided lines of open demands became WAITING (OQ-2) | `requisition.approval_needed` per affected demand; `req:<id>:approval:item:<item id>:<audit id>` |
| | switched **off** and an affected demand no longer has a line that needs approval (its WAITING lines became NOT_NEEDED; S2 then answers `APPROVAL_NOT_NEEDED`) | `requisition.approval_resolved` (outcome `NOT_NEEDED`) per such demand; `req:<id>:approval:resolved:item:<item id>:<audit id>`. Otherwise (some lines still wait) `requisition.approval_needed` with the remaining lines |
| `PgStockCountRepository.submit` | always | `count.submitted`; `cnt:<id>:submitted:<round>` |
| `PgStockCountRepository.sendBack` / `finalise` / `cancel` | always | `count.review_resolved` (SENT_BACK / FINALISED / CANCELLED); `cnt:<id>:review:resolved:<round>` |

**The item-setting hook needs demand locks (S2 change, in slice P1a).** On S2 as merged, `PgItemRepository.update` locks only the item row, while every demand writer locks the demand first and the items after it (lock order 1.6, rules 1 and 5). The events of this hook belong to demands, so their `entity_seq` must be drawn under each demand's lock (2.6). When `needs_kitchen_approval` changes, the update therefore:
1. reads, without a lock, the Open / Partly sent demands of its branch that have an undecided, unclosed line of this item;
2. locks those demand headers `FOR UPDATE` in id order (rule 1);
3. only then locks and updates the item row (rule 5). No new demand with this item can commit after that point, because demand create locks the item `FOR SHARE`;
4. reads the set again. If a demand appeared between 1 and 3 (it committed in that gap), the transaction rolls back and the service retries the whole update, at most 3 times; after that it answers `409 ITEM_BUSY` ("Demands are being saved for this item; try again").
5. writes the events, one demand at a time, under the locks it holds.

Without the setting change, an item update stays as it is today. This also closes a race of S2 itself: a decide (demand lock only) running at the same moment as the switch could otherwise miss a line that became WAITING.

The "crossed below zero" test uses the balance before and after that the ADR-0018 send / receive path already computes under the item+location lock for its warning, so it adds no query and no race.

**Why explicit calls, not database triggers.** Triggers would also catch writes that bypass the repositories, but events need context the database does not have cleanly (actor name, which kitchen, the outcome wording), and TypeScript producers are easier to test. A notification is a convenience, not a control: the rules themselves stay enforced by the existing triggers, and the demand, transfer, count and minus lists remain the source of truth, so a missed notification can delay a person but never break a rule. Each hook gets an integration test (section 13). Data imports (ADR-0017) produce no events.

---

## 7. Offline constraints for P4 (local server) — constraints, not the sync design

ADR-0020 D-02: a local server in the restaurant with its own database copy, the hosted server in the cloud, two-way sync, one home per record. D-03: inside the restaurant notifications keep working over WiFi through the local server when the internet is down. P1 is built for one server; these rules keep P4 possible without redesign:

1. **Notifications are produced on the home node of the record that changed.** Restaurant operations (demands, transfers, counts, stock) are homed on the local server, so their outbox events and notifications are created there, by the same worker code. Online orders (later) are homed in the cloud. `outbox_event.home_node` and `notification.home_node` carry the `NODE_ID` setting from P1 on ('main' until P4).
2. **Live alerts inside the restaurant need no internet.** Phones and tablets on the restaurant WiFi hold their SSE stream to the local server, which runs the worker and `LISTEN` against its own database. Demand created in the kitchen → Manager's phone on WiFi gets it in under a second with the internet down.
3. **Phone push needs the internet.** Push services (Google, Apple, Mozilla) are on the internet; with the line down, a phone whose app is closed receives nothing until it is back. Devices that must alert during an outage (store and kitchen tablets) keep the app open on WiFi with sound on, within the 30-minute logout the owner kept for the pilot (NQ-7). This is a platform limit, not a design choice. Lock-screen approval (4.4) also needs the internet, because the push itself does.
4. **One origin for staff apps.** A web app's login, service worker and push subscription belong to one origin (scheme + host + port). If the local and hosted servers had different addresses, every phone would have two separate apps. Recommended for P4: the **same hostname** inside and outside (restaurant router / DNS points it to the local server, the internet to the hosted one), with a valid HTTPS certificate on both. Then one subscription works with both nodes.
5. **One push sender per notification: its home node**, using the **same VAPID key pair** on both nodes (installed as a secret on each). The local server sends pushes itself whenever it has internet (fastest; no wait for sync). `push_delivery` rows are node-local and are **never synced**; the hosted server never pushes a notification whose `home_node` is the local server. After an outage the local server sends what is still pending, but skips anything resolved or older than its TTL (3.2), so a backlog does not flood phones.
6. **Sync without duplicates.**
   - Ids are UUIDs created on the home node; dedupe keys are unique per home; sync applies rows by id (insert-if-absent), so a replayed batch changes nothing.
   - `outbox_event` is the home node's work queue; the other node never processes an event it did not create (a synced copy, if P4 syncs it at all, arrives with `processed_at` set).
   - `notification` rows sync to the other node so the Owner outside sees restaurant alerts in the centre. The fields a person changes elsewhere are **set-once** (`read_at`, `acted_at`, `resolved_at`): merge rule "keep the earliest non-null", which never conflicts.
   - `change_seq` is node-local and is not synced; each node numbers changes as it applies them. The SSE id is `v1:<node>:<seq>`; a client whose `Last-Event-ID` names the other node gets `reset` and reloads the list.
   - `notification_action` rows sync one way to the other node (append-only, insert-if-absent).
7. **Actions go to the home node.** Approving a demand homed on the local server is a write on the local server. When the Owner outside approves while the restaurant is offline, the hosted server must not apply it (that would fork the record); it answers a clear error (proposed `503 HOME_NODE_UNREACHABLE`, "The restaurant server is offline; try again when it is back"). Whether such actions may be queued and applied later is a P4 decision.
8. **Escalation timers run on the home node**, with its database clock. During an outage, steps that reach people outside the restaurant only arrive by push once the internet is back.

---

## 8. API contract

JSON bodies; the usual error shape `{ "error": CODE, "message": "…", …details }`; `400 VALIDATION_ERROR` with `issues`. Every route uses the normal `AuthContextProvider` (401 `UNAUTHENTICATED`, 403 `PASSWORD_CHANGE_REQUIRED`). A user only ever reaches **their own** notifications and devices; anything else answers 404. Max 100 ids per request.

### 8.1 Notification object

```json
{ "id": "9b2e…", "seq": 1842, "event_type": "requisition.approval_needed", "kind": "ACTION",
  "title": "Approval needed: REQ-000042 (Upper Kitchen)", "body": "2 items waiting · by Upper Kitchen Login",
  "link": "/stock/demands/6f1c…", "actions": ["APPROVE", "REJECT"],
  "entity_type": "REQUISITION", "entity_id": "6f1c…",
  "payload": { "requisition_number": "REQ-000042", "kitchen_name": "Upper Kitchen",
               "waiting_lines": [ { "line_id": "l2", "item_name": "Chicken", "requested_quantity": "12", "unit": "kg" },
                                  { "line_id": "l5", "item_name": "Mutton", "requested_quantity": "5", "unit": "kg" } ] },
  "occurrences": 1, "escalation_step": 0,
  "created_at": "2026-12-10T03:10:01.120Z", "updated_at": "2026-12-10T03:10:01.120Z",
  "read_at": null, "acted_at": null,
  "resolved_at": null, "resolution": null }
```

`title` and `body` are short and safe for a lock screen (3.2, owner NQ-4); the in-app panel may also show `payload` details, which only the logged-in recipient sees. A resolved one carries `"resolution": { "outcome": "APPROVED", "by_name": "Ali", "at": "2026-12-10T03:14:40.000Z" }` and `"actions": []` in responses. Outcomes: `APPROVED`, `REJECTED`, `MIXED`, `NOT_NEEDED`, `SENT`, `CLOSED`, `CANCELLED`, `RECEIVED`, `SENT_BACK`, `FINALISED`, `SUPERSEDED`.

### 8.2 Endpoints (P1a)

| Method and path | Body / query | Success |
|---|---|---|
| `GET /api/notifications` | `?filter=all\|unread\|action` (default all; `action` = ACTION and not resolved), `?before_id=` (paging, newest first), `?limit=` (1–100, default 50), `?days=` (default 30) | 200 `{ items: Notification[], unread_count, action_count, last_seq, node }` |
| `GET /api/notifications/:id` | — | 200 `Notification` (the push landing page uses it) |
| `GET /api/notifications/stream` | header `Last-Event-ID: v1:<node>:<seq>` (optional) | 200 `text/event-stream` (3.1) |
| `POST /api/notifications/read` | `{ ids: uuid[] }` or `{ all: true }` | 200 `{ unread_count }` (sets `read_at` once; bumps `change_seq` so other devices update) |
| `POST /api/notifications/delivered` | `{ ids: uuid[] }` — sent only by a **visible** page | 204 (sets `live_delivered_at`; pending pushes for that version are skipped, 3.2) |

Changed (S2 routes, P1a):
- `POST /api/inventory/requisitions/:id/decisions` accepts the optional headers `X-Notification-Id` and `X-Notification-Channel` (4.2). Nothing else about the route changes.
- `409 ALREADY_DECIDED` gains `lines: [{ line_id, decision, approved_quantity, decided_by_name, decided_at }]` (4.3).

### 8.3 Push (P1b)

| Method and path | Body | Success |
|---|---|---|
| `GET /api/notifications/push/config` | — | 200 `{ enabled: boolean, public_key: string \| null }` |
| `POST /api/notifications/push/subscriptions` | `{ endpoint, keys: { p256dh, auth }, device_label?, lock_screen_ack?: boolean }` (the browser's `PushSubscription.toJSON()` plus a label such as "Ali's phone"; `lock_screen_ack` = the screen-lock tick of 4.4; the endpoint must pass the 3.2 allow-list) | 201 `{ id, device_label, endpoint_host, lock_screen_approve: boolean, approval_phone_eligible: boolean, created_at }`; an endpoint already active for this user returns the same row (200) with `session_id` moved to the current session (an approval-phone class on the old session ends, `DEVICE_MOVED`, 4.5). `approval_phone_eligible` tells the app to call `POST /api/auth/session/approval-phone` next |
| `POST /api/notifications/push/subscriptions/:id/lock-screen-ack` | `{ ack: boolean }`, only for a subscription of mine bound to my current session | 200 the subscription; `ack: false` clears `lock_screen_ack_at` and ends the approval-phone class of its session in the same transaction (`ACK_REMOVED`, 4.5); `ack: true` sets it (then the app may call the approval-phone route) |
| `GET /api/notifications/push/subscriptions` | — | 200 my active devices `[{ id, device_label, endpoint_host, created_at, last_success_at }]` (never the keys or the full endpoint) |
| `POST /api/notifications/push/subscriptions/:id/disable` | — | 200 (`USER_TURNED_OFF`, or `LOGGED_OUT` when called by the logout flow with `{ reason: "LOGGED_OUT" }`) |
| `POST /api/notifications/push/test` | — | 202; sends "Test notification" to my active devices; at most once a minute |
| `POST /api/notifications/push-actions` | `{ token, endpoint }`; **no Authorization header**, authorised only by the action token (4.4); rate-limited per IP (4.4 step 0) | 200 `{ outcome: "APPLIED" \| "ALREADY_DONE", message, requisition_number, resolution?, still_waiting? }`; `REFUSED` answers the status of its error with the same body shape (a repeated token returns the first answer and status); errors below |

### 8.3a Sessions (P1b, identity module; 4.5)

| Method and path | Who | Body | Success |
|---|---|---|---|
| `POST /api/auth/session/approval-phone` | the session itself: Bearer access token **and** its refresh cookie | — | 200 the login answer `{ access_token, expires_in, user }` plus `session_class: "APPROVAL_PHONE"`, with a rotated refresh cookie whose `Max-Age` is the new remaining life (up to 7 days) |
| `GET /api/users/:id/sessions` | `users.manage` (Owner) | — | 200 `[{ id, session_class, device_label, push_on, lock_screen_ack, user_agent, created_at, last_used_at, idle_expires_at, absolute_expires_at }]` (active sessions only; never a token or hash) |
| `POST /api/users/:id/sessions/:sessionId/revoke` | `users.manage` (Owner) | — | 204; that session revoked (`REVOKED_BY_OWNER`), its push subscription disabled, audit `SESSION_REVOKED` |

### 8.4 Settings (P1c, `notification.settings`, Owner only)

| Method and path | Body | Success |
|---|---|---|
| `GET /api/notifications/settings` | — | 200 `{ event_types: [{ event_type, label, kind, required_permission, rule: { first_roles, steps: [{ step_no, after_minutes, add_roles, remind_earlier }] } \| null }], health: { events_waiting_over_1_min, events_stuck, pushes_failed_24h, active_devices } }` |
| `PUT /api/notifications/settings/:eventType` | `{ rule: null }` (escalation off) or `{ rule: { first_roles: Role[] \| null, steps: [...] } }` | 200 the event type entry; one `notification_settings_audit` row |

### 8.5 Errors

| Code | When |
|---|---|
| 404 `NOTIFICATION_NOT_FOUND` | unknown id, someone else's, or hidden because the recipient no longer holds its permission (2.4) |
| 429 `TOO_MANY_STREAMS` | not used for the user (the oldest stream is closed instead); answered when one process holds more than `NOTIFICATION_MAX_STREAMS` (default 500) |
| 503 `PUSH_NOT_CONFIGURED` | subscribe or test while the VAPID keys are not set |
| 400 `PUSH_ENDPOINT_NOT_ALLOWED` | the endpoint host is not on `PUSH_ENDPOINT_HOSTS` |
| 404 `PUSH_SUBSCRIPTION_NOT_FOUND` | unknown or someone else's device |
| 429 `PUSH_TEST_TOO_SOON` | a second test within a minute |
| 404 `ACTION_TOKEN_INVALID` / 410 `ACTION_TOKEN_EXPIRED` | lock-screen action with an unknown or expired token |
| 403 `ACTION_TOKEN_DEVICE_MISMATCH` | the token is used from another device or subscription, or the subscription was disabled |
| 401 `SESSION_ENDED` | the approver's session on that phone has ended or was revoked, or the user was deactivated ("Log in on this phone to approve") |
| 409 `NOTIFICATION_CHANGED` | the notification was updated after this push (the person did not see the current lines) |
| 409 `ACTION_TOKEN_REPLACED` | the push was re-sent with a new token after a lost lease; this one was revoked (4.4) |
| 429 `PUSH_ACTION_RATE_LIMITED` | too many lock-screen actions, or too many unknown tokens, from one IP (4.4 step 0); `Retry-After` set |
| 503 `PUSH_ACTION_RETRY` | a database serialization failure or deadlock twice in a row; the token was not used, retry |
| 403 `APPROVAL_PHONE_NOT_ELIGIBLE` | approval-phone request without Owner / Manager role, `requisition.approve`, or an active subscription with the screen-lock tick on this session (4.5) |
| 403 `SESSION_MISMATCH` | the refresh cookie and the access token belong to different sessions |
| 404 `SESSION_NOT_FOUND` | Owner "end session" with an unknown session, or one that is not that user's, or already ended |
| 409 `ITEM_BUSY` | the "Needs approval" setting could not be saved because demands of that item were being saved at the same moment, three times in a row (6.2); try again |
| 404 `EVENT_TYPE_UNKNOWN` / 400 `EVENT_TYPE_NOT_ACTIONABLE` | settings for an unknown or an INFO event type |
| 400 `ESCALATION_STEPS_INVALID` | step times not strictly increasing, a step without roles, more than 3 steps |
| 403 `FORBIDDEN` | settings without `notification.settings` |

All new codes go into `docs/reference/ERROR-CODES.md` through `npm run db:reference`.

---

## 9. Screens

All from the existing design system; English labels on screen, as the rest of the ERP.

| Screen | Where | What it does |
|---|---|---|
| **Bell** (new, every user) | Header, next to the user menu | Badge with the unread count ("9+" above nine). Click → panel: "Needs action" first, then the latest; up to 10 rows with title, body, time ("2 min ago") and the buttons (4.2); resolved rows show the outcome chip instead ("Approved by Ali · 10:42"). Footer: "Mark all read", "See all". A small dot shows when live alerts are paused (3.1) or offline. |
| **Toast** (new) | Bottom right on desktop, top on a phone | A new ACTION notification appears with its buttons and stays until dismissed; INFO disappears after 10 seconds. Optional sound (per device, off by default, set on the phone-notifications page). |
| **Notification centre** (new) | `/notifications` | Tabs **Needs action** (count), **Unread**, **All**. Rows: icon by type, title, body, time, status (open / outcome). Clicking a row opens its record and marks it read. "Load older" pages back beyond 30 days. |
| **Notification page** (new) | `/notifications/:id` | Landing page for a tapped push: the current state of the notification, the outcome if resolved, the buttons if still open (with `?do=approve` it shows the fresh waiting lines and one **Approve** button, 4.2), and "Open demand / transfer / count". |
| **Phone notifications** (new, P1b, every user) | User menu → "Phone notifications" (`/settings/notifications`) | State of this device: On / Off / Blocked in browser settings (with how to unblock) / Not supported / "iPhone: add to Home Screen first, then open it from there". **Turn on** (the browser permission prompt appears only after this tap), **Send test**, **Turn off**. "My devices" list with Turn off for each. Sound for live alerts on this device.<br>For users who can approve demands, there is an extra box under **Turn on** (4.4). Text: "**Approve from the lock screen.** The Approve button on a phone notification works only while you are logged in on this phone. **Your phone must have a screen lock (PIN, pattern or fingerprint). This is the Owner's rule; the ERP cannot check it.** Anyone who holds your unlocked phone, or on some Android phones even the locked phone, may be able to press Approve. Every approval made this way is recorded with this phone's name." Checkbox: "My phone has a screen lock." Without the tick the phone still gets notifications; Approve then opens the app. For an Owner or Manager the box adds: "**Approval phone:** with the tick, this phone stays logged in for up to 12 hours without use (at most 7 days). Untick it, or turn notifications off, and the normal 30-minute logout applies again. An Owner can end this phone's login from Users." Unticking asks for confirmation. On an iPhone the box says lock-screen buttons are not available and approval takes one tap in the app; the tick (and the approval-phone login) is still offered there, because the longer login is what the screen lock protects. |
| **Notification settings** (new, P1c, Owner) | Administration → "Notifications" (`/admin/notifications`) | One card per event type: what it is, who receives it now (required permission, roles that hold it). For actionable types, the escalation rule (owner NQ-3: off until the Owner sets it): first recipients (role checkboxes, default "everyone authorised"), up to 3 steps "after [N] minutes also notify [roles]", "remind earlier recipients" switch; Save. A health panel: events waiting, stuck, failed pushes, devices with push on. |
| **Users** (changed, P1b, Owner) | `/admin/users` → a user → "Devices and logins" | The user's active logins: device name (from the push subscription, else the browser), "Approval phone" badge, notifications on / off, screen-lock tick, last used, logged out at (idle and latest). **End session** on each row (confirmation: "Log this device out now? It also stops its phone notifications."), next to the existing "Revoke all sessions". |
| **Roles & permissions** (changed) | `/admin/permissions` | Note under the matrix: "These permissions also decide who receives notifications: Approve demands → approval alerts; Send from demand → ready-to-send alerts; Minus stock → below-zero and excess alerts; Receive transfers (Kitchen) → arriving transfers; Finalise counts → counts to review." |

---

## 10. Permission codes

- **No new code for receiving notifications.** Recipients are chosen by the codes that already allow the action (6.1: `requisition.approve`, `requisition.fulfil`, `stock.negative.view`, `transfer.receive`, `count.finalise`). An Owner who changes the matrix changes who is told, with no second list to keep in line. Everyone may read their own notifications and manage their own devices.
- **New (P1c):** `notification.settings` — group Administration, label "Notification settings and escalation", **Owner only** (the brief: escalation is "configurable by the Owner", like `users.manage`; whether Owners want to make it grantable can be asked later, as Q-027 did). Requires nothing. Added to `PERMISSION_CATALOG` and ADR-0015's catalog in the same change; not seeded (Owners have every code).
- Escalation never grants anything: every step is filtered by the event's own code (5.1).

---

## 11. Migration plan

### 11.1 Migrations

One migration per slice (two in P1b), timestamped after the current head on main, `202612090050_inventory_kitchen_demand` (S2, merged after S3's `202612090040_inventory_stock_count`). All additive: new tables, columns, indexes, triggers and functions; no existing row changes. The one changed rule is the `user_session` guard of P1b (4.5), which is widened only for the approval-phone class and keeps every ADR-0014 property.

| Migration | Up | Down |
|---|---|---|
| `202612100010_platform_notifications.sql` (P1a) | sequence `outbox_entity_seq`; `outbox_event`, `notification_user_cursor`, `notification`, `notification_action`; `platform_reject_history_mutation()`; the update guards of 2.2 (fixed columns, set-once times, growing `change_seq` / `last_seq`); the no-update / no-delete triggers on `notification_action` | **Refuses** while any row exists in any of the four tables; otherwise drops them and the functions |
| `202612110020_identity_approval_phone_session.sql` (P1b; designed as 202612100030, renumbered after L1) | `user_session` gains `session_class text NOT NULL DEFAULT 'STANDARD'` and `class_changed_at`; `identity_guard_session()` replaced by the 4.5 version (absolute life only goes down except on entering the class, 7-day and 12-hour caps, Owner / Manager role on entry); `identity_audit_event_type_check` re-created with `APPROVAL_PHONE_STARTED`, `APPROVAL_PHONE_ENDED`, `SESSION_REVOKED` added (CHECK widened only) | **Refuses** while any session is `APPROVAL_PHONE` or has `class_changed_at`, or any audit row uses a new event type; otherwise restores the ADR-0014 guard and constraint and drops the columns |
| `202612110030_platform_push.sql` (P1b; designed as 202612100040) | `push_subscription` (with `session_id` → `user_session`, `user_agent`, `lock_screen_ack_at`, the endpoint `CHECK` of 3.2), `push_delivery`, `notification_action_token` (4.4, partial unique live token per delivery) and their guards (no delete; fixed except status fields; token `used_at` / `outcome` / `http_status` / `error_code` set once; `lock_screen_ack_at` may be set and cleared while the subscription is active); `notification_action` gains `subscription_id`, `session_id`, `device_label`, `user_agent` (nullable, additive) | **Refuses** while any row exists in the new tables or any `notification_action` row has a device; otherwise drops them and the added columns |
| `202612100050_platform_notification_escalation.sql` (P1c) | `notification_rule`, `notification_escalation_step` (with the deferred "times increase" check), `notification_escalation_timer`, `notification_settings_audit` (append-only) | **Refuses** while any rule, timer or audit row exists; otherwise drops them |

`notification.settings` is a catalog entry in code, not a seeded row (Owner-only codes are never stored, ADR-0015). Each migration is proved on a disposable PostgreSQL database: fresh run, re-run is a no-op, upgrade from the previous head with demo data, down refused when data exists, clean down when empty, runtime grants applied. **Never on `erp_local` without owner approval.** After upgrading, `runtime-grants.sql` must be re-run (as for S3).

### 11.2 Runtime grants (`backend/scripts/runtime-grants.sql` additions)

```sql
-- P1a
GRANT SELECT, INSERT ON outbox_event, notification_user_cursor, notification, notification_action TO :"runtime_role";
GRANT UPDATE (processed_at, resolved_at, attempts, next_attempt_at, lease_until, last_error) ON outbox_event TO :"runtime_role";
GRANT UPDATE (last_seq) ON notification_user_cursor TO :"runtime_role";
GRANT UPDATE (event_id, entity_seq, title, body, payload, occurrences, escalation_step, change_seq, updated_at,
              read_at, live_delivered_at, acted_at, resolved_at, resolution) ON notification TO :"runtime_role";
GRANT USAGE ON SEQUENCE outbox_entity_seq TO :"runtime_role";
-- P1b: identity (4.5); the guard trigger limits what these columns may become
GRANT UPDATE (session_class, class_changed_at, absolute_expires_at) ON user_session TO :"runtime_role";
-- P1b: push
GRANT SELECT, INSERT ON push_subscription, push_delivery TO :"runtime_role";
GRANT UPDATE (device_label, session_id, user_agent, lock_screen_ack_at, last_success_at, failure_count, disabled_at, disabled_reason) ON push_subscription TO :"runtime_role";
GRANT SELECT, INSERT ON notification_action_token TO :"runtime_role";
GRANT UPDATE (used_at, outcome, http_status, error_code) ON notification_action_token TO :"runtime_role";
GRANT UPDATE (status, attempts, next_attempt_at, lease_until, http_status, sent_at) ON push_delivery TO :"runtime_role";
-- P1c (settings rows are replaced like role_permission, every change audited)
GRANT SELECT, INSERT, DELETE ON notification_rule, notification_escalation_step TO :"runtime_role";
GRANT UPDATE (first_roles, updated_by, updated_at) ON notification_rule TO :"runtime_role";
GRANT SELECT, INSERT ON notification_escalation_timer TO :"runtime_role";
GRANT UPDATE (status, fired_at) ON notification_escalation_timer TO :"runtime_role";
GRANT INSERT ON notification_settings_audit TO :"runtime_role";
```

No `DELETE` or `TRUNCATE` on any notification, outbox, push or timer table, and none on `notification_action`. `LISTEN` / `pg_notify` need no grant. The LISTEN connection uses the same runtime role.

### 11.3 Configuration (`backend/.env`, documented in backend/README.md; no secret in the repository)

| Setting | Default | Meaning |
|---|---|---|
| `NODE_ID` | `main` | home node name (section 7) |
| `NOTIFICATION_WORKER` | `on` | `off` disables the worker in this process |
| `NOTIFICATION_MAX_STREAMS` | 500 | open SSE streams per process |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | none (push off) | P1b; the private key is a secret |
| `PUSH_ENDPOINT_HOSTS` | the four push services of 3.2 | SSRF allow-list |
| `PUSH_ACTION_TOKEN_MINUTES` | 15 | life of a lock-screen action token (4.4); a security setting the Master may show the owner, capped by the push TTL and the session |
| `PUSH_DELAY_SECONDS` | 3 | wait for a live confirmation before pushing |
| `PUSH_ACTION_RATE_PER_MINUTE` | 20 | lock-screen actions per IP per minute per process (4.4 step 0) |
| `PUSH_ACTION_INVALID_PER_10_MIN` | 10 | unknown-token answers per IP in 10 minutes before that IP is refused for 10 minutes |
| `AUTH_APPROVAL_PHONE_IDLE_HOURS` | 12 | approval-phone idle life (owner 15.1; the database refuses more than 12) |
| `AUTH_APPROVAL_PHONE_MAX_DAYS` | 7 | approval-phone absolute life (owner 15.1; the database refuses more than 7) |

The 3 seconds, the TTLs, the retry back-off and the rate limits are technical settings, not business rules; changing them needs no owner decision. The two approval-phone lifetimes are the owner's maximums (15.1): they may be lowered, not raised, without asking him.

---

## 12. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Hand-written Web Push crypto (no `web-push` dependency) | Pushes silently undecryptable | RFC 8291 Appendix A byte-for-byte test, round-trip test, a manual check on a real Android phone and iPhone in P3; fallback: ask the owner for the `web-push` dependency |
| Push needs HTTPS; iOS needs Home Screen install | Phones get no push before P3 hosting; iPhone users who skip "Add to Home Screen" get none | P1b is built and tested on localhost; real-phone acceptance happens with P3; the opt-in page explains the iPhone step |
| No push during an internet outage (platform limit) | A closed app inside the restaurant misses alerts until the line is back | Live stream through the local server (P4); store / kitchen tablets keep the app open with sound, within the 30-minute logout (NQ-7) |
| **Lock-screen approval on a phone held by someone else** (owner NQ-5) | Meat or ghee approved by whoever holds the phone; on some Android phones possibly without unlocking (4.4) | The owner accepted this with safeguards. The token is single-use, exact (the lines and quantities shown), 15 minutes, and bound to the user, session and device. It needs the approver's active session. It needs the screen-lock tick. The device is recorded in the business audit. Session revoke or logout disables it. The phone-lock rule is a policy the ERP cannot verify, and the screen says so. |
| Action token in the push payload | A token copied from the phone could approve | It is encrypted end to end (RFC 8291), approves only the exact stored decision, works once, expires in 15 minutes, needs the device's own endpoint too, and stops working when the session ends |
| Lock-screen approval rarely available because of the 30-minute logout (NQ-7) | The owner expects one-tap approval but often gets "log in on this phone" | Solved by the owner's approval-phone decision (15.1, designed in 4.5); other devices keep the 30-minute rule and the tap-to-open path |
| **Approval phone lost, stolen or handed over** (15.1) | A logged-in Owner / Manager phone stays usable for up to 12 hours without use (at most 7 days): the app is open to whoever holds it, and possibly the lock-screen Approve button | Only Owner / Manager, only with `requisition.approve`, only with an active subscription and the screen-lock tick on that same session (4.5). The class is re-checked at every use and falls back at once when any condition goes. The Owner ends that one device from Users (`REVOKED_BY_OWNER`, subscription disabled). Refresh rotation and reuse detection (ADR-0014) are unchanged, so a copied cookie used twice ends the session. Database caps of 12 h / 7 days. `APPROVAL_PHONE_STARTED` / `_ENDED` / `SESSION_REVOKED` are in the security log. Every lock-screen approval records the device |
| Android lock-screen behaviour differs by phone | Inconsistent experience | Recorded per phone in P3 acceptance; the design is safe in the worst case |
| Idle logout (Q-013 default 30 minutes, kept by NQ-7) pauses the live stream on untouched devices | Tablet left alone stops live alerts | Push keeps working; "paused" indicator |
| Lock-screen and stored text leaking data | Balances or blind-count figures seen by the wrong person | 2.3 allow-list per event type with tests; balances never in any notification; short lock-screen text without item names (NQ-4) |
| Too many alerts (three Owners receive everything at once) | Alert fatigue, ignored notifications | Collapse (2.5), crossing-only minus alerts (6.1), escalation tiers when the Owner switches them on (NQ-2, NQ-3) |
| SSRF through a forged push endpoint | Server makes requests to internal addresses or ports | Host allow-list on the parsed URL with whole-label matching, HTTPS only, default port only, no user name, no IP literal, no redirects, checked again before every send; database `CHECK` as a backstop (3.2) |
| A notification link leading off the ERP | A tap opens a phishing page that looks like the ERP login | `link` must match `^/(?!/)` with a fixed character class, in the database and in zod; links are built only by templates; the service worker checks the resolved origin before opening (2.2, 3.2) |
| Flood of the unauthenticated push-actions route | Database load, token guessing | Per-IP limits before any database work, unknown-token budget, 256-bit tokens (4.4 step 0) |
| Out-of-order processing closes a new need, or an escalation timer adds buttons after a resolve | An approver is not told, or sees an Approve button for something already handled | Per-record `entity_seq` drawn under the record lock; a resolve resolves only lower numbers (2.6); the timer locks the need event first, in resolve's order (5.3) |
| Two approvers tap Approve at the same moment | One of them sees an error | The approval runs under a savepoint inside the token's transaction; the loser gets ALREADY_DONE (4.4 step 7) |
| A producer path that forgets its hook | A person is not told | Integration test per hook (13); lists stay the source of truth (6.2) |
| Lost `NOTIFY` or LISTEN connection | Delay | Polling every 5 s (worker) / 30 s (stream) and catch-up by `change_seq` |
| HTTP/1.1 limit of 6 connections per origin | A seventh tab of the ERP stalls | One stream per tab; HTTP/2 at the P3 proxy; a "one stream shared by all tabs" (BroadcastChannel) improvement later if needed |
| Worker in every API process | Duplicate work | `SKIP LOCKED`, leases, unique indexes; push duplicates collapse by `Topic` / `tag` (5.3) |
| Local server and hosted server on different origins (P4) | Two logins and two subscriptions per phone | Constraint 7.4: same hostname inside and outside |

---

## 13. Slice plan and acceptance criteria

**Prerequisites:** ADR-0019 S2 (kitchen demand, migration `202612090050`) and S3 (counts, `202612090040`) are on main (d61ad34); P1a hooks into their repositories and extends the S2 `ALREADY_DECIDED` body. The Master records the ADR-0014 update of section 16 before P1b starts. The owner answered NQ-1 … NQ-7 (section 15), so no slice waits for a business decision. P1b's real-phone checks wait for P3 HTTPS.

### P1a — Live notifications, bell and centre, first events, in-app Approve / Reject

Scope: migration `202612100010`; `platform/outbox`; `notifications` module (worker, recipient resolution via a new identity method, templates, SSE, REST); producer hooks of 6.2, including the item-setting demand locks; decisions route headers and `ALREADY_DECIDED` body; bell, toast, centre, notification page; matrix note.

Acceptance:
1. Each of the six events (confirmed, NQ-1) is written in the **same transaction** as its business change: a forced rollback of the business call leaves no event (integration test per hook).
2. Recipients are exactly the active users of the branch holding the required code at processing time; the actor is excluded; a Kitchen user gets only events of their kitchen set; a Kitchen context without a link gets nothing; a per-user Block of `requisition.approve` stops approval alerts.
3. A Manager's open app shows a new demand approval in **under one second** after the Kitchen user's save (measured in an integration test from commit to stream write, local database).
4. No notification, stream message or API response contains a balance, book quantity or count difference: a test per event type checks the facts / payload keys against the 2.3 allow-list, and a counter-role test opens every notification endpoint.
5. Stream: refuses without a valid token; closes with `reauth` at token expiry and with `revoked` within 60 s of session revoke or user deactivation; a reconnect with `Last-Event-ID` receives every missed change in order and nothing twice (test with two concurrent worker transactions committing out of start order).
6. Two API processes running the worker process each event exactly once (`processed_at` set once, one notification per recipient); killing one mid-event leaves no partial notifications.
7. Approve from the bell: one tap approves the waiting lines through the normal decisions API; a second tap or a second approver gets the outcome ("Already approved by …") instead of an error; a user whose permission was removed gets 403 and no change; each attempt writes one `notification_action` row with the right outcome; a foreign or wrong `X-Notification-Id` is ignored and does not affect the decision.
8. When one approver acts, every other approver's notification shows the outcome within a second (resolve event), and a need event processed after its resolve event creates nothing.
8a. **Ordering (2.6).** With the worker paused, write need → resolve → need (Q-047 transfer cancel, or the OQ-2 setting) on one demand, then process them in every order (including newest first, and with two processes): the newest need is always open at the end, the older one resolved. Each event's `entity_seq` is drawn under the demand lock (integration test with two concurrent writers on one demand). The `ALREADY_DONE` mapping covers `ALREADY_DECIDED`, `LINE_ALREADY_CLOSED`, `APPROVAL_NOT_NEEDED` and `REQUISITION_STATUS_CONFLICT` (one test each).
8b. **Hooks of S2 as merged:** a Q-047 transfer cancel that reopens a closed waiting line raises `requisition.approval_needed`; switching "Needs approval" off resolves the demands left with no waiting line; a concurrent demand create during the switch makes the item update retry, and after three tries answer `ITEM_BUSY`, with no deadlock.
8c. **Links:** `//evil.example`, `/\evil`, `https://…`, `/a b` and `javascript:…` are refused by the database `CHECK` and by zod; the service worker opens `/notifications` for a forged payload link (unit test of its URL check).
9. Collapse: a second approval need on the same demand updates an unread notification in place, or supersedes a read one; at most one open actionable notification per person, type and record (database index).
10. `notification_action` rejects UPDATE / DELETE / TRUNCATE even for the schema owner; `read_at`, `acted_at`, `resolved_at` cannot be changed once set.
11. Migration proof (11.1); `docs/reference/` regenerated; all existing tests green.

### P1b — Phone push (Web Push, VAPID, no new dependency)

Scope: migrations `202612110020` (identity, 4.5) and `202612110030` (push) (designed as 202612100030 / 0040; renumbered after L1 202612110010, so P1c takes 202612110040+); `notifications/push` (VAPID, RFC 8291 encryption, sender, delivery loop); subscription API; **lock-screen Approve** (action tokens, `POST /api/notifications/push-actions`, identity `resolveSessionById`, `origin` on `RequisitionService.decide()`, 4.4); service worker and manifest; phone-notifications page with the screen-lock acknowledgement; identity hooks that disable subscriptions (deactivate, revoke all, single session revoke, password reset, logout); **approval-phone session class** (4.5: eligibility, `POST /api/auth/session/approval-phone`, fallbacks, Owner "Devices and logins" with End session, guard and audit events); per-IP rate limit on push-actions.

Acceptance:
1. The RFC 8291 Appendix A example is reproduced byte for byte; encrypt → decrypt round trip; the VAPID token verifies with the public key and has `aud`, `exp` ≤ 12 h, `sub`.
2. `package.json` dependencies are unchanged.
3. A subscription to a host outside `PUSH_ENDPOINT_HOSTS`, or not HTTPS, is refused, and so are an explicit non-default port (`:8443`), a user name or password (`https://fcm.googleapis.com@10.0.0.5/…`), an IP literal and a look-alike suffix (`evilpush.services.mozilla.com`); the database `CHECK` refuses `@` and `:` even if the API is bypassed; redirects are not followed (test with a local fake push service allowed only in test configuration).
4. 201 → SENT; 410 → subscription disabled `GONE`; 429 / 500 → retried with back-off; the same endpoint subscribed by another user disables the first; logout, deactivation, revoke-all and password reset disable the user's subscriptions.
5. A notification confirmed live by a visible app within `PUSH_DELAY_SECONDS` is not pushed; a resolved one is not pushed; a lease lost after sending re-sends with the same `Topic`, the service worker shows it once (`tag`), the first token answers `ACTION_TOKEN_REPLACED` and the new one works; at no moment are two unused tokens live for one delivery; a re-send after an APPLIED token is skipped.
6. On Chrome (localhost):
   - turning on;
   - receiving a push with the app closed;
   - **Approve on the notification** approving without opening the app, then the notification changing to "Approved";
   - Reject opening the app at the reason dialog;
   - a stale push showing the outcome.

   Real Android and iPhone checks are listed as **BLOCKED until P3 HTTPS** in the QA report, not PASS. P3 records, for each phone the restaurant uses, whether the Approve button works from the lock screen without unlocking.
7. Without VAPID keys the API starts, push is reported off, and everything in P1a works.
8. **Action token, binding.** The token approves exactly the stored lines and quantities, through `RequisitionService.decide()` with the approver's own context. Each of these is refused, with nothing written to the demand:
   - expired token (`ACTION_TOKEN_EXPIRED`);
   - revoked or idle-expired session, or deactivated user (`SESSION_ENDED`);
   - `requisition.approve` removed by a per-user Block (403, no decision);
   - another device's endpoint, or a disabled subscription (`ACTION_TOKEN_DEVICE_MISMATCH`);
   - a notification updated after the push (`NOTIFICATION_CHANGED`);
   - the lines already decided by someone else (`ALREADY_DONE`, with who decided).
9. **Action token, idempotent and single-use.** Two concurrent redemptions of one token and a replay after success give one decision and the same answer (integration test with two connections). **Two tokens of two approvers redeemed at the same moment** give one APPLIED and one 200 ALREADY_DONE, never a 5xx (integration test with two connections; also with a forced unique violation and a forced `40P01` inside the savepoint, which must leave the outer transaction usable, or roll back with the token unused and `PUSH_ACTION_RETRY`). The token cannot be used on any other route. The database holds only its hash, and no API response or log contains it.
9a. **Rate limit.** Request 21 within a minute from one IP gets 429 `PUSH_ACTION_RATE_LIMITED` with `Retry-After` and does not touch the token; 11 unknown tokens in 10 minutes block that IP; another IP is unaffected.
10. **Audit.** Every lock-screen attempt writes one `notification_action` row with channel `LOCK_SCREEN`, subscription, session, device label and user agent. An applied one also has `via` in `stock_requisition_audit.after_data`, written in the same transaction as the decision, and the demand detail shows "from phone notification (<device>)".
11. **When the button is offered.** It is never offered on a device without the screen-lock acknowledgement, when the bound session is no longer active at send time, for more than 10 waiting lines, or on iOS. Those pushes open the app instead.
12. The Phone notifications screen shows the 4.4 text, including that the screen-lock rule cannot be checked by the ERP.
13. **Approval-phone session (4.5).**
    - Granted only to an Owner or Manager holding `requisition.approve`, with an active subscription and the tick on that session; refused (`APPROVAL_PHONE_NOT_ELIGIBLE`) for a Store Keeper, a Kitchen user, a Manager with `requisition.approve` blocked, no subscription, no tick, or another session's subscription; `SESSION_MISMATCH` when cookie and token differ.
    - After the grant: the refresh cookie's `Max-Age` covers the new life; the session survives 11 hours idle and ends after 12; it ends 7 days after login even if used; refresh rotation, the 30-second grace and reuse detection behave exactly as for a standard session (the ADR-0014 tests re-run on an approval-phone session).
    - Fallback in the same transaction, with `APPROVAL_PHONE_ENDED` and the right reason, for: subscription turned off, logout, `GONE`, `REPLACED`, tick removed, subscription moved to a newer login, role changed, `requisition.approve` removed by the matrix and by a per-user Block; a phone idle for more than 30 minutes, or logged in more than 12 hours ago, then gets 401 on its next request; the per-use backstop catches an ineligible session whose eager fallback was skipped (test by changing the data directly).
    - The guard refuses: raising `absolute_expires_at` without entering the class, entering it beyond `created_at + 7 days` or idle beyond `last_used_at + 12 hours`, entering it for a Store Keeper.
    - Owner **End session** of one device: that device's next request gets 401, its stream closes within 60 seconds, its action tokens answer `SESSION_ENDED`, its subscription is disabled, other devices of the user are untouched; `SESSION_REVOKED` is audited; a non-Owner gets 403 and another user's session id 404.

### P1c — Escalation (owner NQ-3: build it, starting switched off)

Scope: migration `202612100050`; `notification.settings`; settings API and screen; timers in the worker; health panel.

Acceptance:
1. With no rule, behaviour is exactly P1a (everyone authorised at once).
2. With "first: Managers; after N minutes: Owners", a demand not decided in N minutes reaches the Owners (and reminds Managers if set); deciding before N cancels the step; nobody without `requisition.approve` is ever notified.
3. Timers fire once with two worker processes; due times use the database clock.
3a. A resolve and a due timer of the same need event, started together in every order (two connections, pausing each after its first lock): no notification created by the timer is left open with buttons after the resolve commits; no deadlock.
4. Only Owners can read or change the settings; every change writes a settings audit row with before and after; invalid steps are refused.
5. Migration proof as in P1a.

### Later (not P1)

- WhatsApp / SMS adapter (3.3), after the store pilot (owner NQ-6).
- Events of POS, Purchaser, Delivery modules, added by those modules through the same outbox.
- P4 work listed in section 7.

---

## 14. Owner questions

**All answered on 2026-12-09 (section 15).** Every answer was the recommendation, except **NQ-5**: the owner chose (a), approve directly from the lock screen (worked in as 4.4). The table below is kept as asked. **NQ-1, NQ-2, NQ-3 and NQ-6 are the ADR-0020 D-03 items marked PROPOSED** and need confirmation; NQ-4, NQ-5 and NQ-7 are new business choices raised by this design.

| # | Question (plain words) | Options | Recommendation | Blocks |
|---|---|---|---|---|
| NQ-1 (PROPOSED item) | Which events send a notification first, and to whom? Proposed six: approval needed (to approvers), demand ready to send (Store Keeper), stock went below zero (minus-list people), more received than sent (minus-list people), transfer coming to a kitchen (that kitchen's login only), count submitted for review (finalisers). "New order / order ready / rider assigned" come with POS and Delivery. | confirm, remove some, add others | **Confirm all six as listed.** Minus alert only when a balance first goes below zero, not for every further movement. | P1a merge |
| NQ-2 (PROPOSED item) | When a demand needs approval, who gets it **first**? | (a) every authorised person at once (Managers and all three Owners); (b) Managers first, Owners only if nobody acts in time | **(a) for now** — your words were "fauran authorize person ke paas". You can switch to (b) later from the Notifications settings screen without new work, once P1c is built. | P1c only |
| NQ-3 (PROPOSED item) | Do you want **escalation** ("if nobody acts in N minutes, also tell …")? If yes, for which events, after how many minutes, and to whom? | build it (P1c) / not now | **Build it, starting switched off**; you set the minutes and people on the settings screen for "approval needed" first. We do not choose the minutes for you. | P1c |
| NQ-4 | What may a phone's **lock screen** show? | (a) full: items and quantities ("Chicken 12 kg, Mutton 5 kg"); (b) short: "REQ-000042 Upper Kitchen: 2 items need approval" | **(b) short** — anyone near the phone can read a lock screen; the details appear one tap later. Stock balances are never shown either way. | P1b |
| NQ-5 | **Approve from a phone notification:** directly on the lock screen, or open the app and tap Approve once? | (a) directly; (b) open, then one tap | **(b)** — a lock-screen button would let anyone holding the phone approve meat or ghee; (b) still takes about two seconds and uses the person's own login. | P1b |
| NQ-6 (PROPOSED item) | **WhatsApp / SMS** for urgent alerts? It costs money per message and needs a provider. | now / later / never | **Later**: start with app + phone notifications; decide after the store pilot if anything was missed. P1 only keeps the door open. | nothing in P1 |
| NQ-7 | **Internet down:** phones with the app closed get nothing until the line is back (a phone-system limit). Store and kitchen tablets can keep the ERP open on WiFi to get live alerts with sound — but today a login ends after 30 minutes without use (Q-013). Should those tablets stay logged in? | (a) keep the 30-minute logout everywhere; (b) store / kitchen tablets stay logged in during the shift | **(a) for the pilot**, decided together with Q-013; phone notifications still arrive while the internet works. Revisit with P4. | nothing in P1 (P4 / Q-013) |

Not asked (technical, decided in this design): SSE instead of WebSocket; Web Push with `node:crypto` (no new dependency); the outbox and worker in PostgreSQL; collapse and dedupe; nothing deleted; actor not notified of their own action; the 3-second push delay, TTLs and retries.

## 15. Owner answers (2026-12-09, Asia/Karachi ~18:20, question form)

| # | Answer |
|---|---|
| NQ-1 | Confirmed: the six first events as listed (minus alert only when a balance first goes below zero). |
| NQ-2 | (a) every authorised person at once. |
| NQ-3 | Build escalation, starting switched off; the Owner sets minutes and people on the settings screen. |
| NQ-4 | (b) short text on the lock screen; details one tap later. |
| NQ-5 | **(a) approve directly from the lock-screen notification**, with the owner-accepted safeguards: only on a phone where the approver's own login is active (the push subscription belongs to that user and session), the phone must have its own PIN / fingerprint lock (an Owner policy — a web app cannot verify it), and every such approval is recorded as "from notification" with the device. |
| NQ-6 | WhatsApp / SMS later (after the store pilot). |
| NQ-7 | (a) keep the 30-minute logout everywhere for the pilot; revisit with P4 / Q-013. |

### 15.1 Owner answer: phone session for approvers (2026-12-09, ~19:00)

NQ-8 (raised by section 4.4: lock-screen Approve needs a live session): **longer login on approval phones**. Only Owner / Manager phones with notifications switched on ("approval phones") keep the session for up to **12 hours of inactivity, at most 7 days**; the Owner can end any phone's session at once from Users. All other devices keep the 30-minute rule (NQ-7, Q-013). Implementation: a per-device session class set when the user enables push on that phone, audited; the refresh-token rules of ADR-0014 (rotation, reuse detection, password change) apply unchanged. **Designed in 4.5**; the proposed ADR-0014 text is section 16.

## 16. Proposed ADR-0014 update (for the Master to record)

Text below is ready to append to [ADR-0014](../decisions/ADR-0014-identity-login-sessions.md). It records the owner's decision of 15.1 and the design of 4.5. Recording it is the Master's job; this design does not edit the ADR.

> ### Update 2026-12-09 (Q-044 / NQ-8): approval-phone sessions
>
> - **Owner's decision (2026-12-09, ~19:00, recorded in phase-p1-notifications-design.md §15.1):** Owner / Manager phones with notifications switched on ("approval phones") keep the session for up to 12 hours of inactivity and at most 7 days. The Owner can end any phone's session at once from Users. All other devices keep the 30-minute idle / 12-hour rule (Q-013 defaults, kept by NQ-7). The refresh-token rules of this ADR apply unchanged.
> - **Session class.** `user_session.session_class` is `STANDARD` (default) or `APPROVAL_PHONE`, set only by the server. A session is `APPROVAL_PHONE` only while **all** of these hold:
>   - the user is active, needs no password change, and has the role `OWNER` or `MANAGER`;
>   - the user's effective permissions include `requisition.approve`;
>   - an active push subscription bound to **this** session has the screen-lock acknowledgement.
>
>   The class is granted by `POST /api/auth/session/approval-phone`, which needs the access token and the same session's refresh cookie, and rotates the refresh token so that the cookie gets the longer `Max-Age`.
> - **Lifetimes.** `APPROVAL_PHONE`: idle 12 hours (`AUTH_APPROVAL_PHONE_IDLE_HOURS`), absolute 7 days from login (`AUTH_APPROVAL_PHONE_MAX_DAYS`). Both may be set lower, never higher; the database enforces the maximums. Access token 15 minutes, rotation on every refresh, 30-second grace, reuse detection (revokes the whole session), and rotation without grace on password change are **unchanged**.
> - **Fallback.** When any condition stops holding (subscription disabled or moved to another login, acknowledgement removed, role or permission changed), the session returns to `STANDARD` in the same transaction: idle becomes at most last use + 30 minutes and absolute at most login + 12 hours, so it ends at once if the standard rule would already have ended it. Every refresh, touch and lock-screen action re-checks eligibility as a backstop.
> - **Owner control.** `GET /api/users/:id/sessions` and `POST /api/users/:id/sessions/:sessionId/revoke` (`users.manage`) list a user's logins and end one device's session (`REVOKED_BY_OWNER`; its push subscription is disabled). "Revoke all sessions" stays.
> - **Security log.** New `identity_audit` event types: `APPROVAL_PHONE_STARTED`, `APPROVAL_PHONE_ENDED` (with the reason), `SESSION_REVOKED` (a single session ended by an Owner). No token or hash is ever logged.
> - **Database.** Migration `202612110020_identity_approval_phone_session` adds the class columns. It changes the session guard as follows:
>   - `absolute_expires_at` may only go down, except when a session enters `APPROVAL_PHONE`, and then never beyond login + 7 days;
>   - an `APPROVAL_PHONE` session's idle expiry may never be later than last use + 12 hours;
>   - only an Owner or Manager may enter the class.
>
>   The runtime role gets `UPDATE (session_class, class_changed_at, absolute_expires_at)` on `user_session`. The down migration refuses while any session has ever been an approval phone.
> - **Accepted risk.** A web app cannot check that the phone has a screen lock, so the acknowledgement is a promise (Owner policy, NQ-5). A lost approval phone stays logged in until it has been unused for 12 hours, until 7 days after login, or until an Owner ends it from Users.
