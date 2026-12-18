# Mahir parity slice 1.7 — Place Order, Place & Print, Quick Order

Status: **Design (Architect), for the owner's look before code** (parity rule: "a design the owner sees before code"). One new owner question, **PKQ-109** (Quick Order), asked now and built to its Recommended option 1 while it waits (PKQ-103); section 11 says what changes with options 2 and 3.
Authority: owner decision 2026-12-17 (Mahir A-to-Z parity, ERP-ROADMAP section 4a, Phase 1 slice 1.7 "Place Order, Place & Print, Quick Order"); **PKQ-05 / R-43** CONFIRMED (one Pay & Send button; send first and pay later also allowed) with its DEFAULT (takeaway pays first; "Send without payment" allowed); **PKQ-49** CONFIRMED (keyboard shortcuts for the whole order and payment; "the shortcut map in POS-7"); **R-27** DEFAULT (no kitchen printers; the counter prints a department slip only when a screen fails); **PKQ-71** DEFAULT in force (every unpaid-bill print is recorded, pos-5-contract 6.15, M-3); slice 1.3 D-6 (Market Delivery only through "Send (udhaar)"); owner "code duplectae na krna".
Module: POS (Counter cart and send, Pay dialog). No backend production code, no database change.
Screen list: [docs/requirements/mahir-parity/1.7-place-order.md](../requirements/mahir-parity/1.7-place-order.md).
Money: **yes** (section 10): two separate reviewers.

**Build order:** starts from main `8328be2` (slices 1.1 to 1.6, KDS 2.1). Frontend carries the feature; the backend engineer only adds one regression test file (section 9) and can work in parallel.

## 1. Scope (allowed files)

Backend (engineer A, tests only):
- New `backend/tests/integration/mahir-1.7-place-order-postgres.test.ts` (section 9, "Server"). No file under `backend/src/`, no migration, no `runtime-grants.sql` change.

Frontend (engineer B):
- `frontend/src/features/pos/order/send-store.ts` (optional `printAfter` on the CREATE pending send, F-1).
- `frontend/src/features/pos/order/PosPage.tsx` (Send & Print and Cash & Send wiring, shortcuts, F-2 to F-4).
- `frontend/src/features/pos/order/CartPanel.tsx` (two new buttons, F-5).
- `frontend/src/features/pos/pay/PayDialog.tsx` (optional `quick` prop, F-6), `frontend/src/features/pos/pay/pay-plan.ts` (`exactCashPlan`, F-7).
- `frontend/src/features/pos/messages.ts` (texts of 7.5; **shared file**, also edited by other POS threads: add lines only, at the end of the 1.7 block).
- Tests in `frontend/src/features/pos/__tests__/`.

Excluded: every backend route, schema, SQL, guard and permission; the payment rules on the server (tender check, shift, credit, approvals); `OrderDetail.tsx`, `OrderHistory.tsx`, `OrderBoard.tsx` (Phase 2 order-list thread: not refactored, the unpaid-bill print is called directly, see 3); `KitchenSlip.tsx`, `Receipts.tsx`, `print.tsx` (used unchanged); the Market Delivery flow; the Add-items flow; the day close, shifts, reports; automatic kitchen-slip printing; printer settings (Phase 11); a new permission; a new dependency.

## 2. Decisions applied (source → what is built)

