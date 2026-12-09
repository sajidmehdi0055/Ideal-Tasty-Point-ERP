# Performance audit, December 2026 (ADR-0021 D-04 step 1)

Date: 2026-12-09. Scope: everything on main `2edabfa`, plus the kitchen demand screens of S2 (`feat/kitchen-s2` at `84dd827`, read-only, in review). Binding targets: [ADR-0021](../decisions/ADR-0021-speed-first.md) D-03. This is an audit and a plan. No product code was changed.

**What it is:** a report of measurements, with a fix plan for the Master to turn into task briefs. **What it is not:** a design or a business decision. Section 4 marks every item that needs an Architecture / Database review or owner approval (new dependency, architecture change).

## 0. Summary

| # | Problem | Measured | D-03 target missed |
|---|---|---|---|
| 1 | **Stock Ledger, Movements tab, loads the whole ledger.** `GET /api/inventory/stock/movements` has no paging. The screen renders every row. | 50 000 movements: **13.2 MB** JSON (1.6 MB gzip), API p50 279 ms / p95 394 ms. Rendering took **87 s** on a CPU slowed 4×. Downloading it takes about 5 s on 20 Mbit/s WiFi. | API < 200 ms; first screen < 2 s |
| 2 | **Big lists are loaded whole, then filtered and searched in the browser.** Transfers, receipts, purchases, POs, counts and S2 demands have no paging. Purchases and receipts have no server filter at all. | Transfers: 2 042 rows, 740 KB, **3.2 s** until the screen shows (CPU 4×). Purchases: 3 122 rows, 865 KB, **5.4 s**. Receipts: 644 rows, 219 KB, 1.6 s. | API < 200 ms (grows with data); first screen |
| 3 | **A save reloads the whole list**, not only the changed row. This happens on Transfers (send / receive / cancel), Receiving, Purchases, Locations, Suppliers, Brands, Units, Pack variants, Users and Item Master. | After one transfer is saved, 2 requests run (all transfers, 740 KB, plus all locations), then 2 042 rows are drawn again. That is about 3 s on a phone stand-in. | Save on screen < 300 ms |
| 4 | **Endpoints answer with ids only, so the screen makes more requests**, including one request per item. | Purchases opens with **6 requests** (1.16 MB), plus one `GET /items/:id` for each item not in the first 500. A transfer / receipt detail is 1 request **+ one per distinct item**. A PO detail is 6+ requests. Locations are fetched again on 7 screens and suppliers on 4. | One request per screen view (D-01.2) |
| 5 | **One 817 KB JavaScript file for the whole app** (229 KB gzip). No route code splitting. The API sends **no compression and no ETag**. | 25 routes in one chunk; react-dom + react-router + zod make 48 % of it. S2 grows it to 863 KB. API JSON is 9–11× bigger than it needs to be on the wire (transfers 740 → 70 KB gzip). | First screen < 2 s (met today for Item Master: 0.6–1.3 s, but the trend is upward) |
| 6 | **Balances and minus-stock read the whole ledger on every call.** The query shape sorts wide joined rows and spills to disk. | Balances: API p50 71 ms. The query takes 113 ms, and a rewrite of the same query takes **17 ms**. Minus stock: 122 / 163 ms with **0 rows**, and the query takes 219 ms. Both grow with every movement. | API < 200 ms within about a year of data |

What is already good:

- Saves are fast on the server: 7–66 ms p50, ≤ 130 ms max (3.4).
- Auth costs 1 query per request (about 2 ms).
- Counts (S3) save row by row.
- The PO detail and the S2 demand detail update in place from the save response.
- The S2 demand list and detail carry display names.
- Item Master searches on the server.
- The first screen after login meets D-03 today.

## 1. Method and environment

- **Database:** a fresh `perf_audit_test` (PostgreSQL 16.15, local, `work_mem` 4 MB default) with its own migration and runtime roles. It was migrated, given `runtime-grants.sql`, and an Owner was created with `npm run user:create-owner`. Then `npm run demo:load -- --owner perf.owner` ran (65 items, 46 pack variants, 8 locations, 52 opening rows). The database and both roles were dropped afterwards. `erp_local` was never touched.
- **Bulk data** came through the API with [`backend/scripts/perf/seed-bulk.mjs`](../../backend/scripts/perf/seed-bulk.mjs), so the same services, triggers and audit rows ran:
  - 300 POs (900 lines)
  - 602 goods receipts (2 408 lines and purchase records)
  - 2 000 transfers of 3 lines each (90 % received, 5 % cancelled, 5 % in transit)
  - positive adjustments up to **50 000 ledger rows** (52 121 after the save timings), then `VACUUM ANALYZE`

  In a busy restaurant this is roughly a year of activity: about 140 movements a day.
- **API:** `tsx src/server.ts` on port 3917 with the normal Fastify logger. The test VM has 2 vCPU and 8 GB RAM, with client and server on localhost, so network time is **not** included in the API figures.
- **Timing:**
  - [`time-endpoints.mjs`](../../backend/scripts/perf/time-endpoints.mjs): 2 warm-up calls, then 30 sequential calls per endpoint. It reports p50 / p95 / max and the response size plain, gzip and brotli.
  - [`time-saves.mjs`](../../backend/scripts/perf/time-saves.mjs): saves, 20 calls each.
  - [`screen-requests.py`](../../backend/scripts/perf/screen-requests.py): the requests per screen and the first-screen time. It uses Python Playwright from the agent workstation, not a project dependency. The production build is served by `vite preview`, and `/api` is forwarded to the API.
  - The big-list render times came from a one-off Playwright run with the same setup: CPU slowed 4×, time from opening the screen until every row was in the DOM.
  - The scripts use only Node 24 built-ins (`fetch`, `zlib`). No dependency was added.
- **Phone stand-in:** Chrome with the CPU slowed 4× through CDP. Two network profiles: "restaurant WiFi" (20 ms, 20 Mbit/s) and "4G" (80 ms, 4 Mbit/s), applied to the static files. API calls go through Playwright's fetch, so they are not slowed.
- **Frontend bundle:** `npm run build` (Vite 8). A per-library split was worked out from the source map. For S2, `vite build` was run into a temporary folder. `dist/` and the temporary folders were deleted.
- **Limits of the numbers:**
  - The VM is not a phone, and localhost is not WiFi.
  - The demo has 65 items; a real catalogue may have several hundred, and item-based figures grow with it.
  - S2 was not loaded into the database (see 3.6).

## 2. Frontend

### 2.1 Bundle (production build, main `2edabfa`)

| File | Size | gzip | brotli |
|---|---:|---:|---:|
| `index-*.js` (the whole app) | 816.8 KB | 229.1 KB | 186.9 KB |
| `index-*.css` | 42.1 KB | 9.0 KB | 7.8 KB |
| 2 × Manrope woff2 | 15.1 + 24.8 KB | (already compressed) | |

S2 branch: `index-*.js` 862.5 KB, 239.7 KB gzip (+45.7 KB, of which `features/stock/demands` is 40.6 KB).

**What is inside the single chunk** (bytes after minification, from the source map):

| Part | KB | Share |
|---|---:|---:|
| react-dom | 208.7 | 25.6 % |
| react-router | 93.9 | 11.5 % |
| zod (used only by `items/validation.ts` and `uom/validation.ts`) | 77.5 | 9.5 % |
| react + scheduler | 11.7 | 1.4 % |
| design-system | 41.9 | 5.1 % |
| stock/counts, stock/ledger, stock/receiving, stock/transfers | 39.3 + 37.4 + 37.2 + 35.5 | 18.4 % |
| purchasing (POs 29.2, purchases 21.5) | 50.7 | 6.2 % |
| app shell 19.4, locations 17.8, data import 19.4, users 22.0, pack variants 12.4, others | ~155 | 19 % |

