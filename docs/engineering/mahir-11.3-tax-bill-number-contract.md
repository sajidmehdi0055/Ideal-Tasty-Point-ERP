# Mahir 11.3: Tax by payment method, bill number mark, tax invoice switch, build contract

Module POS (owner of every table here); Accounts and Inventory read through POS functions. **Money slice: two separate reviewers.** Branch `feat/mahir-11.3-tax-bill-number`, stacked on 11.1. Owner: PKQ-275 to 279, 213, 07, 37, 96, 192, 256. Design (approved): `docs/design/mahir-11.3/`; its rates and names are samples. Written and proved by the Architect: migration `202612310820_pos_tax_by_payment_method.sql`, its grants, `backend/src/pos/domain/tax-split.ts` (pure arithmetic), `tests/integration/mahir-11.3-db-postgres.test.ts`. Pass A (routes, services, their tests) is built, see section 13; pass B (the screens) see section 14. Not on main in the trial week without the owner's separate yes (PKQ-279).

## 1. Facts found

- Tax exists since POS-3 with ONE rate (`pos_setting.tax_mode / tax_rate / tax_label`, off). The CHECK `pos_bill_tax` recomputes it; `pos_guard_bill` compares it with the setting of the moment. A bill, payment, refund and posted entry never change.
- Base of the tax = items − cancelled + delivery charge − discount. The discount and its approval are before tax, so they do not change.
- An unpaid order's total is computed in one place in SQL (`ORDER_MONEY_FROM`, order-sql.ts) and one in TypeScript (`computeBill`), always from `tax_rate`. Lists, due orders, dispatcher, approvals ("bill after"), unpaid print and hand-over all follow it.
- A rider: `pos_rider_handover.amount_due` is what he owes. **Three** database rules held the bill to exactly that amount (`pos_guard_bill_rider`, `pos_guard_rider_handover` at settling, `pos_check_rider_settlement_state`).
- 10.3 posts an order still out at the close with the slip's amount and tax. Received on a later day, rule C3 credited the rider with the **bill's** total; with a smaller digital bill his account and the sales tax would stay wrong.
- Z-report over several days: the sale of the first day is the slip's amount, the money of the later day the bill's; they no longer meet if the two differ.
- `pos_order_fingerprint` (basis of approval requests) contains the tax setting as text.
- The database functions that a CHECK calls use `pg_catalog` only, so a restore and the live copy (empty search_path) work.

## 2. Model

Two **tax groups**: CASH ("Cash rate") and DIGITAL ("Digital rate").

| Table | New | Meaning |
|---|---|---|
| `pos_setting` | `digital_tax_rate` | NULL = one rate for all (as today). Equal rates are stored as NULL. `tax_rate` is the **cash** rate |
| | `bill_mark` | `^[A-Z][A-Z0-9]{0,7}$` or NULL |
| | `tax_invoice_on`, `tax_invoice_authority` (20), `tax_registered_name` (100), `tax_registration_no` (30) | on only with tax on and all three filled (CHECK) |
| `pos_payment_method` | `tax_group` | start CASH for Cash and Credit, DIGITAL for the rest; a new method the same by kind. Kind CASH is always CASH |
| `pos_bill` | `tax_group` | NULL = one rate for all; else the group of `tax_rate` |
| | `digital_tax_rate`, `digital_amount`, `digital_tax_amount` | only on a bill paid by both groups; then `tax_group` = CASH and `tax_rate` = cash rate. `digital_amount` includes its tax |
| | `bill_mark`, `tax_invoice_authority`, `tax_registered_name`, `tax_registration_no` | snapshots |
| `pos_payment` | `tax_group` | snapshot of the method's group (NULL while one rate is in force) |
| `pos_rider_handover` | `digital_tax_rate`, `digital_due` | the slip's second total (two rates only) |
| `pos_refund` | `digital_amount`, `digital_tax_amount` | only for a refund of a two-rate bill |
| view `pos_tax_line` | | per bill and refund one row per rate: `tax_group, tax_rate, amount, tax_amount`, refunds negative. **The only source of a tax table** |

