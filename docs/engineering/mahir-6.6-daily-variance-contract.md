# Mahir slice 6.6 — Daily variance: contract

Date 2026-12-25. Branch `feat/mahir-6.6-variance`, **stacked on 6.9** (`feat/mahir-6.9-low-stock-demand-sheet` bffca626; merge after it). Module: Inventory, read only. Authority: ERP-ROADMAP 4a Phase 6; design https://claude.ai/artifact/Mp6eVrAekG2BJrqb135g2K approved by the owner 2026-12-25 20:44 ("han theik ha"); PKQ-310, 311, 312; screen list [6-inventory-reports.md](../requirements/mahir-parity/6-inventory-reports.md). Written by the Master: no new table, no migration, no other module's data (Lean slice rule 2). Display only: one builder, one combined QA + Security reviewer.

## 1. What is built

1. **Daily variance** (`/stock/reports/daily-variance`): one day, one place or all, a row per counted item: last count, in, out, waste, recipe need, should be, counted, difference, %, Rs, reason. Cards: short Rs, over Rs, net, number not counted.
2. **One item, several days** (`/stock/reports/daily-variance/item`, opened from a row): one place and item, up to 31 days, a row per count, also "Asal mein laga", with sums.
3. CSV and Print / PDF of both; the tab and the entry on the Stock reports page.

## 2. Not touched

Counts, posting, reasons, stored differences, stock, costs, permissions, grants, packages, POS. "Din ka hisaab" (4.7) keeps its answer. No red limit (PKQ-310).

## 3. Rules (CONFIRMED = owner; DEFAULT = Master)