- **Code splitting: none.** `frontend/src/App.tsx` imports all 25 route screens statically, and `vite.config.ts` has no `manualChunks` / code-splitting setting.
- Vite already warns: "Some chunks are larger than 500 kB".
- Every user downloads and parses the whole app on the first screen, including the Data import tool, Users and Roles, which are Owner-only. A Kitchen user does the same.

### 2.2 First screen

- After login, an Owner or Manager lands on the first allowed sidebar entry, `/items` (Item Master). Kitchen users land on their first allowed entry.
- Loaded on that screen:
  - `index.html`, 1 JS, 1 CSS and 2 fonts
  - `POST /api/auth/refresh` (start-up session check)
  - `GET /api/inventory/items` (default limit 200; 65 items = 18.9 KB, uncompressed)

| Phone stand-in (CPU 4× slower) | Open URL → login form (cold cache) | Sign in → Item Master rows | Reload → rows (warm cache) |
|---|---:|---:|---:|
| Restaurant WiFi (20 ms, 20 Mbit/s) | 688 ms | 608 ms | 608 ms |
| 4G outside (80 ms, 4 Mbit/s) | 1 342 ms | 610 ms | 1 012 ms |

**D-03 "first screen < 2 s, warm cache" is met today for Item Master.** The margin will shrink as screens are added: S2 adds +46 KB, and POS, Waiter and Kitchen screens follow. A Kitchen or Store Keeper user whose first screen is a stock list pays for the list problems in 2.4.

Static file serving in production is not decided yet (P3). `vite preview` sent gzip with `Cache-Control: no-cache` on the hashed assets. Production should serve hashed `/assets/*` as `immutable` and `index.html` as `no-cache`.

### 2.3 Requests per screen view

Measured requests on open, with Playwright opening each screen by URL. The start-up refresh is left out, and the data set is the bulk one from section 1. Requests after a save or a filter come from reading the code.

| Screen | On open (measured) | API bytes on open | After a save | Filter / search |
|---|---|---:|---|---|
| Item Master `/items` | 1: items (limit 200) | 18 KB | Form page saves → back to the list → whole list again | Search: server, debounced, 1 request |
| Item form `/items/:id/edit` | 1: item | <1 KB | Uses the response | — |
| Catalog settings: Units | 1: uoms | 3 KB | Whole list again | Browser |
| Catalog settings: Brands tab | 1: brands | 2 KB | Whole list again | Browser |
| Catalog settings: Pack variants tab | 4: pack-variants, brands, uoms, items?limit=500 (+1 `GET /items/:id` per item not in the first 500) | 36 KB | **All 4 again** | Browser |
| Suppliers | 1: suppliers | 2 KB | Whole list again | Browser |
| Purchases & Rates | **6**: purchases (all), suppliers, pack-variants, brands, uoms, items?limit=500 (+N) | **1 161 KB** | Purchases again (and the item lookup when new items appear) | Browser |
| Rate comparison | +1 per choice | <1 KB | — | — |
| Purchase Orders | 2: purchase-orders (all), suppliers; +3 (packs, brands, uoms) when "New PO" opens | 96 KB | Goes to the detail page | Status tab: server, 1 request; search: browser |
| PO detail `/purchase-orders/:id` | 6+: PO, suppliers, pack-variants, brands, uoms, items?limit=500 (+N) | ~40 KB | **Uses the response (good)** | — |
| Stock Locations | 2: locations, balances (all) | 53 KB | Both again | Browser |
| Stock Ledger, Balances tab | 3: locations, balances (all), transfers?status=SENT | 90 KB | Balances again (adjust / opening) | Location: server (balances again) |
| Stock Ledger, **Movements tab** | +2: **movements (all, unpaged)**, balances | **13.2 MB** at 50 k rows | — | Item / location: server (2 requests); text / type: browser |
| Goods Receiving | 5: receipts (all), locations, pack-variants, brands, uoms | 256 KB | Receipts + locations again | Browser only |
| Receive goods dialog | +2: suppliers, purchase-orders (all statuses); choosing a PO: +1 PO +1 per item | ~100 KB | — | — |
| Receipt detail | 1 + **1 per distinct item** | | — | — |
| Stock Transfers | 2: transfers (all), locations | **757 KB** | **Both again** (send, receive, cancel) | Status tab and search: browser |
| Transfer detail / Receive / Cancel | 1 + **1 per distinct item** (useItemLookup) | | Whole list again | — |
| Send transfer dialog | +1: balances of the source location; item picker: 1 per search | 10 KB | Whole list again | Item search: server |
| Minus stock | 1: negative-balances | 0 KB (no rows; 163 ms p95) | Whole list again | Browser |
| Stock counts | 2: counts (all), locations | 1 KB | — | Browser |
| Count sheet / review | 1: count | | **Row by row (good)**; submit / finalise use the response | — |
| Users | 1: users | <1 KB | Whole list again | — |
| Roles & permissions | 1: permissions | 5 KB | Uses the response | — |
| S2 Demands (read from the code) | 1: requisitions (all; the server filters exist but are not used, tabs filter in the browser) | | New demand → detail page | Browser |
| S2 Demand detail | 1: requisition (with item names and transfer refs) | | **Uses the response (good)** | — |
| S2 New demand / Send from demand | +1: locations; item picker on the server | | — | — |

**Master data fetched again on many screens:**

- `GET /api/inventory/locations` on 7 screens and 3 dialogs (Ledger, Locations, Receiving, Transfers, Counts, Users dialog, S2 dialogs).
- `suppliers` on 4 screens and 1 dialog.
- `pack-variants` + `brands` + `uoms` on 4 screens.
- `items?limit=500` on 3 screens.

Nothing is kept between screens. Every screen visit fetches again.

**Saves that reload the whole list** (D-01.1): Transfers (3 actions), Receiving, Purchases, Stock Locations (create / rename / deactivate / reactivate), Ledger balances (adjust / opening), Suppliers, Brands, Units, Pack variants (4 requests), Users, Item Master (via navigation), Minus stock.

**Row-level already:** count sheet entries, PO detail, Roles & permissions, S2 demand detail.

### 2.4 Big lists in the browser

No list is virtualised or paged in the browser. Every row goes into the DOM.

| Screen (CPU 4× slower) | Rows | Open → all rows shown |
|---|---:|---:|
| Stock Transfers | 2 042 | 3 234 ms |
| Goods Receiving | 644 | 1 602 ms |
| Purchases & Rates | 3 122 | 5 435 ms |
| Stock Ledger → Movements tab | 52 122 | **87 304 ms** |

## 3. Backend

### 3.1 Endpoint timings (bulk data, localhost, 30 calls each)

