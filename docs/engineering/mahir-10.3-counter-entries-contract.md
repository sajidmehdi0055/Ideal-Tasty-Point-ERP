# Mahir parity slice 10.3: entries from the counter

Status: **BUILT and reviewed on the branch (section 15); not on main.** Module: Accounts (read functions owned by POS). Branch `feat/mahir-10.3-counter-entries`, on top of 10.2. Owner answers: PKQ-192, 253, 254 ([OWNER-QUESTIONS](OWNER-QUESTIONS.md)). Builds on [10.1](mahir-10.1-ledger-core-contract.md) and [10.2](mahir-10.2-opening-balances-contract.md); where this text differs from 10.1 sections 5, 6.1 and 8, this text holds. **Money: two separate reviewers.**

## 1. What is built, what is not
**Built:** one automatic entry per closed business day, the worker, links (expense head, payment method), "to sort", checks S-1 to S-5, S-7, S-8.
**Not built:** suppliers, stock, S-6, proposing pairs to sort (10.4); cash and bank book (10.5). No POS table, rule or screen changes. No new permission code or dependency. The code of the three new screens (section 9) was approved by the owner on 2026-12-30 (PKQ-260).

## 2. How a day is posted
1. **The database posts, the application only asks.** `acc_post_counter_day(branch, day)` reads the day, applies the rules and writes the entry in the caller's transaction. It is `SECURITY DEFINER`, because the runtime role has no right on the source columns, on `rule` or on `acc_source_skip`. So nobody can write, extend or skip an automatic entry by hand, and no figure is ever passed in. A change of a rule is a migration with a new `rule_version`.
2. **Answer:** `POSTED`, `NOTHING_TO_POST` (a day without any figure: a skip row by the software), `ALREADY_POSTED`, `DAY_OPEN`, `DAY_NOT_FOUND` (also a day before the start day), `NO_OPENING`, `NOT_SETTLED`, `BUSY`, `READ_ONLY_COPY`. Raised: `NO_YEAR`, `MONTH_LOCKED`, `YEAR_CLOSED`.
3. **Settled:** a cancellation takes no lock on the business day, so one stamped before the close can still be uncommitted. The function posts only when every older write transaction has ended (`acc_writers_settled`, 10.2), else `NOT_SETTLED`. After that the day's figures are final.
4. **Once:** the unique source key (`POS_DAY`, day id, `CLOSE`). **Complete:** `acc_pending_days(branch)` compares the closed days with entries and skips, live, with the reason (`DAY_OPEN`, `NO_YEAR`, `YEAR_CLOSED`, `MONTH_LOCKED`, `WAITING`). Nothing is stored about a failed try, so nothing can be stale.
5. **One snapshot:** `pos_accounts_day_read` is one statement. It answers what happened, not accounts; Accounts gives the account (`acc_counter_day_lines`).

### Worker
- In the API process: at start, then 60 seconds after each run ends, and "Run now". For each branch with a live opening entry: pending days with reason `WAITING`, oldest first, **one transaction per day**. `NOT_SETTLED`: try the day again for up to 3 seconds, then leave it for the next run. `BUSY`: another process is posting this branch; stop this branch. Any other error: roll back, log day id and error code, go on with the next day; the next run tries again.
- **Several processes:** `acc_posting:<branch>` is tried, never waited for; the source key is the last line. **Lock order:** `acc_posting`, `acc_opening`, riders, customers, month row, counter row.
- **POS and day close are never touched:** they do not know the worker, and a fault here leaves only a pending day. The only POS rows it locks are the riders and customers named in the day's lines: `KEY SHARE` (the foreign keys need it), riders first, each by id, as POS does (pos-5-contract 2.4), until the commit (under 0.1 s for 400 bills). Cash sales and the day close go on; a POS step that takes such a row `FOR UPDATE` (a credit sale or an order of that customer, a hand-over or receipt of that rider) waits that long. POS repeats a transaction that meets a deadlock (`40P01`), the worker takes the day in its next run.
- **Two servers (one writer, the restaurant server):** setting `ACCOUNTS_WORKER=on|off` (default `on`), `off` on every copy; "Run now" is then refused too. A standby copy of PostgreSQL answers `READ_ONLY_COPY` by itself.

