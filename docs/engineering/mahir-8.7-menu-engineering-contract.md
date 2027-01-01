# Mahir 8.7 — Menu engineering: build contract

Module: POS reports, with one new read contract offered by Inventory. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.7. Design approved by the owner 2026-12-30 (PKQ-357: "Item ka muqabla apni category se ho"): `docs/design/mahir-8.7/*.dc.html`. Branch `feat/mahir-8.7-menu-engineering`, on 8.6 (`28073d2f`). Display only (**no migration**, no write): one builder, one combined QA + Security reviewer. Rules of the 8.1 to 8.6 contracts hold (business days, 31 at most, CSV, Print / PDF, the address follows the filters). DEFAULT = the owner has not said it; section 7.

## 1. Built

1. `/pos/reports/menu-engineering` "Menu engineering", in "Sale reports" after "Discounts": views Khulasa and Items ki list; one category chosen shows its chart and items (design board 2). Filters: days, category, order type, group.
2. Inventory's **menu cost read contract** (section 3) and its record in MODULE-BOUNDARIES.md (POS consumes it).
3. The Food cost page reads `?search=` from its address, so that an item opens there. Nothing else changes on it.

## 2. Rules

**Sale**
- **M-1** Quantity and Rs are Item sale's (8.3 I-1 to I-7) for the same days and order type, from the same SQL parts (`O_ORDERS`, `NET_LINES`). A row = one menu item and size, or one deal. Rs is before **every** discount, the item's own included, and before delivery and tax. The design's sentence says only "Poore bill ka discount"; write "Discount (bill ya item ka), delivery charge aur tax is mein nahi". So a free (muft) order counts at its menu price, as in Item sale. An item with menu price 0 has sale 0 and its cost is a loss.
- **M-2 Add-ons** (PKQ-226) stand apart: in no group, average, card or category row. One line under the tables gives their sale, recipe cost and profit, or how many have no complete recipe; the CSV lists them. DEFAULT, Q-3.
- **M-3 Deals** are one group of their own, "Deals", whatever menu category they stand in (approved design: "Deals alag category ki tarah aati hain"); `category_id=deals`. Sale = I-3 (deal price plus the options' extra amounts, without add-ons).
- **M-4** Item rows with cost + rows apart + add-ons = Item sale's total, always (less the tax included in the bills: section 10). A row with quantity 0 but Rs left (old cancellations) is apart. Items with nothing sold are not listed.

**Cost**
- **M-5** Recipe cost of one unit = the Food cost report's: recipe in force, today's average rate, F-3 to F-8 of the [6.5 contract](mahir-6.5-food-cost-contract.md). It is taken **per order type sold**, so a delivery box costs only on the orders that had it. Cost of a row = sum over order types of net quantity x unit cost; "Lagat fi item" = that / quantity.
- **M-6** Cost of a deal = the net quantity of every part as sold, with the option chosen, x that size's unit cost.
- **M-7** Told apart: `NO_RECIPE` (no recipe in force); `NO_RATE` (an ingredient, or one inside a batch, has no rate); known, **also when 0.00** ("uses no stock", or no line for this order type). A cost is known only when every order type, and every part, that was sold has one; never a part sum. A deal with one such part is apart. "Recipe nahi" on the screen covers both; NO_RATE reads "Rate nahi" in the list.
- **M-8** It is today's cost, not that of the day of sale (PKQ-185); the page says so, for both periods.

**Group**, inside the category of today (I-2; its note is on the page, print and CSV). N, Q, P = number, quantity and profit of the category's rows with a known cost and quantity above 0:
- **M-9** Sells: `10 x q x N >= 7 x Q`. Earns: `p >= 0` and `p x Q >= P x q` (a loss never earns: PKQ-358). Whole numbers and paisa in `bigint`, no division, no floating point; equal counts as yes. STAR both; SELLS; EARNS; NEITHER. Rows apart are in neither average (requirement: "apart from the groups and the averages").
- **M-10** The groups follow days and order type. Category and group choose what is **shown** and never move an average or a share. "% munafa" = of the whole report's profit; "—" when that is 0 or less.
- **M-11** Chart lines: quantity = the smallest whole number that sells, `ceil(7Q / 10N)`; profit = P / Q in Rs, or 0 when that is a loss. Both come from the server. Price, cost and profit each are rounded each by itself (2 decimals, half away from zero), so they can differ by 0.01; the group uses the unrounded figures.
- **M-12** A loss shows with a minus, in red. It never counts as good profit (PKQ-358), so it is SELLS or NEITHER. The only item its category compares (also when others there have no known cost, also at a loss) is ALONE, "Muqabla nahi": in none of the four (PKQ-360).

**The period before**
- **M-13** k = different business dates held in the range (an open day counts); before = the last k business dates held before `from`. Closed days have no row, so they are skipped. Fewer than k: those there are, and the page says how many; none: "—".
- **M-14** Its groups have its own quantities and averages, with the same rule, order type, today's recipe, rate and category. A change of group therefore comes from the sale only.
- **M-15** In the column: a group; "Recipe nahi" as "—"; not sold then: "Naya item" when the size was created (`menu_item_size.created_at`) after the last of those days was closed, else "Nahi bika". An old item that did not sell is not new. DEFAULT, told to the owner.

## 3. Data: how POS gets the cost

`backend/src/inventory/application/menu-cost-read-contract.ts`, the pattern of `item-cost-read-contract.ts` and the dashboard's: the caller's client, branch from the session, read only, no lock.

```ts
export type MenuUnitCost = { state: 'KNOWN'; cost: string } | { state: 'NO_RECIPE' } | { state: 'NO_RATE'; lines_without_rate: number };
/** Per target (a size or an add-on) and order type. An unknown target or one of another branch is NO_RECIPE. */
export function readMenuUnitCosts(db: Pick<PoolClient, 'query'>, branchId: string, targetIds: readonly string[],
  orderTypes: readonly RecipeOrderType[]): Promise<Map<string, Map<RecipeOrderType, MenuUnitCost>>>;
```

- **One formula.** Rates: `readLineRates(…, 'AVERAGE')`. Line and recipe cost: `lineCost` and the sum of `domain/food-cost.ts`, moved into one exported function that `foodCostRow` uses as well. Food cost's own answers stay the same.
- Why not the Food cost service or repository: it lists only what is on the menu now, one order type at a time, without add-ons, and opens its own transaction. Why not a view: batch recipes are nested and computed in TypeScript; SQL would be the second formula.
- POS names no Inventory table and imports nothing else of Inventory for this. The contract checks no permission: POS does (section 4), before any read.
- **One snapshot:** days, sale, names and costs in the one `REPEATABLE READ READ ONLY` transaction of the report, with 8.3's settings.
- The entries of 8.3 gain what the cost needs (a deal part's own size and net quantity, the order type); extend `entriesSql`, do not copy it. Item sale's answers stay the same.
- **Speed: closed days are kept in memory.** Per closed day, the sale's sums by (order type, size, part size, add-on): ids and figures only, no names, no costs. As `ClosedDayCache` of the dashboard, one per process, at most 400 days, oldest out. A closed day is as at its close and does not move; an open day is never kept. Only missing days are read. **Merge condition:** the fix "cancel at day close" (PKQ-356, branch `fix/cancel-at-day-close`, which locks the business day) is on main first; without it a cancellation could be stored in a day just closed.

## 4. API

GET only: `/api/pos/reports/menu-engineering?view=summary|items&from&to&order_type?&category_id?=<id>|deals&group?=STAR|SELLS|EARNS|NEITHER|APART` and `.csv` (whole list; add-ons and notes last). `group` goes with `view=items`.

- **Both `pos.report.view` and `item.cost.view`** on both routes, before the query is parsed: 401, else 403 `FORBIDDEN`. Kitchen and Station logins 403 even with both, as Food cost. With only one of the two: no menu entry (`alsoRequires`), the address shows the no-permission page, and Item sale or Food cost stay as they are. By the starting rights: Owner and Manager; the Accountant has only the first. No new permission.
- Branch from the AuthContext in every statement of both modules; another branch's category gives an empty list. Errors as 8.1 to 8.6, no new code.
- Answer: head as 8.3's; `previous: { from, to, days, wanted } | null`; `totals { items, no_recipe, no_rate, sale, cost, cost_pct, profit, profit_pct }`; `groups[]` (items, profit, share; its rows); `categories[]` (figures, counts per group, `sells_from`, `earns_from`); `rows[]` (key, kind, names, quantity, price, cost, cost_pct, profit each, sale, profit, share, group or `ALONE` or null, state, `previous_group`); `apart { items, sale }`; `addons { sale, cost, profit, without_cost }`; `server_time`. Money and % as text.

## 5. Not touched

Figures and answers of 8.1 to 8.6, Item sale and Food cost (but 1.3); recipes, rates, stock; orders and menu; permission catalog; dependencies; database.

## 6. Acceptance

- AC-1 M-4 equals Item sale for one day, 31 days, each order type, an open day; every row's quantity and Rs equal Item sale's row (with no tax included in the bills; else section 10).
- AC-2 Unit cost equals the Food cost report for every size and its three order types; a box only on Delivery with a mix of types; batch, nested batch.
- AC-3 Deals by hand: two options of different cost, an extra amount, an add-on on a part, part and whole cancellations, a deal in an item category.
- AC-4 M-7: no recipe, a waiting recipe only, uses no stock, average 0, no rate, no rate inside a batch, missing on one order type only, one deal part missing; the averages without them.
- AC-5 M-9 at exactly 70 % and at the exact average, one unit either side; one item; equal items; a loss; price 0; the design's Pizza table gives its groups. Large figures stay exact.
- AC-6 M-13 to M-15: a closed day inside, k across a gap, fewer days, none, an open last day; new, not sold, no recipe then; category and group filters change no group or share.
- AC-7 401; 403 with each permission alone, with neither, Kitchen and Station; on JSON and CSV; the menu entry; a custom role with both. Two branches: sale, cost, names, categories, the cache.
- AC-8 Cache: same bytes (but `server_time`) as without it; an open day changes at once; a later cancellation leaves a closed day; a changed recipe, rate, name or category shows at once.
- AC-9 Bad view, group, category, 32 days; formula guard in the CSV; no customer data.
- AC-10 Screens against the three boards (1440 and 390 wide), print.
- AC-11 Speed: section 8, with the reviewer's own figures.
- AC-12 Old tests: 6.5 (with speed), 8.1 to 8.6, recipes, batch recipes, dashboard, navigation, side menu.

## 7. Owner questions (none stops the build)

| # | Question | Recommended | Until he answers |
|---|---|---|---|
| Q-1 | An item sold at a loss can still be "Star" when its category earns even less. May a loss count as "achha munafa"? | No: a loss never counts as good profit | **Answered 2026-12-31 (PKQ-358): "Nuqsan mein bikne wala item kabhi Star na ho."** |
| Q-2 | A category with one item: that item is always "Star". Leave it, or "Muqabla nahi"? | "Muqabla nahi" | **Answered 2026-12-31 (PKQ-360): "Muqabla nahi".** |
| Q-3 | Add-ons: a line of their own, or their profit inside the cards? | A line of their own | The same |

Told to the owner, not asked: M-8 (today's cost for both periods), M-15, discounts are not taken off (M-1).

## 8. Proof (2026-12-30, prototype, removed afterwards)

PostgreSQL 16, a disposable copy of the reports' demo data (358 days, 160 719 orders, 485 516 lines, 450 orders a day), with recipes of 10 lines on 526 sizes and 6 add-ons, 40 batches in 2 levels. Runtime role. The two-core machine was also running other jobs (load about 2.5).

- **Equality:** 31 days, all types, Delivery and Dine-in: sale and units equal Item sale (Rs 57 554 620.00; 62 019 units), 48 of 48 rows. Unit cost equals the Food cost report's own code: 526 of 526 sizes for each of its three order types. Both deals' cost equals a separate SQL sum. No recipe, no rate and a part without recipe go apart; "uses no stock" is a known 0. The design's Pizza table gives its groups.
- **Speed**, median, whole report without HTTP:

| Range | Orders in range + before | Without cache | Closed days in memory |
|---|---|---|---|
| 16 days | 7 200 + 7 200 | 282 ms | |
| 31 days | 13 950 + 13 950 | 586 to 600 ms | **53 to 62 ms** (max 100) |

  31 days without the period before: 302 to 306 ms (Item sale at the same moment: 229 ms; 156 ms in its own record on a quieter machine). Inventory's part: 33 ms for all 532 targets.
- **Without the cache the 200 ms of ADR-0021 are missed.** Summing 84 000 lines is the cost: a forced index path gave 511 against 573 ms, and summing before netting was slower, so no index alone reaches it. The cache is the smallest remedy: no migration. The first opening of a range after a server start still takes about 0.6 s, and the page shows its loading state. The other remedy, a stored summary per closed day, needs a table and a write at day close; not proposed.
- **Not proven here:** the API, permissions, HTTP time, the screens, an open day under the cache, more than one branch: the builder's tests (section 6). No migration, so no migration test.

## 9. Record (builder, 2026-12-30)

- **Built as section 1.** Inventory: `menu-cost-read-contract.ts`, `recipeCost` in `domain/food-cost.ts`. POS: `domain/menu-engineering.ts`, `menu-engineering-csv.ts`, `closed-day-cache.ts` (the dashboard's class, now shared), `persistence/menu-engineering-store.ts`; `entriesSql` / `readEntries` extended (`part_size_id`, no order counts). Frontend: `MenuEngineeringPage.tsx`, `MenuChart.tsx`; `ReportGate withCost`, `Card aside`. No migration, dependency, permission or error code (`ERROR-CODES.md` only names one more file for `FORBIDDEN`).
- **Ran and passed:** typecheck, lint, build on both sides. Backend unit 109 files (the reference-docs test failed first, passed after `ERROR-CODES.md` was regenerated). Integration, PostgreSQL 16: the 2 new files (4 + 22 tests), 6.5 with speed, 8.1 to 8.6, recipes, recipe tools, RCP-1, batch recipes, dashboard, `db:reference --check`: 22 files with the reference-docs unit test. Frontend `features/pos`, `app`, Food cost: 74 files, 1 209 tests.
- **Broken on purpose:** 22 rules in the backend and 13 in the frontend. One survived: the branch in the outer part of `readDaysBefore`; the inner part and the entries' own branch check already keep other branches out.
- **Unchanged answers:** 28 answers of Item sale and Category, 6 of Food cost (JSON and CSV), old code against new on the demo data: identical but for `server_time`.
- **AC-11,** over HTTP on demo data (31 days and the 31 before, about 450 orders a day, 46 sizes with recipes of 10 lines): first opening after a start 645 ms; then median 26 to 38 ms, slowest 55 ms; Item sale beside it 167 to 181 ms. The whole year in memory (357 days, 97 204 entries): 27 MB.
- **AC-10:** the three boards at 1440 and 390, dark, and the print were compared with the design; pictures are not in the repository.

Defaults of the builder:
- One address answers the same shape for both views; `groups[].rows` are keys into `rows`. `totals` and `apart` follow the rows shown; `addons` is always of the whole report, and is in the CSV only without a category or group. An add-on of items in two categories is one row.
- A fourth state `NOTHING_LEFT` ("Sab cancel") for M-4's quantity 0 with Rs left; it is under "Recipe nahi" in the filter. An item sold then without a known cost has "—" in "Pichli muddat"; one not sold then says so also when it has no recipe today.
- Paisa are shown where there are any (as Food cost); averages of a category in whole rupees, as the design. The note of a single item reads "muqable ke liye is category mein ek hi item hai", true also when others there have no recipe.
- The chart leaves out a name that has no free place and says how many; the point has it as a tip.

Differences from the design: "Pichla mahina" is not in "Muddat" (the list shared by all sale reports does not have it); the notes stand on all three boards, and the lines "Add-ons" and "Lagat aaj ki…" are new (M-2, M-8).

Not run or not provable: an average rate of 0 (AC-4) cannot exist, the database refuses it; an average that costs 0.00 is tested instead. The full suites are for the reviewer's run before the merge.

After the review of `b1fd9927` (PASS WITH NOTES), each with a test that fails without it:
- Khulasa: a box shows its first five items by profit and "Sab N dekhein" (the list with that group, days and order type); the print shows the same five and the count; the heading stays of the whole group.
- CSV: a row `APART` (how many listed items have no known cost, their pieces and sale), so that `TOTAL` + `APART` + `ADDON` = Item sale's total.
- Chart: the room for the upright axis follows its longest figure, so that −10,000 and beyond stay clear of the title.
- Star: a red line when an item of the group (also one below the five) is sold at a loss, with the rule that put it there. The rule is unchanged (Q-1).

After the owner's answer to Q-1 (2026-12-31, PKQ-358): a loss (below 0, unrounded) never earns; no profit and no loss is compared as before. So an item at a loss moves from Star to "Bikta hai, munafa kam", and from "Munafa hai, bikta kam" to "Dono kam" (the same rule, told to the owner). The chart's lying line does not go below 0, so that a point stands in the part of its group. The red line under Star is gone: nothing is left to warn of. The period before follows the same rule.

After the owner's answer to Q-2 (2026-12-31, PKQ-360): the only item its category compares is "Muqabla nahi" in the list, the CSV, the filter "Kahan hai" and the period before; the field `alone` is gone, the group `ALONE` says it. Khulasa names these items in one line under the category table, and the table has a fifth count when there are any; they stay in every total and share. Such a category shows a sentence in place of the chart. An item alone at a loss is "Muqabla nahi" too, its loss in red.

## 10. Sale and profit without the bill's tax (owner 2027-01-01, PKQ-298, 361)

Branch `feat/menu-engineering-without-tax`, from main `56b27e13`. Figures change: one builder, two separate reviewers (QA, Security). POS's own data only; no migration, permission or dependency. His words: "tax sirf tab nikale jab tax lagu ho. Yani jis bill par tax laga hai us bill ka apna laga hua tax sale aur munafe se nikal jaye; jis bill par tax nahi laga us mein kuch na badle. Tax band ho to report bilkul aaj jaisi rahe." His example and the rules below were shown to him and confirmed 17:12.

- **T-1** Only a tax **included in the price** (`tax_mode = 'INCLUSIVE'`) is taken out; line prices never hold a tax added on top.
- **T-2** Which tax, per order, as at its day's close (else now): of its bill when paid by then (`tax_amount`, both rates together); else of the slip it is out or Due with by then (as 8.1 D-4: a closed day never changes, also when the order is later paid at the other rate); else none.
- **T-3** The items' part of that tax: `T x (S - D) / (S - D + C)`, rounded to the paisa; S = the order's net line values of I-1, D = its discounts, C = its delivery charge as in the bill or slip. What falls on the delivery charge is not taken from items. 0 when the base is 0. It is the tax really charged: a discounted bill loses its smaller tax from the undiscounted line value (1,000, discount 200, 15 %: 1,000 - 104.35 = 895.65).
- **T-4** It is spread over the order's entries (items, deals with their parts, add-ons) by their Rs, in whole paisa that add up exactly to T-3; deterministic.
- **T-5** Everything in the report follows: sale, price, cost %, profit, shares, groups, chart, rows apart, add-ons, the period before. Quantities and costs do not change.
- **T-6** Item sale stays as it is, with the tax. Answer: new `item_sale` and `tax`, of the whole report (range and order type; category and group do not move them). `item_sale` = Item sale's total to the paisa = the sale of all rows, rows apart and add-ons + `tax`. Only when `tax` is not 0 the page (all views), the print and the CSV say: "Item sale Rs 2,000.00 − bill ka tax Rs 204.50 = Rs 1,795.50 (poori report)".
- **T-7** Without such a tax in the days read, page, print and CSV are exactly as before.

**Acceptance.** AC-T1 The example: item 1,000, recipe cost 400, one bill cash 15 %, one card 8 %, included: sale 869.57 + 925.93 = 1,795.50, tax 204.50, cost 800, profit 995.50, 497.75 a piece. AC-T2 The discounted bill above: 895.65. AC-T3 Tax off, and tax added on top: answer identical to main but for the two keys, CSV byte-identical. AC-T4 Part cash part card; delivery charge; several items, deal and add-ons; discount on a line and on the bill; 100 % discount; cancellation before payment; refund after payment; tax switched on in the middle of a range, rate changed between bills. AC-T5 A day closed with an order at the rider: same answer after he pays by card the next day, and after it is put on Due; with a cold and a warm cache. AC-T6 `item_sale` equals Item sale for random data, every order type; per order the spread adds up. AC-T7 Speed: 31 days not noticeably slower (measure against main).

**Build record (2027-01-01, builder).**
- **Built:** `TAX_OF_ENTRIES` in `item-sales-store.ts` (T-1 to T-4, optional `withTax` of `readEntries`, worked out before the filters); `SoldEntry` and the closed-day memory keep sale and tax; `item_sale`, `tax`; one line above the three views and in the print, the first `NOTE` in the CSV. No migration, dependency or permission.
- **T-2, the slip after the close:** `pos_order_slip` keeps the hand-over's own tax when it is received, written off or cancelled. Put in Due, the row in Due holds a new tax amount, equal to the slip's: the tax setting and the order cannot change while it is out. An order is taken out of Due only while its day is open. Tested cold and warm (AC-T5).
- **T-4:** the rounded tax up to an entry less that up to the one before, by line id, the line itself before its add-ons.
- **Tests:** new `mahir-8.7-menu-tax-postgres.test.ts` (7), AC-T1 to AC-T6; the old 8.7 files have the two keys added and no expected value changed. Seven rules broken on purpose, each now fails a test.
- **Other callers:** the texts and values of 45 calls of `readEntries` without tax, main against branch: byte-identical. AC-T3 on the demo data, no tax and tax on top: JSON (but for the two keys) and CSV identical to main for 31 days, one day and ten days of Delivery.
- **AC-T7** (demo copy, 450 orders a day, 31 days and the 31 before, in the process, median): in memory 20 to 23 ms, main 18 to 20; the open last day 17 to 20 ms, main 15 to 16. First opening after a start, nothing in memory: main 511 to 563 ms; branch 719 ms without tax, 757 on top, 1 007 with every bill's tax included.
- **Not run:** the full integration and frontend suites (reviewer, before the merge); HTTP time; AC-T6 has no Market Delivery order with a tax.
- **Reviews (2027-01-01):** QA and Security each PASS WITH NOTES on `8ec5d8d2`. Added after them: the test of a Due slip with the tax on top, and the two notes at M-4 and AC-1. Known: the line names the tax on the items only, not that on a delivery charge (T-3), so it can be less than the bills' whole tax; the period before follows the rule also where the shown period has no tax and so no line.
