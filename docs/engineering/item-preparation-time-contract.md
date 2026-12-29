# Preparation time per menu item: build contract

Module: POS (menu setup, kitchen screen, the 8.5 timing report). Requirements: [item-preparation-time.md](../requirements/item-preparation-time.md) (PKQ-229, PKQ-233, PKQ-234). Design approved by the owner 2026-12-30 (PKQ-234): `docs/design/item-preparation-time/*.dc.html`. Branch `feat/item-preparation-time`. Section 2 (migration) is by the Architect and built; the rest is for the builder. No money, no stock. The rules of 3.6a (bulk edit) and 8.5 (timing report) hold unless changed here.

## 1. Built

1. A preparation time (whole minutes, or empty) on every item: a field in the item form (design Item), for a new and an existing item.
2. A page "Tayyari ka waqt" (design List), `/pos-setup/prep-times`, tab beside "Waqt ki hadein", `menu.manage`: all items with filters, "Sab par lagao", one Save.
3. Kitchen card: late per item, red card (design Main, 4 states).
4. The 8.5 department figures "late" and "% der" judged by the items' own times.

## 2. Data (done)

Migration `202612310710_menu_item_preparation_time.sql`, additive, rewrites no row:

- `menu_item.prep_minutes smallint NULL`, CHECK 1 to 240 (the range of the general limit), CHECK never on a deal. NULL = the general limit, `pos_setting.late_after_minutes`. Grants: INSERT and UPDATE of that column.
- `kds_ticket.prep_minutes smallint NULL` and `prep_general boolean NOT NULL DEFAULT true`: what a Ready ticket is judged by (R-6). Stamped by the trigger `kds_ticket_stamp_prep`; the runtime role cannot write them. No backend write path changes.
- Down refuses once any item or ticket has a time.

Upgrade: backup, `npm run migrate`, re-run `scripts/runtime-grants.sql` (without it every save of an item fails), then the new backend and frontend together. `erp_local` needs the owner's approval as always.

## 3. Rules

- **R-1 Late item.** A line that is still NEW is late when the minutes since the ticket reached the screen (`sent_at`, server clock) reach its limit: `minutes >= (prep_minutes ?? late_after_minutes)`. Same clock and same "limit reached" as today. Quantity and size change nothing. A deal part uses its own item's time. A later batch is its own ticket with its own clock. A line taken back is NEW again and counts from the same start.
- **R-2 Red card.** The whole card is red when at least one line is NEW and every NEW line is late. Ready and cancelled lines do not count; a partly cancelled line that is still NEW does. Only the late lines are red otherwise.
- **R-3 No item left to make** (all Ready or cancelled; such a card stays in the grid only for an unseen cancellation): not late. The red border and band of the cancellation stay as today. A CANCELLED ticket is never late.
- **R-4 Lines not loaded yet** (`lines: null`): the general limit judges the card, as today, so a late order is never hidden. With `lines_omitted` the lines shown are used.
- **R-5 Text under a line** (design): "Waqt N min"; late: "N min tha · M min upar" (M = minutes - N); Ready: "Tayyar"; cancelled: nothing. N is the limit in use, the general one too.
- **R-6 Report.** A department ticket is late when its time reached the limit of the items that were made last, that is, when its card was red at the moment it was finished. The database stamps this when the ticket becomes Ready: `prep_minutes` = the longest own time among the lines made Ready last (within 1 second of the newest: one tap writes its lines milliseconds apart), `prep_general` = one of them has no own time. Limit = `GREATEST(prep_minutes, CASE WHEN prep_general THEN <general limit> END)`.
- **R-7 Which time counts.** The card reads the item's time from the menu; the report uses the time the item had when the ticket became Ready. So entering or changing a time never changes what the report says about earlier tickets, and every ticket from before this slice stays under the general limit. The general limit stays as in 8.5 T-5: today's value for every day of the range.
  - Why not read the menu's time in the report: it re-judges the past at each menu change, and it misses the speed rule (section 6). Why not store it when the ticket is sent: a time corrected while the order is cooking would not reach the open card.
  - Trade-off: a wrong time that is corrected later does not repair the tickets already Ready.

## 4. API

No new endpoint, permission or error code.

- `prep_minutes` (`number | null`) on the item detail; optional on `POST /api/pos/menu/items` (kind ITEM) and `PATCH /api/pos/menu/items/:id`: a whole number 1 to 240, or null = remove. Anything else, or the key on a deal: 400 `VALIDATION_ERROR`. `menu.manage`; menu version, ITEM audit row and undo (Mahir 3.5) as for the other header fields: add it to `ItemHeader`, `headerSnapshot`, `writeItemUpdate`, `lockItem`, `UNDO_FIELDS.ITEM`, `CURRENT_SQL.ITEM`, and give it a name in the "Menu changes" texts. The form sends it only when it changed.
- `GET /api/pos/menu/bulk`: rows gain `prep_minutes`. `POST /api/pos/menu/bulk`: ITEM field `prep_minutes`; `expected` and `value` are a number or null. `summary` gains `prep_times`. The new page uses `kind=ITEM` and this one save, nothing else:
  - all or nothing, at most 1,000 cells; one menu write; one `BULK_EDIT` audit row with the old and new value of each cell, in the same transaction;
  - a time changed by someone else meanwhile: 409 `MENU_BULK_CHANGED`, nothing saved; the page reads again, marks those cells and keeps the other edits (as BulkEditPage does); an item of another branch: 404 `MENU_BULK_TARGET_NOT_FOUND`;
  - `ItemRecord` and its SELECT in `bulk-store.ts` need the column, and `Value`, `expectedValue` and `BulkCell` a number, else every cell reads as changed. `prep_minutes` compares as a number; a number for any other field stays refused.
