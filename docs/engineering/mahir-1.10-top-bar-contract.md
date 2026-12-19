# Mahir parity slice 1.10 — Top bar: Add Expense, Expense List, Cash Handover, Register Detail

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). Four owner questions, **PKQ-126 … PKQ-129, asked 2026-12-19 and CONFIRMED (a) by the owner the same day ("1 a. 2 a. 3a.4a")**; rows that depend on them are marked **CONFIRMED PKQ-xxx (a)**; section 13 keeps the other options for history.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.10 "Top bar"); the owner-approved Counter design artifact (Main.dc.html: the "Register" toolbar under the header with **+ Add Expense**, **Expense List**, **Cash Handover**, **Register Detail** and "Drawer mein cash"; dialogs `dExp`, `dList`, `dHand`, `dReg`). **PKQ-06** CONFIRMED (the cashier sees the system's figures; float typed, cash in / out with a reason, Reviewed mark). **PKQ-36** (difference needs a reason). **PKQ-34 / R-61** (money at the POS goes into the receiving cashier's account). **PKQ-86** (Purchaser removed; purchaser cash is an ordinary Cash out). **PKQ-91** (the 1.8 approver popup, user name + password). **PKQ-93** (new tables carry a branch). **PKQ-95** DEFAULT (full accounting is Phase 10). Owner: "code duplectae na krna".
Module: POS (shifts and the cashier's cash account, day report). One small **Identity** change: the 1.8 step-up check accepts a second purpose (section 4). Screen list: [docs/requirements/mahir-parity/1.10-top-bar.md](../requirements/mahir-parity/1.10-top-bar.md).
Money: **yes** (shifts and cash, day close, an approval-style password check). Review: **two separate reviewers** (section 12).

**Build order:** branch `feat/mahir-1.10-top-bar` from main (slices 1.1 to 1.9 merged). Backend first: sections 5 and 6 are the contract, so the frontend can build against them with stubbed `fetch`. Register Detail (F-6) needs only existing routes plus the new figure fields and may be built first.

## 1. Scope (allowed files)

Backend (engineer A):
- New migration `backend/migrations/202612310230_pos_expenses_handover.sql` (section 5). Renumbered from 0180 to 0190 at the first merge of main, and from 0190 to 0210 at the merge of main with Phase 5.6 (`202612310200_inventory_expiry_label`), then to 0230 (0210 and 0220 are reserved for Stock 4.3 and Menu 3.7), so it stays the newest migration; the value-list helper keeps other threads' values.
- `backend/scripts/runtime-grants.sql`: grants of `pos_expense_head` and the new `pos_cash_entry` insert columns (section 5.4).
- `backend/src/identity/application/auth-service.ts`: `ApproverCheck.permission` / `purpose` widened, `shiftId` added, the 403 message made purpose-neutral (section 4). Nothing else in Identity.
- `backend/src/pos/application/approver-port.ts`: the same widening; `checkCounterApprover` takes `permission`, `purpose`, `shiftId` (the discount callers pass today's values). No second verifier.
- `backend/src/pos/domain/order-schemas.ts` (`withoutApproverPassword` also strips `receiver.password`), `pay-schemas.ts` (`cashEntrySchema` widened; `expenseHeadCreateSchema`, `expenseHeadPatchSchema`, `expensesQuerySchema`), `pay-types.ts` (`CashEntry`, `ShiftFigures`, `ExpenseHead`, `ExpenseRow`), `report-types.ts` (section 7).
- `backend/src/pos/application/shift-service.ts` (cash entry steps of section 6.2; `expenses()`), `bill-settings-service.ts` (expense heads, same pattern as payment methods), `payment-repository.ts` (interface).
- `backend/src/pos/persistence/shift-sql.ts` (`cashOutInShift` with head / receiver / correction, `readFigures`, `readEntries`, the replay read, the expense list), `bill-settings-store.ts` (expense heads list / create / patch), `report-sql.ts` (one new constant `CASH_OUT_SPLIT_SQL` **outside** `REPORT_SQL`, as `STOCK_LINKS_SQL`), `report-store.ts` (runs it in the same transaction and fills the new fields), `pg-pos-payment-repository.ts` (wiring).
- `backend/src/pos/domain/report-csv.ts` (new shift columns **appended at the end**).
- `backend/src/pos/api/register-pos-payments.ts` (pass `{ verifier, meta }` to the cash-entry route; the expense-heads and expenses routes). `app.ts` already passes the verifier: unchanged.
- Tests (section 11). Regenerate `docs/reference/ERROR-CODES.md` and `DATABASE.md`; `docs/reference/PERMISSIONS.md`: the description of `pos.bill.setup` gains "expense heads" (D-3).

Frontend (engineer B):
- New `frontend/src/features/pos/pay/RegisterBar.tsx` (the toolbar), `pay/ExpenseListDialog.tsx`, `pay/RegisterDetailDialog.tsx`.
- `pay/shift-parts.tsx`: `CashEntryDialog` gains a `purpose` (plain / expense / handover / correction); `ShiftFiguresView` shows the split cash-out lines and the per-head list; the entries list shows head / receiver / "corrected".
- `pay/BillingSetupPage.tsx` (an "Expense heads" section, the payment-methods pattern), `pay/MyShiftPage.tsx` (entries labels only, if not covered by `ShiftFiguresView`), `pay/ShiftsPage.tsx` (same).
- `pay/receipt/Receipts.tsx` (`ShiftReport`: the split lines and `ENTRY_LABELS`; new `ExpenseListSlip`), `reports/DayReportPage.tsx`, `reports/DaySummary80.tsx` (the split lines, F-8).
- `order/PosPage.tsx`: render `RegisterBar` once under the header. **Shared** with the Counter thread: one engineer at a time; the change is the one mount and the current-shift refresh after a save.
- `types.ts`, `messages.ts` (**shared**: add lines only, in a 1.10 block at the end).
- Tests in `frontend/src/features/pos/__tests__/`.

Excluded: a new cash kind in `pos_cash_entry` (D-1); `REPORT_SQL` and `docs/engineering/pos-5-contract.md` 9.3 (contract text compared by a test; the split is a separate statement); approval of expenses (PKQ-127 (a)); expense bill photos and any file storage (PKQ-128 (a)); handover at shift change / float carried to the next cashier (PKQ-129 (a) keeps "each cashier types his own float", PKQ-06); a list of Manager / Owner names on the Counter (1.8 refused it: it shows who can approve); expense ledger, chart of accounts, expenses paid from bank or the owner's pocket, monthly expense reports (Phase 8 / 10, PKQ-95); editing or deleting any cash entry; seeding expense heads; login, sessions, lockout settings, quick login; `OrderDetail.tsx`, `OrderHistory.tsx`, `OrderBoard.tsx`; new permissions; a new dependency.

## 2. Decisions applied

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | **No new cash kind.** An expense and a cash handover are `pos_cash_entry` rows of kind **CASH_OUT** with one of two new references: `expense_head_id` (+ the head's name copied, as `pos_payment.method_name`) or `handover_to` (the receiver). Neither = a plain Cash out, exactly as today. Reason: the drawer guard (`409 CASH_OUT_EXCEEDS_DRAWER`, application and trigger), expected cash = sum of entries, the shift close, the SHIFT / CASH_OUT money audit, the Idempotency-Key, `cash_out_total` and R2_shifts `cash_out` all keep working with no change; every report that already counts cash out stays right. A new kind would have to be added to every one of them (and to POS-5's contract SQL) for no gain | DEFAULT (Architect), as ASSUMED in the screen list | screen list 3 |
| D-2 | **Who records an expense**: the holder of `pos.cash.inout` (Cashier, Manager, Owner), only into **his own open shift**, from his drawer. Same rule as Cash out today | **CONFIRMED PKQ-126 (a)** | PKQ-126, pos-3 3.7 |
| D-3 | **Expense heads** = a per-branch list `pos_expense_head` (name 1–40, unique in the branch, sort order, active), kept by holders of **`pos.bill.setup`** (Owner, Manager) in Billing setup, beside payment methods. **Never deleted, switched off**; a switched-off head is not offered, past entries keep their copied name. No starting list is seeded (the design's sample heads are examples, not an approved list). Reuse of `pos.bill.setup` instead of a new permission: it is already "the Owner / Manager setup of the money lists at the counter" (payment methods, banks, receipt text); a new permission would need an owner decision for no different holder | **CONFIRMED PKQ-126 (a)** (who keeps it) · DEFAULT (Architect) for the permission | PKQ-126, 1.9 D-1 pattern |
| D-4 | **An expense needs a head and a reason** (Tafseel / wajah, the existing 3–200 characters). The head must be active and of the branch | DEFAULT (Master), design `dExp` | design, pos-3 3.7 |
| D-5 | **No approval** for any expense amount; every expense shows in Register Detail, Expense List, the shift close and the day report, and the Manager sees it at shift review | **CONFIRMED PKQ-127 (a)** | PKQ-127, PKQ-06 |
| D-6 | **No photo** of the expense bill in 1.10 | **CONFIRMED PKQ-128 (a)** | PKQ-128 |
| D-7 | **Cash handover** = during his open shift the cashier gives drawer cash to a **named Manager / Owner**, who **confirms on the spot** by typing his user name + password on the cashier's screen. Receiver = an active user of the branch holding **`pos.shift.manage`** (Owner, Manager: the people who answer for shift cash), not the cashier himself, not STATION / KITCHEN, not waiting to change his password. The check is the **1.8 `verifyApprover`**, unchanged in its rules (S-1 … S-9 of the 1.8 contract): no session or token, same scrypt check, wrong-password counter and lock as login, the per-cashier throttle, the uniform 403 / 423 / 429, the password never stored, logged or echoed | **CONFIRMED PKQ-129 (a)** · DEFAULT (Architect) for `pos.shift.manage` | PKQ-129, PKQ-91, 1.8 contract 4 |
| D-8 | Handover **reason is optional** (design: "Wajah (optional)"): the receiver's confirmation is the record. When typed, the existing 3–200 rule. The handover can never exceed the drawer (existing guard). The next cashier still types his own float (PKQ-06) | DEFAULT (Master), design `dHand` | design, PKQ-06 |
| D-9 | **Corrections, never edits or deletes**: a wrong expense is undone by a **Cash in** with a reason that names the expense (`corrects_entry_id`), for the **full amount**, in the **same open shift**, once per expense. The cashier then records the right expense. Both rows stay; the expense shows "corrected" and the head totals are net of corrections. A plain Cash in (no link) stays as today. After the shift is closed the cashier cannot correct; the Manager sees it at review (existing rule: only the shift's own cashier writes, only while OPEN). A handover is not corrected this way (the receiver confirmed it); money given back is a plain Cash in with a reason | DEFAULT (Master); design note "ulta Cash in wajah ke saath" | design `dList`, guardrail 7 |
| D-10 | **Expense List**: without `pos.shift.manage` the list holds only the caller's **own shifts** (the `maySee` rule of `GET /api/pos/shifts/:id`), opening on his current open shift; with `pos.shift.manage` every shift of the branch. Filters: business day, head, cashier (cashier filter only with `pos.shift.manage`). Totals: gross, corrections, net, per head. Print (80 mm slip) | DEFAULT (Master) from existing permissions | screen list 3, design `dList` |
| D-11 | **Register Detail** = `ShiftFiguresView` (compact) of the caller's open shift in a top-bar popup, plus the lines **Expense**, **Cash handover**, **Other cash out** (their sum = today's Cash out) and the per-head expense list; Print (80 mm) = the existing `ShiftReport`. A holder of `pos.shift.manage` may pick any **open** shift of the branch (existing `GET /api/pos/shifts?status=OPEN` and `GET /api/pos/shifts/:id`) | DEFAULT (Master), PKQ-06 | screen list 3, design `dReg` |
| D-12 | **Day report and shift close** show **Expense** and **Cash handover** as **separate lines of cash out** (and Other cash out); the day report adds expenses per head and handovers per receiver. Expected cash and every existing figure are unchanged | Master brief · DEFAULT (Master) for per head / per receiver | brief, D-1 |
| D-13 | Labels are ours: "+ Add Expense", "Expense List", "Cash Handover", "Register Detail", "Drawer mein cash", "Expense save karein", "Paise de diye · Pakka", "Kul expense" (design artifact), no Mahir text | parity rule | ADR 2026-12-17 |

## 3. Design choice and reuse

**One cash path.** All four buttons work on the cashier's existing account (`pos_cash_entry`) through the existing route `POST /api/pos/shifts/:id/cash-entries` and the existing `cashOutInShift` (lock the shift, OPEN, drawer guard, insert, SHIFT audit). 1.10 adds three optional references on the entry, one master list (heads), one read route (expense list), one read route set for heads, and a split of the existing cash-out total in figures and reports.

Reuse map:
- **Add Expense** = `CashEntryDialog` with `purpose: 'EXPENSE'` (head select added) → the same route with `expense_head_id`.
- **Cash Handover** = `CashEntryDialog` with `purpose: 'HANDOVER'` (reason optional, the 1.8 `ApproverFields` + `useApproverEntry` inline as in the design) → the same route with `receiver: { username, password }`, checked by the 1.8 port.
- **Correction** = `CashEntryDialog` with `purpose: 'CORRECTION'` (amount fixed to the expense, reason) from an Expense List row → the same route, `CASH_IN` + `corrects_entry_id`.
- **Heads setup** = the payment-methods pattern (`bill-settings-store.ts`, `BillingSetupPage`, `pos_guard_money_master`, no-delete triggers, PAYMENT_METHOD-style money audit `EXPENSE_HEAD` CREATE / UPDATE).
- **Register Detail** = `ShiftFiguresView` + `ShiftReport`.
- **Day report** = the existing assembly; one extra statement in the same REPEATABLE READ transaction.

Rejected: (a) new kinds `EXPENSE` / `HANDOVER` — every sum of CASH_OUT (application, triggers, `cash_out_total`, POS-5 contract SQL R2_shifts) would need changing, and the POS-5 contract test would fail; (b) a separate `pos_expense` table that writes a CASH_OUT — two records of one money movement that can disagree (the removed Purchaser module did this); (c) a second approver check for handover — duplicate of 1.8's security code; (d) editing `REPORT_SQL` R2_shifts — it is POS-5's contract text.

## 4. Receiver confirmation (reuse of the 1.8 step-up check)

| # | Rule |
|---|---|
| H-1 | One verifier: `AuthService.verifyApprover`. Its check type widens to `permission: 'pos.discount.approve' \| 'pos.shift.manage'`, `purpose: 'DISCOUNT' \| 'CASH_HANDOVER'`, and gains `shiftId: string \| null` (audit details `shift_id`). Every rule of the 1.8 contract S-1 … S-9 applies unchanged: same branch, not self, not STATION / KITCHEN, not must-change-password, effective permissions, scrypt or `verifyDummy` on every refusal path, the shared login lock, `approverFailures` throttle **per calling user across both purposes**, `LOGIN_FAILED` / `APPROVER_VERIFIED` identity audit with `source: 'counter-approval'`, quick login never bypasses |
| H-2 | Answers: `403 APPROVER_NOT_ACCEPTED`, `423 APPROVER_LOCKED` (`locked_until`), `429 APPROVER_TOO_MANY_TRIES`, `409 APPROVER_PASSWORD_REQUIRED`, `503 APPROVER_CHECK_UNAVAILABLE`. The 403 message becomes purpose-neutral ("The user name or password is wrong, or this user may not approve this"); the code is unchanged. Never `401` |
| H-3 | The password is never stored, logged or echoed: the retry hash is over `withoutApproverPassword(body)` (which now also strips `receiver.password`); it is not in `pos_cash_entry`, `pos_money_audit` or any error body; the browser keeps it only inside the `ApproverFields` input, cleared after every attempt and on close; no `<form>`, `autoComplete="off"` (1.8 S-4) |
| H-4 | The receiver is written as `handover_to` = the id `verifyApprover` returned; the money audit SHIFT / CASH_OUT `after` carries `handover_to`, `handover_to_name`, `received_confirmed: true` |
| H-5 | Accepted, as 1.8 S-9: the password crosses the LAN as login does; a few milliseconds between the check and the insert (a receiver deactivated in that gap still confirms that one handover; the trigger re-checks he is active) |

`checkCounterApprover` (approver-port.ts) gains `permission`, `purpose` and `shiftId` inputs; the three discount callers pass `'pos.discount.approve'`, `'DISCOUNT'`, `null`. `requireCounterCaller` (discount-only) is not used by the handover.

## 5. Database

One migration, `202612310230_pos_expenses_handover.sql`. Additive: one new table, four nullable columns, one new trigger, widened value lists. No existing row is written or rewritten. `DROP CONSTRAINT` only replaces a CHECK with a wider one in the same statement.

### 5.1 Up

```sql
-- Up Migration
-- Mahir parity slice 1.10, top bar: expenses, expense heads, cash handover (docs/engineering/mahir-1.10-top-bar-contract.md 5;
-- PKQ-126..129 CONFIRMED (a) 2026-12-19). Additive only; no row is written or rewritten.
-- 1. pos_expense_head: the branch's expense heads, kept by pos.bill.setup; never deleted, switched off.
-- 2. pos_cash_entry: a CASH_OUT may name an expense head (an expense) or a receiver (a cash handover confirmed
--    by his password, slice 1.8 check); a CASH_IN may name the expense it corrects. Still one cash account.
-- 3. pos_money_audit takes EXPENSE_HEAD (CREATE / UPDATE, the ELSE branch of pos_money_audit_action).
CREATE TABLE pos_expense_head (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name)),
  sort_order integer NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  updated_by uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT pos_expense_head_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX pos_expense_head_name_key_unique ON pos_expense_head (branch_id, pos_name_key(name));
CREATE INDEX pos_expense_head_list_idx ON pos_expense_head (branch_id, sort_order, lower(name), id);
CREATE TRIGGER pos_expense_head_guard BEFORE UPDATE ON pos_expense_head FOR EACH ROW EXECUTE FUNCTION pos_guard_money_master();
CREATE TRIGGER pos_expense_head_no_delete BEFORE DELETE ON pos_expense_head FOR EACH ROW EXECUTE FUNCTION pos_reject_mutation();
CREATE TRIGGER pos_expense_head_no_truncate BEFORE TRUNCATE ON pos_expense_head FOR EACH STATEMENT EXECUTE FUNCTION pos_reject_mutation();
COMMENT ON TABLE pos_expense_head IS 'Expense heads of a branch (slice 1.10, PKQ-126): kept by pos.bill.setup; never deleted, switched off.';

ALTER TABLE pos_cash_entry
  ADD COLUMN expense_head_id uuid,
  ADD COLUMN expense_head_name text,
  ADD COLUMN handover_to uuid REFERENCES app_user (id) ON DELETE RESTRICT,
  ADD COLUMN corrects_entry_id uuid,
  ADD CONSTRAINT pos_cash_entry_expense_head FOREIGN KEY (expense_head_id, branch_id) REFERENCES pos_expense_head (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_corrects FOREIGN KEY (corrects_entry_id, branch_id) REFERENCES pos_cash_entry (id, branch_id) ON DELETE RESTRICT,
  ADD CONSTRAINT pos_cash_entry_purpose CHECK ((expense_head_id IS NULL) = (expense_head_name IS NULL)
    AND (expense_head_id IS NULL OR kind = 'CASH_OUT') AND (handover_to IS NULL OR kind = 'CASH_OUT')
    AND (expense_head_id IS NULL OR handover_to IS NULL)
    AND (handover_to IS NULL OR handover_to <> created_by)
    AND (corrects_entry_id IS NULL OR kind = 'CASH_IN')),
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK ((kind = 'SALE') = (payment_id IS NOT NULL) AND (kind = 'COLLECTION') = (collection_id IS NOT NULL)
    AND (kind IN ('RIDER_CHANGE', 'RIDER_CHANGE_BACK')) = (rider_slip_id IS NOT NULL)
    AND (kind = 'RIDER_CHANGE_BACK') = (rider_settlement_id IS NOT NULL)
    AND (kind = 'REFUND') = (refund_part_id IS NOT NULL)
    AND (kind = 'RIDER_DEBT') = (rider_debt_payment_id IS NOT NULL)
    AND CASE kind
    WHEN 'FLOAT' THEN amount >= 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'SALE' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'COLLECTION' THEN amount > 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'CASH_IN' THEN amount > 0 AND reason IS NOT NULL AND request_key IS NOT NULL
    WHEN 'CASH_OUT' THEN amount < 0 AND (reason IS NOT NULL OR handover_to IS NOT NULL) AND request_key IS NOT NULL
    WHEN 'RIDER_CHANGE' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    WHEN 'REFUND' THEN amount < 0 AND reason IS NULL AND request_key IS NULL
    ELSE amount > 0 AND reason IS NULL AND request_key IS NULL END);
CREATE UNIQUE INDEX pos_cash_entry_one_correction ON pos_cash_entry (corrects_entry_id) WHERE corrects_entry_id IS NOT NULL;
CREATE INDEX pos_cash_entry_expense_idx ON pos_cash_entry (branch_id, created_at DESC, id DESC) WHERE expense_head_id IS NOT NULL;
CREATE INDEX pos_cash_entry_handover_idx ON pos_cash_entry (handover_to) WHERE handover_to IS NOT NULL;
COMMENT ON COLUMN pos_cash_entry.expense_head_id IS 'CASH_OUT only: an expense of this head (slice 1.10); expense_head_name is its name at that moment.';
COMMENT ON COLUMN pos_cash_entry.handover_to IS 'CASH_OUT only: cash handed to this Owner / Manager, who confirmed with his password (slice 1.10, PKQ-129).';
COMMENT ON COLUMN pos_cash_entry.corrects_entry_id IS 'CASH_IN only: undoes this expense of the same shift in full (slice 1.10 D-9); once per expense.';

-- Runs after POS-3's pos_cash_entry_guard (it locks the shift FOR UPDATE, checks OPEN, the writer is its cashier,
-- the drawer for CASH_OUT); trigger names fire in alphabetical order (guard, pos5_guard, rider_guard, top_bar_guard).
CREATE FUNCTION pos_guard_cash_entry_top_bar() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  h record;
  u record;
  c record;
BEGIN
  IF NEW.expense_head_id IS NOT NULL THEN
    SELECT name, active INTO h FROM pos_expense_head WHERE id = NEW.expense_head_id AND branch_id = NEW.branch_id;
    IF h.active IS DISTINCT FROM true OR h.name IS DISTINCT FROM NEW.expense_head_name THEN
      RAISE EXCEPTION 'An expense names an active head of its branch, with the head''s name';
    END IF;
  END IF;
  IF NEW.handover_to IS NOT NULL THEN
    SELECT active, branch_id INTO u FROM app_user WHERE id = NEW.handover_to;
    IF u.active IS DISTINCT FROM true OR u.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'Cash is handed over only to an active user of the branch';
    END IF;
    PERFORM pos_check_money_actor(NEW.handover_to);
  END IF;
  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT shift_id, kind, amount, expense_head_id INTO c FROM pos_cash_entry WHERE id = NEW.corrects_entry_id;
    IF c.shift_id IS DISTINCT FROM NEW.shift_id OR c.kind IS DISTINCT FROM 'CASH_OUT' OR c.expense_head_id IS NULL OR c.amount <> -NEW.amount THEN
      RAISE EXCEPTION 'A correction is a Cash in of the full amount of an expense of the same shift';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_cash_entry_top_bar_guard BEFORE INSERT ON pos_cash_entry FOR EACH ROW EXECUTE FUNCTION pos_guard_cash_entry_top_bar();

-- pg_temp.mahir110_set_values: copy pg_temp.mahir16_set_values of 202612270010_pos_order_drafts.sql unchanged (renamed).
SELECT pg_temp.mahir110_set_values('pos_money_audit', 'pos_money_audit_entity_type_check', 'entity_type', ARRAY['EXPENSE_HEAD'], ARRAY[]::text[]);
```

### 5.2 Down

```sql
-- Down Migration
-- Refuses (and changes nothing) once any slice 1.10 data exists: an expense head (it is the record of what an expense
-- was for; never deleted) or a cash entry naming a head, a receiver or a corrected expense (append-only money history).
-- Otherwise it restores the CHECK, drops the empty columns, the trigger and the empty table.
LOCK TABLE pos_expense_head, pos_cash_entry, pos_money_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_expense_head)
     OR EXISTS (SELECT 1 FROM pos_cash_entry WHERE expense_head_id IS NOT NULL OR handover_to IS NOT NULL OR corrects_entry_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM pos_money_audit WHERE entity_type = 'EXPENSE_HEAD') THEN
    RAISE EXCEPTION 'Rollback of slice 1.10 refused: expense heads, expenses, cash handovers or corrections exist';
  END IF;
END $$;
-- pg_temp.mahir110_set_values: the same copy as in Up.
SELECT pg_temp.mahir110_set_values('pos_money_audit', 'pos_money_audit_entity_type_check', 'entity_type', ARRAY[]::text[], ARRAY['EXPENSE_HEAD']);
DROP TRIGGER pos_cash_entry_top_bar_guard ON pos_cash_entry;
DROP FUNCTION pos_guard_cash_entry_top_bar();
DROP INDEX pos_cash_entry_handover_idx;
DROP INDEX pos_cash_entry_expense_idx;
DROP INDEX pos_cash_entry_one_correction;
ALTER TABLE pos_cash_entry
  DROP CONSTRAINT pos_cash_entry_by_kind,
  ADD CONSTRAINT pos_cash_entry_by_kind CHECK (/* the text of 202612200010 unchanged: CASH_OUT needs reason IS NOT NULL */ …),
  DROP CONSTRAINT pos_cash_entry_purpose,
  DROP CONSTRAINT pos_cash_entry_corrects,
  DROP CONSTRAINT pos_cash_entry_expense_head,
  DROP COLUMN corrects_entry_id,
  DROP COLUMN handover_to,
  DROP COLUMN expense_head_name,
  DROP COLUMN expense_head_id;
DROP TABLE pos_expense_head;
```

The engineer writes the restored `pos_cash_entry_by_kind` in full (the 202612200010 text, the `…` above is a placeholder in this contract only). Down drops only columns that the guard proved empty and a table the guard proved empty: no data is lost.

### 5.3 Notes for the engineer

- **Constraint names**: confirm `pos_cash_entry_by_kind`, `pos_money_audit_entity_type_check` and the current `by_kind` text with `pg_constraint` on a fresh database before writing; no migration after 202612200010 changed `pos_cash_entry_by_kind` (grep on the branch head again). The helper raises on a missing name.
- `pos_guard_money_master` is generic (id, branch, creator, creation time fixed; `updated_at`), so it serves `pos_expense_head` unchanged; its payment-method branch is keyed on `TG_TABLE_NAME`.
- The append-only triggers of `pos_cash_entry` (`_immutable`, `_no_truncate`) cover the new columns unchanged. The self-FK (`corrects_entry_id`) points only to older rows (an entry cannot be updated).
- Locks: the `ALTER` re-validates `pos_cash_entry` once (full scan for the widened CHECK; small at this restaurant, run outside service hours).
- Permissions stay checked in the API only (POS rule): the trigger checks the receiver's branch, active and role, not his permission.

### 5.4 Runtime grants

```sql
-- Mahir parity slice 1.10 (migration 202612310230_pos_expenses_handover, docs/engineering/mahir-1.10-top-bar-contract.md 5).
-- Stamped (no grant): pos_expense_head.created_at, updated_at. No DELETE or TRUNCATE.
GRANT SELECT, INSERT (id, branch_id, name, sort_order, active, created_by),
  UPDATE (name, sort_order, active, updated_by) ON pos_expense_head TO :"runtime_role";
GRANT INSERT (expense_head_id, expense_head_name, handover_to, corrects_entry_id) ON pos_cash_entry TO :"runtime_role";
```

### 5.5 Proof (backend engineer, on a disposable database only, never `erp_local`)

Fresh run of all migrations; re-run is a no-op; upgrade from main's highest migration with POS-3/5 data present (float, sales, plain cash in / out, rider change, a cash refund): every row stays valid and every figure is unchanged; refused rows: a head on a CASH_IN, a receiver on a CASH_IN, head and receiver together, a receiver = the writer, a correction on a CASH_OUT, a correction of a plain cash out / of another shift's expense / of a different amount / a second correction, an inactive head, a head of another branch, a head name that differs, a STATION or inactive receiver, a plain CASH_OUT without reason; accepted: a handover without reason; the drawer guard still refuses an expense or handover above the drawer; UPDATE / DELETE of an expense head row refused for DELETE and for id / branch / creator change; down without 1.10 rows restores the CHECK and the column list; down with one head, one expense or one handover refuses and changes nothing; `runtime-grants.sql` applies.

## 6. API

Common: POS-3 6.1 rules (branch from the session, STATION refused by the route guard, `400 VALIDATION_ERROR` with path + message only).

### 6.1 Expense heads (`pos.bill.setup` for writes)

| Route | Shape |
|---|---|
| `GET /api/pos/expense-heads` | `{ items: ExpenseHead[] }`, order sort_order, name. Callers with `pos.cash.inout`, `pos.shift.own`, `pos.shift.manage` or `pos.bill.setup` (else 403). `?all=true` (switched-off too) only with `pos.bill.setup` |
| `POST /api/pos/expense-heads` | body `{ name, sort_order? }` → `201 ExpenseHead`; audit EXPENSE_HEAD / CREATE |
| `PATCH /api/pos/expense-heads/:id` | body `{ name?, sort_order?, active? }` (at least one) → `200 ExpenseHead`; audit EXPENSE_HEAD / UPDATE with before / after |

`type ExpenseHead = { id; name; sort_order; active; created_at; updated_at }`. Errors: `404 EXPENSE_HEAD_NOT_FOUND`, `409 DUPLICATE_EXPENSE_HEAD_NAME` (same name in the branch, `pos_name_key`). No DELETE route.

### 6.2 Cash entries (existing route, widened)

`POST /api/pos/shifts/:id/cash-entries` (`Idempotency-Key`, `pos.cash.inout`, own OPEN shift) → `201 ShiftDetail` as today.

```ts
type CashEntryBody = {
  kind: 'CASH_IN' | 'CASH_OUT';
  amount: string;                                   // as today
  reason?: string;                                  // 3–200; required except on a handover
  expense_head_id?: string;                         // CASH_OUT only: an expense
  receiver?: { username: string; password?: string };   // CASH_OUT only: a cash handover (1.8 approverSchema)
  corrects_entry_id?: string;                       // CASH_IN only: undoes that expense in full
};
```

Validation (`400 VALIDATION_ERROR`, path named): at most one of `expense_head_id` / `receiver`; `expense_head_id` and `receiver` only with CASH_OUT, `corrects_entry_id` only with CASH_IN; `reason` required unless `receiver` is present. A body of today (kind, amount, reason) behaves exactly as today, with the same hash.

Order of steps:
1. session → permission `pos.cash.inout`; body; key;
2. hash = `requestHash('CASH:<shift>', withoutApproverPassword(body))` (identical to today's hash for a body without `receiver`);
3. **with `receiver`**: replay lookup, read-only (`branch_id, created_by, request_key`): the same hash → the stored answer (`Idempotent-Replay: true`) with **no password needed**; another hash → `409 IDEMPOTENCY_CONFLICT`; no `password` → `409 APPROVER_PASSWORD_REQUIRED` (nothing written); `verifyApprover({ permission: 'pos.shift.manage', purpose: 'CASH_HANDOVER', shiftId })` → 429 / 423 / 403 (nothing written in POS); 
4. the existing transaction (advisory lock on the key, stored-row replay, `cashOutInShift`), which now: with `expense_head_id` reads the head of the branch (`404 EXPENSE_HEAD_NOT_FOUND`; switched off → `409 EXPENSE_HEAD_INACTIVE`) and copies its name; with `receiver` writes `handover_to`; with `corrects_entry_id` reads the entry (not an expense of this shift → `409 NOT_A_CORRECTABLE_EXPENSE`; already corrected → `409 EXPENSE_ALREADY_CORRECTED`; `amount` ≠ the expense → `400 VALIDATION_ERROR` path `amount`). Drawer guard → `409 CASH_OUT_EXCEEDS_DRAWER` as today; closed shift → `409 SHIFT_NOT_OPEN`; not his shift → `404 POS_SHIFT_NOT_FOUND`.
5. audit SHIFT / CASH_OUT or CASH_IN as today; `after` += `expense_head_id`, `expense_head_name` | `handover_to`, `handover_to_name`, `received_confirmed: true` | `corrects_entry_id`.

### 6.3 Expense list

`GET /api/pos/expenses?day_id=&head_id=&cashier_id=&shift_id=&limit=&cursor=` (paged as `GET /api/pos/shifts`). Needs `pos.shift.own` or `pos.shift.manage`. Without `pos.shift.manage`: only shifts whose cashier is the caller; `cashier_id` other than himself → `403 FORBIDDEN`; no filter → his current open shift (empty list if none). With it: every shift of the branch.

```ts
type ExpenseRow = { entry_id; shift_id; business_date; counter_name; cashier_id; cashier_name; created_at;
                    head_id; head_name; amount: Money; reason: string; corrected: { entry_id; reason; created_at } | null };
type ExpenseListAnswer = { items: ExpenseRow[]; next_cursor: string | null;
                           totals: { count: number; gross: Money; corrected: Money; net: Money;
                                     by_head: { head_id; head_name; count: number; net: Money }[] } };   // totals over the whole filter, not the page
// totals.count counts every expense row (corrected ones too); by_head[].count counts only uncorrected expenses, so it agrees with by_head[].net
```

### 6.4 Figures, entries, day report (shapes widened, nothing removed)

- `ShiftFigures` += `cash_out_expense`, `cash_out_handover`, `cash_out_other` (their sum = `cash_out`), `expense_corrections` (part of `cash_in`), `expenses_by_head: { head_id; head_name; count; net }[]`. `expected_cash` unchanged.
- `CashEntry` += `expense_head_name: string | null`, `handover_to_name: string | null`, `corrects_entry_id: string | null`, `corrected: boolean`.
- `DayReport.money.shifts[]` += `cash_out_expense`, `cash_out_handover`, `cash_out_other`, `expense_corrections`; `DayReport.money` += `expenses_by_head: { head_id; head_name; count; net }[]`, `handovers_by_receiver: { user_id; name; count; amount }[]`. Filled by `CASH_OUT_SPLIT_SQL` (as at `t.at`: `e.created_at <= t.at`, the same `t` CTE as POS-5 9.3), run in the report's transaction after `REPORT_SQL`. CSV: the four shift columns appended after the existing last column.

New error codes (ERROR-CODES.md): `404 EXPENSE_HEAD_NOT_FOUND`, `409 DUPLICATE_EXPENSE_HEAD_NAME`, `409 EXPENSE_HEAD_INACTIVE`, `409 NOT_A_CORRECTABLE_EXPENSE`, `409 EXPENSE_ALREADY_CORRECTED`. Reused: the 1.8 approver codes, `CASH_OUT_EXCEEDS_DRAWER`, `SHIFT_NOT_OPEN`, `POS_SHIFT_NOT_FOUND`, `IDEMPOTENCY_CONFLICT`.

## 7. Backend places touched

| # | Where | 1.10 |
|---|---|---|
| B-1 | migration, runtime grants | section 5 |
| B-2 | `identity/application/auth-service.ts` | `ApproverCheck` widened (H-1); `shift_id` in audit details; neutral 403 message |
| B-3 | `pos/application/approver-port.ts` | same widening; `checkCounterApprover({ …, permission, purpose, shiftId })`; discount callers unchanged in behaviour |
| B-4 | `pos/domain/order-schemas.ts` | `withoutApproverPassword` strips `receiver.password` too |
| B-5 | `pos/domain/pay-schemas.ts` | `cashEntrySchema` (6.2, `superRefine`), head create / patch, `expensesQuerySchema` |
| B-6 | `pos/application/shift-service.ts` | `cashEntry(context, id, body, key, counter)` steps 1–3; `expenses(context, query)` |
| B-7 | `pos/persistence/shift-sql.ts` | `cashOutInShift` input += head / receiver / correction (step 4–5); `readFigures` split (FILTER on the new columns); `readEntries` += names, `corrected`; `findCashReplay(auth, key)`; `listExpenses` |
| B-8 | `pos/application/bill-settings-service.ts`, `persistence/bill-settings-store.ts` | heads list / create / patch, audit EXPENSE_HEAD, duplicate name → 409 (by the unique index) |
| B-9 | `pos/persistence/report-sql.ts`, `report-store.ts`, `domain/report-types.ts`, `report-csv.ts` | `CASH_OUT_SPLIT_SQL` (per shift: expense, handover, other, corrections; per head net; per receiver), assembly, CSV |
| B-10 | `pos/api/register-pos-payments.ts` | `{ verifier, meta: requestMeta(request) }` to the cash-entry route; routes of 6.1 and 6.3 |

## 8. Money figures (one formula, everywhere)

`cash_out = cash_out_expense + cash_out_handover + cash_out_other`, each the positive sum of CASH_OUT amounts filtered by `expense_head_id IS NOT NULL`, `handover_to IS NOT NULL`, neither. `expense_corrections` = sum of CASH_IN with `corrects_entry_id`; it stays inside `cash_in` (expected cash formula unchanged). Per head **net** = expenses of the head − their corrections. Display (Register Detail, shift close, `ShiftReport`, day report shift row, `DaySummary80`): Float, Cash sales, Collections, Cash in, **Expense**, **Cash handover**, **Other cash out**, rider lines, Cash refunds, Expected cash. Where a correction exists the Expense line shows "(… corrected)" beside it. Card / online / bank stay outside the drawer (1.9 D-6).

## 9. Frontend

| # | Where | 1.10 |
|---|---|---|
| F-1 | `pay/RegisterBar.tsx` (new), mounted once in `order/PosPage.tsx` under the header | "Register · {cashier} · Shift {hh:mm} se", buttons **+ Add Expense**, **Expense List**, **Cash Handover**, **Register Detail**, right side "Drawer mein cash: {expected_cash} Rs" (from `GET /api/pos/shifts/current`, refreshed after every save and on the existing live refresh). Add Expense / Cash Handover: shown with `pos.cash.inout`, disabled without an open shift ("Pehle shift kholein"). Expense List: `pos.shift.own` or `pos.shift.manage`. Register Detail: `pos.shift.own` (and `pos.shift.manage` for the picker). No bar for a session with none of them |
| F-2 | `pay/shift-parts.tsx` `CashEntryDialog` | prop `purpose?: 'PLAIN' \| 'EXPENSE' \| 'HANDOVER' \| 'CORRECTION'` (default PLAIN = today). EXPENSE: title "Add Expense", "Expense head" select (active heads from 6.1; none → "Koi head nahi — Owner / Manager setup mein head banayein", save disabled), "Raqam (Rs)", "Tafseel / wajah" (required), the design's note, button **"Expense save karein"**. HANDOVER: title "Cash Handover", "Drawer mein cash", "Kitne paise de rahe hain (Rs)", "Wajah (optional)", the box "Lene wala (Manager / Owner) pakka kare" with `ApproverFields` + `useApproverEntry` (1.8; H-3 rules), button **"Paise de diye · Pakka"**; 403 / 423 / 429 stay in the dialog with the 1.8 texts (403 text: "User name ya password ghalat hai, ya yeh user cash nahi le sakta"), password cleared after every attempt; `APPROVER_PASSWORD_REQUIRED` on retry re-asks with the same key. CORRECTION: title "Expense wapas", amount fixed and read-only, the expense shown, reason required. One idempotency key per submission, kept for Retry (13.9 rule unchanged) |
| F-3 | `pay/ExpenseListDialog.tsx` (new) | Filters: day (date → business day), head ("Sab heads"), and with `pos.shift.manage` cashier ("Meri shift" / "Sab cashiers"); table Waqt, Head, Tafseel, Kis ne, Raqam, a "corrected" badge; "Kul expense" (net) and the per-head totals; the design's note; a row action **"Ghalat hai — wapas karein"** (own open shift's uncorrected expenses only) opening F-2 CORRECTION; buttons "Band karein", **"Print"** (`ExpenseListSlip`, 80 mm, `usePrintOnce`) |
| F-4 | `pay/shift-parts.tsx` `ShiftFiguresView` | tiles / rows Expense, Cash handover, Other cash out replace the single Cash out row (its total kept as a sub-line); per-head list; entries list labels "Expense · {head}", "Cash handover → {name} (pakka)", "Expense wapas", "corrected" |
| F-5 | `pay/BillingSetupPage.tsx` | section "Expense heads": list (name, order, active switch), add, rename, reorder, switch off; never a delete button; server messages shown (`DUPLICATE_EXPENSE_HEAD_NAME`) |
| F-6 | `pay/RegisterDetailDialog.tsx` (new) | header "{cashier} · {counter} · Shift {hh:mm} se (khuli)", `ShiftFiguresView` compact (F-4), buttons "Band karein", **"Print (80 mm)"** (`ShiftReport`). With `pos.shift.manage`: a select of the branch's open shifts (default his own, else the first) |
| F-7 | `pay/receipt/Receipts.tsx` | `ShiftReport`: the split lines (section 8) and `ENTRY_LABELS`; reasons list includes head / receiver; new `ExpenseListSlip` |
| F-8 | `reports/DayReportPage.tsx`, `reports/DaySummary80.tsx` | shift rows: "In / out" becomes Cash in, Expense, Handover, Other out; sections "Expenses by head" and "Cash handed over" (receiver, count, amount); CSV download unchanged in route (new columns at the end) |
| F-9 | `types.ts`, `messages.ts` | the shapes of section 6, the new codes, the texts above (Roman Urdu / design labels) |

Owner sees (screenshots 1366×768, light and dark) before the frontend merge: the Counter with the Register bar; Add Expense with heads; Cash Handover with the receiver box and a refusal; Expense List as Cashier and as Manager with a corrected row; Register Detail; Billing setup expense heads; the day report shift row and the two new sections.

## 10. Must / Must not / Done when

Must: sections 2, 4, 5, 6 and 9; one cash account (`pos_cash_entry` CASH_OUT / CASH_IN) and one route for every cash movement; the 1.8 verifier for the receiver; expected cash unchanged in formula; figures of section 8 identical in every view.
Must not: add a cash kind, a second cash route or a second password check; store, log or echo a password; edit or delete a cash entry or an expense head; seed heads; edit `REPORT_SQL` or `pos-5-contract.md`; show a list of Manager / Owner names; add a permission or a dependency; change login, lockout settings, sessions or quick login; edit `OrderDetail.tsx`, `OrderHistory.tsx`, `OrderBoard.tsx`.
Done when: backend typecheck, lint and **all** tests pass, including the migration proof of 5.5 on a disposable database; frontend typecheck, lint, all unit tests and build pass on Node 24; the new tests of section 11 pass; existing tests changed only where needed (listed in the build notes; expected: `ShiftFiguresView` / `ShiftReport` snapshots, the day report shift columns, the 1.8 403 message text); screenshots (Master); two independent reviewers PASS on the exact commit.

## 11. Test list

Server (integration, per-run schema):
- Heads: Manager creates → 201, audit CREATE; Cashier create → 403; duplicate name (case / space variants) → 409; patch rename / switch off → audit before / after; list as Cashier → active only, `?all` → 403; no delete route.
- Expense: Cashier with open shift, active head, reason → 201; one CASH_OUT row with head id and name; expected cash down by the amount; figures `cash_out_expense` and `expenses_by_head`; audit after carries the head. Inactive head → 409, other branch head → 404, missing reason → 400, head + receiver → 400, head on CASH_IN → 400, amount above drawer → 409 `CASH_OUT_EXCEEDS_DRAWER`, nothing written. Replay same key → same answer; other body → 409.
- Correction: CASH_IN with `corrects_entry_id`, full amount → 201; expense shows `corrected`, head net 0, expected cash back; second correction → 409 `EXPENSE_ALREADY_CORRECTED`; other amount → 400; a plain cash out / handover / another shift's expense → 409 `NOT_A_CORRECTABLE_EXPENSE`; closed shift → 409 `SHIFT_NOT_OPEN`.
- Handover: Cashier + Manager's password → 201, `handover_to` = Manager, no reason accepted, `APPROVER_VERIFIED` audit with `purpose: CASH_HANDOVER, shift_id`; figures `cash_out_handover`. Wrong password, unknown, inactive, a Cashier as receiver (no `pos.shift.manage`), other branch, STATION, self, must-change → one `403 APPROVER_NOT_ACCEPTED` body, one scrypt run each; lock → 423 and the account locked for login; throttle shared with discount tries → 429 with no scrypt call; no password on a new key → 409 `APPROVER_PASSWORD_REQUIRED`, replay of the stored key without password → stored answer; above the drawer → 409 after a correct password, nothing written; the password string in no row of `pos_cash_entry`, `pos_money_audit`, `identity_audit`, `data_change`, error bodies or captured logs; quick login on → still needs the password.
- Unchanged: a plain cash in / out body of today → same row, same hash, same audit (regression); rider change, refund, sale, collection entries unaffected; 1.8 discount popup tests still pass with the widened port.
- Expense list: Cashier sees own shifts only, default his open shift, `cashier_id` of another → 403; Manager sees all, filters day / head / cashier, totals over the filter (not the page), paging.
- Day report: per shift expense / handover / other / corrections; `cash_out` = their sum; per head net; per receiver; as at `t.at` (an entry after the day close not counted); CSV columns appended; the POS-5 contract SQL test still passes unchanged.
- Migration proof of 5.5.

Frontend: Register bar buttons by permission and shift state; drawer figure refreshes after a save; Add Expense with / without heads; head select required; Cash Handover receiver fields cleared after every attempt and on close, no `<form>`, `autocomplete="off"`, 403 / 423 / 429 texts stay in the dialog; retry keeps the key; Expense List filters per role, corrected badge, correction action only on own open shift; print slips render; Register Detail = My shift figures with the split lines; Manager's open-shift picker; Billing setup heads (add, rename, switch off, no delete); day report split columns and sections.

## 12. Money and review gate

**Money-related** (shifts and cash, day close, a password confirmation on the cashier's screen): two separate reviewers, one QA, one Security / Review (combined-gate exception, 2026-12-14). The Security reviewer checks in particular: the receiver check is the 1.8 code path with no second copy and all of 1.8 S-1 … S-9 hold for `CASH_HANDOVER` (uniform 403 with scrypt on every refusal, shared lock, per-cashier throttle across purposes, no password at rest, no token or session, quick-login test); the widened `by_kind` CHECK lets only a handover go without a reason and nothing else changes; the trigger refuses a self / STATION / inactive / other-branch receiver and every bad correction; no cash entry or head can be edited or deleted; Down refuses with 1.10 data; the hash of today's bodies is unchanged; expected cash is unchanged in formula; the Expense List never shows another cashier's entries without `pos.shift.manage`.

## 13. Open questions (for the Master → owner) and what changes

All four were asked 2026-12-19 and **CONFIRMED (a)** by the owner the same day ("1 a. 2 a. 3a.4a"); the build follows (a).

- **PKQ-126 (who records / who keeps heads).** (a, built) Cashier, Manager, Owner from their own open shift; Owner / Manager keep heads (`pos.bill.setup`). *(b) only Owner / Manager record*: the cash-entry route refuses `expense_head_id` without `pos.shift.manage` (403), the bar hides Add Expense for Cashiers; no schema change; about an hour. *(c) no heads list, only a reason*: drop `pos_expense_head`, `expense_head_id` / `_name` and the heads routes and setup; an expense becomes a CASH_OUT with a flag column `is_expense boolean` (or the button simply opens plain Cash out); Expense List filters by cashier / day only; about half a day, most of section 5.1 table part dropped.
- **PKQ-127 (approval).** (a, built) none. *(b) above an amount*: a new `pos_setting.expense_approval_above` (owner sets the number), and in the cash-entry route an `approver` (1.8 popup, permission `pos.shift.manage`, purpose `EXPENSE`) required above it, recorded in a new `approved_by` column; about a day. *(c) every expense*: the same without the threshold.
- **PKQ-128 (photo).** (a, built) none. *(b) / (c)*: a separate slice: file storage on the server PC (removed with Purchaser, PKQ-86) and a `pos_expense_photo` table; 1.10's schema does not block it.
- **PKQ-129 (handover meaning).** (a, built) to a named Manager / Owner, confirmed on the spot. *(b) named, no confirmation*: `receiver.password` not used; the cashier picks the receiver from a list of Owner / Manager names (a new read route listing them, which 1.8 avoided) and `handover_to` is written without a check; no schema change; about half a day. *(c) at shift change to the next cashier*: a different design (close shift → the counted cash becomes the next shift's float, the next cashier confirms); it touches open / close shift and PKQ-06's "each cashier types his own float", needs its own contract, and the 1.10 handover columns would be dropped before merge.

DEFAULTs (Master) the owner sees in the design, not separate questions: D-3 (no starting heads), D-8 (handover reason optional), D-9 (corrections in full, same open shift, once), D-10 (Cashier sees his own shifts' expenses), D-11 (Manager may view any open shift's Register Detail), D-12 (per head and per receiver in the day report).

## 14. Risks

- Owner answers PKQ-126..129 CONFIRMED (a); section 13 alternatives are kept for history only.
- **Shared files**: `PosPage.tsx` (Counter thread, one engineer at a time; one mount), `shift-parts.tsx` (1.9 F-9 touched it), `BillingSetupPage.tsx` (1.9 banks), `messages.ts` (append only), `types.ts` (POS-wide), `auth-service.ts` / `approver-port.ts` (1.8 security code: a type widening and one message, nothing else).
- **1.8 test text**: the 403 message becomes purpose-neutral; tests that compare the English message change (the code and the uniform body stay).
- **A cashier can lock a Manager out** by wrong passwords in the handover box, the same exposure as the 1.8 popup and the login screen.
- **Rename of a head** does not rename past entries (name copied, as payment methods); the head id still groups them in the list and the report.
- **Widened CHECK** re-validates all `pos_cash_entry` rows once during the migration.
- **Migration number** 202612310230 (was 0180, then 0190, then 0210; 0210 and 0220 went to Stock 4.3 and Menu 3.7; moved above main's 202612310200 at the merge of main); the `mahir110_set_values` helper keeps other threads' audit values; confirm constraint names on a fresh database.
- **Mahir fields not verified in the repository** (screen list evidence gap): the fields follow the owner-approved design artifact.
