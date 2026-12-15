# PUR-2 contract: Purchaser advance cash account, settlement, store matching

> **Removed 2026-12-15 (owner, PKQ-86):** this slice was taken out of the software with its tables (migration 202612210010). History only. See ../decisions/2026-12-15-remove-purchaser-module.md.

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend). Nothing here is built yet. **Revision 3** (2026-12-14; change log 0.2).
Date: 2026-12-13 (rev 1), 2026-12-14 (rev 2, rev 3). Author: Architect / DB agent for the Master. Branch `feat/pur-2` (from main 8c8dacc: Inventory, notifications, live data, POS-1 … POS-4, RCP-1, PUR-1).
**MONEY slice** (AGENTS.md, combined-gate exception): the build gets **two separate reviewers**, one QA and one Security / Review.
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (B.9 **R-90 … R-106**, B.10 PKQ-15 / PKQ-16 / PKQ-83, C.0.3 role table, C.0.4 notifications, C.0.5, C.0.6, the **PUR-2** section; names and columns may change, rules may not); [pur-1-contract.md](pur-1-contract.md) (tables, lifecycle, matching 6.6, receipt link port 5.2, live data 10, the structure of this document); [pos-3-contract.md](pos-3-contract.md) (shift, `pos_cash_entry`, cash in / out 2.4, 6.7); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) (Purchaser, POS, Inventory records); ADR-0015 (permission matrix); ADR-0021 (speed); [live-data-events-contract.md](live-data-events-contract.md); [notifications-p1a-contract.md](notifications-p1a-contract.md).

Marks as in PUR-1: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default the Master (and the owner) may change, all listed in 16; **[BOUNDARY]** = needs the Master's record in MODULE-BOUNDARIES.md (5.4; **recorded 2026-12-14**, rev 3). Since rev 2 nothing is pending: PKQ-15, PKQ-16 and PKQ-83 are answered (section 0).

Contents: 0 Owner answers, change log · 1 Scope · 2 Database (exact SQL) · 3 Rules and where each is enforced · 4 Permissions · 5 Module contracts · 6 Account, settlement and matching · 7 (no photos in this slice) · 8 API · 9 Inventory and POS changes · 10 Live data · 11 Notifications · 12 Audit · 13 Frontend · 14 Acceptance tests and speed · 15 Parallel build split · 16 Open points.

---

## 0. Owner answers this contract is built on

| Point | Owner's answer | Effect here |
|---|---|---|
| ADR-0020 D-05 (2026-12-09), R-95 | "advance cash account": an advance is recorded; each purchase is taken from it; at day end the balance is returned or the shortfall settled; a running account | CONFIRMED. `purchaser_cash_entry` (append-only, balance = sum, 2.2), settlement (6.3) |
| PKQ-01 (2026-12-10), R-94 | The purchase is complete only at the Store Keeper's receipt; differences are visible | CONFIRMED. Matching derived per PO line (6.4); the purchaser's entries still never write stock or a purchase record |
| R-100 | A purchase on credit at the shop does not reduce the advance | DEFAULT (plan). Only CASH purchases write a PURCHASE entry |
| R-106 | The receipt form starts filled with the purchaser's quantity and rate; the Store Keeper changes what he counts | DEFAULT (plan); 13.7. PUR-1's "no entry ticked by default" (review MINOR-8) is kept: the lines fill from the entries he ticks (16 O-5) |
| **PKQ-15** (answered 2026-12-13 / 14) | "PKQ-15: Purchaser ko advance kaun de, aur kya kiraya/mazdoori bhi advance se likhe?" Picked **"Owner/Manager de; kharcha bhi likhe (Recommended)"** — description: "Owner ya Manager app mein advance likhe (POS drawer se diya to us shift ka Cash out bhi bane). Purchaser kiraya/mazdoori raqam aur wajah ke saath likhe." | CONFIRMED. Owner / Manager record an advance from **HAND** (`purchaser.advance.give`) or from **their own open POS shift** (POS_DRAWER: a CASH_OUT in the same transaction, 5.2); the purchaser records other expenses with amount and reason (8.3). DEFAULT (Master): the expense date window (today − 2 … today, as PKQ-79) |
| **PKQ-16** (answered 2026-12-13 / 14) | "PKQ-16: Store ki ginti purchaser ki entry se kam ya zyada ho to kya ho?" Picked **"Farq dikhe; Manager faisla kare (Recommended)"** — description: "Farq Manager/Owner ko nazar aaye. Woh qabool kare, ya purchaser ke khate mein wajah ke saath adjustment likhe. Khud ba khud kuch na kate." | CONFIRMED. The Matching list shows each difference to `purchaser.match.view` holders; a `purchaser.match.review` holder **accepts** it or posts an **adjustment** with a reason on one purchaser's account; nothing is ever deducted automatically (6.4, 6.5) |
| **PKQ-83** (rev 1 O-1; answered 2026-12-14) | "PKQ-83: POS drawer se purchaser ko advance diya jaye to ERP mein kaun likhe?" Picked **"Cashier apni shift se likhe (Recommended)"** — description: "Cashier POS par 'Purchaser advance' chun kar raqam de; us ki shift ka Cash out aur purchaser ka advance aik saath ban jayen. Cashier ko yeh ijazat milegi." | CONFIRMED. A Cashier records a drawer advance on the POS screen from **his own open shift**; one transaction writes his CASH_OUT and the purchaser's ADVANCE (13.4, 8.6). DEFAULT (Master): the permission shape (4.1: a separate drawer-only code `purchaser.advance.drawer`, so a Cashier cannot give a hand advance), the purchaser picker without balances (8.6a), the Cashier's answer without the balance (8.2) |

### 0.1 What is CONFIRMED, what is DEFAULT

Only the owner's words quoted in 0 are CONFIRMED. Everything else business-facing is DEFAULT (Master), listed in 16. The one remaining owner switch: R-106 "blind receipt" (the stricter choice in the plan) — frontend only: the receive dialog does not fill the inputs and hides the purchaser figures; matching unchanged.

### 0.2 Change log

