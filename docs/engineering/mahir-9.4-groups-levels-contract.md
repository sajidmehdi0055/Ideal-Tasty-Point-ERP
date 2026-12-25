# Mahir 9.4 — Customer groups, levels, customer list: build contract

Module: POS (customers). Branch `feat/mahir-9.4-groups-levels`. Sources: screen list `docs/requirements/mahir-parity/9-customers-tables-riders.md` 9.4 (arrives with 9.1); PKQ-237 (arrives with 9.2); ADR-0015, ADR-0021, ADR-0026. Design: [docs/design/mahir-9.4](../design/mahir-9.4/) Customers, Levels (its Rs and day placeholders are answered below).

**OWNER** = decided by the owner. **DEFAULT** = the Master's / Architect's choice, the owner may change it.

**Review (gate 4):** one combined QA + Security reviewer: the slice only reads bills and writes labels. If the build changes a statement that writes credit fields, or any order, bill, payment, refund, shift or ledger write, it stops and needs two.

## 1. Built / not touched

Built: customer groups; levels; the setup page for both; group, level, orders, spend and last order on the Customers page, with filters, sort and CSV; group and level on the Counter's customer panel; one migration; one permission code.

Not touched: prices, bills, payments, orders, refunds, credit, blacklist, address book, `updateCustomer` / `insertCustomer`, order create. No discount, points or wallet, no message to the customer, no job runner (none on main fits, none is needed).

Left out:
- **Setting a level by hand** (Mahir has it): the owner's rule is spend or orders; by hand would need storage, an end date and a rule who may do it. A label by hand is what the group is for.
- **Level history / report:** the level is worked out, not stored (section 3).
- **A date range for top customers:** the figures are of all time.

## 2. Groups

- **G-1 OWNER** Name only, set by hand. One group per customer, or none. No group is seeded.
- **G-2 DEFAULT** A group is switched off, never deleted. Its customers keep it, but it shows nowhere, cannot be chosen and counts as "no group" in the filter; the setup page says how many customers have it. Switched on again, the label is back.
- **G-3** Set in the customer form, and for up to 200 ticked customers in the list ("Group lagayein", also "Group hatayein"). Only an active group. Every changed customer gets one audit row (before / after); no change writes nothing.

## 3. Levels

**L-1 OWNER** Spend **or** number of orders, either is enough, within 30 days. Gold: Rs 20,000 or 15 orders. Silver: Rs 10,000 or 8 orders. He can change the limits on the screen.

**L-2 What counts (DEFAULT)**

| | Rule | Agrees with |
|---|---|---|
| Spend | bill `total` − all refunds of that bill (as known now), at the bill's `paid_at` | "Sale" of 8.1 is `sum(b.total)`: after discount, with delivery charge and tax. 8.1 shows refunds apart; here they are subtracted, else a returned order would earn a level |
| Credit bill | counts when billed, not when collected | 8.1: credit is part of the sale |
| Whose bill | `pos_order.customer_id` | Counter stats 1.2 |
| Cancelled whole | never counts | Counter stats 1.2 (`STATS_JSON`) |
| Order, for a level | a paid bill with spend above 0 | an unpaid order earns nothing yet |

A **dine-in** order cannot carry a customer (`pos_order_customer_type`), so dine-in earns nothing, also when paid on credit. Orders from before 1.2 and Mahir's own history do not count either. To be told to the owner.

**L-3 When it is earned.** At a paid bill that counts, the customer's bills of the `window_days` up to and including it are added up. Spend ≥ `min_spend` or orders ≥ `min_orders`: the level is earned at that moment. 0 = this condition is not used; at least one is above 0.

**L-4 DEFAULT, how long.** It lasts `hold_days` (30) from the **latest** bill at which it was earned, so every bill that still meets the limit extends it. Days are 24 hours from `paid_at`, no calendar cut. Time passing alone does not extend it.

**L-5** The level shown is the one with the highest rank that is held now. Gold runs out → Silver, if that is still held, else none.

**L-6** A change of limits, days or rank, switching a level off, and a refund work at once for everybody, also over past bills. The form says so before saving.

**Worked out at read time, nothing stored.** "Stays 30 days" needs no storage: the level is held now exactly when a bill of the last `hold_days` met L-3, and bills are never changed. So the bills of `window_days + hold_days` (60) answer it:

