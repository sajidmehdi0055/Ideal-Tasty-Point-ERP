# Mahir parity slice 1.8 — Discount popup with manager password

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). No new owner question. Section 13 lists the DEFAULTs the owner sees.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.8 "Discount popup with manager password (PKQ-91)"). **PKQ-91** CONFIRMED (a) "Mahir jaisa popup + manager password + record"; when built it replaces PKQ-10 for discounts. **PKQ-10** CONFIRMED (a Manager / Owner at the counter discounts directly with a reason; nobody approves his own request) with its DEFAULT ("Manager / Owner" = holder of `pos.discount.approve`). **PKQ-71** DEFAULT in force (pos-5 3.23). **PKQ-07** (discount before tax). POS-5 ([pos-5-contract.md](pos-5-contract.md) 3, 4, 5.2, 6.4, 7, 14.2). Identity: ADR-0014 (scrypt passwords, lockout), [identity-1a-contract.md](identity-1a-contract.md). Owner: "code duplectae na krna".
Module: POS (discounts), with one new **Identity** method (step-up check of an approver's password; authorised here, section 4). Screen list: [docs/requirements/mahir-parity/1.8-discount-popup.md](../requirements/mahir-parity/1.8-discount-popup.md).
Money: **yes**. Security-relevant: **yes** (a password typed on another user's screen). Review: **two separate reviewers** (section 12).

**Build order:** branch `feat/mahir-1.8-discount-popup`, on slice 1.7's head `e976a6f`. Slice 1.7 is not yet on main (main is `8328be2`). The backend is built first: section 6 is the contract, so the frontend can build against it in parallel with stubbed `fetch`.

## 1. Scope (allowed files)

Backend (engineer A):
- New migration `backend/migrations/202612310100_pos_counter_discount_approval.sql` (section 5). (Renumbered from 202612280010, then 202612310060, then 202612310090, at merges of main: above main's 202612310090_inventory_recipe_tools (Recipe slice 5.2); 0070 is Recipe slice 5.5 and 0080 is reserved for Recipe slice 5.4.)
- `backend/src/identity/application/auth-service.ts` (`verifyApprover`, section 4), `backend/src/identity/api/register-identity.ts` (expose it), `backend/src/identity/domain/user.ts` (export the credential field schemas if they are not exported already).
- `backend/src/http/session-rate-limit.ts`: add `SlidingWindowLimiter.peek(key)`, a read-only "would `hit` allow?". This is a shared file; the change only adds that method.
- `backend/src/pos/domain/approval-schemas.ts` (`approverSchema`, `withoutApproverPassword`), `backend/src/pos/domain/order-schemas.ts` (`discount.approver`).
- `backend/src/pos/application/approval-service.ts`, `order-service.ts`, `payment-service.ts`, a new `pos/application/approver-port.ts` (the port type).
- `backend/src/pos/persistence/discount-write.ts` (mode `COUNTER`, `approvedBy` on the create discount), the create / pay-and-send / discount repositories (the read-only replay lookup, B-6).
- `backend/src/pos/api/register-pos-approvals.ts`, `register-pos-orders.ts`, `register-pos-payments.ts` (pass the verifier and the request meta); `backend/src/app.ts` (wiring).
- Tests (section 11). Regenerate `docs/reference/ERROR-CODES.md` and `DATABASE.md`.

Frontend (engineer B):
- New `frontend/src/features/pos/approvals/ApproverDialog.tsx` (the popup).
- `approvals/DiscountDialog.tsx` (Cashier: "Manager password se dein" + the existing "Approval request bhejein"; cart mode for Cashiers), `approvals/OrderMoney.tsx` (label "counter").
- `order/PosPage.tsx`, `order/CartPanel.tsx`, `order/send-store.ts`, `pay/PayDialog.tsx`. **Shared** with the Counter thread: one engineer at a time.
- `reports/DayReportPage.tsx` (label, F-8), `types.ts`, `messages.ts` (**shared**: add lines only, in a 1.8 block at the end).
- Tests in `frontend/src/features/pos/__tests__/`.

Excluded: cancellations and refunds (they keep PKQ-10 and their request path; the popup could serve them later through the same port); login, refresh, sessions, approval phones, quick login and the lockout settings (all unchanged); `OrderDetail.tsx`, `OrderHistory.tsx`, `OrderBoard.tsx` (Phase 2 thread; the discount window is reached through `OrderMoney`, which they already host); a PIN system (none exists; not invented); a list of approver names on the Counter (it would show who can approve); new permissions; a new dependency; discount limits per role (POS-33, later).

## 2. Decisions applied

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | **Approver** = an active user of the same branch who holds `pos.discount.approve` at that moment (effective permissions: role + overrides), who is not the cashier himself, not STATION / KITCHEN, and not waiting to change his password. He types **user name + password**. There is no PIN: none exists, and inventing one would be a new security policy | CONFIRMED (PKQ-91 "manager password", PKQ-10); DEFAULT (Master) for "same branch" and "password changed" | PKQ-91, PKQ-10, pos-5 4.1 |
| D-2 | **Sent order** (discount window from the order): a Cashier (holder of `pos.discount.request` only) presses **"Manager password se dein"**. The popup opens, the approver types, and one call gives the discount, recorded as **requested by the cashier, approved by the approver, with no approval request** ("approved at the counter"). Whole order or one item / deal line, Rs or %, reason: exactly POS-5's choices | CONFIRMED (PKQ-91) · DEFAULT (Master) for the flow | PKQ-91, pos-5 5.2 |
| D-3 | **New order (cart)**: the Discount button is now also offered to the Cashier (whole order only, as POS-5's cart discount). His discount stays in the cart marked **"Manager approval needed"**. The popup opens when he presses Send, Send & Print, Pay & Send or Cash & Send, and the approver's password travels **in that one call** (order + discount + payment are written together, or nothing is). Reason: no order exists before Send, so the approval cannot be stored without keeping the password in the browser or issuing a token, and both are refused (section 4). The approver sees the final amount at that moment | DEFAULT (Master) | PKQ-91; S-4, S-5 |
| D-4 | A **Manager / Owner logged in himself** gives the discount directly with a reason, with no popup (PKQ-10, unchanged). If he sends approver details anyway → `400 APPROVER_NOT_NEEDED` | CONFIRMED (PKQ-10) | — |
| D-5 | The **remote approval request** ("Approval request bhejein", notification to the approvers) **stays** as the second button on a sent order, for when no Manager is at the counter. PKQ-91 replaces PKQ-10's rule that "the cashier always asks remotely"; it does not remove the remote path. Removing it is only hiding the button (about an hour) if the owner wants that | DEFAULT (Master) | PKQ-91 vs PKQ-10 |
| D-6 | **Unpaid bill printed** (PKQ-71): a counter approval counts as a direct act. The popup shows "Unpaid bill printed hh:mm for Rs X" before the password, and the call carries `printed_bill_ack: true`. `409 UNPAID_BILL_PRINTED` (a print in between) re-opens the popup with the banner. The day report flags it as today | DEFAULT in force | pos-5 3.23 |
| D-7 | **Paid order** → `409 ORDER_ALREADY_PAID` (refund instead). An order with a rider, a cancelled order, a pending credit or approval request → POS-5's refusals, unchanged | CONFIRMED / DEFAULT in force | PKQ-27, pos-5 3.5, 3.6 |
| D-8 | **Record**: `pos_discount` row (`requested_by` = cashier, `approved_by` = approver, `approval_request_id` empty), the money audit DISCOUNT / APPLY with `approved_at_counter: true`, and identity audit rows for every accepted or refused approver check (S-7). The day report shows "Bilal (counter)" where a request shows "Bilal (AR-12)" | CONFIRMED (PKQ-91 "record", PKQ-11) · DEFAULT (Master) for the labels | — |
| D-9 | Removing a discount is unchanged (the cashier may remove it with a reason; it raises the bill) | DEFAULT in force | pos-5 4.2 |

## 3. Design choice and reuse

There is **one discount engine**. The counter approval is a third mode of POS-5's `giveDiscount` / `applyCreateDiscount` (`DIRECT`, `REQUEST`, now `COUNTER`). It uses the same checks (`checkDiscount`), the same document (`applyDiscount`), the same idempotency, the same live row and the same receipts and report. The only differences are who is named in `approved_by` and the identity check made before the transaction. **Password checking stays in Identity**: POS receives only "approver id + name" or a refusal, through a port (`ApproverVerifier`). The login's hashing (`verifyPassword`, `verifyDummy`), wrong-password counter and lock (`recordWrongPassword`) and audit table are reused, not copied.

Rejected alternatives: (a) Write an approval request and approve it in the same transaction. That fires the approvers' notifications and spends a request number for nothing, and it hides that the approval came from a password. (b) A server-side "approval grant" for the cart, returned to the browser and used at Send. That is a bearer token with a lifetime, which would need a new threshold. (c) Keep the password in the cart until Send. A password kept in browser memory is refused (S-4).

## 4. Security design (step-up check on a shared Counter)

| # | Rule |
|---|---|
| S-1 | **No session, no token.** `AuthService.verifyApprover(check, meta)` answers only `{ id, display_name }`. It never opens a session, sets a cookie, returns a token or sets `last_login_at`. The approval is valid for this one call only |
| S-2 | **Same password check as login**: `verifyPassword` (scrypt, ADR-0014, constant-time compare). Unknown or inactive user → `verifyDummy` (the same scrypt work). A wrong password counts in the **same** counter as login (`recordWrongPassword`, `AUTH_LOCKOUT_THRESHOLD` / `AUTH_LOCKOUT_MINUTES`, `source: 'counter-approval'`, `revokeSessionsOnLock: false` as at login). After the threshold the approver's account is locked for login too. Nothing is weakened |
| S-3 | **No user enumeration**: unknown user, inactive, wrong password, no `pos.discount.approve`, other branch, STATION / KITCHEN, self, must change password → one answer, **`403 APPROVER_NOT_ACCEPTED`** ("User name ya password ghalat hai, ya is user ko discount manzoor karne ki ijazat nahi"). Each of these costs one scrypt run. Only a **locked** account answers **`423 APPROVER_LOCKED`** (`locked_until`), without checking the password, exactly as login answers `ACCOUNT_LOCKED` (the same exposure that exists today). No answer is `401`: the browser's refresh logic reacts to `401 UNAUTHENTICATED` and must not sign the cashier out |
| S-4 | **The password is never stored, logged or echoed.** It is not in `pos_action_request`, `pos_order_request` or `pos_payment_request` (the request hash is computed over the body **without** `approver.password`, `withoutApproverPassword`). It is not in any audit, outbox or live row, any error body (`VALIDATION_ERROR` lists path + message only, `app.ts`), or the Fastify log (bodies are not logged; keep it so). In the browser it is not in `sessionStorage` (`savePendingSend` strips `approver.password` at the storage boundary) and not in toasts. It lives only inside `ApproverDialog`'s input, which is cleared after **every** attempt (success or failure) and on close. No `<form>` element, `autoComplete="off"` on both fields, and a field name that is not "password", so the shared Counter's browser does not offer to save a manager's password |
| S-5 | **Throttle per cashier** (in addition to the per-account lock): failed approver checks are counted per calling **user** in a `SlidingWindowLimiter` with the **existing** settings (`AUTH_LOCKOUT_THRESHOLD` failures per `AUTH_LOCKOUT_MINUTES`). When the window is full → **`429 APPROVER_TOO_MANY_TRIES`** before any password work. This limits guessing across several managers and CPU misuse. It counts failures only (`peek` before, `hit` on failure), so a busy counter with correct passwords is never paused. It is in-process (a second API process keeps its own window); the database lock of S-2 is the main control |
| S-6 | **Who may call**: the caller's own session, which must hold `pos.discount.request` and not `pos.discount.approve` (D-4). STATION screens cannot reach the routes (`STATION_ALLOWED_ROUTES` unchanged). The database still refuses a STATION / KITCHEN approver (`pos_check_money_actor`) and a self-approval (`approved_by <> requested_by`). Permissions stay checked in the API only (POS-5 3 rule) |
| S-7 | **Audit**: a refusal → `identity_audit` `LOGIN_FAILED` (existing type). Actor = the cashier, target = the user named (null if unknown), `username_attempted` only when well-formed. Details: `{ reason: UNKNOWN_USER \| INACTIVE \| WRONG_PASSWORD \| ACCOUNT_LOCKED \| NOT_APPROVER \| OTHER_BRANCH \| SELF \| PASSWORD_CHANGE_REQUIRED \| TOO_MANY_TRIES, source: 'counter-approval', purpose: 'DISCOUNT', order_id }`. `TOO_MANY_TRIES` is written once per window with `OncePerWindow`. A lock adds `ACCOUNT_LOCKED`. An acceptance → the new type **`APPROVER_VERIFIED`** (same actor / target; `{ purpose, order_id, caller_session_id }`), written in the transaction that re-checks the locked approver row (still active, same password hash, not locked) and resets his failed counter as a successful login does |
| S-8 | **Quick login (test copy)** never bypasses this: `verifyApprover` always checks the password and does not read `QuickTestSessions`. On the laptop test copy the approving user therefore needs a real, changed password (S-3 refuses "must change password"). The Master tells the owner when he tests |
| S-9 | **Accepted, not solved**: the password crosses the LAN exactly as the login does (ADR-0022, HTTP on the LAN); a manager typing on the cashier's screen can be watched (masked field only); a few milliseconds pass between the approver check and the discount transaction (a user deactivated in that gap still approves that one discount) |

Policy view: this is the owner's PKQ-91 ("manager password") built on the existing login rules, with no change to login, sessions, hashing or lock settings. The new elements are S-5 (reusing existing settings) and S-7's new audit type. **If the Security reviewer judges the step-up itself an architecture / security-policy change, it needs the owner's explicit approval** (AGENTS.md); in that case the Master also records a short ADR. My view: PKQ-91 covers it.

## 5. Database

One migration, `202612310100_pos_counter_discount_approval.sql`. It is additive: no row is written or rewritten, and no new table or grant is added (`runtime-grants.sql` unchanged). `DROP CONSTRAINT` here only replaces a CHECK with a wider one in the same statement. It deletes no data.

```sql
-- Up Migration
-- Mahir parity slice 1.8, discount popup with a manager password (docs/engineering/mahir-1.8-discount-popup-contract.md 5;
-- PKQ-91 CONFIRMED). Additive only; no row is written or rewritten.
-- 1. pos_discount may name its approver without an approval request: an Owner / Manager (holder of
--    pos.discount.approve) typed his user name and password on the cashier's screen ("approved at the counter").
--    A discount of a request still names its approver; nobody approves his own discount.
-- 2. identity_audit takes APPROVER_VERIFIED: an approver's password accepted on another user's screen.
ALTER TABLE pos_discount
  DROP CONSTRAINT pos_discount_approval,
  ADD CONSTRAINT pos_discount_approval CHECK ((approval_request_id IS NULL OR approved_by IS NOT NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by));
COMMENT ON CONSTRAINT pos_discount_approval ON pos_discount IS
  'Both empty: given directly by a holder of pos.discount.approve (PKQ-10). Both set: carried out by that approval request. approved_by set, request empty: approved at the counter with the approver''s password (slice 1.8, PKQ-91). Never self-approved.';

-- pg_temp.mahir18_set_values: copy pg_temp.mahir16_set_values of 202612270010_pos_order_drafts.sql unchanged (renamed).
SELECT pg_temp.mahir18_set_values('identity_audit', 'identity_audit_event_type_check', 'event_type', ARRAY['APPROVER_VERIFIED'], ARRAY[]::text[]);

-- Down Migration
-- Refuses (and changes nothing) once slice 1.8 data exists: a discount approved at the counter or an
-- APPROVER_VERIFIED row (the record of who approved; never deleted). Otherwise it restores both CHECKs.
LOCK TABLE pos_discount, identity_audit IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_discount WHERE approved_by IS NOT NULL AND approval_request_id IS NULL)
     OR EXISTS (SELECT 1 FROM identity_audit WHERE event_type = 'APPROVER_VERIFIED') THEN
    RAISE EXCEPTION 'Rollback of slice 1.8 refused: discounts approved at the counter or APPROVER_VERIFIED audit rows exist';
  END IF;
END $$;
-- pg_temp.mahir18_set_values: the same copy as in Up.
SELECT pg_temp.mahir18_set_values('identity_audit', 'identity_audit_event_type_check', 'event_type', ARRAY[]::text[], ARRAY['APPROVER_VERIFIED']);
ALTER TABLE pos_discount
  DROP CONSTRAINT pos_discount_approval,
  ADD CONSTRAINT pos_discount_approval CHECK ((approved_by IS NULL) = (approval_request_id IS NULL)
    AND (approved_by IS NULL OR approved_by <> requested_by));
```

Checked against POS-5's functions: `pos_guard_discount` → `pos_check_approval_link` with no request returns after "no request waits" and runs `pos_check_money_actor(approved_by)`, so it works unchanged. `pos_approval_request_state` counts only discounts that name a request. Report `R3_discounts` already selects `approved_by` and `approval_request_id`. Locks: each `ALTER` takes `pos_discount` / `identity_audit` briefly and re-validates small tables.

Proof (backend engineer, on a disposable database only, never `erp_local`): a fresh run of all migrations; a re-run is a no-op; an upgrade from `202612270010` with POS-5 discounts present (direct and request-approved rows stay valid); a counter row (`approved_by` set, request empty) is accepted, while a self-approved row and a request without an approver are refused; down without 1.8 rows restores both CHECKs; down with one counter row or one `APPROVER_VERIFIED` row refuses and changes nothing; `runtime-grants.sql` applies.

## 6. API

Common: POS-5 6.1 rules. A new optional object, used only by a Cashier:

```ts
type ApproverInput = { username: string; password?: string };   // password 1 … PASSWORD_MAX_LENGTH; username = login's username field
```

| Route | Change |
|---|---|
| `POST /api/pos/orders/:id/discounts` (`Idempotency-Key`) | `DiscountInput` gains `approver?: ApproverInput`. With it: mode **COUNTER** → `201 { discount, order }` as a direct discount (`discount.approved_by_name` = approver, `approval_request_number` null). Without it: as today (DIRECT / 202 REQUEST) |
| `POST /api/pos/orders` and `POST /api/pos/orders/pay-and-send` (`Idempotency-Key`) | `CreateOrderBody.discount` gains `approver?: ApproverInput`. With it, the caller needs `pos.discount.request` (instead of today's `pos.discount.approve`) and the order discount is written by `applyCreateDiscount` with `approvedBy`. Answers are as today |

Order of steps (every route above, when `approver` is present):
1. session → STATION guard (unchanged) → permission: `pos.discount.request`; holder of `pos.discount.approve` → `400 APPROVER_NOT_NEEDED`;
2. body (`400 VALIDATION_ERROR`); key; hash = `requestHash(route, withoutApproverPassword(body))`;
3. **replay lookup, read-only**: the same key and hash → the stored answer (`Idempotent-Replay: true`), with **no password needed**; another hash → `409 IDEMPOTENCY_CONFLICT`;
4. no `password` → `409 APPROVER_PASSWORD_REQUIRED` (nothing written; the browser re-opens the popup and retries with the same key);
5. `verifyApprover` (S-1 … S-7) → `429` / `423` / `403` (nothing written in POS);
6. the existing unit of work with `approvedBy` = approver id. Every POS-5 refusal stays as today (`DISCOUNT_CHANGED`, `UNPAID_BILL_PRINTED` without `printed_bill_ack`, `ORDER_ALREADY_PAID`, `APPROVAL_PENDING`, …). After a refusal at this step the approver retypes.

New errors (ERROR-CODES.md): `400 APPROVER_NOT_NEEDED`; `403 APPROVER_NOT_ACCEPTED`; `423 APPROVER_LOCKED` (`locked_until`); `429 APPROVER_TOO_MANY_TRIES`; `409 APPROVER_PASSWORD_REQUIRED`. No answer carries the typed user name or password.

`GET /api/pos/start` is unchanged. `can.discount = 'REQUEST'` now also means "may use the popup".

## 7. Identity port

```ts
// pos/application/approver-port.ts
export type ApproverVerifier = (check: {
  caller: AuthContext; username: string; password: string; permission: 'pos.discount.approve';
  purpose: 'DISCOUNT'; orderId: string | null;
}, meta: RequestMeta) => Promise<{ id: string; display_name: string }>;
```

Implemented by `AuthService.verifyApprover` and exposed on `RegisteredIdentity`. `app.ts` passes it to the three POS route registrations. Apps without identity (tests with an injected provider) pass a test double; if it is missing, the approver path answers `503 APPROVER_CHECK_UNAVAILABLE` and never succeeds silently.

## 8. Backend places touched

| # | Where | 1.8 |
|---|---|---|
| B-1 | `identity/application/auth-service.ts` | `verifyApprover` per S-1 … S-8; `FailedAttempt.source` += `'counter-approval'`; the limiter (S-5) is built from the config in the constructor |
| B-2 | `http/session-rate-limit.ts` | `peek(key): boolean` (no record) |
| B-3 | `pos/domain/approval-schemas.ts`, `order-schemas.ts` | `approverSchema` (`.strict()`), `withoutApproverPassword(raw)` (deep copy without `approver.password` / `discount.approver.password`) |
| B-4 | `pos/application/approval-service.ts` | `discount()`: COUNTER mode by steps 1–5, then `giveDiscount(…, 'COUNTER', approver)` |
| B-5 | `order-service.ts` `createOrder`, `payment-service.ts` `payAndSend` | permission per section 6, steps 2–5, hash without the password |
| B-6 | repositories | a read-only `findReplay(key, hash)` per route (the same table and key the unit of work claims) |
| B-7 | `pos/persistence/discount-write.ts` | `giveDiscount` mode `COUNTER` = the DIRECT branch with `approvedBy`; `applyCreateDiscount(…, approvedBy)`; audit `after` += `approved_at_counter: true` |
| B-8 | `pos/api/register-pos-*.ts`, `app.ts` | pass the verifier and `requestMeta(request)` |

## 9. Frontend

| # | Where | 1.8 |
|---|---|---|
| F-1 | `approvals/ApproverDialog.tsx` (new) | Props: `summary` (discount, amount, new total, reason, unpaid-bill banner) and `onSubmit(credentials) → Promise<void>`. Fields "Manager / Owner user name" and "Password" (S-4 rules), button **"Manzoor karein"**, Esc / "Wapas". Errors stay in the popup and the password is cleared: 403 → the generic text; 423 → "Account band hai hh:mm tak"; 429 → "Bohat ghalat koshishen — thori der baad"; any other error → closes and hands it to the caller as today |
| F-2 | `approvals/DiscountDialog.tsx` | Order mode, `REQUEST`: primary **"Manager password se dein"** (opens F-1; the submit calls `giveDiscount` with `approver` and `printed_bill_ack` when the order has a print), secondary **"Approval request bhejein"** (today's 202). Cart mode is now also offered for `REQUEST`; `CartDiscount` gains `approval: 'SELF' \| 'COUNTER'` |
| F-3 | `order/CartPanel.tsx` | The Discount button for `DIRECT` or `REQUEST`. The discount row shows a badge "Manager approval needed" when `COUNTER` |
| F-4 | `order/PosPage.tsx` | `send()` / Send & Print / `payAndSend()`: with a `COUNTER` cart discount, the network call is made from F-1's submit with `discount.approver`. The retry banner after `409 APPROVER_PASSWORD_REQUIRED` re-opens F-1 with the same key. A held draft still drops the discount (1.6 D-7) |
| F-5 | `pay/PayDialog.tsx` | Optional prop `counterApproval?: summary`. `pay()` opens F-1 and pays from its submit (Pay & Send, Cash & Send). Everything else is unchanged |
| F-6 | `order/send-store.ts` | `savePendingSend` strips `approver.password` / `discount.approver.password` (S-4) |
| F-7 | `approvals/OrderMoney.tsx` | "Ali, approved by Bilal (counter)" when there is an approver and no request number |
| F-8 | `reports/DayReportPage.tsx` | The discounts row shows "Bilal (counter)" instead of "Bilal (AR-)" |
| F-9 | `types.ts`, `messages.ts` | `ApproverInput`, the new codes, the texts above (Roman Urdu) |

Owner sees (screenshots 1366×768, light and dark) before the frontend merge: a Cashier's cart with "Manager approval needed", the popup at Pay & Send, the popup on a sent order with the unpaid-bill banner, and the day report row.

## 10. Must / Must not / Done when

Must: sections 2, 4, 6 and 9; one discount engine; password checking only in Identity.
Must not: store, log, echo or persist a password anywhere (S-4); return a token or open a session for the approver; answer `401` for an approver refusal; change login, refresh, lockout settings, sessions or quick login; add a permission or a PIN; touch cancellations or refunds; edit `OrderDetail.tsx` / `OrderHistory.tsx`; add a dependency.
Done when: backend typecheck, lint and **all** tests pass, including the migration proof of section 5 on a disposable database; frontend typecheck, lint, all unit tests and build pass on Node 24; the new tests of section 11 pass; screenshots (Master); two independent reviewers PASS on the exact commit.

## 11. Test list

Server (integration, per-run schema): a cashier with approver → 201, row `requested_by` = cashier, `approved_by` = approver, no request, audit `approved_at_counter`, `APPROVER_VERIFIED` row, approver's failed counter reset. Line and order targets, AMOUNT and PERCENT. Wrong password, unknown user, inactive, no approve code, other branch, STATION, KITCHEN, self, must-change → all `403 APPROVER_NOT_ACCEPTED` with the same body; scrypt run in each (timing spy on `verifyPassword` / `verifyDummy`). Wrong passwords up to the threshold → the account is locked for **login** too, and the next try answers `423` without a password check. A cashier failing across two approvers → `429` at the threshold, with no scrypt call; a success does not count. A Manager with `approver` → 400. A cashier without `approver` → still 202 (remote request). Replay with the same key and no password → the stored answer; a new key without password → 409 `APPROVER_PASSWORD_REQUIRED`, nothing written. After an unpaid-bill print, without ack → 409, with ack → 201 and flagged in `R3_discounts`. Paid order → `ORDER_ALREADY_PAID`. Create and Pay & Send with a counter discount → one transaction (an approver refusal writes no order). The password string appears in no row of `pos_action_request`, `pos_order_request`, `pos_payment_request`, `pos_money_audit`, `identity_audit`, `outbox_event`, `data_change`, nor in any error body or captured log line. Quick login on → still needs the password. Unit: `withoutApproverPassword`, `peek`.
Frontend: the popup clears the password after a failure, a success and a close; no `<form>`, `autocomplete="off"`; `sessionStorage` never holds the password (pending send and pay); the Cashier's cart Discount → badge → popup at Send / Pay & Send / Cash & Send; refusals keep the popup open with the right text; `APPROVER_PASSWORD_REQUIRED` on retry re-opens it with the same key; a Manager sees no popup; "Approval request bhejein" still works; the report and OrderMoney labels.

## 12. Money and review gate

**Money and security**: discounts, approvals and a password on a shared device. Two separate reviewers (QA; Security / Review). The Security reviewer checks S-1 … S-9 in particular: the uniform 403 and the scrypt work on every refusal path; the shared lock; the per-cashier throttle; no password at rest (database, logs, storage, errors); no token or session; the quick-login bypass test; and the S-9 limits stated to the owner.

## 13. Open questions

**None new** (PKQ-110 not used). DEFAULTs the owner sees in this design: D-3 (on a new order the popup comes at Send / Pay, not when the discount is typed); D-5 (the remote request is kept); D-1 (same branch; a user who must change his password cannot approve); S-5 (a cashier is paused after the login lock's number of wrong tries in its minutes). Cancellations keep PKQ-10 (request or direct); if the owner wants the same popup for cancel, it is a later slice reusing the port.

## 14. Risks

- **Security-policy reading** (4): if the reviewer calls it a policy change, it waits for the owner.
- **A cashier can lock a manager out** by typing wrong passwords. This is the same exposure as the login screen today, and S-5 and S-7 make it visible.
- **Shared files**: `PosPage.tsx`, `CartPanel.tsx`, `PayDialog.tsx`, `send-store.ts` (Counter thread, one engineer at a time; slice 1.9 edits `PayDialog.tsx` too); `messages.ts` (append only); `session-rate-limit.ts` (one added method).
- **Migration number**: renumber above main at merge; the `mahir18_set_values` helper keeps other threads' audit types.
- **Mahir fields not verified in the repo** (screen list evidence gap).
- **In-process throttle**: a second API process has its own window; the database lock remains.