### Which days, which date
- Nothing before a live opening entry; a business day dated before the start day never.
- **`entry_date` is always the business date. Correction of 10.1, 5.4:** a counter day is never moved to today, because the ledger of a day would no longer equal its report. If its month is locked it waits (`MONTH_LOCKED`) until the Owner reopens the month.
- So that this stays rare, **a month cannot be locked while one of its business days is open or not posted** (`MONTH_HAS_UNPOSTED`). Before the books begin nothing is asked.
- Correction of the opening (10.2, 5): both take `acc_opening`; once an automatic entry exists the cut-off is fixed. A skipped day fixes nothing: it holds nothing.

## 3. What happens after the close

| Event | Day that gets it |
|---|---|
| Bill | Cannot be: a closed day has no unpaid order except one out with a rider. His payment is a bill of the day he pays (C3) |
| Refund, rider write-off, rider debt payment | The open day in which it is made |
| Order out with a rider, cancelled after its day | First day that closes after it (C4) |
| Old balance typed for a customer after the cut-off | First day that closes after it (C12) |
| Discount | None: an order out with a rider keeps the amount of its slip |

A posted day never changes, and neither does its report. **`fix/closed-day-discount-as-of-close` (4aecc3ad, not merged)** changes no rule: the rules read `discount_total` of the bill and the slip, as section 1 of the report does. It corrects section 3 only (the list of discounts), which on main still moves after a later cancellation. S-1 therefore compares with section 1.

## 4. Posting rules, final (rule version 1)
Checked against the tables and `REPORT_SQL` of today. Everything as at `closed_at`. Method account: CASH = `COUNTER_CASH`, CARD = `CARD_CLEARING`, CREDIT = `CUSTOMERS` with the name, ONLINE and BANK = the linked account, else `BANK_TO_SORT`. "Goods" = `subtotal − cancelled_total`, less `tax_amount` when `tax_mode` is INCLUSIVE.

| Rule | Source, exactly | Debit | Credit |
|---|---|---|---|
| C1 Bill of today's order | `pos_bill` of the day whose order has the same `business_day_id`; its `pos_payment.amount` | Method accounts; `DISCOUNT` `discount_total` | `SALES` goods; `DELIVERY_INCOME` `delivery_charge`; `SALES_TAX` `tax_amount` |
| C2 Today's order out with a rider, no bill at the close | `pos_rider_handover` of the day's orders, not `paid_before`, no whole cancellation by the close (so OUT or WRITTEN_OFF) | `RIDER_CASH` (rider) `amount_due`; `DISCOUNT` | As C1 |
| C3 Rider pays an order of an earlier day | `pos_bill` of the day whose order has another day | Method accounts | `RIDER_CASH` (rider) `total` |
| C4 Order of an earlier day cancelled while out | `pos_cancellation` scope ORDER, no refund, `created_at` after the last close and up to this one; its slip by `cancellation_id` | Mirror of C2 | Mirror of C2 |
| C5 Change to a rider, and back | `pos_cash_entry` RIDER_CHANGE, RIDER_CHANGE_BACK; rider of the slip | `RIDER_CASH`; `COUNTER_CASH` | `COUNTER_CASH`; `RIDER_CASH` |
| C6 Rider write-off | `pos_rider_writeoff` of the day, `orders_total + change_total` | `RIDER_DEBT` | `RIDER_CASH` |
| C7 Rider pays his debt | `pos_rider_debt_payment` of the day's shifts | `COUNTER_CASH` | `RIDER_DEBT` |
| C8 Expense, correction | CASH_OUT with `expense_head_id`; CASH_IN with `corrects_entry_id` | Linked account; `COUNTER_CASH` | `COUNTER_CASH`; linked account |
| C9 Handover (PKQ-253) | CASH_OUT with `handover_to` | `OFFICE_CASH`, one line each, receiver in the remark | `COUNTER_CASH` |
| C10 Plain Cash out, Cash in | CASH_OUT / CASH_IN with none of these | `CASH_TO_SORT` one line each with its reason; `COUNTER_CASH` | `COUNTER_CASH`; `CASH_TO_SORT` one line each |
| C11 Credit collection | `pos_credit_collection` of the day's shifts | Method accounts | `CUSTOMERS` (name) |
| C12 Old balance of a customer | `pos_customer_ledger` OPENING, `created_at` after the last close and up to this one, **and after the cut-off** | `CUSTOMERS` (name) | `OWNER_CAPITAL` |
| C13 Refund | `pos_refund` of the day; `pos_refund_part` by `payout_kind` | `REFUND` `amount − tax_amount`; `SALES_TAX` | CASH = `COUNTER_CASH`, CREDIT = `CUSTOMERS`, else the original payment's method |
| C14 Float gap (PKQ-254) | `opening_float` − `counted_cash` of the previous shift at that counter, **of any day; no such shift: the whole float** | > 0 `COUNTER_CASH` | > 0 `CASH_TO_SORT`; < 0 reversed |
| C15 Shift difference | `pos_shift.cash_difference` | Short: `CASH_DIFFERENCE` | Short: `COUNTER_CASH`; over: reversed |

