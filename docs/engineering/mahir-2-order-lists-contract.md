# Mahir parity Phase 2 — Order lists (slices 2.2 to 2.8) — contract

Status: **Design OK by the owner 2026-12-18 14:46 Asia/Karachi ("ok theik hashoro kro"); Part A in build. Part B waits for answers 1–3 (4 CONFIRMED).** No code until the owner OKs the design (project instructions). Screen list: [2.2-2.8-order-lists.md](../requirements/mahir-parity/2.2-2.8-order-lists.md). Design: "Order lists design (Phase 2)" https://claude.ai/artifact/E67HekegLm9gH7NBq2uAnC (copy in docs/design/order-lists-phase2/). Branch `feat/mahir-2-order-lists`. Parallel chats: Counter (1.6–1.11), KDS (2.1, `feat/mahir-2.1-kds-cards`), Menu, Stock, Recipe — their files are not touched.

## 1. Parts and build order

| Part | Slices | Money? | Migration | Review gate |
|---|---|---|---|---|
| A | 2.2 Cancelled pill · 2.3 Done orders (filters, columns, CSV, print, totals) · 2.6 Dine-in list · 2.7 Delivery list | No (read-only; existing buttons reused unchanged) | None | One combined QA + Security |
| B | 2.5 Due orders · 2.4 Done order actions (Item history, KOT, Refund link; Edit / Mark unpaid per answers) · 2.8 Dispatcher (Delivered per answer) | Yes (credit, refunds, payments, rider) | Only if Q3 / Q4 = yes (numbered above main's highest at merge time) | Two reviewers (QA, Security) |

Part A can start the moment the design is OK; Part B waits for the answers it needs.

## 2. Allowed files (others' slices are not touched)

- Frontend: `features/pos/order/OrderBoard.tsx`, `OrderHistory.tsx` (becomes Done orders), `OrderDetail.tsx`, `shared.tsx`, `use-board.ts`, new `features/pos/lists/*` (DoneOrders, DueOrders, DineInList, DeliveryList, Dispatcher, ItemHistory, column chooser), Counter tab list in `PosPage.tsx` (tab bar only; no cart code), `api.ts`, `types.ts`, `messages.ts`, their tests.
- Backend: `pos/domain/order-schemas.ts` (list query widened), new `pos/persistence/order-list-sql.ts` (read SQL), `pos/application/order-service.ts` (list / export / history reads), `pos/api/register-pos-orders.ts` (read routes), `report-csv.ts` (reuse), tests. Part B adds what the answers need.
- Not touched: `CartPanel.tsx`, the PosPage cart, `features/pos/pay/*` (reused as is), `features/kitchen-screen/*`, migration 202612270010 (Counter chat), KDS files.

## 3. Reuse (no duplicate code)

Order rows and badges (`shared.tsx`), resizable header (`OrderBoard.tsx`), bill / slip print and Receive bill (`OrderHistory.tsx`), order types (`order-types.ts` both sides), hand-over / receipt dialogs (`riders/*`), refund dialog (`approvals/RefundDialog.tsx`), customer ledger and collections (`pay/CustomersPage.tsx` API), `report-csv.ts` for CSV, live events (ADR-0021), `late_after_minutes` and area `return_minutes` / `due_at`.

## 4. API outline (Part A)

- `GET /api/pos/orders` widened: `from`, `to` (timestamps, max 31 days), `order_type[]`, `payment_state[]`, `method`, `shift_id`, `customer` (name / phone), `item_id`, `table_id`, `waiter_id`, `rider_id`, `received_by`, `placed_by`, `area`, `token`, `bill_no`, `order_no`, `reference`; existing `state` / `day_id` keep working. Paged as today; strict schema.
- `GET /api/pos/orders/summary` (same filters): counts and money totals for the footer.
- `GET /api/pos/orders/export.csv` (same filters, row cap): CSV through `report-csv.ts`.
- `GET /api/pos/orders/cancellations?day_id=`: cancelled orders and lines with reason, approver, spare state.
- Permissions: existing order-view permission for lists; CSV export follows the day-close report's permission (DEFAULT, Master). No new permission in Part A.

## 5. Owner questions (cards in the thread, 2026-12-18; PKQ numbers taken from main at record time)

1. Export: CSV + Print/PDF (Recommended) or .xlsx (new library). **CONFIRMED 2026-12-18 11:51 UTC: owner tapped "CSV (Excel) + Print/PDF"** (built in Part A).
2. Edit order: before payment only (Recommended) or after payment with approval. **CONFIRMED 2026-12-18 11:53 UTC: owner tapped "Sirf payment se pehle"** → Done orders "Edit order" opens the existing Add items / line cancel only while unpaid; after payment only Refund (existing) + new order.
3. Mark as unpaid: with manager approval (Recommended) or not built. **CONFIRMED 2026-12-18 11:53 UTC: owner tapped "Haan, manager approval se"** (payment reversed in the open shift, bill due again; every time a manager's approval). **Asked again 14:26 UTC** (it needs the PKQ-27 paid-bill rule changed): owner picked "Abhi nahi, refund + naya order" → **not built** (PKQ-132). Records: PKQ-130 export, PKQ-131 edit order, PKQ-132 mark unpaid, PKQ-133 delivered.
4. Delivered button for riders (Recommended) or only out / back. **CONFIRMED 2026-12-18 09:43 UTC: owner tapped "Haan, Delivered button"** → 2.8 adds a Delivered step with its time (migration in Part B).

## 6. Must / must not / done when

- Must: existing tests all pass; lists update live under 1 second; filters are server-side and paged; Urdu / English labels as the rest of the Counter.
- Must not: change any money rule, permission or approval policy without an owner answer; add a dependency; touch other slices' files.
- Done when: design behaviours of each part work, new tests cover filters / totals / CSV / cancellations / list cards, full backend + frontend suites pass on Node 24, independent review PASS on the exact commit.