| # | Rule | Status | Source |
|---|---|---|---|
| D-1 | **Place Order = today's Send** ("Send without payment" on Takeaway / Car Service, "Send to kitchen" on Dine-in / Delivery, Ctrl+Enter). Unchanged, including the token slip it prints today when the order has a token and the device prints automatically (`pos.print_receipt`) | CONFIRMED (R-43) + existing POS-3 10.3 | PKQ-05 |
| D-2 | **Place & Print = "Send & Print"**: the same send (same body, key, retry, refusals), then the new order's **unpaid bill** is printed through the existing recorded route `POST /api/pos/orders/:id/unpaid-bill/print` (one `pos_unpaid_print` row, audit ORDER / PRINT_UNPAID). It prints even when the device's automatic printing is off (the cashier asked for it) | DEFAULT (Master) | brief; pos-5 6.15 |
| D-3 | What prints, per order type: Takeaway, Car Service, Dine-in with or without a table, Delivery → the **unpaid bill only** (it carries TABLE or TOKEN, reference, waiter / covers, bill remark and "UNPAID BILL — NOT A RECEIPT"), so no token slip in addition; **no kitchen slip** (department screens show the order, R-27; the slip stays the manual fallback in Order detail / history). Delivery: the rider hand-over still prints its own copy as today | DEFAULT (Master) | R-27, POS-3 10.3, POS-4 13.2 |
| D-4 | A printed unpaid bill brings the existing PKQ-71 rule: a later discount, cancellation or delivery-charge decrease on that order shows "Unpaid bill printed …" and needs the existing confirmation. Nothing new; stated so the owner knows Send & Print triggers it | DEFAULT in force | PKQ-71, pos-5 M-3 |
| D-5 | Send & Print is offered wherever Send is offered for a **new** order, except Market Delivery (1.3 D-6: only "Send (udhaar)", whose credit receipt prints as today) | DEFAULT (Master) | 1.3 D-6 |
| D-6 | Not offered while adding items to a sent order ("Send added items" as today; the updated unpaid bill prints from Order detail) | DEFAULT (Master), smallest change | — |
| D-7 | **Quick Order = "Cash & Send"**, on **Takeaway and Car Service only** (the pay-first types of R-43): the existing Pay & Send of the cart with **one Cash part for the whole bill and the amount given filled as exact** (change 0). Option 1 of PKQ-109 (built): the Pay window opens filled, focus on Pay, **Enter confirms**; receipt prints on PAID as today; Enter again = next customer (existing). Needs what Pay & Send needs (`pos.payment.take`, own open shift, an active Cash method) | **PKQ-109 asked now**, built to option 1 | PKQ-109, R-43 |
| D-8 | Plain **Pay & Send stays as it is** (amount given typed or "Exact" tapped) | CONFIRMED (R-43) | — |
| D-9 | Shift cash, change, bill, receipt, tax, discount and delivery charge of a Cash & Send are exactly those of a Pay & Send paid in exact cash: no new money path, no server change | DEFAULT (Master), reuse | — |
| D-10 | Shortcuts (PKQ-49): **Ctrl+Enter** send (kept; Market Delivery → "Send (udhaar)" kept); **Ctrl+Shift+Enter** Send & Print (new; before 1.7 it also sent, now it sends and prints); **F9** Cash & Send (new); in the Pay window **Enter** pays and **Enter** again closes (kept); `/` menu search (kept). All are ignored while any dialog is open or when the button is disabled (existing rule). Each button shows its key (`aria-keyshortcuts` and a small hint) | CONFIRMED (PKQ-49) · DEFAULT (Master) for the keys | PKQ-49 |
| D-11 | Labels are ours: "Send & Print", "Cash & Send" (no Mahir text) | parity rule | ADR 2026-12-17 |

## 3. Design choice and reuse

**No backend change.** The three flows are compositions of existing routes: create (`POST /api/pos/orders`), recorded unpaid-bill print (6.15), Pay & Send (`POST /api/pos/orders/pay-and-send`). The server already accepts one CASH part with `tendered` = amount. A combined "create and print" route would save one LAN round trip but would add a route, a second print path and new tests in the most guarded code; two calls are enough (ADR-0021: the print call starts right after the send answer).