| Endpoint | Rows | p50 ms | p95 ms | Size KB | gzip KB | Paging / filters |
|---|---:|---:|---:|---:|---:|---|
| `GET /auth/me` (auth cost only) | – | 1.8 | 6.0 | 0.8 | 0.4 | |
| `GET /inventory/items` (default limit 200) | 65 | 3.3 | 6.3 | 18.9 | 3.3 | search, active, limit ≤ 500, `X-Result-Truncated` |
| `GET /inventory/items/:id` | 1 | 1.9 | 3.7 | 0.3 | 0.2 | |
| `GET /inventory/uoms` / `brands` / `suppliers` / `locations` | 8–20 | 1.7–2.1 | 2.0–5.5 | 2.0–3.5 | 0.5–0.7 | none (small masters, fine) |
| `GET /inventory/pack-variants` | 46 | 2.3 | 19.8 | 14.5 | 2.9 | none; **ids only** |
| `GET /inventory/stock/balances` (all) | 217 | **71.0** | 77.0 | 49.7 | 4.1 | item_id, location_id |
| `GET /inventory/stock/balances?location_id` | 43 | 19.3 | 29.4 | 9.7 | 2.0 | |
| **`GET /inventory/stock/movements` (all)** | **50 000** | **278.9** | **393.8** | **13 193** | 1 582 | item_id, location_id; **no paging; ids only** |
| `GET /inventory/stock/movements?location_id` (Main Store) | 15 810 | 119.8 | 164.3 | 4 119 | 479 | |
| `GET /inventory/stock/movements?item_id` | 1 321 | 13.2 | 45.5 | 348 | 39 | |
| `GET /stock/negative-balances` | 0 | **122.4** | **163.3** | 0 | 0 | none |
| `GET /inventory/transfers` (all) | 2 000 | 21.4 | 42.3 | **740** | 70 | status; **no paging** |
| `GET /inventory/transfers?status=SENT` | 100 | 3.2 | 3.5 | 37 | 4 | |
| `GET /inventory/transfers/:id` | 3 lines | 2.5 | 3.4 | 1.5 | 0.6 | lines carry **item_id only** |
| `GET /inventory/receipts` (all) | 602 | 7.7 | 23.7 | 219 | 19 | **none** |
| `GET /inventory/receipts/:id` | 4 lines | 2.6 | 3.3 | 2.1 | 0.9 | lines: item / brand / pack ids only |
| `GET /inventory/purchases` (all) | 2 408 | 19.5 | 56.3 | **865** | 101 | **none; ids only** |
| `GET /inventory/purchases/rate-comparison` | – | 5.2 | 8.7 | 2.2 | 0.9 | |
| `GET /inventory/purchase-orders` (all) | 300 | 7.4 | 9.3 | 94 | 12 | status; no paging |
| `GET /inventory/purchase-orders/:id` | 3 lines | 3.2 | 11.1 | 1.3 | 0.6 | supplier and lines: ids only |
| `GET /inventory/counts`, `/users`, `/permissions` | small | 2.3–2.5 | 3.9–7.8 | ≤ 5.8 | ≤ 1.1 | counts: status, location_id |

For comparison, the same endpoints on the demo data alone (52 movements, no transfers) were all ≤ 6 ms p50. The time that is above that comes from growth in the data, not from fixed overhead.

**Network time is not included in the table.** The table is localhost-only, but the uncompressed sizes are what goes over the WiFi today. For example, the transfers list costs about 0.3 s more on 20 Mbit/s and 1.5 s more on 4 Mbit/s. All movements cost 5.3 s and 26 s.

### 3.2 EXPLAIN (ANALYZE, BUFFERS) on the slowest queries (52 121 ledger rows)

| Query | Plan | Time |
|---|---|---:|
| Q1 movements, all (current) | Seq Scan `stock_movement` 52 121 rows → Hash Join `stock_location` → **Sort external merge, Disk 5.1 MB** on `created_at DESC, id` | 47.9 ms. The endpoint takes 279 ms: **about 80 % of the time is Node mapping rows and building 13 MB of JSON**. |
| Q6 newest 50 movements, ordered as today (`created_at DESC, id`) | Seq Scan 52 121 + top-N heapsort (no index on `created_at`) | 27.2 ms, and grows with the ledger |
| Q6b newest 50, ordered by `ledger_seq DESC` (keyset) | **Index Scan Backward `stock_movement_ledger_seq_key`** (an index that already exists) | **0.07 ms** |
| Q6d newest 50 of one location, as today | Bitmap scan `stock_movement_location_item_idx` 6 968 rows + top-N sort | 4.7 ms |
| Q6c the same with a trial index `(location_id, ledger_seq DESC)` | Index scan, 50 rows | 0.15 ms |
| Q2 balances, all (current) | Seq Scan 52 121 → joins to location, item, uom → **Sort external merge, Disk 4.8 MB** on the wide text group key → GroupAggregate | 113.2 ms |
| Q2 with `work_mem = 16MB` | Same plan, sort in memory | 84.5 ms |
| Q2b with a trial covering index `(location_id, item_id) INCLUDE (quantity_delta)` | The planner did not use it (same plan) | 103.3 ms |
| **Q2c the same result, aggregate first** (`SELECT item_id, location_id, sum(...) FROM stock_movement GROUP BY 1,2`, then join names) | HashAggregate 52 121 → 226 rows, then the joins | **17.0 ms (6.6× faster), no index** |
| Q3 negative balances (current) | A window `sum() OVER (PARTITION BY item, location ORDER BY created_at, id)` over the whole ledger, sort spilled to disk, the CTE scanned 3× (temp read 1 799 blocks) | 219.3 ms, returning 0 rows |
| Q4 transfers list | Seq Scan 2 042 + correlated `count(*)` per row (Index Only Scan, 2 042 loops) + quicksort | 8.4 ms (the endpoint takes 21–42 ms because of 740 KB of JSON) |
| Q5 purchases list | Seq Scan 3 122 + Hash Join item + quicksort | 6.3 ms (the endpoint takes 20–56 ms because of 865 KB) |
| Q7 one item+location balance (adjust / transfer check) | Bitmap scan `stock_movement_pair_seq_idx`, 564 rows summed | ~0.5 ms for the pair itself |

The trial indexes were created only in the disposable database and dropped right away.

**Two lessons from the plans:**

1. The lists are not slow because of the database. They are slow because they send everything, and Node turns every row into JSON.
2. Balances and minus stock are slow because of the query shape, and every new movement makes them slower. Indexes alone do not fix them.

### 3.3 Missing indexes (for the queries that slices A / B introduce)

| Table | Index | For |
|---|---|---|
| `stock_movement` | `(location_id, ledger_seq DESC)` | Paged ledger per location (Q6c: 4.7 → 0.15 ms). All-locations paging already has the unique `ledger_seq` index (Q6b). |
| `stock_movement` | `(item_id, ledger_seq DESC)` | Paged history of one item across locations. The existing `(item_id, location_id, ledger_seq)` covers item + location only. |
| `stock_transfer` | `(created_at DESC, id)` and `(status, created_at DESC, id)` | Paged transfers list, newest first, with or without the status tab. Today: seq scan + sort. |
| `goods_receipt` | `(receipt_date DESC, created_at DESC, id)` | Paged receipts list for the branch. The existing index starts with `location_id`. |
| `purchase_record` | `(purchase_date DESC, created_at DESC, id)`; `(supplier_id, purchase_date DESC)` if a supplier filter is added | Paged purchases list. |
| `purchase_order` | `(branch_id, status, order_date DESC, created_at DESC)` | Paged PO list per status tab. |
| `item_master` | Later: `pg_trgm` GIN on `item_name`, `item_code` | `ILIKE '%term%'` search is a seq scan. That is fine below a few thousand items. `pg_trgm` is an extension (owner / DBA approval), so this is not needed now. |

Notes:

