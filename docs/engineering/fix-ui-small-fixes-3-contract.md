# Small UI fixes, round 3 (faults a tester found on main)

Authority: task brief of the Master, 2027-01-01 (fault numbers of the tester's list). Same style as [round 2](fix-ui-small-fixes-2-contract.md).
Scope: frontend, display only. Branch `fix/ui-small-fixes-3`, from main `3bbff621`. Reviewer: one independent combined QA + Security agent. The Master merges.

## 1. Built (acceptance = the "now" of each row)

| No. | Screen | Now |
|---|---|---|
| 54 | Counter > Close day, "not Done yet" and "unpaid" lists | The bill's amount (`grand_total`, with the delivery charge, discount and tax), not the items total. The server already sent it in these rows (`ORDER_GRAND`), so no backend change. What blocks is unchanged. `pos/order/DayDialogs.tsx` |
| 55 | Counter > Due orders, tiles | "Unpaid bills" with the note "unpaid, Due and udhaar" (was "Due orders", "bills still due"); "Total due" has the same note. Figures unchanged. `pos/lists/DueOrders.tsx` |
| 56 | Counter > Done orders | Opens (and "Saaf karo" goes back) to the open business day's first date until tonight, with the Delivery tab's own `openingRange`; without an open day, today. Dates the user chose stay. `pos/lists/DoneOrders.tsx`, `pos/order/PosPage.tsx` |
| 57 | Registers, Cancellations | The notes say "rider ya Due". Screen, print and PDF are one component; no CSV has the note. `pos/reports/RegistersPage.tsx`, `CancellationsPage.tsx` |
| 58 | Riders > Outstanding, below 640 px | Name, phone and "2 orders · Rs …" over the whole row; the amount and the buttons under them. `pos/riders/RidersPage.tsx` |
| 59 | Delivery orders table | Narrower cell padding and rider box; a long user name wraps. A.D.T is whole without side scroll at 1366 and 1280 (at 1366 R.E.T too). `pos/lists/DeliveryOrders.tsx` |
| 60 | Dispatcher, "Ready, rider ka intezar" | The customer's name whole, on its own line. `pos/lists/Dispatcher.tsx` |
| 17 | Counter header | From 768 px the title is never cut. The tabs scroll sideways without a visible bar when they do not fit. Below 1536 px the path above the title and the user's name beside the avatar are not drawn on the Counter (the name stays in the user menu and on the Register bar); then all tabs fit at 1366 and 1280. `app/shell/Header.tsx`, `UserMenu.tsx`, `styles/index.css` |
| 21 | Kitchen screens, ticket | The name column keeps 140 px, so "Chicken" and "Manchurian" do not break beside a partly cancelled quantity ("12 → 10 ×"), which goes on two rows when it must. A longer single word still breaks. `kitchen-screen/TicketCard.tsx` |
| Phone | Counter, below 640 px | Categories are one row that scrolls sideways above the items; search and item cards use the whole width; the customer field has its own row above Reference and Order type. `pos/order/SellPanel.tsx`, `CartPanel.tsx` |
| R | Recipe and Batch recipe editor | The stock item's list hangs on the window (`position: fixed`) under its box, above it near the bottom of the window, and follows while scrolling; the table cannot cut it. Production and Wastage use the same picker. `recipes/RecipeItemPicker.tsx` |
| P | Purchase bills list | Amounts whole, with paisa ("112,500.50"; items and total up to "2,681,250.50"). The table is wider than the window at 1366 and scrolls sideways: Status, Photo and Actions are to the right. `stock/purchase-bills/PurchaseBillsPage.tsx` |

## 2. Already right on this main, not touched

39 (Adjustment / Variance reasons at 390 px: round 2, R9; seen on the screen again) and 45 (Dashboard no-access wording: round 2, R8).

## 3. Not touched

Backend, migrations, permissions, routes, money rules, dependencies, the R.E.T column's content and buttons, `DataTable`.

## 4. Tests

Changed or new: day-close blockers (bill's amount), Due tiles, Done orders after midnight, the two report notes, the waiting list's name line, the ticket's name column and quantity parts, the picker's place, the purchase bill amount columns. Layout only, which jsdom cannot see, checked in Chromium on demo data: 17, 58, 59, phone Counter. Must pass: frontend typecheck, lint, build and the full suites.

## 5. Left

- Phone header (below 768 px): as before, the title is not shown while the Counter's tabs are there.
- Sale report notes ("Baqi = rider ke paas, abhi nahi mila") also know only the rider; not in this task.
- Done orders left open over midnight keeps its dates until "Saaf karo" or until the tab is opened again (as before).
