# Mahir 9.5 — Discount rules, offers, vouchers, bank card discounts, wallet: model and contract

Status: **DRAFT, design only, for the owner's answers (section 14).** Nothing is built and there is no migration. Owner, 2026-12-25: only design and contract, no code. Written on main 5cf95f11.
Module: POS. **Money: two separate reviewers (QA, Security) in every slice.** Tables follow [ADR-0026](../decisions/ADR-0026-branch-on-new-tables.md), codes ADR-0015.
Extends, never repeats: [POS-5](pos-5-contract.md) 2.4, 5, 6 (discounts, cancels, refunds, approvals, locks); [1.8](mahir-1.8-discount-popup-contract.md) (manager password); [1.9](mahir-1.9-pay-in-bank-contract.md) (banks); [3.6b](mahir-3.6b-price-groups-contract.md); [8.1](mahir-8.1-z-report-contract.md). Not on main yet, read on their branches: 9.1 screen list (Money parts), 9.4 groups and levels, 10.1 ledger core.
Design: [docs/design/mahir-9.5/](../design/mahir-9.5/).
Read by: 8.6 (discount reports, section 2.3), 10.3 (postings, section 9).

**OWNER** = his answer. **DEFAULT** = our proposal, he may change it. **Mahir** = seen there; the parity decision of 2026-12-17 makes it the proposal, not an answer.

## 0. What is already decided
| Source | Rule | Effect here |
|---|---|---|
| PKQ-37 OWNER | "Nahi, jaisa bane": a bill is **not** rounded to whole rupees | Every discount is exact to the paisa, half up, as today. Whole-rupee rounding would need a new owner answer |
| PKQ-10, PKQ-91 OWNER | Manager / Owner gives a discount himself with a reason; a Cashier needs the manager's password or a request; nobody approves his own | Unchanged for discounts by hand. That a rule needs no approval per bill, only the right to switch it on, is DEFAULT |
| PKQ-27 OWNER | A paid bill never changes | Rows are frozen at payment; a refund is a new document |
| PKQ-66, 67, 90 OWNER | Refund rules: 7 days, per payment part, card may go back as cash with approval | Unchanged; the wallet becomes one more payment kind |
| PKQ-08, 32, 38 OWNER | Credit only within the customer's limit, more with approval; paying more than owed is an advance | The advance stays in the credit ledger; it is not the wallet (7.1) |
| PKQ-07 with POS-5 5.1 | No tax now; when on, discount comes off before tax | Same for every new source |

There is **no minimum selling price** in the ERP. The floor is: a line and a bill never go below 0.

## 1. Slices
| Slice | Builds | At the Counter | Size | Needs |
|---|---|---|---|---|
| **9.5a1** | The common model, calculation, freeze, setup page, automatic rules, the master switches | Discount lines appear in the cart and on the bill by themselves | L | Q-M1, Q-M3 |
| **9.5a2** | Offers "buys … gets …" (without the next-order code) | Offer line; hint "1 pizza aur, 1 muft" | L | a1, Q-M2, Q-M4; levels need 9.4 |
| **9.5b** | Vouchers, check screen, next-order code | Voucher field in the Pay window | M | a1; the code needs a2; Q-M5, Q-M6 |
| **9.5c** | Bank card discount with the bank's share | Card digits in the Pay window | S to M | a1, Q-M7 |
| **9.5d** | Wallet | Payment method "Wallet"; top-up; pay-back | L | Nothing of a to c; Q-M8, Q-M9 |

Order: a1, a2, b, c; d can come at any time. Only one of them at a time edits `PayDialog.tsx`, `CartPanel.tsx`, `bill-write.ts`. Each slice still needs a design the owner sees before code. Start before or after the store trial: Q-M10.

## 2. The model: one discount record
**2.1 Choice.** `pos_discount` stays the only record of why and how much. Today's rows are source `MANUAL`; the new sources add rows to the same table. A second table for "automatic discounts" is refused: the bill guard, the rider slip, the approval fingerprint, the day report and the Z-report all read `pos_discount` or `pos_order_discount_total`, and two places would sooner or later disagree.