Reuse (owner: no duplicate code):
- **Send & Print** = `send()` → `deliver()` with one flag. The pending send (`savePendingSend`) carries `printAfter: true`, so a send retried after a reload or a timeout still prints once it succeeds. After success `deliver()` either prints the token slip (today's rule) or, with `printAfter`, calls the existing `printUnpaidBill(order.id)` (`api.ts`) and `print(<BillReceipt receipt={answer.receipt} />)` through the Counter's existing `print` / `PrintPortal`. These two lines are what `OrderDetail.printUnpaidBill()` and `OrderHistory` already do; they are **not** extracted into a shared helper in 1.7, because those two files belong to the Phase 2 thread running in parallel (noted for Phase 2 to fold together).
- **Cash & Send** = `payAndSend()` → `setPay({ …, quick: 'CONFIRM' })` → `PayDialog` with the same CART target, key, pending pay, retry, refusal, credit and receipt handling. The only new logic is the starting plan: `exactCashPlan(total, methods)` = `initialPlan()` with the cash part's `tendered` set to the total (the value the "Exact" button sets, `quickTenders(amount)[0]`).
- **Buttons** follow the existing `sendBlocked`, `payBlocked`, `marketBlocked()`, `failure` and `sending` state; no second set of checks.
- **Shortcuts** extend the one existing `keydown` listener in `PosPage` (Ctrl+Enter); no second listener.

## 4. Database

**None.** No migration, no grant, no new live type. Highest migration on main stays `202612270010`.

## 5. API

**No new or changed route.** Used as they are:

| Route | Used by | Notes |
|---|---|---|
| `POST /api/pos/orders` (`Idempotency-Key`) | Send, Send & Print | unchanged body |
| `POST /api/pos/orders/:id/unpaid-bill/print` (`pos.order.view`, empty body) | Send & Print | answers `{ receipt }` (kind `UNPAID_BILL`); records one print each call (not idempotent by design: every print is recorded). Errors as today: `ORDER_ALREADY_PAID`, `ORDER_CANCELLED`, `ORDER_WRITTEN_OFF`, `POS_ORDER_NOT_FOUND` |
| `POST /api/pos/orders/pay-and-send` (`Idempotency-Key`, `pos.payment.take`) | Cash & Send | `payment.parts = [{ method CASH, amount = bill total, tendered = bill total }]`; errors as today (`NO_OPEN_SHIFT`, menu / price refusals, …) |

## 6. Places touched

| # | Where | 1.7 |
|---|---|---|
| F-1 | `order/send-store.ts` | CREATE variant of `PendingSend` + `printAfter?: true`; `loadPendingSend` unchanged (an old entry without it reads as no print) |
| F-2 | `order/PosPage.tsx` `send()` | `send(options?: { print?: boolean })`: with `print`, Market Delivery and Add-items mode return without sending (D-5, D-6); the CREATE pending gets `printAfter: true`. The idempotency key rule is unchanged (the key follows the body; `printAfter` is not part of the body) |
| F-3 | `order/PosPage.tsx` `deliver()` | on a CREATE success: `printAfter` → `printPlaced(order)` (no token slip); else today's token-slip rule. `printPlaced`: `printUnpaidBill(order.id)` → `print(<BillReceipt … />)`; on error the order stays sent, toast of 7.5 with `describePosError`; no automatic retry |
| F-4 | `order/PosPage.tsx` `payAndSend()` and the `keydown` listener | `payAndSend(quick?: 'CONFIRM')` passes `quick` to `setPay` (only Takeaway / Car Service, D-7); listener: Ctrl+Shift+Enter → `send({ print: true })`, Ctrl+Enter → `send()`, F9 → `payAndSend('CONFIRM')` when its button is enabled; `preventDefault` on each; nothing while `dialog[open]` |
| F-5 | `order/CartPanel.tsx` | new props `sendAndPrint?: { onClick } \| null` (absent in Add-items mode and on Market Delivery) and `quickCash?: { blocked: string \| null; onClick } \| null` (absent unless `pos.payment.take` and a pay-first type). As built (follows the approved design): for new orders a new row sits above the unchanged `[Send …] [Pay & Send]` row: `[Send & Print] [Cash & Send]` on Takeaway / Car Service, `[Send & Print]` alone on Dine-in / Delivery (no new row on Market Delivery or in Add-items mode). The filled (default) button stays as today (R-43: Pay & Send on pay-first types, Send on the others). Disabled states follow Send (`sendDisabled`) and Pay & Send (`payDisabled`); Cash & Send also disabled with "Cash method band hai" when no active Cash method. Shortcut guards (F-4): with an empty cart the keys do nothing; with a failed send waiting for Retry, `send()` and `payAndSend()` themselves return, so Ctrl+Enter, Ctrl+Shift+Enter, F9 and the buttons do nothing (no Pay window, no second create) |
| F-6 | `pay/PayDialog.tsx` | optional prop `quick?: 'CONFIRM' \| 'AUTO'` (CART target, not credit-only; ignored otherwise): the first plan is `exactCashPlan`; `CONFIRM` focuses the Pay button (`data-autofocus`); `AUTO` (only if PKQ-109 option 2) calls `pay()` once when the plan is valid. Everything after is today's flow |
| F-7 | `pay/pay-plan.ts` | `exactCashPlan(total, methods)`: `initialPlan(total, methods)` with the CASH part's `tendered` = total (`formatPlain`); no Cash method → `initialPlan` unchanged (the button is disabled anyway) |
| F-8 | `messages.ts` | texts of 7.5 |

The implementer greps again (`send(`, `deliver(`, `payAndSend(`, `printUnpaidBill`, `keydown`) on the branch head and lists any later find in the build notes; QA checks the list.

## 7. Frontend behaviour

1. **Send & Print** (Ctrl+Shift+Enter): same checks and messages as Send. On success: the cart empties, toast "{order} sent", then the unpaid bill prints (80 / 58 mm device setting as every receipt). The token slip is not printed for this send.
2. **Print failure after a good send**: the order is in the kitchen and stays; toast error "{order} bhej diya gaya, lekin bill print nahi hua: {reason}. Order detail se 'Print bill (unpaid)' karein." Never re-sends.
3. **Send failure** (network, timeout): today's Retry banner; Retry keeps `printAfter`, so the bill prints when the retried send succeeds (also after a reload through the restored-send banner).
4. **Cash & Send** (F9, Takeaway / Car Service): opens the Pay window with Cash = bill total, "Amount given" = the same, change Rs 0, focus on Pay. Enter (or tap) pays and sends; the receipt prints on PAID as today (device setting); Enter again = next customer. The cashier may still change the amount given or the method before paying (then it is an ordinary Pay & Send).
5. **Texts** (Roman Urdu): button hints "Ctrl+Shift+Enter" / "F9"; disabled reasons reuse today's ("Open your shift to take payments." etc.) plus "Cash method band hai"; the toast of 7.2.
6. Owner sees (screenshots 1366×768, light and dark) before the frontend merge: the cart of a Takeaway and of a Dine-in with the new buttons, a printed unpaid bill preview, and the Pay window opened by Cash & Send.

## 8. Must / Must not / Done when

Must: sections 2, 6 and 7; send only through `send()` / `deliver()`; pay only through `PayDialog`; the unpaid bill only through the recorded route.

Must not: add or change a backend route, schema, permission or payment rule; print kitchen slips automatically; print the token slip and the unpaid bill for the same Send & Print; offer Send & Print on Market Delivery or in Add-items mode; offer Cash & Send on Dine-in, Delivery or Market Delivery; change plain Pay & Send (D-8); refactor `OrderDetail.tsx` / `OrderHistory.tsx`; a new dependency.

Done when:
- Backend typecheck, lint and **all** tests pass (the new test file included); frontend typecheck, lint, all unit tests and build pass on Node 24.
- New tests (section 9) pass; existing tests changed only where needed (each listed in the build notes; expected: the CartPanel button-row tests and the Ctrl+Enter test).
- Screenshots of 7.6 (Master checks).
- Two independent reviewers PASS on the exact commit (section 10).

## 9. Test list

Server (backend engineer, against the existing routes; proves what the frontend chains): create then unpaid-bill print for TAKEAWAY, CAR_SERVICE, DINE_IN with a table, DINE_IN without a table, DELIVERY → `UNPAID_BILL` receipt with token / table and bill remark, one `pos_unpaid_print` row per call; a second print → a second row; then a direct discount without `printed_bill_ack` → 409 `UNPAID_BILL_PRINTED` (D-4); pay-and-send with one CASH part `tendered` = amount → PAID, change 0, the shift's expected cash up by the bill total; the same without an open shift → 409 `NO_OPEN_SHIFT`, no order; replay with the same key → same order, one bill.
Frontend: Send & Print posts the same body and key rule as Send, then calls the print route once and prints a `BillReceipt`; no `TokenSlip` for it; Send still prints the token slip as before; print route failure → order kept, cart emptied, error toast, no second create; send timeout → Retry keeps `printAfter` and prints after success; restored pending send with `printAfter` prints, an old entry without it does not; Send & Print absent on Market Delivery and in Add-items mode; Ctrl+Shift+Enter → Send & Print, Ctrl+Enter → Send, both inert with a dialog open; Cash & Send only on Takeaway / Car Service with `pos.payment.take`; disabled without a shift and without an active Cash method; F9 opens the Pay window with Cash = total, amount given = total, change 0, focus on Pay; Enter pays through `payAndSend` with that payment; changing the amount given works as in Pay & Send; plain Pay & Send still opens with the amount given empty; `exactCashPlan` unit cases (cash present, absent, total 0).

## 10. Money and review gate

**Money-related**: Cash & Send takes a cash payment (shift cash) with the amount given filled in; Send & Print prints unpaid bills (the PKQ-71 theft-path record); `PayDialog.tsx`, `pay-plan.ts`, `PosPage.tsx` and `CartPanel.tsx` host the payment flow. Review: **two separate reviewers** (one QA, one Security / Review). The Security reviewer checks in particular: Cash & Send cannot pay without the Pay window's confirmation (option 1), cannot appear on credit / Market Delivery orders, uses the same idempotency key rule as Pay & Send; every unpaid-bill print goes through the recorded route; a failed print never re-sends an order.

## 11. Open questions (for the Master → owner)

**Before asking:** the repository names Mahir's Quick Order but does not describe it; the Master checks section 1 of the Mahir analysis doc first. If Mahir's Quick Order is something else (for example a separate fast screen), the question below is reworded before it is asked.

**PKQ-109 (new, asked now)** — "Counter par Quick Order (jaldi cash order) kaise chale?"
- **Option 1 (Recommended): "Cash tayyar, Enter se pakka"** — "Takeaway / Car Service par aik button (F9): payment ka khana poori raqam cash ke saath khud bhar jaye; cashier raqam dekh kar Enter dabaye, order kitchen ko aur raseed print. Ghalat tap se paid order nahi banta." Built now.
- **Option 2: "Aik tap mein paid"** — "Button dabate hi poori raqam cash mein wusool, order kitchen ko aur raseed print; koi confirm nahi. Sab se tez, lekin ghalat tap ka paid order sirf refund (manzoori ke saath) se theek hoga." Change: `quick: 'AUTO'` instead of `'CONFIRM'` (F-6, one line in `PosPage`) and its tests; Security re-check of the no-confirm path. About an hour.
- **Option 3: "Quick Order nahi chahiye"** — "Abhi wala Pay & Send (Exact + Enter) kaafi hai; sirf Send & Print banayen." Change: the Cash & Send button, F9, `quick` and `exactCashPlan` are left out. Less code.
Money rule in it: whether a cash payment may be recorded with the amount given filled in by the system (options 1, 2) and without a confirmation (option 2). Shift cash is the same as Pay & Send with Exact in every option.

DEFAULTs the owner sees in the design (not separate questions): what Send & Print prints (D-3: unpaid bill only; if he wants department slips too, `deliver()` adds one `KitchenSlip` print per ticket from the send answer, needing a print queue in `PosPage`, about half a day); Send & Print not in Add-items mode (D-6; offering it is the same print call after "Send added items", about an hour); the keys (D-10).

## 12. Risks

- **Mahir behaviour not verified in the repo** (11): the Quick Order mapping rests on the brief and the button name; mitigated by the Master's check before asking PKQ-109.
- **Delivery gets two bills**: one at Send & Print, one at rider hand-over (POS-4 13.2). Both are recorded; the cashier chooses Send & Print. Stated for the owner's look.
- **Send & Print triggers PKQ-71**: later discounts / cancellations on that order need the "bill printed" confirmation; correct by design, but cashiers will see it more often.
- **Two calls, not one**: a power cut between the send answer and the print leaves a sent order without its bill printed; the bill prints from Order detail. No money effect.
- **Shortcut change**: Ctrl+Shift+Enter, which sent before, now sends and prints.
- **Shared files**: `PosPage.tsx` and `CartPanel.tsx` are shared by every Counter slice (one engineer at a time); `messages.ts` is shared with the other POS threads (append only); `PayDialog.tsx` will be edited again by slice 1.9 (Pay in Bank), which must start after 1.7 merges or rebase on it.
- **Duplicated two lines** (unpaid-bill print call) in `PosPage`, `OrderDetail` and `OrderHistory`, left for Phase 2 to fold into one helper rather than colliding with its thread now.


## 13. Update 2026-12-18 — PKQ-109 answered (Quick Order)

Owner's words (member Anas, 16:31 Asia/Karachi, Hindi script, meaning): Quick Order works on every order type (Delivery, Takeaway, Dine-in, Market Delivery, any); one click punches the order at once, unpaid, to the kitchen; no receipt or print at the cash counter (a printer at the kitchen side may print later); the bill shows unpaid in bill history; whichever cashier later receives the payment gets it in his account. Follow-up answers "1b, 2a, 3b": (1b) Delivery keeps customer and address required; (2a) Market Delivery: customer required, the order goes unpaid, and when payment is taken the bill goes to the customer's credit; (3b) keep Cash & Send (F9) as well.

What changes (DEFAULT (Master) for the mechanics):
- Q-1 **Quick Order = the existing "Send without payment" (Place Order) path**, renamed on the button to "Quick Order" and offered on **every** order type, so no second send code exists. Shortcut Ctrl+Enter stays. The plain send used to print a token slip automatically; it no longer prints anything at the counter (owner: no print at the counter). Send & Print, Cash & Send and Pay & Send stay.
- Q-2 **Market Delivery may be sent unpaid** (replaces 1.3 D-6 "never sent unpaid"): the deferred check `pos_check_market_delivery_sent` is dropped (new migration `202612290010_pos_market_delivery_unpaid_send.sql`, number above main's highest at merge; Down restores it and refuses while an unpaid sent Market Delivery order exists). Everything else of 1.3 stays: customer required and credit-allowed; payment only as one CREDIT part of the whole bill for the order's own customer (limit check / over-limit approval at that time); no cash or card; the rider takes it only after its bill is on credit (409 `MARKET_DELIVERY_NOT_CHARGED`, unchanged).
- Q-3 Receiving an unpaid Market Delivery bill (Order history / Orders "Receive bill") opens the Pay window in the existing credit-only mode.
- Q-4 Delivery keeps customer, address and area required (1b) — no change.
- Q-5 Kitchen-side printer: not in the system (R-27); comes with Phase 11 printers. The KDS shows the order at once, as today.
- Tests: backend — Market Delivery create without payment succeeds (unpaid, token, KDS ticket), later CREDIT receive succeeds within limit / goes to approval over limit, cash / card refused, rider hand-over refused until charged, migration up / down; frontend — "Quick Order" label on every type incl. Market Delivery, sends once with no print, Market Delivery receive opens credit-only mode.
