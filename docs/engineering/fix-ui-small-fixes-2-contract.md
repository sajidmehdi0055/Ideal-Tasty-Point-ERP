# Small UI fixes, round 2 (the faults no other chat owns)

Authority: owner, Master chat, 2026-12-31 17:24 PKT (PKQ-297: the Master fixes the faults that are left) and 2027-01-01 13:03 PKT (PKQ-302: on the kitchen card the Status mark moves to the time line). Same style as round 1, [fix-ui-small-fixes-contract.md](fix-ui-small-fixes-contract.md).
Module: shared engineering scope, frontend only, plus two documents (R10, R11). Branch `fix/ui-small-fixes-2`, from main `56b27e13`; every row was reproduced on that main before it was touched. Reviewer: one independent combined QA + Security agent. The Master merges.

## 1. Fixed (acceptance = the "should be" of each row)

| Row | Screen | Now |
|---|---|---|
| R1 | Kitchen screens, ticket | Columns Sr# · Food · Qty. Each line's Status pill stands on the line's second row, after its time ("Waqt …"); when both do not fit (a late line on a 260 px card) the pill takes a row of its own. Colours, meaning, press / tap and accessible names unchanged. On a 260 px card "Chicken", "Manchurian", "Shawarma" no longer break inside the word; quantity stays on the name's row. `kitchen-screen/TicketCard.tsx` |
| R1 | Kitchen screens, colours | Black text on the Delivery red (5.0:1; white was 4.2:1) and the Car Service teal (5.5:1; white was 3.8:1), Light and Dark, card header and order-type tabs. The timer chip of those two headers is lighter (`bg-white/25`: 6.8:1 and 7.9:1), because a darker chip under black text is 3.8:1 and 4.2:1. In Dark the Processing and Ready pills have black text (their blue and green are light colours there; white was about 2:1). No new colour or token. `pos/order-types.ts` (`ORDER_TYPE_TEXT_COLOURS`, new `ORDER_TYPE_CHIP_COLOURS`), `TicketCard.tsx` |
| R2 | Recipes, Batch recipes, editor | Stock item column at least 288 px (was 240); the type badge stands under the box, so the box keeps the column's width: "Lemon-Lime Soda 1.5 Litre · ITM-000046" is shown whole at 1366 and 1280. The box has the whole text as its tooltip for a still longer name. `recipes/RecipeEditorPage.tsx`, `RecipeItemPicker.tsx` (new optional `badgeBelow`; Production and Wastage use the picker as before, plus the tooltip) |
| R3 | Wastage, list | The Manzoor / Rad column is pinned to the right edge (the data-table `pin: 'right'` of Item Master) and wide enough for both buttons; Rs column 152 px ("≈ Rs 363,435.28" whole); Status 96 px ("Manzoor" whole). `stock/wastage/WastagePage.tsx` |
| R4 | Production, "Asal output unit" | The unit select is at least 112 px and never squeezed by the quantity; the four fields of the row are 1 / 1 / 0.7 / 1.3 parts wide (they were equal): "Kitna banana hai", only a number, gives room to the output and its unit, and the place and "Tayyar cheez" keep their old width. `stock/production/ProductionForm.tsx` |
| R5 | Receipt window (Goods Receiving, Purchase bills, Average cost history: one component) | No forced table width (was 540 px + 100 px per extra column). The item name and its pack wrap in a column of at least 176 px; figures keep one line. #, item, packs, in stock, returned and rate are in view in the 596 px box; the money columns to the right scroll sideways. `stock/receiving/ReceiptDetailDialog.tsx` |
| R6 | Purchase bills, search | 300 px (was 260): the hint fits. `stock/purchase-bills/PurchaseBillsPage.tsx` |
| R7 | Closing Inventory, count sheet | With "Sirf jo abhi nahi likhe" ticked, a line that is not saved (refused on the screen or by the server) stays in the list with its error. What is saved and submitted is unchanged. `stock/counts/CountSheet.tsx` |
| R8 | Dashboard, no access | "You don't have access to the Dashboard" with the shared permission sentence (`NO_PERMISSION_MESSAGE`). `dashboard/DashboardPage.tsx` |
| R9 | Adjustment reasons, Variance reasons on a phone | Below 640 px the row's buttons stand under the reason's name and the table has four columns; from 640 px up nothing changes. `stock/components/ReasonSettings.tsx` |
| R10 | `backend/README.md` | "Upgrading to 0850 / 0860 / 0870": grants again (else "Due" fails); 0850 forward-only once a chart of accounts exists, so 0830's Down cannot be reached either (said at the 10.4b note too); when the Downs of 0850 and 0860 refuse because of data (read in the migration files); rebuild the VPS live copy. The other facts are from CURRENT-HANDOFF, "Fifth joint merge". |
| R11 | `docs/engineering/OWNER-QUESTIONS.md` | PKQ-298 and PKQ-299 answered; PKQ-300, 301, 302 added. |

## 2. Already right / skipped

None: every row was still wrong on main `56b27e13`.

## 3. Not touched

No backend code, migration, API, permission or dependency. The Counter's order-type buttons (`pos/order/CartPanel.tsx`: white text, unchanged). `DataTable.tsx`, data-table `types.ts`, `Table.tsx`, `styles/index.css`. Wastage's entry form, Production's lists and lines, the recipe editor's other columns. CURRENT-HANDOFF.md.

## 4. Tests

New or changed: ticket card snapshot and card tests (status after the time on the second row, black on the Delivery red, chip colours, Dark text of the pill), preparation-time card test (time row), count sheet (two tests: a refused and a server-failed counted line stay visible under the tick), reasons on a phone, dashboard no-access wording, recipe editor (column, badge under the box, tooltip), wastage (pinned column), production (unit width), receipt lines (no forced width, item cell wraps). R6 has no test (a width only): seen on the screen. Must pass: frontend typecheck, lint, build and the full frontend suite.

## 5. Left for a decision or a later fix

- Kitchen screens: the header row of a card no longer has a "Status" title (the pill has no column of its own now).
- Kitchen screens: known, not changed: the Ready pill in Light is 2.56:1, because a Ready line is drawn at 60 % strength.
- Kitchen screens: the order-type tabs that are not chosen are drawn at 85 % strength. That leaves the Delivery tab at about 4.3:1 (Light) and 3.8:1 (Dark), Car Service at 4.3:1 in Dark and Market Delivery at about 4.0:1 in Light. Full strength for every tab would fix it, but changes how the chosen tab stands out.
- Kitchen screens: the ✓ circle of the Ready list (white on the light green in Dark) and the "All orders" tab in Dark (white on `action`, about 4.6:1) were not changed.
- Kitchen screens, 260 px card: "Items" in the card's foot is cut by a few pixels, and a long title ("Car Service 2") is cut with "…" once the timer shows minutes. Both were so before.
- Recipe editor: a name longer than about 37 letters is still cut in the box (a text box cannot wrap); the tooltip shows it.
- Wastage list: the Jagah (place) column is cut ("Main St…") when the table is narrower than its columns; it scrolls sideways.
- Purchase bills list at 1366: Items, Tax and Kiraya amounts are cut ("670,2…").
