# Mahir parity slice 1.9 — Pay in Bank and banks list

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). One owner question, **PKQ-117** (two parts), **skipped by the owner 2026-12-19 → DEFAULT (Master) 1a, 2a**; built to its Recommended options (PKQ-103). Section 13 says what changes with the other options.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.9 "Pay in Bank and banks list"); owner-approved Counter design artifact (Main.dc.html: "Pay in Bank" button, "Pay in Bank" window → "Bank chunein" → "Bank mein paid · Send"; note "banks are added by the Owner / Manager in setup"). **PKQ-05 / R-43** CONFIRMED (one Pay & Send; pay first or send first). **PKQ-66** CONFIRMED (card / JazzCash money may be refunded in cash with a Manager / Owner's approval) with its DEFAULT (approver with `pos.refund.approve`, reason, from the refunding cashier's own open shift). **PKQ-90** CONFIRMED (present refund rules stay). **PKQ-91** (slice 1.8 counter discount approval). **PKQ-113** (slice 1.7, Cash & Send kept). Stated to the owner with PKQ-117: a bank payment is **not** counted in the cashier's cash drawer (like card); the day report shows a total per bank. Owner: "code duplectae na krna".
Module: POS (payment methods, Pay window, Counter cart). Screen list: [docs/requirements/mahir-parity/1.9-pay-in-bank.md](../requirements/mahir-parity/1.9-pay-in-bank.md).
Money: **yes** (payments, refunds, shifts, day report). Review: **two separate reviewers** (section 12).

**Build order:** branch `feat/mahir-1.9-pay-in-bank` from main `c3bfd49` (slices 1.1 to 1.8 merged). Backend first: sections 5 and 6 are the contract, so the frontend can build against them in parallel with stubbed `fetch`.

## 1. Scope (allowed files)

Backend (engineer A):
- New migration `backend/migrations/202612310150_pos_bank_methods.sql` (section 5).
- `backend/scripts/runtime-grants.sql`: `account_no` added to the INSERT and UPDATE column lists of `pos_payment_method` (section 5). Main's highest is `202612310100_pos_counter_discount_approval.sql`; **the number may be renumbered at merge** if another thread lands first (the helper of section 5 keeps other threads' values).
- `backend/src/pos/domain/pay-types.ts` (`MethodKind` += `BANK`; `PaymentMethod` += `account_last4`, setup-only `account_no`), `pay-schemas.ts` (`methodCreateSchema`, `methodPatchSchema`: kind `BANK`, `account_no`), `approval-schemas.ts` (`PAY_KINDS` += `BANK`), `report-types.ts` (kind unions += `BANK`).
- `backend/src/pos/persistence/bill-settings-store.ts` (`METHOD_COLUMNS`, create / patch rules), `bill-write.ts` (`readBillContext` JSON += `account_last4`; the reference message), `refund-write.ts` (lines with `'CARD' || 'ONLINE'`, section 8), `report-store.ts` (the `refunded_as_cash` kind cast), `rider-receipt.ts` (comment only; rule already generic), `customer-store.ts` (message text only).
- `backend/src/pos/application/bill-settings-service.ts` (full `account_no` only to `pos.bill.setup`, D-7).
- Tests (section 11). Regenerate `docs/reference/ERROR-CODES.md` (no new code expected) and `DATABASE.md`.

Frontend (engineer B):
- `frontend/src/features/pos/types.ts` (kind unions, method fields), `pay/pay-plan.ts` (`bankPlan`, reference rule), `pay/PayDialog.tsx` (`quick: 'BANK'` mode), `pay/BillingSetupPage.tsx` (Bank kind and account number), `approvals/RefundDialog.tsx` (reference for a BANK payout), `riders/rider-math.ts` (`ReceiveMethodKind`).
- `order/PosPage.tsx`, `order/CartPanel.tsx` (the button, F8). **Shared** with the Counter thread: one engineer at a time.
- `reports/DayReportPage.tsx`, `reports/DaySummary80.tsx`, `pay/shift-parts.tsx` (a "Bank" subtotal under the per-bank lines, F-9) — only if the existing per-method rows do not already render it.
- `messages.ts` (**shared**: add lines only, in a 1.9 block at the end).
- Tests in `frontend/src/features/pos/__tests__/`.

