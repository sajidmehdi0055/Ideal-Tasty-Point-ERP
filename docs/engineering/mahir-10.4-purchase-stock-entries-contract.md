# Mahir parity slice 10.4: entries from purchase and stock

Status: **BUILT and reviewed (sections 11 and 12); the owner approved the screens (boards 13 to 19).** Branch `feat/mahir-10.4-purchase-stock-entries`, on top of 10.3. Owner answers: PKQ-155 to 168, 192, 251 to 260 ([OWNER-QUESTIONS](OWNER-QUESTIONS.md)). Builds on [10.1](mahir-10.1-ledger-core-contract.md), [10.2](mahir-10.2-opening-balances-contract.md), [10.3](mahir-10.3-counter-entries-contract.md), [4.2](mahir-4.2-purchase-bill-contract.md), [4.4](mahir-4.4-supplier-ledger-contract.md); where this text differs from them, this text holds. **Money and stock value: two separate reviewers for each part.**

## 1. Split
| Part | Builds | Module | Migration |
|---|---|---|---|
| **10.4a** | A supplier payment, and the money given at receiving, in parts, each with its account | Inventory (POS read view) | `202612310770_inventory_supplier_payment_parts.sql`: **written and proven** (section 8) |
| **10.4b** | Entries P1 to P11, purchase tax setting, S-6 and S-9, pairs on "To sort", month lock | Accounts (read functions owned by Inventory) | `202612310830_accounts_purchase_stock_entries.sql`: **written and proven** (section 10) |

10.4a changes forms people use every day and is useful alone; 10.4b only reads what 10.4a stores. A merges first.
**Not built in either:** cash and bank book (10.5), undoing a cheque marked cleared (4.4, O-1), a link from a payment to a bill (PKQ-157), any write to a shift or the drawer (PKQ-156). No new permission code or dependency.

## 2. 10.4a: payments in parts

| # | Rule | Status |
|---|---|---|
| A-1 | One payment (one SP number, one supplier, one direction) has 1 to 10 parts that add up to it. The same at receiving: the parts add up to "amount paid" | PKQ-258; 10 = DEFAULT |
| A-2 | A part is CASH from `COUNTER` or `OFFICE` (PKQ-257), or BANK, CHEQUE, CARD with its account. Also for money a supplier gives back | PKQ-257, 258 |
| A-3 | The account is one of the restaurant's own payment methods (Settings, payment methods): a bank; for a transfer also a wallet. Its ledger account is the link of 10.3, so Inventory knows nothing of Accounts and the Owner's names stay his rows (PKQ-252) | technical; wallet DEFAULT |
| A-4 | Reference: transfer and cheque required, card optional, cash none (4.4 D-7), **now also at receiving**, where none was asked | DEFAULT, on the drawing |
| A-5 | The Owner approves or rejects the payment once, as a whole. Then every part counts except a cheque, which counts when it is cleared; a bounced or cancelled cheque never counts and the other parts stay | PKQ-155, 158, 258 |
| A-6 | Reversal takes back the whole payment, that is the parts that count. While a cheque of it still waits: `SUPPLIER_PAYMENT_NOT_COUNTED`; mark the cheque first. Nothing of what was given at receiving can be reversed (as today) | DEFAULT |
| A-7 | Money at receiving needs no approval, as today | PKQ-168, PKQ-262 |
| A-8 | **Old records are not changed:** read as one part without a cash source, with a bank only where the payment had one. An old payment still waiting is approved, an old cheque cleared, as before | technical |

**States** of a payment stay the seven of 4.4. `CHEQUE_TO_CLEAR`: a cheque waits, other parts may already count. `BOUNCED`: nothing counts. `COUNTED`: something counts and nothing waits.

**Data.** Table `supplier_payment_part` (insert-only, written only in the transaction of its payment or bill, sum checked at commit); `supplier_cheque_event.payment_part_id`; `supplier_payment.method` may be NULL = see its parts; new payments and bills take **no** value in `method`, `bank_method_id`, `reference`, `payment_method` (`PAYMENT_PARTS_REQUIRED`). Views: `pos_money_account_read` (POS: banks and wallets, no account number); `supplier_payment_leg` (every part, old records as one); `supplier_payment_head`; `supplier_payment_part_state` (state, day and amount per part); `supplier_payment_state` and `supplier_ledger_line` with new columns at the end.
- **Sums over payments (tiles, last payment, "if all count") are taken from `supplier_payment_part_state`**, not from `supplier_payment_state`: its `amount` and `balance_delta` are the whole payment also when only a part of it counts.
- The statement has one line per part. Its order gets `part_no` as last key. `source_id` is the payment, bill or reversal as before; method, account and reference come from the part (`l.part_id`).
- Database audit: one row `PAYMENT_PART` per part. Parts of a bill are in the receipt's audit row (application, add them to its snapshot).