- **Rev 3 speed note (2026-12-14, Master decision)**: the matching list (8.9) missed 14.4 (p95 415 – 433 ms). Inventory contract 5b gains an **SQL-level form owned by Inventory** (5.1 5b-SQL, B-2 extension): two read-only functions in the PUR-2 migration (section 11). The Purchaser list now runs as one statement over them; matching stays derived, never stored; the API answer is unchanged.
- **Rev 3 integration note (2026-12-14)**: additive field `MatchDetail.purchases[].purchaser_id` (8.2) so the review's adjustment picker can offer only purchasers with a RECEIVED purchase on the line (`ADJUSTMENT_PURCHASER_INVALID`, 6.5). No other shape changed.
- **Rev 3 (2026-12-14)**, after the independent Security design review (FAIL; nine findings, all fixed here):
  1. MAJOR — a Cashier could read the purchaser's balance through `entry.balance_after`. `MoneyResult` is now a union (8.2): `view: 'FULL'` (with `balance`, `balance_after`) only for a `purchaser.account.view_all` holder or the account holder himself; otherwise `view: 'GIVER'` with the reduced `GivenAdvance` entry that has **no** balance-like key (6.2 step 6, 8.6); test 14.2 item 8 scans the answer for any key containing `balance`.
  2. MAJOR — two concurrent identical advance requests could both write a CASH_OUT (POS's key `pur-adv-<entry id>` differs per request). Every money POST now takes the retry advisory lock `purchaser-money:<branch>:<actor>:<key>` **first** (2.4 point 0, before any row or account lock) and re-reads `purchaser_money_request` under it (the POS-3 pattern); a primary-key conflict rolls back the whole transaction and the replay runs in a **new** transaction (no savepoint replay) (2.4, 6.2, 8.1, 8.13); concurrency test 14.2 item 10.
  3. MINOR — the ADVANCE guard (2.2 8c) also requires the linked CASH_OUT's `request_key = 'pur-adv-' || NEW.id`.
  4. MINOR — `409 SHIFT_NOT_OPEN` (a shift closed concurrently) listed in 5.2, 8.6, 8.13; race test advance vs shift close (14.2 item 8).
  5. MINOR — `MatchDetail.reviews[].adjustment.amount` is present only with `purchase.view` or `purchaser.account.view_all` (8.2; 14.2 item 6).
  6. MINOR — the review takes the PO row `FOR SHARE` (contract 1b `lockOrderForPurchaser`) before the line lock; the goods receipt already locks the PO row `FOR UPDATE`, so a review and a receipt of the same PO are serialised (2.4, 6.5).
  7. MINOR — 16.1 gains O-7 … O-9 (advance roles fixed in the database whatever the matrix says; settlement for an inactive purchaser; `ADJUSTMENT_PURCHASER_INVALID`).
  8. NOTE — B-1 also covers the Purchaser trigger reading `pos_cash_entry`, and the POS frontend dialog: it is now a **POS-owned** file (`features/pos/pay/PurchaserAdvanceDialog.tsx`) calling the public Purchaser API, so POS imports no Purchaser frontend code (13.4, 15); `shift-sql.ts` changes are additive (5.2).
  9. NOTE — backfill branch choice documented (single branch today) with a refusing check (2.2 section 7, 6.1).
  Boundaries B-1 … B-3 recorded in MODULE-BOUNDARIES.md on 2026-12-14, accepted by the Master for PUR-2 (5.4, 16.2).
- **Rev 2 (2026-12-14)**: PKQ-15, PKQ-16 answered (recommended options, as built in rev 1): `[PENDING]` marks and the rev 1 switch table removed. PKQ-83 (rev 1 O-1) answered: a Cashier gives a drawer advance from his own open shift on the POS screen. New code `purchaser.advance.drawer` (Owner, Manager, Cashier; requires `pos.cash.inout`); `purchaser.advance.give` is now hand only (Owner, Manager); database backstop on the giver's role (2.2 8c); new route 8.6a (purchaser picker); `balance` omitted for a giver without `purchaser.account.view_all` (8.2); POS screen action 13.4; tests 14.1 – 14.3; POS frontend file in scope (5.4 B-1, 15); new error `ADVANCE_ROLE_FORBIDDEN`.
- Rev 1 (2026-12-13): first contract.

---

## 1. Scope

### 1.1 In scope

1. **Purchaser cash account**: one account per Purchaser user; entries ADVANCE, PURCHASE, PURCHASE_CANCELLED, EXPENSE, RETURNED, PAID_TO_PURCHASER, ADJUSTMENT; signed amounts; **balance = SUM, never stored** (R-95).
2. **Advance** by an Owner / Manager from **HAND**, or by an Owner / Manager / **Cashier** from **his own open POS shift** (a linked CASH_OUT in the same transaction; PKQ-15, PKQ-83). The Cashier does it on the POS screen ("Purchaser advance" beside Cash out, 13.4).
3. **Other expenses** (fare, labour …) recorded by the purchaser himself: amount, reason, date (PKQ-15).
4. **Cash purchases** reduce the balance at submit; cancelling a submitted cash purchase gives it back; **credit purchases never touch it** (R-100). PUR-1 code paths (submit, cancel, Manager cancel) write the entries.
5. **Backfill**: the migration writes the PURCHASE / PURCHASE_CANCELLED entries of every cash purchase PUR-1 already holds.
6. **Settlement** (Owner / Manager): cash returned by him, or a shortfall paid to him, up to the balance; the rest carries forward.
7. **Adjustment** (Owner / Manager) with a reason, free-standing or from a match review.
8. **Matching** list per PO line (ordered / bought / received / difference, amounts with `purchase.view`), **derived, never stored**; **review**: accept or adjust (PKQ-16).
9. Receipt form **filled** from the ticked purchaser entries (R-106); every existing receipt rule unchanged.
10. Screens: phone **My account**, **Add expense**; ERP **Purchaser accounts** (list, detail, give advance, settle, adjust), **Matching** (list, review); POS **Purchaser advance** dialog on My shift (13.4).
11. Live updates (`PURCHASER_ACCOUNT`, `PURCHASER_MATCH`), notifications (`purchaser.advance_given`, `purchaser.match_difference`, no figures), retry keys on every money POST, audit.

### 1.2 Out of scope

Supplier ledger and payments (Accounts); linking advances or settlements to an Accounts cash book; automatic deductions; approval of purchases above a price; price alerts (plan). Also: a settlement paid from / returned into a POS drawer (16 O-2: DEFAULT no; the settler records a normal POS cash in / out himself); a photo on an expense; editing or cancelling an expense (a mistake is corrected by an adjustment, 16 O-3); a purchaser's account for a non-Purchaser user; PDF / print statements.

### 1.3 Where this contract differs from the plan's PUR-2 outline

| Plan outline | Here | Why |
|---|---|---|
| `purchaser_match_review(purchase_order_line_id, outcome, note, cash_entry_id, reviewed_by/at)` | + the figures as reviewed (`ordered / bought / received` quantities, both amounts) and `purchase_order_id`; several reviews per line, the latest counts | A later receipt can change the difference; the line needs a fresh review when its figures differ from the reviewed ones. Matching itself is still derived (6.4) |
| Adjustment permission not named | Free-standing adjustment needs `purchaser.account.settle`; an adjustment from a review needs `purchaser.match.review` | One code per screen; both Owner / Manager |
| — | `purchaser_account` row per purchaser (no amount, only `live_version`) | The per-account lock (2.4) and the live row's version need a row; the balance is still the sum |
| — | New live types `PURCHASER_ACCOUNT`, `PURCHASER_MATCH` (no amounts) | ADR-0021: the purchaser sees an advance within 1 s (acceptance 1) |
| "PO detail answer gains, per line, the purchaser's bought quantity and rate" | Not needed: PUR-1's `GET /api/purchaser/purchase-orders/:poId/receivable` (8.13) already returns them for `receipt.create` | No backend change for R-106 |

---

## 2. Database

### 2.1 Tables (summary)

| Table | Owner | Kind | Purpose |
|---|---|---|---|
| `purchaser_account` | Purchaser | one row per purchaser; only `live_version` changes | The account's identity, lock and live version. **No balance column** |
| `purchaser_cash_entry` | Purchaser | append-only | Signed money entries; balance = `SUM(amount)` |
| `purchaser_settlement` | Purchaser | append-only | `SET-000001`; balance before / after; returned or paid; one linked entry |
| `purchaser_match_review` | Purchaser | append-only | ACCEPTED / ADJUSTED on one PO line, with the figures reviewed |
| `purchaser_money_request` | Purchaser | insert-only | `Idempotency-Key` of every money POST |
| `data_change`, outbox / notification types | Platform | existing | `PURCHASER_ACCOUNT` (user-scoped), `PURCHASER_MATCH` (branch); entity `PURCHASER_ACCOUNT` |
| `pos_cash_entry` | **POS** | existing, unchanged | The drawer advance is a normal CASH_OUT written by POS code (5.2); Purchaser keeps its id |

**Money** follows the project: PostgreSQL `numeric(14,2)` (as `pos_cash_entry.amount`, `purchaser_purchase.total`), decimal strings with two decimals in the API (`"20000.00"`, `"-300.00"`), integer paisa (`bigint`) in TypeScript (the POS `paisa` / `money` helpers), never floats. API limits: one entry `0.01 … 99 999 999.99` [technical].

**Sign** (balance = what the purchaser holds of the restaurant's cash): ADVANCE `+`, PURCHASE `−total`, PURCHASE_CANCELLED `+total`, EXPENSE `−`, RETURNED `−` (he hands cash back), PAID_TO_PURCHASER `+` (the restaurant pays his shortfall), ADJUSTMENT `±` (≠ 0). A **negative** balance = the restaurant owes him.

### 2.2 Migration `backend/migrations/202612190010_purchaser_pur2.sql` (copy exactly)

**Number and merge order.** Main's highest is `202612170010` (PUR-1); POS-5 on another branch is expected at `202612180010`. This slice uses `202612190010`. The PUR-1 rule holds: whichever slice lands second **renumbers above main's highest at merge time** and re-runs its migration tests; `--check-order false` is never used. Section 1 widens value lists **relative to their current definition** (the PUR-1 pattern), so it keeps POS-5's values whichever runs first. **Not run here** (brief: no migration on any database); the Backend agent proves it on a disposable database (2.6).

```sql
-- Up Migration
-- PUR-2 (docs/engineering/pur-2-contract.md; plan pos-kds-purchaser-plan.md B.9
-- R-95, R-100, R-104 ... R-106, PUR-2; PKQ-15, PKQ-16, PKQ-83 answered
-- 2026-12-13 / 14): the purchaser cash account (append-only
-- signed entries, balance = SUM, never stored), settlements, match reviews,
-- retry identities, the live types PURCHASER_ACCOUNT / PURCHASER_MATCH, the
-- outbox / notification entity type PURCHASER_ACCOUNT, the starting
-- permissions, and the PURCHASE / PURCHASE_CANCELLED entries of the cash
-- purchases PUR-1 already holds. No stock effect, no purchase record, no
-- Inventory or POS table written (the drawer advance's CASH_OUT is written by
-- POS code at run time, contract 5.2; this table only references it).
-- Additive: new tables, functions, triggers; four value lists widened in place;
-- the PUR-1 CHECK data_change_user_scope re-created with one more type. No
-- existing row changes.
-- Order: numbered after PUR-1 (202612170010) and POS-5 (202612180010); whichever
-- lands second renumbers above main's highest at merge time.

-- 1. Value lists widened in place (PUR-1 contract 2.2 pattern): read from the
-- constraint as it is now, values appended, never re-written from a fixed text.
DO $$
DECLARE
  c record;
  vals text[];
  v text;
  named integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.add_values
    FROM pg_constraint con
    JOIN (VALUES
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT', 'PURCHASER_MATCH']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT'])
    ) AS x(conname, col, add_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    ORDER BY 3
  LOOP
    IF pg_get_constraintdef(c.oid) !~ ('^CHECK \(\(' || c.col || ' = ANY \(ARRAY\[[^]]*\]\)\)\)$') THEN
      RAISE EXCEPTION 'Constraint % is not a plain value list: %', c.conname, pg_get_constraintdef(c.oid);
    END IF;
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n);
    FOREACH v IN ARRAY c.add_values LOOP
      IF v = ANY (vals) THEN
        RAISE EXCEPTION 'Constraint % already allows %', c.conname, v;
      END IF;
      vals := vals || v;
    END LOOP;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    named := named + 1;
  END LOOP;
  IF named <> 4 THEN
    RAISE EXCEPTION 'Expected 4 value-list constraints to widen, found %', named;
  END IF;
END $$;

-- 2. Accounts. One row per Purchaser user (created here for every existing one
-- and by the service on first use); no amount: the balance is the sum of the
-- entries. The row is the account's lock (FOR UPDATE, contract 2.4) and holds
-- the PURCHASER_ACCOUNT live version.
CREATE TABLE purchaser_account (
  purchaser_id uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE RESTRICT,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  live_version bigint NOT NULL DEFAULT 0 CHECK (live_version >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 3. Settlements (R-95): cash returned by the purchaser or a shortfall paid to
-- him, never more than the balance; the rest carries forward. balance_before is
-- the sum at the moment (checked under the account lock); exactly one of
-- returned / paid is positive; one linked cash entry (deferred check).
CREATE SEQUENCE purchaser_settlement_no_seq AS bigint START WITH 1 NO CYCLE;
CREATE TABLE purchaser_settlement (
  id uuid PRIMARY KEY,
  settlement_number text NOT NULL UNIQUE,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchaser_id uuid NOT NULL REFERENCES purchaser_account (purchaser_id) ON DELETE RESTRICT,
  balance_before numeric(14,2) NOT NULL,
  returned_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (returned_amount >= 0),
  paid_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  balance_after numeric(14,2) NOT NULL,
  note text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  settled_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_settlement_plain_text CHECK (COALESCE(note, '') !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_settlement_one_direction CHECK ((returned_amount > 0) <> (paid_amount > 0)),
  CONSTRAINT purchaser_settlement_within_balance CHECK (returned_amount <= greatest(balance_before, 0)
    AND paid_amount <= greatest(-balance_before, 0)),
  CONSTRAINT purchaser_settlement_after CHECK (balance_after = balance_before - returned_amount + paid_amount),
  CONSTRAINT purchaser_settlement_not_own CHECK (settled_by <> purchaser_id)
);
CREATE INDEX purchaser_settlement_account_idx ON purchaser_settlement (purchaser_id, created_at DESC, id DESC);

-- 4. Cash entries: append-only, signed (contract 2.1). origin MIGRATION only
-- for the rows of section 7. The rules by kind are here; the cross-table rules
-- are in the insert guard (section 8).
CREATE TABLE purchaser_cash_entry (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchaser_id uuid NOT NULL REFERENCES purchaser_account (purchaser_id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('ADVANCE', 'PURCHASE', 'PURCHASE_CANCELLED', 'EXPENSE', 'RETURNED', 'PAID_TO_PURCHASER',
    'ADJUSTMENT')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  entry_date date NOT NULL,
  -- PKQ-15 / PKQ-83: where the advance's cash came from.
  source text CHECK (source IN ('HAND', 'POS_DRAWER')),
  pos_cash_entry_id uuid UNIQUE REFERENCES pos_cash_entry (id) ON DELETE RESTRICT,
  purchase_id uuid REFERENCES purchaser_purchase (id) ON DELETE RESTRICT,
  settlement_id uuid UNIQUE REFERENCES purchaser_settlement (id) ON DELETE RESTRICT,
  purchase_order_line_id uuid REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  reason text CHECK (reason IS NULL OR (reason = btrim(reason) AND char_length(reason) BETWEEN 3 AND 300)),
  origin text NOT NULL DEFAULT 'APP' CHECK (origin IN ('APP', 'MIGRATION')),
  recorded_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  recorded_role text NOT NULL CHECK (recorded_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  session_id text CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_cash_entry_plain_text CHECK (COALESCE(reason, '') !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_cash_entry_by_kind CHECK (CASE kind
    WHEN 'ADVANCE' THEN amount > 0 AND source IS NOT NULL AND (source = 'POS_DRAWER') = (pos_cash_entry_id IS NOT NULL)
      AND num_nonnulls(purchase_id, settlement_id, purchase_order_line_id) = 0 AND recorded_by <> purchaser_id
    WHEN 'PURCHASE' THEN amount < 0 AND purchase_id IS NOT NULL AND recorded_by = purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, settlement_id, purchase_order_line_id, reason) = 0
    WHEN 'PURCHASE_CANCELLED' THEN amount > 0 AND purchase_id IS NOT NULL
      AND num_nonnulls(source, pos_cash_entry_id, settlement_id, purchase_order_line_id, reason) = 0
    WHEN 'EXPENSE' THEN amount < 0 AND reason IS NOT NULL AND recorded_by = purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, settlement_id, purchase_order_line_id) = 0
    WHEN 'RETURNED' THEN amount < 0 AND settlement_id IS NOT NULL AND recorded_by <> purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, purchase_order_line_id, reason) = 0
    WHEN 'PAID_TO_PURCHASER' THEN amount > 0 AND settlement_id IS NOT NULL AND recorded_by <> purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, purchase_order_line_id, reason) = 0
    ELSE reason IS NOT NULL AND recorded_by <> purchaser_id
      AND num_nonnulls(source, pos_cash_entry_id, purchase_id, settlement_id) = 0
  END)
);
CREATE INDEX purchaser_cash_entry_account_idx ON purchaser_cash_entry (purchaser_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX purchaser_cash_entry_one_purchase ON purchaser_cash_entry (purchase_id) WHERE kind = 'PURCHASE';
CREATE UNIQUE INDEX purchaser_cash_entry_one_cancel ON purchaser_cash_entry (purchase_id) WHERE kind = 'PURCHASE_CANCELLED';
CREATE INDEX purchaser_cash_entry_po_line_idx ON purchaser_cash_entry (purchase_order_line_id) WHERE purchase_order_line_id IS NOT NULL;

-- 5. Match reviews (PKQ-16): append-only; the latest review of
-- a PO line counts. The figures are those the reviewer saw (a record of the
-- decision); matching itself is derived, never stored (contract 6.4).
CREATE TABLE purchaser_match_review (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  purchase_order_id uuid NOT NULL REFERENCES purchase_order (id) ON DELETE RESTRICT,
  purchase_order_line_id uuid NOT NULL REFERENCES purchase_order_line (id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('ACCEPTED', 'ADJUSTED')),
  ordered_quantity numeric(18,6) NOT NULL CHECK (ordered_quantity > 0),
  bought_quantity numeric(18,6) NOT NULL CHECK (bought_quantity >= 0),
  received_quantity numeric(18,6) NOT NULL CHECK (received_quantity >= 0),
  purchaser_amount numeric(14,2) NOT NULL CHECK (purchaser_amount >= 0),
  store_amount numeric(14,2) NOT NULL CHECK (store_amount >= 0),
  note text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  cash_entry_id uuid UNIQUE REFERENCES purchaser_cash_entry (id) ON DELETE RESTRICT,
  reviewed_by uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  reviewed_role text NOT NULL CHECK (reviewed_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  session_id text CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 100),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT purchaser_match_review_plain_text CHECK (COALESCE(note, '') !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT purchaser_match_review_entry CHECK ((outcome = 'ADJUSTED') = (cash_entry_id IS NOT NULL))
);
CREATE INDEX purchaser_match_review_line_idx ON purchaser_match_review (purchase_order_line_id, reviewed_at DESC, id DESC);

-- 6. Retry identity of every money POST (C.0.5; the purchaser_purchase_request pattern).
CREATE TABLE purchaser_money_request (
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id uuid NOT NULL REFERENCES app_user (id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  action text NOT NULL CHECK (action IN ('ADVANCE', 'EXPENSE', 'SETTLEMENT', 'ADJUSTMENT', 'MATCH_REVIEW')),
  result_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (branch_id, actor_id, request_key)
);

-- 7. Backfill (before the guards exist): an account for every Purchaser user
-- and every user with a purchase; the PURCHASE entry of every submitted cash
-- purchase (at its submit time) and the PURCHASE_CANCELLED entry of every
-- cash purchase cancelled after submit (at its cancel time, by its canceller).
-- Credit purchases and drafts get none (R-100). Roles from the PUR-1 audit.
-- Branch: the account takes the user's branch (app_user.branch_id), and every
-- entry the purchase's branch. The project runs one branch today, so they agree;
-- the check below refuses the migration if a purchase's branch ever differs
-- from its purchaser's account branch (contract 6.1).
INSERT INTO purchaser_account (purchaser_id, branch_id)
SELECT u.id, u.branch_id FROM app_user u WHERE u.role = 'PURCHASER'
ON CONFLICT (purchaser_id) DO NOTHING;
INSERT INTO purchaser_account (purchaser_id, branch_id)
SELECT DISTINCT p.purchaser_id, p.branch_id FROM purchaser_purchase p
ON CONFLICT (purchaser_id) DO NOTHING;

INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, purchase_id, origin, recorded_by,
  recorded_role, session_id, created_at)
SELECT gen_random_uuid(), p.branch_id, p.purchaser_id, 'PURCHASE', -p.total, p.purchased_on, p.id, 'MIGRATION', p.purchaser_id,
       a.actor_role, a.session_id, p.submitted_at
FROM purchaser_purchase p
JOIN LATERAL (SELECT actor_role, session_id FROM purchaser_purchase_audit
              WHERE purchase_id = p.id AND action = 'SUBMIT' ORDER BY occurred_at DESC LIMIT 1) a ON true
WHERE p.submitted_at IS NOT NULL AND p.payment = 'CASH' AND p.total > 0;

INSERT INTO purchaser_cash_entry (id, branch_id, purchaser_id, kind, amount, entry_date, purchase_id, origin, recorded_by,
  recorded_role, session_id, created_at)
SELECT gen_random_uuid(), p.branch_id, p.purchaser_id, 'PURCHASE_CANCELLED', p.total,
       (p.cancelled_at AT TIME ZONE 'Asia/Karachi')::date, p.id, 'MIGRATION', p.cancelled_by, a.actor_role, a.session_id, p.cancelled_at
FROM purchaser_purchase p
JOIN LATERAL (SELECT actor_role, session_id FROM purchaser_purchase_audit
              WHERE purchase_id = p.id AND action = 'CANCEL' ORDER BY occurred_at DESC LIMIT 1) a ON true
WHERE p.status = 'CANCELLED' AND p.submitted_at IS NOT NULL AND p.payment = 'CASH' AND p.total > 0;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchaser_purchase p JOIN purchaser_account a ON a.purchaser_id = p.purchaser_id
             WHERE a.branch_id <> p.branch_id) THEN
    RAISE EXCEPTION 'PUR-2 backfill: a purchase is in another branch than its purchaser''s account';
  END IF;
  IF EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.submitted_at IS NOT NULL AND p.payment = 'CASH' AND p.total > 0
             AND NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.purchase_id = p.id AND e.kind = 'PURCHASE')) THEN
    RAISE EXCEPTION 'PUR-2 backfill: a submitted cash purchase has no SUBMIT audit row';
  END IF;
  IF EXISTS (SELECT 1 FROM purchaser_purchase p WHERE p.status = 'CANCELLED' AND p.submitted_at IS NOT NULL AND p.payment = 'CASH'
             AND p.total > 0
             AND NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.purchase_id = p.id AND e.kind = 'PURCHASE_CANCELLED')) THEN
    RAISE EXCEPTION 'PUR-2 backfill: a cancelled cash purchase has no CANCEL audit row';
  END IF;
END $$;

-- 8. Guards (created after the backfill).
-- 8a. Account: inserted only for a Purchaser of its branch; afterwards only a
-- live_version bump; never deleted.
CREATE FUNCTION purchaser_guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.live_version <> 0 OR NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.purchaser_id AND u.role = 'PURCHASER'
                                            AND u.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A purchaser account belongs to a Purchaser of its branch';
    END IF;
    NEW.created_at := clock_timestamp();
    RETURN NEW;
  END IF;
  IF NEW.live_version <= OLD.live_version
     OR (to_jsonb(NEW) - 'live_version') IS DISTINCT FROM (to_jsonb(OLD) - 'live_version') THEN
    RAISE EXCEPTION 'A purchaser account only bumps its live_version';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_account_guard BEFORE INSERT OR UPDATE ON purchaser_account
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_account();
CREATE TRIGGER purchaser_account_no_delete BEFORE DELETE ON purchaser_account
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_account_no_truncate BEFORE TRUNCATE ON purchaser_account
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 8b. Settlement insert: account locked FOR UPDATE; balance_before = the sum
-- now; the settler is a non-Purchaser user of the branch (contract 3); number
-- from the sequence; time stamped.
CREATE FUNCTION purchaser_check_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acct record; balance numeric(14,2); sequence_value text;
BEGIN
  IF NEW.settlement_number IS NOT NULL THEN
    RAISE EXCEPTION 'Settlement number must be system generated';
  END IF;
  SELECT branch_id INTO acct FROM purchaser_account WHERE purchaser_id = NEW.purchaser_id FOR UPDATE;
  IF acct.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A settlement belongs to the branch of its account';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_user u WHERE u.id = NEW.settled_by AND u.branch_id = NEW.branch_id
                 AND u.role NOT IN ('PURCHASER', 'STATION')) THEN
    RAISE EXCEPTION 'A settlement is recorded by a user of the branch who is not a Purchaser';
  END IF;
  SELECT COALESCE(sum(amount), 0) INTO balance FROM purchaser_cash_entry WHERE purchaser_id = NEW.purchaser_id;
  IF NEW.balance_before IS DISTINCT FROM balance THEN
    RAISE EXCEPTION 'The balance before a settlement is the account balance (%)', balance;
  END IF;
  sequence_value := nextval('purchaser_settlement_no_seq')::text;
  NEW.settlement_number := 'SET-' || lpad(sequence_value, greatest(6, length(sequence_value)), '0');
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_settlement_check BEFORE INSERT ON purchaser_settlement
FOR EACH ROW EXECUTE FUNCTION purchaser_check_settlement();
CREATE TRIGGER purchaser_settlement_immutable BEFORE UPDATE OR DELETE ON purchaser_settlement
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_settlement_no_truncate BEFORE TRUNCATE ON purchaser_settlement
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();
-- At commit: a settlement has its one cash entry.
CREATE FUNCTION purchaser_check_settlement_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.settlement_id = NEW.id) THEN
    RAISE EXCEPTION 'Settlement % has no cash entry', NEW.settlement_number;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchaser_settlement_has_entry AFTER INSERT ON purchaser_settlement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchaser_check_settlement_entry();

-- 8c. Cash entry insert: account locked FOR UPDATE (the same lock as every
-- money action); role stamped from app_user; a Purchaser never records an
-- advance, settlement or adjustment (contract 3, DEFAULT: for any account);
-- dates stamped (Asia/Karachi) except a purchase's own date and an expense's
-- chosen date (today - 2 ... today); the links agree with their records.
CREATE FUNCTION purchaser_guard_cash_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  acct record; actor record; holder record; p record; s record;
  today date := (now() AT TIME ZONE 'Asia/Karachi')::date;
BEGIN
  IF NEW.origin IS DISTINCT FROM 'APP' THEN
    RAISE EXCEPTION 'Only the PUR-2 migration wrote MIGRATION entries';
  END IF;
  SELECT branch_id INTO acct FROM purchaser_account WHERE purchaser_id = NEW.purchaser_id FOR UPDATE;
  IF acct.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A cash entry belongs to the branch of its account';
  END IF;
  SELECT role, branch_id INTO actor FROM app_user WHERE id = NEW.recorded_by;
  IF actor.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A cash entry is recorded by a user of its branch';
  END IF;
  NEW.recorded_role := actor.role;
  IF NEW.kind IN ('ADVANCE', 'RETURNED', 'PAID_TO_PURCHASER', 'ADJUSTMENT') THEN
    IF actor.role = 'PURCHASER' THEN
      RAISE EXCEPTION 'A Purchaser never records an advance, a settlement or an adjustment';
    END IF;
    NEW.entry_date := today;
  END IF;
  IF NEW.kind = 'ADVANCE' THEN
    -- PKQ-15 / PKQ-83: hand advance by Owner / Manager; drawer advance by
    -- Owner / Manager / Cashier, whatever the matrix says (contract 3, 16 O-7).
    -- The drawer check reads pos_cash_entry (read only; MODULE-BOUNDARIES B-1).
    IF NOT (actor.role IN ('OWNER', 'MANAGER') OR (actor.role = 'CASHIER' AND NEW.source = 'POS_DRAWER')) THEN
      RAISE EXCEPTION 'A hand advance is given by an Owner or Manager; a drawer advance also by a Cashier';
    END IF;
    SELECT active, role INTO holder FROM app_user WHERE id = NEW.purchaser_id;
    IF holder.active IS DISTINCT FROM true OR holder.role IS DISTINCT FROM 'PURCHASER' THEN
      RAISE EXCEPTION 'An advance is given only to an active Purchaser';
    END IF;
    IF NEW.source = 'POS_DRAWER' AND NOT EXISTS (
         SELECT 1 FROM pos_cash_entry c WHERE c.id = NEW.pos_cash_entry_id AND c.kind = 'CASH_OUT' AND c.amount = -NEW.amount
           AND c.created_by = NEW.recorded_by AND c.branch_id = NEW.branch_id
           AND c.request_key = 'pur-adv-' || NEW.id::text) THEN
      RAISE EXCEPTION 'A drawer advance is the CASH_OUT of the giver''s own shift written for this entry, at its amount';
    END IF;
  ELSIF NEW.kind IN ('PURCHASE', 'PURCHASE_CANCELLED') THEN
    SELECT purchaser_id, branch_id, status, payment, total, purchased_on, submitted_at INTO p
      FROM purchaser_purchase WHERE id = NEW.purchase_id;
    IF p.purchaser_id IS DISTINCT FROM NEW.purchaser_id OR p.branch_id IS DISTINCT FROM NEW.branch_id
       OR p.payment IS DISTINCT FROM 'CASH' OR p.submitted_at IS NULL THEN
      RAISE EXCEPTION 'A purchase entry is a submitted cash purchase of this purchaser';
    END IF;
    IF NEW.kind = 'PURCHASE' AND (p.status IS DISTINCT FROM 'SUBMITTED' OR NEW.amount <> -p.total
                                  OR NEW.entry_date IS DISTINCT FROM p.purchased_on) THEN
      RAISE EXCEPTION 'A PURCHASE entry is written at submit, for minus the total, on the purchase date';
    END IF;
    IF NEW.kind = 'PURCHASE_CANCELLED' THEN
      IF p.status IS DISTINCT FROM 'CANCELLED' OR NEW.amount <> p.total
         OR NOT EXISTS (SELECT 1 FROM purchaser_cash_entry e WHERE e.purchase_id = NEW.purchase_id AND e.kind = 'PURCHASE') THEN
        RAISE EXCEPTION 'A PURCHASE_CANCELLED entry gives back the PURCHASE entry of a cancelled purchase';
      END IF;
      NEW.entry_date := today;
    END IF;
  ELSIF NEW.kind = 'EXPENSE' THEN
    IF NEW.entry_date < today - 2 OR NEW.entry_date > today THEN
      RAISE EXCEPTION 'An expense is dated from today - 2 to today';
    END IF;
  ELSIF NEW.kind IN ('RETURNED', 'PAID_TO_PURCHASER') THEN
    SELECT purchaser_id, returned_amount, paid_amount, settled_by INTO s FROM purchaser_settlement WHERE id = NEW.settlement_id;
    IF s.purchaser_id IS DISTINCT FROM NEW.purchaser_id OR s.settled_by IS DISTINCT FROM NEW.recorded_by
       OR (NEW.kind = 'RETURNED' AND NEW.amount <> -s.returned_amount)
       OR (NEW.kind = 'PAID_TO_PURCHASER' AND NEW.amount <> s.paid_amount) THEN
      RAISE EXCEPTION 'A settlement entry carries its settlement''s amount, purchaser and settler';
    END IF;
  END IF;
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_cash_entry_guard BEFORE INSERT ON purchaser_cash_entry
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_cash_entry();
CREATE TRIGGER purchaser_cash_entry_immutable BEFORE UPDATE OR DELETE ON purchaser_cash_entry
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_cash_entry_no_truncate BEFORE TRUNCATE ON purchaser_cash_entry
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 8d. At commit: every purchase has exactly its cash entries (R-100): one
-- PURCHASE for a submitted cash purchase with a total, one PURCHASE_CANCELLED
-- more when it was cancelled after submit; none for credit or drafts.
CREATE FUNCTION purchaser_check_purchase_cash() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; bought integer; undone integer; counts boolean;
BEGIN
  SELECT status, payment, submitted_at, total INTO p FROM purchaser_purchase WHERE id = NEW.id;
  counts := p.payment = 'CASH' AND p.submitted_at IS NOT NULL AND p.total > 0;
  SELECT count(*) FILTER (WHERE kind = 'PURCHASE'), count(*) FILTER (WHERE kind = 'PURCHASE_CANCELLED')
    INTO bought, undone FROM purchaser_cash_entry WHERE purchase_id = NEW.id;
  IF bought <> (CASE WHEN counts THEN 1 ELSE 0 END)
     OR undone <> (CASE WHEN counts AND p.status = 'CANCELLED' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'Purchase % does not have exactly its cash entries', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchaser_purchase_cash_entries AFTER INSERT OR UPDATE ON purchaser_purchase
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchaser_check_purchase_cash();

-- 8e. Match review insert: the line's lock (the API takes it first); the line
-- belongs to the PO and branch; the reviewer is a non-Purchaser of the branch
-- (role stamped); an ADJUSTED review links the reviewer's own ADJUSTMENT entry
-- for this line.
CREATE FUNCTION purchaser_guard_match_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor record; e record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('purchaser_match:' || NEW.purchase_order_line_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM purchase_order_line l JOIN purchase_order po ON po.id = l.purchase_order_id
                 WHERE l.id = NEW.purchase_order_line_id AND po.id = NEW.purchase_order_id AND po.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'A match review is on a line of a purchase order of its branch';
  END IF;
  SELECT role, branch_id INTO actor FROM app_user WHERE id = NEW.reviewed_by;
  IF actor.branch_id IS DISTINCT FROM NEW.branch_id OR actor.role = 'PURCHASER' THEN
    RAISE EXCEPTION 'A match review is recorded by a user of the branch who is not a Purchaser';
  END IF;
  NEW.reviewed_role := actor.role;
  IF NEW.cash_entry_id IS NOT NULL THEN
    SELECT kind, recorded_by, purchase_order_line_id INTO e FROM purchaser_cash_entry WHERE id = NEW.cash_entry_id;
    IF e.kind IS DISTINCT FROM 'ADJUSTMENT' OR e.recorded_by IS DISTINCT FROM NEW.reviewed_by
       OR e.purchase_order_line_id IS DISTINCT FROM NEW.purchase_order_line_id THEN
      RAISE EXCEPTION 'An ADJUSTED review links the reviewer''s adjustment of this line';
    END IF;
  END IF;
  NEW.reviewed_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER purchaser_match_review_guard BEFORE INSERT ON purchaser_match_review
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_match_review();
CREATE TRIGGER purchaser_match_review_immutable BEFORE UPDATE OR DELETE ON purchaser_match_review
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_match_review_no_truncate BEFORE TRUNCATE ON purchaser_match_review
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

CREATE TRIGGER purchaser_money_request_immutable BEFORE UPDATE OR DELETE ON purchaser_money_request
FOR EACH ROW EXECUTE FUNCTION purchaser_reject_mutation();
CREATE TRIGGER purchaser_money_request_no_truncate BEFORE TRUNCATE ON purchaser_money_request
FOR EACH STATEMENT EXECUTE FUNCTION purchaser_reject_mutation();

-- 9. Live data (contract 10): PURCHASER_ACCOUNT is user-scoped (the account
-- holder) like the PUR-1 types; PURCHASER_MATCH is branch-wide. Neither carries
-- an amount or a quantity: exactly the keys below, scalars only.
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_user_scope
  CHECK ((entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE', 'PURCHASER_ACCOUNT')) = (user_id IS NOT NULL));
CREATE FUNCTION purchaser_guard_data_change_pur2() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keys text[];
BEGIN
  IF NEW.entity_type = 'PURCHASER_ACCOUNT' THEN
    IF NEW.entity_id IS NULL OR NEW.user_id IS DISTINCT FROM NEW.entity_id OR NEW.entity_key IS DISTINCT FROM NEW.entity_id::text
       OR NEW.view_permission IS DISTINCT FROM 'purchaser.account.view_all'
       OR NOT EXISTS (SELECT 1 FROM purchaser_account a WHERE a.purchaser_id = NEW.entity_id AND a.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A PURCHASER_ACCOUNT data change is keyed and scoped by its purchaser';
    END IF;
    keys := ARRAY['purchaser_id', 'purchaser_name', 'entry_count', 'last_entry_at', 'live_version'];
  ELSIF NEW.entity_type = 'PURCHASER_MATCH' THEN
    IF NEW.entity_id IS NULL OR NEW.entity_key IS DISTINCT FROM NEW.entity_id::text
       OR NEW.view_permission IS DISTINCT FROM 'purchaser.match.view'
       OR NOT EXISTS (SELECT 1 FROM purchaser_match_review r WHERE r.purchase_order_line_id = NEW.entity_id
                      AND r.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'A PURCHASER_MATCH data change is keyed by a reviewed purchase order line';
    END IF;
    keys := ARRAY['purchase_order_line_id', 'purchase_order_id', 'last_review_id', 'live_version'];
  ELSE
    RETURN NEW;
  END IF;
  IF NOT NEW.fields ?& keys OR (NEW.fields - keys) <> '{}'::jsonb
     OR EXISTS (SELECT 1 FROM jsonb_each(NEW.fields) AS f WHERE jsonb_typeof(f.value) IN ('object', 'array')) THEN
    RAISE EXCEPTION 'A % data change carries exactly the fields of contract 10.1, scalars only', NEW.entity_type;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER data_change_purchaser_pur2 BEFORE INSERT OR UPDATE ON data_change
FOR EACH ROW EXECUTE FUNCTION purchaser_guard_data_change_pur2();

-- 10. Permissions (contract 4). Manager starts with every new code (ADR-0015);
-- Purchaser with his own account and expenses (plan C.0.3; PKQ-15); Cashier with
-- the drawer advance only (PKQ-83); others with none. ON CONFLICT: an Owner's earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'purchaser.account.own'), ('MANAGER', 'purchaser.expense.record'),
  ('MANAGER', 'purchaser.account.view_all'), ('MANAGER', 'purchaser.advance.give'), ('MANAGER', 'purchaser.account.settle'),
  ('MANAGER', 'purchaser.match.view'), ('MANAGER', 'purchaser.match.review'), ('MANAGER', 'purchaser.advance.drawer'),
  ('PURCHASER', 'purchaser.account.own'), ('PURCHASER', 'purchaser.expense.record'),
  ('CASHIER', 'purchaser.advance.drawer')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any PUR-2 record exists that is not
-- derived from PUR-1 data: an APP cash entry, a settlement, a review, a retry
-- identity, an account live version, a PURCHASER_ACCOUNT / PURCHASER_MATCH data
-- change, an outbox / notification / action row of PURCHASER_ACCOUNT, a per-user
-- override of a PUR-2 code. The MIGRATION entries (copies of PUR-1 purchase
-- totals, re-derivable by running Up again) and the accounts are dropped with
-- their tables.
LOCK TABLE purchaser_account, purchaser_cash_entry, purchaser_settlement, purchaser_match_review, purchaser_money_request,
  data_change, outbox_event, notification, notification_action, user_permission_override, role_permission IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchaser_cash_entry WHERE origin = 'APP') OR EXISTS (SELECT 1 FROM purchaser_settlement)
     OR EXISTS (SELECT 1 FROM purchaser_match_review) OR EXISTS (SELECT 1 FROM purchaser_money_request)
     OR EXISTS (SELECT 1 FROM purchaser_account WHERE live_version > 0) THEN
    RAISE EXCEPTION 'Rollback of PUR-2 refused: purchaser money records exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM data_change WHERE entity_type IN ('PURCHASER_ACCOUNT', 'PURCHASER_MATCH'))
     OR EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'PURCHASER_ACCOUNT')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'PURCHASER_ACCOUNT')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'PURCHASER_ACCOUNT') THEN
    RAISE EXCEPTION 'Rollback of PUR-2 refused: purchaser account events or notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('purchaser.account.own', 'purchaser.expense.record',
       'purchaser.account.view_all', 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view',
       'purchaser.match.review', 'purchaser.advance.drawer')) THEN
    RAISE EXCEPTION 'Rollback of PUR-2 refused: per-user overrides of PUR-2 permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('purchaser.account.own', 'purchaser.expense.record',
  'purchaser.account.view_all', 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.match.view',
  'purchaser.match.review', 'purchaser.advance.drawer');

DROP TRIGGER data_change_purchaser_pur2 ON data_change;
DROP FUNCTION purchaser_guard_data_change_pur2();
ALTER TABLE data_change DROP CONSTRAINT data_change_user_scope;
ALTER TABLE data_change ADD CONSTRAINT data_change_user_scope
  CHECK ((entity_type IN ('PURCHASER_PO', 'PURCHASER_PURCHASE')) = (user_id IS NOT NULL));

DROP TRIGGER purchaser_purchase_cash_entries ON purchaser_purchase;
DROP FUNCTION purchaser_check_purchase_cash();
DROP TABLE purchaser_money_request;
DROP TABLE purchaser_match_review;
DROP TABLE purchaser_cash_entry;
DROP TABLE purchaser_settlement;
DROP TABLE purchaser_account;
DROP SEQUENCE purchaser_settlement_no_seq;
DROP FUNCTION purchaser_guard_match_review();
DROP FUNCTION purchaser_guard_cash_entry();
DROP FUNCTION purchaser_check_settlement_entry();
DROP FUNCTION purchaser_check_settlement();
DROP FUNCTION purchaser_guard_account();

-- The value lists lose exactly the values section 1 added.
DO $$
DECLARE
  c record;
  vals text[];
  named integer := 0;
BEGIN
  FOR c IN
    SELECT con.oid, con.conrelid::regclass AS tbl, con.conname, x.col, x.remove_values
    FROM pg_constraint con
    JOIN (VALUES
      ('data_change_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT', 'PURCHASER_MATCH']),
      ('outbox_event_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT']),
      ('notification_action_entity_type_check', 'entity_type', ARRAY['PURCHASER_ACCOUNT'])
    ) AS x(conname, col, remove_values) ON x.conname = con.conname
    WHERE con.connamespace = current_schema()::regnamespace AND con.contype = 'c'
    ORDER BY 3
  LOOP
    SELECT array_agg(m.v[1] ORDER BY m.n) INTO vals
      FROM regexp_matches(pg_get_constraintdef(c.oid), '''([^'']+)''::text', 'g') WITH ORDINALITY AS m(v, n)
     WHERE NOT (m.v[1] = ANY (c.remove_values));
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', c.tbl, c.conname, c.conname, c.col,
      (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
    named := named + 1;
  END LOOP;
  IF named <> 4 THEN
    RAISE EXCEPTION 'Expected 4 value-list constraints to narrow, found %', named;
  END IF;
END $$;
```

Notes for the Backend agent:
- The PUR-1 value-list scan (`*_role` columns containing CASHIER) will see the three new role lists (`recorded_role`, `reviewed_role`): they already contain PURCHASER, so PUR-1's database test 14.1 item 2 stays green. A later migration that widens role lists (POS-5 or any) widens them too.
- The free-text CHECK character class is the one of PUR-1 (`purchaser_purchase_plain_text`); copy it **byte for byte** from `202612170010_purchaser_pur1.sql` (it contains invisible characters U+061C, U+2028, U+2029 that this Markdown may not show).
- `gen_random_uuid()` is core PostgreSQL (13+), already used by `202612140010`.

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- PUR-2 (migration 202612190010_purchaser_pur2, docs/engineering/pur-2-contract.md 2.3).
-- Accounts: inserted on first use; only live_version is ever updated (guard).
-- Entries, settlements, reviews, retry identities: insert-only. Stamped by
-- triggers (no grant): recorded_role, reviewed_role, entry_date for every kind
-- but PURCHASE / EXPENSE, settlement_number, created_at, reviewed_at. origin is
-- never granted (MIGRATION rows exist only from the migration). No UPDATE of
-- money rows, no DELETE or TRUNCATE anywhere.
GRANT SELECT ON purchaser_account, purchaser_cash_entry, purchaser_settlement, purchaser_match_review, purchaser_money_request
  TO :"runtime_role";
GRANT INSERT (purchaser_id, branch_id), UPDATE (live_version) ON purchaser_account TO :"runtime_role";
GRANT INSERT (id, branch_id, purchaser_id, kind, amount, entry_date, source, pos_cash_entry_id, purchase_id, settlement_id,
  purchase_order_line_id, reason, recorded_by, session_id) ON purchaser_cash_entry TO :"runtime_role";
GRANT USAGE ON SEQUENCE purchaser_settlement_no_seq TO :"runtime_role";
GRANT INSERT (id, branch_id, purchaser_id, balance_before, returned_amount, paid_amount, balance_after, note, settled_by)
  ON purchaser_settlement TO :"runtime_role";
GRANT INSERT (id, branch_id, purchase_order_id, purchase_order_line_id, outcome, ordered_quantity, bought_quantity,
  received_quantity, purchaser_amount, store_amount, note, cash_entry_id, reviewed_by, session_id)
  ON purchaser_match_review TO :"runtime_role";
GRANT INSERT (branch_id, actor_id, request_key, request_hash, action, result_id) ON purchaser_money_request TO :"runtime_role";
```

`recorded_role` / `reviewed_role` are NOT NULL and stamped by the BEFORE INSERT guard; the service does not send them. If the column grant refuses an INSERT that omits a NOT NULL column filled by a trigger, grant the two columns and let the trigger overwrite them (PUR-1 had the same choice for `purchase_number`; follow what it did).

### 2.4 Lock order and write order (one order everywhere; no deadlock)

0. **Retry identity** (every money POST of 8.3, 8.6, 8.7, 8.8, 8.11; rev 3): `pg_advisory_xact_lock(hashtextextended('purchaser-money:' || <branch> || ':' || <actor> || ':' || <Idempotency-Key>, 0))` as the **first** statement of the transaction, before any row, PO, line or account lock; then, under it, read `purchaser_money_request` for (branch, actor, key): same hash → replay, other hash → `409 IDEMPOTENCY_CONFLICT` (the POS-3 cash in / out pattern, pos-3 2.4). A second request with the same key waits here until the first commits or rolls back and then replays, so it never reaches the POS contract (no second CASH_OUT). The `purchaser_money_request` primary key stays the backstop: if its INSERT ever conflicts, the **whole** transaction rolls back (no savepoint), and the service answers by reading the stored row in a **new** transaction and replaying it.
1. `purchase_order` FOR SHARE / FOR UPDATE (PUR-1 2.4, unchanged). The **review** (6.5) takes it FOR SHARE through Inventory contract 1b `lockOrderForPurchaser` (rev 3): the goods receipt holds the same row FOR UPDATE, so a review and a receipt of one PO never run at once.
2. `purchaser_purchase` rows FOR UPDATE in id order (PUR-1, unchanged).
3. **Match line**: `pg_advisory_xact_lock(hashtextextended('purchaser_match:' || <po line id>, 0))` (review only; the review trigger takes it again).
4. **Account**: `INSERT … ON CONFLICT DO NOTHING` then `SELECT … FROM purchaser_account WHERE purchaser_id = $1 FOR UPDATE` — **one lock per purchaser account**, taken by every action that writes a cash entry (advance, expense, purchase submit and cancel when CASH, settlement, adjustment, review ADJUSTED). The entry and settlement triggers take the same row lock (a backstop when the service forgot). The balance is read **after** this lock.
5. **POS** (drawer advance only), inside the POS contract (5.2): POS's retry-key advisory lock, then the giver's `pos_shift` FOR UPDATE, then the drawer sum.
6. Inserts (settlement, then its entry; entry, then the review that links it), retry identity (`purchaser_money_request`, in the same transaction).
7. Outbox (`appendOutboxEvent`).
8. Live rows **queued** (`queuePurchaserChange` gains `{ kind: 'account', purchaserId, fields }` and `{ kind: 'match', poLineId, fields }`), written by `flushPendingLiveChanges` right before COMMIT (PUR-1 10.3); `markRecordLocked(client, 'PURCHASER_ACCOUNT', purchaserId)` after point 4 (new `LockedRecordType`).

No POS action ever takes a purchaser account lock, and the receipt link port takes none (RECEIVED changes no money), so POS shift → account never happens. The retry lock (point 0) is unique per (branch, actor, key) and taken before everything else, so it cannot close a cycle; POS's own `pos-cash:` retry lock inside 5.2 uses the key `pur-adv-<entry id>`, unique per advance.

### 2.5 Indexes and expected sizes

1 – 3 purchasers; about 10 000 PURCHASE entries a year plus a few hundred advances, expenses and settlements; matching over 5 – 30 POs a day. Balance = `SUM(amount)` over `purchaser_cash_entry_account_idx` (≈ 5 000 rows per purchaser per year: well under 5 ms). The statement's running balance is computed in SQL (`balance − SUM(newer rows)` with a window over the account). Matching reads only POs that have a SUBMITTED / RECEIVED purchaser purchase (PUR-1 `purchaser_purchase_po_idx`) in a date window.

### 2.6 What was run on PostgreSQL

**Nothing** (the brief forbids running migrations here). The Backend agent proves on a disposable database (never `erp_local`): fresh run on all migrations; re-run is a no-op; upgrade from a database with PUR-1 data (draft, submitted cash, submitted credit, received cash, cancelled-after-submit cash, cancelled draft) → exactly the backfill rows of 6.1; with POS-5's migration applied before and after this one; Down refusals and exact restore of the four lists and `data_change_user_scope`; grants apply; the trigger refusals of 14.1.

---

## 3. Rules and where each is enforced

| Rule | Source | API (first, clear code) | Database (backstop) |
|---|---|---|---|
| Balance = sum of entries, never stored; entries never edited or deleted; a mistake is corrected by a new entry | R-95; plan PUR-2 | — | no balance column; immutability triggers; no UPDATE grant |
| An advance goes only to an active Purchaser of the branch | R-95, R-104 | `404 PURCHASER_NOT_FOUND`, `409 PURCHASER_NOT_ACTIVE` | entry guard |
| **Nobody** records an advance, settlement or adjustment on **his own** account | plan PUR-2 server rule; brief | `403 OWN_ACCOUNT_FORBIDDEN` | `recorded_by <> purchaser_id` (CHECK), `settled_by <> purchaser_id` |
| A **Purchaser** never records an advance, settlement, adjustment or review, **whatever the matrix says** | plan PUR-2 ("a purchaser can never record his own …"); here for any account [DEFAULT, stricter] | `403 PURCHASER_ROLE_FORBIDDEN` | entry, settlement and review guards (role from `app_user`) |
| Hand advance only by an Owner / Manager; drawer advance by an Owner / Manager / Cashier, **whatever the matrix says** | PKQ-15, PKQ-83 (CONFIRMED); "whatever the matrix says" [DEFAULT, 16 O-7] | `403 FORBIDDEN` (no code for the source, 4.1), `403 ADVANCE_ROLE_FORBIDDEN` | entry guard (role from `app_user`) |
| Drawer advance = a CASH_OUT of **the giver's own OPEN shift**, same amount, same transaction; the drawer never below zero | PKQ-15, PKQ-83 | POS's `409 NO_OPEN_SHIFT`, `409 SHIFT_NOT_OPEN` (closed meanwhile), `409 CASH_OUT_EXCEEDS_DRAWER`, `403 FORBIDDEN` (no `pos.cash.inout`) | POS guards (unchanged); entry guard checks the linked CASH_OUT |
| Expense: by the purchaser himself, amount > 0, reason 3 … 300, date today − 2 … today (Asia/Karachi) | PKQ-15; date window = PKQ-79's [DEFAULT] | `400 REASON_REQUIRED`, `400 EXPENSE_DATE_INVALID` | `recorded_by = purchaser_id`; entry guard (date) |
| A CASH purchase writes PURCHASE (−total) at submit; cancelling it after submit writes PURCHASE_CANCELLED (+total); CREDIT purchases and drafts write nothing | R-95, R-100 | (PUR-1 submit / cancel paths) | entry guard; unique indexes; deferred `purchaser_purchase_cash_entries` |
| Settlement: within the balance, one direction; the balance the settler saw is the balance now | R-95 | `409 NOTHING_TO_SETTLE`, `400 SETTLEMENT_TOO_LARGE`, `409 BALANCE_CHANGED` | settlement CHECKs and guard (sum under the account lock); deferred "has its entry" |
| Adjustment: amount ≠ 0, reason 3 … 300 | PKQ-16 | `400 VALIDATION_ERROR`, `400 REASON_REQUIRED` | CHECK |
| Nothing is deducted automatically from a purchaser | PKQ-16 | no code path writes an ADJUSTMENT without a reviewer's request | ADJUSTMENT requires `recorded_by` (a person) and a reason |
| A review uses the figures the reviewer saw | technical | PO row FOR SHARE (serialised with receipts), line lock, `409 MATCH_CHANGED` (state token) | line advisory lock in the review guard |
| A review's adjustment goes to a purchaser with a RECEIVED purchase on that PO line | [DEFAULT, 16 O-9] | `400 ADJUSTMENT_PURCHASER_INVALID` | — |
| Every money POST is retry-safe, also when the same request arrives twice at once | C.0.5 | `Idempotency-Key` required; retry advisory lock first (2.4 point 0); replay / `409 IDEMPOTENCY_CONFLICT` | `purchaser_money_request` PK; drawer advance: the CASH_OUT's `request_key = 'pur-adv-' \|\| entry id` (entry guard) |
| Purchaser entries never write stock or a purchase record; the receipt is unchanged | R-82, PKQ-01 | Purchaser code calls no Inventory write | no purchaser trigger writes an Inventory table |
| Live and notification payloads carry no amount, quantity or typed reason | C.0.4, P1a 2.3 | strict schemas | `data_change` guard: exact key allowlists, scalars |
| Free text uses the POS text rules | PUR-1 MINOR-10 | `400 VALIDATION_ERROR` naming the field | plain-text CHECKs |

---

## 4. Permissions

### 4.1 Codes (new; `backend/src/identity/domain/permissions.ts`)

| Code (group) | Label | Requires | Starting roles |
|---|---|---|---|
| `purchaser.account.own` (Purchaser) | See my cash account: advances, purchases, expenses, settlements, balance | — | Purchaser, Manager, Owner |
| `purchaser.expense.record` (Purchaser) | Record my other expenses (fare, labour) with amount and reason | `purchaser.account.own` | Purchaser, Manager, Owner (PKQ-15) |
| `purchaser.account.view_all` (Purchaser accounts) | See every purchaser's account and balance | — | Owner, Manager |
| `purchaser.advance.give` (Purchaser accounts) | Give a purchaser an advance from my hand | `purchaser.account.view_all` | Owner, Manager (PKQ-15) |
| `purchaser.advance.drawer` (POS payments) | Give a purchaser an advance from my own open POS drawer (a Cash out of my shift) | `pos.cash.inout` | Owner, Manager, **Cashier** (PKQ-83) [DEFAULT: separate drawer-only code, so a Cashier cannot give a hand advance or see balances] |
| `purchaser.account.settle` (Purchaser accounts) | Settle a purchaser's account; post an adjustment with a reason | `purchaser.account.view_all` | Owner, Manager |
| `purchaser.match.view` (Purchaser purchases) | See the matching of purchaser entries with store receipts | `po.view` | Owner, Manager |
| `purchaser.match.review` (Purchaser purchases) | Accept a difference or post an adjustment for it | `purchaser.match.view` | Owner, Manager (PKQ-16) |

A drawer advance needs `purchaser.advance.drawer` and `pos.cash.inout` (checked again by POS, 5.2, so a per-user block of `pos.cash.inout` also stops it); a hand advance needs `purchaser.advance.give`. `CASHIER_STARTING_CODES` += `purchaser.advance.drawer`. Amounts in the matching answer need `purchase.view` (existing; plan acceptance 6). A Manager holding `purchaser.account.own` / `expense.record` has no account (accounts are for PURCHASER users only): `GET /account` → `404 PURCHASER_NOT_FOUND`; the codes are seeded only because ADR-0015 gives the Manager every new code. `docs/reference/PERMISSIONS.md` regenerated.

### 4.2 Who may do what (one table for QA)

| Action | Purchaser (own) | Manager | Owner | Cashier | Anyone on his **own** account |
|---|---|---|---|---|---|
| See my account and balance | yes | — | — | — | — |
| Record my expense | yes | — | — | — | — |
| Purchaser accounts list, detail | — | yes | yes | — | — |
| Give advance from hand | **never** | yes | yes | **never** | **never** |
| Give advance from own open POS shift | **never** | yes | yes | yes (POS screen) | **never** |
| Settle | **never** | yes | yes | — | **never** |
| Adjustment | **never** | yes | yes | — | **never** |
| Matching list | — | yes | yes | — | — |
| Review (accept / adjust) | **never** | yes | yes | — | **never** (adjustment) |

"Never" holds even if an Owner grants the code (3); a Cashier never gives a hand advance, even with `purchaser.advance.give` granted (3).

---

## 5. Module contracts

### 5.1 Inventory read contracts used

- **1c** (PO lines without the assignee filter) and **5** (a goods receipt for linking and matching) — approved in PUR-1.
- **5b (new) [BOUNDARY]**: `receivedByPoLines(client, branchId, purchaseOrderIds)` in `inventory/contracts/purchaser-reads.ts` → per **current** PO line `{ purchase_order_id, purchase_order_line_id, line_no, item_id, item_name, item_name_ur, item_code, brand_name, pack_variant_id, pack_label, ordered_quantity, po_rate, received_quantity, received_value }` where `received_quantity = Σ goods_receipt_line.pack_quantity` and `received_value = Σ round(pack_quantity × rate, 2)` over the receipt lines of that PO line; plus the PO header `{ po_number, order_date, status, supplier_name }`. One statement for the set (the matching list must be one request, 14.4). No stock, no movements. Called only after the Purchaser service checked `purchaser.match.view`.
- **5b-SQL (extension of 5b, B-2; accepted by the Master 2026-12-14) [BOUNDARY]**: the same figures and labels as database functions **owned by Inventory**, defined in the PUR-2 migration section 11 (Inventory contract section), SQL-standard bodies (`BEGIN ATOMIC`, names bound at creation, inlined by the planner), `STABLE`, invoker rights, `EXECUTE` revoked from PUBLIC and granted to the runtime role (`scripts/runtime-grants.sql`). `inventory_po_line_received(branch_id, order_date_from, order_date_to)` → per current line of the branch's POs ordered in the window `{ purchase_order_id, po_number, order_date, purchase_order_line_id, line_no, pack_variant_id, ordered_quantity, received_quantity, received_value }` (definitions as 5b); `inventory_po_line_details(branch_id, purchase_order_line_ids[])` → per given current line of the branch `{ purchase_order_line_id, purchase_order_id, status, supplier_name, item_id, item_name, item_name_ur, item_code, brand_name, pack_label, po_rate }`. No stock, no movements, no writes. Purchaser SQL calls only these and names no Inventory table; used by the matching list (8.9) after the `purchaser.match.view` check. The TypeScript 5b functions stay for the detail, review and receipt-link paths.

### 5.2 POS drawer cash-out contract (POS defines and implements, Purchaser consumes) [BOUNDARY]

MODULE-BOUNDARIES.md lists Purchaser's permitted dependencies as Identity, Platform and Inventory's read contracts; POS is not among them, and POS's record says POS tables change only through POS routes. Purchaser therefore **never writes `pos_*` tables**. The cleanest way that reuses every POS-3 cash-out rule is a **POS write contract**, in the pattern of the approved Inventory stock-from-sales contract (owner: Inventory; consumer: POS):

```ts
// backend/src/pos/contracts/drawer-cash-out.ts (POS-owned; no Purchaser import)
export interface DrawerCashOutContract {
  /**
   * Inside the CALLER's transaction (client). A CASH_OUT of `amount` from the
   * caller's OWN OPEN shift (pos_shift.cashier_id = auth.userId), with the same
   * rules, locks and audit as POST /api/pos/shifts/:id/cash-entries (pos-3 2.4,
   * 6.7): needs pos.cash.inout (403 FORBIDDEN); no open shift -> 409 NO_OPEN_SHIFT;
   * the shift found but closed before its row lock was taken (a concurrent
   * close) -> 409 SHIFT_NOT_OPEN; amount > drawer -> 409 CASH_OUT_EXCEEDS_DRAWER
   * { expected_cash };
   * pos_money_audit SHIFT / CASH_OUT. Throws AppError to refuse: the caller's
   * whole transaction rolls back. requestKey / requestHash fill the CASH_OUT's
   * own retry columns (unique per cashier).
   */
  cashOutForPurchaserAdvance(client: PoolClient, auth: AuthContext, input: {
    amount: string;          // "20000.00", positive
    reason: string;          // "Advance to purchaser Aslam" (POS reason rules, 3 ... 200)
    requestKey: string;      // "pur-adv-<purchaser cash entry id>"
    requestHash: string;     // sha256 hex of "PURCHASER_ADVANCE:<entry id>:<amount>"
  }): Promise<{ cashEntryId: string; shiftId: string; counterName: string; drawerAfter: string }>;
}
```

- POS implements it with **one code path** (so the cash-out rules cannot drift), kept **additive** to limit conflicts with the parallel POS-5 branch (rev 3): a new exported client-level function `cashOutInShift(client, auth, shiftId, input, retry)` **appended at the end** of `pos/persistence/shift-sql.ts` holds the part of `cashEntry` after its replay check (lock the shift, OPEN check, drawer sum, insert, `pos_money_audit`); the existing `cashEntry` keeps its signature, its retry lock and replay, and only its tail is replaced by a call to the new function (one hunk). The contract itself lives in the **new** file `pos/contracts/drawer-cash-out.ts`: it finds the caller's OPEN shift (`409 NO_OPEN_SHIFT`), takes POS's own retry lock `pos-cash:<branch>:<user>:pur-adv-<entry id>`, and calls `cashOutInShift` (a concurrent close → `409 SHIFT_NOT_OPEN`). The route behaves exactly as today (POS-3 tests unchanged).
- `server.ts` builds the POS implementation and passes it to the Purchaser service (as it passes the receipt link port the other way). Purchaser imports only the **type**.
- The CASH_OUT appears on the shift like any other: in its cash-out total, the shift close's expected cash (`Σ entries`), and the review list, with the reason naming the purchaser (POS-3 8.3). The POS-3 CASH_OUT sign (stored negative) is unchanged.
- `purchaser_cash_entry.pos_cash_entry_id` references `pos_cash_entry (id)` (a read-only foreign key, as PUR-1 references Inventory tables), and the Purchaser entry guard (2.2 8c) **reads** `pos_cash_entry` to check the linked CASH_OUT (kind, amount, giver, branch, `request_key = 'pur-adv-' || entry id`). Read only; recorded in B-1.
- Duplicate safety: Purchaser takes its own retry lock first (2.4 point 0), so a second identical request replays before it reaches this contract; the `request_key` check in the entry guard ties each ADVANCE to the one CASH_OUT written for it.
- **Scope**: POS file changes inside the PUR-2 slice — `shift-sql.ts` (additive, above), the new `pos/contracts/drawer-cash-out.ts`, and on the frontend `MyShiftPage.tsx` (button and dialog mount only) plus the new POS-owned `PurchaserAdvanceDialog.tsx` (13.4) — cross-module work **authorized by the Master** and recorded as B-1 (AGENTS guardrail 4). POS-5 on another branch may touch `shift-sql.ts` and `MyShiftPage.tsx`: whichever merges second brings main in and re-runs its checks.

### 5.3 The receipt link port (PUR-1 5.2) — implementation change only

`PurchaserReceiptLinks.linkPurchases` (Purchaser code) additionally, after marking the purchases RECEIVED: computes the matching (6.4) of the PO lines of the linked purchases (contract 5b on the same client: the receipt's lines are already written) and, for each line whose status becomes **NEEDS_REVIEW**, appends the outbox event `purchaser.match_difference` (11). No interface change, no Inventory change. The Manager link (PUR-1 6.5) does the same.

### 5.4 Boundary changes — recorded in MODULE-BOUNDARIES.md

**Recorded 2026-12-14, accepted by the Master for PUR-2** (rev 3): B-1 in the POS and Purchaser records, B-2 in the Purchaser and Inventory records, B-3 in the Purchaser record.

1. **B-1** POS offers a **drawer cash-out write contract** (5.2); consumer: Purchaser; Purchaser's dependencies gain "POS's drawer cash-out contract (from PUR-2)"; POS's consumers gain Purchaser. `purchaser_cash_entry` references `pos_cash_entry` read-only and the Purchaser entry guard reads it (2.2 8c). The POS screen (`MyShiftPage.tsx`) gains a "Purchaser advance" button that opens a **POS-owned** dialog (`features/pos/pay/PurchaserAdvanceDialog.tsx`) calling the public Purchaser API (8.6, 8.6a); POS imports no Purchaser code (rev 3); no POS route or table changes.
2. **B-2** Inventory read contract **5b** (5.1), and its SQL-level form 5b-SQL (5.1; accepted by the Master 2026-12-14, speed 14.4).
3. **B-3** New live types `PURCHASER_ACCOUNT`, `PURCHASER_MATCH` (Purchaser-written) and entity type `PURCHASER_ACCOUNT`; events `purchaser.advance_given`, `purchaser.match_difference`.

---

## 6. Account, settlement and matching

### 6.1 Entries (who writes each, when)

| Kind | Sign | Written by | When | Links |
|---|---|---|---|---|
| ADVANCE | + | HAND: Owner / Manager (`advance.give`); POS_DRAWER: Owner / Manager / Cashier (`advance.drawer`) | 8.6 | `source` HAND / POS_DRAWER; `pos_cash_entry_id` for POS_DRAWER |
| PURCHASE | −total | the purchaser (PUR-1 submit) | a **CASH** purchase becomes SUBMITTED (also "Record purchase" with `submit: true`) | `purchase_id`; `entry_date = purchased_on` |
| PURCHASE_CANCELLED | +total | whoever cancels (own, or `purchaser.purchase.manage`) | a **submitted CASH** purchase is cancelled | `purchase_id` |
| EXPENSE | − | the purchaser (`expense.record`) | 8.3 | reason, date |
| RETURNED | − | settler (`account.settle`) | settlement with a positive balance | `settlement_id` |
| PAID_TO_PURCHASER | + | settler | settlement with a negative balance | `settlement_id` |
| ADJUSTMENT | ± | `account.settle` (8.8) or `match.review` (8.11) | free-standing or from a review | reason; `purchase_order_line_id` from a review |

- A purchase becoming RECEIVED changes nothing in the account. A draft writes nothing. A credit purchase writes nothing, ever (R-100).
- **Backfill** (2.2 section 7): one PURCHASE per submitted cash PUR-1 purchase (at `submitted_at`, by its purchaser), one PURCHASE_CANCELLED per cash purchase cancelled after submit (at `cancelled_at`, by its canceller), marked `origin = 'MIGRATION'`. Branch: each account takes its user's branch and each entry its purchase's branch; with one branch today they agree, and the migration refuses if they ever differ (2.2 section 7) [technical]. No advance existed in PUR-1, so a purchaser with PUR-1 cash purchases starts with a **negative** balance (the restaurant "owes" him what he spent). If that is trial data only, nothing to do; if real purchases were made from a paper advance, the Manager records that advance (or an adjustment "Opening balance from the register") once before use (16 O-6).
- PUR-1 code changes (Purchaser module): `purchase-write.ts` submit and cancel paths lock the account (2.4 point 4) and insert the entry when the purchase is CASH with `total > 0`; queue the `PURCHASER_ACCOUNT` live row. The deferred trigger refuses the commit if a path forgets.

### 6.2 Advance (8.6)

1. Retry identity (action ADVANCE): the retry advisory lock (2.4 point 0) **first**, then read `purchaser_money_request` under it: replay or `409 IDEMPOTENCY_CONFLICT`. Only then the new entry id is drawn.
2. Target: a user of the branch with role PURCHASER (else `404 PURCHASER_NOT_FOUND`), active (`409 PURCHASER_NOT_ACTIVE`); caller ≠ target (`403 OWN_ACCOUNT_FORBIDDEN`); caller role ≠ PURCHASER (`403 PURCHASER_ROLE_FORBIDDEN`). The source's code: HAND needs `purchaser.advance.give`, POS_DRAWER needs `purchaser.advance.drawer` (`403 FORBIDDEN`); then the role: HAND only OWNER / MANAGER, POS_DRAWER only OWNER / MANAGER / CASHIER (`403 ADVANCE_ROLE_FORBIDDEN`).
3. Lock the account (2.4 point 4).
4. `source = 'POS_DRAWER'`: call the POS contract (5.2) with `requestKey = 'pur-adv-<new entry id>'`; its errors (`403 FORBIDDEN`, `409 NO_OPEN_SHIFT`, `409 SHIFT_NOT_OPEN`, `409 CASH_OUT_EXCEEDS_DRAWER`) pass through unchanged and roll back everything.
5. Insert the ADVANCE entry; retry identity; outbox `purchaser.advance_given`; queue `PURCHASER_ACCOUNT`.
6. Answer (8.2 `MoneyResult`): for a caller holding `purchaser.account.view_all`, `view: 'FULL'` with the entry (`balance_after`) and the new `balance`; for any other giver (a Cashier by default), `view: 'GIVER'` with the reduced `GivenAdvance` entry — **no** `balance`, `balance_after` or other balance-like key; both with `pos { shift_id, counter_name, drawer_after }` for a drawer advance (his own drawer). A replay is shaped by the **replaying** caller's permissions at replay time.

There is no "undo advance". A wrong advance is corrected by an adjustment with a reason (and, if the cash went back into a drawer, a normal POS CASH_IN by that cashier) [DEFAULT, 16 O-2].

### 6.3 Settlement (8.7)

Request `{ expected_balance, amount, note? }`. Under the account lock: `balance = SUM`; `balance ≠ expected_balance` → `409 BALANCE_CHANGED { balance }`; `balance = 0` → `409 NOTHING_TO_SETTLE`; `amount > |balance|` → `400 SETTLEMENT_TOO_LARGE { balance }`. Balance > 0 → `returned_amount = amount`, RETURNED entry `−amount`; balance < 0 → `paid_amount = amount`, PAID_TO_PURCHASER entry `+amount`. `balance_after = balance − returned + paid`; a part settlement leaves the rest (carried forward). Cash is from / to the settler's **hand** [DEFAULT, 16 O-2].

### 6.4 Matching (derived, never stored)

For each **current** line of a PO that has at least one SUBMITTED or RECEIVED purchaser purchase (POs without purchaser entries are not on the list; R-94 differences are about the purchaser's entries):

| Figure | Meaning |
|---|---|
| `ordered_quantity` | PO line, packs |
| `bought_quantity` | Σ lines of **RECEIVED** purchases on this PO for this pack (what the purchaser said of goods that were received) |
| `waiting_quantity` | Σ lines of SUBMITTED purchases for this pack (not received yet; shown, not compared) |
| `received_quantity` | contract 5b: Σ receipt lines on this PO line |
| `difference_quantity` | `received − bought` (PUR-1 6.6) |
| `purchaser_amount` | Σ `amount` of those RECEIVED purchase lines (only with `purchase.view`) |
| `store_amount` | contract 5b `received_value` (only with `purchase.view`) |
| `difference_amount` | `store − purchaser` (only with `purchase.view`) |

**Status** of a line: `WAITING` (no RECEIVED purchase yet) · `MATCHED` (both differences 0) · `NEEDS_REVIEW` (a difference, and no review, or the latest review's figures differ from the current ones) · `REVIEWED` (a difference equal to the latest review's figures). A rate-only difference counts as a difference; a caller without `purchase.view` sees the status but no amount [DEFAULT]. **State token**: `state = sha256(ordered|bought|received|purchaser_amount|store_amount|last_review_id)` (hex), returned on every row; a review must send the token it saw.

### 6.5 Review (8.11) (PKQ-16)

1. Retry identity (action MATCH_REVIEW): retry advisory lock first (2.4 point 0), then the stored row.
2. PO row FOR SHARE through Inventory contract 1b `lockOrderForPurchaser` (2.4 point 1; not this branch's PO → `404 PO_LINE_NOT_FOUND`), then the line lock (2.4 point 3); recompute the line; status not NEEDS_REVIEW (`WAITING` / `MATCHED` / already `REVIEWED`) → `409 MATCH_NOT_REVIEWABLE { row }`; token ≠ `state` → `409 MATCH_CHANGED { row }`.
3. `ACCEPTED`: note optional. `ADJUSTED`: `adjustment { purchaser_id, amount (signed, ≠ 0), reason }`; the purchaser must have a RECEIVED purchase on this PO line (`400 ADJUSTMENT_PURCHASER_INVALID`); caller ≠ that purchaser and not a Purchaser (3). Lock his account, insert the ADJUSTMENT entry (`purchase_order_line_id` set), then the review linking it.
4. Review row with the figures seen; queue `PURCHASER_MATCH` (and `PURCHASER_ACCOUNT` when adjusted).

Serialisation with receipts [technical, rev 3]: the goods receipt locks the PO row FOR UPDATE for its whole transaction (`pg-goods-receipt-repository.ts`), so while a review holds it FOR SHARE no receipt of that PO can commit, and a review started during a receipt waits for it and then recomputes. The figures a review records are therefore the figures at its commit. (Even without this, a later receipt makes the line NEEDS_REVIEW again because its figures differ from the reviewed ones; the lock removes the window.)

Sign help on screen: "Purchaser to give back (+)" when the store got less than he wrote, "Restaurant to pay purchaser (−)" when it got more; the amount is the reviewer's decision, never computed into the entry by the server (nothing automatic, PKQ-16).

---

## 7. Photos

None in this slice (an expense has no photo, 1.2).

---

## 8. API

### 8.1 Common rules

PUR-1 8.1 applies: JSON; **money as decimal strings with two decimals**, quantities as PUR-1; strict zod; 401 / 403 `FORBIDDEN`; a record the caller may not see answers 404. **`Idempotency-Key` is required on every POST of this section** (`400 IDEMPOTENCY_KEY_REQUIRED`; same key + same body → the first answer with `200`; different body → `409 IDEMPOTENCY_CONFLICT`); the hash covers the route, the path ids and the body. Identity = (branch, actor, key); every money POST takes the retry advisory lock first and reads the stored identity under it (2.4 point 0), so the same key sent twice at once writes once and the second answer is the replay. Free text uses the POS rules (`freeText(300)`), refused characters → `400 VALIDATION_ERROR` naming the field. No polling (10).

### 8.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/purchaser/types.ts`)

```ts
type Money = string;        // "20000.00", "-300.00"
type CashEntryKind = 'ADVANCE' | 'PURCHASE' | 'PURCHASE_CANCELLED' | 'EXPENSE' | 'RETURNED' | 'PAID_TO_PURCHASER' | 'ADJUSTMENT';

export interface CashEntry {
  id: Uuid; kind: CashEntryKind; amount: Money;            // signed, as stored
  balance_after: Money;                                    // running balance after this entry (derived)
  entry_date: IsoDate; created_at: IsoTime;
  source: 'HAND' | 'POS_DRAWER' | null; pos_counter_name: string | null;
  purchase: { id: Uuid; purchase_number: string; po_number: string } | null;
  settlement_number: string | null;
  purchase_order_line_id: Uuid | null;
  reason: string | null;
  recorded_by_name: string; origin: 'APP' | 'MIGRATION';
}
export interface AccountView {
  purchaser_id: Uuid; purchaser_name: string; active: boolean;
  balance: Money;                                          // SUM; > 0 he holds cash, < 0 the restaurant owes him
  entries: CashEntry[];                                    // newest first, paged (X-Next-Cursor)
}
export interface AccountRow {
  purchaser_id: Uuid; purchaser_name: string; active: boolean; balance: Money;
  last_entry_at: IsoTime | null; last_settlement_at: IsoTime | null; entry_count: number;
}
export interface Settlement {
  id: Uuid; settlement_number: string; purchaser_id: Uuid; balance_before: Money;
  returned_amount: Money; paid_amount: Money; balance_after: Money; note: string | null;
  settled_by_name: string; created_at: IsoTime;
}
// Rev 3: an advance given by a caller without purchaser.account.view_all (a Cashier by
// default). No balance, balance_after or any other balance-like key, anywhere.
export interface GivenAdvance {
  id: Uuid; kind: 'ADVANCE'; amount: Money; entry_date: IsoDate; created_at: IsoTime;
  source: 'HAND' | 'POS_DRAWER'; pos_counter_name: string | null; reason: string | null; recorded_by_name: string;
}
export interface PosDrawerPart { shift_id: Uuid; counter_name: string; drawer_after: Money }   // the giver's own drawer
export type MoneyResult =
  // purchaser.account.view_all holders; the purchaser himself for his expense (8.3)
  | { view: 'FULL'; entry: CashEntry; balance: Money; settlement?: Settlement; pos?: PosDrawerPart }
  // every other giver of an advance (8.6)
  | { view: 'GIVER'; entry: GivenAdvance; pos?: PosDrawerPart };

export type MatchStatus = 'WAITING' | 'MATCHED' | 'NEEDS_REVIEW' | 'REVIEWED';
export interface MatchRow {
  purchase_order_line_id: Uuid; purchase_order_id: Uuid; po_number: string; order_date: IsoDate; supplier_name: string;
  item_name: string; item_name_ur: string | null; item_code: string; brand_name: string; pack_label: string;
  purchasers: { id: Uuid; name: string }[];               // with a SUBMITTED / RECEIVED purchase on this line
  ordered_quantity: Qty; bought_quantity: Qty; waiting_quantity: Qty; received_quantity: Qty; difference_quantity: Qty;
  purchaser_amount?: Money; store_amount?: Money; difference_amount?: Money;   // only with purchase.view (keys absent otherwise)
  status: MatchStatus; state: string;
  last_review: { id: Uuid; outcome: 'ACCEPTED' | 'ADJUSTED'; reviewed_by_name: string; reviewed_at: IsoTime } | null;
}
export interface MatchDetail extends MatchRow {
  purchases: { id: Uuid; purchase_number: string; purchaser_id: Uuid; purchaser_name: string; status: 'SUBMITTED' | 'RECEIVED';
               quantity: Qty; rate?: Money; amount?: Money; goods_receipt_id: Uuid | null }[];  // rate / amount only with purchase.view
  receipts: { goods_receipt_id: Uuid; receipt_number: string; received_at: IsoTime; quantity: Qty; rate?: Money }[];
  reviews: { id: Uuid; outcome: 'ACCEPTED' | 'ADJUSTED'; note: string | null; reviewed_by_name: string; reviewed_at: IsoTime;
             adjustment: { purchaser_name: string; amount?: Money; reason: string } | null }[];
             // adjustment.amount only with purchase.view or purchaser.account.view_all (key absent otherwise)
}
```

### 8.3 `POST /api/purchaser/expenses` (`purchaser.expense.record`, key)

`{ amount: Money (> 0), reason: string (3 … 300), spent_on: IsoDate }` → `201 MoneyResult` (`view: 'FULL'`: his own account). Own account only (no target id in the path). Caller without an account (not a PURCHASER) → `404 PURCHASER_NOT_FOUND`. `spent_on` outside today − 2 … today → `400 EXPENSE_DATE_INVALID { earliest, latest }` ("today" read in the same transaction, PUR-1 N-7).

### 8.4 `GET /api/purchaser/account?limit=&cursor=` (`purchaser.account.own`)

→ `200 AccountView` (own; entries 50 per page by default, 1 … 100). One request: balance and the first page.

### 8.5 `GET /api/purchaser/accounts` and `GET /api/purchaser/accounts/:userId` (`purchaser.account.view_all`)

List → `200 AccountRow[]` (every PURCHASER of the branch, active first, then name; with or without an account row: balance `"0.00"`). Detail → `200 AccountView & { settlements: Settlement[] }` (the last 20) with query `kind` (comma list), `date_from`, `date_to` (entry_date), `limit`, `cursor`. Unknown / other branch / not a purchaser → `404 PURCHASER_NOT_FOUND`.

### 8.6 `POST /api/purchaser/accounts/:userId/advances` (`purchaser.advance.give` or `purchaser.advance.drawer`, key)

`{ amount: Money (> 0), source: 'HAND' | 'POS_DRAWER', note?: string (3 … 300) }` → `201 MoneyResult`. The same route serves the ERP dialog and the POS screen. `view: 'FULL'` only for a `purchaser.account.view_all` holder, else `view: 'GIVER'` (6.2 step 6). Errors: 6.2 (`403 FORBIDDEN` when the caller lacks the code of the chosen source; `403 ADVANCE_ROLE_FORBIDDEN`); with POS_DRAWER also POS's `403 FORBIDDEN` (no `pos.cash.inout`), `409 NO_OPEN_SHIFT`, `409 SHIFT_NOT_OPEN { shift }` (his shift was closed while the advance ran), `409 CASH_OUT_EXCEEDS_DRAWER { expected_cash }`.

### 8.6a `GET /api/purchaser/advance-recipients` (`purchaser.advance.give` or `purchaser.advance.drawer`)

→ `200 { purchaser_id: Uuid; name: string }[]`: the active PURCHASER users of the branch, by name, never the caller. No balance, no entries [DEFAULT: the Cashier picks a name only]. One request.

### 8.7 `POST /api/purchaser/accounts/:userId/settlements` (`purchaser.account.settle`, key)

`{ expected_balance: Money, amount: Money (> 0), note?: string }` → `201 MoneyResult` with `settlement`. Errors: 6.3, `403 OWN_ACCOUNT_FORBIDDEN`, `403 PURCHASER_ROLE_FORBIDDEN`. Allowed for an inactive purchaser (closing a leaver's account).

### 8.8 `POST /api/purchaser/accounts/:userId/adjustments` (`purchaser.account.settle`, key)

`{ amount: Money (signed, ≠ 0), reason: string (3 … 300) }` → `201 MoneyResult`. Errors: `400 REASON_REQUIRED`, own / role 403s, 404.

### 8.9 `GET /api/purchaser/matching` (`purchaser.match.view`)

Query: `status` = `NEEDS_REVIEW` (default) | `DIFFERENCE` (NEEDS_REVIEW + REVIEWED) | `WAITING` | `ALL`; `date_from`, `date_to` (PO order date; default the last 30 days, at most 92 days, `400 VALIDATION_ERROR` beyond); `purchaser_id`; `purchase_order_id`; `limit` 1 … 100 (50); `cursor`. Order: PO order date desc, PO number desc, line no. → `200 MatchRow[]` + `X-Next-Cursor`, header `X-Purchaser-Match-Summary: { needs_review: number }` (branch, same window). Amount keys absent without `purchase.view` (plan acceptance 6).

### 8.10 `GET /api/purchaser/matching/:poLineId` (`purchaser.match.view`)

→ `200 MatchDetail`; not a current line of a branch PO with purchaser entries → `404 PO_LINE_NOT_FOUND`.

### 8.11 `POST /api/purchaser/matching/:poLineId/review` (`purchaser.match.review`, key)

`{ outcome: 'ACCEPTED' | 'ADJUSTED', state: string, note?: string, adjustment?: { purchaser_id: Uuid, amount: Money, reason: string } }` (`adjustment` exactly when ADJUSTED, else `400 VALIDATION_ERROR`) → `201 MatchDetail`. Errors: 6.5.

### 8.12 Unchanged

`GET /api/purchaser/purchase-orders/:poId/receivable` (PUR-1 8.13) already returns quantity and rate per purchase line for `receipt.create` holders: R-106 needs no backend change. The goods receipt API and its rules are unchanged.

### 8.13 Errors (new codes; `docs/reference/ERROR-CODES.md` regenerated)

| Status | Code | When |
|---|---|---|
| 404 | `PURCHASER_NOT_FOUND` | not a PURCHASER user of the branch; own-account routes for a non-Purchaser |
| 409 | `PURCHASER_NOT_ACTIVE` | advance to an inactive purchaser |
| 403 | `OWN_ACCOUNT_FORBIDDEN` | advance, settlement or adjustment on the caller's own account |
| 403 | `PURCHASER_ROLE_FORBIDDEN` | a PURCHASER-role caller on advance, settlement, adjustment or review |
| 403 | `ADVANCE_ROLE_FORBIDDEN` | HAND advance by a role other than OWNER / MANAGER; POS_DRAWER advance by a role other than OWNER / MANAGER / CASHIER (whatever the matrix says) |
| 400 | `REASON_REQUIRED` | expense, adjustment without a reason |
| 400 | `EXPENSE_DATE_INVALID` | `{ earliest, latest }` |
| 409 | `BALANCE_CHANGED` | settlement: `{ balance }` |
| 409 | `NOTHING_TO_SETTLE` | balance 0 |
| 400 | `SETTLEMENT_TOO_LARGE` | amount > \|balance\|: `{ balance }` |
| 404 | `PO_LINE_NOT_FOUND` | matching detail / review |
| 409 | `MATCH_CHANGED`, `MATCH_NOT_REVIEWABLE` | `{ row: MatchRow }` |
| 400 | `ADJUSTMENT_PURCHASER_INVALID` | review adjustment to a purchaser without a RECEIVED purchase on the line |
| 409 / 403 | `NO_OPEN_SHIFT`, `SHIFT_NOT_OPEN` (shift closed concurrently), `CASH_OUT_EXCEEDS_DRAWER` / `FORBIDDEN` | existing POS codes, passed through from 5.2 |
| 400 / 409 | `IDEMPOTENCY_KEY_REQUIRED`, `INVALID_IDEMPOTENCY_KEY` / `IDEMPOTENCY_CONFLICT` | existing |

A trigger message reaching a client is a bug (500) — the service checks first — except a lost race on `purchaser_money_request_pkey` (should not happen behind the retry lock, 2.4 point 0; if it does, the **whole** transaction rolls back — no savepoint — and the service reads the stored row in a **new** transaction and replays it) and `purchaser_cash_entry_one_purchase` / `_one_cancel` (a programming error: 500, logged).

---

## 9. Inventory and POS changes

- **Inventory**: contract 5b (5.1), read-only, in `inventory/contracts/purchaser-reads.ts`. Nothing else; the goods receipt, its stock movement and purchase record are unchanged (S-05 / S-06 tests pass unchanged).
- **POS**: the drawer cash-out contract (5.2, new file) and the additive `cashOutInShift` in `shift-sql.ts` behind it; on the frontend the "Purchaser advance" button on My shift and the POS-owned dialog (13.4). No POS route, table, migration or rule changes.
- **Purchaser (PUR-1 code)**: submit / cancel write the money entries (6.1); the receipt link port and the Manager link emit `purchaser.match_difference` (5.3).

---

## 10. Live data

### 10.1 Types

| Type | Key / scope | Row (strict; exactly these keys; scalars; no amount, quantity or reason) | Who receives | Written when |
|---|---|---|---|---|
| `PURCHASER_ACCOUNT` | key = purchaser id; `user_id` = purchaser; `view_permission` `purchaser.account.view_all` | `purchaser_id, purchaser_name, entry_count, last_entry_at, live_version` | the purchaser himself holding `purchaser.account.own`; `purchaser.account.view_all` holders of the branch | every new cash entry of that account |
| `PURCHASER_MATCH` | key = PO line id; branch; `view_permission` `purchaser.match.view` | `purchase_order_line_id, purchase_order_id, last_review_id, live_version` | `purchaser.match.view` holders of the branch | a review |

On an event the open screen re-reads with **one** request (account: 8.4 / 8.5; matching: the row through 8.10), as POS screens do for `POS_SHIFT` (no cash figures on the stream). Receipts and Manager links reach the matching screen through the existing `PURCHASER_PURCHASE` events (status → RECEIVED), which `view_all` holders receive; a receipt on a PO line that links no purchase does not push a matching update (16 M-4).

### 10.2 Visibility (`platform/live/visibility.ts`)

`PURCHASER_ACCOUNT` joins the user-scoped types (STATION / KITCHEN never; same branch; `(user_id = me ∧ purchaser.account.own) ∨ purchaser.account.view_all`). `PURCHASER_MATCH` uses the normal branch + permission rule (a KITCHEN login never matches: no locations). `LIVE_TOPICS` / `TOPIC_PERMISSION` gain both; `acceptedTopics`: ACCOUNT with `purchaser.account.own` or `view_all`; MATCH with `purchaser.match.view`. Frontend `lib/live.ts` gains both (not in `BASE_LIVE_TOPICS`).

### 10.3 Writer

`queuePurchaserChange` gains the kinds `account` and `match`; `appendPurchaserChanges` bumps `purchaser_account.live_version` (record marked locked `PURCHASER_ACCOUNT`, `FOR UPDATE NOWAIT`, user id = the account's `purchaser_id` taken in SQL) and, for `match`, writes `live_version = (SELECT count(*) FROM purchaser_match_review WHERE purchase_order_line_id = $1)` (reviews are append-only, so it only grows) under the line lock. Written at COMMIT by `flushPendingLiveChanges` (PUR-1 10.3). The database guard (2.2 section 9) is the backstop.

---

## 11. Notifications (P1a rules)

| Event | Producer | Entity | Kind | Recipients | Title / body (no figures, no reason) | Link |
|---|---|---|---|---|---|---|
| `purchaser.advance_given` | Purchaser (advance) | `PURCHASER_ACCOUNT` (purchaser id) | INFO | **the named purchaser only** (`recipientFact: 'purchaser_user_id'`), active, of the branch, holding `purchaser.account.own`; never the giver | "Advance recorded" / "By Ali · from Counter 1 drawer" (or "· in hand") | `/buy/account` |
| `purchaser.match_difference` | Purchaser (receipt link port, Manager link) | `PURCHASE_ORDER` | INFO | `purchaser.match.review` holders; never the actor | "Purchase difference: PO-000045" / "Cooking oil · Aslam" | `/purchaser-matching?purchase_order_id=<po id>` |

- Facts (strict zod, `purchaser/domain/events.ts`): advance `{ entry_id, purchaser_user_id, given_by_name, source }`; difference `{ purchase_order_id, po_number, purchase_order_line_id, item_name (≤ 60), purchaser_name }`. Dedupe: `pca:<entry id>`; `match:<po line id>:<goods receipt id>` (the receipt that caused it, also for a Manager link).
- No amount, quantity, rate or reason in any title, body or fact (P1a 2.3; plan PUR-2 "no figures in the text").
- No notification for expenses, settlements, adjustments or reviews [DEFAULT, 16 O-4]: the purchaser sees them live in My account.

---

## 12. Audit (same transaction as the change)

The money rows are their own audit [technical]: append-only, protected by triggers, each with who (`recorded_by` / `settled_by` / `reviewed_by`), role (stamped from `app_user`), session id, time (stamped), and the reason / note; nothing is ever updated, so there is no before / after to keep. A settlement stores `balance_before` / `balance_after`; a review stores the figures seen. The POS side of a drawer advance is audited by POS (`pos_money_audit` SHIFT / CASH_OUT, unchanged). The PUR-1 purchase audit rows (SUBMIT, CANCEL) are unchanged. Reading an account is not audited [DEFAULT].

---

## 13. Frontend

### 13.1 Phone (Purchaser shell)

- Bottom tab bar gains **Account** (`/buy/account`), shown with `purchaser.account.own`: tabs "Orders" | "Purchases" | "Account".
- **My account** (`/buy/account`): one request (8.4). Top: the balance, large, in words: "You hold Rs 16,500.00" (> 0), "Restaurant owes you Rs 300.00" (< 0), "Settled" (0). Below: entries newest first, each with a kind label (Advance, Purchase PUR-000123 / PO-000045, Purchase cancelled, Expense, Returned at settlement SET-000004, Paid to you, Adjustment), signed amount (green +, red −), date, reason, running balance; paged ("Load more"). Live `PURCHASER_ACCOUNT` → re-read. Network failure: keep the list with the PUR-1 banner.
- **Add expense** (`/buy/account/expense`, `purchaser.expense.record`): amount (`inputmode="decimal"`), reason (required, "Fare, labour …"), date (today; picker today − 2 … today); Save. One `Idempotency-Key` per form kept until success; the form survives the idle logout in `sessionStorage` (`itp.pur2.expense`, the PUR-1 13.4 pattern). After success: toast "Expense saved", back to My account.
- English with the owner's terms (PUR-1 O-2).

### 13.2 ERP

- **Purchaser accounts** (`/purchaser-accounts`, nav under Purchasing, `purchaser.account.view_all`): rows name, active, balance (signed, coloured), last entry, last settlement; buttons **Give advance** (`advance.give`), **Settle** (`account.settle`; disabled at 0). Live `PURCHASER_ACCOUNT`.
- **Account detail** (`/purchaser-accounts/:userId`): balance, entries with filters (kind, dates), settlements; buttons Give advance, Settle, **Adjust**.
- **Give advance** dialog: amount; **From**: "My hand" / "My POS drawer" — the drawer option only when the giver holds `purchaser.advance.drawer` (and `pos.cash.inout`), showing his open shift from `GET /api/pos/shifts/current` ("Counter 1 · drawer Rs 34,200.00"), disabled with "Open your shift first" when he has none; note; confirm "Give Rs 20,000.00 to Aslam from Counter 1 drawer?". Errors mapped (`CASH_OUT_EXCEEDS_DRAWER` → "Only Rs … in your drawer").
- **Settle** dialog: shows the balance and the direction ("Aslam returns" / "Pay Aslam"); amount defaults to the full balance, at most it; note; shows "Balance after". Sends `expected_balance`; `BALANCE_CHANGED` → reload and show the new figure.
- **Adjust** dialog: direction ("Purchaser owes more (+)" / "Restaurant owes purchaser (−)"), amount, reason (required).
- **Matching** (`/purchaser-matching`, `purchaser.match.view`): tile "Needs review (n)"; filters status, dates, purchaser, PO; rows PO, item (+ Urdu name), pack, ordered / purchaser / store / difference (amber when ≠ 0), amounts when present, status chip, last review. Row → drawer (8.10): the purchases and receipts of the line side by side, the reviews; actions (`match.review`): **Accept** (note) and **Adjust** (purchaser picker preselected when one, direction, amount, reason). Live: `PURCHASER_MATCH` and `PURCHASER_PURCHASE` → re-read the affected rows / page.
- Roles & permissions: the new codes in groups "Purchaser", "Purchaser accounts", "Purchaser purchases".

### 13.3 Receive goods dialog (R-106; Inventory frontend, `ReceiveGoodsDialog.tsx`)

- Entries still start **unticked** (PUR-1 MINOR-8). When the Store Keeper ticks an entry, every PO line of its packs whose quantity and rate inputs **he has not typed in** is filled with the ticked total: quantity = Σ ticked quantities; rate = the single rate when all ticked parts have one rate, else `round(Σ amount / Σ quantity, 2)` with the parts shown ("10 @ 450 + 2 @ 470"). Unticking removes its share from untouched lines. A line he typed in is never overwritten. "Purchaser: qty @ rate" and the live difference stay as in PUR-1.
- Everything else (validation, supplier, location, retry key, the receipt API) unchanged.

### 13.4 POS screen: Purchaser advance (PKQ-83)

- **My shift** (`frontend/src/features/pos/pay/MyShiftPage.tsx`): a **Purchaser advance** button beside Cash out, shown with `purchaser.advance.drawer` and an OPEN shift of the user (the same condition as Cash out).
- Dialog (`frontend/src/features/pos/pay/PurchaserAdvanceDialog.tsx`, **POS-owned**, rev 3): it calls the public Purchaser API (8.6a, 8.6) through the shared API client with its own minimal request / answer types (the `GIVER` answer); it imports nothing from `features/purchaser/` (MODULE-BOUNDARIES B-1). purchaser (picker from 8.6a), amount (`inputmode="decimal"`, at most the expected cash shown: "In drawer Rs 34,200.00"), note (optional); confirm "Give Rs 20,000.00 to Aslam from your drawer?"; sends 8.6 with `source: 'POS_DRAWER'`; one `Idempotency-Key` per dialog kept until success or close.
- After success: toast "Advance given to Aslam", the shift re-read (the CASH_OUT shows in the entries with the reason naming the purchaser; the POS_SHIFT live event as for Cash out). Errors: `CASH_OUT_EXCEEDS_DRAWER` → "Only Rs … in your drawer"; `NO_OPEN_SHIFT` / `SHIFT_NOT_OPEN` → "Your shift is not open" and the shift re-read; `PURCHASER_NOT_ACTIVE` / `PURCHASER_NOT_FOUND` → reload the picker. No balance shown.

---

## 14. Acceptance tests and speed

### 14.1 Database (`purchaser-pur2-db-postgres.test.ts`)

1. Migration: fresh, re-run, upgrade with PUR-1 data (6 purchase states) → exactly the backfill rows; Down refusals; Down after a clean Up restores the four lists and `data_change_user_scope` exactly; with POS-5's migration before and after.
2. Refusals: UPDATE / DELETE / TRUNCATE of entries, settlements, reviews, requests; account update other than a `live_version` bump; ADVANCE with `recorded_by = purchaser_id`; ADVANCE / RETURNED / ADJUSTMENT by a PURCHASER-role user; ADVANCE to an inactive or non-PURCHASER user; HAND advance by a CASHIER / STORE_KEEPER; POS_DRAWER advance by a STORE_KEEPER; POS_DRAWER advance without a matching CASH_OUT (other amount, other cashier, a CASH_OUT whose `request_key` is not `pur-adv-<this entry id>`); EXPENSE by someone else or dated today − 3; PURCHASE for a credit or draft purchase, with another amount, twice; settlement with a stale `balance_before`, both directions, more than the balance, without its entry at commit; a submitted cash purchase committed without its PURCHASE entry; a cash purchase cancelled after submit without PURCHASE_CANCELLED; ADJUSTED review without / with another's entry; `data_change` rows of the new types with an extra key, a nested value, a wrong scope.
3. Two pool clients: two settlements on one account at once → the second waits for the first and then fails its `balance_before` check; an advance and a purchase submit on one account at once → both commit, balance = sum.
4. PUR-1's test 14.1 item 2 (role lists) still passes with the new role columns.

### 14.2 Backend (integration, per-run schema)

The plan's seven, then the rest:

1. **(plan 1)** A Manager records an advance of 20 000 → the purchaser's open stream gets `PURCHASER_ACCOUNT` within 1 s and `GET /account` shows balance `20000.00`; the purchaser's own `POST …/advances` (even with the code granted by an Owner) → `403 PURCHASER_ROLE_FORBIDDEN`; a Manager on his own id → 404 (not a purchaser) / `OWN_ACCOUNT_FORBIDDEN` when a test user holds both; `purchaser.advance_given` is delivered to that purchaser only, with no figure in title, body or facts.
2. **(plan 2)** A cash purchase of 3 500 → balance 16 500; cancelling it (own, and by a Manager) → 20 000; a credit purchase → unchanged; a draft → unchanged; a RECEIVED purchase → unchanged.
3. **(plan 3)** Balance 4 200, settle 4 200 → 0 with `SET-…`, settler and time; balance −300, settle 300 → 0 (PAID_TO_PURCHASER); settle 1 000 of 4 200 → 3 200 carried forward; stale `expected_balance` → `409 BALANCE_CHANGED`; 0 → `409 NOTHING_TO_SETTLE`; more → `400 SETTLEMENT_TOO_LARGE`; no entry is ever updated (row counts / xmin unchanged).
4. **(plan 4)** Purchaser entries on a PO; the Store Keeper receives 9 of 10 with the entry ticked → the line shows `difference_quantity -1`, `NEEDS_REVIEW`; `purchaser.match_difference` reaches `match.review` holders (no figures); the account is unchanged; a review ACCEPTED → REVIEWED, account unchanged; a later receipt of 1 more → back to MATCHED; a review ADJUSTED with +450 and a reason → an ADJUSTMENT entry on that purchaser, balance changed by exactly +450; stale `state` → `409 MATCH_CHANGED`.
5. **(plan 5)** A receipt with and without purchaser entries writes the stock movement and the purchase record exactly as before (S-05 / S-06 tests unchanged); no PUR-2 path writes either (row counts).
6. **(plan 6)** A caller without `purchase.view` gets matching rows and detail without any `*_amount`, `rate` or `amount` key — except `reviews[].adjustment.amount`, which is present when he holds `purchaser.account.view_all` (he sees that entry in the account anyway) and absent when he holds neither.
7. **(plan 7)** Speed: 14.4.
8. **Drawer advance**: a Manager with an open shift (drawer 34 200) gives 20 000 from POS_DRAWER → one CASH_OUT `-20000.00` with the reason naming the purchaser in his shift, `pos_money_audit` CASH_OUT, the ADVANCE linked; the shift's expected cash drops by 20 000 and the close works as POS-3; no open shift → `409 NO_OPEN_SHIFT` and **nothing** written on either side; 40 000 → `409 CASH_OUT_EXCEEDS_DRAWER` and nothing written; without `pos.cash.inout` → `403` and nothing written; the existing POS cash-in / out route and its tests unchanged. **Cashier (PKQ-83)**: with his open shift gives 5 000 from POS_DRAWER → CASH_OUT in **his** shift, ADVANCE linked, answer without `balance`; the answer is `view: 'GIVER'` and a recursive scan of the whole JSON finds **no key containing `balance`** (no `balance`, no `entry.balance_after`) and no `settlement`; the same for his replay; HAND → `403 FORBIDDEN`; HAND with `purchaser.advance.give` granted by an Owner → `403 ADVANCE_ROLE_FORBIDDEN`; without `purchaser.advance.drawer` (blocked) → 403; `GET /accounts` → 403; 8.6a lists active purchasers without balances. A Manager without an open shift gives a HAND advance; with an open shift a POS_DRAWER one (answer `view: 'FULL'`). **Race with shift close** (two pool clients): an advance from the drawer and the close of that shift at once → either the advance commits first (the close then sees it in the expected cash, or answers `409 SHIFT_CHANGED` for the old figure) or the close commits first and the advance answers `409 SHIFT_NOT_OPEN` with **nothing** written on either side (no CASH_OUT, no ADVANCE, no retry identity).
9. **Expense**: saved with reason and date; −3 days → `400 EXPENSE_DATE_INVALID`; without reason → `400`; with the code blocked for that user → 403.
10. **Retry**: every money POST with the same key and body → one record, `200` replay; another body → `409`; a replayed drawer advance writes no second CASH_OUT. **Concurrent** (two pool clients, the same key and body at once): drawer advance → exactly **one** CASH_OUT, one ADVANCE, one `purchaser_money_request`, the other answer is the replay; the same for hand advance, expense, settlement, adjustment and review (one record each).
11. **Backfill**: a database with PUR-1 purchases upgraded → balances equal −Σ submitted cash totals + Σ cancelled cash totals; credit purchases absent.
12. **Live / visibility**: another purchaser never receives a `PURCHASER_ACCOUNT` row that is not his; a STATION / KITCHEN login never receives either type; rows carry exactly the allowed keys.
13. **Permissions matrix**: every route without its code → 403; detail of another branch's purchaser → 404.

### 14.3 Frontend

My account renders signed amounts, the balance wording for > 0 / < 0 / 0, applies `PURCHASER_ACCOUNT` by re-reading; Add expense: date range, required reason, one key per form kept on retry, sessionStorage restore; advance dialog hides "My POS drawer" without `pos.cash.inout` and disables it without an open shift; POS My shift shows "Purchaser advance" only with `purchaser.advance.drawer` and an open shift, the dialog sends `source: 'POS_DRAWER'` with one key kept on retry and maps `CASH_OUT_EXCEEDS_DRAWER`; settle dialog sends `expected_balance`, caps at the balance, handles `BALANCE_CHANGED`; adjust requires a reason; matching hides amounts when absent, maps `MATCH_CHANGED`; receive dialog: ticking fills untouched lines (one part, two parts with the average rate), unticking removes, typed lines never overwritten.

### 14.4 Speed (ADR-0021 D-03; QA states the data volume)

| What | Target | Data volume (DEFAULT) |
|---|---|---|
| `GET /account` (balance + page 50) | one request, < 200 ms (95 %) | 3 purchasers, 15 000 entries each |
| `GET /accounts` | one request, < 200 ms | same |
| `GET /matching` page 50 | one request, < 300 ms (changed from 200 ms, Master decision 2026-12-14: measured p95 152 – 256 ms on the shared test VM after 5b-SQL; this volume is about 3× a realistic month; still far inside ADR-0021's 1 s) | 30 days × 30 POs × 30 lines, 20 000 purchases, 200 000 receipt lines |
| Advance (hand / drawer), expense, settlement, review | < 300 ms after the tap | — |
| Live update on an open screen | < 1 s | — |
| Receipt with linked purchases (+ difference check) | ≤ 30 ms more than without | 5 purchases |

---

## 15. Parallel build split

| | Backend (`feat/pur-2-be`) | Frontend (`feat/pur-2-fe`) |
|---|---|---|
| Owns | `backend/migrations/202612190010_purchaser_pur2.sql` (2.2; renumbered above main's highest at merge if needed), `scripts/runtime-grants.sql` (2.3); `src/purchaser/**` (account, settlement, matching, review, events, live rows, PUR-1 submit / cancel / link changes); `src/inventory/contracts/purchaser-reads.ts` (5b); `src/pos/contracts/drawer-cash-out.ts` + the additive `cashOutInShift` in `src/pos/persistence/shift-sql.ts` (5.2, **cross-module, Master-authorized, B-1**); `src/platform/live/visibility.ts`, `outbox/data-change-writer.ts`, `record-locks.ts`; `src/notifications/domain/templates.ts`; `src/identity/domain/permissions.ts`; `server.ts` wiring; tests 14.1, 14.2 | `src/features/purchaser/**` (My account, Add expense, types 8.2, messages), ERP Purchaser accounts and Matching screens, `features/stock/receiving/ReceiveGoodsDialog.tsx` (13.3), `features/pos/pay/MyShiftPage.tsx` (the button and dialog mount only) and the new POS-owned `features/pos/pay/PurchaserAdvanceDialog.tsx` (13.4, **cross-module, Master-authorized, B-1**), `lib/live.ts`, routes and nav; tests 14.3 |
| Must not touch | frontend | backend, migrations |

Checkpoints: (1) Backend lands migration, grants, catalog, the read routes 8.4, 8.5, 8.9, 8.10; (2) the types file equals 8.2 byte for byte; (3) integration on `feat/pur-2`; QA runs 14.1 – 14.4; **two separate reviewers** (money): QA, and Security / Review of the money paths (self-rules, POS contract, retry keys, locks, live payload allowlists, backfill).

---

## 16. Open points (each with the default used here)

### 16.1 Owner (through the Master)

| Id | Point | Default here |
|---|---|---|
| PKQ-15, PKQ-16, PKQ-83 | Answered 2026-12-13 / 14 (0) | — |
| ~~O-1~~ | Answered as PKQ-83 (0): the Cashier records it from his own shift | Permission shape DEFAULT (4.1) |
| O-2 | Settlement cash and corrections of a drawer advance go from / into a POS drawer? | No: hand only; a cashier records a normal POS cash in / out himself |
| O-3 | May the purchaser correct or cancel his own expense? | No; a Manager corrects with an adjustment and a reason |
| O-4 | Tell the purchaser by notification about settlements and adjustments? | No (he sees them live in My account); plan lists only `advance_given` |
| O-5 | R-106 "starts filled" while PUR-1 keeps entries unticked (MINOR-8): the lines fill when he ticks an entry | As here; the owner may pick the blind receipt (0.1) |
| O-6 | Opening balances: PUR-1 cash purchases backfilled with no advance give negative balances | The Manager records the real starting advance / adjustment once before use; trial data needs nothing |
| O-7 | Advance roles are **fixed in the database** whatever the permission matrix says (hand: Owner / Manager; drawer: Owner / Manager / Cashier) — unlike the ADR-0015 model, where an Owner's grant normally decides | As here (2.2 8c, 3); an Owner granting `purchaser.advance.give` to a Cashier or Store Keeper still gets `403 ADVANCE_ROLE_FORBIDDEN` |
| O-8 | Settlement allowed for an **inactive** purchaser (closing a leaver's account) while an advance to him is refused | As here (8.7) |
| O-9 | A review adjustment may go only to a purchaser with a RECEIVED purchase on that PO line (`400 ADJUSTMENT_PURCHASER_INVALID`); any other purchaser through a free-standing adjustment (8.8) | As here (6.5) |

### 16.2 Master / architecture

| Id | Point | Default / recommendation |
|---|---|---|
| B-1 | POS drawer cash-out write contract consumed by Purchaser; FK to and trigger read of `pos_cash_entry`; POS file changes inside PUR-2 (5.2, 5.4, 13.4) | **Accepted by the Master for PUR-2, recorded 2026-12-14**; POS files authorized: `shift-sql.ts` (additive), `pos/contracts/drawer-cash-out.ts` (new), `MyShiftPage.tsx` (button), `PurchaserAdvanceDialog.tsx` (new, POS-owned); coordinate with POS-5 |
| B-2 | Inventory read contract 5b (5.1) | **Accepted, recorded 2026-12-14** |
| B-3 | Live types and events (5.4) | **Accepted, recorded 2026-12-14** |
| M-1 | A PURCHASER-role user is refused advance / settlement / adjustment / review for **any** account, not only his own (stricter reading of the plan's server rule) | As here |
| M-2 | Money rows are their own audit; no separate `purchaser_money_audit` table (12) | As here |
| M-3 | A rate-only difference counts as a difference; a reviewer without `purchase.view` sees the status, not the amount (6.4) | As here |
| M-4 | A receipt that links no purchase does not push a `PURCHASER_MATCH` update or a difference notification; the list is correct on the next read | As here (rare: goods of a purchaser PO received without ticking his entry; the Manager link then notifies) |
| M-5 | Entry limit 99 999 999.99; expense date window = PKQ-79's | As here |
| M-6 | Migration `202612190010` must be above main's highest at merge; whichever of POS-5 / PUR-2 lands second renumbers and re-runs its migration tests | As PUR-1 2.2 |
| M-7 | The SQL in 2.2 was **not run** here (brief); the Backend agent proves it (2.6) before QA | Required |
