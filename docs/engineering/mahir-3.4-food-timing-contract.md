# Mahir slice 3.4 — Food timing (item / category selling hours): contract

Status: **Approved for build** — owner OK of the Phase 3 design 2026-12-18 (PKQ-109). Design: "Menu setup design (Phase 3)" artboard "3.3 Add-ons studio + 3.4 Food timing" (https://claude.ai/artifact/8rrYQWkmxmL3CUhu3FSx8G): "Item ya poori category kis din, kis waqt bikegi"; Counter button greyed "Abhi nahi · 07:00–11:30"; "Owner / Manager phir bhi aik tap se bech sakte hain"; "Har branch ka apna waqt".
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) row "Food timing per branch".
Branch: `feat/mahir-3-menu`. Module: POS menu setup + one cart rule (an order line is refused outside its time). No price, bill, discount or payment changes; the reviewer decides whether one combined or two separate reviews apply (the override decides whether an item may be sold at all, not what it costs; if in doubt, two).

## 1. What is built

D-1 **Timing** on `menu_category` and on `menu_item` (items and deals): `sell_days smallint` (bit mask of ISO week days, bit 0 = Monday … bit 6 = Sunday; 1 … 127), `sell_from time(0)`, `sell_to time(0)` — all three NULL (= no timing, sold all the time, today's behaviour) or all three set. Minutes only (no seconds). The API shows it as `timing: { days: [1 … 7], from: "HH:MM", to: "HH:MM" } | null` (ISO days, Monday = 1, ascending, each once).
D-2 **Which timing applies**: an item's own timing if set, otherwise its category's; none = always. A deal follows its own timing (or its category's); **the parts of a deal follow the deal** (the timing of a part's item is not checked inside a deal).
D-3 **Time window**: Asia/Karachi wall clock (the server's database clock; the Counter uses its known server clock offset). `from < to`: sold on the chosen days from `from` up to (not including) `to`. `from > to`: the window crosses midnight — it belongs to the day it starts on (Fri 22:00–02:00 is Friday night up to Saturday 01:59). `from = to`: the whole of each chosen day.
D-4 **Setup** (view `menu.view`, change `menu.manage`): `timing` on category create / edit and item / deal create / edit (absent = unchanged, `null` = remove). Same menu write as every other menu change: the menu version is raised first, a `menu_audit` row (CATEGORY / ITEM) carries the timing before / after, the Counter is told live. Per branch through the row's branch (ADR-0026). Reads: the category list rows and the item / deal detail (`GET /api/pos/menu/items/:id`) carry their OWN `timing` (the item list row is unchanged).
D-5 **Selling menu** (`GET /api/pos/menu`): every item and deal carries `timing` = the timing that applies (D-2), or null. The Counter greys the button "Abhi nahi · 07:00–11:30" while outside it, recomputed every minute from its server clock offset (no reload, ADR-0021); a menu change arrives by the existing live menu version.
D-6 **Server check** on every order send (create, Pay & Send, add items; a held draft is checked when sent): an ITEM line whose item, or a DEAL line whose deal, is outside its timing now is refused `409 ITEM_OUTSIDE_TIME` with `menu_version` and `lines: [{ line_index, menu_item_id, timing }]`, nothing written — unless that line carries `sell_outside_time: true` **and** the user holds `menu.availability`. A line carrying `sell_outside_time: true` sent by a user without `menu.availability` is refused `403 FORBIDDEN` (whatever the time). Checked after `ITEM_NOT_AVAILABLE`, before `DEAL_CHOICE_INVALID`.
D-7 **Audit of the override**: a line sold outside its time with the override is marked `sold_outside_time: true` in the order audit row of the send (ORDER CREATE / ADD_LINES `lines`), with who and when as every audit row. Receipts, KDS and reports do not change.
D-8 **Permission**: no new permission. The override reuses `menu.availability` ("Switch an item or deal 'not available today' and back"), which only Owner and Manager hold by default (a Cashier does not; the Owner may grant it as today). DEFAULT (Master) — see section 6.

## 2. Not touched

Prices and price history, add-ons, deal pricing, discounts, cancellations, payments, receipts, KDS, reports, stock, data import (imports do not set timing). No database trigger re-checks timing on the order line (the override is per request; the cart check is the one rule, like the add-on rule of 3.3).

## 3. Migration

`202612310110_menu_food_timing.sql`: the three columns on `menu_category` and on `menu_item` with CHECKs (all-or-none, days 1–127, whole minutes). Runtime grants: INSERT / UPDATE of the three columns on both tables. Down refuses (changes nothing) once any category or item has a timing; otherwise drops the columns and checks.

## 4. Tests

Backend unit: the window function (same day, crossing midnight incl. Sunday → Monday, `from = to`, start inclusive / end exclusive, days), the timing input (days 1–7 once, HH:MM, strict), the cart check (outside → 409, within → ok, override with / without permission, deal follows its own timing, a part's own timing ignored, order of checks), routes through Fastify inject. Integration (real PostgreSQL, real login, shipped grants, CLI migration): category and item timing set / changed / removed (audit, menu version, unchanged = no raise, permission, branch isolation), item timing wins over the category, selling menu `timing`, order create / add items / Pay & Send outside and within (an Asia/Karachi window computed in Node, so a UTC clock would fail), override by Manager (audited) and refused for a Cashier, deal timing, DB checks, grants, Down refuses with data and up → down → up restores the schema. Old: full suites, typecheck, lint, build; migration-order tests updated.

## 5. DEFAULTS (Master)

One window per item / category (days + from / to); item timing replaces (not narrows) the category's, and an item in a timed category cannot be marked "always" on its own (remove the category timing or give the item a wider window); window start inclusive, end exclusive, minutes only; a midnight-crossing window belongs to its start day; `from = to` = whole day; the clock is the database server's Asia/Karachi time; the override is per line (`sell_outside_time`) and is audited only when it was used; reuse `menu.availability` for the override (D-8).

## 6. Questions for the owner (do not block the build)

Q-1 (D-8): the override uses the existing permission `menu.availability`. Its label in the Permissions screen still says only "Switch an item or deal 'not available today' and back"; if the Owner grants it to a Cashier, that Cashier can also sell outside timing. Should the label say so (a permission-text change needs owner OK), or should selling outside timing get its own permission?

**Answered (PKQ-116, CONFIRMED 2026-12-19):** owner picked "Wohi ijazat, naam badlo" — keep `menu.availability` for the override and change its label to: Switch an item or deal "not available today" and back; sell an item outside its food timing.