`tax_amount` and `total` always hold both taxes, so every existing sum (reports, lists, customers, credit, accounts) stays right without a change. Every old bill stays valid: its new columns are NULL.

## 3. Arithmetic (paisa, half up; `tax-split.ts` = the CHECKs)

`B` = base. *Inside*(A, r): base = A / (1 + r) rounded, tax = A − base. *On top*(b, r): tax = b × r rounded. (These are the two modes of the existing `pos_bill_tax`.)

1. **Everything is per group, never per part.** Parts of one group are added first, so their number and order change nothing.
2. **One group pays all:** exactly today's formula at that group's rate.
3. **Both groups pay.** The typed group's amount `A` includes its tax: *Inside*(A). What is left of `B` is the other group's base; it pays *On top* of that (added) or the rest of the total (included).
4. **A payment is right when** the bases add up to `B` and one of the two groups is exactly the rest of the other, either way round. So the cashier may type the card or the cash part. No paisa is lost: `total = B + both taxes` (added), `= B` (included). The two ways round differ by one paisa at most.
5. Refund of a two-rate bill: per group `pos_refund_tax` over that group's amount and tax; the refund that empties a group takes the rest of its tax. A card part paid back in cash still gives back the digital tax.

| Case (15% cash, 8% digital) | Added | Included |
|---|---|---|
| Food 1,000, all cash / all card | 1,150 / 1,080 | 1,000 (tax 130.43) / 1,000 (tax 74.07) |
| Card 540 typed | base 500, tax 40; cash 500 + 75 = 575; total 1,115 | card 540: tax 40; cash 460: tax 60 |
| Cash 500 typed | base 434.78, tax 65.22; card 565.22 + 45.22 = 610.44 | cash 500: tax 65.22; card 500: tax 37.04 |
| Card 0.01 typed | base 0.01, tax 0; cash 1,149.99 | |
| Card 1,080 typed | card pays all, no cash | |
| Card 1,079.99 typed | base 999.99, tax 80.00; cash 0.01 | |
| Card 1,080.01 typed | refused: more than the bill | |
| 100% discount | total 0, no part, group CASH, tax 0 | same |
| Refund of 1,115 bill: card 100, then cash 200, then all | tax 7.41; 26.09; 32.59 + 48.91; sum 40 + 75 | |

Rare: a typed amount can cover the whole base but be a paisa off the group's full total (then `restOfBill` is null). The screen sets the field to the full total.

## 4. What the database refuses (runtime role, proved)

Tax not of section 3; a rate, group, mark or invoice text that is not the setting's; a payment not in its method's group; digital money ≠ the digital parts; any later change of these; a refund with another share; a hand-over without the digital total; a rider's bill that is neither the slip's cash total nor its digital one; a change of a rate, or of a method's group while two rates are on, with unpaid orders out (`TAX_LOCKED_RIDERS_OUT`). Every new or re-created function has a fixed `search_path`, `pg_temp` last.

**The deferred check** that a bill's (refund's) groups are those of its parts runs at commit from **both sides**: from `pos_bill` / `pos_refund`, and from every `pos_payment` with a group / `pos_refund_part` (`pos_payment_tax_group_state`, `pos_refund_part_tax_group_state`). With the first alone a writer could bring the check forward (`SET CONSTRAINTS ... IMMEDIATE`, then `DEFERRED`) while the bill was still right and add a part afterwards; tested as an attack.

**Races.** `pos_guard_bill` holds the setting row `FOR SHARE` until commit and a change of a group takes it `FOR UPDATE`; so a bill and its parts see one setting. A lost race raises "takes the tax setting of the moment", which `mapPaymentRace` already turns into 409 `BILL_TOTAL_CHANGED`.

**Accounts.** `EARLIER_DUE` = the slip's `amount_due`; new parts `EARLIER_TAX` (slip tax − bill tax, debit Sales tax) and, when included, `EARLIER_GOODS` (credit Sales). One rate: both 0, lines as before. Posted days are not touched.

