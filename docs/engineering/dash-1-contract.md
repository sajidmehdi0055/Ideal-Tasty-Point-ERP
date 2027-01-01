# DASH-1: owner dashboard, build contract

Modules: a new composer `dashboard`, reading through one read contract each of POS and Inventory. Screen list: [dash-1-owner-dashboard.md](../requirements/mahir-parity/dash-1-owner-dashboard.md). Design (approved, build as drawn): `docs/design/dash-1/`; its figures are samples. Decisions: PKQ-81, 82, 179, 280 to 284. Branch `feat/dash-1-owner-dashboard`. One builder, backend and frontend.

## 1. Built

- Page `/dashboard`, computer and phone, three states of the design (normal, quiet morning, Accountant: date line, supplier chip and supplier card only).
- "Dashboard" first in the side menu, above all sections, so login and `/` land on it for anyone who may see it.
- `GET /api/dashboard` and `GET /api/dashboard/trend`; two permissions; one seed migration.
- Chart in plain HTML / CSS. No new dependency.

## 2. Not touched

Every write; shifts, bills, orders, stock, supplier ledger; figures, answers and prints of the Day report, Z-report, Registers and Pack; `REPORT_SQL` text; existing permissions of anyone; live data types and their writers; tables, columns, indexes, grants; governance files; CURRENT-HANDOFF. Not in this slice: date filter, food cost, profit, waiter / category summaries, targets, widgets. If anything here seems to need a change, stop and report.

## 3. Rules and drawing against data

- **Today** = all business days whose `business_date` is that of the OPEN day (Mahir 8.1 D-1). No OPEN day = quiet state: today's calendar date (Asia/Karachi), Rs 0, no chart, "Pichla din".
- **Sale, orders, average bill** = Z-report `total` (`sales_total`, `orders`, `average`): net of discounts and cancellations, refunds not taken off, unpaid orders not in it.
- **Comparison** (PKQ-282): business days dated `today − 7`, as at `LEAST(closed_at, now − 7 days)`. Change % is `change()` of `domain/sales-report.ts`; no such day or zero: "—".
- **Hourly bars:** an order belongs to the clock hour (Asia/Karachi) in which it first entered the sale: the earlier of bill paid and rider hand-over. Bars of a day add up to its total. Hours run in order of time across midnight.
- **Week** starts Monday (as drawn). **Month** = 1st to today against the same dates of the month before. A date without a business day, or missing in the other month: no bar, never 0. Today's partner day is cut at the same time; earlier days are full. `previous_total` = sum of the previous bars.

