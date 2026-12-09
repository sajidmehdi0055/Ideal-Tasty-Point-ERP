# Stock count API contract (ADR-0019 D-04, slice S3)

Status: implemented on branch `feat/kitchen-s3-count` (migration `202612090040_inventory_stock_count`).
Design: [phase4-kitchen-demand-count-design.md](phase4-kitchen-demand-count-design.md) 1.5, 1.6, 2, 3.5, 4, 5. Decisions: [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) D-04, OQ-5 … OQ-10; [ADR-0018](../decisions/ADR-0018-negative-stock-transfers.md) (adjustments never below zero; balances hidden without `stock.view`).

All bodies are JSON; quantities are decimal strings in the item's base unit (`numeric(18,6)`). Errors keep the usual shape `{ "error": CODE, "message": "…", …details }`; `400 VALIDATION_ERROR` carries `issues`. Every route checks its permission first (`403 FORBIDDEN`), then branch and Kitchen scope (`404`). At most 100 ids / entries per request, each once.

## Permissions

| Code | Allows | Requires | Seeded for |
|---|---|---|---|
| `count.view` | List and open counts, **without** book quantities | `location.view`, `item.view` | Manager, Store Keeper |
| `count.enter` | Start a count, add items, enter quantities, submit | `count.view` | Manager, Store Keeper |
| `count.finalise` | See book quantities, differences and movements since count; finalise; send back; cancel | `count.view`, `stock.view` | Manager |

Owners always have all three. The migration also gives the Store Keeper `item.view` and `location.view` (what the two codes require; `ON CONFLICT DO NOTHING`). Kitchen gets none; if an Owner grants them, a Kitchen user only reaches counts of their kitchen and its freezers (anything else answers 404, a Kitchen context without a link sees nothing).

## Endpoints

| Method and path | Permission | Body / query | Success |
|---|---|---|---|
| `POST /api/inventory/counts` | `count.enter` | `{ location_id, item_ids?: uuid[], note? }` — without `item_ids` scope `ALL` (every active item with a ledger entry at the location, zero and negative balances included), with = `SELECTED` | 201 `StockCount` |
| `GET /api/inventory/counts` | `count.view` | `?status=COUNTING\|SUBMITTED\|FINALISED\|CANCELLED&location_id=` | 200 `StockCountSummary[]`, newest first |
| `GET /api/inventory/counts/pending-transfers` | `count.enter` | `?location_id=` | 200 `[{ id, transfer_number, from_location_name, created_at }]` — transfers still `SENT` to that location (Start dialog warning, OQ-8). No items, no quantities. |
| `GET /api/inventory/counts/:id` | `count.view` | — | 200 `StockCount` |
| `POST /api/inventory/counts/:id/lines` | `count.enter` | `{ item_ids }` (COUNTING only) | 200 `StockCount` |
| `PUT /api/inventory/counts/:id/entries` | `count.enter` | `{ entries: [{ line_id, counted_quantity: "12.5" \| null, note?: string \| null }] }` — partial save; `null` empties the line; `note` left out = unchanged | 200 `StockCount` |
| `POST /api/inventory/counts/:id/submit` | `count.enter` | `{}` | 200 `StockCount` (SUBMITTED) |
| `GET /api/inventory/counts/:id/lines/:lineId/movements` | `count.finalise` | — | 200 `[{ id, movement_type, quantity_delta, reason, created_at, document_type: 'TRANSFER'\|'RECEIPT'\|'COUNT'\|null, document_number }]` — movements of the item at the location with `ledger_seq > ledger_seq_at_count`, in ledger order |
| `POST /api/inventory/counts/:id/send-back` | `count.finalise` | `{ reason, line_ids }` — at least one line, chosen by the finaliser | 200 `StockCount` (COUNTING, round + 1) |
| `POST /api/inventory/counts/:id/finalise` | `count.finalise` | `{ round, note? }` — the round that was reviewed | 200 `StockCount` (FINALISED, with results) |
| `POST /api/inventory/counts/:id/cancel` | `count.finalise` | `{ reason }` (COUNTING or SUBMITTED) | 200 `StockCount` (CANCELLED) |

`POST /api/inventory/stock/adjustments` now answers `400 RESERVED_REASON` for a reason starting with "Stock count CNT-" (any case, leading spaces ignored).

## StockCount

```json
{ "id": "…", "count_number": "CNT-000007", "branch_id": "branch-main", "location_id": "…", "location_name": "Main Store",
  "scope": "ALL", "status": "SUBMITTED", "round": 1, "status_reason": null, "recount_reason": null, "note": null,
  "started_by": "u-1", "started_by_name": "Asad Ali", "submitted_by": "u-1", "submitted_by_name": "Asad Ali", "submitted_at": "…",
  "finalised_by": null, "finalised_by_name": null, "finalised_at": null, "created_at": "…", "updated_at": "…",
  "lines": [ … ] }
```

`recount_reason` is the reason of the latest send-back (shown to the counter). `status_reason` is the cancel reason.

**Counter line** (any caller without `count.finalise`, in every status, FINALISED included):