## 5. API (additive; tax off or one rate: only new keys)

- `BillSettings.tax` = `{ mode, rate, digital_rate, label }` (`digital_rate` = `rate` when one rate) + `bill_mark`, `next_bill_number`, `tax_invoice { on, authority, registered_name, registration_no }`. `PaymentMethod.tax_group`. **`registered_name` and `registration_no` only for a login with `pos.bill.setup`**, else the keys are absent (GET, `/start`, every 409 with `bill_settings`), whether the invoice is on or off; the bill, receipt and reprint carry their own copy when it is on. The activity says only that they changed.
- `PUT /api/pos/bill-settings`: the new keys and `method_groups: [{ method_id, tax_group }]`, all in one transaction, optional; **a missing key keeps what is stored** (an old open page must not wipe it). Lock the setting row first, then the methods in id order. 409 `TAX_LOCKED_RIDERS_OUT` also for `digital_rate` and groups; 400 when the invoice is on without tax or a text, or Cash is not CASH. The mark is upper-cased.
- Pay & Send, pay later, credit approval: **body unchanged** (`expected_bill_total`, parts with amounts). The server takes the group from the method, adds up per group and calls `splitTax`. Null, or another expected total: 409 `BILL_TOTAL_CHANGED` with the right figures for the typed digital amount; same total but wrong parts: `PAYMENT_TOTAL_MISMATCH`. Pending credit request whose plan no longer fits (rate or group changed): `CREDIT_REQUEST_STALE`.
- A repeated request (same key) answers from the stored bill, also after the setting changed.
- `Bill`, `Receipt`: `tax` as today (`amount` = both taxes) + `tax_lines: [{ tax_group, rate, base, amount }]`, `bill_label` ("ITP-15240", built once on the server), `tax_invoice` (snapshot or null), `payments[].tax_group`. `Bill.payments[].tax_group` serves the refund.
- Unpaid bill, `OrderFigures`, order list and delivery rows, hand-over: + `digital_total` (null with one rate). `total`, `grand_total`, `due`, `amount_due` stay the **cash total**.
- Rider receipt: body unchanged; each hand-over is billed at the total of its method's group; `expected_total` = Σ of those + change; `orders_total` = Σ of the bills. The line keeps `amount_due` and gets `received`.
- Refund: body unchanged; the server splits the parts by `payments[].tax_group` and writes `digital_amount`, `digital_tax_amount`. `Refund.tax_lines`.
- Day report: + `tax_by_rate: [{ tax_group, rate, sale_before_tax, tax }]` from `pos_tax_line` (day, `at <= as_at`), empty without tax; its sum = `tax_collected`. A new statement beside `REPORT_SQL` (that text is fixed by the POS-5 contract).
- `bill_no` of the order list, order picker and Order trail: `15240`, `#15240`, `ITP-15240`, `itp15240` (letters-only mark). With a mark typed, the bill's own mark must match.

**As built (pass A), where a detail differs or was open:**