- Every one of these lists filters the branch through a join (`stock_location.branch_id`, `item_master.branch_id`), because the tables have no `branch_id`. At one branch this is cheap. Revisit when a second branch exists.
- **Not an index problem:** balances and minus stock (3.2 Q2 / Q3) need the query rewrite. Later, they may need a maintained balance table (slice B2).

### 3.4 Saves (server time, localhost, 20 calls each)

| Save | p50 ms | p95 ms | max ms |
|---|---:|---:|---:|
| Stock adjustment (1 movement) | 6.7 | 14.4 | 18.9 |
| Transfer send, 3 lines | 12.4 | 21.4 | 30.2 |
| Transfer receive, 3 lines | 11.2 | 18.2 | 20.5 |
| Transfer send, 30 lines | 50.7 | 64.8 | 69.3 |
| Transfer receive, 30 lines | 54.3 | 63.1 | 78.2 |
| Goods receipt, 4 lines | 12.2 | 20.1 | 20.4 |
| Goods receipt, 30 lines | 65.8 | 102.1 | 129.7 |

- The server part of a save is well inside the 300 ms budget. What breaks the budget is the **whole-list reload** after it (2.3, 2.4).
- The write path inserts row by row: for each line, one movement, one audit row and one settlement. That is about 1.5–2 ms per line. Batching these is possible later but not urgent.

### 3.5 N+1 patterns

- **Browser, per item:**
  - `useItemLookup` (`frontend/src/features/stock/item-lookup.ts`) sends one `GET /api/inventory/items/:id` for each distinct item. It is used by the transfer detail / receive / cancel, the receipt detail and the PO lines in the receive dialog. A 30-item transfer means 31 requests. Under HTTP/1.1 (6 connections) on 4G that is 5–6 round trips.
  - `useItemsById` (`purchasing/lookups.ts`) and `PackVariantsPanel` load `items?limit=500`, then send one `GET /items/:id` for each item past 500.
- **Server reads:**
  - Correlated `count(*)` per row in the transfers, receipts and PO lists (line_count, receipt_count). It runs as an Index Only Scan: 8 ms for 2 000 transfers. Acceptable. It becomes free with paging.
  - No per-row query loops on reads.
- **Server writes:** per-line loops (3.4). These are linear and acceptable.
- **Auth:** 1 query per request (`findSessionWithUser`), plus a `touchSession` at intervals. Kitchen role adds 1 query (`allowedLocationIds`). About 2 ms in total.

### 3.6 Endpoints that return ids only (display fields missing)

| Endpoint | Missing | What the screen does instead |
|---|---|---|
| `GET /inventory/pack-variants` | item name / code, brand name, unit name | Loads brands + uoms + items?limit=500 (+N) |
| `GET /inventory/purchases` | supplier, item, brand, pack label | Loads 5 more lists (+N items) |
| `GET /inventory/purchase-orders/:id` (supplier + lines) | supplier name; item, brand, pack label per line | Loads 5 more lists (+N items) |
| `GET /inventory/receipts/:id` (lines) | item, brand, pack label | `GET /items/:id` per item + pack catalogue |
| `GET /inventory/transfers/:id` (lines) | item name / code / unit | `GET /items/:id` per item |
| `GET /inventory/stock/movements` | item name / code / unit, location name | A second call to `balances` with the same filter + locations |

The lists of transfers, receipts, POs, balances, negative balances and counts already carry names. So do the S2 demand list and detail, which follow the right pattern.

**S2 watch item (not measured, because S2 was not loaded into the database):**

- `GET /api/inventory/requisitions` joins the view `stock_requisition_line_progress`.
- That view's subquery `s` runs `sum(sent_quantity)` over **every** demand-linked, non-cancelled transfer line, grouped, on every call. It does not use the requisitions on the current page.
- The cost will grow with demand-linked transfers. Measure it in slice B after S2 merges. Possible fixes are a `LATERAL` subquery, or a maintained `sent_quantity`.

### 3.7 Lists without server paging or filters

| Endpoint | Paging | Filters | Note |
|---|---|---|---|
| `stock/movements` | **no** | item_id, location_id | 13 MB at 50 k rows; the worst case |
| `purchases` | **no** | **none** | |
| `receipts` | **no** | **none** | |
| `transfers` | no | status | |
| `purchase-orders` | no | status | |
| `stock/balances` | no | item_id, location_id | Bounded by items × locations, so acceptable; the query is slow (3.2) |
| `stock/negative-balances` | no | none | Bounded by minus pairs; the query is slow (3.2) |
| `counts` | no | status, location_id | Grows slowly |
| S2 `requisitions` | no | status, kitchen, waiting_approval, can_send | The screen does not use the filters |
| `items` | limit only | search, active | Fine; INV-ITEM-LIST-001 pattern |
| masters (uoms, brands, suppliers, locations, pack-variants) | no | no | Small. Fine, if they are cached (slice D). |

### 3.8 Compression and caching

- The API compresses nothing: no `@fastify/compress` and no hook (`backend/src/app.ts`). It sends no `ETag` and no `Cache-Control` on any response.
- gzip would cut the JSON 9–11× (transfers 740 → 70 KB, purchases 865 → 101 KB, movements 13.2 MB → 1.6 MB). Brotli would cut it a further 20–30 %.
- How static files are served in production is not set up yet (P3).

## 4. Fix plan, in slices

Each slice gets its own task brief, branch, QA and review (AGENTS.md).

**Acceptance is measured with the scripts in `backend/scripts/perf/` on the same bulk data set:** 50 000 ledger rows, 2 000 transfers, 600 receipts, 300 POs. The QA agent reruns them and reports the numbers.

Common D-03 checks:

- **(T1)** API p95 < 200 ms for every list and detail endpoint, measured server-side.
- **(T2)** A save shows on screen < 300 ms on the WiFi profile.
- **(T3)** First screen < 2 s warm on the phone stand-in.
- **(T4)** A live update arrives < 1 s.

Contract rule for every slice:

- Changes are **additive** (new fields, new optional query parameters). Today's screens keep working.
- Paging uses `limit` and an opaque `cursor`, and keeps the array body. The next cursor comes in a response header (`X-Next-Cursor`), like `X-Result-Truncated` in INV-ITEM-LIST-001.

### Slice A — List endpoints with display fields, paging and server search

Sub-slices, in order of gain:

| Sub-slice | Backend files | Frontend files | Can start now? |
|---|---|---|---|
| **A1 Ledger movements:** paging (keyset on `ledger_seq`, default 100, max 500); filters item, location, movement type, date range; item / location names and unit in each row | `inventory/domain/stock.ts` (query schema), `persistence/pg-stock-repository.ts` (`listMovements`), `api/stock-routes.ts` | `features/stock/ledger/MovementsView.tsx`, `StockLedgerPage.tsx`, `features/stock/api.ts` ("Load more" or infinite scroll) | **Yes**: S2 and P1 do not touch these files |
| **A2 Purchases:** display fields + paging + filters (supplier, item, date range) + server search | `pg-purchase-record-repository.ts`, `domain/purchase-record.ts`, `api/purchase-record-routes.ts` | `features/purchasing/purchases/*`, `purchasing/api.ts`, `lookups.ts` | **Yes** |
| **A3 PO detail and list:** supplier name and item / brand / pack labels on the lines; list paging | `pg-purchase-order-repository.ts`, `domain/purchase-order.ts` | `features/purchasing/purchase-orders/*` | **Yes** |
| **A4 Pack variants:** item, brand and unit names in each row | `pg-pack-variant-repository.ts`, `domain/pack-variant.ts` | `catalog-settings/pack-variants/*`, `stock/receiving/pack-lookup.ts` | **Yes** |
| **A5 Receipts:** list paging + filters (supplier, location, date, PO); detail line labels | `pg-goods-receipt-repository.ts` (**S2 changes 13 lines here**), `domain/goods-receipt.ts` | `features/stock/receiving/*` | Frontend: yes. Backend: **after S2 merges**, or with a small rebase |
| **A6 Transfers:** list paging + server status / search; detail line item names, code and unit (removes `useItemLookup`) | `pg-stock-transfer-repository.ts` (**S2 rewrites ~250 lines**), `domain/stock-transfer.ts` | `features/stock/transfers/*` (**S2 changes 6 files**) | **After S2 merges** |
| **A7 S2 Demands:** use the server status filter per tab; add paging | `pg-requisition-repository.ts` | `features/stock/demands/DemandsPage.tsx` | After S2 merges |

