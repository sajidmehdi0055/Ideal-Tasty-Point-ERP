# Mahir parity slice 4.4 — Supplier ledger: balance, payments, statement, Accountant role (Part A)

Status: Approved for build (owner "ok", 2026-12-21 00:05 PKT). Rules: PKQ-155..168 in [OWNER-QUESTIONS.md](OWNER-QUESTIONS.md), [screen list](../requirements/mahir-parity/4.4-supplier-ledger-payments.md). Pictures: `docs/design/mahir-4.4/*.dc.html`. Patterns: [4.2](mahir-4.2-purchase-bill-contract.md), [4.3](mahir-4.3-purchase-demand-return-contract.md), [5.5](mahir-5.5-wastage-contract.md).
Module: Inventory (purchasing), with Identity (role, codes), POS (bank read contract, day report access), Notifications. **Money: two separate reviewers.**

## 1. Scope

**Built (Part A):** supplier payments (to / from the supplier), Owner approval (list or password), cheque clearing, reversal, opening balance, supplier balances, statement, CSV, role ACCOUNTANT, new wording of Purchase bills.
**Not touched:** receiving and who may do it (PKQ-168), `purchase_bill` / `purchase_return` rows and formulas, shifts, drawer, Cash in / out (PKQ-156), item cost, PO, POS orders. No payment → bill link (PKQ-157). No live (SSE) rows: lists refetch after an action and on focus.
**Later parts:** section 9.

## 2. Decisions (DEFAULT = Architect / Master, not asked)

| # | Rule | Status |
|---|---|---|
| D-1 | A payment **counts** when its last needed step is done: written by the Owner, or approved by the Owner; a CHEQUE also needs "cleared". Both directions follow the same rule | PKQ-155, 158; money-back cheque DEFAULT |
| D-2 | On the statement a payment stands on **the day it began to count** (approval / clearing day), with "written 15 Dec" in the details when different. So an old balance never changes after it was printed | DEFAULT (design: cheque "Clear: 16 Dec") |
| D-3 | Cheque given at receiving: waits to clear, no Owner approval, source `RECEIVING` in the payments list. **Cheque bills saved before this migration: nothing is rewritten**; with no cheque event yet they show as "cheque to clear" and an Owner / Manager / Accountant marks them once | PKQ-167, 168; old bills DEFAULT |
| D-4 | Reversal: only of a supplier payment that counts; one live (waiting or counted) per payment; a rejected one allows a new one. It has no own number: it shows as "Reversal of SP-000015". A waiting payment is rejected, a pending cheque is bounced, neither is reversed | confirmed + DEFAULT |
| D-5 | Opening balance: every 4.2+ bill counts. To rule out double counting the as-of date may not be after the supplier's **first bill or payment** in the software (nor after today); the form says "balance before the first bill in the software". Always the first statement line. A correction is a new version (amount 0 allowed), old versions kept | PKQ-159; date rule DEFAULT |
| D-6 | Inactive supplier: no new payment in either direction (Q-029). Approval, clearing, reversal, opening balance and statement still work | DEFAULT |
| D-7 | CARD: reference optional, no bank. CASH: neither. BANK / CHEQUE: both required; the bank name is kept as it was that day | confirmed + DEFAULT |
| D-8 | Paying more than the balance is allowed (advance; the balance goes below zero = supplier owes us); the form shows the result, it does not block | PKQ-157 consequence |
| D-9 | The writer of a payment sees the result in the list. The notification module addresses people by permission only, so no personal "approved" notice is built | DEFAULT (no new mechanism) |

## 3. One source of figures

View `supplier_payment_state` gives every payment's state; view `supplier_ledger_line` gives every line of the balance. **Balance = Σ `balance_delta`**; list, tiles, statement, CSV and form total read only these views. No arithmetic on balances in TypeScript or in the frontend. Statement order: `(kind_order = 0) DESC, entry_date, happened_at, kind_order, source_id`. Returns are the stored `purchase_return.return_value` (what `returnedBySql` sums); a test asserts equal sums.
States: `WAITING_APPROVAL`, `REJECTED`, `CHEQUE_TO_CLEAR`, `BOUNCED`, `COUNTED`, `REVERSAL_WAITING` (still counts), `REVERSED`.

