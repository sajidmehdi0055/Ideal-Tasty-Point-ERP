# UI Counter 6: bulk print, deliver and payment

Authority: owner, chat "UI Counter": design board "Delivery orders: 3 bill tick, Bulk payment" (copy `docs/design/ui-counter-1/delivery-bulk-payment.dc.html`), "OK" 2026-12-30 19:34 (PKQ-337); rules PKQ-336 a and c; go-ahead 2026-12-31 01:54 and 01:59 (PKQ-375). Stacked on UI Counter 5 (`ui-counter-5-delivery-table-contract.md`).
Module: POS. Frontend only, plus one integration test. No migration, route, permission or dependency. Reviewers: QA and Security separately (money). The Master merges.

## 1. Scope
In: tick boxes in the Delivery orders table; Bulk print, Bulk deliver, Bulk payment, Bulk payment & print, Select all.
Not in: the "Due order" (lock) button; a rider's return without the payment; the other order lists.

## 2. Allowed files
`frontend/src/features/pos/`: `lists/bulk-payment.ts`, `lists/BulkPaymentDialog.tsx` (new), `lists/DeliveryOrders.tsx`, `lists/order-actions.tsx`, `lists/delivered.tsx`, `riders/rider-math.ts`, `riders/ReceiveDialog.tsx` (shared method filter only), `order/PosPage.tsx`, tests. `backend/tests/integration/ui-counter-6-bulk-payment-postgres.test.ts`.

## 3. Bulk payment
- One method, one account and one reference for all the ticked bills, into the caller's own drawer (PKQ-336 c); another method is another round.
- **No new money code.** The dialog sends the two existing requests one after another: `POST /api/pos/riders/:id/receipts`, one per rider, only the ticked hand-overs, no change slip (his other bills and the change stay on him, PKQ-336 a); `POST /api/pos/orders/:id/payments`, one per order not with a rider. Each is its own transaction and keeps every server check: permission, own open shift, exact amount, state, approval.
- Amounts are the row's `due` (server figure); a changed amount is refused by the server. **Since the merge with Mahir 11.3** (its contract 10, pass B 4): while two tax rates are in force a method of the digital group takes the row's `digital_total` in place of `due` (`payAmount` in `bulk-payment.ts`: the bill's expected total, its part, the receipt's `expected_total`, the dialog's lines and total). Tax off or one rate: `digital_total` is null and nothing changes. Each request's body and Idempotency-Key are fixed when Receive is pressed.
- Not all-or-nothing: each bill shows Received, Not received (server's reason, not taken by this payment), Not confirmed (no answer) or Not sent yet. The run stops at the first lost answer and when the page is left; Retry sends the lost request with the same key, then those not sent. Once lost, only a success settles a bill. A rider's bills stand or fall together. The total at the end is what was received.
- A bill is offered by the row's own rule (`payWay`, one function for the row button and the bulk): with a rider `pos.rider.receive`, otherwise `pos.payment.take`; not while an approval waits; never a Market Delivery bill (the partner's account only, PKQ-104). Other ticked orders are counted as "not in this payment". At most 50 ticked orders, for a payment and for a print.

## 4. Bulk print and deliver
- Print: each ticked order's paper by the row button's rules, in one print job, a page each: the bill (an original bill's print is recorded, a reprint needs its permission), or the rider slip while out unpaid (one slip once). What could not be printed is named.
- Deliver: a question that names the orders, then the existing "Delivered" request per hand-over that is out and not delivered. No money.
- Only ticked rows on the screen count: a row that a filter hides is never paid, printed or marked.

## 5. Must not
Change an amount, payment, receipt, approval or permission rule; take a bill twice; show as received what the server did not confirm.

## 6. Done when
Typecheck, lint, build; the frontend suite; the integration test; a real click-through with the drawer amount; QA PASS and Security PASS on the exact commit. Full integration suite: the Master at the merge.

## 7. Review record
Round 1 on 4b93bdc2: QA PASS WITH NOTES, Security PASS WITH NOTES (no BLOCKER, no MAJOR). Fixed after it: Market Delivery offered for cash (the server refused it), a double click closing the result, "nothing was taken" after a lost answer, a run that did not stop at a lost answer, silent skips and no limit in Bulk print, missing tests.
Existing gaps left for their own slice: a rider receipt while an order's approval waits answers 500 instead of 409 `APPROVAL_PENDING` (nothing is taken); the receive dialog allows a 60-character reference, the server 40.

Round 2 on b864dbf7: QA PASS WITH NOTES (full frontend suite 222 files, 2891 tests), Security PASS WITH NOTES; no BLOCKER, no MAJOR. After it only one test (Retry sends the bills not sent yet) and this record were added, no product code. Click-through on a test copy: the first answer lost on purpose after the server took the money, Retry, all bills received once, Rs 12,320, drawer 18,720 to 31,040.
Also left for its own slice (shared login code, older than this change, every payment button has it): when another user signs in on a second tab of the same browser, the first tab's next request refreshes into that user and goes out in his name; the "another user is signed in" check covers only test logins (`frontend/src/lib/api-client.ts`).