Excluded: any change of an existing ONLINE / CARD method into BANK (kind is fixed; that would be a data rewrite needing owner approval; the owner switches the old one off and adds a bank); `report-sql.ts` (copied verbatim from pos-5-contract 9.3 and compared by a test; it is already per method and needs no change); the cash drawer, `pos_cash_entry`, shift expected cash, day close checks (BANK is not cash, exactly as CARD); bank book, reconciliation, cash deposits to bank (Phase 10); bank discounts (Phase 9); `OrderDetail.tsx`, `OrderHistory.tsx`, `OrderBoard.tsx` (Phase 2 thread; they use the ordinary Pay window, where banks appear as methods automatically); the demo import `data-import/demo-staff-pos.ts` (no bank seeded); new permissions; a new dependency.

## 2. Decisions applied

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | **Banks list = a new payment-method kind `BANK`** in the existing payment methods (Billing setup, `pos.bill.setup`, Owner / Manager). Each bank: name (1–40, unique in the branch as every method) and account number. Pay in Bank offers only BANK methods. JazzCash / Easypaisa stay ONLINE | **PKQ-117 Q1 DEFAULT (Master), skipped 2026-12-19**, built to (a) Recommended | PKQ-117 |
| D-2 | **Transaction / slip number** = the existing per-method setting `reference_required` (on / off per bank) and the existing payment reference (1–40 characters). When on, the payment is refused without it (existing guard) | **PKQ-117 Q2 DEFAULT (Master), skipped 2026-12-19**, built to (a) Recommended. New bank form starts with it **on** (DEFAULT (Master)) | PKQ-117, POS-39 |
| D-3 | **Pay in Bank = Pay & Send** of the cart with **one BANK part for the whole bill** (and the reference). Same route, key, pending pay, retry, refusals, receipt on PAID. No partial bank amount in this window | Design artifact · DEFAULT (Master) for the mechanics | R-43 |
| D-4 | Offered wherever Pay & Send is offered for a **new** order: needs `pos.payment.take`, the cashier's own open shift, and at least one active bank; not on **Market Delivery** (credit only, 1.3 / PKQ-113) and not in Add-items mode | DEFAULT (Master) | R-43, 1.3, 1.7 D-5/D-6 |
| D-5 | Banks are also ordinary methods in the **normal Pay window** (split bills: part cash, part bank; paying a sent order later). Nothing hides them there | DEFAULT (Master), reuse | POS-3 split parts |
| D-6 | **Money**: a bank payment is recorded on the cashier's shift (`pos_payment.shift_id`) but is **not** cash: no `pos_cash_entry`, not in expected cash, no change, no amount given. Shift close and day report already list every method → **one line per bank**; the UI adds a "Bank" subtotal | Stated to the owner (PKQ-117 message) · existing per-method reports | PKQ-117 |
| D-7 | **Account number**: stored as text (4–34 characters after trimming: letters, digits, spaces and hyphens; at least 4 letters / digits; 34 = the longest IBAN). The database derives `account_last4` (last 4 letters / digits). The full number is returned only to holders of `pos.bill.setup` on the setup routes; the Counter, `pos/start`, receipts, reports and audits of payments show only "A/c …1234". Editable by `pos.bill.setup`, audited before / after | DEFAULT (Master) for limits and masking; masked display = design artifact | Design artifact |
| D-8 | **Refunds** (PKQ-90 rules unchanged): a BANK part is refunded by its own method (BANK, with an optional reference) or, by the PKQ-66 rule extended to banks, in **cash** with an approver (`pos.refund.approve`), from the refunding cashier's own open shift, shown as "refunded as cash" in the day report | DEFAULT (Master): bank treated as card / JazzCash | PKQ-66, PKQ-90 |
| D-9 | **Credit collection** (customer pays his udhaar) and **rider receipt** (rider brings back a bank-paid delivery): BANK accepted wherever CARD / ONLINE are accepted today. **Credit (Market Delivery)** keeps CREDIT only | DEFAULT (Master): "like card" | PKQ-117 message |
| D-10 | Shortcut **F8** = Pay in Bank (PKQ-49: shortcuts for payment), ignored while a dialog is open or the button is disabled (1.7 rule) | CONFIRMED (PKQ-49) · DEFAULT (Master) for the key | PKQ-49 |
| D-11 | **1.8 counter discount** still works: a Cashier's cart discount marked "Manager approval needed" opens the approver popup at "Bank mein paid · Send", and the password travels in that one call | CONFIRMED (PKQ-91) | 1.8 D-3 |
| D-12 | Labels are ours: "Pay in Bank", "Bank chunein", "Bank mein paid · Send", "A/c …1234" (design artifact), no Mahir text | parity rule | ADR 2026-12-17 |

