# Month close: warning for unpaid Due orders, and the Checks column "Due orders"

Authority: owner PKQ-265, PKQ-266 (2027-01-01), design board 20 (`docs/design/mahir-10/MonthDue`). Modules: Accounts, one read function of POS, screens of Accounts, one line of the Counter. Branch `fix/month-close-due-orders-warning`.
DEFAULT = a technical choice made here, told to the owner, open to change. It shows money and adds a money check: two reviewers.

## 1. Decisions
| # | Decision | Why |
|---|---|---|
| M-1 | **No migration.** 202612310940 stays unused. No grant, permission or dependency | `pos_accounts_opening_read` (0720, patched by 0850) already gives `DUE_ORDERS` at the end of any date; the runtime role may run it and read every table needed |
| M-2 | The warning is read only. `POST /months/:id/lock`, `acc_close_month` and `can_lock` do not know it | owner: the month can still be closed, no tick, no Owner condition |
| M-3 | Its list and amounts are those of the Due orders screen: same function, same `due` | one truth; two queries would drift |
| M-4 | In the list: in Due now (`in_due_since` set, so not paid, not cancelled whole, not taken out) and the order's `business_date <= month.end_date` | owner point 1. The business day, not the clock: an order of 1:00 at night belongs to the day before |
| M-5 | Not in it: unpaid orders without the Due button, bills still with a rider, credit bills and opening balances, which the Due screen also lists on other tabs | owner: "Due orders" |

## 2. The comparison: what was proved
Ledger side: Σ(debit − credit) of account `DUE_ORDERS` up to the date, from saved entries. Other side: `pos_accounts_opening_read` at the end of the date, worked out again from `pos_order_due`, bills and cancellations.
Walked through the API on a throwaway PostgreSQL database (tax 10 % cash, 5 % digital; 330 each), compared again after every step:

| Case | Result |
|---|---|
| Books start with two Due orders; one paid later by card, one cancelled whole later | equal on every date |
| Order of the day, paid later in cash, by card (digital total 315) or on credit | equal; the account falls by the fixed 330, the tax difference has its own line |
| Taken out of Due (only while its own day is open) | on neither side |
| From a rider to Due, the same day and a day later | equal (rule C16) |
| Cancelled whole on a later day, also while no day is open | equal; counted with the next close |
| Paid out of Due, then sent with a rider | on neither side |
| Put in Due on a day still open | in the Due list, not yet in the account nor in the function: equal. So the function, **never the list of now**, is the other side |
| Day closed, entry not written yet | 1,980 against 1,650: must not be compared. The present rule does that (`comparableDates`, null) |
| Two business days of one date | equal, on the last one |
| After the last close | account = function = sum of the Due list |
| Another branch | nothing |

It catches: a ledger line lost (660 became 330), a bill or cancellation changed afterwards (source 990), the Due row's amount changed (661).
It does not catch an amount that is wrong in the Due row from the start, or an order total changed past the guards: both sides use the Due row's fixed amount. The guards of 0850 stop that, and a test holds list = account (T-4).
Account 1240 exists in every chart: 0850 added it, the chart seed has it. Without a chart the answer is 409 `NOT_SET_UP`, as today. An account missing all the same reads as 0 and turns red, which is right.

## 3. API
`GET /api/accounts/months/:id/close-preview` (`accounts.period.lock`, unchanged), one more field, always there:
```ts
due_orders: {
  count: number;            // 0 = no section
  total: string;            // '4850.00'; exact sum of rows[].due
  rows: {                   // business_date, then order_number; every row, no limit
    order_id: string; order_number: number; business_date: string;   // 'YYYY-MM-DD'
    customer_name: string | null; customer_phone: string | null;     // null = hidden, section 4
    due_by_name: string | null; due: string;
  }[];
}
```
- POS: new `readDueOrdersUpTo(client, branchId, endDate)` in `pos/application/accounts-read-contract.ts`, called inside the preview's snapshot. It uses `readUnpaidDues` with an option "only in Due" (inner condition `od.id IS NOT NULL`, own statement name) and the order's `business_date`. Name and phone by the screen's rule (the customer's record, else the order's, else the Due row's): take that rule out of `readDueItems` into a shared function, do not copy it. Answers of `/api/pos/due-orders*` stay byte for byte the same.
- Sum in whole paisa (`platform/text/money.ts`), never floats.
- Blocked, locked or before the books (`figures: null`): filled in the same way. A day of the month still open is included; `MONTH_HAS_UNPOSTED` already blocks there.

`GET /api/accounts/checks?month=` (`accounts.ledger.view`): `CheckedDay` gets `due_orders: Compared | null` (`{ ledger, source, difference }`). A total, no names: the account's lines name no order.
- null when the other balances are null (day without entry, or not the last day of its date). Counts in `differences` and `all_equal`.
- `counter.ts`: `DUE_ORDERS` in `BalanceKey` and in the parts of `balances`, whose `party_id` and `party_name` may be null. `counter-sql.ts`: in `BALANCE_KEYS`. No new query.
- CSV: column `Due orders` right after `Customers`.

## 4. Who sees what
- Name and phone only with **both** `customer.view` and `pos.order.view`, the permissions of the Due list (`DUE_ORDERS_VIEW`); otherwise null, set by the service before the answer leaves. Count, total, day, order number, amount and who put it in Due are always there.
- Link "Due orders kholein": shown with the same two permissions. Address `/pos?view=due`. `PosPage` reads it once as its first view, when `canViewCustomers`; anything else opens the Counter as today. No order id or name in the address.