| Drawn | What the screen shows (differences from the drawing) |
|---|---|
| "Paisa kis tarah aaya" | The Z-report's payment rows (8.1 D-4), grouped by `method_kind`: Cash, Card, Bank / JazzCash (ONLINE + BANK), Udhaar (CREDIT), Rider ke paas (WITH_RIDER). WRITTEN_OFF, CANCELLED_LATER, EARLIER_ORDERS are added as rows only when not zero. Kul = sale. |
| "9 orders ka bill baqi" | Z-report `not_paid` (count, amount: items less cancellations). Hidden when 0. |
| Discount / Cancel / Refund | Amounts: Z-report `total.discounts`, `total.cancelled`, `refunds`. "dafa" = rows of the day report: ACTIVE discounts, cancellations with no `refund_id`, refunds. Links open the Day report. |
| Top 10 | Day report items (`R4_items`, item + size, its order), DEAL_PART rows left out, net quantity > 0. As in the day report it includes items of unpaid orders, so its Rs need not reconcile with the sale; items inside a deal are not counted singly. |
| Abhi chal rahe orders | Open day: `kitchen_status` IN_KITCHEN, READY (the `<> 'DONE'` rule of the day-close blockers); "Rider ke saath" = orders with a hand-over in status OUT, any day (includes delivered, money not yet received). |
| Galle mein cash | Open shifts only. Shuru = opening; Cash aaya = the `CASH_IN_PARTS` without opening; Cash gaya = `CASH_OUT_PARTS`; Hona chahiye = expected. Bikri = the shift's `sales_total` (bills of that shift), so Kul is **not** the day's sale. Footnote: collections included; shifts closed today and their summed difference, or "Aaj abhi koi shift band nahi hui". |
| Riders bahar | Riders with orders out or change out. Lana hai = `outstanding` (orders + change), so it may exceed "Rider ke paas" (today's order money only). Late = `next_due_at` passed (existing rule); "N min late" else "N min se bahar", counted on the screen from server time. |
| Rider late chip | Number of late riders (not orders). Computed on the screen from the same rows. |
| Riders se lena hai | All riders: sum of `outstanding` + `debt`; split "Bahar" / "pehle ka". |
| Customers se lena hai | Day report `R4_credit` outstanding as at now; "Aaj diya / wapas mila" = CHARGE / COLLECTION of `R4_credit_today` (not shown as zero on a quiet morning: "Aaj abhi koi udhaar nahi diya"). |
| Minus stock | Number of rows of the Minus stock list (item × location), as drawn count. |
| Kam stock | Active items with a minimum (`alert_qty`) whose store stock is below it (`item_stock_alert.below_alert`, Mahir 4.1). The chip opens the Reorder list, which may list more (reorder-level items). |
| Suppliers ko dena hai | `we_owe` of `SUPPLIER_TOTALS_SQL`; waiting = `paymentSummary().waiting` (payments and reversals). |
| Approval chips | One chip per type with a count above 0: the drawn five, plus Discount's siblings Cancel and Refund (PKQ-81), Blacklist, Kitchen demand, Stock count (Q-1). "N kaam ruke hain" = their sum. No chip and no alert: the "Aap ka koi kaam ruka hua nahi hai" card. |
| Pichla din | Latest CLOSED `business_date`: sale, orders, average bill; "Shifts band hone par farq" = sum of its shifts' `cash_difference` ("kam" / "zyada" / "barabar"; "—" without shifts). Link `/pos/reports/pack?date=` (the Pack page must start reading `date`). |

Phone: top 5 with "Poore 10 dekhein" (all 10 are in the answer). A link to a screen the person may not open is shown as plain text.

## 4. Sources (no figure computed a second way)

| Figure | Reuse |
|---|---|
| Sale, order types, payments, not paid, refunds, discounts, cancelled | the code of `pos/persistence/sales-report-store.ts` `zReport` (R1, `R2_methods`, `R2_refunds`, `UNPAID_SQL`), refactored to run on a given client |
| Comparison, hourly, week, month | `R1_sales`, **derived in code** from its text: only the `t` CTE (list of days and cut times), two added columns (`business_date`, sale moment) and the final GROUP BY change. A unit test fails if an anchor no longer matches, and an integration test compares the derived total with R1 |
| Counts of "dafa"; top items; credit | `R3_discounts`, `R3_cancellations`, `R3_refunds`, `R4_items`, `R4_credit`, `R4_credit_today` |
| Pichla din difference | `R2_shifts` |
| Drawers | `openShiftsOfDay` + `readFigures` (`shift-sql.ts`) |
| Riders | `listRiderRows(db, branch, 'ALL')` (`rider-sql.ts`); 'ALL' so an inactive rider's debt is counted |
| POS approvals | `countDecidable` per kind (PENDING, not one's own); PENDING rows of `pos_credit_request` with the list's filter |
| Supplier | `SUPPLIER_TOTALS_SQL`, `paymentSummary` |
| Recipe, wastage, demand, count | the WHERE of the existing PENDING list / summary (`listChanges`, wastage `pending_count`, requisition `waiting_approval`, counts `SUBMITTED`) |
| Minus stock | the `neg` CTE of `listNegativeBalances`, moved to a shared constant used by both |
| Low stock | `item_stock_alert` + `item_master` (test: equals the Reorder list rows with `alert_qty` and `store_stock < alert_qty`) |

Boundary: `dashboard/` holds routes and composition only, **no SQL**. `pos/application/dashboard-read-contract.ts` and `inventory/application/dashboard-read-contract.ts` take a client and the AuthContext; branch always from it. The composer opens one `REPEATABLE READ READ ONLY` transaction for the answer. Add one short record to MODULE-BOUNDARIES.md.

## 5. API

Errors: the usual 401 and 403 `FORBIDDEN` (neither dashboard code; `trend` also needs `pos.report.view`), 400 for another `period` or any unknown query key. `Cache-Control: no-store`. Money = decimal strings. **A part the caller may not see has no key.**

`GET /api/dashboard`

```
{ server_time, business_date, day: { opened_at } | null,
  approvals?: [{ type: DISCOUNT|CANCEL|REFUND|BLACKLIST|CREDIT|SUPPLIER_PAYMENT|RECIPE|WASTAGE|DEMAND|COUNT, count }],
  minus_stock?: count, low_stock?: count,
  sales?: { total, orders, average, previous: {total, orders, average} | null, change: {total, orders, average},
            discounts: {count, amount}, cancellations: {count, amount}, refunds: {count, amount},
            hours: [{ hour: 0..23, amount, previous }],
            by_order_type: [{ order_type, orders, amount, share }],
            payments: [{ kind, amount, share }], not_paid: {count, amount},
            top_items: [{ name, size_name, quantity, amount }],
            credit: { outstanding, given_today, received_today },
            previous_day: null | { business_date, total, orders, average, cash_difference } },
  orders_open?: { kitchen, ready, with_rider },
  drawers?: { shifts: [{ shift_id, counter_name, cashier_name, sales, opening, cash_in, cash_out, expected }],
              totals: {…same money keys}, collections, closed_today: { count, difference } },
  riders?: { out: [{ rider_id, name, out_orders, outstanding, away_since, next_due_at, returned_at }],
             total_out, total_debt, total },
  supplier?: { we_owe, waiting?: { count, amount } } }
```

`previous_day` only when `day` is null; `hours` empty then.

`GET /api/dashboard/trend?period=week|month`
`{ server_time, period, points: [{ date, previous_date, amount|null, previous|null }], total, previous_total, change }`. Asked only when the Hafta / Mahina tab is opened.

## 6. Permissions and migration

Two codes, new catalog group "Dashboard", on / off in the existing Roles and Users screens. Two are needed because the Accountant holds `pos.report.view` and the Manager holds `supplier.balance.view`, so existing codes cannot express PKQ-280 and PKQ-284.

| Code | Requires | Seeded to |
|---|---|---|
| `dashboard.view` "See the dashboard (sales, cash, riders, approvals)" | none | MANAGER |
| `dashboard.supplier.view` "See what is owed to suppliers on the dashboard" | `supplier.balance.view` | ACCOUNTANT |

Owner has both. Nobody else is seeded. Existing custom roles get neither (the Owner switches them on). Each part needs the dashboard code **and** the person's own view permission:

| Part | Needs |
|---|---|
| sales, chart, previous day, credit card | `dashboard.view` + `pos.report.view` |
| orders in progress | `dashboard.view` + `pos.order.view` |
| drawers | `dashboard.view` + `pos.shift.manage` |
| riders, rider late, riders card | `dashboard.view` + `pos.rider.view` |
| POS / credit / recipe / wastage / demand / count chips | `dashboard.view` + that item's decide code (`APPROVE_CODE`, `pos.credit.approve`, `recipe.approve`, `wastage.approve`, `requisition.approve`, `count.finalise`) |
| minus stock | `dashboard.view` + `stock.negative.view` (Kitchen scope as the list) |
| low stock | `dashboard.view` + `stock.view` + `po.view`; never for the KITCHEN role (as the Reorder list menu) |
| supplier card | `dashboard.supplier.view` + `supplier.balance.view` |
| supplier payment chip and waiting line | `dashboard.supplier.view` + `supplier.payment.view` |

**Migration: yes, seeds only.** `202612310650_identity_dashboard_permissions.sql` (final number at merge, above main's highest; 0610 is used by 9.2): the two `role_permission` rows, `ON CONFLICT DO NOTHING`. Down: refuses when a `user_permission_override` or `custom_role_permission` row of either code exists; else removes the `role_permission` rows of the two codes (4.4 Part B precedent). Prove on a disposable database: fresh, re-run no-op, upgrade from 202612310420, down / up. No grant change.

## 7. Live and speed (ADR-0021)

- **Live:** while open, the page adds topics `POS_ORDER`, `POS_RIDER`, `STOCK_POSITION`, `WASTAGE`, `REQUISITION`, `COUNT`. A data event, a data reset or a new notification fetches `/api/dashboard` again: at once, then at most once per 5 seconds (trailing fetch kept). Also on becoming visible / regaining focus. Only changed figures re-render, no spinner. **No polling**; minute labels use a local clock only. Week / month refetch only if that tab is showing.
- **Known gap, report it, do not fix:** shift open / close, cash in / out, credit collection and supplier entries have no live data type; they appear with the next event, notification or focus.
- **Plan:** fixed number of statements per request, none per order or day (drawer figures are per open shift); R1 for past days is one grouped statement over all days; full figures of **CLOSED** days are kept in server memory by day id (they are as at close and do not change; no table).
- **QA measures** on a disposable database: 90 days × 1,500 orders (5 counters, 10 riders, 3 open shifts, today full, realistic stock movements and supplier entries). p95 of 50 calls as Owner: `/api/dashboard` < 200 ms; `trend` week and month < 200 ms warm; the first (cold) call of each is reported separately. Save to screen update < 1 s. A miss is a finding with the slow statements named.
- **Main risk:** minus stock sums the whole stock ledger. If it alone breaks the target, move `minus_stock` to a second request made after first paint (`GET /api/dashboard/stock-alerts`, same permission) and record the deviation. No new index or balance table in this slice.

### 7.1 Deviation recorded 2026-12-25 (speed; approved by the Master in the build)

Sections 5, 7 and 8 above say one request and one transaction. Built instead, because one connection gave p95 343 ms:

- `minus_stock` is **not** in `GET /api/dashboard`. `GET /api/dashboard/stock-alerts` answers `{ minus_stock }` (`dashboard.view` + `stock.negative.view`, `no-store`, no query keys). The page asks it after each read of the overview is on screen; until it first answers, "nothing is waiting" is not shown. So opening the page is two requests for a holder of both permissions.
- All dashboard reads of a process (overview, stock alerts, trend) hold at most **3 pool connections together**; a further request waits its turn. An overview takes the places free at that moment and runs its independent reads on them, on one exported `REPEATABLE READ` snapshot; if an extra connection cannot be opened it reads on the one it holds. The rest of the pool (10) stays for the POS.
- The number of cancellations is counted by its own day-limited statement, equal to the rows of the day report's cancellations that are not a refund's (tested); `R3_cancellations` reads all history. Report statements are unchanged.
- No index and no migration change: the slow statements aggregate the whole ledger or the whole day, or are report statements whose text stays; an index would not remove that work. No figure, report statement or cache of today's figures changed.

Builder's measurement after the review fixes (2 CPU cores, PostgreSQL 16, built server, pool 10; 136,138 orders: 90 days and a full today of 1,496; 37,128 cancellations; 1,000,003 stock movements; 5,002 supplier payments; 10 riders, 3 open shifts; 50 warm calls, one at a time). QA measures again.

| Request | cold | median | p95 |
| --- | --- | --- | --- |
| `/api/dashboard` | 126 ms | 98 ms | 107 ms |
| `/api/dashboard/stock-alerts` | 104 ms | 101 ms | 103 ms |
| `trend?period=week` | 899 ms | 77 ms | 86 ms |
| `trend?period=month` | 1,176 ms | 79 ms | 86 ms |

Overviews arriving together wait their turn: 2 at once p95 213 ms, 5 at once 437 ms, 6 at once 482 ms (the 200 ms target is met for one at a time only).

Order save p95: alone 17 ms; with 6 dashboards refetching back to back 104 ms; every 5 s in step 64 ms; 30 ms after 6 pages refetch at once 88 ms.

## 8. Acceptance

1. Owner sees every part; Manager every part except the supplier card, supplier chip and waiting payments (absent in the JSON); Accountant only those; Cashier, Kitchen, Store Keeper, Station: no menu entry, 403.
2. A personal Block or a custom role without a part's view permission removes that part from the JSON; an Owner can grant and block both codes in the existing screens.
3. On data with discounts, delivery, tax, part and whole cancellations, deals, credit, split payment, refund, rider out / written off / paid before, unpaid orders: sale, order types, payments, not paid, refunds and discounts equal the Z-report of that date; drawers equal each shift view; riders equal the Riders page; credit equals the day report; supplier equals Supplier balances; every chip and alert equals the count on the screen it opens (low stock per section 3).
4. Order-type amounts and payment amounts each add up to the sale; hour bars add up to the sale; previous total equals the hour bars of the comparison day.
5. Comparison, hours, week, month: cases across midnight, no day a week ago, two days with one date, Monday, the 1st, 31st against a shorter month.
6. No open day: quiet screen with the previous day; open day without orders: Rs 0 and the chart message.
7. Another branch's data never appears (both endpoints).
8. Opening the page makes two requests (the overview, then `stock-alerts` for a holder of the minus-stock view; 7.1) and all dashboard reads together hold at most 3 pool connections; no timer calls the server; an order, payment or hand-over changes the figures without reload (verify that each publishes a live row; report any that does not).
9. Owner, Manager, Accountant land on Dashboard after login and on `/`; others land as before.
10. Screenshots at 1366 px and 390 px of the three states match the design (dark theme readable); differences are findings.
11. Speed per section 7.

## 9. Old tests

Full backend and frontend suites on the merge commit. Unchanged and passing: day report snapshot, `pos5-report`, Mahir 8.1, rider, shift, supplier ledger, Reorder and minus stock tests. Expected values may be updated only for: the migration list (`pos6-db`, `pos5-migration`, `uom-brand-pack` and any like them), permission catalog / seeds / role tests, and navigation / landing tests (`HomeRedirect`, POS and transfer navigation, notification landing). No other assertion is weakened.

## 10. Files the builder may touch

- New: `backend/src/dashboard/**`, the two `application/dashboard-read-contract.ts`, `pos/persistence/dashboard-store.ts`, `inventory/persistence/dashboard-store.ts`, the migration, `frontend/src/features/dashboard/**`, tests.
- Additive or extract-only: `backend/src/app.ts`; `identity/domain/permissions.ts`; `pos/persistence/sales-report-store.ts`, `report-store.ts`, `shift-sql.ts`, `rider-sql.ts`, `approval-store.ts` / `pg-pos-order-repository.ts`, `credit-request-store.ts`; `inventory/persistence/pg-stock-repository.ts`, `recipe-sql.ts`, `pg-wastage-repository.ts`, `pg-requisition-repository.ts`, `pg-stock-count-repository.ts`, `supplier-ledger.ts`.
- Frontend: `App.tsx`, `app/routes.ts`, `app/shell/{nav-items,Sidebar,HomeRedirect,breadcrumbs}`, `lib/auth-types.ts`, a new-notification hook in `features/notifications`, `features/pos/reports/DayPackPage.tsx` (`?date=`), an icon in `design-system/icons`.
- Docs: MODULE-BOUNDARIES.md (the record), README if it lists screens.

## 11. Review and question

**Not display-only** (AGENTS.md lean rule 1): it has a migration and grants a second view permission. It writes no money or stock and changes no calculation, but it refactors the money report code and decides who sees money figures, so under gate 4 "if in doubt" it takes **two reviewers** (QA and Security / Review). Architect: this file. 

**Q-1 (owner; does not block; Master DEFAULT applied under PKQ-103, 2026-12-25):** "Dashboard ki manzooriyon mein Kitchen demand, Stock count aur Blacklist ki request bhi dikhein? Tasveer mein ye nahi thin." Safe default: yes, each only while one is waiting, so that "koi kaam ruka hua nahi" is never false.