- **Changed against 10.1:** the texts in bold; C2 leaves out an order cancelled the same day; C4 and C12 have a window instead of a day; C13 knows BANK (1.9); C8 for a head without a link: one line each on `CASH_TO_SORT`, and an expense corrected in full is left out on both sides, as nothing is left to sort.
- **C14** stays as the visible list: with PKQ-254 it is normally 0. A gap means that cash was moved without being written.
- **Tax inside the price** is taken from the goods, also the part on the delivery charge: the bill stores one tax amount.
- **Lines:** per rule, account and name; per method or expense head where one is named. Up to 5,000 lines (10.1 had 200: a day with many credit customers needs more).

## 5. Links (`acc_link`)
- Expense head → an active account written by hand: expense or food cost group, an ordinary asset (staff advance), or "Owner ne ghar ke liye nikala". Never a money account. ONLINE or BANK method → an active account marked BANK or WALLET. CASH, CARD and CREDIT cannot be linked.
- No defaults: the names are the Owner's own. Written with `accounts.chart.manage`, audited (`LINK_CREATE`, `LINK_UPDATE`); `account_id` NULL takes a link off.
- **Without a link, or when its account was switched off or lost its mark:** "to sort", never a stop. The first run after the opening posts all days since the start, so the links page and the opening block say: set the links first.
- **A change counts for days posted after it.** Posted days stay; what lies in "to sort" is sorted there. The page says so before saving.

## 6. To sort (kind `SORT`)
- **Listed** (view `acc_to_sort_line`): every line on the two suspense accounts of an entry that counts, automatic or hand-written, with sorted, waiting and left amount.
- **A sorting entry:** the first lines clear one or more listed lines (`settles_line_id`: same account, other side, part amounts allowed); the other lines go to accounts written by hand, or to `CASH_DIFFERENCE` for cash that is really gone. Two listed lines of opposite sides may clear each other with no other account. Not dated before the line it clears; the form proposes the line's own day while its month is open, else today.
- **Never twice:** the guard takes `acc_sort:<branch>` and refuses more than is left; **waiting entries count as taken**. A rejected or reversed one gives the amount back.
- **Approval** as every hand entry (PKQ-192). A wrong sorting is reversed as usual. An entry with a sorted line cannot be reversed first (`LINE_IS_SORTED`).
- Correction of 10.1 section 3: a reversal does not carry `settles_line_id`; the state of the sorting entry decides.

## 7. Checks (`GET /checks?month=`, recomputed live)
The POS side comes from the day report's own statements (R1, R2 of `REPORT_SQL`, all days in one read-only snapshot) through a POS application read contract, and for balances from `pos_accounts_opening_read(branch, day + 1, cut-off)` of 10.2. **Never from `pos_accounts_day_read`**: the check must not repeat the code it checks. Only posted days are compared.

| # | Ledger | Must equal |
|---|---|---|
| S-1 | Rules C1, C2 of the day: sales + delivery + tax − discount | `R1_sales.sales_total`. C4 of the day is shown beside it: that order is in no day report |
| S-2 | `COUNTER_CASH`, end of the day | Last count of every counter |
| S-3 | Rules C1, C3, C11, C13 on the method accounts, by kind (CASH, CARD, ONLINE + BANK, CREDIT) | `R2_methods + R2_collections − R2_refunds` by `payout_kind` |
| S-4 | `RIDER_CASH`, `RIDER_DEBT` per rider, end of the day | Orders due + change; debt |
| S-5 | `CUSTOMERS` per customer, end of the day | Customer ledger at the close, plus old balances up to the cut-off |
| S-7 | Balance of both suspense accounts, now | Amount − sorted of the listed lines |
| S-8 | Σ debit = Σ credit; pending days | 0 other than `DAY_OPEN` |