New columns (sketch):
```sql
pos_discount +
  source text NOT NULL DEFAULT 'MANUAL' CHECK (IN ('MANUAL','RULE','OFFER','VOUCHER','BANK_CARD')),
  promotion_version_id uuid,      -- RULE, OFFER, BANK_CARD: the exact version applied
  voucher_id uuid,                -- VOUCHER
  terms jsonb,                    -- what was applied: name, % or Rs, cap, units, level; for reading an old bill
  bank_share numeric(14,2),       -- BANK_CARD only, 0 .. amount
  removed_auto boolean NOT NULL DEFAULT false
  -- CHECK: MANUAL = all five empty; every other source = its reference and terms present, no approval request
```
- The default is true for every old row: all were given by hand. No old row is rewritten.
- A row that is not MANUAL stores `discount_kind = 'AMOUNT'`, `value = amount` = the money that counts. The % and cap are in `terms`. So the present check on `amount` stays.
- `reason` = the name of the rule, offer, voucher or bank discount (so a name has 3 to 200 characters). `requested_by` = the person whose action wrote it, `approved_by` empty.
- One ACTIVE manual row per line and per order, as now (the two unique indexes get `source = 'MANUAL'`). New unique indexes, ACTIVE only: one per (order, line, version) with `NULLS NOT DISTINCT` (the line is empty for a bill discount), **one per voucher**, one voucher and one bank card row per order.
- `pos_guard_discount` and `pos_order_discount_total` are re-created. For an order with only MANUAL rows the answer is the same to the paisa (AC-1).

**2.2 Rules and offers** have a head and versions. A version is never changed; every save, also switching on or off, writes a new one.
```sql
pos_promotion (id, branch_id, kind 'RULE'|'OFFER'|'BANK_CARD', name, UNIQUE (branch_id, kind, name key))
pos_promotion_version (id, branch_id, promotion_id, rev bigint, active, priority smallint, terms jsonb, created_by, created_at)
   -- insert only; terms checked by one strict schema per kind, size limited
pos_promotion_setting_version (id, branch_id, rev, rules_on, offers_on, vouchers_on, bank_cards_on, max_discount_percent numeric(5,2) NULL
   , voucher_needs_approval, created_by, created_at)   -- insert only; no row = everything off
pos_promotion_rev (branch_id PRIMARY KEY, last_rev bigint)      -- only the counter
pos_order + promo_rev bigint NULL, promo_customer jsonb NULL    -- level and "first order" as they were at Send
```
- Every save raises `last_rev` under its row lock and writes one version with it. An order stores the `rev` it was sent with. Its rules, switches and limit are for ever "the newest version of each with `rev` ≤ the order's". So a change of a rule, a switch or the limit touches only orders sent after it. One exception: whether a **new** voucher or bank card may still be put on an order, and the voucher password, follow the newest setting.
- `promo_rev` NULL = no automatic discount is ever worked out for this order. All old orders, and all orders sent while all four switches are off, have NULL; they take no voucher or bank card either.
- Items and categories in `terms` are ids in JSON, without foreign keys: menu records are switched off, never deleted, and the service checks them at each save. Reason: a version stays one closed, unchangeable record, read in one statement.

**2.3 For reports (8.6) and accounts (10.3):** a read view `pos_discount_read`: order, bill, business day, line, source, name, reason, `counted_amount`, `bank_share`, given by, approved by, removed. `counted_amount` is needed because an order discount by hand may count less than it was given for (POS-5 5.2). Always Σ `counted_amount` = `pos_bill.discount_total`, also after refunds: `pos_order_discount_total` and the one `counted_amount` statement count a line as cancelled only by cancellations **before payment** (`refund_id` empty), as `pos_order_cancelled_total` already does. No stored column, so old bills are right too. (Today both use `pos_line_cancelled_quantity`, which counts refunds as well: a line discount drops to 0 in the day report once the whole line is refunded.) 8.6 must filter by `source` and never guess from an empty approver. In the day report automatic discounts are one line per rule with count and sum, not one line per bill under "direct".

## 3. Calculation
One pure function, `priceOrder(cart, versions, context) → rows + figures`, whole numbers of paisa. The server's result is the only one stored. The Counter previews with **the same file**: a copy in the frontend, with a test that fails when the two differ by a byte, plus common test vectors (today `bill-math.ts` and `money.ts` are kept equal by vectors only).

**3.1 Order**
1. Lines as sold: price group, deal, add-ons (nothing changes here), less what is cancelled.
2. **On lines:** a manual line discount, else the winning rule; then item rewards of offers on what is left of the line.
3. **On the bill, automatic:** rules for "everything", then bill offers.
4. **Manual order discount**, on what is left, counted as today.
5. **Voucher**, on what is left.
6. **Bank card discount**, on what is left (known only at payment, so last).
7. + delivery charge (0 with a "delivery free" offer) → tax (`pos_bill_tax`) → total. No rounding.

A % is of what is left at its step, half up to the paisa. A fixed amount is never more than what is left. Example: 2 pizzas at 1,200 and a drink at 150 = 2,550; delivery 150.

| Step | Discount | Items left |
|---|---|---|
| Rule 10 % on pizza | 240.00 | 2,310.00 |
| Offer: Rs 100 off from Rs 2,000 | 100.00 | 2,210.00 |
| Manager 5 % | 110.50 | 2,099.50 |
| Voucher Rs 500 | 500.00 | 1,599.50 |
| Bank card 10 %, at most Rs 100 | 100.00 | 1,499.50 |
| Delivery | | **Total 1,649.50**, discount total 1,050.50 |