**Expected gain:**

- Movements tab: 13.2 MB / 87 s down to one page of about 30 KB (≈ 4 KB gzip). Under 200 ms on the phone stand-in.
- Transfers: 740 KB / 3.2 s down to about 37 KB per page.
- Purchases: 6 requests / 1.16 MB down to 1 request of about 40 KB.
- Transfer / receipt detail: 1 + N requests down to 1.

**Acceptance:**

- T1 holds on the bulk set for every changed endpoint. A page of 100 rows is ≤ 60 KB uncompressed.
- Each changed screen opens with **1 request** for its own data, plus master data from slice D or the present calls until D lands. The per-item `GET /items/:id` calls are gone.
- The Movements tab shows its first page < 1 s on the phone stand-in, WiFi profile.
- Existing tests stay green, and there are new tests for paging (cursor stability while rows are added), filters and the branch / Kitchen scope.

### Slice B — Indexes and query shape

| Sub-slice | Files | Gain | Can start now? |
|---|---|---|---|
| **B1 Query rewrites:** balances aggregate first, then join names (Q2c); negative balances work out per pair first and read the run from the pair index; S2 progress view measured | `pg-stock-repository.ts` (`listBalances`, `listNegativeBalances`) | Balances 113 → 17 ms (6.6×). Minus stock expected under 50 ms; to be measured. | **Yes** |
| **B2 Indexes of 3.3:** one additive migration, `CREATE INDEX` only, no data change | `backend/migrations/<new>.sql`, regenerated `docs/reference/DATABASE.md` | Paged queries ≤ 1 ms (Q6b / Q6c) | Migration: **yes**. Regenerate DATABASE.md after S2 merges, because S2 changes the same file (mechanical). Indexes that only A5 / A6 need ship with those slices. |
| **B3 Later, design first:** a maintained `stock_balance` table updated in the same transaction as each movement, so balances and the minus-stock check stop reading the whole ledger | migration + `insertMovement` paths | Balances O(pairs) instead of O(ledger) | **Needs Architecture / Database review and owner approval** (architecture change; touches the ledger). Do it only if B1 is not enough at about 200 k rows. |
| **B4 Server setting for P3 / P4:** `work_mem` 16 MB on the restaurant and hosted servers | hosting configuration (P3) | Removes the sort spills (113 → 84 ms on Q2) | With P3 |

**Expected gain:** balances, minus stock and every paged list stay under 50 ms server-side as the ledger grows.

**Acceptance:**

- T1 holds with the bulk set doubled to 100 k ledger rows (rerun `seed-bulk.mjs --ledger 100000`).
- EXPLAIN shows no seq scan of `stock_movement` for a paged list, and no disk sort.
- Balances and negative-balances return exactly the same rows as before (comparison test).

### Slice C — Route code splitting and vendor chunks

- **Files:**
  - `frontend/src/App.tsx`: `React.lazy` + `Suspense` per route. The Login / ChangePassword / shell stay in the first chunk.
  - `frontend/vite.config.ts`: `build.rolldownOptions.output` chunk groups. Vendor goes in one long-cached chunk (react, react-dom, react-router). zod moves into the item-form / units chunk.
  - The data-router `useBlocker` keeps working.
  - Prefetch of the next likely screen when a sidebar link is hovered or focused.
- **Expected gain:**
  - First-load JS falls from 229 KB gzip to about 130 KB gzip (vendor ≈ 95 KB + shell + Item Master).
  - Each other screen becomes a chunk of 5–15 KB gzip.
  - App releases re-download only the changed screens, because vendor stays cached.
  - Expected: noticeably less parse time on the first screen (to be measured with T3).
- **Acceptance:**
  - The first screen downloads ≤ 140 KB gzip of JS.
  - No screen chunk is over 40 KB gzip.
  - The Vite 500 KB warning is gone.
  - T3 (< 2 s warm on the phone stand-in, WiFi and 4G profiles) is checked with `screen-requests.py`.
  - The bundle is checked for the dev identity string, as in the phase 2 brief.
- **Can start now?** After S2 merges (S2 adds 4 lines to `App.tsx`), or now with a trivial rebase. **Do it before P2**: P2 moves `frontend/` to `apps/erp-web`, and the same pattern then applies to every new app.

### Slice D — Browser cache for master data, with versioning

- **Backend:**
  - A weak `ETag` (hash of the body) and `If-None-Match` → `304` on master-data GETs. The masters are uoms, brands, suppliers, locations, pack-variants, the permission matrix, and the item list without search.
  - `Cache-Control: private, no-cache`, so the browser revalidates every time and gets a 304 of a few bytes.
  - This is done as a `preSerialization` / `onSend` hook in `backend/src/app.ts` for listed routes, with no dependency.
- **Frontend:**
  - One master-data store, `frontend/src/lib/master-data.ts`, kept for the session.
  - Revalidated on screen open with the stored ETag, and patched in place by the app's own saves.
  - Later, slice F events patch it too.
  - It replaces `useSuppliers`, `usePackCatalog`, `usePackLookup`, `useItemsById` and the scattered `listLocations()` calls.
- **Expected gain:**
  - −1 to −5 requests per screen open (locations on 7 screens, the pack catalogue on 4, suppliers on 4).
  - A revalidation is a 304 of under 1 KB instead of 2–36 KB.
  - Purchases, the PO detail and Receiving open with 1 data request.
- **Acceptance:**
  - Opening a second screen that needs the same masters sends only conditional requests that answer 304, or none at all within the session.
  - A change made on another device is seen at the next screen open, or live once F lands.
  - Requests per screen view measured with `screen-requests.py` are ≤ 1 data request + 304s.
- **Can start now?**
  - The backend ETag hook: **yes**. It is a small additive change to `app.ts`, where S2 and P1a also make small additions, so they must be merged in order.
  - The frontend store: after S2 merges, because it touches the transfers dialogs.
  - It works best after A4 (pack-variant labels).

### Slice E — Row-level updates after saves

- **Files:** each list screen of 2.3 that reloads the whole list:
  - `StockTransfersPage.tsx`
  - `GoodsReceivingPage.tsx`
  - `PurchasesPage.tsx`
  - `StockLocationsPage.tsx`
  - `StockLedgerPage.tsx` (balances)
  - `SuppliersPage.tsx`, `BrandsPanel.tsx`, `UomMasterPanel.tsx`, `PackVariantsPanel.tsx`
  - `UsersPage.tsx`
  - the Item form → list return
