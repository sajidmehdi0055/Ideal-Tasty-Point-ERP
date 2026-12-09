# Live data events contract (ADR-0021 D-02, slice L1)

Status: implemented on branch `feat/live-data-l1` (migration `202612110010_platform_live_data`).
Design: [live-data-events-design.md](live-data-events-design.md) (sections 3–8, 12, 13, 16 L1). Builds on the P1a stream ([notifications-p1a-contract.md](notifications-p1a-contract.md)) and the batch 2 list rows ([perf-batch-2-contract.md](perf-batch-2-contract.md)).

L1 covers **transfers and kitchen demands**. Counts and stock positions (COUNT, STOCK_POSITION) come with L2; the server ignores those topics until then.

## REST: `live_version` (additive)

Every transfer and demand answer now carries `live_version`, a decimal string (a bigint, like other sequence numbers):

- `GET /api/inventory/transfers` rows, `GET /api/inventory/transfers/:id`, and the answers of send, receive and cancel;
- `GET /api/inventory/requisitions` rows, `GET /api/inventory/requisitions/:id`, and the answers of create, decide, send, close lines and cancel.

It grows on every committed change of the record (drawn from `outbox_entity_seq` under the record's lock) and never goes down. A client keeps per row the highest `live_version` it has shown, whatever brought it (list, own save, refetch, event), and **drops anything not newer**. Compare as integers (`BigInt`), not as strings. Versions are comparable only within one node (`NODE_ID`).

## Stream: `GET /api/notifications/stream`

Same route, auth and behaviour as P1a. Live data is opt-in per stream:

| Request header | Meaning |
|---|---|
| `X-Live-Topics: TRANSFER,REQUISITION` | Types the app may show. Unknown names are ignored. The server keeps only the types whose view permission the user holds now: TRANSFER needs `transfer.view`, REQUISITION `requisition.view`. |
| `Last-Event-ID: v2:<node>:<notification seq>:<data seq>` | Resume both notifications and data. A v1 id (`v1:<node>:<seq>`) resumes notifications only and starts data from now with a `data_reset`. |

**Without `X-Live-Topics` nothing changes**: no `data` / `data_reset`, `hello` without `data_seq` / `topics`, v1 ids (P1a clients are unchanged).

### Messages added (only for streams with accepted topics)

| Event | `id` | `data` |
|---|---|---|
| `hello` | — | P1a fields plus `data_seq` (the branch's latest data seq) and `topics` (the accepted list; may be empty) |
| `data` | `v2:<node>:<n>:<d>` | `{ "type": "TRANSFER", "id": "…", "version": "1234", "op": "UPSERT", "fields": { …list row… } }` |
| `data_reset` | `v2:<node>:<n>:<d>` | `{ "types": ["TRANSFER"] }`: changes of these types may have been missed; reload the visible page with the current filters (one request, from the first page) |

With topics accepted, `notification` messages also carry v2 ids, so the last id seen always resumes both. `reset` (notifications) has no id: the client keeps its data seq and takes the notification seq from `hello`.

### Fields: exactly the list row (strict schemas)

| Type | `fields` (and nothing else) |
|---|---|
| TRANSFER | `id`, `transfer_number`, `status`, `from_location_id`, `from_location_name`, `to_location_id`, `to_location_name`, `requisition_number`, `line_count`, `created_at`, `updated_at`, `live_version` |
| REQUISITION | `id`, `requisition_number`, `status`, `kitchen_location_id`, `kitchen_location_name`, `needed_by`, `line_count`, `lines_waiting`, `lines_ready`, `created_by`, `created_by_name`, `created_at`, `updated_at`, `live_version` |

No quantities, balances, prices or reasons. The rows equal the list APIs' rows (built from the save's answer, or by `transferRowsByIds` / `requisitionRowsByIds` where no answer is at hand, e.g. the item setting) and validated by strict zod schemas (`src/inventory/domain/live-rows.ts`); an unknown key fails the business call in tests and production. `created_by` is included because the list row has it (the Cancel rule for creators); it is a user id, not personal data beyond what the list already shows.

### Who receives what (send-time filter, `src/platform/live/visibility.ts`)

A change is sent to a stream only when, **at send time**: same branch; the type is among the stream's topics; the user holds the type's view permission in the stream's current access (re-read on every identity change, see below); for a Kitchen user, the change touches their kitchen set (transfer: from or to location; demand: its kitchen), failing closed when the set is empty. The topics are recomputed from the request's `X-Live-Topics` on every re-check: a lost view permission drops its type at once (sending checks it too); a granted one adds its type without reconnecting, with a `data_reset` for the added types.

### Delivery, catch-up, limits

- **Order:** each branch has a gap-free data seq drawn last in the business transaction under the branch counter's lock (`data_change_cursor`), so seqs become visible in commit order; a stream that has sent up to N never misses a later commit ≤ N.
- **One row per record:** `data_change` keeps the latest change of each record (`(branch, type, key)` primary key). Catch-up from the table therefore gives each changed record **once, at its latest version**. Within one delivery round the hub also sends each record only once (collapse).
- **Catch-up after reconnect:** from the v2 id's data seq, up to `LIVE_CATCH_UP_LIMIT` changes; beyond it, or for another node, a malformed id or a seq ahead of the server: `data_reset` for all topics.
- **Caps per stream:** more than `LIVE_RESET_THRESHOLD` changes of one type in one round, or more than `LIVE_MAX_EVENTS_PER_SECOND` events in a second, put the type on hold for the rest of that one-second window: no more events of it, and **one** `data_reset` for every held type at the end of the window (after all its changes, so the reload covers them). A flood therefore gives at most one reset per stream per second, and the browser debounces the reload (500 ms after the last reset).
- Data events never touch the session and never count as activity.

### `identity_changed`: access changes close streams within 1 second

Identity writes send `NOTIFY identity_changed` in their own transaction (delivered at commit) with `user:<id>`, `role:<ROLE>` or `session:<id>`. Every API process re-checks the matching streams at once (no 60-second wait), for notifications **and** data:

| Change | Payload | Effect |
|---|---|---|
| Owner ends a session; logout | `session:<id>` | that session's streams get `revoked` |
| Revoke all sessions; password change or reset; account lock or deactivation | `user:<id>` | every stream of the user is re-checked; revoked sessions get `revoked`, the others stay |
| Role, Kitchen link, per-user permission (Allow / Block) | `user:<id>` | access, topics and the Kitchen set are re-read; a removed view permission stops that type at once, a granted one adds it (`data_reset` for it) |
| Role permission matrix | `role:<ROLE>` | every stream of that role is re-checked |

## Frontend

- `frontend/src/lib/live.ts`: `useLiveRows(type, { onData, onReset })`, `isNewer`, `applyLiveRow`, `LiveRowMemo`, `matchesSearch`. The one stream (`features/notifications/stream.ts`) sends `X-Live-Topics: TRANSFER,REQUISITION` and keeps the v2 cursor.
- Row rules (design 7.3): a newer row replaces the shown one; a row that no longer fits the tab / filter / search leaves; a new row that fits and sorts inside the loaded rows is inserted at its place (newest first); beyond the loaded rows it is ignored ("Load more" brings it); a list answer older than an event already applied keeps the event's row.
- **Transfers** (`/transfers`): rows and tiles patch in place. Tile counts move from the known previous status; a transfer the screen never saw is new when `created_at = updated_at`, otherwise it was in transit (transfers only leave SENT). The open detail (incl. `?open=`) refetches its one transfer 300 ms after a newer event. An open Receive / Cancel form is not changed: a bar "Changed by someone else — reload" reads the one transfer again (a final transfer closes the form with a message). A `409` reads the one transfer again instead of the list.
- **Demands** (`/stock/demands`): rows patch, move between tabs and appear on top; tab counts follow for demands the screen knows and for new ones. A change of a demand the screen never saw (not loaded, not new) leaves the counts until the next page load.
- **Demand detail** (`/stock/demands/:id`): refetches its one demand 300 ms after a newer REQUISITION event; its sent transfers' status patches from TRANSFER events; an open Approve / Send / Close / Cancel form gets the bar instead, and "Reload" shows a fresh form on fresh data.
- `data_reset` reloads the visible page (list) or the record (detail).

## Settings (`backend/.env`, technical)

| Setting | Default | Meaning |
|---|---|---|
| `LIVE_MAX_EVENTS_PER_SECOND` | 50 | per stream; the excess becomes one `data_reset` at the end of the second |
| `LIVE_RESET_THRESHOLD` | 200 | changes of one type in one round above this → `data_reset` for that type |
| `LIVE_CATCH_UP_LIMIT` | 500 | missed changes after a reconnect above this → `data_reset` |
| `LIVE_RING_SIZE` | 2000 | recent changes kept in memory per branch and process |

## Database (migration `202612110010_platform_live_data`, additive)

- `live_version bigint NOT NULL DEFAULT 0` on `stock_transfer`, `stock_requisition`, `stock_count` (COUNT is written from L2).
- The three header guards get a first block: when `live_version` changes it must grow and **nothing else** may change (`to_jsonb(NEW) - 'live_version'` compared with OLD), so a bump can never alter a final record; any other update follows the existing rules unchanged.
- `data_change_cursor (branch_id, last_seq)`: last_seq only grows; `data_change (branch_id, entity_type, entity_key, seq UNIQUE per branch, location_ids, view_permission, live_version, op, fields, home_node, changed_at)`: branch, type and key fixed, seq and live_version only grow. No DELETE / TRUNCATE on either (triggers, also for the owner).
- Writer (`src/platform/outbox/data-change-writer.ts`): called at the end of the business method, after the business writes; refuses any record this transaction has not locked (`DATA_CHANGE_RECORD_NOT_LOCKED`, a programming error) and locks with `FOR UPDATE NOWAIT` as a backstop; bumps `live_version`, draws the seqs, upserts the rows and `NOTIFY data_change` with the branch id, all in **one** named statement. The list row of a change is built from the save's own answer (same columns and rules as the list SQL, compared by a test for every route), so a save runs no list query.
- Down refuses while any data change or non-zero `live_version` exists; otherwise it restores the previous guards and drops the tables and columns.
- Runtime grants (re-run `scripts/runtime-grants.sql`): `SELECT, INSERT` and column `UPDATE` on `data_change`, `data_change_cursor`; `UPDATE (live_version)` on the three headers. **Without them every transfer and demand change fails** with a permission error.

## Save time (acceptance 6, measured 2026-12-10)

`backend/scripts/perf/time-live-saves.mjs` against the main build (9648e09) and the L1 build, each on its own fresh `_test` database with the demo data, alternating, localhost, HTTP incl. COMMIT. Median of the per-round p95 over 4 rounds × 60 saves (ms):

| Route | main | L1 |
|---|---:|---:|
| Transfer send, 2 lines | 33.8 | 37.8 |
| Transfer receive, 2 lines | 29.0 | 28.9 |
| Transfer cancel | 27.8 | 28.7 |
| Demand create, 3 lines | 28.5 | 28.6 |
| Demand decide | 33.4 | 31.1 |
| Demand send, 3 lines | 53.1 | 52.2 |
| Demand close lines (3 × 150 saves) | 35.6 | 37.2 |
| Demand cancel | 23.7 | 24.5 |

The writer statement alone: about 1.1 ms p50. Commit → open stream: p95 about 11 ms (integration test); a send on one browser shows on the other's Transfers list in about 120 ms, with no list request.