- Ticket card (`GET /api/kds/board`, `/api/kds/tickets/:id`, the answers of Ready / take back, and the `KDS_TICKET` live row): each line gains `prep_minutes: number | null`, from `menu_item` in `CARD_SELECT`. `kdsLine` is strict: add it there. The screen treats a missing key (a live row written before the upgrade) as null.
- `GET /api/pos/reports/timing`: same shape. `DEPARTMENTS_SQL` uses the limit of R-6 for `over` and `share`.
- The general limit shown in the texts ("abhi 15 minute") comes from `GET /api/pos/settings`, asked only with `pos.setup`; without it the text names no number.

**Open kitchen screens.** Every new ticket carries the item's time of that moment, and every event of a ticket brings it again. A card already on screen takes a changed time at its next event or board read. This is today's rule for the general limit (pos-2 contract O-12, "not live"). A push is not built: a department screen may receive only its own tickets and spares (`STATION_TOPICS`, a security rule), and re-sending every open ticket would lock orders from a menu save.

## 5. Screens and texts

- List page: filters Category and Department (server), item name (in the page). "Sab par lagao" fills the rows shown after the filters, as unsaved edits; "badla hua" on changed rows, "aam had" on empty ones; the count and Save at the bottom. Switched-off items are listed and marked "(band)". Truncated above 1,000 items: say so, as Bulk edit does. The Bulk edit page itself gets no new column.
- A deal's form has no field.
- Report: the column "N min ya zyada" becomes "Der se tayyar". `LIMITS_NOTE`, `LATE_NOTE` and the page's `LimitsNote` say: an item with its own time is judged by it, as it was when the ticket was Ready; without one the general kitchen limit counts, today's value for every day; a ticket is late when the items made last were late. CSV column names stay; its notes change with the page.

**Places that use the general limit and stay on it:**

| Place | Why |
| --- | --- |
| Counter, Dine-in list (`DineInList.tsx`) | One order over several departments, and its row holds no items. Its line of text says "the general kitchen limit (N min)". |
| Report, "Der wale orders" with stage Kitchen | A list by minutes of whole orders; it starts at the general limit and the reader may type another. |
| Report, bands, averages, delivery limit | Not about late items. |

Riders' late times and the Dispatcher use the area's return time, not this limit: no change.

## 6. Speed (ADR-0021, 200 ms)

Measured on a copy of the 8.5 demo data (31 days, 13,430 orders, 32,635 tickets, 23 of 30 items with a time), whole "groups" answer, median of 20: today 138 to 143 ms; with the stamped columns 139 to 142 ms. Reading the lines and the menu at report time instead: 276 to 311 ms in the first form; the other query shapes tried did not bring it under the limit. No index is added.

## 7. Not touched

Orders, bills, prices, stock, the selling menu's content, Excel import and export of the menu (an import leaves the times as they are), rider times, the 8.5 summary and list, the permission catalog, `STATION_TOPICS`, dependencies.

## 8. Acceptance

- AC-1 Card: the four states of the design; one minute under and exactly at a limit; item without a time; all without a time = exactly today's behaviour; deal parts; Ready, taken back, cancelled and partly cancelled lines; no item left; lines not loaded; optimistic Ready changes the card at once; an old live row without the key.
- AC-2 Report: late agrees with the card at the moment of Ready for one tap, line by line, take back, cancellation of the last open item and hand-over; a later menu change moves nothing; a changed general limit moves the tickets it judges; with no times every figure and CSV equals 8.5 except the texts.
- AC-3 Item API: 1, 240 and null saved; 0, 241, 2.5, text and a deal refused; audit row with old and new; undo restores; a PATCH without the key leaves it.
- AC-4 Bulk: many times in one save, one audit row, one menu version; one bad cell or one stale cell saves nothing; two savers at once: one gets 409; unchanged = no write; a price cell still needs `menu.price`.
- AC-5 401; 403 without `menu.manage`; another branch's item cannot be read or written and its times never reach this branch's cards or report.
- AC-6 A new ticket sent after a change shows the new time on an open department screen without a reload.
- AC-7 Migration: `item-preparation-time-upgrade-postgres.test.ts`; `migrate:check`; reference documents up to date.
- AC-8 "groups" for 31 days under 200 ms, measured again on the built code.
- AC-9 Screens against the design (screenshots), phone width usable.
- AC-10 All old tests pass. Those most at risk: 8.5 timing and upgrade, 3.4, 3.5 and 3.6a menu tests, POS-2 orders and kitchen tests, POS-5 cancel and spare tests, `department-screen.test.tsx`, `Mahir85TimingWaiter.test.tsx`, the BulkEdit and ItemForm tests. A changed expectation is only the new key, the new texts or the new migration name.

## 9. For the owner

1. Report: a ticket had Biryani (5 min) and Pizza (20 min); Biryani came late, Pizza, the last one, was on time. Is the ticket late? DEFAULT and recommended: no, as the card, which was not wholly red. Other choice: late as soon as one item was late.
2. The Counter's Dine-in list turns red by the general limit, not by the items. DEFAULT and recommended: leave it. Other choice: its own small slice.

To tell him, no question: times count in the report from the day they are entered; earlier days stay as they are.