## 3. Design choice and reuse

**No new payment path.** A bank is a payment method; the bill, the payment part, the shift, the receipt, the refund and the report already work per method. The slice widens the shared value lists (`kind` / `method_kind` / `payout_kind`: only **widened**, never narrowed), adds one column with its derived last-4 column, and adds one Counter entry point. Reuse:

- **Setup** = POS-3 `POST / PATCH /api/pos/payment-methods` (`pos.bill.setup`) and `BillingSetupPage`; the kind list gains Bank and the form gains "Account number".
- **Pay in Bank** = the 1.7 Cash & Send pattern: `payAndSend('BANK')` → `setPay({ …, quick: 'BANK' })` → `PayDialog`, same CART target, key, pending pay, retry and receipt. The only new logic is the starting plan `bankPlan(total, method)` = one part of the chosen bank for the whole total (beside `exactCashPlan`), and a compact body in `PayDialog` (bank tiles + reference) instead of the split-parts editor. `pay()` is unchanged, so 1.8's `counterApproval` path and credit / refusal handling apply unchanged.
- **Reports** = existing `by_method` rows (shift `shift-sql.ts`, day report `R2_methods`, `DaySummary80`): BANK rows appear automatically, one per bank.
- **Refunds** = POS-5 refund per payment part; only the kind lists in the CHECK and in `refund-write.ts` gain BANK.

Rejected: (a) a separate `pos_bank` table linked to an ONLINE method — two lists for one thing, and every payment / refund / report would need a join to know "bank"; (b) one list for all online methods (PKQ-117 Q1 option b) — Pay in Bank would then show JazzCash too (kept as the switch in section 13); (c) a new route "pay in bank" — duplicate of Pay & Send.

## 4. Every place that switches on payment kind

Found by grep on `c3bfd49` (`'ONLINE'`, `'CARD'`, `kind === '…'`, `method_kind`, `payout_kind`). The implementer greps again on the branch head and lists later finds in the build notes; QA checks the list.

| # | Place | Today | 1.9 |
|---|---|---|---|
| K-1 | SQL `pos_payment_method.kind` CHECK (202612140010) | CASH / CARD / ONLINE / CREDIT | += BANK |
| K-2 | SQL `pos_payment_method_reference` | reference only for CARD / ONLINE | += BANK |
| K-3 | SQL `pos_payment.method_kind` CHECK; `pos_payment_by_kind` | ELSE branch = no tendered / customer | += BANK; `by_kind` unchanged (ELSE covers BANK) |
| K-4 | SQL `pos_credit_collection.method_kind` CHECK; `…_by_kind` | CASH / CARD / ONLINE | += BANK (D-9); `by_kind` unchanged |
| K-5 | SQL `pos_refund_part.method_kind`, `payout_kind` CHECKs; `pos_refund_part_by_kind` | cash payout of CARD / ONLINE; reference for CARD / ONLINE payout | += BANK in all three (D-8) |
| K-6 | SQL guards `pos_guard_payment`, `pos_guard_credit_collection` (`reference_required`), cash-entry SALE (CASH only), bill paid checks (CASH change, CREDIT ledger), rider settlement cash (CASH only), Market Delivery (CREDIT only, 202612240010) | generic or CASH / CREDIT only | **unchanged** (BANK behaves as CARD) |
| K-7 | `pos/domain/pay-types.ts` `MethodKind`; `report-types.ts` `by_method.kind`, `refunded_as_cash.kind` | 4 kinds; CARD / ONLINE | += BANK |
| K-8 | `pos/domain/pay-schemas.ts` `methodCreateSchema` (new method is CARD or ONLINE) | — | CARD / ONLINE / BANK; `account_no` required iff BANK |
| K-9 | `pos/domain/approval-schemas.ts` `PAY_KINDS` (refund payout) | 4 kinds | += BANK |
| K-10 | `persistence/bill-settings-store.ts` `patchMethod` (reference only for card / online), seed (Cash, Card, Credit) | — | reference also for BANK; `account_no` only on BANK; seed unchanged |
| K-11 | `persistence/bill-write.ts` (cash tendered, credit customer, reference not on CASH / CREDIT) | generic | unchanged (message "card, online or bank") |
| K-12 | `persistence/refund-write.ts` l.72 (own method or cash), l.75 (reference only on card / online payout), l.219 (cash out of CARD / ONLINE parts) | CARD / ONLINE | += BANK |
| K-13 | `persistence/report-store.ts` l.162–165 `refundedAsCash` kind cast | CARD / ONLINE | += BANK |
| K-14 | `persistence/rider-receipt.ts`, `customer-store.ts` (refuse CREDIT only) | generic | unchanged (BANK accepted, D-9; texts) |
| K-15 | `persistence/shift-sql.ts`, `report-sql.ts`, `receipt-sql.ts`, `rider-dispatcher-sql.ts`, `credit-request-store.ts`, `pay-and-send.ts` | CASH / CREDIT special, rest per method | unchanged |
| K-16 | FE `types.ts` l.440 `MethodKind`, l.707 `PaymentMethodInput.kind`, l.765 hand-over `method_kind`, l.821 `PayKind`, l.973–975 report kinds | — | += BANK; `PaymentMethod` += `account_last4`, `account_no?` |
| K-17 | FE `pay/pay-plan.ts` l.150 (reference required for CARD / ONLINE) | — | += BANK; new `bankPlan` |
| K-18 | FE `pay/PayDialog.tsx` l.1083 (reference field), l.850 method order, l.151 offered list | — | reference for BANK; order unchanged (BANK = 1); `quick: 'BANK'` |
| K-19 | FE `pay/BillingSetupPage.tsx` l.37 `KIND_LABELS`, l.299 / 354 kind choice, l.305 `referenceAllowed` | — | Bank label, choice, account number field |
| K-20 | FE `approvals/RefundDialog.tsx` l.273 (reference for CARD / ONLINE payout) | — | += BANK |
| K-21 | FE `riders/rider-math.ts` l.71 `ReceiveMethodKind`; `riders/ReceiveDialog.tsx`, `pay/CustomersPage.tsx`, `pay/CreditDecision.tsx`, `receipt/RefundSlip.tsx` (generic non-CASH / non-CREDIT) | — | type += BANK; logic unchanged |