- `Bill.tax.rate` = the rate of the bill (digital rate when all was paid digitally; cash rate of a two-rate bill). `tax_lines` hold every rate; `[]` without tax. A refund's lines are positive amounts, a rate it gave nothing back of is left out.
- `Receipt` also: `digital_total` (only `UNPAID_BILL`), `payments[].tax_group`; an `UNPAID_BILL` has the one tax line of the cash total, `bill_label` and `tax_invoice` null.
- 409 `BILL_TOTAL_CHANGED` + `tax_lines`. More digital money than the bill: its figures are those of "all digital". A lost race still answers with `bill_settings` only.
- `digital_total`: on the full order list (`view=full`; only while something is due), the hand-over candidates and `RiderHandover`; **not** on the board row, whose live fields are a fixed strict set; the payment window reads `GET /orders/:id/bill`.
- Rider receipt line: the slip's amount keeps its name `amount`; new `received`.
- `bill_label` also on `PosOrder.bill`, the order list, bill wise (both CSVs: the **last** column, so the old ones keep their places), the PAID event of the order history, `Refund`, `RefundReceipt`, `RiderReceipt.lines`, `ApprovalRequest`, `CashEntry`, `LedgerEntry` (null without a bill).
- `Receipt.digital_rate`: the rate of `digital_total`, null with it. `RefundReceipt.tax_lines` as `Refund.tax_lines`. `RefundBrief.digital_tax_amount` (null for a bill of one rate): with it the refund window knows each group's tax to the paisa.
- The Bill wise `number` and the activity search take a number with its mark. Bill wise: digits find a bill or an order, a mark only that bill. Activity: `ITP-41`, `itp41`, `K2-41` search the bill in the whole range; when no document has it the text is a name (7 days).
- `ZReport.slip_tax_difference`: the tax in the Tax line that the bills do not have (section 6); 0 for a chosen shift or cashier.
- Day report: `money.tax_by_rate`, beside `tax_collected`; CSV section `payments`: rows `SALE_BEFORE_TAX` and `TAX` per rate.
- `PUT bill-settings`: inside `tax_invoice` too a missing key keeps what is stored; `null` or blank clears a text. A new cash rate alone keeps the second rate only when there is one. An unknown method: 404 `PAYMENT_METHOD_NOT_FOUND`. `TAX_LOCKED_RIDERS_OUT` for a group only while two rates are on (as the database).
- `next_bill_number` is what the counter says now; another bill can take it first. It is not in the audit row.
- Credit approval that loses a race with a save of the setting is read again (at most three times), so a change of the mark alone does not make it fail.
- Food cost row: `price` stays the menu price, new `price_before_tax` (its % and margin; CSV: after the old columns).
- Activity map: "Tax %" stays while one rate is in force before and after; also the three texts of the tax invoice, else a change of them would show as an empty row. Rider receipt: per order the money received; less than the slip: "Slip Rs 1,150, liye Rs 1,080, Card", and the row is Khaas kaam (view `activity_log`, replaced by 0820; its Down restores the one of 0790). It can be less only by the digital rate: the database takes no other amount.

**Permission:** the existing `pos.bill.setup` (Owner; Manager by default, the Owner can take it away). No new one. The day report keeps `pos.report.view`.

**Audit:** `pos_order_audit` SETTING / UPDATE with the new keys, `pos_money_audit` PAYMENT_METHOD / UPDATE per moved method, BILL PAY and REFUND with `tax_lines`. Activity map: "Cash rate %", "Digital rate %", "Bill ka nishan", "Tax invoice", method "Rate"; bill text with its mark.

## 6. Who reads what

