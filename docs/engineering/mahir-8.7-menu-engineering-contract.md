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
- **M-4** Item rows with cost + rows apart + add-ons = Item sale's total, always. A row with quantity 0 but Rs left (old cancellations) is apart. Items with nothing sold are not listed.

**Cost**
- **M-5** Recipe cost of one unit = the Food cost report's: recipe in force, today's average rate, F-3 to F-8 of the [6.5 contract](mahir-6.5-food-cost-contract.md). It is taken **per order type sold**, so a delivery box costs only on the orders that had it. Cost of a row = sum over order types of net quantity x unit cost; "Lagat fi item" = that / quantity.
- **M-6** Cost of a deal = the net quantity of every part as sold, with the option chosen, x that size's unit cost.
- **M-7** Told apart: `NO_RECIPE` (no recipe in force); `NO_RATE` (an ingredient, or one inside a batch, has no rate); known, **also when 0.00** ("uses no stock", or no line for this order type). A cost is known only when every order type, and every part, that was sold has one; never a part sum. A deal with one such part is apart. "Recipe nahi" on the screen covers both; NO_RATE reads "Rate nahi" in the list.
- **M-8** It is today's cost, not that of the day of sale (PKQ-185); the page says so, for both periods.

**Group**, inside the category of today (I-2; its note is on the page, print and CSV). N, Q, P = number, quantity and profit of the category's rows with a known cost and quantity above 0:
- **M-9** Sells: `10 x q x N >= 7 x Q`. Earns: `p x Q >= P x q`. Whole numbers and paisa in `bigint`, no division, no floating point; equal counts as yes. STAR both; SELLS; EARNS; NEITHER. Rows apart are in neither average (requirement: "apart from the groups and the averages").
- **M-10** The groups follow days and order type. Category and group choose what is **shown** and never move an average or a share. "% munafa" = of the whole report's profit; "—" when that is 0 or less.
- **M-11** Chart lines: quantity = the smallest whole number that sells, `ceil(7Q / 10N)`; profit = P / Q in Rs. Both come from the server. Price, cost and profit each are rounded each by itself (2 decimals, half away from zero), so they can differ by 0.01; the group uses the unrounded figures.
- **M-12** A loss shows with a minus, in red. The rule is not bent for it, nor for a category with one item (always STAR): a note "is category mein ek hi item hai". DEFAULT, Q-1, Q-2.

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
- Answer: head as 8.3's; `previous: { from, to, days, wanted } | null`; `totals { items, no_recipe, no_rate, sale, cost, cost_pct, profit, profit_pct }`; `groups[]` (items, profit, share; its rows); `categories[]` (figures, counts per group, `sells_from`, `earns_from`); `rows[]` (key, kind, names, quantity, price, cost, cost_pct, profit each, sale, profit, share, group or null, state, `previous_group`, `alone`); `apart { items, sale }`; `addons { sale, cost, profit, without_cost }`; `server_time`. Money and % as text.

## 5. Not touched

Figures and answers of 8.1 to 8.6, Item sale and Food cost (but 1.3); recipes, rates, stock; orders and menu; permission catalog; dependencies; database.

## 6. Acceptance

- AC-1 M-4 equals Item sale for one day, 31 days, each order type, an open day; every row's quantity and Rs equal Item sale's row.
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
| Q-1 | An item sold at a loss can still be "Star" when its category earns even less. May a loss count as "achha munafa"? | No: a loss never counts as good profit | The approved rule, loss in red |
| Q-2 | A category with one item: that item is always "Star". Leave it, or "Muqabla nahi"? | "Muqabla nahi" | Star, with the note |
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
