# CRM-5: CRM reports

Module: POS (customers), Phase 13. Branch `feat/crm-5-reports`, stacked on CRM-4 (`66f924ba`). OWNER = PKQ-346, PKQ-368 in [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md); DEFAULT = the builder's, the owner may change it. Designs: `docs/design/crm/Crm5*.dc.html`. Display only: **no migration, no new permission, no write**; one combined QA + Security reviewer (Lean slice rule 1).

Also on this branch, on the owner's word (bug list 8): the CSV of customers, complaints and reviews gives the restaurant's time.

## 1. What is built, what is not touched

One screen `/pos/crm-reports` ("CRM reports", menu Customers) with five reports, a range of days and a CSV each. Not touched: Counter, kitchen, calls, lists, the present reports. The rules of spend, "cancelled whole" and the levels stay in `customer-figures-sql.ts` and are reused.

## 2. Rules

| # | Rule | |
|---|---|---|
| R-1 | Owner and Manager only: `crm.followup.manage`, which nobody else can hold. Rs also `customer.credit.manage`; the complaints part also `complaint.view`, the reviews part `review.view`: without it the part is absent. The CSV also `customer.export` (Owner; a Manager only when the Owner gives it). | OWNER PKQ-346 |
| R-2 | `from`, `to`: calendar days in Asia/Karachi, both required, at most 366 days. First opening: from the 1st of the month five months ago to today, the same for all five. | DEFAULT |
| R-3 | An order cancelled whole never counts, as known now. Orders without a customer (all dine-in until CRM-6) are not in these reports. | as CRM-1 |
| R-4 | Report 1 counts whole months: every month that the range touches. **New** = first order ever in that month; **returned** = ordered in that month and first ordered in an earlier one; **total** = both. **Lost** = in that month N days (`crm_lost_days`, 24 hours each) had passed since an order of his without a new one. He stays counted there when he returns later. Switched-off customers count: it is history. | OWNER PKQ-368 (1) |
| R-5 | The number of a month opens its customers, newest last order first, with "Call banayein" where a call may be made (active, no open call, no "do not contact"). | OWNER PKQ-368 (4) |
| R-6 | Report 2: the highest 100 by spend or by orders, of the orders written in the range, all or one order type. Orders, spend and average as on the customer's page (CRM-1 R-4). By spend only who spent above 0. | OWNER PKQ-368 (5) |
| R-7 | Report 3: every answer written in the range, all kinds or one; by answer and by who wrote it. "Baat hui" = every answer but "no answer" and "wrong number". | OWNER PKQ-346 |
| R-8 | "Order in 7 days" = answers after which the customer ordered within 7 x 24 hours and before his next answer (of any kind, also after the range). So one order never counts for two answers. | OWNER PKQ-368 (2) |
| R-9 | Report 4: complaints that came in the range, not the cancelled ones, by category: came, solved (RESOLVED or CLOSED now), open, average time from coming to the step that solved it (after a reopening: the last one). Reviews: the average of the given stars with one decimal, and how many. Who complained twice or more: at most 50. | OWNER PKQ-346 |
| R-10 | Report 5: how many were on the lists New, Regular, Not seen, Lost at the end of each Sunday in the range that is over, by the rules of CRM-2 with today's limits and today's active customers; and the change from the Sunday before. Top buyers, credit and complaints are not in it. | OWNER PKQ-368 (3), DEFAULT (which lists) |
| R-11 | Read only, one snapshot per report. Each CSV writes one log line: person, report, days, rows; no name or number. | as 9.4 |

## 3. API

All `GET`, 403 first, then 400. `BASE` = `/api/pos/crm-reports`.

| Route | Query | Answer |
|---|---|---|
| `BASE/returning` | `from`, `to` | `{ lost_days, months: [{ month: "2026-12", new, returned, total, lost, running }] }`, oldest first |
| `BASE/returning/customers` | `month`, `group` = NEW, RETURNED, LOST; `limit`, `cursor` | page of `{ id, name, phone, active, blacklisted, level, order_count, last_order_at, follow_up: { open, no_contact } }` |
| `BASE/top` | `from`, `to`, `order_type?`, `sort` = spend (default), orders | `{ rows: [{ id, name, phone, active, blacklisted, level, order_count, spend?, average?, last_order_at }] }`; `sort=spend` without the right to Rs: 403 |
| `BASE/calls` | `from`, `to`, `kind?` | `{ answers: [{ answer, count, ordered }], people: [{ id, name, count, talked, no_answer, ordered }], total }` |
| `BASE/feedback` | `from`, `to` | `{ complaints: { categories: [{ category, count, solved, open, minutes }], total, repeated: [{ id, name, phone, count, last_at }] } or null, reviews: { food, delivery, staff: { average, count } } or null }` |
| `BASE/lists` | `from`, `to` | `{ limits, weeks: [{ day, new, regular, not_seen, lost, change: { … } }] }`, newest first |
| the five + `.csv` | the same | a file; times in the restaurant's time |

## 4. Files

Backend: `domain/crm-reports.ts`, `domain/crm-reports-csv.ts`, `persistence/crm-reports-sql.ts`, `application/crm-report-service.ts`, `api/register-pos-crm-reports.ts`; `customer-figures-sql.ts` (two helpers exported), `app.ts`, `server.ts`. Frontend: `pay/CrmReportsPage.tsx`, `pay/crm-report-parts.tsx`, api, types, routes, menu, breadcrumbs.

## 5. Acceptance

AC-1 each figure of a hand-counted example, at the edges of month, day (Karachi) and 60 / 7 days; AC-2 the number of a month equals its customers over all pages; AC-3 the last Sunday's counts equal the lists' own rule at that moment; AC-4 rights and branches (R-1); AC-5 the CSV equals the report and its times are Karachi; AC-6 screens as the designs at 1360 and 390 px; AC-7 the tests of CRM-1 to CRM-4, 9.1, 9.4, permissions and navigation stay green.

## 6. Review record

Independent combined QA + Security review (same provider as the builder) of `0220de5f`, 2026-12-31: **FAIL**, one MAJOR: a date could not be typed by keyboard in "Se" / "Tak". Everything else passed: typecheck, lint, builds, backend unit 1856, chosen integration 9 files / 125, frontend (POS, app, permissions, lib) 94 files / 1434; the figures of all five reports equal the reviewer's own calculation over random data with edges of one millisecond, in five time zone settings; rights, leaks and input; 60,000 orders in under 0.6 s. Fixed after it: the MAJOR, the columns of an empty top CSV, the number over a month's customers, the phone order of the columns, and four tests that broken code would have passed. The fixes are re-checked before the push.

Left as is: the filters stand below the tabs and the tabs look raised (the look of all tabs since UI Counter 2); "Rozana wale" as on the lists screen; after a call the month's list starts at its first 50 again; a forged cursor with an impossible time zone answers 500 without a leak (shared `timestampText`, on main). **Not run: the full backend and frontend suites (the Master, at the merge).**