## 4. Data — `backend/migrations/202612310390_inventory_supplier_ledger.sql` (built, proven)

Tables, all insert-only: `supplier_payment`, `supplier_payment_reversal`, `supplier_payment_decision`, `supplier_cheque_event`, `supplier_opening_balance`, `supplier_ledger_audit`. Views: the two above and `pos_bank_account_read` (POS-owned). Number kind `SUPPLIER_PAYMENT`; notification entity type `SUPPLIER_PAYMENT`; ACCOUNTANT in every role CHECK; permission seeds.
For the backend: the **database writes the audit row itself** (the application writes none and cannot). Stamped by triggers: dates, roles, `bank_name`, `version_no`, `supplier_id` on child rows. A password approval is a decision row with `via_password = true`, no request key, in the transaction of its payment / reversal. Guards raise the codes of section 5 as a message prefix; the service checks first, the guard is the backstop (map the prefix, never return the raw text). READ COMMITTED only.
Down refuses once any 4.4 record, SP number, Accountant user or override exists. Recovery: fix forward, or restore the backup taken before the upgrade. Deploy: stop API, backup, migrate, re-run `runtime-grants.sql`, start.

## 5. API — `/api/inventory`

Branch from the session; another branch's id = 404. Money = decimal strings, 2 places. Dates `YYYY-MM-DD`. Strict bodies. **Every POST needs `Idempotency-Key`** (400 `INVALID_IDEMPOTENCY_KEY`; same key + same body (hash without the password) → the first record's present view, no password needed; other body → 409 `IDEMPOTENCY_CONFLICT`). `approver` = `{ username, password }`. `by` fields are display names.

