# Mahir 9.3 — Rider hub (display only): build contract

Module: POS. Branch `feat/mahir-9.3-rider-hub` from main 1793aa5a (independent of 9.1). Sources: screen list `docs/requirements/mahir-parity/9-customers-tables-riders.md` section 9.3 (on branch `feat/mahir-9.1-complaints-reviews`), design boards `docs/design/mahir-9.3/` (RiderBoard, RiderPerf). Owner 2026-12-24 23:11 PKT, chat 9: "9.3 (rider hub ki dikhane wali screens) shuru karo, us mein mere jawab ki zaroorat nahi".

Small display-only slice (AGENTS.md, Lean slice rule 1): one builder, one combined QA + Security reviewer. No migration, no write, no new permission, no change to an existing calculation.

## 1. Built

One page `/pos/rider-hub`, menu "Rider hub" in POS right after Riders, needs `pos.rider.view` (whoever sees riders today), `hiddenForKitchen`, `hiddenForRoles: ['STATION']`. Four tabs, in the URL (`?tab=`): Abhi, Chakkar, Wapas aaye orders, Karkardagi.

| Tab | Data | Shows |
|---|---|---|
| Abhi | Existing `GET /api/pos/dispatcher`, `/riders`, `/orders/handover-candidates`; live refresh as the Dispatcher does | Tiles, riders table, orders waiting for a rider |
| Chakkar | Existing `GET /api/pos/dispatcher` of a chosen business day | One row per rider slip: out, back, orders, areas, length |
| Wapas aaye orders | New read | Hand-overs whose order was cancelled after it left with a rider |
| Karkardagi | New read + CSV | One row per rider; a click opens that rider's trips of today |

## 2. Rules (all DEFAULT of the Master, from existing data)

