# CRM-2 — Customer lists, allergy and preference: build contract

Module: POS (customers). Branch `feat/crm-2-lists`, on CRM-1 (main 2350fe05). Sources: PKQ-341, 342, 343, 347, 349, 365 (OWNER-QUESTIONS), [CRM-1](crm-1-customer-page-contract.md), [9.4](mahir-9.4-groups-levels-contract.md) (L-2, section 6), ADR-0026. Design: [Lists](../design/crm/Lists.dc.html), [Settings](../design/crm/Settings.dc.html), left card of [Main](../design/crm/Main.dc.html) (owner OK 2026-12-30, PKQ-348).

**OWNER** = decided by the owner. **DEFAULT** = this chat's choice, the owner may change it.

**Review:** one combined QA + Security reviewer is enough: no payment, bill, credit entry, stock or permission changes, and the lists only read. Condition: in `updateCustomer` / `insertCustomer`, whose one statement also writes `credit_allowed` and `credit_limit`, the diff only adds the two texts. If it changes more there, two reviewers.

## 1. Built / not touched

Built: allergy and preference on the customer record; the screen "Customer lists" with seven lists; the screen with their limits.

Not touched: the Counter (quick add, cart, its answers), the kitchen, orders, bills, payments, credit, levels, groups, the present filters of `/pos/customers`. No new permission.

In the design but later, not shown now (no dead button): "Aakhri call", ticks, "Call banayein", "Rabta na karein", call answers and follow-up rights (CRM-3); "Khaas din ki list" and its days (CRM-4). The line "Har order par Counter aur kitchen ko dikhegi" under the allergy is true only from CRM-6; until then the page shows the allergy without it.

## 2. Rules

**Allergy and preference**
- **R-1** Two optional texts of one line: allergy 1 to 100 characters, preference 1 to 200 (lengths DEFAULT). Empty = none. Control characters and line breaks: 400.
- **R-2 DEFAULT** Written by whoever edits a customer today (`customer.credit.manage`: Owner, Manager), read with `customer.view`. A Cashier reads them and cannot write them; writing at the Counter is a question for CRM-6.
- **R-3** Audited in the same CUSTOMER / CREATE and UPDATE rows as the other profile fields (`auditFields`).