**API (`/api/inventory`, conventions of 4.4 section 5)**

`PartInput { amount, method, cash_from?: 'COUNTER'|'OFFICE', account_id?, reference? }`; `Part { id, part_no, amount, method, cash_from, account_name, reference, state, counted_on, cheque: {…}|null }` (`cash_from` null = old record).

| Route | Change |
|---|---|
| `POST /supplier-payments` | `{ direction, supplier_id, amount, parts: PartInput[], note?, approver? }`; `method`, `bank_id`, `reference` are gone. 400 `INVALID_SUPPLIER_PAYMENT`, `reason`: `PARTS_NOT_EQUAL`, `CASH_FROM_REQUIRED`, `CASH_FROM_NOT_ALLOWED`, `ACCOUNT_REQUIRED`, `ACCOUNT_NOT_ALLOWED`, `ACCOUNT_INVALID`, `REFERENCE_REQUIRED`, `REFERENCE_NOT_ALLOWED`, each with `part_no` |
| `POST /receipts` | `bill`: `amount_paid` stays, `payment_method` becomes `payments: PartInput[]` (empty when 0). 400 `INVALID_BILL` with the reasons above |
| `GET /supplier-payments/options`; new `GET /purchase-bills/payment-accounts` (`receipt.create` + `purchase.view`) | `accounts: [{ id, name, kind, account_last4 }]`, active only; replaces `banks` |
| `PaymentRow`, `PaymentView` | + `parts`, `counted_amount`, `to_clear_amount`; `method` is `PARTS` with several parts. Filter `method` finds any part |
| `PurchaseBillView` | `payments: Part[]` replaces `payment_method`; `cheque_state`: `TO_CLEAR` while one waits, else `CLEARED` if one cleared, else `BOUNCED` |
| `POST …/:id/cheque`, `POST …/receiving/:billId/cheque` | + `part_id?`; needed only when the payment or bill has more than one waiting cheque (400 `CHEQUE_PART_REQUIRED`) |

Guard prefixes `PAYMENT_PARTS_REQUIRED` and `PAYMENT_PARTS_NOT_EQUAL` cannot come from this shape except by a fault: 500 with a log line. `ACCOUNT_INVALID` maps to 400. The notification of a payment to approve says `PARTS` as method.
CSV of payments: one row per payment, new last column "Parts" as text. No arithmetic on money in TypeScript except the live sum in the form; the server compares the sum in PostgreSQL.

**Counter cash (PKQ-257).** Nothing is written into the shift: the form says "Cashier ne Cash out likhna hai" when Counter is chosen. That it counts once is the work of 10.4b (section 3, "Once").

## 3. 10.4b: how an event is posted
The pattern of 10.3 section 2, with these differences:
- **Sources, each once** (`source_kind`, id, step): `PURCHASE_BILL` (`SAVED`), `PURCHASE_RETURN` (`SAVED`), `SUPPLIER_PART` (id of the part; `COUNTED`, `REVERSED`), `SUPPLIER_OPENING` (version; `SAVED`), `WASTAGE` (`APPROVED`), `STOCK_MONTH` (month id; `COUNT_1`, `COUNT_2` …). For an old payment or bill without parts the part id is its own id.
- **Read functions, Inventory-owned:** `inventory_accounts_events_read(branch, start, known)` = kind, id, step, number, day and moment of writing of every event the opening does not hold; `inventory_accounts_event_read(branch, kind, id, step)` = the figures of one event. **Accounts:** `acc_pending_events(branch)` (+ `entry_date`, the day it would get now; `reason` `WAITING` or `NO_YEAR`), `acc_post_event(branch, kind, id, step)`.
- **Answers** of `acc_post_event`: `POSTED`, `NOTHING_TO_POST` (a skip row with its reason), `ALREADY_POSTED`, `EVENT_NOT_FOUND` (also: held by the opening, of another branch), `COUNTED_FIRST` (a reversal before its payment), `NO_OPENING`, `NOT_SETTLED` (bills and returns: a tax setting may still be uncommitted), `BUSY`, `READ_ONLY_COPY`. One transaction per event, the worker and switch of 10.3 (`ACCOUNTS_WORKER`, off on a live copy), after the days, by `written_at`; `NOT_SETTLED` is asked again as in 10.3. Any other error: log kind, id and code, go on.
- **Lock order:** `acc_posting`, `acc_opening`, supplier `KEY SHARE`, month row, counter row.
- **Date:** the day of the event. If that month is locked or its year closed: today, `event_date` keeps the true day, marked "late" (10.1, 5.4). A date before the start day: the start day, or today if that month is locked.
- **Not counted twice with the opening (10.2 section 6).** Covered and never posted: bills, returns, parts and wastage dated before the start day **and** written up to the cut-off; supplier opening versions written up to the cut-off. A cheque of before the start day that clears later is posted on its clearing day: the opening still held it. The reversal of a covered part is posted.
  **Defect of 10.2 to close here (reproduced, window 15 ms):** the stock figure goes by the stock movement's time, the bill by its own. A receipt dated before the start day and being saved at the very moment of the cut-off can have its goods in the opening and its bill outside; P1 would then add the goods again. **Closed:** 0830 re-creates `inventory_accounts_stock_read` so that a late receipt or return is taken by the time of its bill or return.