## 5. Screens
`MonthClose.tsx`, under the food cost (and under "ginti poori nahi" and "stock jis ka rate nahi" when they are there), before the last sentence; looks like the section `month-uncounted`:
- Heading "3 Due orders ke paise abhi baqi hain: Rs 4,850" ("1 Due order ke paise ..."). Columns Order ka din, Order (`#1042`), Naam, Phone, Due mein kis ne dala, Baqi Rs; last row "Kul". No phone: empty.
- Text of the design, then the link. When this login cannot close the month now (`blocked_by`, a place not counted and not the Owner, a copy of the server) the sentence "Mahina phir bhi band ho sakta hai." is left out, because it would be false (DEFAULT). `status` LOCKED: no section.
- `count` 0: no section. The button, `refusal`, the tick and the request key do not change.
- Names hidden: "Customers ke naam yahan nahi dikhte: aap ke login ko customers dekhne ki ijazat nahi." (words of Checks).
- Long list: the rows scroll in their own box (about ten visible, reachable by keyboard); heading, total, text and link stay outside it, so the total is always seen (DEFAULT). The dialog is `medium` (640 px) and the table needs 680: `wide` when the section is there, sideways scroll on a phone.

Checks: column `due_orders`, "Due orders", after Customers in `CHECK_COLUMNS` (before Suppliers, so `COUNTER_COLUMNS` stays right); `cellOf` like `counter_cash`; in `RUNNING` with `totalOf`, so one lasting difference counts once. Detail: `TwoFigures`, "Due orders ka paisa, din ke aakhir mein", row "Due orders ki list mein". The print takes it from `CHECK_COLUMNS`. Widen the table's minimum width.

## 6. Acceptance criteria and tests
Dates come from the product's own today (`addDays(today, n)`, `accountsDays`, `salesDays`; screens: `pinToday`, `shortDays`, `test/dates.ts`). They must hold on 1 January, on the 1st of a month, and when two days fall in two months.

| # | Criterion | Test |
|---|---|---|
| T-1 | Orders of the month and earlier are listed; the next month's is not; exact count, total, order of rows | integration |
| T-2 | Paid, cancelled whole, taken out, plain unpaid, out with a rider, credit bill: not listed | integration |
| T-3 | The month closes with Due orders open, by a login without the Owner's right and with an empty body. They stay in Due; paid next month, the money is in that month's entry and the closed month's lines and figures stay the same | integration |
| T-4 | The cases of section 2 give `difference` 0.00 each day; at the end account = preview total = sum of the Due screen's orders | integration |
| T-5 | A Due line taken out of the ledger (as schema owner): red on that day and later ones, `all_equal` false | integration |
| T-6 | Login without `customer.view`, and one without `pos.order.view`: name and phone null, the rest the same | integration, unit |
| T-7 | Another branch's Due orders in neither answer; its month id is 404 | integration |
| T-8 | 200 Due orders: 200 rows, exact total, preview under 1 s on the test machine | integration |
| T-9 | No Due order: `{ count: 0, total: '0.00', rows: [] }`. Month before the books, blocked and locked month: filled | integration |
| T-10 | `buildChecks`: equal, different, null while a day waits, last day of a date only; CSV heading and cell | unit |
| T-11 | Section, its total and words; button enabled; no section at 0 or LOCKED; blocked: without that sentence; no link and the note without the rights; 200 rows | frontend |
| T-12 | Checks: cell red, detail, a lasting difference counted once, print; `/pos?view=due` opens Due orders, and the Counter as today without the right | frontend |

Mutations that must fail a test: `<=` to `<` at the month's end, or the boundary left out; `created_at` in place of the business date; "only in Due" left out; `branch_id` left out; names sent without one of the two rights; `DUE_ORDERS` out of `BALANCE_KEYS`; the list of now as the source; `due_orders` out of the count of differences; `due_orders` out of `RUNNING`; Due orders added to `blocked_by`, to `can_lock` or to the button's `disabled`.

## 7. Not touched
Migrations, `runtime-grants.sql`, posting rules, when and where a payment counts, the lock and reopening, the saved month figures, the Due orders screen and its API, Day close, the dashboard.

Old tests that must pass: `ui-counter-7-due-orders`, `mahir-2-part-b`, `mahir-10.2-*`, `mahir-10.3-*`, `mahir-10.4b-*`, `mahir-11.3-*`; frontend `Accounts`, `CounterEntries`, `OpeningBalances`, `PurchaseStockEntries`, `DueButton`, `PosOrderListsB`. Only these may change: the CSV heading and rows pinned in `mahir-10.3-counter-entries.test.ts` and `mahir-10.4b-stock-entries.test.ts`, and fixtures that need the two new fields. Then the full suites once, at the end.
Recovery: put the old code back; no data is written. Backend and screens go out together.

## 8. Record
Built in bd9486d8 and 9eefefef. Two reviewers on exactly 9eefefef: Security PASS WITH NOTES, QA PASS WITH NOTES (one MINOR: the new test did not hold in July; fixed). Also fixed after them: the sentence above for a login that cannot close, the line over "Kul" while the list scrolls, a test for an order taken out of Due and put in again. Left: with a place not counted the section lies below the first view (the owner is asked for a one-line notice at the top). Older tests of 10.3 and 10.4b do not hold in July either: own task.
