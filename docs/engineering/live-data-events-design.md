# Live data events design (ADR-0021 D-02)

Date: 2026-12-09. Author: Architect / Database (design only, no code). Branch: `docs/live-data-events` (from main 145db6a).
Status: **DRAFT design for the Master.** Nothing here is built or migrated. No owner question is open (section 14).

Contents: 1 Scope and sources · 2 Choices in one screen · 3 Data model · 4 Producing changes · 5 Who receives what · 6 The stream · 7 Screens: subscribe and patch rows · 8 Volume control and cost · 9 First screens · 10 Speed batch 2 · 11 Local server and sync (P4) · 12 API and contract changes · 13 Migration, grants, settings · 14 Risks and open points · 15 Tests · 16 Slice plan and acceptance criteria

## 1. Scope and sources

**The owner's instruction** ([ADR-0021](../decisions/ADR-0021-speed-first.md), 2026-12-09): "screenen bhi poori load na hon. Jo data badle wahi screen pe load ho". D-01.1: never reload a whole screen for a change; other users' changes arrive as small live events and update only the rows they concern. **D-02:** the notifications live channel (P1, SSE) also carries data-change events: entity type, id, version, branch and minimal fields. They are filtered by the same permission and scope rules as the APIs (Kitchen scope, blind count, `stock.view`). Screens subscribe to what they show, patch rows in place, and catch up from the last event id after a reconnect. D-03 target: a live update reaches an open app on the restaurant WiFi in **under 1 second**.

**Built on (main 145db6a):**
- P1a notifications ([notifications-p1a-contract.md](notifications-p1a-contract.md), [phase-p1-notifications-design.md](phase-p1-notifications-design.md) revision 3):
  - the transactional outbox, `platform/outbox/outbox-writer.ts`, with `entity_seq` drawn under the record's lock;
  - the SSE stream `GET /api/notifications/stream`, read with `fetch()`, with ids `v1:<node>:<seq>`, catch-up, `reset` / `reauth` / `revoked`, a 60-second re-check and no session touch;
  - `PgChannelListener` (one `LISTEN` connection per process) and `NotificationStreamHub`.
  - Design 3.1 already reserved room for this: open message types, a versioned id (`v2:<node>:<seq>:<data seq>`), and a second `LISTEN` channel.
- Speed batch 1 ([perf-batch-1-contract.md](perf-batch-1-contract.md)): paging by opaque cursor, display fields in list rows, ETag on master lists, row updates after one's own saves (slice E), and `balance_after` on opening stock and adjustments.
- [performance-audit-2026-12.md](performance-audit-2026-12.md) section 4, slice F, which this document designs; slices A5–A7, C, D and E belong to speed batch 2 (branch `perf/batch-2`, in progress, no commits yet; section 10).
- Rules this must keep:
  - ADR-0015: effective permissions;
  - ADR-0018: balances only with `stock.view`;
  - ADR-0019 and [stock-count-contract.md](stock-count-contract.md): Kitchen scope fails closed; a blind count shows no book quantities or differences to counters;
  - [phase4-kitchen-demand-count-design.md](phase4-kitchen-demand-count-design.md) 1.6: lock order;
  - ADR-0020 D-02: local server and hosted server, one home per record;
  - ADR-0014: an open stream never extends the session.