```json
{ "id": "…", "line_no": 1, "item_id": "…", "item_code": "ITM-000021", "item_name": "Rice Sella", "base_uom": "KG",
  "counted_quantity": "48.000000", "counted_at": "…", "counted_by": "u-1", "counted_by_name": "Asad Ali", "note": null,
  "to_recount": false }
```

`to_recount` is true while the count is COUNTING and the finaliser chose this line for the current round.

**Finaliser line** (`count.finalise`) adds: `book_at_count`, `book_now`, `moved_since_count`, `movements_since_count`, `difference_quantity` (= counted − book at count), `balance_after_finalise` (= book now + difference), `adjustment_blocked` (difference < 0 and balance after < 0, OQ-9), `incoming_transfers_pending` (SENT transfers of this item to the location, OQ-8) and `result` (`{ book_at_finalise, difference_quantity, adjustment_movement_id, created_at }` once finalised, else null). For a FINALISED count `book_now` is the book at finalise and `moved_since_count` is book at finalise − book at count (they no longer drift).

The fields are picked by one allow-list serializer (`src/inventory/domain/stock-count-view.ts`); a unit test pins the exact key lists, and an integration test calls every endpoint as a counter and fails on any hidden key (design 5.6).

`StockCountSummary`: `id, count_number, location_id, location_name, scope, status, round, line_count, counted_line_count, started_by, started_by_name, created_at, updated_at, submitted_at, finalised_at` — no difference figure.

## Errors

| Code | When |
|---|---|
| 404 `COUNT_NOT_FOUND` | unknown id, another branch, outside a Kitchen user's set |
| 404 `NOT_FOUND` | start / add with a location or item of another branch (or outside the kitchen set) |
| 409 `COUNT_ALREADY_OPEN` | the location already has a COUNTING / SUBMITTED count; body `{ count_id, count_number }` |
| 400 `NO_ITEMS_TO_COUNT` | scope ALL and no active item has a ledger entry at the location |
| 409 `NO_STOCK_RECORD` | a chosen item has no ledger entry at the location; body `{ items: [{ item_id, item_name }] }` |
| 409 `ITEM_ALREADY_IN_COUNT` | add lines: the item is already on the count; body `{ item_ids }` |
| 409 `ITEM_INACTIVE`, `LOCATION_INACTIVE` | start, add, finalise (ADR-0016 D-02) |
| 409 `COUNT_STATUS_CONFLICT` | action not allowed in the current status (also the loser of two concurrent actions) |
| 400 `UNKNOWN_COUNT_LINE` | entries / send-back name a line of another count; body `{ line_ids }` |
| 400 `COUNT_INCOMPLETE` | submit with lines without a quantity; body `{ line_ids }` |
| 400 `RECOUNT_LINES_REQUIRED` | send-back without `line_ids` (or empty) |
| 409 `COUNT_CHANGED` | finalise with a `round` that is no longer current; body `{ round }` |
| 409 `PENDING_TRANSFERS_TO_LOCATION` | finalise while an item on the count has a SENT transfer to this location; body `{ lines: [{ line_id, item_name, transfer_numbers }] }` |
| 403 `APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY` | Q-046 (ADR-0019 update 3): the finaliser is not Owner / Manager and a line has a positive difference for an item that needs kitchen approval at a kitchen or its freezer; body `{ lines: [{ line_id, item_id, item_name }] }`; nothing written |
| 409 `COUNT_ADJUSTMENT_NEGATIVE` | finalise would write an adjustment that takes the balance below zero; body `{ lines: [{ line_id, item_name, book_now, difference_quantity }] }` — send those lines back for recount |
| 400 `RESERVED_REASON` | manual adjustment with a "Stock count CNT-…" reason |
| 409 `LOCATION_HAS_OPEN_COUNT` | `PATCH /api/inventory/locations/:id { active: false }` while the location has an open count |

Messages a counter can receive never contain a quantity.

## How the figures are made (design 1.5, 5)

- Every ledger row gets `stock_movement.ledger_seq`, drawn by a trigger **after** the item + location advisory lock. Rows written before the migration keep NULL (they lie before any count).
- Saving a counted quantity runs the line trigger: it locks the count header, takes the same advisory lock, then in a later statement stores `book_at_count` = balance and `ledger_seq_at_count` = last `ledger_seq` of the pair, and `counted_at`. The API cannot write these columns (no grant); values sent by the schema owner are overridden. Re-saving the same quantity keeps them; emptying a line clears them.
- The service saves entries one UPDATE per line in item-id order (the global lock order), so saves never deadlock with transfers or finalise.
- Finalise (one transaction): count header `FOR UPDATE` → status and round → location `FOR SHARE` → items `FOR SHARE` (id order) → pending-transfer check → advisory locks (item order) → book now → negative check → one `ADJUSTMENT` per non-zero difference with reason `Stock count CNT-…` (normal movement audit, actor = finaliser) → one `stock_count_result` per line → FINALISED. Triggers re-check every result against the line and the ledger.
- History: lines are updatable only while COUNTING; results, audit and the header after FINALISED / CANCELLED are frozen; nothing can be deleted. `stock_count_audit` stores before / after (book values included) for START, ADD_LINES, SAVE (touched lines only), SUBMIT, SEND_BACK, FINALISE, CANCEL; no API reads it.
