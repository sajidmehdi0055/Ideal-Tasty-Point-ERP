# Notifications API contract (ADR-0020 D-03, slice P1a)

Status: implemented on branch `feat/notifications-p1a` (migration `202612100010_platform_notifications`).
Design: [phase-p1-notifications-design.md](phase-p1-notifications-design.md) revision 3 (2, 3.1, 4.1 – 4.3, 6, 8.1, 8.2, 9, 11, 13 P1a). Owner answers NQ-1 … NQ-7 (design section 15). Phone push (P1b) and escalation (P1c) are not in this slice; their tables and routes come with them.

All bodies are JSON. Errors keep the usual shape `{ "error": CODE, "message": "…", …details }`; `400 VALIDATION_ERROR` carries `issues`. Every route needs a logged-in user (`401 UNAUTHENTICATED`, `403 PASSWORD_CHANGE_REQUIRED`) and no permission code of its own: a user only ever reaches **their own** notifications, and only those whose required permission they still hold (and, for a Kitchen user, of their kitchen set). Anything else answers `404 NOTIFICATION_NOT_FOUND`. At most 100 ids per request.

## Events and recipients (owner NQ-1, NQ-2)

| Event | Kind, buttons | Recipients (read when the event is processed) | Opens | Resolved by |
|---|---|---|---|---|
| `requisition.approval_needed` | ACTION, Approve / Reject (≤ 10 waiting lines; more → "Open" only) | `requisition.approve`; Kitchen users only for their kitchen | `/stock/demands/:id` | no line needs approval any more |
| `requisition.ready_to_send` | ACTION, no buttons | `requisition.fulfil` | `/stock/demands/:id` | nothing left that can be sent |
| `stock.went_negative` | INFO | `stock.negative.view` | `/stock/negative` | — |
| `transfer.excess_received` | INFO | `stock.negative.view` | `/transfers?open=:id` | — |
| `transfer.arrived` | ACTION, no buttons | `transfer.receive`, **only Kitchen users linked to that kitchen** | `/transfers?open=:id` | received or cancelled |
| `count.submitted` | ACTION, no buttons | `count.finalise` | `/stock/counts/:id` | finalised, sent back or cancelled |

- Recipients are the **active** users of the event's branch whose effective permissions (ADR-0015, same rule as login) hold the code, at processing time; the person who caused the event is never told. Everyone authorised is told at once (NQ-2).
- An event is written in the **same transaction** as the business change (transactional outbox, `outbox_event`); a rolled-back change leaves no event.
- **Privacy (design 2.3):** facts, texts, payloads and resolutions hold ids, document numbers, item code / name, location names, units, document quantities (requested, sent, received), people's names, times and line counts. **Never** balances, book quantities, counted quantities, count differences, prices or typed reasons. `stock.went_negative` is raised only when a balance crosses from zero or above to below zero. Texts are short (lock-screen safe, NQ-4).
- **Collapse:** one open actionable notification per person, type and record. A newer version of the same need updates an unread one in place (`occurrences` + 1) or, if it was read (or its buttons change), resolves it as `SUPERSEDED` and adds a fresh unread one.
- **Resolve order:** each event of a record carries `entity_seq`, drawn under the record's lock; a resolve event resolves only older needs, so a need that came back later (Q-047 transfer cancel, the "Needs approval" setting) stays open.

## Notification object

```json
{ "id": "…", "seq": 1842, "event_type": "requisition.approval_needed", "kind": "ACTION",
  "title": "Approval needed: REQ-000042 (Upper Kitchen)", "body": "2 items waiting · by Upper Kitchen Login",
  "link": "/stock/demands/…", "actions": ["APPROVE", "REJECT"], "entity_type": "REQUISITION", "entity_id": "…",
  "payload": { "requisition_number": "REQ-000042", "kitchen_name": "Upper Kitchen", "created_by_name": "…", "needed_by": null,
               "waiting_count": 2, "waiting_lines": [{ "line_id": "…", "item_code": "ITM-000001", "item_name": "Chicken", "requested_quantity": "12", "unit": "kg" }] },
  "occurrences": 1, "escalation_step": 0, "created_at": "…", "updated_at": "…",
  "read_at": null, "acted_at": null, "resolved_at": null, "resolution": null }
```

`seq` is the per-user change number (the stream id). A resolved notification has `"actions": []` and `"resolution": { "outcome", "by_name", "at" }`; outcomes `APPROVED`, `REJECTED`, `MIXED`, `NOT_NEEDED`, `SENT`, `CLOSED`, `CANCELLED`, `RECEIVED`, `SENT_BACK`, `FINALISED`, `SUPERSEDED`. `link` is always an in-app path matching `^/(?!/)[A-Za-z0-9/_?=&.-]*$` (database CHECK and zod).

## Endpoints