## 5. Database

One migration, `202612310150_pos_bank_methods.sql`. Additive: no row is written or rewritten, no table or trigger is added. **Grants change**: `backend/scripts/runtime-grants.sql` grants `pos_payment_method` by column list (INSERT `id, branch_id, name, kind, reference_required, sort_order, active, created_by`; UPDATE `name, reference_required, sort_order, active, updated_by`); `account_no` is added to **both** lists. `account_last4` is generated and never granted for writing; SELECT is already table-wide. `DROP CONSTRAINT` only replaces a CHECK with a wider one in the same migration.

```sql
-- Up Migration
-- Mahir parity slice 1.9, Pay in Bank and banks list (docs/engineering/mahir-1.9-pay-in-bank-contract.md 5;
-- PKQ-117 skipped → DEFAULT (Master), built to its Recommended options). Additive only; no row is written or rewritten.
-- 1. A payment method may be a BANK: the restaurant's bank account (name + account number), added by the
--    Owner / Manager (pos.bill.setup). It may require a transaction / reference number. Not cash: never in the drawer.
-- 2. Payments, credit collections and refund parts accept BANK where they accept CARD / ONLINE.
-- pg_temp.mahir19_set_values: copy pg_temp.mahir16_set_values of 202612270010_pos_order_drafts.sql unchanged (renamed).
SELECT pg_temp.mahir19_set_values('pos_payment_method', 'pos_payment_method_kind_check', 'kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_payment', 'pos_payment_method_kind_check', 'method_kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_credit_collection', 'pos_credit_collection_method_kind_check', 'method_kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_method_kind_check', 'method_kind', ARRAY['BANK'], ARRAY[]::text[]);
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_payout_kind_check', 'payout_kind', ARRAY['BANK'], ARRAY[]::text[]);

ALTER TABLE pos_payment_method
  ADD COLUMN account_no text,
  ADD COLUMN account_last4 text GENERATED ALWAYS AS (right(regexp_replace(account_no, '[^A-Za-z0-9]', '', 'g'), 4)) STORED,
  DROP CONSTRAINT pos_payment_method_reference,
  ADD CONSTRAINT pos_payment_method_reference CHECK (kind IN ('CARD', 'ONLINE', 'BANK') OR NOT reference_required),
  ADD CONSTRAINT pos_payment_method_account CHECK ((kind = 'BANK') = (account_no IS NOT NULL)
    AND (account_no IS NULL OR (char_length(account_no) BETWEEN 4 AND 34 AND account_no = btrim(account_no)
      AND account_no ~ '^[A-Za-z0-9]([A-Za-z0-9 -]*[A-Za-z0-9])?$'
      AND char_length(regexp_replace(account_no, '[^A-Za-z0-9]', '', 'g')) >= 4)));
COMMENT ON COLUMN pos_payment_method.account_no IS
  'BANK only: the restaurant''s account number as typed (slice 1.9). Shown in full only on the setup screen.';
COMMENT ON COLUMN pos_payment_method.account_last4 IS 'Derived: last 4 letters / digits of account_no, the only part shown on the Counter, receipts and reports.';

ALTER TABLE pos_refund_part
  DROP CONSTRAINT pos_refund_part_by_kind,
  ADD CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (payout_kind = method_kind OR (payout_kind = 'CASH' AND method_kind IN ('CARD', 'ONLINE', 'BANK')))
    AND (reference IS NULL OR payout_kind IN ('CARD', 'ONLINE', 'BANK')));

-- Down Migration
-- Refuses (and changes nothing) once any BANK method exists: a payment method is never deleted (it is the record
-- of where money went), and every BANK payment, collection or refund part names one. Otherwise it restores the
-- CHECKs and removes the two account columns, which are empty (account_no is set only on BANK rows).
LOCK TABLE pos_payment_method, pos_payment, pos_credit_collection, pos_refund_part IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_payment_method WHERE kind = 'BANK') THEN
    RAISE EXCEPTION 'Rollback of slice 1.9 refused: bank payment methods exist';
  END IF;
END $$;
-- pg_temp.mahir19_set_values: the same copy as in Up.
ALTER TABLE pos_refund_part
  DROP CONSTRAINT pos_refund_part_by_kind,
  ADD CONSTRAINT pos_refund_part_by_kind CHECK ((method_kind = 'CREDIT') = (customer_id IS NOT NULL)
    AND (payout_kind = method_kind OR (payout_kind = 'CASH' AND method_kind IN ('CARD', 'ONLINE')))
    AND (reference IS NULL OR payout_kind IN ('CARD', 'ONLINE')));
ALTER TABLE pos_payment_method
  DROP CONSTRAINT pos_payment_method_account,
  DROP CONSTRAINT pos_payment_method_reference,
  ADD CONSTRAINT pos_payment_method_reference CHECK (kind IN ('CARD', 'ONLINE') OR NOT reference_required),
  DROP COLUMN account_last4,
  DROP COLUMN account_no;
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_payout_kind_check', 'payout_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_refund_part', 'pos_refund_part_method_kind_check', 'method_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_credit_collection', 'pos_credit_collection_method_kind_check', 'method_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_payment', 'pos_payment_method_kind_check', 'method_kind', ARRAY[]::text[], ARRAY['BANK']);
SELECT pg_temp.mahir19_set_values('pos_payment_method', 'pos_payment_method_kind_check', 'kind', ARRAY[]::text[], ARRAY['BANK']);
```

