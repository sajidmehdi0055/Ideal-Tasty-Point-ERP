# Performance batch 1: API contract changes (ADR-0021)

Date: 2026-12-09. Branch `perf/batch-1`. Binding: [ADR-0021](../decisions/ADR-0021-speed-first.md) D-01 / D-03; plan: [performance-audit-2026-12.md](performance-audit-2026-12.md) section 4, "start now" slices A1–A4, B1/B2, the backend half of D, E (screens outside S2) and G. Measurements: section 6 of the audit.

Every change is **additive** (new fields, new optional query parameters, new response headers), except one deliberate default: `GET /api/inventory/stock/movements` now answers one page (100 rows by default), see A1. Error shapes are unchanged; a bad paging or filter parameter is `400 VALIDATION_ERROR` (no new error code).

## Paging (all paged lists)

- The body stays a plain JSON array.
- Query `limit` (integer 1–500) and `cursor` (opaque; copy it from the previous answer).
- When more rows follow, the answer carries `X-Next-Cursor: <cursor>` and `X-Result-Truncated: true` (the header of INV-ITEM-LIST-001). On the last page both are absent.
- Keyset paging, never OFFSET: a row added after page 1 was read appears on a reload at the top and never shifts or repeats rows inside the following pages.
- A cursor this server did not write, or a cursor of another list, is `400 VALIDATION_ERROR` (also a forged timestamp or ledger number out of range). A pack-variant cursor naming a row of another branch gives an empty page.
- `search` is trimmed, at most 100 characters, case-insensitive substring, `%` `_` `\` matched literally; blank = no filter. Dates are plain `YYYY-MM-DD` business dates (Asia/Karachi); `date_from` after `date_to` is 400.

## Opening stock and adjustments

`POST /api/inventory/stock/opening` and `POST /api/inventory/stock/adjustments` add `balance_after` (decimal string) to the movement they answer.

## A1 `GET /api/inventory/stock/movements` (stock.view)

- Newest first by `ledger_seq` (the ledger order number of slice S3). Rows written before migration `202612090040` have no `ledger_seq`; they come after all numbered rows, newest `created_at` first.
- **Paged by default:** 100 rows when `limit` is left out (was: the whole ledger). The Stock Ledger screen is the only caller.
- Filters (all optional, combinable): `item_id`, `location_id`, `movement_type` (one type or a comma list, e.g. `RECEIPT,ADJUSTMENT`), `date_from`, `date_to`, `search` (item name or code). Branch and Kitchen scope as before.
- Each row adds `ledger_seq` (bigint as a string, or null), `item_code`, `item_name`, `base_uom`, `location_name`.

## B1 balances and negative balances

`GET /api/inventory/stock/balances` and `GET /api/stock/negative-balances`: same rows, same order, same fields; only the SQL changed (aggregate first; negative pairs first). A comparison test runs the earlier SQL beside the new one.

## A2 `GET /api/inventory/purchases` (purchase.view)

- Without `limit` and `cursor`: every record, as before. With either: one page (`limit` default 100).
- Filters: `supplier_id`, `item_id`, `date_from`, `date_to` (purchase date), `search` (item name or code, supplier, brand or pack unit name).
- `summary=true` adds the header `X-Purchase-Summary: {"record_count","item_count","pack_variant_count","supplier_count","latest":{"purchase_date","rate"}|null}` — whole-history figures of the branch, for the screen's tiles.
- Order: `purchase_date`, `created_at`, `id`, newest first (the `id` tie-break is new).
- Every row and the `POST` answer add `supplier_name`, `item_code`, `item_name`, `base_uom`, `brand_name`, `pack_uom_name`, `conversion_factor`.

## A3 purchase orders (po.view)

- `GET /api/inventory/purchase-orders`: without `limit` / `cursor` every matching PO, as before (the receive-goods dialog relies on it). New filters `supplier_id`, `date_from`, `date_to` (order date), `search` (PO number or supplier name), plus paging. `summary=true` adds `X-Purchase-Order-Summary: {"ISSUED":n,"PARTIALLY_RECEIVED":n,"RECEIVED":n,"CLOSED":n,"CANCELLED":n}` (the branch's POs per status).
- Every PO detail answer (`GET /:id`, create, edit, cancel, close) adds `supplier_name`, and on every line `item_code`, `item_name`, `base_uom`, `brand_name`, `pack_uom_name`, `conversion_factor`. The audit snapshots (`purchase_order_audit`) keep the plain detail without these names.

## A4 `GET /api/inventory/pack-variants` (pack_variant.view)

- Without `limit` / `cursor` the whole catalogue, as before (purchase, PO and receiving forms read it). Filters `item_id`, `brand_id`, `active=true|false`, `search` (item name or code, brand, pack unit); paging ordered by `created_at`, `id`.
- Every row and the `POST` / `PATCH` answers add `item_code`, `item_name`, `base_uom`, `item_active`, `brand_name`, `brand_active`, `pack_uom_name`, `pack_uom_active`.

## E row-level updates (screens)

- Opening stock and adjustments answer with `balance_after` (the item + location balance read right after the save, in the same transaction under the pair lock). The Stock Ledger puts exactly that value in the row, so a movement by another user meanwhile is included.
- "Load more" never shows a row twice: rows of a next page whose id is already shown (e.g. a record saved on this screen) are dropped.
- Order of saved rows: each screen orders loaded and saved rows with **one** comparator — masters, locations, pack variants and balances by name with `localeCompare('en', { sensitivity: 'base' })` (`byName`) on load and after a save; purchases by the server's own key (purchase date, created time, id, newest first), which compares the same in every collation. The order of the server's answer (database collation) is therefore never mixed with a different client order.

## D Conditional GET on master-data lists

`GET` of `/api/inventory/uoms`, `/brands`, `/suppliers`, `/locations`, `/pack-variants`, `/items` and `/api/permissions` answer with a weak `ETag` (SHA-256 of the body) and `Cache-Control: private, no-cache`. A request with a matching `If-None-Match` gets `304 Not Modified` with no body. The browser revalidates on every use, so a change is seen at once. The route still checks login and permission before the 304.

## G Compression

JSON and text bodies of at least 1 KB are sent with `Content-Encoding: br` (quality 5) or `gzip` (level 6) when the request's `Accept-Encoding` allows it (q-values honoured; brotli preferred), with `Vary: Accept-Encoding`. Never for 204 / 304 / HEAD or `/api/auth/` answers, never twice, never for streams (Server-Sent Events, files) or `text/event-stream`. Node's own `zlib` in an `onSend` hook (`src/http/performance-hooks.ts`), asynchronous (thread pool). No dependency. A reverse proxy (P3) may take this over later.

## Indexes (migration `202612090060_perf_list_indexes`)

`stock_movement (location_id, ledger_seq DESC)`, `stock_movement (item_id, ledger_seq DESC)`, `stock_movement (created_at DESC, id DESC) WHERE ledger_seq IS NULL`, `purchase_record (purchase_date DESC, created_at DESC, id DESC)`, `purchase_record (supplier_id, purchase_date DESC, created_at DESC, id DESC)`, `purchase_order (branch_id, status, order_date DESC, created_at DESC, id DESC)`. `CREATE INDEX` only; Down drops them. No grant change.

## Upgrade

Stop the API, `npm run migrate` with the migration-owner URL (owner approval needed for `erp_local`), start the new build **and the new frontend together** (the Stock Ledger screen of an older frontend would show only the newest 100 movements). `runtime-grants.sql` needs no change for this batch (re-running it is harmless).
