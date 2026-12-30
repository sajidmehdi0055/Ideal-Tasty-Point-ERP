# CRM-1 — One customer page: build contract

Module: POS (customers). Branch `feat/crm-1-customer-page`, from main 2ca68056. Sources: PKQ-340 to PKQ-349 (OWNER-QUESTIONS), ADR-0015, ADR-0021, ADR-0026. Design: [docs/design/crm/Main.dc.html](../design/crm/Main.dc.html) (owner OK 2026-12-30, PKQ-348). First of six slices CRM-1 to CRM-6.

**OWNER** = decided by the owner. **DEFAULT** = this chat's choice, the owner may change it.

**Review (Lean slice rule 1):** display-only, all tables belong to POS, no migration, no write, no new permission: one combined QA + Security reviewer, no Architect. The collection, opening balance, blacklist and edit dialogs move with their code unchanged; if the diff changes what one of them sends or computes, two reviewers are needed.

## 1. Built / not touched

Built: the page `/pos/customers/:id`, opened from the Customers list in place of the small dialog; its reads. The Counter's Due orders keep the dialog (leaving the Counter would lose the cart); both use one hook, `useCustomerRecord`.

Not touched: orders, bills, payments, refunds, credit, blacklist, address book, the Counter, the kitchen, the levels' rules, every write route.

Not on the page yet, although in the design (no empty box, no dead button): allergy and preference (CRM-2), "Call banayein", "Rabta" and the Calls tab (CRM-3), special days (CRM-4; the date of birth shows as today).

## 2. Rules

- **R-1 OWNER (PKQ-342)** Owner, Manager and Cashier open the page (`customer.view`); the Rs a customer spent only with `customer.credit.manage`, as in 9.4. The server leaves `spend` and `average` out; hiding them on the screen is not enough. The amount of one order and the credit ledger are shown to a Cashier as they are today. He can add the bills up himself: accepted by the owner (PKQ-365).
- **R-2** Each part needs its own present right, also on the server: orders and dishes `pos.order.view`, complaints `complaint.view`, reviews `review.view`, bookings `booking.view`. Without it the part is absent.
- **R-3 DEFAULT, period:** 90 days (start), 30 days, this year, all. Calendar days in Asia/Karachi of the time the order was **written**; "Pichle 30 din" = today and the 29 days before.
- **R-4** Orders = not cancelled whole, also unpaid (the Counter's rule). Spend = bill total less all its refunds, of the orders written in the period (L-2 of 9.4; so the page's "Shuru se" equals the list's "Khareedari (kul)"). Average = spend / orders with a bill whose spend is above 0; none: "—".
- **R-5 DEFAULT, favourite dishes:** the 5 dishes in the most orders of the period, then the larger quantity, then the name. A deal counts as itself, its parts do not; add-ons do not. Cancelled quantities and orders cancelled whole do not count; a refund does not take a dish away. Today's name of the item.
- **R-6** The orders tab shows every order of the period, also cancelled ones with their state. The amount is the Orders list's `grand_total` (PKQ-231).
- **R-7** Complaints, reviews and bookings are those with this `customer_id` and ignore the period. One written with only a name, or with a phone that is in no customer record, is not here.
- **R-8** Dine-in orders carry no customer until CRM-6; the page says so.

## 3. API

All GET, branch from the AuthContext, queries strict, `from` and `to` both or neither. Another branch's or an unknown customer: 404 `CUSTOMER_NOT_FOUND` on the two new routes, an empty list on the filters.

| Route | Needs | Answer |
|---|---|---|
| `/api/pos/customers/:id/summary?from&to` | customer.view | `{ orders, complaints, reviews, bookings }`; `orders` (null without pos.order.view): `{ order_count, spend?, average?, first_order_at, last_order_at, dishes[] }`, `spend` and `average` in the period; `complaints`, `reviews`, `bookings`: `{ count }` or null without the right |
| `/api/pos/customers/:id/orders?from&to&limit&cursor` | customer.view, pos.order.view | page, newest first: `{ id, order_number, order_type, order_reference, created_at, grand_total, payment_state, on_credit, refunded, items[] }` |
| `/api/pos/complaints?customer_id=` | complaint.view | present list, one more filter |
| `/api/pos/reviews?customer_id=` | review.view | present list, one more filter |
| `/api/pos/bookings?customer_id=` | booking.view | present list; with `customer_id` no from / to, newest start first |

Reuse: `readOrderList`, `spentBills` / `readFigures` (customer-figures-sql.ts stays the only place of the spend rule), `toPage`, `sendPage`, `usePagedList`, `Sheet`, `ItemHistoryDialog`, the drawer's own parts.

## 4. Screen

`/pos/customers/:id` (`pay/CustomerPage.tsx`). Head: name, state, blacklist, level with its end, group; Edit, "Shikayat likhein" (name and phone filled in). Left card: phone, credit figures, addresses, profile, Receive payment, Opening balance. Right: period, four tiles, tabs Orders · Udhaar ka khata · Shikayat · Reviews · Bookings, favourite dishes. Each tab reads when it is opened. An order opens its present Item history. The list keeps its search, filters and sort when one comes back.

"Taza baatein" of the design is left out: the tabs carry the counts and it would repeat them (told to the owner).

## 5. Acceptance

- AC-1 Period edges at Karachi midnight; both or neither; from after to 400; an impossible date 400.
- AC-2 Figures: discount, delivery charge, credit bill, part and full refund, unpaid, cancelled whole, cancelled lines; all-time spend equals the customer list's.
- AC-3 Dishes: rank, tie, deal, cancelled quantity, five at most.
- AC-4 Rights by API: Cashier gets no `spend` and no `average`; a role without a part's right gets null / 403; STATION nothing.
- AC-5 Another branch's customer 404; its complaints, reviews and bookings never appear.
- AC-6 Orders paging without gap or double; items after a part cancellation; states.
- AC-7 Present lists of complaints, reviews and bookings answer as before without the new filter.
- AC-8 Edit, blacklist, opening balance, ledger paging and collection work on the page as in the drawer (their present tests, moved to the page).
- AC-9 Back from the page keeps the list's search, filters and sort.

Old tests that must pass: PosCustomers, Mahir111*, Mahir94*, Mahir 9.1 and 9.2 suites, navigation tests, integration 1.2, 9.1, 9.2, 9.4.

## 6. Review record

Combined QA + Security review by an independent agent (same provider): 5e14e06 PASS WITH NOTES (two MINOR: a day before year 1 gave a 500 on the orders; two clicks at once opened the page twice), both fixed; re-check PASS on 3d256365. After it main 2350fe05 (6.6, side menu) was merged in: conflicts only in backend/README.md and `breadcrumbs.ts` (both kept; the page's path now starts with "Customers"); typecheck, lint, 1172 frontend tests of POS and shell and the crm-1 integration tests green. The Master runs the full suites and the re-check of this merge.