| Reader | Change |
|---|---|
| Order lists, board, due orders, dispatcher, approvals, credit limit, customer figures, dashboard, waiter, hourly, bill wise, order type | none in the figures (cash total until paid, then the bill's); labels of the bill number only |
| Z-report and sale report over several days | **new row** `TAX_DIFFERENCE` "Tax ka farq (rider, digital payment)" = slip − bill, for orders RECEIVED on a later day of the range, else sale and money do not meet. The **Tax** line stays the slip's, as the sale does: page and 80 mm slip say by how much it is above the bills' tax and that the tax to pay is in the day report's table (`slip_tax_difference`; nothing when 0, so nothing with one rate). Also with the tax included, where there is no money row |
| Sale report (8.2), dashboard | `tax_difference` per line (CSV: last column); the dashboard's payment row `TAX_DIFFERENCE` only when it is not 0 |
| Item sales, item reports | none: line prices as printed; with INCLUDED they hold the tax, as today |
| Order history `RIDER_RECEIVED` | amount = the bill's total, not `amount_due` |
| Food cost % (6.5) | price = `pos_price_before_tax(branch, price)`; the margin too; show "Price (tax ke baghair)" only when it differs |
| Accounts 10.3 | done in the migration; Checks page: no change (S1 = C1, C2) |
| 11.1 activity | names of section 5 |
| Live copy, backup | none; new columns and the view go along |

## 7. Screens (as designed)

1. **Billing setup:** two rates, table of methods (Cash fixed), sample bill, mark with the next number, tax invoice with its sentence that nothing goes to the authority. **No text on any screen may suggest otherwise.**
2. **Payment window:** cash chosen at the start; the total follows the method; split: the cashier types all parts but the last, the rest and both tax lines are computed (`money.ts` gets the copy of `tax-split.ts`). Tax off or one rate: exactly today's window.
3. **Slips:** unpaid bill and rider slip with both totals; one tax line per rate; "TAX INVOICE", registered name and number from the bill's snapshot.
4. **Receive from rider, write-off, refund dialog:** the amount follows the chosen method; write-off = cash total; suggested refund of a returned item on a two-rate bill = item value × bill total / base, spread over the parts.
5. **Day report:** the tax table, on screen, 80 mm and CSV; hidden without tax.

## 8. Order of building

Too big for one pass. **A. Backend** (sections 5, 6, tests below through the API), then **B. Frontend** (section 7). B starts when A's answers are fixed. One review pair over both. A alone changes nothing for the user.

**Old tests:** section 11. In pass A no old expected value may change except added keys.

**New tests:** the API cases of the table in section 3; a card payment at the cash total → 409 with the digital total; rate or group changed with the window open, in both modes; repeated key after a change; credit part with card part, over the limit, approved after a rate change; Market Delivery; discount, cancel, delivery charge with a split; rider by card on the same day, on a later day, two orders with two methods; refund by parts, card paid out in cash, with a cancellation; mark changed between two bills and a reprint of both; invoice switched off and a reprint; day report = sum of bills; Z-report over two days meets; food cost included / added; activity text; two cashiers paying while the Owner saves the rates; property test browser = server.

## 9. Acceptance

1. Tax off: API answers (apart from new keys), paper and screens as before. 2. The owner's example gives 540 / 575 / 40 / 75 / 1,115. 3. One rate for both behaves as today's single rate. 4. A rider given cash 1,150 / card 1,080 owes 1,150, and nothing after a card receipt of 1,080. 5. Refunds of a bill add up to its two taxes. 6. A reprint says what the original said. 7. The invoice cannot be on without tax and three texts. 8. `15240` and `ITP-15240` find the bill. 9. Day report table = `tax_collected`. 10. Entries of every closed day balance; rider accounts end at 0. 11. Closed days and posted entries unchanged.

## 10. Clashes, out of scope

- **UI Counter 5** (`ReceiveDialog`, `DeliveryList`, `DoneOrders`, `order-list-sql.ts`, `types.ts`) and **UI Counter 6** (`bulk-payment.ts` sends `row.due` whatever the method): merge them first; bulk payment then takes `digital_total` for a digital method. Without that the server refuses it safely (409).
- **When UI Counter 5 / 6 meet this branch (pass B, to do in that merge):**
  1. `ReceiveDialog.tsx`: both sides change it in other lines. Keep 5's `onlyOrderId` / `accept` and 11.3's `groupOf`, `receivedFor` and `methodsNow`. In `RIDER_TOTAL_CHANGED` call `accept(fresh)` (5) and after it `listPaymentMethods(...)` (11.3).
  2. `types.ts`: `PosOrderListRow` has `bill_label`, `digital_total`; `DeliveryListRow` inherits them. The server must send them for `view=delivery` too: check the select of `order-list-sql.ts` after its merge.
  3. `DeliveryList.tsx` is deleted by 5: drop 11.3's one line there; `DeliveryOrders.tsx` writes its bill number with `billNumberText(row, 'B-')`. `DoneOrders.tsx`: keep `isBillNumber` in `draftErrors`, `billNumberText` in `printText` and no `inputMode="numeric"` on "Bill no.".
  4. `bulk-payment.ts` (6): the amount of a bill or hand-over is `row.digital_total ?? row.due` when `method.tax_group === 'DIGITAL'`, else `row.due`; in `expected_bill_total`, the part, `expected_total` and the total on the dialog. Test with 15 / 8. Until then a digital bulk payment is refused by the server (409), nothing wrong is written.
- **10.4:** if it re-creates `pos_accounts_day_read` or `acc_counter_day_lines`, the later one must carry both changes. **8.7:** its menu cost must use `pos_price_before_tax`. **CRM-3** (0760): `runtime-grants.sql`, `customer-page-store.ts`, text only.
- **Order of migrations:** 0760 and 0770 must be in before 0820 runs on a database that stays; node-pg-migrate refuses an older number afterwards.
- Out: live link to an authority, its number and QR; rate 0% for one group; more than two rates; tax per item; two methods for one order in a rider receipt; collections of credit (no tax); an entry for tax paid to the authority.

- **Trial merges (Security reviewer of 11.3):**
  - **UI Counter 5:** conflicts in `order-schemas.ts` and `DeliveryList.tsx`. Without a conflict but wrong: its find box does not know a mark (use `billNoParam` / `isBillNumber`), and `DeliveryOrders.tsx:340, 693` print `B-` (use `billNumberText`).
  - **UI Counter 6:** conflicts also in `ReceiveDialog.tsx` and `rider-math.ts`. Without a conflict: `bulk-payment.ts:41-60` and `BulkPaymentDialog.tsx:76, 174` use `row.due` (point 4 above).
  - **8.7:** conflicts in `food-cost.ts`, `OWNER-QUESTIONS.md`, `ERROR-CODES.md`. Taking its side of `food-cost.ts` loses PKQ-213 (price without tax). With the tax included its profit uses item sales that hold the tax, at the rates of the past.
  - **CRM-3:** 13 files, text only.
- **Any slice that replaces the view `activity_log`** must carry the `RIDER_RECEIPT` line of Khaas kaam from 0820.
- **Joint merge 2026-12-31 (branch `integration/2026-12-31-joint`), pass B points 1 to 4 done:** `ReceiveDialog.tsx` as point 1 (`receiveMethods(methodsNow ?? methods)`); `DeliveryList.tsx` deleted; `DeliveryOrders.tsx` writes `billNumberText(row, 'B-')` on the row and in the print; the table's `find` also takes a number with its mark (`ITP-409`, `itp409`: that mark's bill only; `B-409` and plain digits as before), in `order-list-sql.ts` with `parseBillNo`; bulk payment as point 4 (`payAmount`). Tests: `DeliveryOrders.test.tsx` (15 / 8) and `ui-counter-6-bulk-payment-postgres.test.ts` (both requests accept `digital_total` for a digital method and refuse `due` with 409). 0760, 0770 and 0800 do not re-create `activity_log`, `pos_accounts_day_read` or `acc_counter_day_lines`. **Open (8.7):** its cost uses the Food cost formula, but its sale and profit are Item sale's line prices, which hold the tax when it is included; how to take that tax out (today's cash rate, or each bill's own) is not decided anywhere, so the code is as merged.