### Rules (rule version 1)
| Rule | Event, date | Debit | Credit |
|---|---|---|---|
| P1 | Bill, `receipt_date` | `STOCK` `bill_total − tax_amount`; tax account `tax_amount` | `SUPPLIERS` `bill_total` |
| P2 | Part given at receiving, `receipt_date`; a cheque: P6 | `SUPPLIERS` | Money account of the part |
| P3 | Return, `return_date` | `SUPPLIERS` `return_value`; `FOOD_USED` cost − (goods − discount) | `STOCK` Σ `cost_value`, rounded to 2; tax account of its bill |
| P4 / P5 | Part to / from a supplier, day it counts | `SUPPLIERS` / money account | Money account / `SUPPLIERS` |
| P6 | Cheque part cleared, that day | `SUPPLIERS` | Money account |
| P7 | Rejected, bounced, cancelled | No entry: it never counted | |
| P8 | Reversal approved, that day | Mirror of the lines posted for each part | Mirror |
| P9 | Supplier opening version after the cut-off, day written | `OWNER_CAPITAL`: new − previous version | `SUPPLIERS`; less = reversed |
| P10 | Wastage approved, day of `decided_at` | `WASTAGE` Σ known `cost` | `STOCK` |
| P11 | Month-end count (section 4), last day | `FOOD_USED` | `STOCK`; below 0 reversed |

**Money account of a part:** Counter = `CASH_TO_SORT`; Office = `OFFICE_CASH`; bank, wallet = the linked account of 10.3, else `BANK_TO_SORT`; old record: cash = `CASH_TO_SORT`, no account = `BANK_TO_SORT`. Remark: number and supplier. A changed link counts for what is posted after it.
**Wastage without a rate:** the priced lines are posted, the others are named in the narration; nothing priced: a skip row by the software with that reason, listed on Checks. No money is lost: P11 takes it as food used. So no "skip" button is built (10.1 and 10.3 had one in mind).

