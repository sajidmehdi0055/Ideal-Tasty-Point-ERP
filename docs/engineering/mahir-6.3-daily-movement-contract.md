# Mahir slice 6.3 — Daily stock movement and day-end stock snapshot (PERF-3): contract

Status: CONTRACT for the build (Architect, 2026-12-21). Branch `feat/mahir-6.3-daily-movement` (from 4aad873). Module: Inventory (reads Inventory data only; no other module). Authority: ERP-ROADMAP 4a Phase 6; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md) row 6.3; PERF-3 (CURRENT-HANDOFF item 3: "before one month of live use"; HANDOFF-ARCHIVE: minus list 2.3–2.7 s at 600 000 movements); speed targets [ADR-0021](../decisions/ADR-0021-speed-first.md); day rule PKQ-164; owner night instruction **PKQ-170** (design without his OK, Architect, build, two reviewers, **not merged**; no new permission, no new package, never `erp_local` or a real-data database). Design (not yet seen by the owner): https://claude.ai/artifact/TtD2pepUyqP8hCe7EjU1Yq — `Main.dc.html` "Ek item, har din" and `Day.dc.html` "Ek din, sab items".

Not a display-only slice (Lean rule 1): it adds a migration, two derived tables, one ledger index and two database functions. **Two separate reviewers** (QA, Security) per PKQ-170. No stock quantity, stock value, cost or bill changes; nothing is written except the derived snapshot.

## 1. What is built, what is not touched

Built:
- Migration `backend/migrations/202612310440_inventory_stock_day_snapshot.sql` (Master renumbers if another branch took the number): section 3.
- `backend/scripts/runtime-grants.sql`: SELECT on the two snapshot tables, EXECUTE on `inventory_stock_snapshot_refresh` only.
- Backend, in the existing 6.1 / 6.2 files (no new module): `PgStockReportRepository.dailyMovement` / `dayMovement`, `StockReportService` methods, routes in `stock-report-routes.ts`, query schemas in `domain/stock-reports.ts`. Reuse `scope()`, `averageAtSql`, `COLUMN_SQL` (export it; text unchanged), `STOCK_REPORT_COLUMNS`, `endOfKarachiDay`, the CSV helpers, `STOCK_REPORT_TOO_LARGE`.
- Script `backend/scripts/stock-snapshot.ts` + npm script `stock:snapshot` (tsx, already a dev dependency): `verify` (default, read-only) and `build` (fill all missing days). Runs with the migration-owner connection, like migrations.
- Frontend: tab "Daily movement" on the Stock reports page (`frontend/src/features/stock/reports/`), the two views of the design, CSV, Print / PDF as 6.2.

Not touched: `stock_movement` columns, CHECKs, triggers and grants (no trigger is added on the ledger; every stock write path stays exactly as it is); the 6.1 Stock value, 6.2 Stock report and POS-6 minus list code paths and numbers; permissions; packages. Not in 6.3: goods on the way per day ("Raaste mein", 6.2 D-3), purchase-unit display, physical closing / variance (6.6).

## 2. Rules

| # | Rule |
|---|---|
| M-1 | Day = calendar day in Asia/Karachi (PKQ-164); a ledger entry counts on the day of its `created_at`. "Band" = a day before today; "Aaj (khula)" = today. This is not the POS business day. |
| M-2 | Columns per row = the 6.2 columns (6.2 D-2) from `COLUMN_SQL`, so opening + in − out = closing on every row. Summed over several locations (no location, or a Kitchen login's set) transfers net out per row (6.2 D-3). |
| M-3 | Opening of a day = closing of the day before. Closing of day D = Σ ledger up to D's end. |
| M-4 | Rs = round(closing × rate, 2), rate = the average at the row's end (that day's end; for a week / month row, the end of its last day), else today's default price, else none (6.1 D-2 / D-5, `averageAtSql`). Day view total = Σ of the rows with a rate; rows without one are counted. |
| M-5 | Item view: one item, one location or all (in scope), `date_from` … `date_to` ≤ 366 days, `date_to` ≤ today; one row per day (all days, also days without entries), or per week / month (opening of its first day, Σ columns, closing of its last day; periods cut at the range ends). |
| M-6 | Day view: one day ≤ today, one location or all, filters category and search; rows = items with an entry that day or a non-zero opening or closing (Q-C); > 5 000 rows → `400 STOCK_REPORT_TOO_LARGE`. |
| M-7 | Who: `stock.view` and `item.cost.view`, as 6.2 (no new permission). Kitchen login: its kitchen set only; another branch: nothing (404). |