## 11. Proof and tests

Seen on PostgreSQL 16, own server, present application code:

- Migration: fresh; re-run "No migrations to run"; Down gives a schema dump identical to before; Up again. Upgrade of a real 0790 database with 100 bills made through the API (no tax, 16% added, 16% included, 13.5% added; 132 payments, 12 refunds): hash of every old column of ten tables unchanged; an approval request asked before the upgrade was approved after it, a hand-over made before was received after. Down with new data: refused, nothing changed.
- Arithmetic, the real CHECKs of `pos_bill` against `tax-split.ts`: 120,000 random bills and splits, no difference (60,242 right; 55,916 wrong refused by both; 2,556 changed by a paisa or more that are a valid split of their own). Over 60,000 random refund steps: no difference, every bill's refunds add up to its two taxes.
- 14 wrong bills written as the runtime role refused, 4 wrong refunds, 2 wrong hand-overs, 1 wrong rider receipt; changed snapshots refused; TEMP tables change nothing; a change of rate or group waits for a payment being saved.
- `pg_dump` / `pg_restore` with two-rate bills, refunds and hand-overs: the same rows. Live copy tests (stage 0 and 3, two servers, one-rate bills): 14 passed. Two-rate bills over the live copy: section 13.
- Full backend integration run: 2,030 passed, 6 files failed, all from the new migration or column, none from a figure. Fixed and passed when run again: `item`, `uom-brand-pack`, `pos5-migration`, `pos6-db` (list of migrations), `mahir-1.9-upgrade` (list of columns of `pos_payment_method`; fixtures written past the triggers name `tax_group`), `mahir-10.3-speed` (same fixture). **No expected amount changed.** Unit 1,876 passed; typecheck and lint clean.

