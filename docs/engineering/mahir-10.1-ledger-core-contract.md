# Mahir parity slice 10.1 — Ledger core, and the posting rules for 10.3 / 10.4

Status: **CONTRACT for the build of 10.1** (owner answers 2026-12-24, PKQ-192). Sections 5, 6 and 8 are the draft for 10.3 / 10.4.

**Fixed for the build:** Q-1 (a) the chart of design screen 1; Q-2 (a) July to June; Q-7 (a) `needs_decision` = the writer is not an Owner; Q-8 (a) `ledger.view` to Owner and Accountant; Q-16 (a) the Manager sees only his own entries.
- **Set-up:** the Owner gives the start date (first day of a month). The first year ends on the next 30 June; its months are created with it. The next year is 1 July to 30 June. No opening balances in 10.1 (10.2).
- **Permissions (Master's DEFAULT, PKQ-250, until the owner answers):** `accounts.chart.manage` and `accounts.period.lock` start with the **Owner only**; he can give them to others. This replaces the Accountant's tick in section 7.
- **Not shown in 10.1:** menu entries of later slices (cash book, profit and loss, balance sheet, automatic entries page, opening balances block). No dead buttons.
- **Migration:** 202612310500 (0420 to 0490 are left to other chats; re-checked at merge).
Questions Q-1 to Q-12, slices and screens: [10-accounting.md](../requirements/mahir-parity/10-accounting.md). New questions N-1 to N-4: section 10 (Q-13 to Q-16 in the screen list). Design: [docs/design/mahir-10](../design/mahir-10/). Patterns: [4.4](mahir-4.4-supplier-ledger-contract.md), [ADR-0026](../decisions/ADR-0026-branch-on-new-tables.md). **Money: two separate reviewers.**

## 1. Scope and module
**Built in 10.1:** chart of accounts, year and month lock, hand-written entries with approval and reversal, ledger, entries list, trial balance. The tables already carry what automatic entries need, so 10.3 / 10.4 add no column to them.
**Not touched:** every POS, Inventory and Identity rule or table, except role permissions. No automatic entry is posted in 10.1.
**ADR:** needed. ADR-0027 (next free number; check at merge): new module, double-entry ledger, entries derived from source records (section 5). The Master accepts it with the boundary record below.

**Boundary record draft (for MODULE-BOUNDARIES.md): Accounts**, `backend/src/accounts`, layers as in Inventory.
- Owns: `acc_*` tables, chart, years, month locks, entries, posting rules, statements, checks; routes `/api/accounts/*`; codes `accounts.*`.
- Never writes a POS or Inventory table. Keeps no second supplier, customer or rider balance: the names on its lines are checked against the owners' figures (section 8).
- Reads POS and Inventory only through read views those modules own, SELECT only (pattern `pos_bank_account_read`): POS `pos_accounts_*_read` (10.3), Inventory `inventory_accounts_*_read` (10.4). Read-only foreign keys to `pos_customer`, `pos_rider`, `supplier_master`, `app_user`, `pos_expense_head`, `pos_payment_method`, as 4.4 does for banks.
- POS and Inventory never call Accounts and never wait for it.

## 2. What depends on which answer
The schema is the same for every option.

| Question | What changes |
|---|---|
| Q-1 chart | Rows created at set-up. Fixed by us: groups and system keys (3.1) |
| Q-2 year | Dates of the year rows; a short first year is allowed |
| Q-3 automatic | Which rules of section 6 are switched on. (b) or (c): the event is written by hand, and the accounts concerned accept hand entries |
| Q-4 food cost | (a) rule P11; (b) an extra source kind per sale. P11 then posts only the difference |
| Q-5 handover | Account of rule C9: `OFFICE_CASH` or `OWNER_DRAWINGS`. Note for (b): the receiver can also be a Manager (PKQ-129) |
| Q-7 approval | One function that stamps `needs_decision` |
| Q-8 who sees profit | Who gets `accounts.ledger.view`: a trial balance shows the profit too (section 7) |
| Q-9 purchase tax | Group of `PURCHASE_TAX`: expense or asset |

## 3. Data: `backend/migrations/<number>_accounts_ledger_core.sql`
All tables: `branch_id text NOT NULL` with the ADR-0026 check, `UNIQUE (id, branch_id)` where referenced, composite foreign keys (not to `supplier_master` and `app_user`: `supplier_master` has no branch, for `app_user` the guard checks it), `ON DELETE RESTRICT`, plain-text checks as in 4.4. Money is `numeric(18,2)`. Sketch only; repeated columns are left out.

```sql
acc_account (id, branch_id, code text, name text, active boolean,
  account_group text CHECK (IN ('ASSET','LIABILITY','OWNER','INCOME','FOOD_COST','EXPENSE')),
  system_key text,                         -- NULL = ordinary account
  hand_allowed boolean,                    -- false: only automatic, SORT and OPENING entries
  party_kind text CHECK (IN ('CUSTOMER','SUPPLIER','RIDER','STAFF')),  -- then every line needs that name
  UNIQUE (branch_id, code), UNIQUE (branch_id, name key), UNIQUE (branch_id, system_key))

acc_year (id, branch_id, name, start_date, end_date, status 'OPEN'|'CLOSED', closed_by, closed_at)
acc_month (id, branch_id, year_id, start_date, end_date, status 'OPEN'|'LOCKED', changed_by, changed_at, reason)

acc_doc_counter (branch_id, series 'JV'|'AE', last_number, PRIMARY KEY (branch_id, series))

acc_entry (id, branch_id, series, entry_number,
  kind text CHECK (IN ('EXPENSE','MONEY_IN','TRANSFER','OWNER_DREW','JOURNAL','SORT','OPENING','REVERSAL','AUTO','YEAR_CLOSE')),
  entry_date date, event_date date,        -- they differ only for a late event (5.4)
  narration text, reference text,
  source_kind text, source_id uuid, source_step text, rule_version smallint,   -- AUTO only
  reverses_entry_id uuid,                  -- REVERSAL only
  needs_decision boolean, created_by uuid, created_role text,   -- both NULL only for AUTO
  request_key, request_hash, created_tx xid8, created_at,
  UNIQUE (branch_id, series, entry_number),
  UNIQUE (branch_id, created_by, request_key),
  UNIQUE (branch_id, source_kind, source_id, source_step))      -- one event can never post twice

acc_entry_line (id, branch_id, entry_id, line_no, account_id,
  debit numeric(18,2), credit numeric(18,2),
  customer_id uuid, supplier_id uuid, rider_id uuid, staff_id uuid,
  remark text, rule text,                  -- AUTO: rule id of section 6, e.g. 'C6'
  settles_line_id uuid,                    -- SORT and its reversal: the suspense line it clears
  UNIQUE (entry_id, line_no), CHECK (debit >= 0 AND credit >= 0 AND (debit = 0) <> (credit = 0)),
  CHECK (num_nonnulls(customer_id, supplier_id, rider_id, staff_id) <= 1))

acc_entry_decision (id, branch_id, entry_id UNIQUE, decision 'APPROVED'|'REJECTED', reason, created_by, created_role = 'OWNER', request_key, request_hash, created_at)
acc_entry_file                             -- bill photo; same store, limits and rules as purchase_bill_file
acc_source_skip (branch_id, source_kind, source_id, source_step, reason, created_by, created_at, PRIMARY KEY (first four))
acc_audit (…)                              -- append-only, written by database triggers as supplier_ledger_audit
VIEW acc_entry_state                       -- WAITING, REJECTED, POSTED, REVERSAL_WAITING, REVERSED
VIEW acc_ledger_line                       -- lines of entries that count; the only source of every balance and report
```

### 3.1 Rules the database enforces
1. **Balanced:** a deferred constraint trigger on entry and line checks at commit: at least two lines, Σ debit = Σ credit > 0.
2. **Insert-only:** entry, line, decision, file, skip and audit refuse UPDATE, DELETE and TRUNCATE. A line is inserted only in its entry's own transaction (`created_tx`).
3. **Period:** every insert finds the `acc_month` of `entry_date`, takes it `FOR SHARE`, and refuses a locked month, a closed year or a date without a year. Months are created with their year; years of a branch may not overlap (advisory lock and guard, no new extension).
4. **System accounts:** rules use `system_key`, never a code or name. The key is fixed; a system account cannot be switched off. The owner may rename and renumber it. A group cannot change once the account has a line.
5. **Accounts:** a switched-off account takes no hand-written line. `hand_allowed = false` protects the accounts that mirror another list. An account is never deleted.
6. **Reversal:** exact mirror of a POSTED entry, one live reversal per entry; a rejected one allows a new one. Date: today. An AUTO entry is never reversed by hand: it is corrected at its source.
7. **Decision:** once, Owner only, on an entry with `needs_decision`. `needs_decision` is stamped by the database: Q-7 (a) = the writer is not an Owner; (b) = never.

**System keys** (codes are those of the design; **new** = added to the design after this contract):
`COUNTER_CASH` 1010, `OFFICE_CASH` 1020, `CARD_CLEARING` 1130, `RIDER_CASH` 1140, `CUSTOMERS` 1210, `RIDER_DEBT` **new** 1220, `STOCK` 1310, `CASH_TO_SORT` **new** 1910, `BANK_TO_SORT` **new** 1920, `SUPPLIERS` 2010, `SALES_TAX` 2110, `OWNER_CAPITAL` 3010, `OWNER_DRAWINGS` 3020, `PAST_PROFIT` 3030, `SALES` 4010, `DELIVERY_INCOME` 4020, `DISCOUNT` 4030, `REFUND` 4040, `FOOD_USED` 5010, `WASTAGE` 5020, `PURCHASE_TAX` 6100, `CASH_DIFFERENCE` 6110.
Banks and wallets are ordinary accounts, linked to a payment method in 10.3.

**DEFAULT (Architect):** six fixed groups are a value list, not a table. Two suspense accounts, so that cash and bank items do not hide each other. A staff name is an `app_user`; staff without a login go in the remark until HR exists. The migration seeds permissions only; `POST /setup` creates the chart and first year per branch, because there is no branch table. The down migration refuses once an account exists.

## 4. Concurrency
READ COMMITTED only, as in 4.4. Lock order: month row → advisory lock of the entry or suspense line → counter row.

| Case | What happens |
|---|---|
| Posting against month lock | Posting holds the month `FOR SHARE`; the lock takes it `FOR UPDATE` and then checks its conditions. Whichever is first wins; the other sees the result |
| Month lock conditions | The month is over; no WAITING entry in it; from 10.3 also no unposted event dated in it. So an approval never meets a locked month |
| Approval against month lock | The decision also takes the month `FOR SHARE` and refuses a locked one |
| Numbering | Counter row raised in the entry's transaction, taken last. No gap, no duplicate. A rejected entry keeps its number |
| Two approvals, or approve and reject | Advisory lock per entry and UNIQUE decision: the second gets 409 |
| Two reversals; two sorts of one line | Advisory lock on the entry or suspense line, then re-check. Waiting ones count too, so an item cannot be sorted twice |

## 5. Automatic entries (built in 10.3 / 10.4)
**5.1 Choice: a repeating comparison, not an event queue — DEFAULT (Architect).** The source tables are insert-only or final, so they are the queue. A worker in the API process compares source records with `acc_entry` and `acc_source_skip`, and posts each missing one in its **own transaction**.

Nothing can be lost, because "missing" is computed from the records; nothing can double, because of the unique source key; the counter and day close never wait.
Refused: posting inside POS / Inventory transactions (an accounting fault would stop day close); the existing `outbox_event` as the source (notifications are its one consumer and mark rows processed, and many events here have no row in it).
**5.2 How it runs.** Every minute, at start, and from the "Run now" button. One runner at a time (advisory lock); a second would only meet the unique key. A closed business day is one event (`source_kind = 'POS_DAY'`, id = day id). Supplier and stock events are one each.
**5.3 Missed or failed.** The check page lists every source record without an entry, computed live, with the reason of the last try (`NO_YEAR`, `NOT_LINKED`, `NO_RATE`, `ERROR`). Each run tries all of them again. An event with nothing to post (a day without sales) gets a system skip row. A user may skip only with a reason, shown in the list. An unlinked expense head or method never stops a day: its amount goes to a suspense account.
**5.4 Late events.** `entry_date` = the day of the event. If that month is locked, `entry_date` = today, `event_date` keeps the true day, and the entry is marked "late". The current month cannot be locked, so today is always open. Real case: `purchase_bill.receipt_date` may be a past day.
**5.5 Start day (10.2).** The opening entry stores its cut-off moment. Records dated before the start day **and** written before the cut-off are covered by it. A record written later for an earlier date is posted on the start day.

## 6. Posting rules
### 6.1 Counter: one entry per closed `pos_business_day`, dated `business_date`
Source rows: bills by `pos_bill.business_day_id`; shift records through `pos_shift.business_day_id`; refunds and write-offs by their own `business_day_id`. Records without a day (`pos_cancellation`, `pos_customer_ledger` OPENING) belong to the first day whose `closed_at` is not before their `created_at`.
Account of a method: CASH = `COUNTER_CASH`, CARD = `CARD_CLEARING`, ONLINE and BANK = the account linked to `method_id`, CREDIT = `CUSTOMERS` with the name.

| Rule | Event | Source | Debit | Credit | Note |
|---|---|---|---|---|---|
| C1 | Bill of today's order | `pos_payment.amount`, `method_id`, `customer_id`; `pos_bill.subtotal`, `cancelled_total`, `discount_total`, `delivery_charge`, `tax_amount`, `tax_mode` | Method accounts: each `amount`. `DISCOUNT`: `discount_total` | `SALES`: `subtotal − cancelled_total` (INCLUSIVE: also − `tax_amount`). `DELIVERY_INCOME`. `SALES_TAX`: `tax_amount` | Change is not posted; `amount` is already net of it |
| C2 | Today's order with a rider, no bill at day close | `pos_rider_handover` not `paid_before`, OUT or WRITTEN_OFF: `subtotal`, `cancelled_total`, `discount_total`, `delivery_charge`, `tax_amount`, `amount_due` | `RIDER_CASH` (rider): `amount_due`. `DISCOUNT` | As C1 | The day report also counts it as that day's sale |
| C3 | Rider pays an order of an **earlier** day | `pos_bill.rider_settlement_id`, bill day ≠ `pos_order.business_day_id` | Method accounts: `pos_payment.amount` | `RIDER_CASH` (rider): `total` | Not a sale again. Same-day settlement is C1 |
| C4 | Order of an earlier day cancelled while out | `pos_cancellation` scope ORDER, `refund_id` NULL, handover CANCELLED | Mirror of C2 | Mirror of C2 | Section 8, S-1 |
| C5 | Change to rider / back | `pos_cash_entry` RIDER_CHANGE / RIDER_CHANGE_BACK | `RIDER_CASH` / `COUNTER_CASH` | `COUNTER_CASH` / `RIDER_CASH` | |
| C6 | Rider write-off | `pos_rider_writeoff.orders_total + change_total` | `RIDER_DEBT` (rider) | `RIDER_CASH` (rider) | Not a loss: he owes it until paid (PKQ-70) |
| C7 | Rider pays his debt | `pos_rider_debt_payment.amount` | `COUNTER_CASH` | `RIDER_DEBT` (rider) | |
| C8 | Expense; its correction | `pos_cash_entry` CASH_OUT with `expense_head_id`; CASH_IN with `corrects_entry_id` | Linked expense account / `COUNTER_CASH` | `COUNTER_CASH` / the same expense account | Same shift, so same entry |
| C9 | Handover | CASH_OUT with `handover_to` | `OFFICE_CASH` (Q-5) | `COUNTER_CASH` | Receiver in the remark |
| C10 | Plain Cash out / Cash in | CASH_OUT / CASH_IN without head, receiver or correction | `CASH_TO_SORT` / `COUNTER_CASH` | `COUNTER_CASH` / `CASH_TO_SORT` | One line each with its `reason`, never summed |
| C11 | Credit collection | `pos_credit_collection.amount`, `method_id` | Method account | `CUSTOMERS` (name) | An advance makes his balance negative (PKQ-38) |
| C12 | Customer opening balance after the start | `pos_customer_ledger` OPENING | `CUSTOMERS` (name) | `OWNER_CAPITAL` | An old balance is not income |
| C13 | Refund | `pos_refund.amount`, `tax_amount`; `pos_refund_part.amount`, `payout_kind`, `payment_id` | `REFUND`: `amount − tax_amount`. `SALES_TAX`: `tax_amount` | Per part by **`payout_kind`**: CASH = `COUNTER_CASH`; CREDIT = `CUSTOMERS`; else the account of the original payment's method | Card refunded in cash leaves the drawer; the card money still comes |
| C14 | Opening float | `pos_shift.opening_float` − `counted_cash` of the previous shift at the same `pos_counter_id` | > 0: `COUNTER_CASH` | > 0: `CASH_TO_SORT` | < 0 reversed; 0 = no line. See N-1 |
| C15 | Shift difference | `pos_shift.cash_difference` (counted − expected) | Short: `CASH_DIFFERENCE` | Short: `COUNTER_CASH` | Over: reversed |

C14 exists because the cashier types each float and nothing records what happens to the counted cash after a shift closes. With C14 the balance of `COUNTER_CASH` always equals the last counted cash.

### 6.2 Purchase and stock: one entry per event
| Rule | Event | Source | Date | Debit | Credit |
|---|---|---|---|---|---|
| P1 | Purchase bill | `purchase_bill.bill_total`, `tax_amount` | `receipt_date` | `STOCK`: `bill_total − tax_amount` (after discount, with freight). `PURCHASE_TAX`: `tax_amount` | `SUPPLIERS`: `bill_total` |
| P2 | Paid at receiving, not cheque | `purchase_bill.amount_paid`, `payment_method` | `receipt_date` | `SUPPLIERS` | CASH = `CASH_TO_SORT`; BANK, CARD = `BANK_TO_SORT` (no bank is stored, N-3) |
| P3 | Purchase return | `purchase_return.return_value`, `tax_amount`, `goods_amount`, `discount_amount`; Σ `purchase_return_line.cost_value` | `return_date` | `SUPPLIERS`: `return_value`. `FOOD_USED`: cost − (goods − discount) | `STOCK`: cost, rounded to 2. `PURCHASE_TAX`: `tax_amount` |
| P4 | Payment to supplier counts | `supplier_payment_state.counted_at`, `amount`, `method`; `supplier_payment.bank_method_id` | Day of `counted_at` | `SUPPLIERS` | CASH = `CASH_TO_SORT` (N-2); BANK = the linked bank; CARD = `BANK_TO_SORT` |
| P5 | Supplier gives money back | As P4, `direction = 'FROM_SUPPLIER'` | As P4 | The money account of P4 | `SUPPLIERS` |
| P6 | Cheque cleared | As P4, `method = 'CHEQUE'`; source RECEIVING has no bank | As P4 | `SUPPLIERS` | The linked bank; RECEIVING = `BANK_TO_SORT` |
| P7 | Cheque bounced, or payment rejected | — | — | No entry: it never counted | |
| P8 | Payment reversed | `reversed_at` | Day of `reversed_at` | Mirror of P4 / P5 / P6 | |
| P9 | Supplier opening balance or correction after the start | `supplier_opening_balance` versions: `amount` − previous version | Day of `created_at` | `OWNER_CAPITAL` (we owe more) | `SUPPLIERS`; reversed if less |
| P10 | Wastage approved | `wastage_line.cost` where known, of an APPROVED `wastage_entry` | Day of `decided_at` | `WASTAGE` | `STOCK` |
| P11 | Month-end count | Finalised count of 4.7: value `C`; book = balance of `STOCK` that day | Last day of the month | `FOOD_USED`: book − C | `STOCK`; reversed if below 0 |
| — | Production, extra cost, transfers, daily counts, sales from stock | — | — | No entry | |

- **P3:** a negative difference (rounding) goes to the credit side. A bill line keeps its freight in the cost, but the supplier does not credit it (PKQ-143, 144).
- **P9:** the view `supplier_ledger_line` shows only the newest version, so the Inventory read view must expose all versions.
- **P10:** `cost` uses the last purchase rate or the batch recipe, not the average (5.5); P11 evens it out. Lines without a rate are listed as `NO_RATE`, never posted as zero. Lines covered by a count are posted too: the count moved quantity, not money. **Replaced by PKQ-313 (2026-12-31): lines approved from then on hold the average rate, else the default price; older ones the last purchase rate.** [contract](fix-average-cost-and-item-list-contract.md)
- **P11:** needs a count of every stock place at month end. Without it the month shows no food used, and the statements must say so.
- **`production_batch.extra_cost`** is a costing figure, not money paid. Gas and wages are posted when paid; posting it too would count them twice.

### 6.3 Money without an address: the two suspense accounts
Every plain Cash out or Cash in, float gap, supplier cash payment and payment without a bank is **one open line** on `CASH_TO_SORT` or `BANK_TO_SORT`. The page "Sort karna baqi" lists them, oldest first, until each is cleared by a SORT entry whose line points to it with `settles_line_id`. Part amounts are allowed. A SORT entry follows the approval rule of Q-7.
- **Supplier paid from the counter (PKQ-156):** the cashier's Cash out is a debit, the supplier payment a credit, on the same account. The cash leaves once and the supplier falls once. The page proposes pairs of equal amount within two days; a person confirms.
- **Supplier paid from office cash:** SORT debits `CASH_TO_SORT`, credits `OFFICE_CASH`. With N-2 (a) this step disappears.
- The list counts open lines, not the balance, because two unrelated items can add up to zero.

### 6.4 Worked examples
**A. One day.** Yesterday's count 45,000, float 40,000. Bill: subtotal 10,000, cancelled 1,000, discount 500, delivery 200, 5 % tax on top 435, total 9,135, paid cash 4,000, JazzCash 2,000, card 2,000, credit 1,135. Order out with a rider: 1,500 + 100 + tax 80 = 1,680, change 500. Yesterday's rider order paid in cash 900. Collection in cash 600. Card refund paid in cash 525 (tax 25). Gas 800. Repair 300, corrected. Handover 3,000. Plain Cash out 700. Rider debt paid 200. Shift short 50.

- **Debit 24,190:** Counter cash 6,000; JazzCash 2,000; Card 2,000; Customers 1,135; Rider cash 1,680 + 500; Discount 500; Refund 500; Sales tax 25; Gas 800; Repair 300; Office cash 3,000; Cash to sort 5,000 (float gap) + 700; Cash difference 50.
- **Credit 24,190:** Counter cash 10,875; Sales 10,500; Delivery 300; Sales tax 435 + 80; Customers 600; Rider cash 900; Rider debt 200; Repair 300.
- Check: expected cash 40,175, counted 40,125; 45,000 + 6,000 − 10,875 = 40,125.

**B. Tax inside the price.** Bill 1,160 with 16 % inside: Dr Counter cash 1,160; Cr Sales 1,000, Cr Sales tax 160.
**C. Purchase.** Items 10,000, discount 500, tax 950, freight 300, bill 10,750: Dr Stock 9,800, Dr Purchase tax 950; Cr Suppliers 10,750.
**D. Half returned.** Dr Suppliers 5,225, Dr Food used 150; Cr Stock 4,900, Cr Purchase tax 475. Both sides 5,375.
**E. Supplier paid 3,000 from the counter.** Day: Dr Cash to sort, Cr Counter cash. Payment: Dr Suppliers, Cr Cash to sort. Suspense 0.

## 7. API and permissions
`/api/accounts`, conventions of 4.4 section 5: branch from the session, other branch = 404, money as decimal strings, strict bodies, `Idempotency-Key` on every POST.

| Route | Permission | Errors besides 400 / 404 |
|---|---|---|
| `GET /accounts`, `/accounts/export.csv`; `POST /accounts`; `PATCH /accounts/:id` | view: `ledger.view`, or `entry.record` (names only); write: `chart.manage` | 409 `ACCOUNT_CODE_EXISTS`, `ACCOUNT_NAME_EXISTS`, `ACCOUNT_IN_USE`, `SYSTEM_ACCOUNT` |
| `POST /setup` (chart and first year, once) | `period.reopen` (Owner) | 409 `ALREADY_SET_UP` |
| `GET /years`; `POST /years` | `ledger.view`; `period.lock` | 409 `YEAR_OVERLAP` |
| `POST /months/:id/lock`; `/reopen` (reason) | `period.lock`; `period.reopen` | 409 `MONTH_NOT_OVER`, `MONTH_HAS_WAITING`, `MONTH_STATE_CHANGED`, `YEAR_CLOSED` |
| `POST /entries` `{ kind, entry_date, narration, reference?, lines[] }` | `entry.record` | 409 `MONTH_LOCKED`, `NO_YEAR`, `ACCOUNT_INACTIVE`, `ACCOUNT_NOT_BY_HAND`; 400 `ENTRY_NOT_BALANCED`, `PARTY_REQUIRED` |
| `POST /entries/:id/files`; `GET` the same | as the entry | limits of the 4.2 bill files |
| `GET /entries`, `/entries/:id`, `/entries/export.csv` | `ledger.view`: all; only `entry.record`: own | |
| `POST /entries/:id/decision` | `entry.approve` | 409 `ENTRY_NOT_WAITING`, `MONTH_LOCKED` |
| `POST /entries/:id/reversal` (reason) | `entry.record` | 409 `ENTRY_NOT_POSTED`, `REVERSAL_EXISTS`, `ENTRY_IS_AUTOMATIC` |
| `GET /ledger`, `/trial-balance` and their CSV | `ledger.view` | 400 `REPORT_TOO_LARGE` |
| 10.3: `GET /to-sort`, `POST /to-sort/entries`, `GET /checks`, `POST /posting/run`, `POST /posting/skip`, links of heads and methods | `ledger.view`; writing: `entry.record`; run, skip, links: `chart.manage` | 409 `ALREADY_SORTED` |

**New codes: all need the owner's OK.** Proposed defaults:

| Code (`accounts.` + …) | Owner | Accountant | Manager | Others |
|---|---|---|---|---|
| `entry.record` | ✔ | ✔ (Q-7) | ✔ (Q-7), own entries only | – |
| `ledger.view` | ✔ | ✔ if Q-8 (a) | – (N-4) | – |
| `chart.manage`, `period.lock` | ✔ | – (Owner may give it) | – | – |
| `entry.approve`, `period.reopen` | Owner-only, never grantable | | | |

- `ledger.view` shows sales, profit and stock value. With Q-8 (b) the Accountant cannot have it, and could then only write entries. This consequence must be told with Q-8.
- Customer names on lines need `customer.view`, which the Accountant does not have (PKQ-165); without it the ledger shows "Customer" and no name.
- Update: `permissions.ts` catalog and starting codes, `role_permission` seed, frontend `test/permissions.ts`, "Who can do what" (7.2), generated `docs/reference/*`, `runtime-grants.sql`. Custom roles (7.1) get no new code by themselves: the Owner ticks it.

## 8. Checks page (10.3 / 10.4)
Recomputed live, never stored. Any difference is shown in red with its amount.

| # | Ledger | Must equal |
|---|---|---|
| S-1 | Lines C1 and C2 of a day: sales + delivery + tax − discount | Day report `R1_sales.sales_total` of that day. C4 is shown apart: an order cancelled after its day closed is taken off no day report today |
| S-2 | `COUNTER_CASH` after a closed day | Σ over counters of the last shift's `counted_cash` |
| S-3 | Method accounts, movement of a day | `R2_methods` + `R2_collections` − `R2_refunds` by `payout_kind` |
| S-4 | `RIDER_CASH`, `RIDER_DEBT` per rider | `R4_riders`: `orders_due + change_out`, `debt` |
| S-5 | `CUSTOMERS` per customer | Last `pos_customer_ledger.balance_after` at `closed_at` |
| S-6 | `SUPPLIERS` per supplier | Σ `supplier_ledger_line.balance_delta`. A past day can differ only by entries marked "late" |
| S-7 | `CASH_TO_SORT`, `BANK_TO_SORT` | Σ of their open lines |
| S-8 | All | Σ debit = Σ credit; source records without entry or skip = 0 |

## 9. Acceptance and tests for 10.1
1. An unbalanced, one-line or zero entry is refused by the service and by direct SQL as the runtime role.
2. No role can update, delete or truncate an entry, line, decision or audit row, nor add a line to an old entry.
3. Accountant and Manager entries change no balance until the Owner approves; the Owner's own counts at once; a rejected one never counts (Q-7 a; the (b) variant is one function test).
4. Reversal restores every balance; both entries stay; a second live one is refused, also in parallel.
5. Locked month, closed year, no year: entry, approval and reversal refused. Lock refused with a waiting entry or for the current month. Reopen: Owner only, with reason, audited.
6. Races on real PostgreSQL: post against lock, two approvals, approve against reject, two reversals, 20 parallel entries give 20 numbers without a gap.
7. Renaming or renumbering a system account changes no behaviour; switching it off, changing its key or group is refused.
8. The same `source_kind`, `source_id`, `source_step` twice: the second is refused.
9. Trial balance: both sides equal for any dates; opening + movement = closing; equals the ledger per account.
10. Other branch: 404 everywhere; a line cannot name another branch's account, customer or rider. Every route: 403 without its code; Manager sees only own entries. Same key = one entry.
11. Migration: fresh, re-run, upgrade from main's highest, grants, down refused with data. Screens compared with the design.

For 10.3 / 10.4: examples A to E as tests, every rule C1 to P11 alone, checks S-1 to S-8 after a mixed week, a failing worker that never delays day close, two workers at once.
**Old tests that must pass unchanged:** all of POS, Inventory and 4.4. Legitimately changed: permission catalog and role matrix tests, sidebar snapshots, generated reference documents.
**Migration number:** above main's highest at merge. 202612310420 and 202612310430 are taken by 4.4 C and 4.5. Never run on `erp_local` without the owner's approval.

## 10. Open for the owner (new; the Master words and numbers them)
- **N-1 Counted cash after the shift closes.** Only a handover **during** the shift is recorded (PKQ-129). (a) Recommended: the cashier hands over before closing and leaves only the next float; (b) somebody takes it afterwards; then who, and where is it written? Until answered the gap shows in "Sort karna baqi" (C14). Stops nothing in 10.1; needed for 10.3.
- **N-2 Supplier paid in cash.** (a) Recommended: the payment and receiving forms ask "Counter or Office cash?"; Counter goes to suspense and meets the Cash out, Office goes straight out of office cash; (b) no question, every such payment is sorted by hand. Needed for 10.4; adds a field to 4.4 / 4.2 forms.
- **N-3 Which bank?** Receiving with Bank, Card or Cheque, and a supplier payment by Card, store no bank. (a) Recommended: ask it on the form; (b) sort by hand. Needed for 10.4.
- **N-4 Manager.** (a) Recommended: writes entries and sees only his own; (b) also sees ledger and trial balance, and with them the profit. Needed for 10.1; asked with Q-7 and Q-8.

## 11. As built (slice 10.1, backend)
Deviations from the text above, and choices it left open. Nothing here is a new business rule; the points marked OPEN wait for the Master.

- **Paths.** The routes of section 7 are under `/api/accounts`: `/api/accounts/accounts`, `/setup`, `/years`, `/months/:id/lock|reopen`, `/entries…`, `/ledger`, `/trial-balance`; the CSV files are `…/export.csv`. Shapes: `backend/src/accounts/domain/ledger.ts`.
- **Extra error codes:** 409 `NOT_SET_UP` (account or year before the set-up), 400 `YEAR_NOT_NEXT` (a gap after the last year), 409 `ENTRY_IS_REVERSAL`, 404 `ACCOUNT_NOT_FOUND`, `ENTRY_NOT_FOUND`, `MONTH_NOT_FOUND`, `PARTY_NOT_FOUND`. A closed year answers 409 `YEAR_CLOSED` also for an entry, a decision and a reversal. Voucher photos answer the `BILL_FILE_*` codes of 4.2 (same code and store).
- **Idempotency-Key** is required on every POST. A stored answer is replayed for an entry, a decision, a reversal and a file. Set-up, a year, an account and a month lock have no request column in section 3: a retry meets the state (`ALREADY_SET_UP`, `YEAR_OVERLAP`, `ACCOUNT_CODE_EXISTS`, `MONTH_STATE_CHANGED`).
- **Who reads what.** `GET /accounts` also for `accounts.chart.manage`, `GET /years` also for `accounts.period.lock` (a person given only that code must see what he manages). A Manager without `accounts.ledger.view` can reverse and add a photo only to his own entries (he cannot see the others).
- **Manager's starting codes.** Until now the Manager started with every grantable code; `MANAGER_NOT_STARTING_CODES` (permissions.ts) now lists `accounts.ledger.view`, `accounts.chart.manage`, `accounts.period.lock`. The tests of the role seeds were changed for it.
- **Database.** Accounts has its own `acc_actor_role` and `acc_reject_mutation` (no function of another module is called). The database gives the entry number in the entry guard (counter row last). Kinds `SORT`, `OPENING`, `YEAR_CLOSE` are refused until their slices; an `AUTO` entry can be written only by the schema owner in 10.1 (no runtime grant on the source columns). A reversal is checked at commit to be the exact mirror. Names are unique by `lower(name)`.
- **Names on lines.** A line names a customer, supplier, rider or staff member exactly when its account has that `party_kind`. Only the four accounts that mirror a list have one, and they take no hand-written line, so no hand-written entry carries a name in 10.1; the ledger's name filter comes with 10.3.
- **Chart.** 38 accounts of the design; `2110` is named "Sales tax", `4030` "Discount"; `1110` "Bank" and `1120` "JazzCash / Easypaisa" are ordinary accounts. `hand_allowed` follows the design's "Kaun likhta hai". A new account is always an ordinary one (by hand, no name list).
- **Shared code.** The bill file routes moved unchanged to `platform/files/file-routes.ts`; Inventory's purchase bill routes call them. Three old migration tests that step every migration down and up got an explicit 60 s timeout.
- **After the review (QA and Security, 2026-12-24).** `acc_doc_counter` has its own guard: a new row starts at 1 and a change is exactly + 1 on the same branch and series, for every role; delete and truncate stay refused. Accounts imports nothing from `backend/src/inventory`: paging, the page and CSV replies, the rupees schema and the acting user's row moved unchanged to `platform/validation`, `platform/http` and `platform/db` (Inventory re-exports them), and Accounts opens its transactions with Platform's `inTransaction`. When main's cleanup after the health check was merged in, the CSV reply became main's one `http/send-csv.ts` and the paisa arithmetic of the balance check main's `platform/text/money.ts` (no copy in Platform's paging replies or in Accounts). The ledger's Tafseel cell breaks a long word inside its column. Every test that steps all later migrations down has a 120 s timeout (32 tests in 24 files; assertions unchanged).
- **OPEN (Master):** (1) `1230 Staff ka advance` has no `party_kind`, because a staff member without a login could not be named; `staff_id` is therefore unused until an account asks for it. (2) `PURCHASE_TAX` is seeded in the expense group as in the design; Q-9 (b) would need it among the assets, and the group of a system account cannot be changed through the API. (3) An entry may be dated in the future, inside an open month: section 3 does not forbid it. (4) The kind of a hand-written entry (EXPENSE, MONEY_IN, TRANSFER, OWNER_DREW, JOURNAL) is a label; the database does not check which groups its lines use. (5) A reversal cannot be reversed. (6) A switched-off account still takes the reversal of an entry posted to it. (7) Frontend `test/permissions.ts`, the "Who can do what" screen and the sidebar are not touched by this backend slice.