## 3. Snapshot (PERF-3)

### 3.1 Tables (derived data, not history, not audited)

```
stock_snapshot_day                      -- one row per branch and built day
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  business_day date NOT NULL,
  ledger_rows bigint NOT NULL CHECK (ledger_rows >= 0),   -- ledger entries of the branch on that day
  built_seq bigint NOT NULL,              -- max(stock_movement.ledger_seq) visible when built (0 if none)
  built_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, business_day)

stock_day_snapshot                      -- closing per location, item and built day; absent row = 0
  business_day date NOT NULL,
  location_id uuid NOT NULL REFERENCES stock_location(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  closing numeric(18,6) NOT NULL CHECK (closing <> 0),
  PRIMARY KEY (business_day, location_id, item_id)        -- day view
INDEX stock_day_snapshot_item_idx (item_id, location_id, business_day)   -- item view
INDEX stock_movement_created_at_idx ON stock_movement (created_at)       -- new, ledger: rows of one day
```

- Only the closing is kept. The columns of any range are cheap from the ledger (only that range's rows, through `stock_movement_location_item_idx` for one item, the new `created_at` index for one day); what is slow today is the opening (Σ of all history), which the snapshot replaces. No per-column sums: less to keep equal, nothing duplicated from `COLUMN_SQL`.
- No `branch_id` on `stock_day_snapshot`: inherited from the location (as the ledger); every read joins `stock_location` on the caller's branch. The marker carries it because it is per branch.
- Built days of a branch are contiguous from its first ledger day to its last built day S ("built through S"). Today is never built.
- **Writes only through the database**: the runtime role gets SELECT on both tables and no INSERT / UPDATE / DELETE / TRUNCATE; rows are written only by `inventory_stock_snapshot_refresh` (SECURITY DEFINER, owner = migration owner, fixed `search_path` (schema, pg_temp), no EXECUTE for PUBLIC: the precedent of `pos_day_stock_links`). The application can never write a wrong number into it. Deleting snapshot rows (rebuild) is allowed inside the function: derived data, rebuilt from the ledger; no ledger, audit or business row is ever deleted.

### 3.2 When a day is built (no new job infrastructure)

There is no scheduler or day-close hook in Inventory (the only background loop is the notification worker of ADR-0020; not reused). So: **lazily on read**, plus the maintenance command.

`inventory_stock_snapshot_refresh(p_branch_id text, p_max_days integer) RETURNS TABLE (built_through date, built_days integer, rebuilt_from date)` — returns no figures. The two report endpoints call it first, as its own autocommit statement (`SELECT … FROM inventory_stock_snapshot_refresh($branch, 7)`), then read in one statement. Steps:

1. `pg_try_advisory_xact_lock(hashtextextended('stock_snapshot:' || p_branch_id, 0))`; not got → return at once (another request is building; the read falls back, 3.3). Never waits.
2. **Guards** (3.4 G-2, G-3): find the earliest stale built day; if any, delete that day and all later days of the branch (markers and their snapshot rows) and set `rebuilt_from`.
3. **Settle rule** (G-1) for new days: day D may be built only if `clock_timestamp() ≥ end of D + 10 minutes` and, after `pg_current_xact_id()` gave this call its xid, `pg_snapshot_xip(pg_current_snapshot())` holds no xid smaller than it (no transaction older than this call is still running). Else build nothing new this time.
4. Build forward from S + 1 (or the branch's first ledger day), at most `p_max_days` days (read path 7; the command: no cap), each day in one set-based statement: closing(D) = closing(D − 1) rows ∪ that day's ledger rows of the branch's locations, grouped by (location, item), kept when ≠ 0; then the marker with `ledger_rows` and `built_seq`.

The command `npm run stock:snapshot -- build` fills a long backlog once (first install; after a rebuild).

### 3.3 How the reports read

One statement: base B = min(day before the first needed day, S), its closing from `stock_day_snapshot` (0 when no built day ≤ B); plus the ledger rows with `created_at` from B's end to the range end, grouped per day with `COLUMN_SQL`; a running sum gives each day's opening and closing. When the snapshot is behind (lock busy, settle rule, first use) the same statement simply reads more ledger rows: **the answer is always the ledger's**, the snapshot only makes it faster. Today is always from the ledger.

### 3.4 Correctness guard: snapshot = ledger

Invariant: for every built day D of branch b and every (location of b, item), `closing` (0 if absent) = Σ `quantity_delta` of the ledger with `created_at` < end of D.

How a built day could become wrong, and the guard:
- **Late commit**: `created_at` is `clock_timestamp()` at insert, but the transaction may commit after midnight. G-1 (settle rule): no transaction older than the builder may be open; plus 10 minutes, because `created_at` is taken a moment before the xid is assigned.
- **Back-dated entry**: today no path writes `created_at` (all six writers omit it; the runtime role has no INSERT grant on that column: runtime-grants.sql line 51). Only the migration owner could (a future import or migration). G-2 (tripwire, every refresh): any ledger row of the branch with `ledger_seq` > the last marker's `built_seq` and `created_at` < end of S → rebuild from its day. Cheap: unique index on `ledger_seq`, only rows since the last build.
- **Anything else** (a late row whose `ledger_seq` is below `built_seq`): G-3 (recount, every refresh): the ledger count of the last 2 built days (new `created_at` index) must equal their `ledger_rows`; else rebuild from that day. The ledger is append-only, so equal count = same rows.
- **Proof**: `inventory_stock_snapshot_diff(p_branch_id text, p_from date, p_to date)` returns every (day, location, item, snapshot, ledger) that differs; no EXECUTE for the runtime role. Used by the tests and by `npm run stock:snapshot -- verify [--from --to]` (exit code 1, the list and the repair command on any difference). Rows the guards do not see: a row written by the owner with triggers off and an explicit `ledger_seq` at or below `built_seq`, dated more than two built days back. Rows without a `ledger_seq` (triggers off) are seen: each day's marker keeps the count of such rows dated that day (`null_seq_rows`); a built day (or a day before the first built one) whose count changed is rebuilt from that day on (G-2). **Rule for any future owner-level write with a past `created_at` (an import or a migration): run `verify`; on a difference run `npm run stock:snapshot -- rebuild --from <first differing day>`** (`inventory_stock_snapshot_rebuild_from`, migration owner only: drops the branch's snapshot days from that day, then builds them again from the ledger); `build` alone only fills missing days. *(Corrected after the Security review, MINOR 1; the earlier text said "verify, then build".)*

## 4. API

| Route | Query (strict) | Answer |
|---|---|---|
| `GET /api/inventory/reports/daily-movement` | `item_id` (required), `location_id`, `date_from`, `date_to`, `group` = `DAY` (default) \| `WEEK` \| `MONTH` | `{ item: {id, item_code, item_name, base_uom}, location_id, date_from, date_to, group, rows: [{ period_start, period_end, state: 'CLOSED' \| 'TODAY', quantity: {opening, …6.2 columns…, closing}, unit_cost, cost_source, closing_value }] }` |
| `GET /api/inventory/reports/day-movement` | `day`, `location_id`, `category_id`, `search` | `{ day, location_id, state, rows: [{ item_id, item_code, item_name, category_name, base_uom, quantity: {…}, unit_cost, cost_source, closing_value }], totals: { closing_value, no_rate_rows } }` |
| `…/export.csv` of each | same | the same rows; CSV = JSON (all columns, adjust in and out separately) |

Quantities `numeric(18,6)` text, Rs `numeric(20,2)` text, as 6.2. Errors: 400 validation (future date, > 366 days, unknown `group`, extra field), 403 (permissions), 404 `ITEM_NOT_FOUND` / `LOCATION_NOT_FOUND` (other branch, outside the Kitchen scope), 400 `STOCK_REPORT_TOO_LARGE`. Row order: item view by period; day view as 6.2.

## 5. Later, not this slice

The snapshot can later speed up: 6.2 Stock report (opening and closing from the snapshot, columns from the range's rows only), 6.1 Stock value at a past day end (quantity only; its all-time sold / transferred / adjusted / wasted columns would need cumulative per-type sums: a new column set and rebuild), the POS-6 minus list and the 4.1 stock levels (balance = snapshot of yesterday + today's rows). Each changes an existing code path, so it is a later slice ("PERF-3b") with its own tests, comparing old and new answers on the same data.

## 6. Migration safety

- Up: additive (2 tables with primary keys, 2 more indexes, 2 functions, REVOKE from PUBLIC). The `created_at` index is built inside the migration (writes to `stock_movement` wait for it; seconds at today's size; migrations run with the API stopped). Re-run: no-op (node-pg-migrate).
- Down: drops the two functions, the two tables and the new index, **without refusal**: derived data, no history is lost, Up + `stock:snapshot build` rebuilds it exactly (Q-D). The Down never touches `stock_movement` rows.
- Size, assumptions stated: 1 500 items × 6 locations = 9 000 possible pairs, about 2 500 with stock on a given day → ≈ 0.9 M rows a year ≈ 80 MB table + ≈ 90 MB for the two indexes; worst case (all 9 000 pairs non-zero) ≈ 3.3 M rows ≈ 600 MB a year. Markers: 366 rows a year per branch. `created_at` index ≈ 25 MB per million ledger rows.
- Speed targets on a disposable database with 1 M ledger rows and one built year (seed with `scripts/perf/seed-bulk.mjs`, time with `time-endpoints.mjs`): both endpoints ≤ 200 ms p95 (ADR-0021) with the snapshot built, including the per-day Rs; refresh of one new day ≤ 300 ms; a read with 7 days to build ≤ 1.5 s (once); `stock:snapshot build` of a year: report the time. 6.2 / 6.1 / minus list timings: reported, unchanged.

## 7. Tests the builder writes (real PostgreSQL, the runtime grants of runtime-grants.sql)

1. **Snapshot = ledger, random**: seeded random movements of every ledger type over ~40 days, several items and locations (migration-owner inserts with chosen `created_at`); `stock:snapshot build`; `inventory_stock_snapshot_diff` returns nothing; every daily row equals the 6.2 `stockReport` for that single day (item, location and all locations), and the day view equals 6.2 with `date_from = date_to = day` (6.2 is the oracle).
2. **Back-dated**: after a build, insert (owner) a row with `created_at` in an old built day → the next refresh returns `rebuilt_from` = that day, diff empty, report changed accordingly. Also a back-dated row with `ledger_seq` below `built_seq` caught by the recount (G-3) when in the last 2 days.
3. **Settle rule**: with another open transaction holding an older xid, refresh builds no new day; after its commit it does; a day ended < 10 minutes ago is not built.
4. **Fallback**: lock held by another session → refresh returns at once; the report is still equal to the ledger.
5. Concurrency: two refreshes at once → one builds, no duplicate, no error.
6. Grants: runtime SELECT yes; INSERT / UPDATE / DELETE / TRUNCATE on both tables refused; EXECUTE refresh yes, diff no; PUBLIC none; the functions' owner and `search_path` as 3.1.
7. Branch and scope: other branch's item / location → 404; refresh of branch A writes nothing of B; Kitchen login: own set only, "all" = its set, netting inside it.
8. Rows and Rs: per-day rate changing inside the range; default price; no rate; week (Q-B) / month periods cut at the range ends; netting with no location; today row from the ledger; calendar borders at 00:00 Karachi; limits (366 days, future, 5 000 rows); strict query; 403 without either permission; CSV = JSON.
9. Migration: up / down / up on a disposable database gives the same schema (`pg_dump --schema-only` diff), down with snapshot rows present succeeds, ledger untouched; re-run no-op; runtime-grants.sql applies.
10. Frontend: both views, group select, state badge, Rs total, CSV / Print; screenshot against the design (Lean rule 6).

Old tests that must still pass: all of 6.1 / 6.2 (unchanged numbers), stock ledger, counts (`ledger_seq`), wastage, production, purchase return, POS-6 stock-from-sales, migrations; then the full backend and frontend suites (Lean rule 5).

## 8. Reviewers (two, separate, PKQ-170)

- **QA**: runs typecheck, lint, the full suites on the exact commit; re-runs test 1 with its own random seed and more days; makes its own back-dated and late-commit cases; checks the identity on every row, the per-day Rs, week / month, today; the speed targets of section 6 with 1 M rows (actual numbers); screenshot against the design.
- **Security / Review**: runtime grants (no write on the snapshot, no EXECUTE on diff, PUBLIC revoked), the SECURITY DEFINER functions (owner, fixed `search_path`, parameters only, no dynamic SQL, return no figures, bounded work per call), branch isolation of reads and of refresh, Kitchen scope, 403 / 404 paths, no ledger trigger / grant / row changed, migration up / down / up on a disposable database, no new permission or package.

## 9. Open questions (business; DEFAULT used for the build, Master numbers them)

Renumbered 2026-12-24: Q-A..Q-D are PKQ-186..189 (were PKQ-177..180; those numbers went to other slices on main).

| # | Question | DEFAULT |
|---|---|---|
| Q-A | Item view columns: the design shows Khareed, Aaya, Gaya, Zaya, Ginti / adjust; the ledger also has production, used in production, sold and purchase return. | All 6.2 columns; on screen a column that is zero in every row is hidden; Ginti / adjust shown as one signed column (CSV keeps in and out separately). |
| Q-B | "Har hafta": which day starts the week? | Monday; month = calendar month. |
| Q-C | Day view rows: also items with stock but no entry that day? | Yes: items with an entry, or a non-zero opening or closing; items at zero and idle are hidden. |
| Q-D | Rollback of this migration drops the snapshot (derived, rebuilt from the ledger; no stock history lost). Allowed without asking again? | Yes, for this derived data only (guardrail 7 still applies to every ledger, audit and business table). |

## 10. Builder notes (2026-12-21)

- **B-1 Settle rule (G-1), how it is checked.** `pg_snapshot_xip` alone is not enough: a running xid at or above the snapshot's `xmax` is not in the in-progress list (test 3 caught it). The refresh, after `pg_current_xact_id()`, requires `pg_snapshot_xmin(pg_current_snapshot()) >= own xid` (every older transaction ended). PostgreSQL xids are server-wide, so an older open transaction in any database of the same server also delays building (never the answer: the read takes more ledger rows).
- **B-2 Bounded work.** `p_max_days` must be 0..366 (else error 22023): the runtime role has EXECUTE, so one call never builds more than a year. `npm run stock:snapshot -- build` calls it again (366 days per call, each its own transaction) until nothing is left; exit code 2 if older transactions kept it from finishing.
- **B-3 The 10 minutes** sit in a third function `inventory_stock_snapshot_settled(day, at)` (not SECURITY DEFINER, no EXECUTE for the runtime role or PUBLIC) so the rule is tested at chosen times; the refresh calls it with `clock_timestamp()`.
- **B-4** `built_seq` = max(`ledger_seq`) of the whole ledger (all branches), taken before the day's rows are read: conservative for G-2.
- **B-5 Reader base.** The reports take the last *built* day before the first needed day (3.3 "min(day before, S)" when a marker exists); with no marker there, opening = the ledger from the start. Same answer; also correct when a range starts before the first built day.
- **B-6 Maintenance core** in `backend/src/inventory/persistence/stock-snapshot.ts` (used by `scripts/stock-snapshot.ts` and the tests); `verify` takes `--branch --from --to`.
- **B-7 Screen.** Under the header a two-link switch "Ek item, har din" / "Ek din, sab items" (the design shows both screens but no way between them); the "Din" of a day row opens that day's all-items view for the same location. Both tables use the item-view column order (Day.dc.html shows Gaya before Aaya). Rs without the "Rs" prefix, as the other stock reports. The item picker also offers inactive items (history). No owner-seen design yet (PKQ-170): QA's screenshot comparison is against the two design files.
- **B-8 Tests.** `tests/integration/mahir-6.3-daily-movement-postgres.test.ts` (tests 1-8; random seed `MAHIR63_SEED`, default 6301), `mahir-6.3-migration-postgres.test.ts` (test 9: `pg_dump --schema-only --no-privileges --no-owner`, pg_dump's random `\restrict` lines dropped; privileges come from runtime-grants.sql, checked in test 6), `tests/unit/mahir-6.3-daily-movement.test.ts`, frontend `reports/__tests__/DailyMovement.test.tsx`; `StockReports.test.tsx` counts one "Baad mein" fewer.
- **B-9 Generated docs.** `DATABASE.md` regenerated with the generator's own `renderDatabaseReference` on a freshly migrated, then dropped, schema of the disposable `erp_test_b63` (its CLI only accepts database names ending in `_test` / `_demo`); `ERROR-CODES.md` with `--no-db`.
- **B-10 Speed at 1 000 000 ledger rows** (`MAHIR63_SPEED=1 npx vitest run tests/integration/mahir-6.3-speed-postgres.test.ts`, disposable schema of `erp_test_b63`, shared 2-core machine, real HTTP as the runtime role, 30 runs after 3 warm-ups). Seeded by SQL as the schema owner with triggers off (1 500 items with default price and 12 average-history rows each, 6 locations, 10 ledger types over 365 days; 27.5 s), not through the API with `seed-bulk.mjs` (a million rows through the API would take hours here). The synthetic data gives 1 500 non-zero (location, item) pairs per day, so the snapshot held 547 500 rows; the worst case of section 6 (9 000 pairs) was not measured. Results: `stock:snapshot build` of the year **7.4 s**; `verify` of 40 days 0.9 s, no difference; refresh building one new day p95 **40.8 ms** (≤ 300); a day-view read with 7 days to build first **179.7 ms** (≤ 1 500); item view, all locations, 366 days p95 **24.8 ms**; one location, a month p95 10.6 ms; 366 days by week p95 15.0 ms; day view yesterday, all locations, 1 500 rows p95 **77.8 ms**; 100 days ago, one location p95 54.4 ms; today p95 115.3 ms (all ≤ 200). Unchanged code paths, before / after the snapshot existed (p95, same machine, noisy): 6.2 one month 807.5 / 656.0 ms, 6.1 now 457.1 / 442.5 ms, minus list 6 247 / 3 704 ms — these never read the snapshot (PERF-3b); the minus list is slow at this size on this machine, as before.
- **B-11 Security review fixes (9efdf7a review).** MINOR 1: owner-only repair `inventory_stock_snapshot_rebuild_from(branch, day)` (no EXECUTE for the runtime role or PUBLIC, not SECURITY DEFINER) and `npm run stock:snapshot -- rebuild --from YYYY-MM-DD [--branch]`; `verify` exits 1 and prints the rebuild command; rows without a `ledger_seq` are now a tripwire (marker column `null_seq_rows` = such rows dated that day, counted through the existing partial index on those rows; G-2 rebuilds from the first built day whose count changed, so a new one dated today rebuilds nothing: QA note 3). NOTE 5: the command refuses unless the connected database's name ends in `_test` or `_demo`, or `--database-name <exact name>` equals it (a real install names it on purpose); the connection URL is never printed. NOTE 3: the refresh takes a transaction id only when a day could be built now (nothing new to build, the next day not yet settled by the clock, or `p_max_days` 0: no xid).
- **B-12 NOTE 2 (recorded).** `CREATE INDEX stock_movement_created_at_idx` (not CONCURRENTLY: migrations run in a transaction) blocks ledger writes while it builds (seconds at today's size); migrations run with the API stopped (section 6), so no stock write waits on it.
- **B-13 NOTE 4 (recorded).** B-1's 10-minute margin alone does not prove the settle rule (a transaction could, in theory, take longer than 10 minutes between taking `created_at` and getting its xid, e.g. a statement stuck on a lock); together with the xmin check (no older transaction still running) and the tripwires G-2 / G-3 and `verify`, a row the build missed is either caught or reported.
- **B-14 QA notes (85c0511 review).** Fixed: the "Din" / "Item" table headers are left-aligned like their cells; every filter has a visible label as in the design (item view: Tareekh, Location, Item, Dikhao; day view: Din, Location, Category, Item); the period list stays (house report layout), labelled Tareekh. The rows-without-`ledger_seq` tripwire is per day (B-11). Recorded: (a) Rs are shown with `formatMoney` as in 6.1 / 6.2 (a signed / thousands formatter comes with main's 6.4 and can replace it there for every report at once); (b) the day-view timings of B-10 were taken after `ANALYZE` of the seeded schema; on a freshly loaded, not yet analysed table the planner may pick a slower plan until autovacuum analyses it; (c) the settle rule looks at every transaction of the PostgreSQL server (B-1): on a busy server with long transactions (any database) new days wait, the reads take more ledger rows (slower, never wrong); the tripwire G-2 also reads every row without a `ledger_seq` dated up to S on each refresh, cheap while such rows are few (only rows from before ledger_seq existed, or owner writes with triggers off).
- **B-15 Re-check of b1d4ea4.** (1) A day's closing rows and its marker counts (`ledger_rows`, `null_seq_rows`) are now written by one statement (a materialized CTE of the day's ledger rows feeds both inserts), so both see the same rows; before, the counts were a second statement and an owner write committed in between could be counted without being in the snapshot, silencing G-2 / G-3. No deterministic test: it needs a commit inside the refresh between two of its statements, which only a hook in production code could force (not allowed); the single-statement form removes the window by construction (PostgreSQL gives all parts of one statement one snapshot). (2) Test added: a new row without a `ledger_seq` dated before the first built day drops every built day and the build starts from that day. (3) Screen: the item picker's hint stays for screen readers only and the picker and the day-view search box are 36 px high, so each filter row is one line as in the design.
- **B-16 Merge of main 2535c3dd (2026-12-24).** Migration renamed `202612310400_…` → **`202612310440_inventory_stock_day_snapshot`** (0400 / 0410 are on main, 0420 / 0430 are taken by 4.4 Part C and 4.5); owner questions renumbered PKQ-177..180 → **PKQ-186..189**. 6.3 now uses main's shared pieces instead of its own copies: `dayRange()` for the item-view query; the service's `days()` for the range borders and the future-day refusal (it takes the field name, so the day view still answers on `day`); `karachiDay()` moved to `domain/calendar-date.ts` beside `karachiMonthStart` (which now uses it); `formatSignedMoney` for every Rs cell and total. Behaviour unchanged.
- **B-17 Merge of main 5cf95f11 (2026-12-24: 4.4 Part C, 6.7, health-check cleanup).** Both sides kept; migration stays `202612310440`, after 0420 (0430 reserved for 4.5). 6.3's own copies replaced by main's helpers: `karachiToday` (`platform/text/karachi-date`) for `karachiDay` (removed), `signedPaisa` / `money` (`platform/text/money`) for the total's paisa functions, `usePeriod` and `PeriodFields` for the item view's period and range check. `PeriodFields` got an optional `label` (default "Period", so the other reports are unchanged; here "Tareekh") and its date-field style `DAY_FIELD` is exported for the day view. The two custom days now sit under the "Tareekh" label beside the select. API, SQL and figures unchanged.