Pass A must keep green without a changed amount: `pos-payments*`, `pos-riders*`, `pos-approvals`, `pos5*`, `mahir-2*`, `mahir-8*`, `mahir-9.3`, `mahir-10.*`, `mahir-11.1*`, `mahir-6.5*`, `crm-*`, `dash-1`, `fix-*`, `orders-list-amount`. `docs/reference/DATABASE.md` is regenerated; again after any change of the schema.

## 12. Open points (default built or to be built)

1. Food cost price without tax uses the **cash** rate (two rates give two net prices). 2. Kind Cash cannot be moved to the digital rate, although the design draws the choice for it. 3. Credit can be moved; if it is, an unpaid Market Delivery order still shows the cash total until it is billed. 4. Mark: at most 8 capital letters / digits, printed with a dash. 5. The mark is not put on reports' CSV number column (a new last column `bill_label`).

## 13. Pass A: tests seen

PostgreSQL 16, Node 24. New: `mahir-11.3-tax-api-postgres` (27), `mahir-11.3-tax-riders-postgres` (7), `tests/unit/mahir-11.3-tax` (7), one case each in `mahir-6.5-food-cost` and `sync-3-live-copy` (its comparison of all lists and reports then runs over two-rate records). Unit 1,883 passed. Every integration file was run, in three parts and before the last changes to test files; the six cases that failed did so only on an added key or column, and passed after the test knew it. **No expected amount of an older test changed.** The full run on one commit is the reviewer's.

## 14. Pass B: as built

- `money.ts` holds the one copy of `tax-split.ts` (`taxInside`, `onTop`, `restOfBill`, `splitRefundTax`); `splitTax` is not copied, because the window only makes splits that are right by construction. `tax-split.test.ts` imports the server's module: the same figures for 20,000 random bills in both directions and 20,000 random refunds, and every plan the window can send out of 15,000 passes the server's `splitTax` with the total and the tax shown.
- `pay/two-rates.ts`: the plan while two rates are in force. One part takes the rest: the cash part, else the last one. Tax off or one rate: it is not used.
- After a 409 the window works with the `bill_settings` of the answer and reads the start data again (a method's group comes from there).
- Refund of a two-rate bill: the proposal is spread over the parts in proportion to what is left of each, so both taxes go back as taken. `refundTaxTwoRates` only sorts the money by group for `splitRefundTax`.
- Food cost, day report, Z-report, sale report, dashboard: section 7.5 and 6. The Z-report does not count `TAX_DIFFERENCE` as a second payment of a bill.

**Differences from the design.** The unpaid bill prints tax and rate of both totals in one line ("GST shamil: 150 cash (15%), 80 card / online (8%)"). With the tax inside the prices both totals are the same, so it prints one TOTAL and a line per rate. "UNPAID BILL" stays at the top as today, not "ABHI PAID NAHI" at the bottom. The tax invoice names the authority beside the number and prints the registered name. The payment window keeps its parts ("Cash (takes the rest)") in place of the lines "Card par diye / Baqi cash".

The number with its mark also stands on rider receipt lines, cash entries of a shift, the customer ledger and approval requests, and Bill wise takes it in its search. The refund slip has a tax line per rate when both went back.