Notes for the engineer:
- **Constraint names**: the inline CHECKs were named by PostgreSQL (`<table>_<column>_check`). `pos_payment_method.kind` and `pos_payment.method_kind` both give `pos_payment_method_kind_check`, on different tables (allowed). Confirm every name with `pg_constraint` on a fresh database before writing the migration; the helper raises if a name is missing or the CHECK is not a plain value list, so a wrong name fails loudly.
- **Down without BANK rows** drops two columns that are always NULL there (guarded): no data is lost. With a BANK row it refuses, so no history is touched. A BANK payment cannot exist without a BANK method (FK on `(method_id, branch_id, method_kind)`).
- The existing triggers (`pos_guard_money_master`: kind fixed, updated_at; no delete / truncate) cover the new columns unchanged. `account_no` may be edited (D-7); the money audit keeps before / after.
- Locks: each `ALTER` takes the small master table / payment tables briefly and re-validates the rows (payments: a full scan for the widened CHECKs; acceptable at this restaurant's size, run outside service hours).

Proof (backend engineer, on a disposable database only, never `erp_local`): a fresh run of all migrations; a re-run is a no-op; an upgrade from `202612310100` with POS-3/5 data present (cash, card, online, credit payments, a card part refunded in cash) — all rows stay valid; a BANK method without `account_no`, a non-BANK method with one, `account_no` of 3 or 35 characters, with a leading space or a `/`, are refused; `account_last4` of `'0123-4567890-01'` is `'9001'`; a BANK payment part with `tendered` or `customer_id` is refused, with a reference accepted; a BANK refund part paid out as BANK or CASH accepted, as CARD refused; down without BANK rows restores every CHECK and the column list; down with one BANK method refuses and changes nothing; `runtime-grants.sql` applies.

## 6. API

No new route. Changed shapes (POS-3 6.9):

| Route | Change |
|---|---|
| `GET /api/pos/payment-methods` (`pos.order.view`) | `PaymentMethod` += `account_last4: string \| null`; += `account_no: string \| null` **only** when the caller holds `pos.bill.setup` (otherwise the key is absent) |
| `POST /api/pos/payment-methods` (`pos.bill.setup`) | `kind`: `CARD \| ONLINE \| BANK`; `account_no?: string` — required for BANK, refused otherwise (`400 VALIDATION_ERROR`, path `account_no`); trimmed, rules of D-7. Answer `201` with `account_no` |
| `PATCH /api/pos/payment-methods/:id` (`pos.bill.setup`) | `account_no?: string` (BANK only; else `400 VALIDATION_ERROR`); `reference_required` now allowed on BANK. Kind stays fixed |
| `GET /api/pos/start` | `payment_methods[]` gains `account_last4` (never `account_no`) |
| `POST /api/pos/orders/pay-and-send`, `POST /api/pos/orders/:id/pay`, credit collection, rider receipt, refund | unchanged bodies; a BANK `method_id` is accepted where a CARD / ONLINE one is. `payout_kind` accepts `BANK`. Errors as today (`NO_OPEN_SHIFT`, reference missing → `400 VALIDATION_ERROR`, inactive method, …) |
| Bills, receipts, shift, day report | unchanged shapes; `method_kind` / `kind` may be `BANK`. Receipts print the method name and reference as today (no account number) |

New error codes: **none**. A Pay in Bank body is exactly a Pay & Send body: `payment.parts = [{ method_id: <bank>, amount: <bill total>, reference?: <1–40> }]`.

## 7. Backend places touched

| # | Where | 1.9 |
|---|---|---|
| B-1 | migration | section 5 |
| B-2 | `pay-types.ts`, `report-types.ts`, `approval-schemas.ts` | K-7, K-9 |
| B-3 | `pay-schemas.ts` | K-8: `account_no` = trimmed text, 4–34, `^[A-Za-z0-9]([A-Za-z0-9 -]*[A-Za-z0-9])?$`, ≥ 4 letters / digits; create: required iff BANK (`superRefine`); patch: optional |
| B-4 | `bill-settings-store.ts` | `METHOD_COLUMNS` += `account_no, account_last4`; insert / update `account_no`; patch refuses `account_no` on non-BANK and allows `reference_required` on BANK (K-10); audit row carries the full method (setup data) |
| B-5 | `bill-settings-service.ts` | `methods()` strips `account_no` unless the caller holds `pos.bill.setup` (one helper `forCaller(method, auth)`); `pos/start` path uses `readBillContext`, which selects `account_last4` only |
| B-6 | `bill-write.ts` | `readBillContext` JSON += `account_last4`; message "only a card, online or bank part has a reference" |
| B-7 | `refund-write.ts`, `report-store.ts` | K-12, K-13 |

## 8. Refunds of a bank part (POS-5, PKQ-90 rules kept)

7 days, per payment part, approval rules: unchanged. A BANK part: `payout_kind` BANK (money sent back by the bank outside the system, reference optional, nothing from the drawer) or CASH (PKQ-66 extended, D-8: needs an approver holding `pos.refund.approve`, never self-approved, from the refunding cashier's own open shift, never above the drawer; the receipt line says "Meezan Bank — paid in cash"; the day report counts it in "refunded as cash"). No other payout.

## 9. Frontend

| # | Where | 1.9 |
|---|---|---|
| F-1 | `pay/pay-plan.ts` | `bankPlan(total, method)` = `[draftOf(method, paisaOf(total), false)]`; the reference check (l.150) includes BANK |
| F-2 | `pay/PayDialog.tsx` | `quick?: 'CONFIRM' \| 'BANK'`. `BANK` (CART target, not credit-only): offered = active BANK methods; body = title "Pay in Bank", Total, "Bank chunein" tiles (name + "A/c …{last4}", first by setup order preselected; picking a tile replaces the plan with `bankPlan`), field "Transaction / reference no." (required text when the bank's `reference_required`), the 1.9 note line only when there is no bank, buttons "Cancel" and **"Bank mein paid · Send"** (= `pay()`, Enter when valid). Everything after `pay()` is today's flow (pending pay, retry, refusals, 1.8 `counterApproval` popup, receipt) |
| F-3 | `order/PosPage.tsx` | `payAndSend(quick?: 'CONFIRM' \| 'BANK')`; `bankOff` = no active BANK method → "Koi bank set nahi — Owner / Manager setup mein bank add karein"; F8 in the one `keydown` listener (same guards as F9) |
| F-4 | `order/CartPanel.tsx` | prop `payInBank?: { blocked: string \| null; onClick } \| null` (absent without `pos.payment.take`, on Market Delivery, in Add-items mode). Row 2 becomes `[Send …] [Pay in Bank] [Pay & Send]` (design artifact: 1fr 1fr 1.2fr), outline green like the design; the 1.7 row above unchanged. Disabled like Pay & Send (`payBlocked`) or by `bankOff`; hint "F8" |
| F-5 | `pay/BillingSetupPage.tsx` | kind label "Bank"; the new-method form offers Card / Online / Bank; Bank shows "Account number" (required, D-7 rules, server message shown); "Transaction number zaroori" checkbox (= `reference_required`, starts on for Bank); the methods table shows "A/c …{last4}" in the list and the full number in the edit form |
| F-6 | `approvals/RefundDialog.tsx` | reference field for a BANK payout; the cash choice for a BANK part as for card / online |
| F-7 | `types.ts`, `riders/rider-math.ts` | K-16, K-21 |
| F-8 | `messages.ts` | the texts above (Roman Urdu / design labels) |
| F-9 | day report, 80 mm summary, shift close | the per-method rows already list each bank; add one **"Bank (total)"** row = sum of BANK rows, after them. No change to the expected-cash figure |

Owner sees (screenshots 1366×768, light and dark) before the frontend merge: the cart with Pay in Bank, the Pay in Bank window with two banks and the reference field, Billing setup adding a bank, the shift close and day report with two bank lines and the Bank total.

## 10. Must / Must not / Done when

Must: sections 2, 5, 6 and 9; pay only through `PayDialog` and the existing pay routes; one payment-method list.
Must not: add a route, a permission, an error code or a dependency; rewrite or re-kind any existing method or payment; count a bank payment in the cash drawer or expected cash; show the full account number outside the setup routes / screen (Counter, `pos/start`, receipts, reports, toasts); edit `report-sql.ts`, `OrderDetail.tsx`, `OrderHistory.tsx`, `OrderBoard.tsx`; change refund, discount or credit rules.
Done when: backend typecheck, lint and **all** tests pass, including the migration proof of section 5 on a disposable database; frontend typecheck, lint, all unit tests and build pass on Node 24; the new tests of section 11 pass; existing tests changed only where needed (listed in the build notes; expected: CartPanel row tests, BillingSetupPage kind list); screenshots (Master); two independent reviewers PASS on the exact commit.

## 11. Test list

Server (integration, per-run schema): create a BANK method (Manager) → 201 with `account_no` and `account_last4`; missing / bad `account_no` → 400; `account_no` on CARD → 400; Cashier cannot create (403); list as Cashier → `account_last4` only, no `account_no` key; `pos/start` → no `account_no`; patch account number → audited before / after. Pay & Send with one BANK part (reference required on) without reference → 400, nothing written; with reference → PAID, one `pos_payment` BANK row on the cashier's shift, **no `pos_cash_entry`**, shift expected cash unchanged, shift `by_method` and day report `R2_methods` show the bank line; two banks → two lines. Split cash + bank → cash entry for the cash part only. Inactive bank → refused. Market Delivery with a BANK part → refused (existing 1.3 rule). Pay a sent order with BANK → PAID. Credit collection by BANK → accepted, not in the drawer. Rider receipt with BANK → accepted. Refund of a BANK part as BANK (with reference) → no drawer change; as CASH without approver → refused as card today; with approver → cash out of the refunder's shift, "refunded as cash" row kind BANK. Cashier counter discount (1.8) + Pay & Send BANK with approver → one transaction. Replay with the same key → same bill. Migration proof of section 5.
Frontend: `bankPlan` unit cases; Pay in Bank button only for new orders with `pos.payment.take`, absent on Market Delivery / Add-items; disabled without shift and without an active bank (text); F8 opens it, inert with a dialog open; tiles show "A/c …4521", first preselected, picking another changes the part; reference required only for banks with the setting; "Bank mein paid · Send" posts `pay-and-send` with one BANK part = total; retry / refusal as Pay & Send; with a COUNTER cart discount the approver popup opens first; normal Pay window lists banks; Billing setup adds a bank with account number and shows it masked in the list; RefundDialog BANK payout reference; day report Bank total row.

## 12. Money and review gate

**Money-related**: payments, shift money, refunds and the day report. Two separate reviewers (one QA, one Security / Review). The Security reviewer checks in particular: a bank payment never touches the cash drawer or expected cash; the cash payout of a bank part needs the PKQ-66 approver exactly as card; the full account number never leaves the setup routes (`pos/start`, list for non-setup users, receipts, reports, live rows, logs); the widened CHECKs cannot let a BANK part carry tendered / change / customer; Down refuses with BANK data; no existing row is rewritten.

## 13. Open questions (for the Master → owner)

**PKQ-117 (skipped by the owner 2026-12-19 → DEFAULT (Master) 1a, 2a)** — built to the Recommended options:
- **Q1 Banks list.** (a, Recommended, built) a separate "Bank" kind: Owner / Manager add bank name + account number in setup; Pay in Bank shows only banks; JazzCash / Easypaisa stay Online. (b) all in one online list. *If (b)*: no BANK kind; Pay in Bank lists the ONLINE methods, `account_no` moves to ONLINE (optional), K-1…K-21 mostly fall away; about half a day of change, most of section 5 dropped.
- **Q2 Transaction / slip number.** (a, Recommended, built) per-bank setting "number required" on / off (the existing `reference_required`). (b) always required: the bank form hides the setting and the API forces `reference_required = true` for BANK (plus a CHECK `kind <> 'BANK' OR reference_required`); about an hour. (c) never: the field is hidden in Pay in Bank and the setting is off for banks; about an hour.

DEFAULTs (Master) the owner sees in the design, not separate questions: D-4 (where the button shows), D-5 (banks also in the ordinary Pay window, so split bills work), D-7 (account number limits; full number only on the setup screen), D-8 (a bank payment may be refunded in cash with a Manager's approval, like card / JazzCash under PKQ-66), D-9 (banks accepted for udhaar collection and rider receipts), D-10 (F8). **Possible extra question for the owner** (only he can say; the Master decides whether to ask or leave as DEFAULT): D-8 and D-9 extend owner rules made for card / JazzCash to banks; if he wants a bank payment refunded **only** to the bank (never cash), it is a one-line change in K-5 / K-12 (BANK left out of the cash-payout list).

## 14. Risks

- **PKQ-117 (DEFAULT, owner may still change)**: option (b) of Q1 removes most of the migration; build the backend after the owner's look at the design, or accept the rework.
- **Existing ONLINE methods used as banks** (for example "Meezan transfer" created as Online) stay Online; their history stays under Online. The owner switches them off and adds banks; no data is converted (that would be a data rewrite).
- **Shared files**: `PosPage.tsx`, `CartPanel.tsx`, `PayDialog.tsx`, `pay-plan.ts` (Counter thread; one engineer at a time); `messages.ts` (append only); `types.ts` (POS-wide). Slice 1.10 (top bar, cash handover) touches shift screens: coordinate F-9.
- **Migration number** 202612310150 (renumbered from 202612310110 at the merge of main 835e24e, where Menu 3.4 food timing took 202612310110, and again from ...0120 at the merge of main c2c9544, where Recipe 5.4 production took 202612310140); the value-list helper keeps other threads' values; constraint names must be confirmed (section 5).
- **Widened CHECKs on `pos_payment`** re-validate all payment rows once (full scan) during the migration.
- **Mahir fields not verified in the repository** (screen list evidence gap).
- **Account number is visible to every holder of `pos.bill.setup`** and in the money audit of method changes; it is the restaurant's own receiving account (customers are given it to transfer), not a secret, so no encryption is proposed.