- How it works:
  - Insert or replace the saved row from the save response.
  - Where the save response is a detail and the list needs summary fields, the backend adds the summary fields to the response (additive).
  - Show a pending state on the button.
  - **No optimistic update for money, stock or approvals** (D-01.5): the server answer is shown, in under 300 ms.
- **Expected gain:** a save shows in ≈ the save's own time (7–66 ms server-side), not in the 1–3 s of a full list reload.
- **Acceptance:**
  - T2 < 300 ms from tap to the updated row on the WiFi profile, with the bulk set.
  - No list GET is sent after a save; Playwright counts the requests.
  - A 409 / stale case still reloads that one row, with a clear message.
- **Can start now?**
  - Screens outside S2: **yes**, preferably right after their slice A sub-slice, so the row shape is final.
  - Transfers: after S2 merges.

### Slice F — Data-change events over the P1 SSE channel

- **Depends on P1a.** It reuses what the P1 design (`docs/engineering/phase-p1-notifications-design.md` on branch `feat/notifications-design`, not yet on main) designs:
  - the `outbox_event` written in the business transaction (`entity_type` REQUISITION / TRANSFER / COUNT / STOCK_POSITION already planned)
  - `pg_notify` after commit
  - the SSE stream `GET /api/notifications/stream`, with `Last-Event-ID` catch-up and re-checks of permissions and scope
- **Addition needed (a design addendum to P1, Architecture review):**
  - A `data_change` SSE event: entity type, id, version, branch, minimal display fields.
  - It is filtered with the same permission and scope rules as the API: Kitchen scope, blind count (no book figures), `stock.view` for balances.
  - It has its own sequence, so a reconnect catches up (or gets `reset` → reload the visible page).
  - The P1 design covers notifications only, not data-change events.
- **Frontend:**
  - A small subscription hook. A screen subscribes to the entity types it shows, then patches or inserts or removes rows in place.
  - The master-data store (D) also listens.
- **Order (ADR-0021 D-04.3):** transfers, demands, counts, minus stock first, then the rest.
- **Expected gain:** another user's change shows in under 1 s, with no polling and no reload.
- **Acceptance:**
  - T4 < 1 s from commit on device A to the row changing on device B (WiFi profile).
  - A Kitchen user never receives an event outside their kitchen set.
  - A blind counter never receives book quantities.
  - After a 1-minute disconnect, the screen catches up without a full reload.
- **Can start now?** No. Start after P1a merges. The addendum design can be written in parallel with P1a.

### Slice G — Compression and cache headers (added by this audit)

ADR-0021 D-01.3 asks for compression "at the web server".

- **Production:** that is the reverse proxy of P3 (and of the local server, P4). It should:
  - gzip / brotli JSON and assets
  - serve hashed `/assets/*` with `Cache-Control: public, max-age=31536000, immutable`
  - serve `index.html` with `no-cache`
  - keep SSE unbuffered (`X-Accel-Buffering: no`, already in the P1 design)
- **Until then** (the restaurant LAN may run the API without a proxy):
  - An `onSend` hook in `app.ts` using built-in `node:zlib` could compress JSON over 1 KB, based on `Accept-Encoding`, with **no new dependency**.
  - `@fastify/compress` would be a new dependency and **needs owner approval**.
  - Which option to take is an architecture choice for the Master.
- **Expected gain:** 9–11× fewer bytes on every list (transfers 740 → 70 KB). This matters most on 4G and while slice A is not done.
- **Acceptance:**
  - Every JSON response over 1 KB is sent compressed when the client accepts it.
  - The SSE stream is never compressed or buffered.
  - Assets are cached as immutable.
  - Sizes are checked with `time-endpoints.mjs` (the "Sent encoding" column).
- **Can start now?** The interim hook: yes, after the Master chooses. It is a small additive change to `app.ts`. The proxy configuration comes with P3.

### Recommended order

1. **Now, in parallel with S2 review and P1a, with no shared files:**
   - **A1** movements paging, with the two `stock_movement` indexes of B2
   - **B1** balance and minus-stock queries
   - **A2** purchases
   - **A3** PO
   - **A4** pack variants
   - **E** for the screens of A2–A4 and the masters (Locations, Suppliers, Brands, Units, Users)
   - the backend half of **D** (ETag)
   - **G** once the option is chosen
2. **Right after S2 merges:**
   - **C** code splitting (before P2)
   - **A5** receipts, **A6** transfers, **A7** demands, and **E** for them
   - the frontend half of **D**
   - regenerate DATABASE.md for B2
   - measure the S2 progress view
3. **After P1a merges:** **F**, for transfers, demands, counts and minus stock first.
4. **Only if needed** (B1 not enough at about 200 k ledger rows): **B3**, the balance table, with Architecture / Database review and owner approval.

QA reruns `time-endpoints.mjs`, `time-saves.mjs` and `screen-requests.py` on every slice and reports the numbers against D-03, as ADR-0021 asks.

## 5. Reproducing the measurements

From `backend/`:

1. Create a disposable `<name>_test` database with its own migration and runtime roles.
2. Run `npm run migrate` and `runtime-grants.sql`.
3. Run `npm run user:create-owner`, then `npm run demo:load -- --owner <user>`.
4. Start the API on a free port with the runtime `DATABASE_URL`.
5. Set `API_URL`, `PERF_USER` and `PERF_PASSWORD`.
6. Run, in order:
   - `node scripts/perf/seed-bulk.mjs`
   - `VACUUM ANALYZE` (as the migration owner)
   - `node scripts/perf/time-endpoints.mjs`
   - `node scripts/perf/time-saves.mjs` (this one writes data)
7. Build the frontend, then run `npx vite preview --port <port>` and `python3 -I scripts/perf/screen-requests.py` with `UI_URL` set. It writes data in its last section (two saves, 5 runs each; `ONLY_SAVES=1` runs only that section).
8. Stop the processes, drop the database and the roles, and delete `frontend/dist`.

Never run these against `erp_local` or any database with real data.

## 6. Batch 1 results (branch `perf/batch-1`, 2026-12-09)

Built: the "start now" slices **A1, A2, A3, A4, B1, B2 (the A1–A3 indexes), D (backend), E (screens outside S2), G (option: Node `zlib` hook, no dependency)**. Contract: [perf-batch-1-contract.md](perf-batch-1-contract.md). Not built here (they share files with S2 or wait for it): A5, A6, A7, C, D frontend store, E for Transfers / Receiving / Users, and E for Item Master (see "Open" below).

**Method.** Same scripts and setup as section 1, on a fresh `erp_perf_bulk_test` (own roles, demo data, `seed-bulk.mjs`: 300 POs, 600 receipts, 2 000 transfers, 50 000 ledger rows, `VACUUM ANALYZE`). **Before** = the code of `c7d16ba` (main + audit) on that database. **After** = this branch on the same database after `npm run migrate` (indexes only). Then the ledger was doubled to **100 000** rows (`seed-bulk.mjs --receipts 0 --pos 0 --transfers 0 --ledger 100000`) and measured again. 30 calls per endpoint, localhost, 2 vCPU VM. "Wire KB" is what was actually sent for `Accept-Encoding: br, gzip` (new column of `time-endpoints.mjs`); before, the API compressed nothing, so the wire size was the plain size.

### 6.1 API (p50 / p95 ms; T1 target p95 < 200 ms)

