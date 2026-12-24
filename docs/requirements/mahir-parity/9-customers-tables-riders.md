# Phase 9 — Customers, discounts, tables, riders: Mahir screen list

Source: read-only review of Mahir RMS on 2026-12-24 (nothing saved or changed there). Features only, our own words; no Mahir code, text, picture or data. Roadmap: [ERP-ROADMAP](../../engineering/ERP-ROADMAP.md) section 4a, Phase 9. The owner started the phase on 2026-12-24 (Master chat; PKQ number to be taken from main at merge).

Status: **screen list and design of the whole phase. The owner said to start with 9.1 on 2026-12-24 (PKQ-193); the rest waits for his answers.** Design artifact "Phase 9: customers, tables, riders design": https://claude.ai/artifact/Fms7AXdq3pARsURbvix4PG (page 1 = built first, page 2 = money parts, design only).

"Earlier" note: PKQ-46 (2026-12-12) left out floor plan, guests and moving / joining tables; the parity decision of 2026-12-17 (every Mahir feature) is later and brings them back. Guests came with slice 1.4.

## Slices (proposal)

| Slice | Builds | Money | Data |
|---|---|---|---|
| 9.1 | Complaints; reviews | No | New tables, migration: Architect |
| 9.2 | Halls (table categories), seats, waiter's halls, floor now, bookings without advance | No | New tables, new columns on `pos_table`: Architect |
| 9.3 | Rider hub: board, trips, returned orders, performance | Read-only | Existing hand-over, receipt and Dispatcher data |
| 9.4 | Customer groups and levels as labels; customer list filters; top customers | No price effect; levels read paid bills | New tables: Architect |
| Later | Discount rules, offers, vouchers, bank card discounts, points, wallet, membership cards, group prices, joining tables, splitting a bill, booking advance | **Yes: two reviewers each** | After the store trial unless the owner says otherwise |

## 9.1 Complaints

| Mahir | Ours |
|---|---|
| Counters: open, in progress, overdue, resolved, closed | Same |
| Filters: status (also cancelled), priority, category, staff, dates; search; Excel | Same; CSV |
| List: ticket, created, order, customer, category, subject, priority, status, assigned to, due | Same |
| New: order (required), customer name / phone from the order, category (own ones can be added), priority (4), received via, subject, description, affected items, assigned to, due | Same, but the order is optional (Q-1) |
| — | Every step is kept with time and person; no delete. No refund or discount from this screen: the existing approvals on the order do that |

## 9.1 Reviews

| Mahir | Ours |
|---|---|
| Report by date range. The result was not opened, so its columns are not known | Date, customer / order, food, delivery and staff out of 5 (our proposal), remark; average; a low review can become a complaint. Staff type them in; customers themselves only once the website or app runs (Q-2) |

## 9.2 Halls and tables

| Mahir | Ours |
|---|---|
| Table category: name, number of tables, status; add many | Hall: same |
| Table: category, name, capacity, order, status; add many, edit all; bulk move / capacity / delete | Same; switching off in place of deleting |
| Status free / taken set by the POS; can be freed by hand when stuck | Worked out from open dine-in orders and bookings; nothing to free by hand |
| Assign table: waiter → categories | Waiter's halls: preselects the waiter on the order, can be changed (Q-3) |
| Split a table into 2–6 with capacities; merge free tables of one category | Money page: together with the bill |

## 9.2 Bookings

| Mahir | Ours |
|---|---|
| Day view: guests, seated, next arrival, advance held, cancelled / no-show; week strip; list; timeline; floor plan | Day view with figures and list; "floor now". Timeline left out for now |
| New in steps: day, from / to, guests (adults, kids), kind (à la carte, hi-tea, buffet, walk-in, event); tables free at that time, one or more; guest by mobile, email, address, referrer; requests, staff note, seat now; advance; pre-ordered food; status booked / pending / wait list; slip | One form: day, time, stay, guests, kind, phone, name, request, tables, booked or waiting. Same table twice at one time is refused by the database. Left out for now: referrer, pre-ordered food, slip. Advance: money page |
| Status screen: expected, walk-ins, seated, done; floor with free / on hold / order running | "Floor now": free / booked / order running; seat a guest → dine-in order on that table through the existing Counter |

## 9.3 Rider hub

| Mahir tab | Ours |
|---|---|
| Board: on duty, on the road, coming back, at the counter, waiting orders, delivered today, average round trip; each rider; orders waiting for a rider | Same, without "on duty" (we have no rider check-in). Cash in hand stays on the existing Riders screen |
| Runs | Trips of a day per rider, from the hand-over slips |
| Returned (7 days, reason, where the order is now) | Same, read-only |
| Performance: deliveries, on time, late, %, returned, km, hours on duty | Same without km and hours. On time = back within the area's return time (existing rule) |
| Assignment (automatic), live map, issues, check-ins, proof of delivery, most settings | Not now: they need a rider app or login (Phase 12) or a new rule |
| Hand-ins | Money: exists as rider receipt (POS-4) |
| Points per delivery / on time / late / returned | Not now: owner decision (Q-6) |

## 9.4 Customers, groups, levels

| Mahir | Ours |
|---|---|
| Customer list: who, dates, order figures, level, segment | Existing customer list with group, level, orders, spend, last order; filters |
| Group: name, percentage or price group, deals left out | Name only now; prices are on the money page |
| Level: name, colour, spend and / or orders in the last N days, kept for M days, rank; checked nightly and after a paid order; can be set by hand | Same as a label. The figures are the owner's (Q-4) |
| Level report: earned, dropped, set by hand | History of a customer's level; report later |
| Top customers: range, order type, limit, walk-in, Excel | Sort by spend or orders on the customer list; CSV |

## Money parts (design only)

| Mahir | Main points |
|---|---|
| Discount rules | % or Rs per unit; items or categories, exceptions, deals; payment method, order type; dates, weekdays, hours; priority |
| Offers | "Buys … gets …": spend, items or customer; free item, % / Rs off an item or the bill, free delivery, code for the next order; per bill / per customer limit; hours; priority |
| Vouchers, check a voucher, redemptions | Code, amount, dates, products, used on which order; import |
| Bank card discounts | %, cap, first digits of the card, the bank's share, dates |
| Loyalty | Earn per spend, redeem, segments |
| Wallet | Belongs to a customer record. Details not seen (no wallet linked to the login) |
| Membership cards | Card type, what it gives, limits per card, cards, uses |

Before any of these is built, one contract fixes the discount / voucher model; Phase 8 (slice 8.6 reports) only reads it.

## Not opened in this review

Result tables of the customer reports and reviews; steps 2 to 5 of a booking (field names read only); forms of vouchers and membership cards; rider live map; the points and settings tabs only in part. Nothing was typed in or saved.

## Questions to the owner

| No. | Question | Proposal |
|---|---|---|
| Q-1 | May a complaint be written without an order? Who may write one, who may close it? | **Answered (PKQ-193):** Cashier, Manager and Owner, all three. Without an order: DEFAULT yes |
| Q-2 | Reviews: staff ask by phone and type them in for now? | **Answered (PKQ-193):** yes |
| Q-3 | Does each waiter have fixed halls? | Optional; may be left empty |
| Q-4 | Level names, spend or orders, days | No default: owner's figures |
| Q-5 | Who takes bookings, and how long is a table held for a late guest? | Cashier, Manager, Owner; no automatic release |
| Q-6 | Rider points? | Not now |
| Q-7 | Money parts after the store trial? | Yes |