Two business days may have the same date: S-1 and S-3 go by day id, S-2, S-4 and S-5 by the last close of the date.

## 8. API (`/api/accounts`, conventions of 10.1 section 7)

| Route | Permission | Errors besides 400 / 403 / 404 |
|---|---|---|
| `GET /links` → heads and methods with name, active, account, `fits` | `ledger.view` or `chart.manage` | 409 `NOT_SET_UP` |
| `PUT /links/heads/:id`, `PUT /links/methods/:id` `{ account_id \| null }` | `chart.manage` | 409 `LINK_ACCOUNT_NOT_ALLOWED`; 400 `METHOD_NOT_LINKABLE` |
| `GET /to-sort?account&state=OPEN\|ALL&from&to&page` and `/to-sort/export.csv` | `ledger.view` or `entry.record` (PKQ-260) | |
| `POST /to-sort/entries` `{ entry_date, narration, settles: [{ line_id, amount }], lines: [{ account_id, debit or credit, remark? }] }`, `Idempotency-Key` | `entry.record` (PKQ-260) | 409 `ALREADY_SORTED` (with `left_amount`), `SORT_BEFORE_LINE`, `MONTH_LOCKED`, `NO_YEAR`, `ACCOUNT_INACTIVE`, `ACCOUNT_NOT_BY_HAND`, `ENTRY_NOT_POSTED` (the line's entry has a reversal waiting); 400 `ENTRY_NOT_BALANCED`; 404 `LINE_NOT_FOUND` |
| `GET /checks?month=YYYY-MM` and `/checks/export.csv?month=` | `ledger.view` | 409 `NOT_SET_UP` |
| `POST /posting/run` → `{ posted, nothing, pending: [{ day_id, business_date, reason }], busy }` | `chart.manage` | 409 `NO_OPENING`, `POSTING_OFF_HERE` |
| `POST /months/:id/lock`; `POST /entries/:id/reversal` (as before) | as 10.1 | new 409 `MONTH_HAS_UNPOSTED`; new 409 `LINE_IS_SORTED` |

- The guard messages `SORT_LINE_REQUIRED` and `SORT_LINE_MISMATCH` cannot come from this shape: map them to 500 with a log line.
- `POST /posting/skip` of 10.1 is **not** built: a counter day without its entry would leave counter cash wrong for ever.
- The six codes of 10.1 are enough. Names of customers and riders in S-4 and S-5 as in the ledger of 10.1.
- Heads and methods: names and kinds through a POS application read contract; Accounts reads no POS table.

## 9. Screens (menu category Accounting)

| Menu name | Address | Design |
|---|---|---|
| Automatic entries | `/accounts/automatic` | Approved: `docs/design/mahir-10/AutoEntries.dc.html`. Differences to show him: rows for C3, C4, C7, C12 and Cash in are added; the rows of 10.4 say "abhi hath se". An `AE-` entry opens the day report of its day |
| Automatic entries, tab "Links" | same | Approved 2026-12-30 (PKQ-260): `docs/design/mahir-10/Links.dc.html` |
| To sort | `/accounts/to-sort` | Approved 2026-12-30 (PKQ-260): `docs/design/mahir-10/Sort.dc.html` |
| Checks | `/accounts/checks` | Approved 2026-12-30 (PKQ-260): `docs/design/mahir-10/Checks.dc.html` |

**To be drawn for the owner:**
1. **Links.** Two lists. Expense heads: name, account (choice), "band" if switched off. Online and bank methods: name, kind, account (choice). A fixed line: Cash → Counter ka galla, Card → Card ka paisa, Udhaar → Customers. Not linked = red mark, with the count on the tab. A link that no longer fits says why. Before saving a change: "Jo din likhe ja chuke hain woh nahi badlenge." Without the right: read only.
2. **To sort.** Two tabs with counts and totals, Cash and Bank. Columns: date, what happened (from the rule), reason, in, out, sorted, waiting for the Owner, left; oldest first; filter open / all; days old. Select one or more lines, "Sort karein": left amount per line (may be lowered), then one or more accounts with amounts, date, note, live difference; or two opposite lines "aapas mein barabar". Says "Owner ki OK ke baad ginti hogi" to everyone but an Owner. Empty state "Kuch sort karna baqi nahi". CSV, print.
3. **Checks.** A month; on top "Sab barabar" or the number of differences. Per day one row, one column per check: tick, or red with the difference; open it for both figures, per rider or customer. The C4 amount beside S-1. Block "Abhi likha nahi gaya": days with close time and reason in words, red when a `WAITING` day closed more than 10 minutes ago; "Abhi chalayein" for `chart.manage`. S-7 and S-8 as two lines.

## 10. Data: `202612310750_accounts_counter_entries.sql`
- Additive: table `acc_link`; view `acc_to_sort_line`; index "one entry clears a line once"; functions `pos_accounts_days_read`, `pos_accounts_day_read` (POS); `acc_link_fits`, `acc_books_start`, `acc_pending_days`, `acc_counter_day_lines`, `acc_post_counter_day`. Re-created with marked additions: guards of entry, line and month, the audit writer, two checks of `acc_audit`. All pinned as in 10.2.
- **Grants:** link columns, `settles_line_id`, the view, `SELECT` on skips, five functions. Not granted: source columns, `rule`, insert on skips, `acc_counter_day_lines`, `pos_accounts_day_read`.
- No existing row changes. Down refuses once an automatic or sorting entry, a skip or a link exists; else it restores 10.2 exactly. Recovery with data: go forward with a new migration.

## 11. Acceptance and tests
1. Examples A (24,190 on both sides; counter cash 6,000 in, 10,875 out) and B of 10.1, made through the POS API.
2. Each rule alone, with a record before, on and after its border; a mixed week with riders over the close, tax off / on top / inside, two shifts on one counter, a new counter, two business days on one date. After every day S-1 to S-5 are 0.
3. Refund, write-off, rider payment and cancellation after a close change neither the posted entry nor the report, and fall on the day of section 3.
4. Worker: an error on day 2 of 3 posts 1 and 3, the next run posts 2; stopped in the middle, nothing half; two processes, one entry; an open write transaction gives `NOT_SETTLED`, then its record is in; POS sells and closes while posting fails.
5. Nothing before the opening; days before the start day never; opening saved late posts all days since; correction keeps the cut-off; C12 before and after the cut-off.
6. Locked month: the day waits, reopened it is posted on its own date. A month with an open or pending day cannot be locked.
7. Links: right kinds only; no link, switched off account, changed link.
8. To sort: part amounts, two at once, waiting / rejected / reversed, pair, wrong side, earlier date, hand-written line, `LINE_IS_SORTED`. Accountant writes, Owner approves.
9. As the runtime role by SQL: no automatic entry, no added line (also in the posting transaction), no skip, no deletion; a TEMP table of the same name changes nothing. Other branch: 404, nothing posted.
10. A check shows a planted difference in red with its amount, in the right day.
11. Speed: a day of 400 bills under 300 ms, a first run over 31 such days under 10 s, checks of that month under 2 s.
12. Migration: fresh, re-run, upgrade from 0720 with data, grants, down refused with data and exact without; not assuming that it is the newest.
13. Screenshots against the designs, invented names.

**Old tests that must pass:** all of 10.1 and 10.2, POS shifts, payments, riders, approvals, day report, 8.1. **Legitimately changed, four assertions** (seen failing, nothing else did, in 73 files): in the 10.1 ledger test `SORT` leaves the list of kinds not built; in the 10.1 migration test the exact grants gain those of section 10; the lists of later migrations in `pos5-migration` and `pos6-db` gain 0750. **Two more, seen while building:** the lists of all migrations in `item-postgres` and `uom-brand-pack-postgres` gain 0750 (six in all). `docs/reference/*` is regenerated (`npm run db:reference`).

**Proven by the Architect (PostgreSQL 16, own database):** points 1 (example A by its figures), 2 (three mixed days made through the API), 5 to 9 in part, 12. Measured: day of 400 bills 38 ms on average (first 66 ms), 31 days 1.2 s, S-2 and S-5 for that month 0.08 s.

## 12. Open question and defaults
- **ANSWERED (PKQ-260, 2026-12-30):** the Manager sees and uses "To sort" (this list only); his entry waits for the Owner. So `GET /to-sort` and its CSV ask for `ledger.view` or `entry.record`, `POST /to-sort/entries` for `entry.record`; no new code and no change of a role. Section 8 says so since.
- **Already open elsewhere, not asked again:** where a later cancelled order shows in a day report (`fix-closed-day-discount-contract.md`, F-1). C4 takes the sale off on the day of the cancellation.
- **DEFAULT (Architect), to be told to him:** a month waits for its business days before it can be locked; an expense head may lead to staff advance or to the Owner's home use; missing cash may be sorted to "Galle mein cash ka farq"; a cancelled rider order from before the start day lowers the first month's sales.

## 13. What 10.4 inherits
- The same pattern: one read function per module, rules in the database, one posting function per source kind, the same worker and pending list. Supplier and stock events may be late: for them 10.1, 5.4 (today, marked late) still holds.
- S-6; proposing pairs (equal amounts within two days) on "To sort", where the supplier's cash payment meets the Cash out (PKQ-257); skip by a person for a line without a rate; the second tax account (PKQ-256).
- `MONTH_HAS_UNPOSTED` must then ask for those events too.

## 14. As built (backend)
Choices the text left open and deviations from it; no new business rule. Shapes: `backend/src/accounts/domain/counter.ts`.
- **To sort** answers `{ totals: [CASH, BANK], lines, next_cursor }`; `account` = `CASH` or `BANK`; pages by `limit` and `cursor` as every list of 10.1, not by a page number (a sorted line would shift the pages). `OPEN` = not yet sorted in full: a line that only waits for the Owner stays in the list. An account "to sort" among the `lines` of a sorting entry is refused with `ACCOUNT_NOT_BY_HAND`.
- **Links:** both `PUT` answer all links, as `GET`. The same choice again writes nothing.
- **Checks** answer one row per business day; for riders and customers both totals and only the names that differ. Balances (S-2, S-4, S-5) are compared from the first pending day on no more, as the ledger is then incomplete. Counter cash is one account in the ledger: the counts are listed per counter, the difference is one total (the design shows one per counter).
- **CSV of the checks:** one row per day: Date, Closed at, Entry, State (`POSTED`, `NOTHING_TO_POST` or the reason it is not posted), then the differences Sales, Counter cash, Paid in cash, Paid by card, Paid online or bank, Paid on credit, Rider cash, Rider debt, Customers; Names that differ (a count, as two people can cancel out), Cancelled later (C4). Empty = not compared. No names. S-7 and S-8 belong to no day and are not in it.
- **CSV of "to sort":** debit and credit are headed "Where did it go?" and "Where did it come from?", which is true for cash and bank.
- **Names in the checks:** customers with `customer.view`, riders with `pos.rider.view`; else none (the Accountant has neither by default).
- **Worker:** a day is asked again inside one transaction, so only writers older than its first try are waited for. After a day that did not settle, the next ones are asked once without waiting.
- **Added to 10.1 answers:** `source_day_id` of an entry (its day report), `unposted_days` of a month; `allowed.lock` is false while it is above 0. `MONTH_HAS_UNPOSTED` names the days.
- **Manager and "To sort":** without `ledger.view` he gets this list, `GET /accounts` (names only, as for Manual entries) and his own entries; `GET /entries/:id` of a listed line's entry stays 404 for him. The refusals name only what the list shows (`left_amount`, `line_date`). `narration` of a listed line is null when the line has its own `remark`, for every reader.
- **Lock order:** a reversal takes `acc_sort` before the month row, as the guard does.

## 15. Reviews (2026-12-30)
- bdd0750a (backend): Security PASS WITH NOTES, QA PASS WITH NOTES. Fixed: order of the row locks, lost connection while posting, unstable test, missing test of C6 with change.
- 16a52386 (backend and screens): Security PASS WITH NOTES, QA PASS WITH NOTES. Fixed: narration of an entry beside a line's own remark (eb5c7bb4), the same sorting sent twice after a change of tab (a19e3170), words of the Bank total.
- Left as they are: on a phone the table of Checks scrolls sideways (the line on top names every difference); after a lost answer a **changed** sorting of a part amount is a new request. **On main, a separate fix:** `server.ts` has no `pool.on('error')` and `inTransaction` no listener, so a lost database connection ends the API process.
- The full suites are run by the Master at the merge.