With a limit of 30 % (Q-M2) the automatic sources together may take 765.00: the voucher gives 425.00, the bank card nothing, the total is 1,824.50.

**3.2 When several apply**
- Rules on one line: only the highest priority; equal numbers: the one better for the customer, then the older one (Mahir; the ties are DEFAULT). The same for rules on the whole bill.
- Rule, offers, voucher and bank card add up (Mahir), or only the biggest counts: **Q-M1**. "Only the biggest" is per bill: all rules together, each offer, the voucher and the bank card are each worked out alone, and the one that takes most off counts. A voucher that loses is refused and not used up. Discounts by hand stay outside. Either way one unit of an item serves one offer only (DEFAULT). In a group of tiers only the best tier counts.
- A manual **line** discount replaces the automatic ones on that line. A manual **order** discount comes on top; the approver sees what has already come off. A complimentary order (100 %) leaves nothing, so a voucher is not accepted and not used up.
- Deals are left out unless the rule includes them; a deal part never has its own discount (POS-5). A price group price is the price the rule works on; an owner who does not want both limits the rule by order type.
- **Limit** (Mahir's maximum discount): `max_discount_percent` of the items' value covers all automatic sources; a later step gets only what is left of it. A voucher cut by it is still used up; the screen says so first. A discount by hand is not limited (PKQ-10), only shown.
- The spend of an offer = items after step 2, without delivery and without given items. "Rs per unit" and "item free" count per unit; when an offer can choose units, it takes the cheapest (DEFAULT). The cashier adds the free item himself; the offer only takes its price off (Mahir).
- **Delivery free** uses the present delivery charge change (PKQ-41 record; new column `promotion_version_id` there; a row with neither it nor an area correction is a person's change), not a `pos_discount` row: a discount never touches the delivery charge (POS-5 5.2). It does not apply when a person has already changed the charge. A correction of the area sets the new area's charge as today, then the offer is worked out again; a broken offer puts the area's charge back. `pos_discount_read` shows it as an offer line apart from the discount total.
- A rule or bank card tied to a payment method counts only when the **whole** bill is paid that way (DEFAULT).

**3.3 When it is worked out**
- Under the order's lock, in the transaction that sends the order, adds items, cancels, corrects the delivery area, gives or removes a discount or voucher, prints the unpaid bill, hands over to a rider, or pays. Rows are written only when the result differs: old row REMOVED with `removed_auto`, new row added. So waiting requests go stale only on a real change. The customer of a sent order cannot be changed today, so level and customer are those of Send. The unpaid print locks the order `FOR SHARE` today; it must become `FOR UPDATE`, because it can write rows.
- **"Judged by":** order time (DEFAULT) = date, weekday and hours of the first Send, also for items added later; or now = the time of the step, last at payment. Karachi time; a window over midnight belongs to the day it starts.
- Held drafts and "Dobara order" keep no discount, as today: worked out again. **Frozen** at payment and at the rider's hand-over (today's rule: the rider collects the amount on his slip). So a rule tied to a payment method, a voucher and a bank card cannot come in when a rider brings the money.
- While a credit approval waits nothing is worked out; the approved figures are the bill. **Paid another way meanwhile:** the payment first cancels the request (`PAID_OTHERWISE`), then works out again with the new method, then checks the total, all in one transaction; so a rule for credit does not stay on a cash bill. If the total differs, all of it is undone and the 409 shows it. After a reject or withdrawal the next step works out again.
- A person with today's right may remove an automatic discount from one order, with a reason. It is not put back on that order.
- **Cancelling items** first removes the automatic rows, then cancels at the selling price as today, then works out again. An offer whose condition broke is gone, so the rest can cost more than the customer expects: the window shows the new total and sends it (`expected_total_after`). A whole cancel frees the voucher (section 5).
- **Changed between cart and payment:** Send, Pay & Send, Pay, Cancel carry the amount seen. Different → nothing is written, `409 DISCOUNT_CHANGED` or today's `BILL_TOTAL_CHANGED` with fresh figures; the cashier reads the new total and presses again. An older Counter version that does not know rules gets the same 409, never a silent difference.
- A total that falls after an unpaid bill was printed needs today's confirmation (`UNPAID_BILL_PRINTED`) and is flagged.

**3.4 Refund of a paid bill.** Bill and rows stay as they are. The proposal is worked out for **everything returned so far, this return included**, less all earlier refunds of the bill, never below 0. For that whole return it is the **smaller** of (a) today's share: value less its part of all discounts, plus tax; (b) what was paid for the items, less what the kept items would have cost with the versions of that bill. When no item is kept it is all that was paid for the items.
- Buy 2 pizzas, third free, 2,400 paid, returned one by one: 0 (two kept cost 2,400), then 1,200 (one kept costs 1,200), then 1,200: together 2,400.
- **Delivery charge:** left out on both sides of (b), with its tax; a broken "delivery free" is not charged afterwards (DEFAULT). It goes back only when the whole bill is refunded without choosing items, as today.
- This is Q-M4. The cashier may lower the amount; approval, 7 days and payment parts stay.

## 4. Rules (9.5a1) and offers (9.5a2)
| `terms` | Content |
|---|---|
| Both | dates from / to, weekdays, hours, judged by, order types, payment methods (empty = all), left-out categories and items, deals yes / no |
| Rule | % or Rs per unit; on items, categories, or everything (then off the bill) |
| Offer conditions, all must be true | spend at least Rs; items bought (list, quantity); customer: named, level, first order |
| Offer reward, one | item free; % or Rs off items; % or Rs off the bill; delivery free; from 9.5b: Rs or % off the next order, valid N days |
| Offer limits | once per bill or every time it fits; per customer per day / week / month; walk-in yes / no; tier group |

- At most 200 active rules and offers per branch (technical limit, AC-14). Each belongs to one branch (ADR-0026); Mahir's tick for several branches comes with the branch screens.
- **Customer:** a dine-in order cannot carry a customer today (`pos_order_customer_type`), so customer, level, first-order and per-customer offers do not work for dine-in. Changing that is a separate decision; the owner must be told. Level comes from 9.4 as it is at Send and is kept on the order (`promo_customer`). "First order" = no earlier order that was not cancelled whole. Mahir's "limit since level" is left out: 9.4 stores no start date of a level.
- Per-customer limits count the customer's ACTIVE rows of that offer on orders not cancelled whole, under the lock of his row, so two Counters cannot both give the last one.

## 5. Vouchers (9.5b)
```sql
pos_voucher_batch (id, branch_id, batch_number, name, category, terms jsonb  -- % or Rs, cap in Rs for a %, items, order types, from / to with time
   , quantity, origin 'MADE'|'NEXT_ORDER'|'REPLACEMENT'|'IMPORT', created_by, created_at)
pos_voucher (id, branch_id, batch_id, serial, code, customer_id NULL, valid_until, source_order_id NULL, replaces_voucher_id NULL UNIQUE
   , voided_by, voided_at, void_reason, UNIQUE (branch_id, code), UNIQUE (branch_id, serial))
```
- **Meaning:** a voucher is given away, so it is a discount. A voucher **sold for money** is a customer's money and belongs to the wallet; it is not built here (DEFAULT). Off before tax, not off the delivery charge (DEFAULT; Mahir also has a switch "off the grand total after tax and charges": that would be one more bill column and a new total check, left out).
- **Code:** prefix + 10 random characters (about 50 bits, no 0/O, 1/I). The serial runs in sequence and is only for finding a slip. Mahir's codes in sequence are refused: whoever has one would know the next.
- **Stored** readable, not hashed (DEFAULT, for the Security reviewer): a receipt that issued a code must print it again after a lost answer or on a reprint. Lists, audit, `terms`, live data, errors and logs show prefix and last 4 only; held carts keep no code. The full list comes out once per batch as a print sheet / CSV, with the manage right and an audit row.
- **At the Counter:** typed or scanned in the Pay window, or on a sent order. Wrong tries are counted per user with the present limiter and lock settings (1.8 S-5) → `429`. An unknown code always gives the same answer. For an exact code staff see why not: used on order 45, expired, void, other customer, other items.
- **Single use:** the voucher row is locked, and one ACTIVE row per voucher is a unique index. The second Counter gets `409 VOUCHER_USED`. On an unpaid order the voucher is held; removing it or cancelling the whole order frees it.
- **With a rider:** `pos_guard_discount` refuses every change after hand-over. One exception: in the transaction that cancels an unpaid order as a whole (customer refused), its VOUCHER row, and no other, may become REMOVED; the slip's figures stay. After a **write-off** the order counts as sold, so the voucher stays used.
- **No part use:** a Rs 500 voucher on Rs 300 gives 300 and is used up; the screen says so before payment (DEFAULT).
- **Expiry** is judged when it is put on the order; an order sent in time keeps it. **Void:** only unused, with a reason, final. Nothing is deleted.
- **Refund** of the whole bill: Q-M5. If the customer gets it back, a new code with the same value and end date is written (`replaces_voucher_id`), because the paid bill's row is never changed. Part refund: not returned.
- **Next-order code:** only for an order with a customer record (so not walk-in, not dine-in), bound to him, made when the bill is paid. For a rider's order that is when his money is received: nothing is printed for the customer then, so the Counter offers the code at his next order. After a refund: Q-M5; a code already used is shown to the approver.
- **Who makes them:** Q-M3. A voucher used by the person who made it is flagged in the report, not blocked (DEFAULT).
- **Screens:** batches with bulk change of end date and void; check a number (used or not, order, when, by whom); uses with dates and CSV. **Import** of old vouchers later: the batch origin is there; short codes would then need approval at each use.

## 6. Bank card discount (9.5c)
- A `pos_promotion` of kind BANK_CARD: name, %, cap in Rs, first digits (lists of 6 to 8), bank's share in %, dates, order types, and the bank from the 1.9 list that will pay the share.
- Pay window: method Card, the cashier types the **first 6 to 8 digits**; the field takes no more. A full card number is never typed, stored or logged. The digits are kept in `terms`. They prove nothing (a cashier can type them), so the report lists every use by cashier.
- **Bank's share** = amount × share %, half up, in `bank_share`. The customer pays the bill total; the restaurant bears amount − share; the bank owes the share. A report per bank and month is the claim list. That the bank has paid is written in Accounts as an ordinary money-in entry; no claim document in this slice.
- A refund lowers the claim in proportion (same rule as `pos_refund_tax`: the refund that completes the bill takes the rest); worked out in the view.

## 7. Wallet (9.5d)
**7.1 Own ledger or the present credit ledger?**

| | Present ledger, balance below 0 | Own ledger (**chosen**) |
|---|---|---|
| New tables | None | Two |
| Who may have one | Only customers allowed credit (database rule, PKQ-38) | Any customer record |
| Meaning | Money kept for him and money he owes in one number; a top-up would silently pay old udhaar and raise his credit room | Two clear numbers |
| Going below zero | Normal there: becomes udhaar | Impossible |
| Accounts | `CUSTOMERS`, an asset | Own liability, as Mahir ("prepaid wallet balances") |

The advance of PKQ-38 stays where it is. No money moves by itself between udhaar and wallet; both are shown side by side (DEFAULT). Paying udhaar from the wallet: later.
```sql
pos_wallet (customer_id, branch_id, last_entry_no, balance numeric(14,2) CHECK (balance >= 0), active)
pos_wallet_topup (id, branch_id, topup_number, customer_id, shift_id, received_by, method_id, method_kind  -- CASH, CARD, ONLINE, BANK
   , amount CHECK (> 0), reference, tendered, change_due, request_key, request_hash, ...)          -- form of pos_credit_collection
pos_wallet_payout (id, branch_id, payout_number, customer_id, shift_id, paid_by, approved_by, method_id, method_kind, reference
   , amount, reason, reverses_topup_id NULL, request_key, ...)
pos_wallet_entry (id, branch_id, customer_id, entry_no, kind 'TOPUP'|'SPEND'|'REFUND'|'PAYOUT', amount, balance_after CHECK (>= 0),
   topup_id | payment_id | refund_part_id | payout_id  -- exactly one, by kind, each UNIQUE
   , created_by, created_at)                            -- insert only
```
- **No plus without a payment record.** There is no "adjust" kind. The database accepts a plus only with a top-up or a refund part of the same transaction, same customer, same amount; also for the Owner. Cash is proved by the drawer count; for card, online and bank the ERP cannot see the money, so a reference is always required and each such top-up is on a list to compare with the bank. A gift is a voucher or a discount.
- **Top-up:** customer record, amount, method, into the cashier's own open shift; numbered receipt with the new balance. Cash: a new `pos_cash_entry` kind `WALLET_TOPUP` (+).
- **Paying:** new method kind `WALLET` in `pos_payment_method`, one per branch, switched off at the start. It names the customer like a Credit part and can be one part among several, also for dine-in. Not enough → `409 WALLET_TOO_LOW` with the balance; never into udhaar by itself. The receipt prints the balance left. In a payment that waits for credit approval the wallet part is **not reserved**: if the balance is gone, the approval answers `WALLET_TOO_LOW` and the request keeps waiting. Not for a rider's money on return (DEFAULT).
- **Refund** of a wallet part goes back to the wallet, never as cash (as Credit today). A refund of cash or card is not put into the wallet (DEFAULT).
- **Pay-back in cash:** Q-M8. From the own open shift, never more than drawer or balance, with reason; kind `WALLET_PAYOUT` (−), only for cash. A wrong top-up is put right the same way with `reverses_topup_id`, at most that top-up and at most the balance; a top-up by card goes back by card, or as cash as in PKQ-66.
- **Never below zero, also from two Counters:** the wallet row is locked before the balance is read, and the table's own check refuses. The guard also proves balance = last `balance_after`.
- **Fraud:** the danger is staff spending a customer's balance. Q-M9 is the proof asked. Always: name and phone on the receipt, statement per customer with who, when, order; a list of top-ups, pay-backs and spending per cashier; an Owner notification for each pay-back.
- **Customer's identity:** changing a phone number already needs `customer.credit.manage`; keep it so, else a balance is taken over by changing the number. Blacklisted: may spend, may not top up (DEFAULT). Switched-off customer: refund and pay-back only.

**7.2 Shift, day close, Z-report.** Expected cash + top-ups in cash − pay-backs. A top-up is **not a sale**. Wallet is one row in the payment table and so part of the total sale; top-ups, pay-backs and the balance owed to all customers at the end of the day stand apart. A closed day's figures stay as they were. Nothing of the wallet blocks the day close.

**Legal:** whether keeping customers' money in advance needs a permission or has tax duties was **not checked**. The owner's accountant should confirm before 9.5d is switched on.

## 8. Rights, audit, locks
| New code | For | Starts with (DEFAULT) |
|---|---|---|
| `pos.promotion.manage` | Rules, offers, bank discounts, vouchers, switches, voucher file | Q-M3 |
| `pos.wallet.topup` | Take a top-up into the own shift (requires `pos.payment.take`, `customer.view`) | Owner, Manager, Cashier |
| `pos.wallet.payout` | Approve or make a pay-back or top-up correction | Q-M8 |

No new code to use a voucher, a bank card or the wallet at payment (`pos.payment.take`); removing uses `pos.discount.*`; reports `pos.report.view`, customer names only with `customer.view`. A STATION gets nothing. A Cashier's pay-back uses the password window of 1.8 with a new purpose; the same if `voucher_needs_approval` is on.

**Audit:** `pos_money_audit` for every version, switch, batch, void, file, top-up, pay-back, and for a person removing an automatic discount. Automatic rows are their own record and get no extra audit row. All new tables: no delete, no truncate; history insert only.

**Lock order:** POS-5 2.4 stays; new places in bold: shift → day → … → order → … → bill → approval request → credit request → customer → **wallet → voucher** → POS setting → **promotion counter (a save `FOR UPDATE`, Send `FOR SHARE`)** → document counter. Every step that uses a voucher locks its own order first, so two orders wanting one voucher wait in line and cannot block each other. A credit part and a wallet part of the same customer take his row once.

## 9. Accounts (for chat 10; amends 10.1 section 6)
| Event | Debit | Credit |
|---|---|---|
| Rule, offer, voucher used (C1) | `DISCOUNT`, inside `discount_total`, as now | — |
| Voucher made or expired | No entry: nothing was received | — |
| Bank card discount (C1) | `DISCOUNT`: amount − share; **`BANK_DISCOUNT_DUE`**: share | — |
| Bank pays its share | Bank | `BANK_DISCOUNT_DUE` (entry by hand allowed) |
| Refund of such a bill | `DISCOUNT`: share lost | `BANK_DISCOUNT_DUE` |
| Top-up | Method's account | **`WALLETS`** (customer) |
| Bill paid from the wallet (C1) | `WALLETS` | — (method account of C1) |
| Refund to the wallet (C13) | `REFUND`, `SALES_TAX` | `WALLETS` |
| Pay-back | `WALLETS` | The method's account (cash: `COUNTER_CASH`) |

Two new system accounts: `WALLETS` (liability, customer name on each line, no hand entries) and `BANK_DISCOUNT_DUE` (asset). They must also be added to a chart that already exists. New check: `WALLETS` per customer = `pos_wallet.balance`. If 10.3 is built first, it must refuse an unknown payment or cash kind loudly, not leave it out.

## 10. API sketch (`/api/pos`; branch from the session; `Idempotency-Key` on every POST that moves money)
| Route | Needs |
|---|---|
| GET, POST `/promotions`; PUT `/promotions/:id` (`expected_rev`); GET `/promotions/:id/versions`; GET, PUT `/promotion-settings` | manage |
| GET `/menu` + `promotions` and `promo_rev`, **only** while a switch is on (as price groups, 3.6b S-1). A save raises the menu version, so every Counter reads again | menu.view |
| POST `/orders`, `/orders/pay-and-send`, add items, pay, cancel: + `expected_discount_total`, `voucher_code?`, `card_digits?` | as today |
| POST `/orders/:id/price-preview` `{ methods, voucher_code?, card_digits? }` → figures, nothing written | order.view |
| POST, DELETE `/orders/:id/voucher`; POST `/vouchers/check` (code in the body, never in the address) | payment.take |
| GET, POST `/voucher-batches`; PATCH end date; POST `/void`, `/file`; GET `/voucher-uses(.csv)` | manage; uses: report.view |
| GET `/customers/:id/wallet`; POST `/wallet-topups`, `/wallet-payouts` | customer.view; the wallet codes |

Errors: `DISCOUNT_CHANGED`, `PROMOTION_CHANGED` (setup), `VOUCHER_NOT_VALID`, `VOUCHER_USED`, `VOUCHER_EXPIRED`, `VOUCHER_VOID`, `VOUCHER_NOT_FOR_THIS_ORDER`, `VOUCHER_TOO_MANY_TRIES`, `CARD_DISCOUNT_NOT_VALID`, `WALLET_TOO_LOW`, `WALLET_OFF`, `PAYOUT_EXCEEDS_DRAWER`.

**If something fails:** the setup cannot be read → the order is refused with an error, never sold silently without its discount; a wrong rule → switch it off (new orders at once) and remove it from open orders by hand; lost answer → same key, same result, no second voucher or top-up.

## 11. Migration plan and switching off
- One migration per slice, number above the highest of **all** branches at the merge. Additive: new tables, columns with a constant default or NULL, wider value checks in the style of 1.9, two unique indexes replaced by narrower ones, functions re-created. No history rewritten, nothing deleted, so no destructive step to approve. Running it on `erp_local` needs the owner.
- The method "Wallet" is added switched off per branch; new branches get it with the other methods.
- **Down** refuses once a non-manual discount, a version, a voucher, a wallet entry or an order with `promo_rev` exists; else it restores the old functions exactly. Recovery with data: switch off and correct forward, or restore a backup.
- **Everything is off after the migration.** Switches off: no `promotions` in the menu, `promo_rev` NULL, no extra statement, no field at the Counter. Turning a switch off later: new orders at once; sent, unpaid orders finish with what the customer was told; vouchers and bank cards are refused at once unless already on the order. The wallet switched off: no top-up and no spending; pay-back and refund still work, because it is the customers' money.
- **Speed:** switches read with the statement that already reads tax and methods; at most two more statements when on. Aim: at most 10 ms more on Send and Pay, ADR-0021's 200 ms kept, preview in the cart without a server call.

## 12. Acceptance
- AC-1 (a1) With all switches off, the whole POS-5, pay, rider and report suite passes unchanged, and bills, slips, menu answer, day report and Z-report are the same byte for byte or paisa for paisa. Old and new `pos_order_discount_total` agree on 10,000 generated orders with manual discounts and cancellations before payment. One wanted difference: 2.3, a discounted line refunded later.
- AC-2 (a1) A rule, price, switch or limit changed after Send or after payment changes no amount of that order; a reprint a year later shows the same names and amounts.
- AC-3 (a1) Every filter of section 4 alone and together, with the edges: first and last minute, over midnight, weekday, both kinds of "judged by", left-out item in a chosen category, deal in / out, price group price, add-ons.
- AC-4 (a1) Priority, ties, manual on the same line, manual order discount on top, 100 %, limit.
- AC-5 (a1) Add items, part and whole cancel, hold, repeat, credit wait then paid in cash with a credit-only rule, approval wait, area correction, unpaid print, rider out and back, removal by a person: right amount, right record, no double.
- AC-6 (a1) Σ `counted_amount` = bill's `discount_total` in the view, the day report and the Z-report, also after a refund that cancels a discounted line. Cashier, Manager without the code, other branch: 403 / 404.
- AC-7 (a2) Each condition and reward, tiers, "every time", one unit for one offer, delivery free. Two Counters at the last use of a customer's limit: exactly one gets it. Dine-in: no customer offer.
- AC-8 (a2) Refund proposals: 2,400 paid, returned one by one = 0, 1,200, 1,200; all at once = 2,400; with delivery charge 150 the same, the 150 stays; tax on and inside, never more than paid.
- AC-9 (b) 20 parallel uses of one code: one wins. Free after removal or whole cancel, also refused at the door with a rider; not after a write-off. Expired, void, other customer, other items. No full code in any log, audit, list, error or live row. Limit on wrong tries.
- AC-10 (b) Next-order code: issued once also on a repeated request, bound to the customer, handled on refund (Q-M5).
- AC-11 (c) Digits, cap, whole bill only, share and claim to the paisa also after refunds. Nine or more digits are refused and stored nowhere.
- AC-12 (d) Parallel spending, pay-back and refund: never below 0, balance = Σ entries. A plus without a payment is refused by the database as the runtime role and as schema owner with triggers on.
- AC-13 (d) Drawer, shift, Z-report and day report agree with the entries in a mixed day; total sale is without top-ups; the Z-report of a closed day does not move.
- AC-14 (all) Speed with 200 rules, 60 lines, 20,000 customers. Migration on throw-away PostgreSQL 16 and 17: fresh, second run, upgrade with data, grants, down empty and refused.

**Property tests** (random carts, rules and orders of steps): no line, bill or wallet below 0; Σ discounts = `discount_total` ≤ items; the limit holds; returning everything in any steps, each as proposed, gives what was paid for the items; the same input gives the same output in any order of lines or rules; server = Counter copy = a slow, simple second implementation written by QA; send + add = the same cart sent at once when judged by order time; any chain of refunds ≤ paid.

**Old tests that must stay green unchanged:** POS-3 pay, POS-4 riders, POS-5 all, 1.6, 1.8, 1.9, 1.10 shift figures, 3.2, 3.6b / c, 8.1, 9.4. Allowed to change: permission lists, reference documents, migration lists, and the one statement `R3_discounts` (with its copy in POS-5 9.3) that gains `source`.

## 13. Left out, and the room for it
- **Loyalty points:** a source `POINTS`, own points ledger in the form of `pos_wallet_entry`. **Membership card:** a source `MEMBER` or a customer condition in `terms`. **Group prices:** a customer condition on the 3.6b price group, before step 1; not a discount.
- **Splitting a bill:** today one bill per order; `counted_amount` per line would have to be shared out. **Joining tables:** joined orders are worked out as one cart.
- **Booking advance:** money held like the wallet, but tied to a booking: own document, own liability account; not a wallet top-up, because a booking need not have a customer record.
- Not designed: public codes used by many ("EID10"), minimum selling price, message to the customer, vouchers sold for money.

## 14. Risks
1. **Money rules in two places** (server and Counter). Held by one source file, vectors, and the server as the only writer.
2. **The database cannot check that a rule was applied rightly**, only that it is a real version of the branch, within the line or bill, and adds up. The property tests and the second implementation carry this.
3. **Staff misuse:** free item given without the offer, a friend's voucher, invented card digits, a customer's balance, a card or online top-up without the money. Seen in reports, not prevented.
4. **Crowded files** at the Counter: one slice at a time. 9.4 and 10.1 are not on main; their final form must be read again before a2 and before 9.5d is posted. Wallet law and tax: not checked (7.2).

## 15. Owner questions
Recorded as PKQ-238 (Q-M1) to PKQ-247 (Q-M10). "Rec." = recommendation.

| No. | Question | Options | Stops |
|---|---|---|---|
| **Q-M1** | Two discounts fit the same bill, e.g. 10 % on pizza, "Rs 100 off from Rs 2,000" and a voucher. Give all? | (a) **Rec.:** all, as Mahir, but never above the limit of Q-M2; (b) only the biggest one per bill, voucher and bank card included | a1 |
| **Q-M2** | The most that automatic discounts and vouchers together may take off a bill? | (a) **Rec.:** a limit; he says the %. He must know: it can cut a voucher (Rs 500 gives only 425) and the voucher is still used up; (b) no limit | Only switching on |
| **Q-M3** | Who makes discount rules, offers and vouchers? | (a) **Rec.:** only the Owner (as price groups), he can give it to a person; (b) also the Manager | a1 |
| **Q-M4** | "Buy 2, third free." The customer returns one pizza and keeps two. | (a) **Rec.:** he pays for what he keeps at the price without the offer and gets the rest, here nothing; (b) he gets the price of one pizza | a2 |
| **Q-M5** | (1) A bill paid with a voucher is refunded in full. The voucher? (2) A bill gave a code for the next order and is then refunded. The code? | (1) (a) **Rec.:** new code, same value, same end date; (b) it is gone. (2) (a) **Rec.:** void after a full refund; after a part refund, even of nearly all, it stays and the approver sees it; (b) void after any refund | b |
| **Q-M6** | Manager's password for every voucher? | (a) **Rec.:** no, the code is enough, it works once; (b) yes | b |
| **Q-M7** | Do you have a discount deal with a bank today? Which bank, how much, what does the bank pay? | (a) yes, with the details; (b) no: **Rec.** then 9.5c waits | c |
| **Q-M8** | A customer wants his wallet money back in cash. | (a) **Rec.:** yes, a Cashier with a Manager's or Owner's password, they themselves directly; (b) only the Owner; (c) never, only food | d |
| **Q-M9** | How does the customer prove it is his wallet? | (a) **Rec.:** name and phone, balance printed on each receipt; (b) also a 4-digit number he chooses (more work, forgotten numbers) | d |
| **Q-M10** | When to build? | (a) **Rec.:** after the store trial; (b) now, beside it | All |

To be told, not asked: bills stay to the paisa as he decided (PKQ-37); customer offers do not work for dine-in; a voucher is used up at once and does not reduce the delivery charge; everything is off until he switches it on.

## 16. Review record
Independent review 2026-12-25 (documents only, one reviewer): FAIL on 85cf298a (five MAJOR), fixed in 4571bef7, **PASS on 7024c602**; its three MINOR notes on the screens are fixed in the commit after it. Not verified: Mahir's own behaviour, wallet law and tax, speed.

**Defect on main today, proved by the reviewer on a throw-away database, not fixed here:** when a refund takes back a whole line that had its own line discount, the discount section of the day report (`pos_order_discount_total` / `counted_amount`) drops that discount, also for a closed day (example: 726 became 486). Bills, the sales section and the Z-report stay right. Cause: `pos_line_cancelled_quantity` also counts the cancellations of a refund. The fix needs a migration (function re-created) and belongs to 9.5a1 or an own small fix before it; it touches money: two reviewers.

**Owner, 2026-12-25 10:29:** design OK, push allowed ("ok kr do"). PKQ-247 was answered the same day (built after the store trial); PKQ-238 to PKQ-246 are still open; no code before they are answered.