| Endpoint, before → after | Rows | Before, 50 k | After, 50 k | After, 100 k | KB before (plain = wire) | Wire KB after |
|---|---:|---:|---:|---:|---:|---:|
| Movements: all, unpaged → first page | 50 000 → 100 | 325.9 / 436.6 | 5.9 / 7.6 | 5.8 / 11.8 | 13 193 | 5.3 |
| Movements, next page (cursor) | 100 | — | 5.7 / 11.8 | 5.9 / 14.9 | — | 5.3 |
| Movements, Main Store | 15 175 → 100 | 100.2 / 125.0 | 5.5 / 8.9 | 5.7 / 18.8 | 3 949 | 4.9 |
| Movements, one item | 1 592 → 100 | 15.5 / 33.1 | 5.8 / 9.7 | 6.6 / 23.0 | 418 | 3.6 |
| Movements, type / search filter | 100 | (browser only) | 5.3–5.5 / 7.2–10.5 | 5.0 / 5.8–6.7 | — | 4.0–5.3 |
| Balances, all | 240 | 75.7 / 111.0 | 20.1 / 24.1 | 24.4 / 32.7 | 55.1 | 4.1 |
| Balances, Main Store | 43 | 19.0 / 33.3 | 9.6 / 16.3 | 14.3 / 25.6 | 9.6 | 1.9 |
| Negative balances (0 rows) | 0 | 145.7 / 201.1 | 14.5 / 17.2 | 87.4 / 109.5 | 0 | 0 |
| Purchases: all → page 100 + summary header | 2 400 → 100 | 21.9 / 49.7 | 13.5 / 15.8 | 12.7 / 22.1 | 862 | 7.1 |
| Purchases, search "rice" (server) | 100 | (browser only) | 26.9 / 29.6 | 22.1 / 29.1 | — | 4.3 |
| POs: all → page 100 + status counts | 300 → 100 | 6.9 / 10.8 | 5.1 / 7.5 | 5.2 / 14.9 | 94.1 | 4.0 |
| PO detail (now with labels) | 3 lines | 2.9 / 8.9 | 5.3 / 9.1 | 3.8 / 7.4 | 1.3 | 0.7 |
| Pack variants (now with names) | 46 | 3.0 / 6.2 | 4.9 / 7.4 | 4.6 / 21.5 | 14.5 | 3.8 |
| Transfers, all (unchanged; A6 after S2) | 2 000 | 27.1 / 62.9 | 39.6 / 58.8 | 42.1 / 64.3 | 742 | 67.6 |
| Receipts, all (unchanged; A5 after S2) | 600 | 9.5 / 21.2 | 13.8 / 24.1 | 11.7 / 29.3 | 218 | 17.1 |

- **The same SQL at 100 000 rows, old vs new** (query only, median of 7): balances 180.5 ms old (the new endpoint: 24.4 ms p50); negative balances 268.7 ms old (new endpoint 87.4 ms); all movements 260.9 ms old (+ 26 MB of JSON) vs one page 5.8 ms.
- **B1 at 100 000 rows:** the negative-balances aggregate crosses PostgreSQL's parallel-scan threshold; on this 2-vCPU VM starting the parallel worker costs about 30–60 ms of the 87 ms (the aggregate itself runs in 22 ms). Still inside T1 with room; B3 (maintained balance table) stays "only if needed".
- **EXPLAIN:** the first movements page is an `Index Scan Backward` on `stock_movement_ledger_seq_key`, 101 rows, 0.43 ms; no sort, no seq scan of `stock_movement` for a paged list.
- **D:** every master list (items, uoms, brands, suppliers, locations, pack variants, permissions) answers a repeat with its `ETag` as `304` with 0 bytes.
- **G:** every JSON answer ≥ 1 KB went out brotli-compressed: 7–13× fewer bytes (transfers 742 → 68 KB, balances 55 → 4 KB). Cost: compressing a very large body takes CPU (transfers p50 27 → 40 ms); the paged lists are small, so it is negligible there.
- The old full purchases list (no `limit`) now costs 69 ms p50 because of the joins for the names and 1.3 MB of JSON. No screen uses it any more.

### 6.2 Screens (after, on the 100 000-row data; production build, Playwright)

| Screen | Requests on open, before (3.x) → after | API bytes on open, before → after (decompressed) |
|---|---|---:|
| Purchases & Rates | 6 (+N item reads) → **2** (page with tiles, suppliers for the filter) | 1 161 KB → 57 KB |
| Purchase Orders | 2 → **1** | 96 KB → 31 KB |
| PO detail | 6+ → **1** | ~40 KB → ~2 KB |
| Catalog settings → Pack variants tab | 4 (+N) → **1** | 36 KB → 23 KB |
| Stock Ledger → Movements tab | +2 (all movements + balances) → **+1** (one page) | 13.2 MB → 39 KB |
| Item Master, Units, Suppliers, Users, Permissions | 1 → 1 | unchanged |

| Big list, CPU 4× slower, WiFi profile | Before (2.4, 50 k data) | After (100 k data) |
|---|---:|---:|
| Stock Ledger → Movements tab, open → rows shown | 87 304 ms (52 122 rows) | **688 ms** (first 100 rows, "Load more") |
| Purchases & Rates | 5 435 ms (3 122 rows) | **872 ms** (100 rows) |
| Purchase Orders | (not measured) | 829 ms (100 rows) |
| Pack variants tab | (not measured) | 447 ms (46 rows) |

First screen after login (T3, phone stand-in): WiFi 603 ms / warm reload 614 ms; 4G 686 / 984 ms — unchanged (C, code splitting, comes after S2). D-03 "< 2 s warm" still met.

**Saves (T2 < 300 ms, CPU 4×, WiFi, 5 runs each, Playwright):** after a save no list is read again (0 GETs counted in every run).

- New brand → row shown: 222–278 ms. **Met.**
- Stock adjustment → toast and patched balance: 448–816 ms. **Missed on the phone stand-in.** The server part is small (section 3.4); the time is React re-rendering the whole 240-row balances table under 4× CPU slowdown. Fix: memoised rows in BalancesView (a small follow-up, or with F).

### 6.3 Open after batch 1

- **Item Master row-level return** (E): the item form is its own page; going back re-opens the list (one request, ETag). A row-level return needs a session list store; it belongs with the frontend half of D (after S2), because ItemFormPage and the Item Master tests are S2 files.
- Transfers, Receiving, Users (E), A5–A7, C: after S2 merges, as planned in section 4.
- The Pack variants tab keeps the whole (small, ETag-cached) catalogue and filters it in the browser, because its footer counts every variant; the server paging and search of A4 are there for larger catalogues and other callers.
- Old frontends: the Movements tab of an older frontend would show only the newest 100 rows. Deploy backend and frontend together (the README upgrade rule).

## 7. Batch 2 results (branch `perf/batch-2`, 2026-12-10)

Built: **A5** receipts, **A6** transfers, **A7** demands (display fields, server filters and search, paging, tile headers; backward compatible), the S2 demand progress view, **C** route code splitting + vendor chunk, the frontend half of **D** (session master-data store with `If-None-Match`), **E** on Transfers (send / receive / cancel), Receiving and Item Master (session list store), and the Stock Ledger adjustment save. Not built: **F** (live data-change events; needs a design addendum). Contract: [perf-batch-2-contract.md](perf-batch-2-contract.md). Migration `202612100020_perf_batch2_indexes_demand_progress` (four list indexes, the view rewrite).