**Shapes**
- `PaymentRow { source: 'PAYMENT'|'RECEIVING', id, number ('SP-000012' | 'GR-000139'), direction: 'TO_SUPPLIER'|'FROM_SUPPLIER', supplier: { id, name }, amount, method, bank_name, reference, note, date, created_by_name, created_role, created_at, state, counted_on: date|null, decision: { outcome: 'APPROVED'|'REJECTED', reason, by, at, via_password }|null, cheque: { outcome: 'CLEARED'|'BOUNCED', reason, by, at }|null, reversal: { id, reason, by, at, reversed_at|null }|null, allowed: { decide, decide_reversal, cheque, reverse } }` (`allowed` booleans: caller's permission and state together; RECEIVING: `id` = bill id, plus `receipt_id`)
- `PaymentView` = `PaymentRow` + `rejected_reversals: [{ reason, by, at, decision_reason, decided_by, decided_at }]`

| Route | Permission | Request → answer; errors |
|---|---|---|
| `GET /supplier-payments/options` | `supplier.payment.record` | → `{ suppliers: [{ id, name }] (active, no contact), banks: [{ id, name, account_last4 }] (active), today }` |
| `GET /supplier-balances/:supplierId/total` | `supplier.balance.total` or `supplier.balance.view` | → `{ balance }` and nothing else; 404 `SUPPLIER_NOT_FOUND` |
| `POST /supplier-payments` | `supplier.payment.record` | `{ direction, supplier_id, amount (> 0, ≤ 2 decimals), method, bank_id?, reference? (1–60), note? (≤ 500), approver? }` → 201 `PaymentView`. 400 `INVALID_SUPPLIER_PAYMENT` (`reason`: `BANK_REQUIRED`, `REFERENCE_REQUIRED`, `BANK_NOT_ALLOWED`, `REFERENCE_NOT_ALLOWED`, `BANK_INVALID`); 404 `SUPPLIER_NOT_FOUND`; 409 `SUPPLIER_INACTIVE`; approver errors below |
| `GET /supplier-payments` | `.view`: all; only `.record`: own `PAYMENT` rows | `?search= (number, supplier, reference) &supplier_id &state= (one state, or `OPEN` = waiting payment / reversal / cheque) &method &date_from &date_to &limit &cursor &summary=true` → page (`X-Next-Cursor`), newest first; `X-Supplier-Payment-Summary: { waiting: { count, amount }, cheques: { count, amount }, month: { count, amount } }` (month = counted this month, to suppliers, not reversed; summary only with `.view`) |
| `GET /supplier-payments/export.csv` | `supplier.payment.view` | same filters; 400 `SUPPLIER_EXPORT_TOO_LARGE` (> 5000, `max_rows`) |
| `GET /supplier-payments/:id` | as the list (not own → 404) | → `PaymentView`; 404 `SUPPLIER_PAYMENT_NOT_FOUND` |
| `POST /supplier-payments/:id/decision` | `supplier.payment.approve` (Owner) | `{ decision: 'APPROVE'|'REJECT', reason? (required on REJECT, refused on APPROVE) }` → 200 view; 409 `SUPPLIER_PAYMENT_NOT_WAITING` |
| `POST /supplier-payments/:id/reversal` | `supplier.payment.reverse` | `{ reason (1–500), approver? }` → 201 view; 409 `SUPPLIER_PAYMENT_NOT_COUNTED`, `SUPPLIER_PAYMENT_REVERSAL_EXISTS` |
| `POST /supplier-payments/:id/reversal/:reversalId/decision` | `supplier.payment.approve` | as decision |
| `POST /supplier-payments/:id/cheque` and `POST /supplier-payments/receiving/:billId/cheque` | `supplier.payment.clear` | `{ outcome: 'CLEARED'|'BOUNCED', reason? (required on BOUNCED, refused on CLEARED) }` → 200 view; 404; 409 `SUPPLIER_CHEQUE_NOT_WAITING` |
| `GET /supplier-balances` | `supplier.balance.view` | `?filter=WITH_BALANCE (default) \| ALL \| OWES_US &type=CASH\|CREDIT &search=` → `{ totals: { we_owe, we_owe_count, they_owe, they_owe_count, waiting: { count, amount }, cheques: { count, amount } }, rows: [{ supplier: { id, name, type, active }, balance, last_bill: { date, amount }\|null, last_payment: { date, method, amount }\|null, waiting: { count, amount }, cheques: { count, amount } }], rows_balance }`; biggest balance first. Totals = whole branch, filters do not change them; `rows_balance` = sum of the rows shown. Last payment = newest counted money to the supplier, given at receiving included, reversed left out |
| `GET /supplier-balances/export.csv` | same | same filters |
| `GET /supplier-balances/:supplierId/statement` | same | `?date_from &date_to &kind=BILL\|PAYMENT\|RETURN` → `{ supplier: { id, name, type, active }, brought_forward: { date, balance }\|null (only with date_from), lines: [{ kind: 'OPENING'\|'BILL'\|'PAID_AT_RECEIVING'\|'RETURN'\|'PAYMENT'\|'REVERSAL', date, number, details, receipt_id?, up: string\|null, down: string\|null, balance }], totals: { up, down }, closing_balance, current_balance, pending: [PaymentRow], balance_if_all_count, opening: { version_no, amount, as_of_date }\|null }`. `kind` hides lines only, the running balance stays true. 400 `STATEMENT_TOO_LARGE` (> 5000 lines); 404 `SUPPLIER_NOT_FOUND` |
| `GET /supplier-balances/:supplierId/statement.csv` | same | same; ends with the pending entries under their own heading row |
| `GET /supplier-balances/:supplierId/opening` | `supplier.balance.view` | → `{ first_entry_date\|null, versions: [{ version_no, amount, as_of_date, note, reason, by, at }] }` newest first |
| `POST /supplier-balances/:supplierId/opening` | `supplier.opening.manage` (Owner) | `{ side: 'WE_OWE'\|'SUPPLIER_OWES', amount (first: > 0; correction: ≥ 0), as_of_date, note?, expected_version (0 = first), reason? (required from the 2nd) }` → 201 as GET; 409 `OPENING_CHANGED` (other version now), 409 `OPENING_AFTER_FIRST_ENTRY` (`first_entry_date`), 400 `OPENING_DATE_IN_FUTURE` |

**Approver** (existing Identity `verifyApprover`: same throttle, lockout, audit): permission `supplier.payment.approve`, new purpose `SUPPLIER_PAYMENT`, audit detail `supplier_id`. Errors unchanged: 400 `APPROVER_NOT_NEEDED` (caller is an Owner), 409 `APPROVER_PASSWORD_REQUIRED`, 403 `APPROVER_NOT_ACCEPTED`, 423 `APPROVER_LOCKED`, 429 `APPROVER_TOO_MANY_TRIES`, 503 `APPROVER_CHECK_UNAVAILABLE`. Nothing is written when it refuses. Move the generic part of `pos/application/approver-port.ts` to `backend/src/auth/approver-check.ts`; POS re-exports it (one code).
**CSV:** `platform/text/csv.ts` (`csvFile`, `text`, `num`) only. **Notifications:** `supplier.payment_approval_needed` (NEED, `supplier.payment.approve`, entity id = payment or reversal id, "Open" only, no amount on the lock screen, link `/supplier-payments?open=<payment id>`) and `supplier.payment_approval_resolved` (RESOLVE). None when approved by password at once.

**Changed answers**
- Bills list rows and the receipt's `bill`: + `cheque_state: 'TO_CLEAR'|'CLEARED'|'BOUNCED'|null`. `balance`, `net_balance` stay in the answer (old tests) but no screen shows them.
- `X-Purchase-Bill-Summary`: `balance_total` removed; `we_owe` added only for `supplier.balance.view` (= the balances tile, not filtered).
- Receipt detail `bill_shares.landed_amount` only with `item.cost.view` (today `purchase.view` is enough; 4.2 D-8 already reserves landed cost for `item.cost.view`).

## 6. Permissions and the Accountant

| Code (group "Supplier payments") | Requires | Manager | Cashier | Accountant |
|---|---|---|---|---|
| `supplier.payment.record` write a payment; see own payments | — | ✔ | ✔ | ✔ |
| `supplier.payment.view` all payments, CSV | — | ✔ | – | ✔ |
| `supplier.payment.clear` cheque cleared / bounced | `supplier.payment.view` | ✔ | – | ✔ |
| `supplier.payment.reverse` ask for a reversal | `supplier.payment.view` | ✔ | – | ✔ |
| `supplier.balance.total` total balance in the form (PKQ-166) | `supplier.payment.record` | ✔ | ✔ | ✔ |
| `supplier.balance.view` balances, statement, CSV | — | ✔ | – | ✔ |
| `supplier.payment.approve`, `supplier.opening.manage` | — | Owner-only, never grantable | | |

Owner has all. Store Keeper, Kitchen, Station: nothing new (Station still keeps only `kds.*`; `OWNER_MANAGER_ONLY_CODES` unchanged, so an Accountant can never hold `purchase.return`).
**Accountant also starts with** `item.view`, `uom.view`, `brand.view`, `pack_variant.view`, `supplier.view`, `location.view` (only because `receipt.view` / `purchase.view` require them), `purchase.view`, `receipt.view`, `pos.report.view`. Extra reads he gets through them: item, unit, brand, pack and location names; suppliers with contact; receipts, bills, photos, returns, purchase rates. Not: stock quantities, average / landed cost, stock value, POS orders, shifts, customers.
**Day report without POS orders:** `pos.report.view` no longer requires `pos.order.view`. In exchange `GET /api/pos/orders/export.csv` requires both codes. `GET /api/pos/days` accepts `pos.day.manage` or `pos.report.view` (day picker); `GET /api/pos/bill-settings` accepts `pos.order.view` or `pos.report.view` (print header). The report itself already hides customer names without `customer.view`; it does contain each shift's cash totals, discounts and refunds with order numbers, riders and the total customer credit, which is the report the owner asked for.
**Sidebar, `hiddenForRoles: ['ACCOUNTANT']`:** Item Master, Catalog Settings, Suppliers, Stock Locations, Goods Receiving. He sees Supplier balances (landing page), Supplier payments, Purchases & Rates, Purchase bills, Purchase returns, Day report.

## 7. Screens (pictures win on layout)

- `/supplier-balances` (Main), `/supplier-balances/:id` (Statement; "Opening balance" dialog for the Owner, Opening), `/supplier-payments` (Payments; `?open=`, `?supplier=`). Sidebar under Purchasing after Suppliers; badge on payments = waiting, for the Owner. "Supplier payments" shows for `.view` or `.record`; it must not become the Cashier's landing page (`firstAllowedPath`: he still lands on the Counter).
- `SupplierPaymentDialog` (Payment): one dialog from all three pages; total only with the code; "Owner approves here with his password" hidden for the Owner; the cash note about Cash out.
- Purchase bills (Opening): status = "Nothing / Part / Full given at receiving" (+ cheque state), Balance and Net balance columns gone, tile "Suppliers' balance" from `we_owe`, opens `/supplier-balances`, hidden without the code. Receipt detail: balance rows gone. Receive dialog: supplier balance from `/total`, hidden without either code. Return dialog / view: "Supplier balance goes down by Rs X" instead of the bill balance.
- Roles & permissions, Users, user menu: role "Accountant". Print / PDF = browser print (PKQ-130 pattern).

## 8. Acceptance and tests

1. Cashier, Manager, Accountant payment: balance unchanged until the Owner approves; Owner's own counts at once; reject needs a reason and changes nothing.
2. Cheque (any writer, also at receiving, also an old bill) counts only when cleared; a bounce never changes the balance.
3. Password path: right password counts at once, wrong one writes nothing; lockout / throttle as 1.8; a Manager's password is refused.
4. Reversal restores the balance after approval; both lines stay; a second live one is refused, also in parallel.
5. Statement closing balance (no dates) = balances list = `/total`, for every supplier; brought forward + lines = closing with dates; bills, returns, receiving money, opening, reversal mixed.
6. Cashier: options carry no contact and no balance; `/total` works, 403 when switched off; others' payments 404; balances, statement, CSV 403.
7. Accountant: exactly the rights of section 6 over the real API (403 on orders, orders CSV, shifts, customers, stock, item cost, users; no `landed` / `cost` key in receipts, bills, returns); day report, its CSV, days list and print header work.
8. Other branch: 404 everywhere, also as bank, supplier figures, payment, bill cheque. Retry of every POST = one record. Every write has one audit row.
9. Opening: Owner only; date rule; correction keeps the old version; stale `expected_version` refused.

Must pass unchanged: 4.1, 4.2, 4.3, 1.8 / 1.10 / 1.11 (approver), POS report, permissions and station tests except:
**legitimately changed:** the bill summary assertions (`balance_total`) in 4.2 / 4.3 unit and integration tests; landed-share assertions for callers without `item.cost.view`, if any; role matrix / role list / catalog-count tests (new role and codes; `pos.report.view` requires nothing); sidebar snapshots; frontend PurchaseBills, PurchaseReturns, ReceiptDetail, ReceiveGoods tests on balance wording; generated reference docs.

## 9. Later parts (outline only)

- **Part B, price list and comparison** (own migration): one agreed rate per supplier, item and pack with a start date (PKQ-160); PO and receiving prefill it and warn, never block; `rateComparison` is extended, no second query. Codes to view (Manager, Accountant) and manage (Manager).
- **Part C, repeating order** (own migration, last): saved order per supplier with days; the day makes a draft PO that `po.manage` confirms (PKQ-161); nothing is sent by itself.

## 10. Who writes what (no shared file)

- **Backend:** `backend/**`, `docs/reference/*` (regenerate), `backend/README.md`. New: `inventory/domain/supplier-ledger.ts`, `supplier-ledger-events.ts`, `application/supplier-ledger-{service,repository}.ts`, `persistence/{supplier-ledger.ts,pg-supplier-ledger-repository.ts}`, `api/supplier-ledger-routes.ts`. The migration changes only through the Architect / Master.
- **Frontend:** `frontend/**`. New: `features/purchasing/supplier-ledger/`. It codes against section 5 and mocks it until the backend is ready.

## 11. Build and review record (Part A)

Built: backend 96bda12e, frontend 180f7490; fixes ae388130, 1df9f040; latest main merged e0c2372b. Reviews (two separate, money): QA FAIL on 96bda12e (2 MAJOR display/wording, 4 MINOR), Security / Review PASS WITH NOTES (2 MINOR, 5 NOTE); all MAJOR / MINOR fixed, NOTE 3 fixed, NOTES 4–7 accepted (balances list speed at 20k+20k lines, landed cost derivable from shares as per 4.2, Accountant gets "Day closed", old typo dates now refused below 2000). Combined re-check of the fixes on e0c2372b: PASS. Full suites on e0c2372b: backend typecheck, lint, 183 files / 2803 tests, build; frontend typecheck, lint, 174 files / 2095 tests, build: all passed. Upgrade: re-run `runtime-grants.sql` after the migration (README).
Open for later: O-1 a receiving cheque marked cleared by mistake cannot be undone (confirm step shown); Parts B and C.