| # | Rule | Status |
|---|---|---|
| V-1 | The difference and its Rs are 4.7's: a posted (FINALISED) line = the stored `difference_quantity`, `difference_value`, reason; a SUBMITTED line = counted − book at count, Rs at today's cost, `estimated` ("andaza"). COUNTING and CANCELLED are not shown. **One SQL fragment** for this, taken out of `closing-day-read.ts` and used by both; no second calculation | DEFAULT |
| V-2 | The day of a count is 4.7's: business date, else its creation day in Asia/Karachi | as 4.7 |
| V-3 | **From count to count:** last count = the latest FINALISED count line of the same item and place with a lower `ledger_seq_at_count`, of any kind (a surprise count also corrected the stock). The movements are those of the pair with `ledger_seq` above the last count's and up to this line's `ledger_seq_at_count`, **without the last count's own correction** (`adjustment_movement_id`). So last count + in − out − waste − recipe = `book_at_count` exactly; when nothing moved between two counts (the same `ledger_seq_at_count`), the earlier `counted_at` is the last count; a test proves it on random data | CONFIRMED (design) |
| V-4 | **First count of an item at a place:** no last count; the start is the system stock at 00:00 of the count's day (= book at count − the movements since then), marked `first_count` ("Pehli ginti: system ka stock") | DEFAULT |
| V-5 | Columns, every ledger type in exactly one (unit test against `STOCK_MOVEMENT_TYPES`; reuse 6.2's groups): **in** = purchase, production output, transfer in, adjust in; **out** = purchase return, transfers out, used for batches, adjust out; **waste**; **recipe** = sold − taken back | CONFIRMED (design) |
| V-6 | Difference % = \|difference\| ÷ recipe need, one decimal; empty when the need is zero or less | CONFIRMED (design) |
| V-7 | Asal mein laga = last count + in − out − waste − counted = recipe need − difference | CONFIRMED (design) |
| V-8 | **"Nahi gina"** (only when daily counts are asked for): for each active place, the active items of its daily list, that have a ledger entry there up to the end of that day (else it cannot be counted, as 4.7 D-4), without a counted line in a SUBMITTED / FINALISED daily count of that day; a place without a list: the active items that moved there that day (a posted count's own correction is not a movement). Such a row shows last count and movements up to the end of the day and should be = last count + movements (first count: the system stock); counted, difference, % and Rs empty; never in the totals; counted in the card (different items), whatever "Dikhao" says | PKQ-312; which items, and the ledger entry: DEFAULT |
| V-9 | Order, also in the CSV and on paper: losses (largest Rs loss on top), over (largest Rs first), a difference without Rs, no difference, "Nahi gina" last; then item name. Totals = sums of the rows shown; Rs only of rows with a cost | PKQ-310, design |
| V-10 | Who: `count.finalise` **and** `item.cost.view` (Owner and Manager by seed, as Din ka hisaab with Rs), else 403; places limited by `allowedLocationIds`; another branch's place or item → the existing 404. A blind counter never gets here | PKQ-311 |
| V-11 | The item page: at most 31 days, not after today; kind filter; the sums of in, out, waste, recipe, used, difference and Rs over the rows. With a filter on one kind, counts of the other kind still end a period, so say under the table when some are left out, and show first opening and last count in "Kul" only when no count between the rows is left out. "Bahar gaya" shows only when something went out; the CSV always has it | DEFAULT |

## 4. API (GET, strict query schemas; numbers as strings)

- `/api/inventory/reports/daily-variance?day=&location_id=&count_type=DAILY|SURPRISE&category_id=&search=&show=DIFFERENCE|SHORT|OVER|NOT_COUNTED` (`count_type` and `show` absent = all) and `/export.csv`.
- `/api/inventory/reports/item-variance?item_id=&location_id=&date_from=&date_to=&count_type=` and `/export.csv`.
- Row: item, place, count (id, number, kind, status), `counted_at`, `last_counted_at | null`, `first_count`, `opening`, `came_in`, `went_out`, `wasted`, `recipe`, `book`, `counted | null`, `used | null`, `difference | null`, `difference_pct | null`, `difference_value | null`, `reason | null`, `estimated`, `status: COUNTED | NOT_COUNTED`. More than `STOCK_REPORT_MAX_ROWS` → `tooLarge`. The item answer also has `left_out`; every row has `day` and `last_day` (day of the last count). Over 31 days → the existing `RANGE_TOO_LONG`. No new error code. One statement per report (one snapshot), in a READ ONLY transaction with JIT off.

Files: new `variance-routes.ts`, `variance-service.ts`, `domain/variance.ts`, `pg-variance-repository.ts` in Inventory; frontend `DailyVariancePage.tsx`, `ItemVariancePage.tsx` in `stock/reports` (reuse `shared.tsx`, `use-report.ts`, CSV and A4 print helpers; the "Jagah" column shows only for all places). Labels as in the design; phone width works.

## 5. Acceptance

1. The V-3 identity holds on random movements and counts, also with a movement between counting and posting, a surprise count between two daily ones, a recount, an adjustment document (4.6), a take-back, a batch and its reversal; the difference equals 4.7's to the paisa and the day's sums equal Din ka hisaab for the same filters.
2. First count, old counts (no kind, no Rs), estimated counts, no cost, need zero, "Nahi gina" with and without a list, yesterday's count entered today.
3. 401 / 403 per missing right, Kitchen and Store Keeper refused, other branch 404, bad query 400.
4. CSV and print hold every filtered row; text cells follow the shared CSV rule.
5. (500 ms is for an ordinary counted day of one place; first counts and all places are accepted limitations, Build record.) Speed measured on 1 million ledger rows, 1 000 items, 60 days of daily counts: day report ≤ 500 ms, item for 31 days ≤ 200 ms (p95).
6. Picture of both screens against the design (light, and 390 px).

Must stay green unchanged: 4.7, 6.1–6.5, 6.9, stock count tests. Full suites: the Master chat, at the merge.

## 6. Build record (2026-12-25)

- **Shared SQL:** `count-difference-sql.ts` (day of a count, difference, Rs, reason) is used by Din ka hisaab and by this report; the text of 4.7's statement was compared before and after and is the same. 6.2's columns come from `columnSql()`, one definition.
- **JIT off (section 4):** compiling took about 2 s, running it about 0.15 s.
- **Master's decisions after the first build:** the refinements of V-3, V-8, V-11 and section 4 accepted; order V-9 as in the picture; a listed item without a ledger entry there is left out (V-8).
- **"Nahi gina"** should be differs from the ledger's stock only when the last count was posted after that day.
- **Speed**, p95 over HTTP, 1.06 million ledger rows, 1 000 items, 60 daily counts at one place, two cores; the builder's run, then the reviewer's 4 runs: counted day at one place 255 ms (252 to 369); one item over 31 days 29 ms; 1 000 first counts at one place 334 ms (386 to 577); 1 000 listed items never counted 587 ms (reviewer only); all five places, about 2 000 items never counted, 1.0 to 1.3 s (0.98 to 1.55 s).
- **Accepted by the Master as limitations:** first counts (once per item: each is summed from its whole history) and all places at once. The opt-in speed test allows 750 ms and 2 000 ms for them; 500 ms stays for an ordinary counted day.
- **Rights:** the Kitchen role cannot be given `count.finalise`, so it is always 403; the read is limited to its places all the same.