- **R-1** No money on this page: no amount, change, debt or cash in hand. Those stay on Riders and the Dispatcher. The new answers contain no amount.
- **R-2** Rider now: LATE, OUT, BACK as the Dispatcher; an active rider with no hand-over today: "Aaj koi chakkar nahi". "Dukaan par" is a rider BACK; since = his latest `back_at`. We have no rider check-in, so nothing claims he is on duty.
- **R-3** Pohnche = hand-overs with status SETTLED, or OUT and marked Delivered. On the Karkardagi tab only SETTLED, because on time is known only then.
- **R-4** On time = `settled_at <= due_at` (the area's return time, the rule of the late alert). Late = the rest. % = on time / settled, one decimal; none settled: "—".
- **R-5** Round trip = `handed_at` to `settled_at` per SETTLED hand-over, averaged, rounded to the nearest minute: the Dispatcher's `avg_round_trip_minutes`, so both screens agree.
- **R-6** Wapas aaye = hand-over status CANCELLED. The software has no other "returned" record; the tab says so in one line.
- **R-7** A trip = one rider slip. Back = the latest `back_at`, once none of its orders is OUT; else "bahar hai". Late trip = any of its orders late.
- **R-8** Periods are business days (as the sales reports), by the hand-over's business day; at most 92 days.
- **R-9** Waiting time counts from Ready; colours: over 10 minutes red, over 5 amber (display only).

## 3. API (new, read only, `pos.rider.view`, own branch only)

- `GET /api/pos/rider-hub/performance?from&to` → `{ from, to, riders: [{ rider_id, name, active, settled, on_time, late, on_time_percent, returned, avg_round_trip_minutes }] }`, best % first, then name; only riders with a SETTLED or CANCELLED hand-over in the period.
- `GET /api/pos/rider-hub/performance.csv?from&to` → `rider-performance.csv`, same rows.
- `GET /api/pos/rider-hub/returned?from&to` → `{ from, to, items: [{ handover_id, order_id, order_number, rider_id, rider_name, area_name, handed_at, cancelled_at, reason, cancelled_by_name }] }`, newest first, at most 500 with `truncated: true`. No customer name, phone or address.

Dates required, strict query, `VALIDATION_ERROR` 400; no session 401; no permission 403. Reuse the date-range schema and helpers of the 8.1 sales reports, `csvFile`, the existing reader connection.

Files: `pos/domain/rider-hub.ts`, `pos/persistence/rider-hub-store.ts` (or beside the sales report store if that is the local pattern), methods on the rider service, routes in `register-pos-riders.ts`. Frontend: `features/pos/rider-hub/`.

## 4. Not touched

Hand-over, receipt, Delivered, write-off, debt, Dispatcher, Riders page, day close, `runtime-grants.sql` (the runtime role already reads these tables; if one read is missing, stop and report). Left out: live map, automatic assignment, check-in and hours, km, issues, proof of delivery, points.

## 5. Acceptance

- AC-1 Cashier, Manager, Owner see the page; without `pos.rider.view` 403 and no menu entry; STATION and Kitchen never.
- AC-2 Another branch's hand-overs show nowhere.
- AC-3 Performance figures equal a hand count on test data: exactly at `due_at` is on time, one second later is late, CANCELLED and WRITTEN_OFF do not count as settled, OUT does not count.
- AC-4 Trips: a slip of three orders is one row; partly received stays "bahar hai"; an order carried from yesterday still shows on Abhi.
- AC-5 No amount and no customer contact in the new answers or the CSV; CSV guards formulas.
- AC-6 Nothing is written: no POST / PUT from the page; no row changes.
- AC-7 Screens match the two boards on test data (screenshots 1360 and 390 px); Call is a `tel:` link; tabs work by keyboard and by Back.
- AC-8 Tests: `mahir-9.3-rider-hub-postgres.test.ts`, a unit test, `Mahir93RiderHub.test.tsx`; old tests of riders, Dispatcher, navigation, permissions pass. Full suites once, by the reviewer on the final head, and again by the Master on the integration branch.

## 6. Build notes

- **Rounding (R-5).** First built rounded down, as this contract then said; the Master corrected both to the Dispatcher's nearest minute.
- **Waiting list.** `/orders/handover-candidates` needs `pos.delivery.handover` (no permission was changed). Someone with only `pos.rider.view` sees "—" in the tile and one line in place of the list, and no request is made. An order that is Done without a Ready time counts from Done. The read answers at most 50 orders; the tile then says "50+".
- **Late on Abhi** also starts when the due time passes between two reads (same rule, server's clock), so a rider turns red without a reload.
- **No open day:** the Dispatcher read answers the newest day; Abhi and the trips of a rider then name that day instead of "aaj".
- **Chakkar** lists the days of the last 92 business days. A slip carried from an earlier day is a row of its own day, not of today; on Abhi it shows with its date.
- **`truncated`** is always in the answer of `/returned` (`false` or `true`). `cancelled_by_name` is who made or asked for the cancellation, as in Item history.
- **Reused by a small extension:** the date-range schema of the 8.1 reports takes a maximum of days (default 31 as before), `useDayRange` takes a maximum, a first period and a compact form.
- **Against the boards:** the repo's cards, tables and font; the period as a card title; "Waqt par %" with one decimal (R-4; the board shows whole numbers); areas written in full ("Area 1, Area 2"); a rider's name on Karkardagi is a link; a trip out and not late says "Bahar"; a line explains the trip colours.

## 7. Review record (2026-12-24)

One independent combined QA + Security reviewer (same AI provider as the builder): **PASS WITH NOTES on 32327e65**, base main 1793aa5a; no BLOCKER or MAJOR.

- Typecheck, lint, build of both parts; backend unit 1612, frontend 2276, integration of the touched areas 186 (14 files), all passed. **The full integration suite was not run:** by the owner's word (2026-12-24 23:52) the Master runs the full suites at the merge.
- Open, small, for a follow-up: (MINOR) `TripsTab.tsx`: someone who may see riders but neither manages the day nor sees day reports (only possible with a custom role) gets an error on Chakkar, because `/api/pos/days` refuses him; fall back to the open day. (MINOR) no test fails when the SETTLED / CANCELLED filter of the performance read is removed; add a rider with only OUT orders.
- NOTES: "Dukaan par" ignores a cancelled order's return; at 390 px "Call" needs a sideways scroll; Riders and Rider hub share an icon; a Kitchen login specially given the right can read it, as on Riders.
- Not checked: live refresh in a real browser, dark mode, Chakkar and Wapas at 390 px.