### 11.1 As built (slice 10.1, frontend)
Screens `frontend/src/features/accounts`: `/accounts/entries` (Hath se entry), `/accounts/ledger`, `/accounts/trial-balance`, `/accounts/chart`, `/accounts/years`; sidebar group "Accounting". Differences from the pictures, none a new business rule:

- **Chart, "Kaun likhta hai":** only "Khud" and "Hath se". The API has `hand_allowed` only; the picture's third value "Khud + hath se" cannot be told from it (contract gap, wanted with the links of 10.3). "Badlein" per row is added for `accounts.chart.manage`.
- **Years:** no "Saal band karein" (no route in 10.1). "Agla saal banayein" (`POST /years`, start = the day after the last year) and the first-time form (month and year; start date = its first day) are added. An open month that cannot be locked says why (`over`, `waiting_entries`).
- **Entry form, OPEN (Master):** the picture draws only Kharcha. The fields of the other three simple tabs and the accounts each list offers are the builder's DEFAULT: Kharcha = expense account and an asset account; Paisa aaya = an asset account and an income, owner or liability account; Cash / bank = two asset accounts; Owner ne nikala = the `OWNER_DRAWINGS` account and an asset account. The server checks none of this (section 11, OPEN 4); Journal offers every active account written by hand.
- **Entries list:** a "Halat" filter, an actions column (OK karein, Radd, Ulti entry by the server's `allowed`), the entry's own dialog (`?open=`), and CSV / print for `accounts.ledger.view`.
- **Ledger and trial balance:** a credit balance is shown with a minus sign (the server's sign); the middle columns of the trial balance are named after the month only when the dates are one whole month, else "Muddat Dr / Cr". Before the set-up every screen says so and sends the Owner to "Saal aur mahine".
- **Shared code:** `useAnswer`, `useCsvDownload`, `ExportButtons` (4.4) and `BillFiles` / `uploadBillFiles` (4.2) take the other module's error texts or routes as an optional argument; their defaults are unchanged.