### Once: supplier paid from the counter
Day entry: Dr `CASH_TO_SORT`, Cr `COUNTER_CASH` (C10, the cashier's Cash out). Payment: Dr `SUPPLIERS`, Cr `CASH_TO_SORT` (P2, P4). The cash leaves once, the supplier falls once; the two lines wait on "To sort" and clear each other with the existing pair entry.
- **Proposed pairs:** a Cash out (or Cash in) line and a supplier line from Counter (P2, P4, P5), opposite sides, same amount left, dates at most two days apart (DEFAULT, 10.1 section 6.3), and no other line fits either. A person confirms; an entry of anyone but an Owner waits for him (PKQ-260). Never by itself.
- The cashier forgot the Cash out: his count is short (C15) and the supplier line stays open; it is sorted to "Galle mein cash ka farq". Office was meant but Counter chosen: sorted to Office cash.

### Purchase tax (PKQ-256)
- New system account `PURCHASE_TAX_CLAIM` 1320 "Kharid ka tax, wapas lena hai", asset, may be written by hand (the claimed tax is written there when it comes). `PURCHASE_TAX` 6100 stays the expense. The migration adds it to a chart that exists, in the name of an Owner of the branch (the audit row shows him); a code or name already in use: the next free code, name with "(software)". A new chart gets it from `POST /setup` (add it to `CHART_SEED` and `SYSTEM_KEYS`).
- `acc_purchase_tax_setting`: insert-only versions (yes / no, who, when), **Owner only** also in the database, audited (`PURCHASE_TAX_SET`). No version = yes. The same again: `PURCHASE_TAX_UNCHANGED`, answered as done.
- **Which account:** the setting in force **when the bill was written**; a return follows its bill. Yes: P1 debits 1320. No: 6100.
- **A change** touches only bills written after it. Old bills, old returns and what stands on 1320 stay; the page says so before saving. A bill without tax has no tax line.

## 4. Month-end count = food cost (PKQ-255), exact formula
`V` = value of all stock at the end of the month = Σ `value` of `inventory_accounts_stock_read(branch, first day of the next month, now)`: the function of the opening, so the closing of one month is the opening of the next. Quantity at the day's end, with count differences for that month and late receipts and returns included; rate as the Stock value report 6.1; stock without a rate and minus stock left out **and listed**, as in 10.2.

`L` = the late papers in it = Σ (debit − credit) on `STOCK` of the automatic entries with `event_date` ≤ last day < `entry_date`: a bill +, a return or wastage −. **C = V − L.**

**P11 = balance of `STOCK` on the last day − C**, and so
**Food used (5010) = opening stock + purchases (without tax) − returns (goods − discount) − wastage − C.**
Food cost of the month = food used + wastage.

**Late papers.** A bill, return or wastage of a locked month that is written later is in `V` of that month, but its entry stands on the day it was posted. Stock and ledger of a month must hold the same papers, so `L` is taken out, with the amount of the entry itself: the stock moves in the month of the entry, and any rate difference falls into that month's food. Every closing is the balance of `STOCK` and so the opening of the next month; over all months Σ food used = opening + purchases − returns − wastage − last closing.
Example: 100 kg at 100, October counted at 60 kg and locked: food 4,000, C 6,000. A bill of 30 October (20 kg, 2,000) is written on 5 November. October reopened and locked again: V 8,000, L 2,000, C 6,000, food 4,000, no new entry (without L: 2,000). November: balance 6,000 + 2,000, V 8,000, L 0, food 0. A late wastage of 500 the other way round: V 5,500, L −500, C 6,000.
A late paper without an entry yet keeps every open month from its own day on from being locked (`MONTH_HAS_UNPOSTED`, `counts_from` of `acc_pending_events`): its goods are in V and its amount is not in L.

**No gap, no double count with 4.6 and 4.7.** Adjustments, daily and surprise count differences, sales from stock, production and transfers change quantity, so they change C, and with it P11. They get **no entry of their own**: the month's figure would be the same, and one written after P11 would count the same goods twice. "Stock adjustment" is therefore a **line inside the P11 entry**, all on 5010: "Stock adjustments" (Σ `stock_adjustment_posting.value` of the month), "Ginti ke farq" (Σ `difference_value` of its counts), "Istemal hua" (the rest). The rest can carry small rate differences: wastage is valued at the last purchase rate, stock at the average.

**Example, made through the API:** bill 100 at 100, discount 500, freight 300, tax 950; 10 returned; 5 wasted; adjustment 3 less; count 70 where the book says 82. Purchases 9,800; return at cost 980, credited 950; wastage 500; C = 70 × 98 = 6,860. P11 = 9,800 − 980 − 500 − 6,860 = **1,460** = adjustments 294 + count differences 1,176 − rate difference 10. With P3's 30: food used 1,490, food cost 1,990 = 9,800 − 950 − 6,860. Entries of 294 and 1,176 after P11 would make it 3,460.

**When:** at "Mahina band karein", as the approved design says, not at the count: a December bill written on 3 January still belongs to December. `acc_close_month(branch, month, user, accepted places)` does it in one transaction: waits for the worker, settles, checks, posts P11, writes one row in `acc_month_close` (all figures, places not counted, stock without a rate, who) and locks. The guard of the month row refuses any other way to lock a month of the books (`MONTH_CLOSE_REQUIRED`). Months before the start day are locked as before.
- **For the backend:** the call is the **first statement** of its transaction (no lock on the user's row before it, else it can never settle: 10.2 section 13); `NOT_SETTLED` = roll back and begin again, up to 3 seconds, then `TRY_AGAIN`. Preview: `acc_month_figures(branch, month, now())`.
- **Every stock place counted (PKQ-261).** A place is counted when **every item in stock there at the end of the last day** (as `V` has it: also goods of that day written after midnight) has a line in a posted count (4.7) for that day, whatever its scope; so the daily list is enough when nothing else lies there. Not counted, or a count of the month still open or waiting: `MONTH_COUNT_MISSING` with place, number of items, open counts. **Only the Owner** may lock then, sending exactly the places he was shown (`accept_uncounted`); one more place refuses again. The software's figure stands for them, the narration says "ginti poori nahi", and the month keeps the mark from its last lock.
- **Stock without a rate or below zero** at the end is listed and stored with the close; it does not stop the lock. DEFAULT.
- Months are locked in order (`EARLIER_MONTH_OPEN`), else the food of two months falls into one. DEFAULT. A month after the start day that was locked before the books began is reopened and locked again.
- **Reopened and locked again:** only what changed since is posted, as `COUNT_2` …; without a difference no entry, but a new close row. Until the lock the month shows "Khane ki lagat abhi nahi": purchases stand in stock.
- **Known limits:** what is sold between midnight and the close of the last day (as 10.2 section 12). Goods on the way between two places are in C at the software's figure and belong to no place. While bills are written without a pause the lock may answer "try again".

**Month lock** (`MONTH_HAS_UNPOSTED`) now also waits for every event dated in the month, and the answer names them. Not for a cheque to clear or a payment waiting for the Owner: they count on a later day.

## 5. 10.4b: checks and API
| # | Ledger | Must equal |
|---|---|---|
| S-6 | `SUPPLIERS` per supplier, end of each day from the start day on, plus lines whose `event_date` ≤ the day < `entry_date` ("late", named, not red) | `inventory_accounts_supplier_days_read(branch, from, to, cut-off)`: the supplier list day by day |
| S-9a | `STOCK` by `event_date`: P1 debit, P3 credit, P10 credit | `inventory_accounts_stock_days_read(branch, from, to)`: bills without tax, returns at cost, wastage |
| S-9b | `STOCK` at the end of a locked month | `closing_stock` of its last close. Beside it for information: the Stock value report (6.1) of that day; it differs by the late papers (`L`) and by what was written after midnight for that day |

The two functions read the lists' own view and tables, never the event functions of section 3. S-8 counts pending events too. After the first pending event a balance is not compared (10.3 section 14).

| Route (`/api/accounts`) | Permission | Errors besides 400 / 403 / 404 |
|---|---|---|
| `GET /purchase-tax` → `{ claimed_back, changed_by, changed_at, claim_balance }`; `PUT` `{ claimed_back }` | `ledger.view`; `accounts.period.reopen` (Owner only) | 409 `NOT_SET_UP` |
| `GET /to-sort/pairs` → `[{ lines: [2], amount }]`; confirmed with `POST /to-sort/entries` of 10.3 | as `GET /to-sort` | From `acc_sort_pairs(branch)`. Also a payment and its own reversal |
| `GET /checks`, `POST /posting/run` | as 10.3 | + suppliers, stock, `pending_events` `[{ kind, number, event_date, reason }]`; in the checks also `supplier_name` (null: wastage), not in `posting/run` and the month lock, which need no `ledger.view`. `late[]` with `kind`; `unrated_wastage[].items[]` = `{ name, quantity, unit }` |
| `GET /months/:id/close-preview` → figures of `acc_month_figures`, `uncounted[]`, `unvalued[]` (with `unit`), `can_lock`, `needs_owner` | `accounts.period.lock` | 409 `NOT_SET_UP` |
| `POST /months/:id/lock` `{ accept_uncounted?: [location ids] }` | as 10.1; with places: Owner (403) | 409 `MONTH_COUNT_MISSING` (`places`), `EARLIER_MONTH_OPEN`, `MONTH_HAS_UNPOSTED` (`unposted_days`, `unposted_events`), `TRY_AGAIN` |
| `GET /years` | as 10.1 | month: + `unposted_events`, `close` (figures, `uncounted`, `unvalued` with `unit`, `closed_by`, time) or null. The unit is the item's base unit, read now: `acc_month_close` does not store it |

`source_ref` of an `AE-` entry opens its bill, return, payment, wastage or month. Supplier names as in the ledger; the Manager sees in a pair only what his "To sort" list shows.

**Data of 0830:** tables `acc_purchase_tax_setting`, `acc_month_close` (both insert-only); the system key `PURCHASE_TAX_CLAIM`; the functions named above. Re-created with marked parts: `acc_guard_month`, `acc_write_audit`, `inventory_accounts_stock_read`. All pinned, no `EXECUTE` for PUBLIC, JIT off (one entry took 1.5 s with it, 8 ms without). Grants: `EXECUTE` on what the runtime asks, insert on the setting; none on source columns, `rule`, skips, `acc_month_close`, `inventory_accounts_event_read`, `acc_event_lines`.
**Added after the security review of 10.4a:**
- **Amounts are numbers:** a check `<table>_no_nan` on 23 tables (bills, returns, receipts, purchase records, supplier payments and old balances, stock movements, costs, item price, pack factor, counts, adjustments, transfers, wastage, ledger lines, closes). `NaN` passed "> 0", "total = sum" and "debit = credit". **Old data that breaks it stops the migration**: nothing is changed, the message names table and row. The Owner decides the right amount. The only way to correct it: one transaction that begins with `SET LOCAL session_replication_role = replica` (superuser), the one `UPDATE`, `COMMIT`; never `DISABLE TRIGGER` (it holds for everybody and stays when forgotten). No trigger runs, so **no audit row is written**: who, when, table, id, old and new amount are recorded by hand. Then the migration runs again (tried). Not covered: amounts of the POS and of production.
- **Fixed `search_path`** on 41 guards of stock movements, costs, wastage, counts, adjustments and transfers. Still open: the guards of production, recipes, sales consumption, requisitions, purchase demand and setup lists (PKQ-209).
**Added after the security review of 10.4b (0ff1de53):**
- **A closing locks its month once:** `acc_month.close_id` names the `acc_month_close` row of the last lock; the month guard wants a new one, the newest, written in the same transaction. The runtime role has no right on the column.
- **A saved paper gets no more lines:** lines of returns, bills and receipts, and the bill of a receipt, are written only in the transaction of their paper (`PAPER_IS_SAVED`, checked at the commit); the sums of return and bill are checked for every line too, so `SET CONSTRAINTS` cannot skip them. A receipt from before 4.2 gets no line and no bill later (the software never did that). These rows cannot be written under a `SAVEPOINT`.
- `acc_post_event`: an unknown kind is `EVENT_NOT_FOUND`; a paper written since the transaction began is `NOT_SETTLED`.
- Down refuses once such an entry, skip, close or setting exists or the tax account was used or edited; else exact.

## 6. Screens: to draw and show the owner before code
**10.4a**
1. **Supplier payment form** (4.4 `Payment`): total; rows of parts with amount, method, then "Galla ya Office cash?" or the account, reference; "Aur hissa"; live "Baqi" (must be 0); note on Cash out for Galla. One part looks as simple as today.
2. **Receiving, payment block** (4.2): the same rows; amount paid = their sum; reference now asked for transfer and cheque.
3. **Payments list and payment dialog** (4.4 `Payments`): "Hisson mein", parts with their state, cheque buttons per cheque; what counts and what waits.
4. **Receipt detail and statement:** parts of the money given; one line per part.

**10.4b**
5. **Automatic entries**, tab Setup or Links: the tax setting with its sentence on a change; the rows "abhi hath se" of 10.3 become live. "Counter ka galla / Bank" at receiving becomes the chosen account.
6. **Checks:** columns Suppliers and Stock; events not written yet; wastage without a rate.
7. **To sort:** block "Yeh do ek hi lagte hain" with "Haan, barabar".
8. **Lock a month** (Saal aur mahine): the food cost figures (opening stock, purchases, returns, wastage, closing stock, used with its three lines, food cost); places not counted with their items and open counts, a tick for the Owner only; stock without a rate; what is not written yet or which earlier month is open, instead of the button. Afterwards the mark "ginti poori nahi" on the month.

## 7. Acceptance and tests
**10.4a:** (1) every combination of A-2, both directions and at receiving; sum, account, reference, wallet and other-branch refusals. (2) 10,000 = bank 6,000 + wallet 1,000 + galla 700 + office 300 + cheque 2,000: nothing before the OK, 8,000 after it, 10,000 when cleared, 0 after the reversal; bounced: 8,000 stays. (3) Two cheques in one bill, each on its own day. (4) Old records: same list, statement, balance and CSV figures before and after the upgrade; old waiting payment approved, old cheques cleared. (5) Tiles, balance list, statement, "if all count" and total agree with a half-counted payment. (6) Password approval, retry, two clearings at once, clearing against reversal. (7) Runtime role: no part without its payment, none added later, no change, no deletion; TEMP table. (8) Migration: fresh, re-run, upgrade with data, down exact / refused. (9) Screens against the drawings.
**10.4b:** (1) P1 to P11 alone and examples C, D, E of 10.1 and section 4. (2) Every event before, on and after start day, cut-off (also straddling it) and a locked month. (3) Counter payment with, without and with a wrong Cash out: supplier and counter cash fall once. (4) Tax yes, no, changed between bill and return, no tax. (5) Lock: missing place, `LIST` count, open count, unposted event, earlier month open, reopened and locked again; three months in a row: Σ food cost = opening + purchases − returns − last closing. (6) Failing event, two workers, stop in the middle, as 10.3. (7) S-6, S-9 show a planted difference. (8) Setting and entries as the runtime role and as non-Owner: refused. (9) 600 events in a first run under 20 s; lock with 1,000 items under 3 s.

**Old tests:** all others of 4.1 to 4.7, 6.x, 10.x, POS must pass unchanged. **Legitimately changed by 10.4a** (each seen failing, only because it sends or stores the old shape; with the old shape let through 221 of the 222 tests of the first line pass on the new views):
- `mahir-4.2-purchase-bill` (3), `mahir-4.3-purchase-demand-return` (1), `mahir-4.4-supplier-ledger` (14), `mahir-10.2-figures` (1), fixtures of `dash-1-dashboard` and `mahir-7.4-identity-lock-order`: the request shape. `mahir-4.2-db`: fixture, and the method check of a bill (now "no method when nothing is paid", else parts).
- Lists of migrations gain 0770: `item-postgres`, `uom-brand-pack-postgres`, `pos5-migration`, `pos6-db`.
- Not run here, expected: unit tests of 4.2 and 4.4; frontend `PurchaseBill`, `PurchaseBillsPage`, `SupplierLedger`, its `api`; `docs/reference/*` regenerated.

**Legitimately changed by 10.4b** (105 integration files run on 89b3c7d0 with 0830 and that commit's application: 1,462 passed, 13 failed):
- `mahir-10.2-opening-balances` (1), `mahir-10.3-counter-entries` (5, four of them only follow the first): they lock a month of the books the old way. With that one requirement taken out all of 10.1 to 10.3 pass.
- `mahir-10.1-migration` (1): the exact grants. `mahir-10.4a-db` (1): a payment of NaN is now refused by `supplier_payment_no_nan` before its part. Lists of migrations: `item-postgres`, `uom-brand-pack`, `pos5-migration`, `pos6-db`.
- `inventory-settings` (1, "Down refuses while a setting row exists"): it compared `item_master` before and after stepping all later migrations down; `item_master_no_nan` goes on that way. The shape is now taken after the later ones are stepped back, as the same file does in its first test.
- `mahir-7.4-identity-lock-order` failed once ("nobody won in 200 rounds", no deadlock) and passed three times after, with and without 0830: timing.
- Expected, not run: chart and system key lists, unit and frontend tests, `docs/reference/*`.

## 8. Proof of 0770 (PostgreSQL 16.16, own databases, dropped)
Fresh from zero, re-run no-op, Down = schema of 0750 exactly, Up again the same, grants applied twice. Upgrade with 13 old payments and cheques in every state, written through the API: no row and no figure of the two views changed; Down and Up with that data too. Points 2, 3, 4, 6, 7 of 10.4a by SQL as the runtime role; Down refused with parts. 20,000 payments of three parts: balances 0.5 s, list page 0.2 s, one payment 3 ms, statement of one supplier with all of them 0.8 s.
**Recovery:** backup before the upgrade; with parts stored, forward with a new migration. **Deploy:** API and database together (the old API cannot write a payment after 0770), then `runtime-grants.sql`.

## 9. Open for the owner, and defaults to tell him
- **Q-1 ANSWERED (a), PKQ-261:** only the Owner may lock a month with places not counted, after a warning that names them; the software's figure stands for them; the month stays marked.
- **Q-2 ANSWERED (a), PKQ-262:** money given at receiving needs no OK, whatever its source.
- No question is open for 10.4b.
- **DEFAULT, to be told:** wallet allowed for a transfer; up to 10 parts; reference at receiving; reversal only of the whole payment; adjustments and count differences are inside food used; months locked in order; pairs within two days; a change of the tax setting touches new bills only; a place counts as counted when every item lying there was counted, also from the daily list; stock without a rate is shown at the lock but does not stop it.
- **MODULE-BOUNDARIES** gets the POS view `pos_money_account_read` (10.4a) and the Inventory read functions (10.4b) with the build.

## 10. Proof of 0830 (PostgreSQL 16.16, own databases, dropped)
- **Schema:** fresh, re-run no-op, Down = 0770 exactly, Up again the same, grants twice. Upgrade of a database with running books: only the tax account is added; Down and Up with that data; Down refused after use.
- **Three months from opening to lock against a hand calculation**, made through the API and moved to their days: opening 6,200; September bills 11,300, returned 1,078 (33 of it lost), wasted 500, adjustments 300.39, count differences 3,604.84, closing 12,016.13, **food used 3,938.87**; October 202.88 with a place not counted; November −202.70 (more counted than booked). Sum 3,939.05 = 6,200 + purchases 15,500 − returns 1,045 − wastage 500 − last closing 16,215.95. A count posted later: `COUNT_2` 304.05.
- **Each rule P1 to P10**, start day and cut-off from both sides (also straddling it), a late bill, link changed before a reversal, tax setting changed between bills and before a return, wastage without a rate, pairs from a real counter day (counter cash and supplier fall once), S-6 and S-9 on 91 days with a planted difference.
- **Rights and races:** runtime role, Manager, TEMP tables, other branch; ten posts of one event; two closers; an open transaction; 25 locks while bills are written: ledger stock = closing stock.
- **Dump and restore** into an empty database: every table equal, the month locked again there. A live copy (logical replication) was not set up.
- **Speed** (17,000 papers, 1,000 items, 500,000 movements): one entry 8 ms or less, first run of 1,160 events 5 to 9 s, close about 1 s, pending 0.1 s, S-6 of a month 0.1 s.

## 11. Reviews of 10.4a (2026-12-31)
- ea12b0d9 (backend, screens, main 20735f78 merged in): Security PASS WITH NOTES, QA PASS WITH NOTES. Fixed in 89b3c7d0: NaN as the amount of a part, 13 older guards on purchase bills, receipts and returns without a fixed search_path, a real bank name in tests.
- Moved to 10.4b (0830): finite amounts in bills, returns and the other sources, and the open guards on stock movement and cost tables.
- Left as they are: the statement shows an old cash payment as "Cash" (list and payment say "jagah nahi likhi"); an account switched off in the same moment is refused without the number of its part.
- Not from this slice: `mahir-7.4-identity-lock-order-postgres.test.ts:214` failed in the reviewer's environment also on main 20735f78 (timing).
- Deploy: API, migration 0770 and screens together, then `runtime-grants.sql`. The full suites are run by the Master at the merge.

## 12. Reviews of 10.4b (2026-12-31)
- 0ff1de53 (backend and screens): Security PASS WITH NOTES; QA **FAIL**: a late paper made the food cost of an earlier month wrong, and `inventory-settings-postgres` was not adapted to 0830.
- Fixed in 0626c1fc: a month could be closed around `acc_close_month` by direct SQL, lines added later to a saved bill, receipt or return, a paper posted while it was still being written. Fixed in c62d8d49: closing stock and books of a month hold the same papers, a late paper without an entry holds up the lock, places with goods of the last day written later are listed as not counted, words of the print, six missing tests.
- 6c693edc: Security PASS, QA PASS WITH NOTES. When a late bill explains stock that was below zero, reopening its month gives the true usage and the closing stock of that month can show below zero; the sums hold.
- Then main 48bb4ee8 (fourth joint merge) was merged in: lists, grants and reference docs joined, and the Activity screen (11.1) got the words of the purchase tax setting (`PURCHASE_TAX_SET`).
- Left as they are: if an earlier month really changes after a later one was closed, the later month shows a difference on Checks until it is reopened and closed again.
- Not from this slice: `mahir-4.7-closing` ("two DAILY starts") and `mahir-7.4-identity-lock-order` fail now and then by timing.
- Deploy: after 10.4a; API, migration 202612310830 and screens together, backup first, then `runtime-grants.sql`; the first run writes every paper since the start day. The full suites are run by the Master at the merge.
