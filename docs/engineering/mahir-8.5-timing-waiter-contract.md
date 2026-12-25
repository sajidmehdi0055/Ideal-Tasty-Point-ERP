# Mahir 8.5 — Kitchen and delivery time; Waiter: build contract

Module: POS reports, plus one POS setting. Screen list: [8-sales-reports.md](../requirements/mahir-parity/8-sales-reports.md), slice 8.5. Design approved by the owner 2026-12-25 (PKQ-228): `docs/design/mahir-8.5/*.dc.html`. Branch `feat/mahir-8.5-timing-waiter`, on top of 8.4 (`89a61d30`). One nullable setting column: a migration, so the Architect writes section 3; one builder; one combined QA + Security reviewer (no money, no stock). Rules of the 8.1 to 8.4 contracts hold.

## 1. Built

1. `/pos/reports/timing` "Kitchen aur delivery ka waqt": views Khulasa; Department, area, rider; Der wale orders. CSV, Print / PDF.
2. `/pos/reports/waiters` "Waiter". CSV, Print / PDF. A waiter opens Item sale filtered to that waiter (Item sale's API and page gain an optional `waiter_id`; nothing else of 8.3 changes).
3. "Waqt ki hadein" in the POS setup area: the two limits of T-5, changed by whoever holds `pos.setup`. Both report pages link to it for those readers.
4. Navigation beside the other sales reports; `pos.report.view`.

## 2. Rules

- **T-1 Times of an order** (all stored today): written `pos_order.created_at`; ready `pos_order.ready_at` (every department Ready); given `done_at` (handed to the customer or to the rider); at the door `pos_rider_handover.delivered_at` (the Dispatcher's Delivered button). Kitchen = written to ready. Wait = ready to given. Road = given to door. Total = written to given (no rider) or written to door (rider). A department ticket: `kds_ticket.created_at` to `ready_at`.
- **T-2 Whole minutes**, rounded down (10 min 59 s = 10). Averages are of the seconds, then rounded down. A stage whose end is missing, or lies before its start, has no time: the order is left out of that stage's average, bands and limits, and counted in the page's two lines ("Tayyar nahi dabaya", "Delivered nahi dabaya"). `settled_at` never stands in for Delivered.
- **T-3 Orders** = the orders of the business days of the range (8.1 D-1) that are not cancelled whole; lines cancelled change nothing. Later batches of an order: the order's own ready and given times count; each batch's ticket is its own ticket.
- **T-4 Bands:** 0–10, 11–20, 21–30, 31–40, 41–50, over 50 minutes; kitchen (written to ready, all order types) and delivery (written to door).
- **T-5 Limits are settings, never fixed** (PKQ-228): delivery limit = minutes from written to the door, a new setting, empty until someone sets it; kitchen limit = the existing "late after" minutes of the kitchen screens (`pos_setting.late_after_minutes`), one rule for the screens and the report. Within the limit = time <= limit. With no delivery limit: the two limit cards, the "andar" columns and the default of the list's minute field show "—" / stay empty, and the page says "Delivery ki had set nahi" with the link (for `pos.setup`) or "Owner ya Manager set karein". The report uses today's limits for every day of the range and says so.
- **T-6 Views.** Department: tickets, average, longest, over the kitchen limit, share. Area and rider: orders, with a Delivered time, average kitchen / wait / road / to door, within the limit, share; the rider is the hand-over's rider. No rider money, no "back on time": that is the Rider hub's (9.3). List: orders over N minutes of a chosen stage, longest first, pages of 50; order number, type, written at, the stage times, area, rider, the department whose ticket was ready last. No customer name, phone or address, CSV included. An order opens the existing order view only for a reader who may see it.
- **T-7 Waiter** (dine-in orders): orders, guests (`covers`), sale, share, per order, per guest, discount, cancelled items' value; one row "Waiter nahi likha". Sale and discount are the Sale report's for dine-in (8.2 S-1), split by waiter: the total equals the Sale report's dine-in row for every range. Cancelled = 8.1 D-5's amounts of those orders. A closed (inactive) waiter keeps his name.
- **T-8** At most 31 business days. Filters: range, order type (timing). Order type on the waiter page is fixed to dine-in.
- **T-9 Setting screen:** two fields, kitchen 1–240 minutes (required, as today), delivery 5–240 minutes or empty; says that the kitchen limit also turns the kitchen screens red. Changes are audited as the existing setting change is.

## 3. Data and API (Architect)

