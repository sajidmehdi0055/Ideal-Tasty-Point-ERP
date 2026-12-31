# Counter defects, part 2: the screens (bug list 7, 13, 15 to 20, 27, 30 to 32)

Authority: owner, chat "UI Counter", 2026-12-31 12:36 (PKQ-377); bug list of the chat "Bugs" on main 20735f78. One combined reviewer. Independent of `fix/counter-bugs-1`. The Master merges.
Module: POS, plus the shared header and toast. No migration, route, permission or dependency; one more read-only field (`bill_total` in a customer's order history).

| No. | Fix |
|---|---|
| 7 | History (Pichle orders) shows the bill's amount, from the same SQL as every order list (`ORDER_GRAND`), not the items without delivery charge |
| 13 | Rider aur area: the area and charge of orders still in the kitchen come from the order list (`state=IN_KITCHEN`); the window is wide, its button one line |
| 15 | "Manager approval needed" stands under the discount; SUB TOTAL stays on one line in its box |
| 16 | The picked customer's whole name above the field, his phone in it; "Token / Car no." fits; the rider's name and "Choose area" fit |
| 17 | Header: the page path is clipped, never behind the tabs; below 1536 px the tabs are smaller, all in view at 1366 px |
| 18 | Dispatcher card: the six times in two rows of three |
| 19 | Expense List: medium window, "Ghalat hai — wapas karein" on one line in its button |
| 20 | Riders: names tabs that exist |
| 27 | Register Detail: medium window, amounts of 100,000 and more fit |
| 30 | Cart line of a deal or an item with add-ons: the whole name, the choices under it. A plain item stays one row (UI Counter 1) |
| 31 | Counter messages at the bottom left, over the day text (bottom right while no day is open, because "Start day" is there); a success message lets clicks through (its close button does not), errors stay clickable. On a phone at the top, as before |
| 32 | "Marzi se, jitne chahein" for add-ons without limits; "Kam se kam 2" with only a minimum |
| 28 (Riders, My shift) | Phone: the four tabs of Riders wrap; My shift's buttons already did; a sum of 1,000,000 and more stays in its box |
| 33 | Done orders: the filters are closed at first; "Filters" opens them |
| 34 | Delivery card "Rider: —": gone with the new Delivery table of UI Counter 5 (its row shows and changes the planned rider). Nothing to do |
| 35 | Dispatcher card: the whole address on its own line under customer and area |
| 51 | Phone and tablet below 768 px: each row of Rider aur area stacks (order, customer, rider, buttons); Register Detail fits (also over the New order page, whose search box and send buttons made the page wider than the phone), a long cash account text goes under its amount |

Not changed: any price, total, payment or permission. Known and left (slice 12 of `POS-ORDER-LISTS-PLAN`): below 1366 px the last tab needs a scroll; on a phone narrower than 390 px the New order page is up to 28 px too wide; amounts of a million and more in Register Detail on a wide screen and very long names (over about 27 letters) are still cut. Until `fix/counter-bugs-1` is merged too, an order cancelled whole still shows its delivery charge in History (with its "Cancelled" mark).
Done when: typecheck, lint, builds; `mahir-1.2` integration; the frontend suite; screenshots at 1366 and 1280 px, light and dark; combined review PASS on the exact commit.

Review record: round 1 on 253e8c18 PASS WITH NOTES (no BLOCKER, no MAJOR). Fixed after it: the last digits of a phone cut in its field, the last tab cut at 1440 px, an old area shown again after a correction in the kitchen, an error message over "Start day".

Round 2 (rows 28, 33, 34, 35, 51; main 48bb4ee8 merged in): one combined reviewer. 5912c8db FAIL (a red test; on a phone the windows were 465 px wide over the New order page), fixed; **PASS WITH NOTES on exactly 91a16910**, full frontend suite there 228 files, 3016 tests passed. Left for slice 12: phones of 360 px; at 390 px the menu tiles stick out 10 px of their card and the search hint is cut.
