# Mahir 8.5 — Kitchen and delivery time; Waiter: build contract

Module: POS reports, plus one POS setting. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.5. Design approved by the owner 2026-12-25 (PKQ-228): `docs/design/mahir-8.5/*.dc.html`. Branch `feat/mahir-8.5-timing-waiter`, on top of 8.4 (`89a61d30`). One nullable setting column: a migration, so the Architect writes section 3; one builder; one combined QA + Security reviewer (no money, no stock). Rules of the 8.1 to 8.4 contracts hold.

## 1. Built

1. `/pos/reports/timing` "Kitchen aur delivery ka waqt": views Khulasa; Department, area, rider; Der wale orders. CSV, Print / PDF.
2. `/pos/reports/waiters` "Waiter". CSV, Print / PDF. A waiter opens Item sale filtered to that waiter (Item sale's API and page gain an optional `waiter_id`; nothing else of 8.3 changes).
3. "Waqt ki hadein" in the POS setup area: the two limits of T-5, changed by whoever holds `pos.setup`. Both report pages link to it for those readers.
4. Navigation beside the other sales reports; `pos.report.view`.

## 2. Rules

- **T-1 Times of an order** (all stored today): written `pos_order.created_at`; ready `pos_order.ready_at` (every department Ready); given `done_at` (handed to the customer or to the rider); at the door `pos_rider_handover.delivered_at` (the Dispatcher's Delivered button). Kitchen = written to ready. Wait = ready to given. Road = given to door. Total = written to given (no rider) or written to door (rider). A department ticket: `kds_ticket.created_at` to `ready_at`.
- **T-2 Whole minutes**, rounded down (10 min 59 s = 10). Averages are of the seconds, then rounded down. A stage whose end is missing, or lies before its start, has no time: the order is left out of that stage's average, bands and limits, and counted in the page's two lines ("Tayyar nahi dabaya", "Delivered nahi dabaya"). `settled_at` never stands in for Delivered.
- **T-3 Orders** = the orders of the business days of the range (8.1 D-1) that are not cancelled whole; lines cancelled change nothing. Later batches of an order: the order's own ready and given times count; each batch's ticket is its own ticket.
- **T-4 Bands:** 0–10, 11–20, 21–30, 31–40, 41–50, over 50 minutes; kitchen (written to ready, all order types) and delivery (written to door).
- **T-5 Limits are settings, never fixed** (PKQ-228): delivery limit = minutes from written to the door, a new setting, empty until someone sets it; kitchen limit = the existing "late after" minutes of the kitchen screens (`pos_setting.late_after_minutes`), one rule for the screens and the report. Within the limit = time <= limit. With no delivery limit: the two limit cards, the "andar" columns and the default of the list's minute field show "—" / stay empty, and the page says "Delivery ki had set nahi" with the link (for `pos.setup`) or "Owner ya Manager set karein". The report uses today's limits for every day of the range and says so.
- **T-6 Views.** Department: tickets, average, longest, over the kitchen limit, share. Area and rider: orders, with a Delivered time, average kitchen / wait / road / to door, within the limit, share; the rider is the hand-over's rider. No rider money, no "back on time": that is the Rider hub's (9.3). List: orders over N minutes of a chosen stage, longest first, pages of 50; order number, type, written at, the stage times, area, rider, the department whose ticket was ready last. No customer name, phone or address, CSV included. An order opens the existing order view only for a reader who may see it.
- **T-7 Waiter** (dine-in orders): orders, guests (`covers`), sale, share, per order, per guest, discount, cancelled items' value; one row "Waiter nahi likha". Sale and discount are the Sale report's for dine-in (8.2 S-1), split by waiter: the total equals the Sale report's dine-in row for every range. Cancelled = 8.1 D-5's amounts of those orders. A closed (inactive) waiter keeps his name.
- **T-8** At most 31 business days. Filters: range, order type (timing). Order type on the waiter page is fixed to dine-in.
- **T-9 Setting screen:** two fields, kitchen 1–240 minutes (required, as today), delivery 5–240 minutes or empty; says that the kitchen limit also turns the kitchen screens red. Changes are audited as the existing setting change is.

## 3. Data and API (Architect)

**Data.** One migration, `backend/migrations/202612310670_pos_delivery_time_limit.sql` (the number is final only at merge): `pos_setting.delivery_limit_minutes smallint`, NULL = not set, constraint `pos_setting_delivery_limit_minutes` CHECK 5 to 240. Additive, nothing back-filled. Down refuses once any branch has a limit set, otherwise drops the empty column. `runtime-grants.sql`: INSERT and UPDATE of that one column (SELECT on the table exists). No other table, index, trigger or function. Upgrade: backup, `npm run migrate`, re-run `scripts/runtime-grants.sql`, then the new build; `erp_local` needs the owner's approval as always.

**Setting.**
- `PATCH /api/pos/settings` (exists, `pos.setup`) also takes `delivery_limit_minutes`: whole number 5 to 240, or `null` = empty. At least one of the three keys; unknown keys and other values give 400 `VALIDATION_ERROR`. Answer: `{ late_after_minutes, car_service_enabled, delivery_limit_minutes }`. Same transaction and row lock as today; audit as today (`SETTING` / `UPDATE`, before and after hold only the keys that changed; no change = no write, no audit row).
- `GET /api/pos/settings` (new on the same path, `pos.setup`): the same three keys, for the setting screen. Before the first save: 15, false, null.
- Readers with only `pos.report.view` do not call the settings API and `pos.setup` is not widened: every timing answer carries `limits: { kitchen_minutes, delivery_minutes }` (`delivery_minutes` null = not set), read inside the report's own transaction. The page shows the link to the setting screen from the session's permissions.
- `late_after_minutes` on POS start and on the kitchen board is unchanged; they do not carry the delivery limit.
- `pos.setup` today: default roles `OWNER` and `MANAGER` (`docs/reference/PERMISSIONS.md`; seeded in `202612120010`), plus any custom role given it (7.1). This matches "Owner ya Manager"; no permission changes.

**Reports** (GET only, `pos.report.view`, branch from the AuthContext; parameterized, branch-filtered, one REPEATABLE READ READ ONLY transaction each; ids of another branch give an empty report):
- `/api/pos/reports/timing?view=summary|groups|orders&from&to&order_type?&stage?&over?&cursor?` and `.csv`. `stage` = `kitchen|wait|road|total` and `over` (whole minutes, 0 to 1440) belong to `view=orders` only; without `over` the list uses the limit of that stage (kitchen limit for `kitchen`, delivery limit for `total`), and with no such limit lists nothing and says why (`over: null`). `cursor` is opaque (longest first, then order id), pages of 50, `next_cursor` null at the end. Every view also returns `limits`, the two T-2 counts and the range's business days. The CSV of `orders` is the whole list of the range, not one page. No customer name, phone or address in any answer.
- `/api/pos/reports/waiters?from&to` and `.csv`: T-7 rows, the "Waiter nahi likha" row with `waiter_id: null`, and the total.
- `/api/pos/reports/items` and `.csv` (8.3) gain optional `waiter_id` (uuid, or `none` = dine-in orders with no waiter): only the orders of that waiter count; without it every figure is as before.
- Errors as in 8.1 to 8.4: 400 `VALIDATION_ERROR` (bad dates, range over 31 business days, bad view / stage / over / cursor / id), 401, 403. No new error code.

**Open for the owner:** nothing from this section.

## 4. Not touched

`report-sql.ts`; figures, API and print of the day report and of 8.1 to 8.4 (Item sale gains only the `waiter_id` filter); the Rider hub (9.3), rider money and settlement; orders, bills, kitchen screens (they keep reading `late_after_minutes`); the permission catalog (no new code, no role change); error codes; dependencies. Reuse the shared SQL parts, filters, print and CSV parts of 8.1 to 8.4, `sendCsv`, `useCsvDownload`, and the existing settings write and its audit. No index is added in this slice.

## 5. Acceptance

- AC-1 T-7 equalities: the waiter total (orders, sale, discount) equals the Sale report's dine-in row for one day and for ranges, with discount, cancellations, deals, add-ons, an unpaid order, a closed waiter, an order with no waiter, no covers. Item sale with `waiter_id` summed over all waiters and `none` equals Item sale for dine-in.
- AC-2 T-1 to T-4 edges: 10 min 59 s = 10; exactly on a band edge and exactly on the limit (within); averages from seconds; Ready or Delivered missing, an end before its start (left out and counted in the two lines); `settled_at` never used; an order cancelled whole left out, lines cancelled change nothing; a later batch; an order written before midnight and delivered after; a UTC server clock.
- AC-3 Limits: delivery limit not set ("—", the line and the link or the "Owner ya Manager" text, an empty default for the list); set; changed (kitchen and delivery): the report and the kitchen screens follow at once, for every day of the range, and the page says so.
- AC-4 T-6 views and the list: department, area and rider figures add up to the summary; longest first, pages of 50 with no order missing or twice across pages; the CSV has the whole list; no customer name, phone or address in JSON, CSV or print.
- AC-5 401, 403; another branch never shows (reports, limits, setting read and write); Accountant and a custom role with `pos.report.view` can use both pages and see the limits without `pos.setup`; they get 403 on GET and PATCH of the settings.
- AC-6 Setting: 4, 241, 2.5, text and an unknown key refused; 5, 240 and null saved; kitchen still 1 to 240 and required; one audit row per change with only the changed keys, none when nothing changed; the database refuses a value outside 5 to 240; Car Service switch unchanged.
- AC-7 Migration: fresh run, re-run is a no-op, upgrade from the previous one, grants apply twice, Down refuses with a limit set and passes with none; `migrate:check` and the reference-docs tests pass.
- AC-8 Limits and bad input: 31 business days pass, 32 refused; bad ids, stage, over, cursor; an empty range.
- AC-9 Screens match the design on test data (screenshot), phone width usable, print readable, address follows the filters; the waiter's link opens Item sale with that waiter.
- AC-10 Speed over 31 days (the 8.4 data, median of 10) for each view, the list's first and a later page, and the waiter page, measured against ADR-0021 (200 ms) with the indexes that exist. If a view misses it and needs an index or stored figures: not added silently; stop that part and report to the Architect.
- AC-11 All old tests pass.

## 6. Record

