# Performance batch 2: API contract changes (ADR-0021)

Date: 2026-12-10. Branch `perf/batch-2`. Binding: [ADR-0021](../decisions/ADR-0021-speed-first.md) D-01 / D-03; plan: [performance-audit-2026-12.md](performance-audit-2026-12.md) section 4 (A5, A6, A7, C, the frontend half of D, E); measurements: section 7 of the audit. Batch 1: [perf-batch-1-contract.md](perf-batch-1-contract.md) (paging rules, cursor errors, search rules: unchanged and used here).

Every change is **additive**: new optional query parameters, new response headers, new fields in answers. Without `limit` / `cursor` / `summary` every list answers exactly the rows it answered before (older frontends keep working). Error shapes are unchanged; a bad paging or filter parameter is `400 VALIDATION_ERROR`. **Summary headers** (`X-Receipt-Summary`, `X-Transfer-Summary`, `X-Requisition-Summary`, and batch 1's `X-Purchase-Summary`, `X-Purchase-Order-Summary`) are JSON written in ASCII only: every character outside printable ASCII is a `\uXXXX` escape, so a name in Urdu cannot break the header; `JSON.parse` restores it (security review 2026-12-10). Audit snapshots (`goods_receipt_audit`, `stock_transfer_audit`) keep the plain objects without the display fields.

## A5 `GET /api/inventory/receipts` (receipt.view)

- Filters (optional, combinable): `supplier_id`, `location_id`, `purchase_order_id`, `origin=po|direct` (received against a purchase order, or direct), `date_from`, `date_to` (receipt date), `search` (supplier name, supplier bill number or PO number).
- Paging: `limit` / `cursor`, order `receipt_date`, `created_at`, `id`, newest first (the `id` tie-break is new).
- `summary=true` adds `X-Receipt-Summary: {"total","this_month","against_po","suppliers","latest":{"receipt_date","supplier_name"}|null}` — the branch's receipts whatever the filters (`this_month`: the current Asia/Karachi calendar month), for the screen's tiles.
- `POST` and `GET /:id` add `supplier_name`, `location_name`, `po_number` (null on a direct receipt) and on every line `item_code`, `item_name`, `base_uom`, `brand_name`, `pack_uom_name`.

## A6 `GET /api/inventory/transfers` (transfer.view)

- Filters: `status` and `requisition_id` as before, plus `origin=demand|direct` (sent from a kitchen demand, or direct) and `search` (transfer number, from / to location name, demand number).
- Paging: `limit` / `cursor`, order `created_at`, `id`, newest first.
- `summary=true` adds `X-Transfer-Summary: {"SENT":n,"RECEIVED":n,"CANCELLED":n}` — the caller's visible transfers per status (a Kitchen user's scope applies), for the tiles and the Stock Ledger "in transit" tile (`?status=SENT&limit=1&summary=true`).
- `POST` (send), `POST /:id/receive`, `POST /:id/cancel`, `GET /:id` and the transfer in the answer of `POST /api/inventory/requisitions/:id/send` add `from_location_name`, `to_location_name` and on every line `item_code`, `item_name`, `base_uom`.

## A7 `GET /api/inventory/requisitions` (requisition.view)

- Filters `status` (comma list), `kitchen_location_id`, `waiting_approval=true`, `can_send=true` as before, plus `search` (demand number or kitchen name). `waiting_approval` and `can_send` now match only open demands (`OPEN` / `PARTLY_SENT`), which is what the tabs always showed.
- Paging: `limit` / `cursor`, order `created_at`, `id`, newest first. The per-line progress is read only for the demands of the page.
- `summary=true` adds `X-Requisition-Summary: {"open","waiting_approval","can_send","total"}` within the caller's scope (the tab counts).

## S2 demand progress view (migration `202612100020_perf_batch2_indexes_demand_progress`)

`stock_requisition_line_progress` keeps its columns, rows and meaning. Each line now sums its own closures and its own non-cancelled transfer lines (`LEFT JOIN LATERAL … WHERE … = l.id`) instead of grouping every demand-linked transfer line of the database and joining the result. A demand's detail reads only its own lines' rows (cost grows with the demand, not with the history). An integration test compares the new view with the 0050 definition row by row; Down restores the 0050 definition exactly.

Indexes (same migration, `CREATE INDEX` only; Down drops them): `stock_transfer (created_at DESC, id DESC)`, `stock_transfer (status, created_at DESC, id DESC)`, `goods_receipt (receipt_date DESC, created_at DESC, id DESC)`, `stock_requisition (created_at DESC, id DESC)`. No grant change.

## Frontend (no API change)

- **C code splitting:** every screen is its own chunk (`React.lazy` + `Suspense`); React, React DOM and React Router are one `vendor` chunk (rolldown `codeSplitting.groups`); a sidebar link preloads its screen's chunk on hover / focus.
- **D master-data store** (`src/lib/master-data.ts`): units, brands, locations, suppliers and the permission matrix are kept for the signed-in session and revalidated with `If-None-Match` on every use (a `304` serves the held copy; screens opening together share one request; a save on this device patches the copy; sign-out drops it).
- **E row-level updates:** Stock Transfers (send, receive, cancel), Goods Receiving (receive) and Item Master (create, edit; a session list store) put the saved row from the save's answer on screen and update the tiles locally — no list is read again. The demand detail already shows approve, send-from-demand and close-remainder answers in place; the demands list reads its first page when opened.
- Screens read one page of 50 (Transfers, Receiving, Demands) with "Load more"; filters and search go to the server; the tiles come from the summary headers.
- Stock Ledger balances: rows are memoised, and the table renders the first 100 balances and 100 more as it is scrolled (all rows are loaded; nothing is fetched).

## Upgrade

Stop the API, `npm run migrate` with the migration-owner URL (owner approval needed for `erp_local`), start the new build and the new frontend. `runtime-grants.sql` needs no change (`CREATE OR REPLACE VIEW` keeps the view's grants).