**Method.** A fresh `erp_perf2_bulk_test` (own roles, demo data, `seed-bulk.mjs` with `--demands 300`: 50 000 ledger rows, 2 450 transfers of which 1 350 demand-linked lines, 600 receipts, 300 demands; `VACUUM ANALYZE`). **Before** = main `145db6a` (backend; and its frontend build served beside the new one) on that database. **After** = this branch on the same database after `npm run migrate`. API: 30–40 calls per endpoint, localhost, 2 vCPU VM. Screens: `screen-requests.py`, production builds of both frontends against the same (new, backward-compatible) API, CPU 4× slower, WiFi profile.

### 7.1 API (p50 / p95 ms; T1 target p95 < 200 ms)

| Endpoint | Before | After |
|---|---|---|
| Transfers screen list | all 2 450 rows: 44.2 / 68.9 ms, 972 KB (84.6 KB on the wire) | page + counts: **8.0 / 9.4 ms**, 39.8 KB (3.5 KB) for 100 rows; next page 6.1 / 7.5; search 11.5 / 13.8 |
| Stock Ledger "in transit" tile | every SENT transfer, 250 rows: 9.4 / 17.2 ms, 98.6 KB | one row + count header: **5.2 / 6.5 ms**, 0.4 KB |
| Receiving screen list | all 600: 12.6 / 28.6 ms, 218 KB | page + counts: **5.9 / 7.4 ms**, 36 KB (100 rows) |
| Demands screen list | all 300: 12.1 / 19.1 ms, 126 KB (tabs filtered in the browser) | page of 50 + tab counts: **11.8 / 15.5 ms** (second run 15.0 / 23.3), 21 KB |
| Demand detail | 10.1 / 11.8 ms | **6.9 / 8.3 ms** |
| Progress view, one demand (SQL only) | 1.44 ms (groups all 1 350 demand-linked transfer lines on every read) | **0.148 ms** (only that demand's lines); identical rows (test) |

The unpaged lists still answer as before for older callers: transfers 48.8 / 79.3 ms, receipts 13.1 / 22.8 ms; the unpaged demand list got slower (12.1 → 20.2 / 32.2 ms p50 / p95: the per-line view does one index lookup per line instead of one hash aggregate) — no screen uses it any more, and it stays far inside T1. Every endpoint a screen calls: p95 ≤ 28 ms.

### 7.2 Screens (CPU 4× slower, WiFi; same API and data)

| Screen | Before (main build) | After |
|---|---|---|
| Stock Transfers, open → rows | 6 336 ms, 2 450 rows, 974 KB of API data | **768–793 ms**, 50 rows ("Load more"), 21 KB |
| Goods Receiving, open → rows | 1 752 ms, 600 rows, 6 requests (pack variants, brands, units read on open), 248 KB | **767–769 ms**, 50 rows, 3 requests, 20 KB (pack lookups only when the form opens) |
| Kitchen demands → All | 620 ms, 300 rows | **474–479 ms**, 50 rows |
| Stock Ledger, API bytes on open | 161 KB | 64 KB (the tile reads one row) |

**First screen (T3 < 2 s warm, phone stand-in):** asset bytes received on a cold load up to the Item Master rows (the script's count): 552 KB → **336 KB**. WiFi: login form 756 → 609–618 ms, sign in → Item Master rows 912 → 874–956 ms, warm reload 886 → 564–674 ms. 4G: 1 351 → 914–945 / 806 → 932–1 223 / 1 142 → 1 158–1 246 ms. **Met** (worst 1.25 s). On 4G the warm reload does not improve: the split build revalidates more files at 80 ms latency; the bytes are smaller.

**Bundle per chunk (C)** — raw / gzip KB; before: one `index` file of 867 / 242 KB.

| Chunk | Raw | gzip | Loaded |
|---|---:|---:|---|
| vendor (React, React DOM, React Router) | 306.9 | 95.7 | first screen |
| index (shell, auth, routes) | 57.3 | 17.6 | first screen |
| components (design system) | 37.1 | 11.1 | first screen |
| CSS | 42.5 | 9.0 | first screen |
| data-table | 13.9 | 5.1 | first list screen |
| ItemListPage / ItemFormPage | 6.7 / 6.0 | 2.8 / 2.7 | Item Master |
| schemas (zod) | 76.3 | 21.6 | forms that validate |
| purchasing | 56.1 | 15.6 | Purchases, POs |
| GoodsReceivingPage | 37.8 | 11.7 | Receiving |
| StockTransfersPage | 36.2 | 11.1 | Transfers |
| StockLedgerPage | 33.7 | 10.4 | Stock Ledger |
| CatalogSettingsPage | 29.3 | 8.7 | Catalog settings |
| DemandDetailPage / DemandsPage | 25.7 / 14.9 | 7.5 / 5.7 | Demands |
| StockCountPage / StockCountsPage | 24.7 / 12.9 | 7.4 / 4.8 | Stock counts |
| UsersPage / RolesPermissionsPage | 23.1 / 8.6 | 7.5 / 3.5 | Administration |
| DataImportPage | 20.9 | 7.2 | Import |
| StockLocationsPage | 18.2 | 6.2 | Locations |
| SuppliersPage, MinusStockPage, notifications, small shared chunks | < 10 each | < 4.1 each | on use |

First screen JS: about **133 KB gzip** (runtime + vendor + index + components + data-table + Item Master list), was 242 KB.

**Saves (T2 < 300 ms on screen).** New method (section 5): timed inside the page from the click on Save until the toast is shown, the dialog is closed and the next frame is painted; Playwright waits with a 250 ms poll so its own locator polling does not load the throttled main thread (the batch-1 figure of 448–816 ms used Playwright locators and included that load). 5 runs each, same API and data.

| Save | Before (main build, new method) | After |
|---|---|---|
| Stock adjustment → toast, patched balance | 223–337 ms, 0 GETs | **154–243 ms**, 0 GETs. **Met** |
| Receive transfer → toast, row "Received", tiles | 227–432 ms and 8 GETs with the list filtered to "In transit" (250 rows); 1.1–2.2 s with the whole 2 450-row list | **174–240 ms**, 0 GETs; the first save after opening 318 ms |

What the adjustment cost was: React re-rendered all ~280 balance rows (fixed: memoised rows, stable callbacks, a memoised DataTable context), and closing the modal makes the browser recompute the style of the whole page (5 600 elements: ~100 ms of style recalculation at 4× slowdown). Fixed by rendering the first 100 balances and 100 more as the table is scrolled (all rows stay loaded; 2 200 elements).

### 7.3 Open after batch 2

- **F** live data-change events: needs a design addendum (owner / Master), as instructed.
- The first transfer receive after opening the screen is ~320 ms (cold code paths); later ones 174–240 ms.
- The unpaged demand list is slower than before (12 → 20 ms p50); only older callers use it.
- Users screen row-level update (E) was not in this batch.
- **Known gap (QA 2026-12-10):** QA measured click → on screen at **327–484 ms** on the 4× slowed CPU (its own harness, the whole interaction including Playwright's waits), above T2's 300 ms; this audit's in-page timing gives 154–243 ms for the same adjustment. Breakdown of one adjustment from a Chrome trace (4× CPU, WiFi profile, ms): POST round trip 50–65 (server 16–64 of it); while the request runs, the Save button's spinner repaints the whole document every frame (paint ~15–23 + layerize ~10–26 per frame); after the answer, React commit 20–26, **style recalculation 70–100** (closing a native modal `<dialog>` makes the browser restyle the whole page — inert changes for every element), layout 18–19, pre-paint 13–17, paint 25–35, layerize 11–25. Next steps if needed: a spinner that does not repaint the page (its own compositing layer), fewer elements per balance row, or a non-modal confirmation for small saves. No change in this batch.