```sql
-- per active level l; paid = counting bills since now() - (window + hold): customer_id, paid_at, net
SELECT customer_id, max(paid_at) + make_interval(days => l.hold_days) AS held_until FROM (
  SELECT customer_id, paid_at, sum(net) OVER w AS spend, count(*) OVER w AS orders FROM paid
  WINDOW w AS (PARTITION BY customer_id ORDER BY paid_at
               RANGE BETWEEN make_interval(days => l.window_days) PRECEDING AND CURRENT ROW)) x
WHERE paid_at > now() - make_interval(days => l.hold_days)
  AND ((l.min_spend > 0 AND spend >= l.min_spend) OR (l.min_orders > 0 AND orders >= l.min_orders))
GROUP BY customer_id
```

**Proof and speed** (Architect, throw-away PostgreSQL 16.16 with this main's schema, generated data: 20,000 customers, 490,000 orders and bills = 3 years at 450 a day, two thirds with a customer; busy 2-core machine):
- Against a plain replay (each bill adds up its own 30 days, each hit then runs 30 days) at 13 moments over 60 days: 3,713 levels held, **0 differences**. One artificial customer with 12,000 orders was left out of this comparison.
- Levels of all customers 130 to 200 ms with the new index, 200 to 220 ms without. Levels of 50 rows 47 ms; figures of 50 rows 67 ms.
- Sort by all-time spend 460 to 490 ms on three years of data. **Over the 200 ms of ADR-0021**, accepted for this one rare choice (DEFAULT); the page opens by name. If it disturbs later, daily totals per customer are the next step, not now.
- JIT compilation cost up to 1 second. So: `SET LOCAL jit = off` in the read-only transaction of these reads, and the 60-day cut-off passed as a parameter (levels read first), not as a subquery.

## 4. Database: `202612310660_pos_customer_groups_levels.sql`

Form of tables, no-delete / no-truncate triggers and name key as `pos_waiter`. Additive; no existing row is rewritten.

- **`pos_customer_group`**: exactly like `pos_waiter` (name 1–40, `sort_order`, `active`, unique name key per branch, `pos_guard_master_update`).
- **`pos_customer`** + `group_id uuid NULL`, composite FK to the group. Index `(branch_id, group_id, lower(name), id) WHERE group_id IS NOT NULL`.
- **`pos_customer_level`**: `id, branch_id, name` (1–40), `colour` (`AMBER`, `GREY`, `BLUE`, `GREEN` = Badge tones warning, neutral, info, success; red stays for the blacklist), `rank` (1–99, higher is better), `min_spend numeric(14,2) ≥ 0`, `min_orders integer ≥ 0`, `window_days` and `hold_days` (1–365), `active`, `created_at`, `updated_at`. CHECK `min_spend > 0 OR min_orders > 0`. Unique name key per branch; unique `(branch_id, rank) WHERE active`.
- **Index** `pos_bill_paid_idx ON pos_bill (branch_id, paid_at) INCLUDE (order_id, total)`: read speed only; no column, trigger or rule of the bill changes.
- **`menu_audit`**: entities `CUSTOMER_GROUP`, `CUSTOMER_LEVEL` in both checks, widened **relative** to the present text and refusing an unknown shape, as 9.1 and 9.2 do. The group of a customer uses the present `pos_money_audit` CUSTOMER / UPDATE; its checks do not change.
- **Seed:** function `pos_seed_customer_levels(branch text)`: Gold (AMBER, rank 2, 20000, 15, 30, 30) and Silver (GREY, rank 1, 10000, 8, 30, 30), only if the branch has no level row. The migration calls it for every `branch_id` in `app_user` (as the payment methods of POS-3). A fresh install has no user yet, so `scripts/create-owner.ts` calls it after the owner is created (same migration-owner connection). No write on a read, none at day start. EXECUTE revoked from PUBLIC.

**Grants:** SELECT on both tables. Group: INSERT `(id, branch_id, name, sort_order)`, UPDATE `(name, sort_order, active)`. Level: INSERT `id, branch_id` and the setup fields; UPDATE the setup fields and `active`. `pos_customer`: UPDATE `(group_id)` added. No DELETE, no TRUNCATE.

**Down:** locks the tables; refuses if a group, a customer with a group, an audit row of the two entities, or an override / custom role with `customer.export` exists; else drops everything. Untouched seed rows (a change always leaves an audit row) do not block it. With data, recovery is by restoring a backup.

**At the merge:** `0500` (10.1), `0600` (9.1) and `0610` (9.2) reach main before this one, or whichever comes later takes a number above `0660`; `--check-order false` is never used. `erp_local` needs the owner's approval.

## 5. Who sees and does what

| | Needs | Today's starting roles |
|---|---|---|
| Group, level, orders, last order; filters; sort by orders | `customer.view` (present) | Owner, Manager, Cashier |
| **Spend** and sort by spend | `customer.credit.manage` (present) | Owner, Manager |
| Give a customer a group | `customer.credit.manage` (present) | Owner, Manager |
| Set up groups and levels | `pos.setup` (present) | Owner, Manager |
| CSV | **`customer.export` (new)**, requires `customer.credit.manage` | Owner only |

All DEFAULT. The Cashier already sees name, phone, order count and last order at the Counter; new for him are group and level (which hints at the spend), filters and sort, **not** the Rs figure. The CSV holds every phone number at once, which nobody can take out today; so it gets its own code, seeded to no role, and the Owner may tick it for a person. Without the right the server leaves `spend` out of the answer; hiding it on the screen alone is not enough.

Update together: `permissions.ts` (REQUIRES, catalog), `frontend/src/test/permissions.ts`, `permissions.test.ts`, ADR-0015 matrix, `npm run db:reference`, the migration lists in the tests (as 9.2 section 6), `backend/README.md`. 9.1, 9.2 and 10.1 edit the same lists: at the merge keep all.

## 6. API

Branch and person from the AuthContext; bodies and queries strict; another branch's id is 404, inside a body or filter 400. Pages by `sendPage`.

| Route | Needs | Notes |
|---|---|---|
| GET, POST `/api/pos/customer-groups`, PATCH `/:id` | pos.setup | new `SetupKind` `CUSTOMER_GROUP` in `SetupStore`; row + `customer_count` |
| GET, POST `/api/pos/customer-levels`, PATCH `/:id` | pos.setup | `{ name, colour, rank, min_spend, min_orders, window_days, hold_days, active }`; row + `customer_count` (holding it now); at most 10 active |
| GET `/api/pos/customer-labels` | customer.view | active `{ groups: [{ id, name }], levels: [{ id, name, colour }] }` for filters and form; no limits |
| GET `/api/pos/customers` | customer.view | present route and query, plus those below |
| GET `/api/pos/customers.csv` | customer.export | same filters and sort, no page limit |
| POST `/api/pos/customers/group` | customer.credit.manage | `{ customer_ids: 1–200, group_id: uuid \| null }` → `{ changed }`; all or nothing; rows locked in id order; form and list both use it |
| GET `/api/pos/customers/:id` | customer.view | + `figures` and `level.held_until` |
| GET lookup, POST counter (1.2) | as now | `CounterCustomer` + `group_name`, `level: { name, colour } \| null` |

- **New list query:** `figures=true`, `group` (uuid or `none`), `level` (uuid or `none`), `who` = `NOT_SEEN_30` or `NEW_THIS_MONTH`, `sort` = `name` (default), `spend`, `orders` (largest first, then id). "Udhaar wale" is the present `credit_allowed=true`.
- **Row:** always `group: { id, name } | null` (active groups only). With `figures=true` also `level: { id, name, colour } | null` and `figures: { order_count, last_order_at, spend? }`. Without it the statement stays as light as today, because the Pay dialog uses the same route.
- **`order_count`, `last_order_at`** = the Counter's stats (all not cancelled whole, also unpaid). **`spend`** = L-2 over all time. These two may differ from what a level counts (paid only, 30 days); the column title says "Khareedari (kul)".
- **`NOT_SEEN_30` DEFAULT:** has ordered before, last order older than 30 days; a customer who never ordered is not in it. **`NEW_THIS_MONTH` DEFAULT:** record created in this calendar month, Karachi. After an import from Mahir everybody is new for that month.
- **Paging:** keyset; the cursor holds the sort, a cursor of another sort is 400. By name only the rows of the page get their figures.
- **CSV:** name, phone, type, group, level, orders, spend, last order, customer since, active. No address, email, note or credit. Cells through `platform/text/csv.ts`; one server log line with person, filters and row count, without search text, names or phones.

| Status | Code |
|---|---|
| 400 | `VALIDATION_ERROR`, `CUSTOMER_GROUP_INVALID` (unknown or switched off), `CUSTOMER_LEVEL_INVALID` (filter) |
| 403 | the present code; also `sort=spend` without the right |
| 404 | `CUSTOMER_GROUP_NOT_FOUND`, `CUSTOMER_LEVEL_NOT_FOUND`, `CUSTOMER_NOT_FOUND` (also one id of the bulk) |
| 409 | `DUPLICATE_CUSTOMER_GROUP_NAME`, `DUPLICATE_CUSTOMER_LEVEL_NAME`, `DUPLICATE_CUSTOMER_LEVEL_RANK`, `CUSTOMER_LEVEL_LIMIT` |

**Backend files:** new `pos/persistence/customer-figures-sql.ts` (the only place of L-2 to L-5), `customer-label-store.ts`, `pos/domain/customer-label-schemas.ts`, `customer-csv.ts`, `pos/api/register-pos-customer-labels.ts`; extended `customer-store.ts` (list only), `customer-address-store.ts` (Counter read), `customer-service.ts`, `setup-store.ts`, `menu-audit.ts`, `pay-schemas.ts`, `pay-types.ts`, `app.ts`, `create-owner.ts`.
**Reuse:** `customerSearch`, `STATS_JSON` (export its cancelled-whole condition), `lockCustomer`'s lock, `appendMoneyAudit`, `setupWrite`, `appendMenuAudit`, `sameName`, `mapDuplicates`, `cursorParam`, `toPage`, `sendCsv`, `csvFile`, `inTransaction`, `withRetriedTransaction`, `ts`, `money`.

## 7. Screens

- **`/pos/customers`** (`CustomersPage.tsx`, extended; new parts in `pay/CustomerFilters.tsx`, `pay/CustomerGroupDialog.tsx`): search, Group, Level, Kaun as on the board; sort by tapping Orders or Khareedari; CSV button only with its right. Columns: Customer (phone below, "Band" when switched off), Group, Level, Orders, Khareedari, Aakhri order, Kholein.
- **Credit is not lost (DEFAULT, beside the board):** the present Outstanding column stays at the end; Limit, Available and Credit show when "Udhaar wale" is chosen. Drawer, ledger, collection and blacklist stay; the drawer adds group, level "Gold, 12 Jan tak" and the figures.
- **Form:** Group select. The present create / edit call first, then the group call if the group changed. If only the second fails: "Customer save ho gaya, group nahi laga", with retry. Answers of other customer calls carry no figures: the page merges them into the row and keeps level and figures.
- **`/pos-setup/customers`** (new `setup/CustomerLabelsPage.tsx`, tile and menu entry "Groups aur levels" in POS setup, `pos.setup`): two cards as on the board; edit and switch off also for existing rows; colour choice beside the board. Shart in words: "30 din mein Rs 20,000 ya 15 orders". Line below: "Group aur level sirf pehchan hain. In se koi qeemat ya bill nahi badalta."
- **Counter:** level badge and group name in the present `CustomerStatsRow` (Takeaway, Delivery and so on; never Dine-in). Display only: the cart, prices and the order request do not see them.
- **Reuse:** Badge, Table parts, SearchField, Select, Modal, LoadMore, `usePagedList`, `upsertRow`, `NameFormDialog`, `ConfirmSwitchOffDialog`, `OnOffBadge`, `PosSetupScreen`, `formatRs`, `formatDate`. Level is always text as well as colour. No new live topic.

## 8. Acceptance

- AC-1 Prices, bills, payments, orders, refunds, ledger and credit rows are the same before and after; the order request has no new field; a Gold customer's bill equals that of a customer without a level.
- AC-2 Gold and Silver exist with the owner's figures after the upgrade and after a fresh install with `create-owner`; a second run adds nothing; changed limits are never reset. No group exists.
- AC-3 Limits exact: Rs 19,999.99 / 20,000.00; 14 / 15 orders; 7 / 8; spend only, orders only, both; 0 = not used.
- AC-4 Time exact: a bill just inside and just outside 30 days; the level is there one second before `held_until` and gone after it; a later bill that meets the limit extends, one that does not does not; Gold falls to Silver.
- AC-5 Counted right: discount, delivery charge, tax, credit bill, part and full refund, whole and part cancellation, unpaid order, rider order paid later, dine-in on credit (nothing), another branch's bill (nothing).
- AC-6 A random-data test compares the statement with a plain replay in the test: no difference.
- AC-7 Changed limits show at once in list, Counter and counts, with an audit row; duplicate name or rank refused, also at the same moment.
- AC-8 Group: form, 200 at once, remove; one audit row per change; a switched-off group cannot be set and shows nowhere; a customer edit neither loses the group nor needs it active.
- AC-9 Each filter alone and together with search; month and 30-day edges in Karachi time; sorted pages have no gap and no double; `order_count` equals the Counter's.
- AC-10 Rights by API, not only screen: Cashier gets no `spend` in any answer, 403 on `sort=spend`, on group change, setup and CSV; Manager 403 on CSV until ticked; STATION nothing.
- AC-11 CSV: same rows as the list, formula cells safe, no field beyond section 6; no phone or name in the log.
- AC-12 The Pay dialog's customer list and the Counter lookup are not slower: measured on 20,000 customers; list by name with figures under 200 ms.
- AC-13 Migration on a throw-away database, **PostgreSQL 16 and 17** (17 was not used by the Architect): fresh, second run no-op, upgrade with data, grants as the runtime role, Down on empty then Up, Down with data refused.
- AC-14 Screens match the two boards on test data (screenshots), except the DEFAULTs of section 7; usable at phone width and by keyboard.

New tests: `mahir-9.4-groups-levels-postgres.test.ts`, `mahir-9.4-groups-levels.test.ts` (unit), `Mahir94GroupsLevels.test.tsx`. Time cannot be moved through the API: tests date bills as the schema owner with triggers off, never by loosening a guard. Old tests while building: permissions, reference docs, 7.1, 7.2, the migration lists, 1.2 and 1.11 (Postgres, unit), pos3, perf batches; `PosCustomers`, `PosCustomerBook`, `PosPay`, `PosCounter`, `Mahir111CustomerDelivery`, `PlacesPages`, `Sidebar`, `pos2-navigation`. Full suites once, on the merge commit.

## 9. Open questions

None that blocks. To tell the owner at handover: dine-in and Mahir's old orders do not earn a level; the Cashier sees the level but not the Rs spent; only the Owner can take out the customer list; a refund or a new limit can change a level at once.

## 10. Build notes

Backend, where the contract left room or was made stricter:
- `customer_count` of a level counts the customers **shown** with it (a Gold customer is not counted for Silver too), so it equals the list filter. Switched-off customers count in both.
- POST of a group or level takes no `active` (new = active); PATCH does. A level needs every setup field at creation.
- The cursor by name keeps its present form (name, id); those of spend and orders carry their sort.
- CSV: takes `figures` and ignores it, refuses `limit` and `cursor`; no row limit. `active` is `true` / `false`, times are UTC as in the other files. The request's own log lines are off on this route, because they carry the search text.
- Down also refuses when a built-in role's list holds `customer.export`.
- `customer.export` is grantable but not a Manager starting value: `MANAGER_NOT_STARTING_CODES` in `permissions.ts` (its own list `UNSEEDED_CODES` was joined with that of 10.1 at the merge).
- The Counter reads levels without the read-only transaction: a few customers cost far less than the JIT threshold, and it saves two round trips.
- L-2's refunds are joined as one list for the whole branch and looked up per bill for single customers (same sum, 1.5 to 3 times faster for everybody).

## 11. Review record (2026-12-25)

One independent combined QA + Security reviewer (same AI provider as the builders): **PASS WITH NOTES on f991c491; its findings fixed, re-check PASS on 48bc1cc4.** No statement that writes credit fields, orders, bills, payments, refunds, shifts or ledger changed.

- On f991c491: typecheck, lint, build of both parts; backend unit 1637/1637; 36 integration files 388/388; frontend 2272/2273 (the one also fails now and then on main, passes alone); PostgreSQL 17 files green; the level calculation against an independent replay: 0 differences. On 48bc1cc4: `features/pos` 858/858, 9.4 integration 21/21 three times. **The full integration suite was not run**; it belongs to the merge.
- Fixed after the review: at the Counter level and group sit beside the order count (they pushed Pay & Send down); two missing tests.
- Times on 20,211 customers and 489,154 bills: list by name with figures 18 ms, by orders 269 ms, by spend 709 ms (accepted slow choice, section 3), CSV 1.5 s; Counter lookup as before.
- Not checked: keyboard-only use.
- 2026-12-25: the migration was renumbered from 0620 to **202612310660** after the re-check, because 0620 (4.7), 0630 (6.5) and 0650 (DASH-1) are taken; only the number changed.