| Method and path | Body / query | Success |
|---|---|---|
| `GET /api/notifications` | `?filter=all\|unread\|action` (default `all`; `action` = ACTION and not resolved), `?before_id=` (paging, newest first), `?limit=` 1–100 (default 50), `?days=` (default 30) | 200 `{ items, unread_count, action_count, last_seq, node }` |
| `GET /api/notifications/:id` | — | 200 `Notification` |
| `GET /api/notifications/stream` | header `Authorization: Bearer …`; optional `Last-Event-ID: v1:<node>:<seq>` | 200 `text/event-stream` (below) |
| `POST /api/notifications/read` | `{ ids: uuid[] }` or `{ all: true }` | 200 `{ unread_count }`; sets `read_at` once, with a new `seq` so other devices update; `404` if an id is not the caller's |
| `POST /api/notifications/delivered` | `{ ids: uuid[] }` — sent only by a visible page | 204; sets `live_delivered_at` (used by P1b to skip the phone push) |

### Stream (`GET /api/notifications/stream`)

Read with `fetch()` (the browser `EventSource` cannot send the Authorization header; no token in the URL). Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`. The response is written to the raw socket, so no response hook (ETag, compression) ever touches it.

| Event | Data | When |
|---|---|---|
| `hello` | `{ node, last_seq, unread_count, action_count }` | first message |
| `notification` (`id: v1:<node>:<seq>`) | the notification object | created or changed (new, updated, read elsewhere, acted on, resolved) |
| `reset` | `{}` | `Last-Event-ID` of another node, malformed, or more than 200 changes behind: reload the list |
| `reauth` | `{}` | the access token expired; the stream closes. Refresh only if the person used the page since; otherwise show "Live alerts paused" |
| `revoked` | `{}` | the session ended or the user was deactivated (checked every 60 s without touching the session); the stream closes |
| `: ping` | — | every 25 s |

Catch-up: with `Last-Event-ID` the server sends, in order, every change of the caller's own rows after that `seq` (gap-free per user), then live changes. At most 5 streams per user per process (the oldest is closed); `429 TOO_MANY_STREAMS` above `NOTIFICATION_MAX_STREAMS` per process. An open stream never extends the session (idle logout, ADR-0014, NQ-7).

## Approve / Reject from a notification (changed S2 route)

The buttons call the normal `POST /api/inventory/requisitions/:id/decisions` (all its checks apply). Added in P1a:

- Optional headers `X-Notification-Id: <uuid>` and `X-Notification-Channel: LIVE | CENTRE | PUSH`. After the response one `notification_action` row is written (outcome `APPLIED` for 2xx and `acted_at` set; `ALREADY_DONE` for the four answers below; `REFUSED` for any other error), only if the notification is the caller's and points to the same demand; otherwise the headers are ignored. The business answer never changes.
- **Lock order** (fix of 2026-12-10, after a deadlock found by QA): every transaction that locks a notification row — the worker, mark-read, mark-delivered and this action record — takes the users' cursors first (user-id order), then the notification rows, and only then inserts rows that reference a notification (`notification_action`, whose foreign key locks its notification). Recording the action is retried on a deadlock or serialization failure (3 attempts); only after that is `NOTIFICATION_ACTION_NOT_RECORDED` logged.
- `409 ALREADY_DECIDED` now carries `lines: [{ line_id, decision: "APPROVE" | "REJECT", approved_quantity, decided_by_name, decided_at }]` — the existing decisions of the requested lines.
- "Already handled" answers, shown as the outcome, never as an error: `409 ALREADY_DECIDED` ("Already approved by Ali · 10:42", or just "Approved" for the person's own retry), `409 LINE_ALREADY_CLOSED` ("Line closed by the store"), `409 APPROVAL_NOT_NEEDED` ("No longer needs approval"), `409 REQUISITION_STATUS_CONFLICT` ("Demand cancelled / sent / closed").

## Item setting (changed S2 route)

`PATCH /api/inventory/items/:id` with a changed `needs_kitchen_approval` now locks the affected open demands first (S2 lock order) so their events are numbered under each demand's lock. If a demand of that item was saved at the same moment, or a lock is not free within 1 second, the change is retried; after three tries (a few seconds at most) it answers **`409 ITEM_BUSY`** ("Demands are being saved for this item; try again"). Nothing is saved then.

## Settings (`backend/.env`, technical, not business rules)

| Setting | Default | Meaning |
|---|---|---|
| `NODE_ID` | `main` | home node of records created here (P4) |
| `NOTIFICATION_WORKER` | `on` | `off`: this process does not process the outbox (streams still work) |
| `NOTIFICATION_MAX_STREAMS` | `500` | open streams per process |

## Errors

| Code | When |
|---|---|
| `404 NOTIFICATION_NOT_FOUND` | unknown id, someone else's, or hidden because the permission or kitchen scope is gone |
| `429 TOO_MANY_STREAMS` | more open streams than `NOTIFICATION_MAX_STREAMS` in one process |
| `409 ITEM_BUSY` | the approval setting could not be saved three times in a row because demands of that item were being saved |