**In scope:** data-change events for transfers, kitchen demands, stock counts and stock positions (balances, minus stock, the ledger); how screens use them; the contract, migration and slice plan.
**Not in scope:** master data (items, locations, suppliers, …: slice L3, after batch 2's master-data store), purchasing screens, POS (its own module will add types through the same writer), phone push (data events are only for open apps).

Words used below:
- **change**: one row of `data_change` = the latest known state of one entity, as a small set of display fields.
- **live version** (`live_version`): a number per entity that only grows; a bigger number is a newer state of that entity.
- **data seq**: a per-branch number given to changes **in commit order**, used to resume a stream.

---

## 2. Choices in one screen

| Question | Choice | Why (alternatives in the sections) |
|---|---|---|
| Where are changes written? | In the **business transaction**, by the platform outbox module (`platform/outbox/data-change-writer.ts`, next to `appendOutboxEvent`), into a table `data_change` | The change exists if and only if the business change commits, exactly like outbox events (3, 4). |
| Through the notification worker? | **No.** The stream reads `data_change` directly | The worker adds a second transaction and a second `NOTIFY` hop for nothing: a data change has no per-recipient work to do. Speed first (4.4). |
| One row per change or per entity? | **One row per entity**, overwritten by each change (upsert) | Collapse is built in. A reconnect gets each changed entity once, in its latest state. The table never grows beyond the number of entities, so no clean-up or deletion is needed (3.2, 8). |
| Order for catch-up | A per-branch **data seq** drawn from a counter row (`data_change_cursor`) after every other lock the transaction needs | Gap-free and commit-ordered, the same pattern as `notification_user_cursor` in P1a, so a reconnect can never skip a change (3.3). |
| Stale events | Each entity has a **live version**: `live_version` on the document headers, `ledger_seq` for stock positions. REST rows carry the same number | A screen drops an event whose version is not newer than the row it shows, whichever arrived first, the event or an HTTP answer (7.2). |
| Filtering | **Per stream, in memory, at delivery**, with the stream's current permissions and Kitchen set; one view permission and a location list per change row | The same predicates as the list APIs. Nothing is stored per recipient (5). |
| Blind count and balances | COUNT changes carry **no quantities at all**; STOCK_POSITION changes go **only to holders of `stock.view`** | The safe default: there is no field-level filtering to get wrong (5.3). |
| What reaches the browser | Only the entity types the app asked for (`X-Live-Topics` header), always filtered | A future waiter app never receives stock changes (6.2). |
| Fan-out | One query per branch per process for each burst of changes, then an in-memory filter per stream | The cost does not grow with the number of open screens (8.3). |

---

## 3. Data model

### 3.1 Live version on the document headers

```sql
ALTER TABLE stock_transfer    ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
ALTER TABLE stock_requisition ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
ALTER TABLE stock_count       ADD COLUMN live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0);
```

- **Set by the data-change writer only** (4.1): `UPDATE <header> SET live_version = nextval('outbox_entity_seq') WHERE id = $1 RETURNING live_version`. This runs while the record's own lock is held (lock order 1.6: demand, transfer or count header `FOR UPDATE`; the writer is called at the end of the method that took it). Two changes of one record are therefore numbered in commit order. The P1a sequence `outbox_entity_seq` is reused: it already has exactly this meaning, so an entity's `live_version` and the `entity_seq` of its notification events come from one sequence.
- Adding a `NOT NULL DEFAULT 0` column rewrites no table (PostgreSQL 11+). Existing rows start at version 0; their first change gives them a real number.
- **Guards: a version bump is its own kind of update.** The bump is always a separate `UPDATE` that changes `live_version` and nothing else, and it runs after the transaction's business updates. The existing guards would refuse it in three places on main:
  - `inventory_guard_stock_transfer_update()`: any update of a transfer that is not SENT raises "final", and SENT → SENT raises "can only become RECEIVED or CANCELLED";
  - `inventory_guard_stock_requisition_update()`: any update of a CANCELLED demand raises;
  - `inventory_guard_stock_count_update()`: any update of a FINALISED or CANCELLED count raises.

  Each of the three functions therefore gets the **same new first block**, before every existing check:

  ```sql
  IF NEW.live_version IS DISTINCT FROM OLD.live_version THEN
    -- A bump: only live_version may change, and only upward.
    IF NEW.live_version <= OLD.live_version THEN
      RAISE EXCEPTION 'live_version only grows';
    END IF;
    IF (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
      RAISE EXCEPTION 'A live_version bump changes nothing else';
    END IF;
    RETURN NEW;                       -- frozen or not: nothing else changed
  END IF;
  -- every existing check follows unchanged; a business update keeps live_version as it is
  ```

  - **Nothing else can change alongside a bump.** The whole row except `live_version` is compared, so a status, a reason or a time cannot ride along on a bump to slip past the frozen-row checks.
  - **A business update cannot touch the version.** It keeps `live_version` equal and goes through the existing checks exactly as today.
  - **The other UPDATE triggers still fire on a bump**, and they are kept as they are:
    - the deferred status check `stock_requisition_derived_status` (demand);
    - `stock_transfer_requisition_derived_status` for a cancelled demand-linked transfer;
    - `stock_count_results_complete` (count).

    They re-check unchanged data and pass. Their commit-time cost is part of the save measurement (8.4). The AFTER trigger `stock_transfer_requisition_refresh` does not fire, because its `WHEN` needs a status change.
- **Stock positions** need no new column: their version is the `ledger_seq` of the latest movement of the pair. It is drawn under the pair's advisory lock (count design 1.5), so it already grows in commit order per item and location.

### 3.2 The change table

```sql
-- One row per entity: its latest state as small display fields. Overwritten by each change (collapse).
CREATE TABLE data_change (
  branch_id text NOT NULL,
  entity_type text NOT NULL CHECK (entity_type IN ('TRANSFER','REQUISITION','COUNT','STOCK_POSITION','BULK')),
  entity_key text NOT NULL CHECK (length(entity_key) <= 100),
                     -- '<uuid>' for documents, '<item uuid>:<location uuid>' for STOCK_POSITION, '<entity type>' for BULK
  entity_id uuid,                                   -- the document id, or the item id of a position; NULL for BULK
  location_ids uuid[] NOT NULL,                     -- for Kitchen scope (5.2): transfer from + to, demand kitchen,
                                                    -- count location, position location; '{}' for BULK
  view_permission text NOT NULL,                    -- e.g. 'transfer.view' (5.1)
  live_version bigint NOT NULL CHECK (live_version >= 0),
  seq bigint NOT NULL,                              -- data seq of the branch (3.3)
  op text NOT NULL CHECK (op IN ('UPSERT','BULK')),
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields) = 'object' AND octet_length(fields::text) <= 1024),
  home_node text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, entity_type, entity_key),
  UNIQUE (branch_id, seq)
);
-- the UNIQUE index (branch_id, seq) serves catch-up: WHERE branch_id = $1 AND seq > $2 ORDER BY seq
```

- **Not history.** A row is the current state of a live index, like `notification_user_cursor` or a cache entry. The business records and their audit tables stay the history; nothing here is ever the source of truth. Rows are overwritten, never deleted: there is no `DELETE` grant, and `TRUNCATE` is refused by a trigger, as everywhere.
- **Size is bounded** by the number of entities, not changes: for one restaurant, a few thousand transfers, demands and counts a year plus a few thousand item-location pairs. That is about 10 000 rows a year, a few MB. No retention rule is needed.
- **Guard:** on update, `seq` and `live_version` must grow, and `branch_id`, `entity_type`, `entity_key` are fixed.
- `fields` is checked per entity type by a zod schema with unknown keys refused (5.3). The size cap matches.

### 3.3 Data seq: gap-free, in commit order

```sql
CREATE TABLE data_change_cursor (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq >= 0)          -- only grows (guard)
);
```

- The writer draws `n` numbers at once: `UPDATE data_change_cursor SET last_seq = last_seq + $n WHERE branch_id = $1 RETURNING last_seq` (the row is inserted on first use with `ON CONFLICT DO NOTHING`).
- This happens **after every other lock the transaction needs** (4.1). Only the upsert of its own rows and the `pg_notify` follow. The row lock is held from that statement to the commit, a few milliseconds including the deferred checks at COMMIT (8.4), so writers of one branch queue there only briefly.
- Because the lock is held to commit, numbers become visible in order. A stream that has sent everything up to seq N can safely continue from N: no transaction can later commit a number ≤ N. This is the reasoning of P1a's per-user cursor and of the ledger sequence (count design 1.5).
- **No deadlock: the counter is the last lock that can make a transaction wait.**
  - Every header the writer bumps must **already** be locked by the caller (lock order 1.6), and every pair whose position it writes must already hold its advisory lock. The writer asserts this (4.1), so its bumps never wait and never take a lock out of order.
  - After drawing the counter, the transaction takes only row locks on its own `data_change` rows. Only the counter holder of a branch upserts that branch's rows, so those locks never wait for anyone.
  - So no transaction holding the counter ever waits for another lock. A cycle through the counter is impossible.

---

## 4. Producing changes

### 4.1 The writer

```ts
// backend/src/platform/outbox/data-change-writer.ts (platform code, like outbox-writer.ts)
export interface DataChangeInput {
  entityType: 'TRANSFER' | 'REQUISITION' | 'COUNT' | 'STOCK_POSITION';
  entityId: string;               // document id, or item id
  locationId?: string;            // STOCK_POSITION only
  locationIds: string[];          // scope (5.2)
  viewPermission: PermissionCode; // 5.1
  version?: string;               // STOCK_POSITION: the ledger_seq; documents: drawn by the writer (3.1)
  fields: Record<string, unknown>;// already validated by the type's zod schema (5.3)
}
appendDataChanges(client: PoolClient, branchId: string, changes: DataChangeInput[]): Promise<void>
```

One call per transaction, at its end (after the business writes and the P1a outbox events), with every entity the transaction changed. Shared helpers that write for several callers (e.g. `sendTransfer`, used by a direct send and by a send from a demand) do not call the writer: they return their change descriptors to the repository method that owns the transaction, which makes the single call. The call:
0. **asserts that every record is already locked by this transaction.** The lock helpers record what they locked in the transaction's context: `lockDemand`, `selectHeader(…, lock = true)` for transfers and counts, `withLockedCount`, `lockPairs`. The writer refuses any document or pair not in that set with `Error('DATA_CHANGE_RECORD_NOT_LOCKED')`, a programming error that fails the business call in tests and in production. As a runtime backstop, the bump below uses `FOR UPDATE NOWAIT` semantics (`SELECT … FOR UPDATE NOWAIT` on the ids first), so a missed lock fails at once instead of waiting out of order;
1. bumps the header `live_version` of each document (in id order; a bump-only `UPDATE`, 3.1);
2. builds the STOCK_POSITION rows from the pairs' **final** state (4.2);
3. draws `changes.length` data seqs (3.3), the last lock that can wait;
4. upserts all rows in **one** statement (`INSERT … SELECT FROM unnest(…) ON CONFLICT (branch_id, entity_type, entity_key) DO UPDATE …`);
5. calls `pg_notify('data_change', '<branch_id>')`, delivered at COMMIT. The payload is the branch only, never content.

That is about five short statements per business transaction, whatever the number of entities. A goods receipt of 30 lines writes 30 position rows in one upsert.

### 4.2 Where it is called (the first types)

The fields are the **list-row fields of the screen**, built by the **same SQL row builder** the list endpoint uses (one function per type, e.g. `transferSummaryRow`; final names come with batch 2), so an event row and a list row can never differ in shape. This is also why the types follow speed batch 2's row shapes (section 10).

| Repository method (all already hold the record lock at their end) | Changes written |
|---|---|
| `PgRequisitionRepository.create`, `decide`, `send`, `closeLines`, `cancel` | REQUISITION (the demand). `send` also writes TRANSFER for the new transfer and STOCK_POSITION for each source pair |
| `PgStockTransferRepository.send` (direct), `receive`, `cancel` | TRANSFER. Plus STOCK_POSITION for every pair with a movement (send: source; receive: destination, and the source for an excess; cancel: source). `cancel` of a demand-linked transfer also writes REQUISITION (Q-047 reopens quantity) |
| `PgItemRepository.update` with a changed `needs_kitchen_approval` | REQUISITION for each affected open demand. They are already locked by the P1a item-setting hook, and approval states change derived fields (`lines_waiting`, `lines_ready`) |
| `PgStockCountRepository.start`, `addLines`, `saveEntries`, `submit`, `sendBack`, `finalise`, `cancel` | COUNT. `finalise` also writes STOCK_POSITION for each adjusted pair |
| Opening stock, adjustments (`PgStockRepository`) | STOCK_POSITION |
| `PgGoodsReceiptRepository` (receipts) | STOCK_POSITION for each received pair. A RECEIPT entity type comes later (slice L3) |

**A STOCK_POSITION change is built from the pair's final state in the transaction**, never from a value computed part-way. A transaction can write several movements on one pair (for example a receipt line and an excess on the same item and location, or two lines of one item). The balance after the first of them would be stale by the time of commit. So the writer reads, once, after all the transaction's movements and under the pair locks the transaction holds:

```sql
SELECT item_id, location_id, sum(quantity_delta) AS quantity, max(ledger_seq) AS ledger_seq
FROM stock_movement
WHERE (item_id, location_id) IN (SELECT * FROM unnest($1::uuid[], $2::uuid[]))
GROUP BY item_id, location_id;
```

- `quantity` is the balance the screen shows, the same sum the balances API computes.
- `live_version` = `ledger_seq` = the **highest** ledger number of the pair. It is the transaction's own last movement there, because the pair lock is held and every later movement gets a larger number (count design 1.5).
- One statement for all pairs of the transaction. It uses the pair index `(item_id, location_id, ledger_seq)`; its cost grows with the pair's history, like the balances API (audit slice B1; the B3 balance table would make it constant).
- The values that paths already compute (`balance_after` of batch 1, the ADR-0018 checks) are not reused for events, because they are not always final.

**A path that forgets the call** is caught by a table-driven integration test over every write route (15). The screens also stay correct without the event: the next open or a reconnect `data_reset` reloads them. A missed event delays a screen; it never shows wrong data permanently.

### 4.3 Imports (ADR-0017)

An import runs every row through the normal services in one shared transaction (`runInSharedTransaction`). Writing a change per row would hold the counter from the first row to the commit. So inside a shared transaction:
- the writer only collects;
- at the end the import writes **one `BULK` row per entity type** it touched (`entity_key` = the type, `op = 'BULK'`, fields `{ entity_type }`, view permission of that type);
- screens showing that type reload their visible page (7.3).

The writer sees the shared transaction through a new `inSharedTransaction()` export of `transaction.ts`.

### 4.4 Why not through the notification worker

The task asks that changes be "produced from the same outbox in the business transaction". They are: the same platform outbox module, in the same transaction, with the same lock rules and the same per-record sequence. They do **not** go through `outbox_event` and the notification worker, because:
- **Speed.** The worker path is commit → `NOTIFY outbox` → claim → a second transaction → `NOTIFY` → stream. The direct path is commit → `NOTIFY data_change` → stream. One hop and one transaction less (ADR-0021).
- **Cost.** Every data change would cost a worker transaction (claim, `processed_at`). With the direct path the worker's cost is **zero** (8.4).
- **Nothing to do per recipient.** Notifications store one row per person. Data changes are filtered when they are sent, so there is nothing to store.
- **P4 sync** may still read `outbox_event`; it does not need `data_change`, which is node-local (11).

---

## 5. Who receives what

A change reaches a stream only if **all** of these hold, checked in memory with the stream's **current** context (refreshed every 60 seconds, and at once on an identity change, 6.4):

1. **Branch:** `data_change.branch_id` = the user's branch.
2. **Permission:** the user's effective permissions (ADR-0015, the same function as login) include `view_permission`.
3. **Kitchen scope:** for a Kitchen user, at least one of `location_ids` is in their kitchen set (their kitchen plus its freezers, `allowedLocationIds`). A Kitchen user without a link, or a change with no location, never matches (fails closed). Other roles are not location-limited, as in the APIs.
4. **Topic:** the entity type is in the stream's `X-Live-Topics` (6.2).

### 5.1 View permission per type: the same as the list API

| Type | `view_permission` | `location_ids` | The API with the same rule |
|---|---|---|---|
| TRANSFER | `transfer.view` | from, to | `GET /api/inventory/transfers` (`to = ANY(scope) OR from = ANY(scope)`) |
| REQUISITION | `requisition.view` | the demand's kitchen | `GET /api/inventory/requisitions` (`kitchen_location_id = ANY(scope)`) |
| COUNT | `count.view` | the counted location | `GET /api/inventory/counts` (`location_id = ANY(scope)`) |
| STOCK_POSITION | `stock.view` | the location | `GET /api/inventory/stock/balances` (`location_id = ANY(scope)`) |
| BULK | the type's own | `{}`: only non-Kitchen users get it, Kitchen users reload on their next open | — |

The rule lives in **one** function, `canSeeChange(context, kitchenSet, change)` in `platform/live/visibility.ts`, unit-tested against the list endpoints with the same fixtures (15).

### 5.2 Kitchen scope

The kitchen set is computed when the stream opens and at every re-check, with the same query as `allowedLocationIds`. A Kitchen user moved to another kitchen gets the new set within a second (6.4). Events sent meanwhile were filtered with the old set: no worse than notifications, and the next re-check closes it.

### 5.3 Fields: never a balance or count figure without `stock.view`

`fields` hold only what **every** holder of `view_permission` (in scope) may always see. That is the P1 privacy rule (notifications design 2.3), applied per type by a zod schema with unknown keys refused and a unit test that lists the allowed keys:

| Type | Fields (the list row) | Never |
|---|---|---|
| TRANSFER | `id`, `transfer_number`, `status`, `from_location_id/_name`, `to_location_id/_name`, `requisition_number`, `line_count`, `created_at`, `updated_at`, `live_version` | balances, prices, reasons |
| REQUISITION | `id`, `requisition_number`, `status`, `kitchen_location_id/_name`, `needed_by`, `line_count`, `lines_waiting`, `lines_ready`, `created_by_name`, `created_at`, `updated_at`, `live_version` | balances, reasons |
| COUNT | `id`, `count_number`, `status`, `round`, `scope`, `location_id/_name`, `line_count`, `counted_line_count` (how many lines have a value, not a quantity), `started_by_name`, `submitted_at`, `finalised_at`, `updated_at`, `live_version` | **any quantity**: counted, book, difference, balance (blind count 5.6) |
| STOCK_POSITION (`stock.view` only) | `item_id`, `location_id`, `quantity` (the balance), `ledger_seq`, `live_version` (= `ledger_seq`) | prices, costs |

- A COUNT change never carries a figure, so a counter can never receive one. The finaliser's screen refetches the count when its `live_version` changes (7.3), through the API that applies `count.finalise`.
- A balance travels only in STOCK_POSITION, and that whole type needs `stock.view`. The minus-stock screen (`stock.negative.view`, which requires `stock.view`) filters `quantity < 0` itself. Whether a pair is negative is never sent on its own.

---

## 6. The stream

### 6.1 Messages (added to the P1a stream)

| Event | Data | When |
|---|---|---|
| `hello` (changed) | P1a fields plus `data_seq` (the branch's last data seq) and `topics` (the accepted topics) | first message |
| `notification` (id now `v2:…`) | unchanged | unchanged |
| **`data`** (`id: v2:<node>:<nseq>:<dseq>`) | `{ type, id, location_id?, version, op: "UPSERT", fields }` | an entity the user may see changed |
| **`data_reset`** | `{ types: [...] }` | more changes than the catch-up limit, a `BULK` change, a burst over the rate cap (8.2), or a data cursor of another node: the screens of those types reload their visible page |

**What `data_seq` reveals (accepted).** The data seq is per branch, and every stream sees it (in `hello` and in each id). It also moves past changes the user may not see. So a user can learn **how many** changes happened in their branch in a period, though never which records or what changed. This is accepted as low risk: staff of one restaurant branch, no content, and a per-user numbering would lose the single gap-free order that makes catch-up exact (3.3). It is recorded here so the reviewer and the Master can see it.

**Ids.** Every message after `hello` carries both cursors, `v2:<node>:<notification seq>:<data seq>`, so `Last-Event-ID` resumes both. A `v1:<node>:<seq>` id (an app from before this slice) resumes notifications and starts data at "now". An unknown version gets P1a's `reset` and `data_reset` for all topics. The notification part keeps every P1a rule: per-user gap-free, 200-change limit, `reset`.

### 6.2 Topics

The app sends `X-Live-Topics: TRANSFER,REQUISITION,COUNT,STOCK_POSITION` when it opens the stream: every type its screens may show, so screen changes need no reconnect. The server keeps only types whose view permission the user holds and echoes them in `hello`. The browser routes each event to the screens that subscribed (7.1). With no header, the stream sends no `data` (P1a clients are unchanged).

### 6.3 Delivery and catch-up

- **Live.** Each process's `PgChannelListener` also listens on `data_change`. A NOTIFY with a branch id makes the hub run **one** query for that branch, `SELECT … FROM data_change WHERE branch_id = $1 AND seq > $last ORDER BY seq LIMIT 500`, at most one in flight per branch; NOTIFYs arriving meanwhile cause one more query after it. The rows go into a per-branch ring of the last 2 000 changes. Each stream of that branch then gets, in seq order, the rows it may see (5), and its data cursor moves past every row, sent or not.
- **Catch-up on reconnect.** If the stream's data cursor is inside the ring, it is served from memory; otherwise from the table (same query). More than 500 changes behind → `data_reset` for the stream's topics, and the cursor jumps to the current `data_seq`. Because the table holds each entity once in its latest state (3.2), a client that was away gets every changed entity once.
- **Safety net.** The stream also polls every 30 seconds (as P1a), and after a LISTEN reconnect every stream catches up.
- **Order with notifications.** Both kinds go through the stream's single write chain, so a stream never interleaves half messages. The two cursors are independent.

### 6.4 Access, re-checks and the session

- The stream's existing rules hold unchanged: opened like any route; `reauth` at token expiry; no session touch; at most 5 streams per user per process; never compressed.
- **Identity and session changes take effect at once** (new in slice L1). They also tighten P1a: today a stream finds out within 60 seconds. The identity services call `pg_notify('identity_changed', '<kind>:<id>')` in the transaction that makes the change. The payload holds ids only:

  | Change | Payload | Streams affected |
  |---|---|---|
  | a user's role, active flag or kitchen link; their per-user overrides | `user:<user id>` | that user's streams are re-checked: new permissions and kitchen set, or `revoked` |
  | the role matrix | `role:<ROLE>` | every stream of that role is re-checked |
  | **session revoke** (Owner "end session", ADR-0014 update), **logout** | `session:<session id>` | streams opened with that session get `revoked` and close |
  | **revoke all sessions**, **password change**, **password reset**, account lock, refresh-token reuse | `user:<user id>` | every stream of that user is re-checked; those whose session is revoked get `revoked` |

  - Every process re-checks the matching streams at once instead of waiting up to 60 seconds; the 60-second re-check stays as the safety net.
  - A revoked session stops receiving **both** data changes and notifications immediately (target: under 1 second).
  - A stream that loses a `view_permission` gets no more changes of that type.
  - The re-check reads the session without touching it, as in P1a.
- Data events never touch the session and never count as activity (ADR-0014, NQ-7). An approval phone (ADR-0014 update, Q-044) behaves the same.

---

## 7. Screens: subscribe and patch rows in place

### 7.1 One hook

`useLiveRows(type, handlers)` in `frontend/src/lib/live.ts` (shell chunk; a few hundred lines; no dependency). The one app-wide stream (`features/notifications/stream.ts`, extended) dispatches `data` and `data_reset` to the screens subscribed to that type. A screen unsubscribes when it closes. One stream per tab, as now.

### 7.2 Versions: dropping stale events

- Every REST row of these types carries `live_version` (section 12), and every event carries `version`.
- Each screen keeps, per row, the highest version it has shown, whatever brought it: the list answer, its own save's answer (batch 1 slice E), a refetch, or an event.
- **An event whose version is not greater is dropped.** This covers:
  - an event for the person's own save that arrives after the save's answer (same version);
  - an event that arrives before an older HTTP answer: the answer's row has a lower version and is ignored for that row;
  - a duplicate after a reconnect.
- Versions are compared as integers (sent as decimal strings, as other bigints). They are comparable only within one node; a node change resets (11).

### 7.3 Applying an event

| Situation | What the screen does |
|---|---|
| The row is shown and the event is newer | Replace the row's fields; keep its position unless the sort key changed |
| The row is not shown, and by the screen's **own** filters and sort it belongs in the loaded range (e.g. a new transfer on the "All" tab sorted newest first) | Insert it at its place. The event has the full list row |
| The row now fails the screen's filter (status tab) | Remove it from that tab; the tab counts follow |
| The row would sort beyond the last loaded page | Ignore it; "Load more" brings it, and de-duplication (batch 1) prevents doubles |
| **The event is not enough**: detail screens, which show lines, quantities and actions | Refetch **that one record** (`GET /…/:id`) if the event is newer than what is shown, debounced 300 ms per record. A dialog the person is filling is not replaced: a bar says "Changed by someone else — reload" (D-01.5: no silent change under a form) |
| `data_reset` for the type, or a `BULK` | Reload the visible page with the screen's current filters (one request, keyset cursor from the start) |

Optimistic updates stay forbidden for stock and approvals (D-01.5). The live event only ever shows a state the server committed.

---

## 8. Volume control and cost

### 8.1 Collapse

- **In the database:** one row per entity (3.2). A transfer received in three steps within a second is one row at its latest version.
- **In the stream:** a catch-up or a burst sends each entity once.
- **In the browser:** refetches of one record are debounced (7.3).

### 8.2 Rate caps

| Cap | Default (technical setting) | Over the cap |
|---|---|---|
| `data` messages per stream per second | `LIVE_MAX_EVENTS_PER_SECOND` = 50 | The rest of that pump is replaced by one `data_reset` for the affected types, and the cursor moves past them |
| Changes of one type in one pump | `LIVE_RESET_THRESHOLD` = 200 | `data_reset` for that type instead of 200 events. Example: a count finalise adjusting 300 pairs → the ledger screen reloads its page |
| Catch-up depth | `LIVE_CATCH_UP_LIMIT` = 500 | `data_reset` for all topics |
| Ring per branch per process | 2 000 rows (≈ 1 MB) | Older cursors read the table |

A `data` message is about 300–500 bytes. A busy hour of a restaurant (a few hundred changes) costs a phone well under 200 KB, before the topic filter.

### 8.3 Cost on the stream processes

- **Per burst of changes:** one indexed query per branch per process (not per stream), then an in-memory filter: streams × changes simple checks. 500 streams × 20 changes is 10 000 checks, well under a millisecond.
- **Memory:** the ring, plus per stream two cursors, the kitchen set and the permission set.

### 8.4 Cost on the business transaction and the worker

- **Business transaction:** the writer adds about five statements per transaction (4.1), expected under 2 ms. Two more costs come at COMMIT and are counted too:
  - **S2 / S3 commit-time checks fired by the bump** (3.1): the deferred demand status check (`stock_requisition_derived_status`, and `stock_transfer_requisition_derived_status` for a cancelled demand transfer) and the count results check (`stock_count_results_complete`);
  - the counter, held from its statement to COMMIT, including those deferred checks.

  QA measures save p95, **end to end including COMMIT**, before and after with `time-saves.mjs`, for every write route of 4.2 (demand decide, send, close, cancel; transfer send, receive, cancel; count save, submit, send back, finalise; opening, adjustment, receipt). The acceptance is no more than **+5 ms p95** per route, and T2 (save shown < 300 ms) still holds. If a deferred check pushes a route over, the fix is a `WHEN` clause that skips bump-only updates on that trigger (the bump changes nothing the check reads, 3.1). That change goes to review, not in silently.
- **Notification worker:** **no extra cost**. It never reads `data_change`. Its queue, claim index and timing are unchanged.

---

## 9. First screens (ADR-0021 D-04.3 order)

| Order | Screen | Types | Behaviour |
|---|---|---|---|
| 1 | **Transfers** list (`/transfers`, status tabs) and the transfer detail panel (`?open=:id`) | TRANSFER | Rows patch, move between tabs, appear on top; the open detail refetches its one transfer. A kitchen sees its arriving transfer appear without reloading |
| 2 | **Demands** list (`/stock/demands`, tabs) and detail (`/stock/demands/:id`) | REQUISITION (+ TRANSFER for the detail's sent transfers) | `lines_waiting` / `lines_ready` and status patch; the detail refetches; an Approve dialog open while someone else decides shows "Changed by someone else" |
| 3 | **Counts** list and count page | COUNT | Status, round and progress patch. The count page refetches its count, through the API that hides book figures from counters |
| 4 | **Minus stock** (`/stock/negative`) | STOCK_POSITION | A pair going below zero appears; one back at zero or above disappears; quantities patch |
| 5 | **Stock ledger**: balances tab | STOCK_POSITION | Balance rows patch; a new pair inside the loaded range is inserted |
| 5 | **Stock ledger**: movements tab | STOCK_POSITION (its `ledger_seq`) | When a change's `ledger_seq` is above the newest shown and matches the filters (item / location), a bar "3 new movements — show" loads the newest page head (one request). Rows are not pushed in while the person reads: the list would jump. This is a UX choice within ADR-0021, not a business rule |

Everything else keeps batch 1/2 behaviour (row updates after one's own saves, reload on open) until slice L3.

---

## 10. Speed batch 2 (`perf/batch-2`, in progress)

| Batch 2 item | Interaction | Rule |
|---|---|---|
| **A6 transfers / A7 demands**: list rows with display fields, paging, server status filter | Event `fields` **are** these rows (4.2) | Live slice L1 starts **after A6 / A7 fix the row shapes**. The change writer calls the same row-builder functions, so there is one definition. `live_version` is added to those rows in L1 (additive) |
| **A5 receipts** | Receipts write STOCK_POSITION changes in L2; a RECEIPT type is L3 | No conflict |
| **E**: row updates after own saves (transfers, receipts, users) | The same per-row "highest version shown" store serves both (7.2) | Batch 2 writes the row store with an optional `version`. L1 fills it from `live_version`. Until then batch 2 works as it does today |
| **D**: master-data store (frontend half) | Later L3 events (`ITEM`, `LOCATION`, …) tell the store to revalidate with its ETag (one 304 / 200) | Design D's store with an `invalidate(type)` entry point |
| **C**: code splitting | `lib/live.ts` and the stream are in the shell chunk; screens subscribe from their own chunks | No change to C |
| **Paging (batch 1)** | Events never shift keyset cursors (they are server-side). Inserted rows are de-duplicated on "Load more" (batch 1 rule) | — |

**Files shared with batch 2** (`pg-stock-transfer-repository.ts`, `pg-requisition-repository.ts`, `StockTransfersPage.tsx`, `DemandsPage.tsx`): L1 must branch from main **after** batch 2 merges. The Master orders the merges.

---

## 11. Local server and sync (ADR-0020 D-02, P4): constraints, not the sync design

1. **Node-local.** `data_change` and `data_change_cursor` are written and read on one node and are **never synced**, like P1a's `change_seq`. The SSE id carries the node. A client whose cursor names the other node gets `reset` and `data_reset`, and its screens reload their page once.
2. **Changes that arrive by sync are live too.** When P4's sync applies a record from the other node, its apply transaction calls the same writer. A Manager on the restaurant WiFi then sees an online order (homed in the cloud) appear, and the Owner outside sees restaurant transfers. The writer is not tied to repositories.
3. **Versions come from the home node.** `live_version` is drawn on the record's home node and synced **with** the record (a column of the header). Both nodes then show the same version for the same state. A sync apply never draws a new one; it keeps the home's number.
4. **Stock positions:** `ledger_seq` is a node-local sequence, so position versions compare only within a node. That holds automatically, because a node switch resets (point 1). P4 decides where each location's ledger is homed (restaurant locations on the local server).
5. **Offline inside the restaurant:** phones on the WiFi keep their stream to the local server, so live screens work with the internet down (ADR-0020 D-03), as notifications do.
6. **One origin** (notifications design 7.4) is what lets the same tab follow either node without two logins.

---

## 12. API and contract changes (all additive)

**Stream** `GET /api/notifications/stream`:
- optional request header `X-Live-Topics`;
- `hello` adds `data_seq` and `topics`;
- new events `data` and `data_reset`;
- ids become `v2:<node>:<nseq>:<dseq>` (a `v1` id is still accepted).

The path stays (renaming to `/api/live/stream` would break P1a clients for no gain).

**List and detail rows gain `live_version`** (decimal string):
- transfers: list, detail, send, receive, cancel answers;
- demands: list, detail, decide, send, close-lines, cancel answers;
- counts: list, detail and every count action answer;
- balances and negative balances: `ledger_seq` and `live_version` (= the pair's latest `ledger_seq`).

**Balances refetch of one pair:** `GET /api/inventory/stock/balances` and `GET /api/stock/negative-balances` accept optional `item_id` and `location_id` filters, so a screen can refetch one row (B1 SQL with two more predicates).

**No new error code.** A bad `X-Live-Topics` value is ignored (unknown types dropped). The P1a errors and limits apply.

The contract document `docs/engineering/live-data-events-contract.md` is written with slice L1, as P1a's was.

---

## 13. Migration, grants, settings

### 13.1 Migration `202612110010_platform_live_data.sql` (L1)

- **Up:**
  - `data_change_cursor` and `data_change` (3.2, 3.3), with their guards: `seq` and `live_version` grow; key columns fixed; no `DELETE` / `TRUNCATE`;
  - `live_version` on `stock_transfer`, `stock_requisition`, `stock_count`;
  - the three header guards (`inventory_guard_stock_transfer_update`, `inventory_guard_stock_requisition_update`, `inventory_guard_stock_count_update`) re-created with the bump block of 3.1 in front of their existing checks: only `live_version` may change, only upward, nothing else with it; every existing check unchanged for business updates;
  - the `entity_type` CHECK lists the types above.

  Additive only, no data rewrite (the defaults are constants).
- **Down:** refuses while any `data_change` row exists or any header has `live_version > 0`. Otherwise it restores the three guards and drops the column and tables.
- **Proof:** on a disposable database (never `erp_local`): fresh run, re-run is a no-op, upgrade from main with demo data, down refused with data, clean down when empty, grants applied.

### 13.2 Runtime grants

```sql
GRANT SELECT, INSERT ON data_change, data_change_cursor TO :"runtime_role";
GRANT UPDATE (location_ids, view_permission, live_version, seq, op, fields, home_node, changed_at) ON data_change TO :"runtime_role";
GRANT UPDATE (last_seq) ON data_change_cursor TO :"runtime_role";
GRANT UPDATE (live_version) ON stock_transfer, stock_requisition, stock_count TO :"runtime_role";
-- outbox_entity_seq: USAGE already granted in P1a
```

### 13.3 Settings (`backend/.env`, technical)

`LIVE_MAX_EVENTS_PER_SECOND` (50), `LIVE_RESET_THRESHOLD` (200), `LIVE_CATCH_UP_LIMIT` (500), `LIVE_RING_SIZE` (2000). None is a business rule.

---

## 14. Risks and open points

| Risk | Effect | Mitigation |
|---|---|---|
| A write path without a writer call | One screen not live for that action | Table-driven test over every write route (15); screens reload on open and on `data_reset` |
| Counter row contention per branch | Saves queue for a few milliseconds each | Drawn after every other lock, held only to COMMIT (deferred checks included); measured per route (+5 ms p95 cap, 8.4); imports write once at the end (4.3) |
| A bump used to change a frozen record | A final transfer, demand or count altered | Guard bump block: only `live_version`, only upward, whole-row comparison (3.1); tests per column and status |
| A writer call on a record the caller did not lock | Out-of-order locks, deadlock | Lock assertion and NOWAIT backstop (4.1) |
| Branch-wide `data_seq` | A user can infer how many changes happened in the branch | Accepted, low risk, no content (6.1) |
| A field leaking a figure | Blind count or balance seen by the wrong person | COUNT carries no quantities at all; STOCK_POSITION only for `stock.view`; zod schemas with allowed-key tests per type; one visibility function tested against the list APIs |
| Permission change not seen for up to 60 s | A few changes sent after the right was removed | `identity_changed` NOTIFY makes it at once (6.4) |
| Row shapes drift from batch 2 | Events patch rows with missing fields | The writer uses the list row builders; L1 after A6 / A7 |
| Many streams in one process | CPU per change | One query per branch per process, in-memory filter, caps (8) |
| Movements tab jumping | Hard to read | "N new movements" bar instead of auto-insert (9) |

**Owner questions: none.** Who sees what follows the existing permission matrix, Kitchen scope and blind-count rules. The rest (caps, the Movements bar, topics) are technical or UX choices within ADR-0021 and are listed here for the Master.

---

## 15. Tests

- **Unit:**
  - the writer refuses a document or pair the transaction did not lock (`DATA_CHANGE_RECORD_NOT_LOCKED`), and a header held by another transaction fails at once (NOWAIT) instead of waiting;
  - `canSeeChange` for every type × role × scope, including a Kitchen user without a link, a per-user Block of the view permission, and BULK;
  - a zod allowed-keys test per type (COUNT has no quantity key; STOCK_POSITION requires `stock.view`);
  - id parsing (`v1`, `v2`, foreign node, malformed);
  - the frontend row store (version comparisons, tab moves, insert-in-range, ignore-beyond-range, dialog guard).
- **Integration (real PostgreSQL):**
  - every write route listed in 4.2 writes the expected change rows in the **same transaction** (forced rollback leaves none) and bumps `live_version`;
  - **commit order:** two concurrent writers on one branch committing out of start order, and a reader at every point, never skip a data seq (as P1a's cursor test);
  - catch-up after a disconnect gets each changed entity once at its latest version; more than `LIVE_CATCH_UP_LIMIT` behind → `data_reset`;
  - two API processes: a change made through process A reaches a stream on process B;
  - privacy and scope: a counter's stream during a count finalise receives COUNT changes without any quantity and no STOCK_POSITION; a Store Keeper without `stock.view` receives no STOCK_POSITION; a Kitchen user receives transfers of their kitchen set only; another branch receives nothing;
  - `identity_changed`: removing `transfer.view` stops TRANSFER changes within 1 second;
  - import: one BULK per type, and the counter is drawn once;
  - guards on `data_change`: `seq` and `live_version` cannot go down; `DELETE` / `TRUNCATE` refused;
  - **header guards (3.1)**, for each of transfer, demand and count, in every status including the frozen ones (RECEIVED / CANCELLED transfer, a SENT → SENT bump, CANCELLED demand, FINALISED / CANCELLED count):
    - a bump-only update passes;
    - a lower or equal `live_version` is refused;
    - a bump that also changes any other column (status, reason, round, times, locations) is refused, one test per column, run as the schema owner too;
    - a business update that changes `live_version` is refused;
    - every existing guard test still passes;
  - the deferred S2 / S3 checks still run and pass after a bump (a bump on a demand whose stored status disagrees with its lines still fails at COMMIT);
  - **final balance:** a transaction with two movements on one pair (receipt plus excess, two lines of one item) writes one STOCK_POSITION with the sum after both and the higher `ledger_seq`;
  - **session events:** Owner "end session", logout, revoke all, password change and password reset each close the affected streams with `revoked` within 1 second; other sessions of the user (revoke of one session) keep streaming; notifications and data both stop;
  - the P1a notification tests stay green (v1 ids, catch-up, reset).
- **Performance** (`backend/scripts/perf/`): `time-saves.mjs` before and after (≤ +5 ms p95); a new `time-live.mjs` measuring commit on client A → patched row on client B (T4) and a burst of 300 changes (one `data_reset`, no stall).
- **Frontend** (Vitest and Playwright): two browser contexts. A transfer sent in one appears on the other's Transfers tab; a demand decided in one updates the other's list and detail; after taking the network down for a minute, the other context catches up without a page reload.

---

## 16. Slice plan and acceptance criteria

**Prerequisites:** P1a on main (done, 145db6a); speed batch 2 A6 / A7 merged (row shapes, section 10).

### L1: Live core, transfers and demands

**Scope:**
- migration `202612110010`, grants, settings;
- `platform/outbox/data-change-writer.ts` and `platform/live/visibility.ts`;
- the hub's `data_change` listener, ring and delivery, v2 ids, topics;
- `identity_changed` for permission, role, kitchen-link and **session** changes (6.4), also applied to notifications;
- the bump block in the three header guards (3.1) and the writer's lock assertion;
- writer calls in the requisition, transfer and item-setting paths;
- `live_version` in transfer and demand rows;
- `lib/live.ts` and the row store;
- the Transfers and Demands screens (list and detail);
- `live-data-events-contract.md`.

**Acceptance:**
1. **T4:** a transfer sent or received, or a demand created, decided, sent, closed or cancelled, on device A shows on device B's open list and detail in **under 1 second** on the WiFi profile. QA also reports p95 on localhost, target < 300 ms from commit.
2. No list request is sent on device B for these changes (Playwright request count); a detail refetches only its one record.
3. Stale and duplicate events are dropped (own save, reconnect replay, an event that arrived before an older answer); rows never go back to an older state.
4. A Kitchen user receives only transfers and demands of their kitchen set; another branch receives nothing; removing `transfer.view` or `requisition.view` stops the events within 1 second.
4a. Ending a session (Owner end session, logout, revoke all, password change or reset) sends `revoked` to its streams within 1 second; no data change or notification reaches them afterwards.
4b. The header guard tests of section 15 pass: a bump changes `live_version` only, upward only, in every status.
5. After a 1-minute disconnect the screen catches up without a full reload; beyond the catch-up limit it reloads only the visible page.
6. Saves: p95 + ≤ 5 ms per write route, measured end to end including COMMIT and the S2 / S3 deferred checks (8.4); T2 holds. The notification worker's timings are unchanged.
7. P1a clients (no topics header, v1 ids) behave exactly as before.
8. Migration proof (13.1); `docs/reference/` regenerated; all existing tests green.

### L2: Counts and stock positions

**Scope:** writer calls in counts, opening stock, adjustments, receipts and count finalise; STOCK_POSITION; balances filters; the Counts list and page, Minus stock, Ledger balances, and the Movements "new movements" bar.

**Acceptance:**
1. T4 as in L1 for each screen.
1a. STOCK_POSITION carries the pair's final balance and highest `ledger_seq` after the whole transaction (section 15 test).
2. **Blind count:** a counter's stream never contains a quantity of any count, before or after finalise (test listens through a whole count). No stream without `stock.view` ever contains a STOCK_POSITION.
3. Minus stock: a pair going below zero appears in under 1 second on another device, and disappears when it is back at zero or above.
4. A count finalise of 300 pairs gives each open ledger screen one `data_reset` and one page reload, not 300 events.
5. Imports give one BULK per type.

### L3: later (not planned yet)

Master data (`ITEM`, `LOCATION`, `SUPPLIER`, …) driving batch 2's master-data store; RECEIPT, PURCHASE_ORDER and purchases screens; POS types with their module. Same writer, same rules.
