# Small UI fixes (the faults no other chat owns)

Authority: owner, Master chat, 2026-12-31 17:24 PKT (PKQ-297): leave the faults other chats fixed, the Master fixes what is left. Rows are the numbers of the Project bug lists (BUG-LIST.md, BUG-LIST-2.md, tested on main `20735f78`); each was reproduced again on main `48bb4ee8` before it was touched.
Module: shared engineering scope, frontend only. Branch `fix/ui-small-fixes`. Reviewer: one independent combined QA + Security agent. The Master merges.

## 1. Fixed (acceptance = the "should be" of each row)

| Row | Screen | Now |
|---|---|---|
| 11 | Closing Inventory, count sheet | One click on "Jama karein" saves the field just typed, then submits. A line that was not saved (server refusal, or a quantity refused on the screen) stops the submit, with its error on the line and a line under the button. What is saved and submitted is unchanged. `stock/counts/CountSheet.tsx` |
| 12 | POS setup, Bulk edit | Code and Rs columns have a fixed smallest width (Rs holds 6 digits); the Menu check sits above the grid below 1536 px, so the price is in view at 1280 and 1366. `pos/setup/BulkEditPage.tsx`, `MenuCheckPanel.tsx` |
| 14 | Kitchen demands, Send from demand | 409 `NO_STOCK_RECORD` names the item of the refused line (`details.lines[0]`: `item_id`, else `line_no` among the lines sent). `stock/demands/SendFromDemandDialog.tsx` |
| 21 | Kitchen screens | Food and Qty side by side on a 260 px card: the food text wraps inside its column; Sr# and Status columns are narrower. `kitchen-screen/TicketCard.tsx` |
| 24 | Users at 1280 | Smallest column widths fit 1158 px: all five buttons, the username and "Department screen" in view. `users/UsersPage.tsx` |
| 25 | Bulk edit, Price groups | Path "Settings > POS setup > Bulk edit / Price groups". `app/shell/breadcrumbs.ts` (two lines next to the other POS setup names) |
| 26 | Minus stock | The sentence names transfers, production and sales by recipe (ADR-0025; Mahir 5.4 contract point 7, PKQ-122). `stock/negative/MinusStockPage.tsx` |
| 28 | Phone 390 px | Catalog Settings tabs scroll sideways. `catalog-settings/CatalogSettingsPage.tsx` |
| 29 | New demand | Item gets most of the line row. `stock/demands/NewDemandDialog.tsx` |
| 36 | Business days on a phone | "Started … by …" on its own line under the date. `pos/order/DaysPage.tsx` |
| 38 | Kitchen demands, Purchase demands tabs on a phone | One line, tabs scroll sideways. `stock/demands/DemandsPage.tsx`, `stock/purchase-demands/PurchaseDemandsPage.tsx` |
| 39 | Adjustment reasons, Variance reasons on a phone | Reason at least 160 px, buttons on one line, table scrolls sideways. `stock/components/ReasonSettings.tsx` |
| 41 | Stock reports on a phone | One row of tabs that scrolls sideways (below 640 px). `stock/reports/shared.tsx` |
| 42 | Data import, Import order | Explanations shown in full. `data-import/DataImportPage.tsx` |
| 43 | Search boxes | Stock Transfers 320 px, Menu changes 300 px: the hint fits at 1366. |
| 44 | New item, Base UOM | "A picker is coming later." removed. The items feature loads no units list, so no suggestions. `items/components/ItemForm.tsx` |
| 45 | No access | Hall status, Bookings, New / Edit booking use the shared wording "You don't have access to …". `pos/bookings/*.tsx` |
| 47 | Recipe groups window | "New recipe group" beside the description; search and "Show inactive" on their own line, count under them. `catalog-settings/categories/CategoriesPanel.tsx` (embedded mode only; `recipes/RecipeGroups.tsx` not changed) |
| 50 | Kitchen screens | Black text on the Dine-in orange (7.0:1) and Takeaway green (6.1:1), Light and Dark; no new colour. `pos/order-types.ts` (`ORDER_TYPE_TEXT_COLOURS`), `kitchen-screen/TicketCard.tsx`, `KdsBoardView.tsx` |
| 52 | Kitchen screens, search | Normal border (`border-line-strong`); the box has no error state. `kitchen-screen/KdsBoardView.tsx` |
| K1 | POS setup, Menu, categories | The name keeps at least 140 px; in the 260 px panel the buttons go under it. `pos/setup/MenuPages.tsx` |

## 2. Already right on this main (not touched)

- 10: the "Kuch diya / Poora diya" radios are gone (the panel was rebuilt with payment parts, 10.4a); the Receive goods window does not move when its payment fields are used.
- 28: Stock Adjustments, Closing Inventory, Daily reconciliation, Supplier balances and Supplier payments wrap; Billing setup's table scrolls sideways.
- 40: Roles & permissions at 390 px: "New role" in view, page 390 px wide.
- 43: Goods Receiving, Kitchen demands, Prices, Add-ons, Complaints and the Stock reports: the hint fits at 1366.

## 3. Skipped (file belongs to a branch waiting for the merge)

- 43 Purchase bills (`stock/purchase-bills/`): hint about 2 px longer than the box. Purchase returns fits.
- 45 `accounts/ChecksPage.tsx`: already uses the shared wording.

## 4. Not touched

No backend, migration, API, permission or dependency. None of: `pos/lists`, `pos/riders`, `pos/pay`, `pos/reports`, `pos/order` (except `DaysPage.tsx`), `app/shell/Header.tsx`, `Toast.tsx`, `DataTable.tsx`, data-table `types.ts`, `useTableSettings.ts`, `ItemListPage.tsx`, `ItemTable.tsx`, `PricesLevelsTab.tsx`, `features/recipes`, `stock/production`, `stock/wastage`, `FoodCostPage.tsx`, `RateNotes.tsx`, `features/accounts`, `stock/purchase-bills`, `stock/purchase-returns`, `ReceiptDetailDialog.tsx`.

## 5. Tests

New or changed: count sheet (one click saves then submits; a failed save and a refused quantity do not submit), send from demand (item named), breadcrumbs (two paths), no-access titles, minus stock sentence, users column width, ticket card snapshot. Must pass: frontend typecheck, lint, build and the full frontend suite.

## 6. Left for a decision or a later fix

- Kitchen screens: white on the Delivery red is 4.2:1 and on the Car Service teal 3.8:1 (not in the bug list; same fix would do).
- Kitchen screens: a single word longer than the food column of a 260 px card (about 97 px) still breaks inside the word. More room needs the Status pill moved off the line, which changes the approved K-3 columns.
- Dashboard's no-access title is still Roman Urdu ("Aap ko Dashboard ki ijazat nahi").