**Lists.** Worked out on every read, never stored.
- **R-4 DEFAULT, days:** a day is 24 hours back from now, as in the levels (9.4) and the present "30 din se nahi aaye". CRM-1's period uses calendar days, so its 90-day spend can differ a little from R-7's.
- **R-5** An order counts when it is not cancelled whole, also unpaid (`NOT_CANCELLED_WHOLE`; the Counter's rule, L-2), from the time it was written. Dine-in orders carry no customer until CRM-6: the screen says so.
- **R-6** The lists and their start limits, **OWNER (PKQ-343)**:

| Code | Name | Who is on it | Start |
|---|---|---|---|
| `NEW` | Naye | the first order of all time is within N days | 30 |
| `REGULAR` | Rozana wale | at least M orders within N days | 4 in 30 |
| `NOT_SEEN` | N din se nahi aaye | has ordered; the last order is older than N days | 30 |
| `LOST` | N din se nahi aaye | the same with the second limit | 60 |
| `TOP` | Zyada khareedne wale | the M highest by spend within N days (R-7) | 50 in 90 |
| `CREDIT` | Udhaar wale | outstanding above 0 (last `balance_after`); no limit | — |
| `COMPLAINT` | Shikayat wale | a complaint with this `customer_id`, not CANCELLED, written within N days | 90 |

- **R-7** Spend as L-2 (`spentBills`: bill less all its refunds) of the orders **written** within N days; only customers above 0; equal spend: smaller id first. The search never changes who is among the M.
- **R-8 DEFAULT** `NOT_SEEN` holds the `LOST` customers too: the name says "30 din se nahi aaye", and that is true of them. The first card says how many ("in mein 87 woh jo 60 din se nahi aaye"). `crm_lost_days` is always above `crm_not_seen_days`. A customer may be on several lists; the counts are never added up.
- **R-9 DEFAULT** A switched-off customer is only on `CREDIT` (he still owes). A blacklisted one stays on the lists with his mark.
- **R-10 DEFAULT, who sees what:** the lists need `customer.view`; `COMPLAINT` also `complaint.view` (as CRM-1 R-2). `TOP` is shown to a Cashier too, but the server gives him no Rs and no order by spend: he sees who is among the 50, not who is first. The Rs and that order need `customer.credit.manage` (OWNER PKQ-342).
- **R-11** The filters of `/pos/customers` stay as they are and mean something else where the names are close: "Naye is mahine" = record created this calendar month, `NEW` = first order; "Udhaar wale" there = credit allowed, `CREDIT` = owes now; "30 din se nahi aaye" is fixed at 30 and includes switched-off customers, `NOT_SEEN` follows the limit.

## 3. Database

`202612310740_pos_customer_lists.sql` (additive) with its grants in `runtime-grants.sql`:

- `pos_customer.allergy`, `.preference`: nullable, checks of R-1.
- `pos_setting.crm_new_days`, `crm_regular_days`, `crm_regular_orders`, `crm_not_seen_days`, `crm_lost_days`, `crm_top_days`, `crm_top_count`, `crm_complaint_days`: NOT NULL with the start values; days 1 to 365 (`crm_not_seen_days` to 364, `crm_lost_days` from 2), orders 1 to 999, count 1 to 500; `crm_lost_days > crm_not_seen_days`.

Columns on `pos_setting`, not a table of their own: one row per branch, no-delete trigger and SETTING audit are already there. So no new audit entity, and no seed: a branch without a row uses `CUSTOMER_LIST_LIMITS_AT_START` in the service (as `SETTINGS_AT_START`); `create-owner.ts` does not change.

Down refuses while any customer has an allergy or a preference (recovery: restore a backup); the limits go back to the start values on the next Up, as in 8.5. Audit rows stay.

**Speed, no new index.** Generated data: 20,000 customers, 400,000 orders in a year, all with a customer, 390,000 bills, 4,000 refunds, PostgreSQL 16, `jit = off`. The four order lists in one pass 125 ms, top buyers 190 to 215 ms, credit 14 ms, complaints 4 ms: all counts about 0.35 s (0.48 s without parallel workers). One page of `LOST` by last order 215 ms, of `TOP` by its spend 210 ms, before the figures of the 50 rows. An index would not help the order lists: first and last order need every order of the branch. The limit of 9.4 (1 second) holds; above it, measure again.

Proven on throw-away databases: fresh run of 86 migrations; second run and `migrate:check` find nothing to do; grants applied twice; as the runtime role the limits and texts are written, wrong values and DELETE refused; Down gives exactly the schema of 202612310700; Up again the same schema as before; Down with an allergy refused and nothing changed, after clearing it works, 20,000 customers and 400,000 orders kept.

## 4. API

Branch from the AuthContext, strict queries and bodies. No new error code: wrong input 400 `VALIDATION_ERROR`, no right 403.

| Route | Needs | Answer |
|---|---|---|
| `GET /api/pos/customer-lists` | customer.view | `{ limits, counts }`: `limits` = the eight `crm_*` numbers; `counts` = a number per code, `COMPLAINT` null without complaint.view. One snapshot (`readFigures`) |
| `GET /api/pos/customers?list=CODE` | customer.view (`COMPLAINT` also complaint.view) | the present list with one more filter; works with search, group, level, who, paging |
| `GET /api/pos/customers.csv?list=CODE` | customer.export (`COMPLAINT` also complaint.view) | the present file with the same filter; `list` is in the log line |
| `GET /api/pos/customer-list-settings` | pos.setup | the eight numbers |
| `PATCH /api/pos/customer-list-settings` | pos.setup | at least one of the eight; answers all. Row locked, only changed keys written, audit SETTING / UPDATE with those keys before and after; same values: nothing written. `crm_lost_days` not above `crm_not_seen_days` **after merging with the saved values**: 400 on `crm_lost_days` |
| `POST /api/pos/customers`, `PATCH /api/pos/customers/:id` | customer.credit.manage | also take `allergy`, `preference` (null or empty clears) |

Of `GET /api/pos/customers` and the CSV:
- `sort` gains `last_order` (newest first, never ordered last) and `list_spend` (R-7, highest first): only with `list=TOP` (else 400) and customer.credit.manage (else 403). The cursor names its sort, as `spend` and `orders` do.
- With `list=TOP`, figures and customer.credit.manage a row has `figures.list_spend`; without the right the key is absent. The CSV has the column `spend_in_period` after `spend` only with `list=TOP`.
- `CustomerRow` gains `allergy` and `preference` (from `CUSTOMER_SELECT`, next to `note`; **not** `PROFILE_COLUMNS`, which the Counter reads share).

A route of its own for the limits, not `/api/pos/settings`: that answer is read by the kitchen's time limits and compared whole in four test files.

## 5. Screens

**Customer lists** `/pos/customer-lists` (`pay/CustomerListsPage.tsx`; menu Customers, after Customers, `customer.view`, hidden as Customers is). Seven cards: name, the limit in words from `limits`, count; the count of a missing right is not shown. The chosen card opens its list (first `LOST`, as the design; DEFAULT): heading with the count, search, CSV with `customer.export`; rows customer and phone, level, orders (all time), last order as date and "66 din"; "Kholein" opens the customer's page, back returns to the same list and search, as CRM-1 AC-9. One more column where the list is about it: `CREDIT` outstanding; `TOP` the period's Rs, with the right only. Sort: `last_order`; `TOP` by `list_spend` with the right. "Hadein badlein" with `pos.setup`. Below 768px the cards stack and the table scrolls in its own box.

**Limits** `/pos-setup/customer-lists` (`setup/CustomerListLimitsPage.tsx`, tab "Customer lists", `pos.setup`), in the way of `TimeLimitsPage`: the six groups of the design without "Khaas din"; below, "Udhaar wale" and "Gold / Silver" as text with a link to Groups & levels. Only changed keys are sent.

**Customer form and page.** `CustomerFormDialog` gains "Allergy" and "Pasand" (state of the dialog, **not** `ProfileDraft`, which the Counter's quick add shares). Left card of the customer page: the allergy in a red box with the word ALLERGY, "Pasand"; an empty one is not shown. The Due orders' dialog on the Counter stays as it is.

## 6. Files

Backend: `domain/pay-schemas.ts` (texts in `customerCreateSchema` and `customerPatchSchema` only, **not** `profileFields`; `list`, `sort`, cursors), `domain/pay-types.ts`, `domain/customer-lists.ts` (new: codes, limits, schema), `domain/customer-csv.ts`; `persistence/customer-figures-sql.ts` (the members and the counts: the only place of R-5 to R-9), `customer-store.ts` (`CUSTOMER_SELECT`, `auditFields`, insert, update, `listWhere`, `findCustomers`, `exportCustomers`), `customer-list-settings-store.ts` (new; row and lock as `putBillSettings`); `application/customer-service.ts`, `payment-repository.ts` and its PostgreSQL class; `api/register-pos-customer-labels.ts`; `backend/README.md`. Count and list use the **same** member SQL.

Frontend: `App.tsx`, `routes.ts` (screens and preload), `nav-items.ts`, `breadcrumbs.ts` (["Customers", "Customer lists"] and the setup name), `features/pos/api.ts`, `types.ts`, `setup/shared.tsx` (tab), `pay/CustomersPage.tsx`, `pay/CustomerPage.tsx`, the two new pages.

Tests with a list of migrations, to extend with `202612310740_pos_customer_lists`: `item-postgres`, `uom-brand-pack-postgres` (at the end), `pos5-migration-postgres`, `pos6-db-postgres` (at the front). Whole-row comparison: `mahir-9.4-groups-levels-postgres` "upgrade with users and customers…" (`person()` must also leave out `allergy` and `preference`). `docs/reference/DATABASE.md` is regenerated already; run `npm run db:reference -- --no-db` after the code.

## 7. Acceptance

- AC-1 Texts: write, change, clear, too long, line break; audit before / after; a change of a text leaves the credit fields as they were; Cashier 403 on writing, reads them; the Counter's create refuses the keys (400) and its answers do not carry them.
- AC-2 Each list at its edge (just inside, just outside N × 24 hours); cancelled whole does not count, unpaid and part cancelled do; never ordered is on no order list.
- AC-3 `LOST` is part of `NOT_SEEN`; with the limit 30 `NOT_SEEN` equals `who=NOT_SEEN_30&active=true`.
- AC-4 `TOP`: M, tie, refund, credit bill, bill of an older order, zero spend; switched-off customers take no place.
- AC-5 `CREDIT`: paid off, advance, switched off. `COMPLAINT`: cancelled, without a customer record.
- AC-6 For every code the count equals the rows over all pages and the CSV; paging without gap or double in `last_order` and `list_spend`.
- AC-7 Rights by API: Cashier gets no `list_spend`, 403 on that sort, on the CSV, on both setting routes; `COMPLAINT` without complaint.view: count null, list and CSV 403; STATION nothing.
- AC-8 Another branch: own limits, no customer, order or complaint of the other.
- AC-9 Limits: start values without a row, partial PATCH, the merged check, two PATCHes at once, audit, same values write nothing, `/api/pos/settings` unchanged.
- AC-10 The present list, its sorts, filters, cursors and CSV answer as before without `list`.
- AC-11 Screens against the design (screenshots, desktop and phone); every old menu entry stays, one more in Customers.
- AC-12 Migration: fresh, no-op, Down / Up, refusal with a text.

Old tests that must pass: integration 1.2, 1.3, 1.11, 8.5, 9.1, 9.4, crm-1, pos-payments, db-reference; unit 8.5, 9.4, reference-docs; frontend PosCustomers, PosCustomerBook, Mahir94*, Mahir111*, Mahir85*, Crm1*, nav-items (paths too), AppShell, Sidebar, HomeRedirect. The full suites once at the end.

## 8. Review record

2026-12-30, independent combined QA + Security review of 95c97c40: PASS WITH NOTES, no BLOCKER or MAJOR. Review condition met. Fixed: on a phone the chosen list's heading went under the top bar; a test now protects R-9 for the order lists.

Known, left as it is:
- `GET /api/pos/customers` is also read by the Counter's credit customer picker and blacklist window, so that JSON carries the two texts (section 4); the Counter does not show them.
- Someone given `pos.setup` without `customer.credit.manage` could work out the order by spend by changing `crm_top_count` (each change is audited). No standard role has that pair.

The reviewer comes from the same provider as the implementer. The full suites run on the head that becomes main.
