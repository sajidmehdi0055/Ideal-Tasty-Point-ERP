# Phase 8 — Sales reports: Mahir screen list

Source: read-only review of Mahir RMS on 2026-12-22. Features only, our own words; no Mahir code, text, picture or data. Roadmap: [ERP-ROADMAP](../../engineering/ERP-ROADMAP.md) section 4a, Phase 8. Owner started the phase on 2026-12-22.

Status: screen list and design of slice 8.1 (Design artifact "Phase 8.1: Z-report, registers aur din ka pack design", https://claude.ai/artifact/UvV4BXQm2nSiVf6ceqh4xr). **Approved by the owner 2026-12-22 (PKQ-179); build contract [mahir-8.1-z-report-contract.md](../../engineering/mahir-8.1-z-report-contract.md).**

Phase 8 is read-only: no report changes an order, bill, payment or stock.

## Slices (proposal)

| Slice | Reports |
|---|---|
| 8.1 | Z-report, registers, daily pack |
| 8.2 | Sales by date, invoice, order type, shift, cashier |
| 8.3 | Item, variant, category, department |
| 8.4 | Hourly and trends |
| 8.5 | Waiter, kitchen and rider timing |
| 8.6 | Cancelled and discount reports |
| 8.7 | Menu engineering (needs recipe cost) |

## 8.1 Register summary / Z-report

| Mahir | Ours in 8.1 |
|---|---|
| Date and time range | Range of business days, ready periods |
| Shift, user | Same (shift, cashier) |
| Two slip layouts; browser or thermal view | One layout: screen, 80 mm slip, A4 / PDF |
| FBR sync filters, branch, business brand | Left out: FBR belongs to Phase 11; one branch, one brand today |
| Transactions summary: cash, credit sale, credit recovered, refund, total | "Paisa kis tarah aaya": every payment method, credit, with riders unpaid; refund apart |
| Cash in hand: opening, cash sale, credit recovered, expense, closing | Same, plus refunds, handover, counted cash and difference |
| Order type: count, share, average, amount | Same, plus items, discount, delivery, tax (covers Mahir's day closing report) |
| Payment mode summary, online sales | In the payment table; no online orders here yet |
| Cancelled: whole / part, made / un-made food | Same. Made = the line was Ready or Done when cancelled |
| Sale, discount, service, delivery, net | Same; no service charge exists here |
| Expense detail | Expenses by head |
| Pending orders | Orders not yet paid, on an open day |
| Department summary | Same: quantity, share, amount before discount and delivery |
| PDF, thermal print; send by WhatsApp | Print / PDF, slip, CSV. WhatsApp waits for PKQ-97 |

## 8.1 Registers

| Mahir | Ours in 8.1 |
|---|---|
| Date and time range, status (open / closed), user, shift | Business days, status, counter, cashier, "only with a difference" |
| Opening and closing time, user, shift, closed by, closing type | Counter, cashier, opened, closed, closed by |
| Cash, card, credit, total sale | Same |
| Opening, credit recovered, closing cash, expense, handover, received, difference | Same, plus refund, expected and counted cash, reason of a difference, review state |
| Excel, CSV, PDF, print, column choice | CSV, Print / PDF |

## 8.1 Day closing report

Per order type: invoices, amount, tax, discount, service charge, sale. Covered by the order type table of the Z-report; no screen of its own.

## 8.1 Daily pack

| Mahir | Ours in 8.1 |
|---|---|
| One report day; cards: sales, orders, average bill, delivery orders against the same weekday last week | Same |
| Table per branch: the day, same weekday last week, same date last month | Same, one branch: a row per figure, with the change in % |
| Month to date and per day | Same |
| Same dates last year, change in % | Same; empty until this software holds last year's days |

## Owner questions for 8.1 (all answered as recommended, PKQ-179)

- **Q-1** The day of the sales reports: the restaurant's business day (opening to day close, as the day report and Mahir's 9 AM to 3 AM window), or the calendar day, 12 to 12 (as the stock reports, PKQ-164)? Recommended: business day.
- **Q-2** Who sees these reports: the roles that see the day report today (`pos.report.view`: Owner, Manager, and the Accountant when 4.4 is merged)? Recommended: yes, no new permission.
- **Q-3** Is the design OK to start the code?

## Points the contract must settle

1. With one shift chosen, sales are the bills paid in that shift, and orders still unpaid or with a rider are not in it.
2. One source of figures: the statements of the day report (`report-sql.ts`) are reused; a range must equal the sum of its days.
3. A shift belongs to one business day. A closed day's figures are as at its close.
4. Department of a sold item: today's department, or the one at the time of the sale (items can move).
5. Speed over long ranges is measured (ADR-0021) before the range limit is set.

# Slice 8.2 — Sales by day, month, order type, shift, cashier, and bill

Written 2026-12-23. Status: screen list and design (Design artifact "Phase 8.2: Sale report aur bill wise list design", https://claude.ai/artifact/PomgsYUD5bgNpCwpibjbSZ). **Approved by the owner 2026-12-24 (PKQ-225); build contract [mahir-8.2-sale-report-contract.md](../../engineering/mahir-8.2-sale-report-contract.md).** Source: section 9 of the [audit](mahir-screen-audit-2026-12-20.md); Mahir was signed out, so filters and columns are to be checked against its screens before the contract.

| Mahir report | Ours in 8.2 |
|---|---|
| Date wise, date wise summary | Sale report, by "Din" |
| Monthly summary | Sale report, by "Mahina" |
| Order type wise | Sale report, by "Order type" |
| Shift wise order type | Sale report, by "Shift", with its order type table |
| Cashier wise | Sale report, by "Cashier" |
| Invoice wise, all orders | Bill wise: list, filters, total of all pages. Orders not yet paid stay in the Counter's lists (Phase 2) |
| Order type changed | Left out: the type of a placed order cannot be changed here |

One screen with one choice replaces six reports; the columns are the same in each: orders, items, discount, delivery, tax, sale, average, cash, card / JazzCash, credit, not received. CSV and Print / PDF on both screens.

Kept from 8.1 (PKQ-179): business day; `pos.report.view`; a cashier's or shift's sale is the bills paid in that shift; money with a rider is its own line; at most 31 days (by month: see Q-1).

## Owner questions for 8.2 (both answered yes, PKQ-225)

- **Q-1** By month, may the report cover up to 12 months at once? Recommended: yes; the 31-day limit stays for the rest.
- **Q-2** Is the design OK to start the code?

## Points the contract must settle

1. The figures of a day equal the day report's; a month equals the sum of its days. Twelve months cannot run the day report's statements per day: a measured way that gives the same figures is needed (ADR-0021), and any new table or migration needs the Architect.
2. Bill wise shows no customer name or phone: readers with only `pos.report.view` have no customer right.
3. Bill wise reuses the reading of the Done orders list where it can.

## 8.2 checked against Mahir's screens (2026-12-24, read only)

- Date wise: day, number of sales, amount, discount, tax, service charges, delivery charges, cash sale, card sale, grand total, profit %; a second view "by order type". Filters: range, order type, kind of date (order, payment, register, menu date).
- Shift wise order type and cashier wise: number of sales, bill amount, tax, service charges, discount, grand total. Monthly summary: per order type, returns, delivery, discount, tax, net sale.
- Invoice wise: type / table, ids, token, order and payment time, waiter, customer, payment type, bill, discount (amount, %, by whom), tax, service and delivery charges, total; filters also by customer, shift, payment status, FBR, ready / served, address, token.

Ours covers the money columns of all of them. Left out on purpose: profit % (needs recipe cost: 8.7), service charges (none here), the kind-of-date choice (business day, PKQ-179), customer and address (no customer right for report readers), FBR (Phase 11). Candidates for a later small slice: shift filter, waiter and "discount by" in Bill wise.

# Slice 8.3 — Items, sizes, categories and departments

Written 2026-12-24. Status: screen list and design (Design artifact "Phase 8.3: Item, category aur department ki sale design", https://claude.ai/artifact/Pfid2aYmkP2UUnG7zKDcPT). **Design approved by the owner 2026-12-25 (PKQ-226).** Source: read-only look at Mahir on 2026-12-24 (Item & Product Sales; Category & Department Sales).

| Mahir | Ours in 8.3 |
|---|---|
| Item & Product Sales, views: item wise, variant wise, variant summary, product wise | Item sale: "Item aur size" and "Sirf item", grouped by category, with quantity, share, average price, Rs, share |
| Order type wise variant / product | Item sale: "Order type ke hisaab se" (quantity per order type; categories by order type in Rs) |
| Day wise product sale | Item sale: "Din ke hisaab se" |
| Waiter wise product | Left to 8.5 (waiter reports) |
| Groupings by shift, size totals by category / department | Left out for now; size shows as its own column |
| Cards: quantity sold, item sales, most sold, top category | Same four, with "earned most" beside "sold most" |
| Category & Department Sales: category summary, category detail | Category aur department: "Category" (top items under each name; a category opens its items) |
| Department summary, department detail | "Department"; a department opens its items through the Item sale filter |
| Order type mix | Covered by the order type table of Item sale |
| By day | "Din ke hisaab se": departments or categories per day, Rs and quantity |
| By branch | Left out: one branch |
| Columns: quantity, % of quantity, orders, per order, amount, % of amount, before tax | Same; "before tax" left out while tax is off (shown when a tax is set: contract) |
| Filters: dates, order type, categories; Excel, PDF, print, thermal print | Range of business days (31 at most), order type, department, category, item name; CSV, Print / PDF |

Kept from 8.1 / 8.2: business day; `pos.report.view`; Rs is the items' value net of cancellations, before order discounts and delivery, so the totals equal "Items" of the Z-report and the Sale report; deals are one line and their parts are not counted again; department is the one stored on the line at the sale.

## Owner questions for 8.3 (answered 2026-12-25, PKQ-226)

Answers: Q-1 today's category, with a note on the screen; Q-2 add-ons as their own lines; Q-3 yes.

- **Q-1** Category of a sold item: the order line stores the department but not the category, so the report can only use the item's category of today; an item moved to another category later takes its old sales with it. OK for now (recommended), or store the category at the sale from now on (a migration: Architect; old sales keep today's category)?
- **Q-2** Add-ons: counted inside their item's Rs (recommended, as the bill prints them), or as lines of their own as Mahir does?
- **Q-3** Is the design OK to start the code?

## Points the contract must settle

1. One source: quantities and values come from the day report's item statement (`R4_items`) rules; totals equal 8.1's department table and 8.2's "Items" for every range and filter.
2. "Orders" of a category or department counts an order once per row, so the rows add up to more than the total; the page says so.
3. Speed over 31 days is measured (ADR-0021).

# Slice 8.4 — Sale by hour and trends

Written 2026-12-25. Status: screen list and design (Design artifact "Phase 8.4: Ghante ke hisaab se sale aur trends design", https://claude.ai/artifact/AKzHcfFrsb7Edfgoy7kvbq). **Design approved by the owner 2026-12-25 (PKQ-227).** Source: read-only look at Mahir's Hourly Sales on 2026-12-25 (views order type, trend and category with yesterday's data; item and the rest from the menus only).

| Mahir | Ours in 8.4: one page, "Ghante ke hisaab se" |
|---|---|
| Order type wise: hour, Rs per order type, total, % of net, orders | "Order type": the same, with average bill and a column chart |
| Trend against a usual day: orders and net sales now / usual, difference, %, running total "so far" | "Aam din se muqabla": the same, for one day |
| Trend, each day its own column | "Har din alag": days across, hours down, daily average |
| Category wise, item wise: hours across, darker = more | "Category" and "Item": the same, Rs or quantity; a category opens its items |
| Summary; Orders (order by order) | Left out: covered by the first view and by Bill wise |
| Branch wise | Left out: one branch |
| Cards: orders, net sales, average bill, busiest hour, busiest order type | Sale, busiest hour, the four busiest hours in a row, quietest hour |
| Dates by order / register / payment; hour from order or bill time; empty hours; clock order | Business day (PKQ-179); hour: Q-1; empty hours inside the day are shown, hours start with the first order's hour |
| Excel, PDF, print | CSV, Print / PDF |

Kept from 8.1 to 8.3: business day, also after midnight; `pos.report.view`; sale = the Sale report's sale; category and item Rs = Item sale's Rs, today's category (PKQ-226); at most 31 days.

## Owner questions for 8.4 (answered 2026-12-25, PKQ-227: the recommended ones; design OK)

- **Q-1** The hour of a sale: when the order was written (recommended; Mahir's default), or when the bill was paid?
- **Q-2** A usual day: the average of the same weekday in the four weeks before (recommended; as Mahir)?
- **Q-3** Is the design OK to start the code?

# Slice 8.5 — Waiter; kitchen and delivery time

Written 2026-12-25. Status: screen list and design (Design artifact "Phase 8.5: Waiter, kitchen aur delivery ka waqt design", https://claude.ai/artifact/Nd2144sFAVWhyZMQyqQ2w8). **Owner 2026-12-25 (PKQ-228): the limits are settings, not fixed; start.** Source: read-only look at Mahir on 2026-12-25 (Kitchen & Rider Timing with yesterday's data, its older twin Kitchen & Rider Performance, Waiter Wise).

| Mahir | Ours in 8.5 |
|---|---|
| Kitchen & Rider Timing: cards orders, average order to door, under / over a minute limit | "Kitchen aur delivery ka waqt", view "Khulasa": kitchen average, order to door, within / over the limit |
| Lines "kitchen did not mark ready", "delivered marked by / not delivered" | Two lines: orders without a Ready time, delivery orders without a Delivered time; both stay out of the averages |
| Bands of minutes (10 min) for preparing and delivered | The same two rows, six bands |
| Group by, department, category, food item, rider filters | View "Department, area, rider": kitchen time per department ticket; delivery time per area and per rider |
| Orders table: rider, token, user, customer, times per order | View "Der wale orders": orders over a chosen number of minutes, longest first; no customer name, phone or address (`pos.report.view` has no customer right) |
| Filter "over N minutes" of order to door / other stages | The same choice on the list |
| Time format HH:MM:SS; thermal print; kilometres; brand; contact | Whole minutes; CSV and Print / PDF; kilometres and contact left out |
| Kitchen & Rider Performance (older screen, same filters) | Covered by the above |
| Waiter Wise: waiter, number of sales, bill amount, tax, service charges, discount, total | "Waiter": orders, guests, sale, share, per order, per guest, discount, cancelled items; a line for orders without a waiter |
| Waiter wise product (left from 8.3) | A waiter opens Item sale filtered to that waiter |
| Rider check-in history, status dashboard, kilometres, rider and area assignment | Not here: Rider hub (9.3) and Phase 9 / 12 |

Our times: order written, all departments Ready, handed to the customer or the rider, Delivered (the Dispatcher's button), per department ticket shown and Ready. Rider "on time back" stays in the Rider hub (9.3), not repeated here.

## Owner questions for 8.5 (answered 2026-12-25, PKQ-228: both limits are settings of the Owner / Manager; start)

- **Q-1** The limit for a delivery, order written to the door: how many minutes count as on time? (Mahir shows 40 now.)
- **Q-2** The limit for a kitchen ticket: how many minutes?
- **Q-3** Is the design OK to start the code?

# Slice 8.6 — Cancellations and discounts

Written 2026-12-30. Status: screen list and design (Design artifact "Phase 8.6: Cancellations aur Discounts design", https://claude.ai/artifact/BGCLgWbQCA2ggMGrdbxB5q; copy in `docs/design/mahir-8.6/`). **Approved by the owner 2026-12-30 (PKQ-355).** Source: read-only look at Mahir on 2026-12-30 (Made Food Order, Cancelled Items, Deleted Drafts, Discount Report, Complimentary Orders).

| Mahir | Ours in 8.6 |
|---|---|
| Cancelled orders, made food / un-made food (two menu entries of one report) | "Cancellations", view "Khulasa": one report, made / not made is a filter and a table |
| Cards: orders with a cancel, items, value, made / un-made share, share of orders placed | The same figures; no comparison with the period before |
| Cancelled items: time, token, order type, whole / item, food, quantity, amount, made or not, by whom, authorised by, reason, minutes after the order | View "Items ki list": the same columns; a mark for money refunded and for a cancel after the day's close |
| Filters: dates, order type, whole / items, made or not, by, authorised by, source, reason words | Dates, order type, whole / items, made or not, by |
| "Not recorded" (made or not) | Not needed: the kitchen state is always stored |
| Customer, branch, unique id, source | Left out: no customer right for report readers; one branch; one source |
| Deleted drafts: when, what, amount, saved by, deleted by, approved by, reason | View "Deleted drafts": counter, type, items, amount, held by, deleted by, how long held. No approval or reason is asked when a held order is deleted, so none is shown |
| Discount report: total, orders, share of sales, per order; by kind, day, person, payment, order type, reason, orders | "Discounts": the same totals; by giver, approver, reason, order type, day; the list of orders |
| Kinds: offers, vouchers, bank card, points, wallet ... | Only staff discounts exist here; the others come with 9.5 after the trial |
| Complimentary orders | Filter "Sirf muft orders (100%)" |
| Tax against trade discount switch | Left out: FBR and tax are Phase 11 |

Made = the line was Ready or handed over when it was cancelled. "Khud" = the Manager or Owner did it himself; a Cashier always needs an approval (PKQ-10).

## Owner questions for 8.6 (answered 2026-12-30, PKQ-355: the day it was cancelled; design OK)

- **Q-1** The day of a cancellation: the day it was cancelled (recommended; as Mahir), or the day of the order? With the first, a cancellation made after its day was closed is seen here, marked; today no report shows it.
- **Q-2** Is the design OK to start the code?

# Slice 8.7 — Menu engineering

Written 2026-12-30. Status: screen list and design (Design artifact "Phase 8.7: Menu engineering design", https://claude.ai/artifact/4kaV5aMp55cddDMg7Wqd8S; copy in `docs/design/mahir-8.7/`). **Approved by the owner 2026-12-30 (PKQ-357): compared with its own category; design OK.** Source: read-only look at Mahir on 2026-12-30 (its report is marked beta, admins only).

| Mahir | Ours in 8.7 |
|---|---|
| Four classes per item, compared inside its category: popular = 70 % of an equal share of the units, profitable = at least the category's weighted average margin per unit | The same rule, but an item sold at a loss never counts as profitable (PKQ-358, owner 2026-12-31), and the only item of a category is "Muqabla nahi", in no class (PKQ-360). Our names: Star; Bikta hai, munafa kam; Munafa hai, bikta kam; Dono kam |
| Cards: revenue, food cost, margin, margin at risk, share of the top ten, how much is costed | Sale, food cost, profit, items and how many have no recipe |
| Matrix chart; class mix by category | A chart with one category chosen; the counts per class in the category table |
| By category: items, units, revenue, cost, margin, margin per unit, classes | "Category ke hisaab se": the same |
| By item: class, class before, sold, price, cost, margin per unit, margin and cost % | "Items ki list": the same, with the group of the period before |
| Against the period before | The group of the period before, per item |
| Filters: dates, order type, source, department, category, item, costing window, cost basis, add-ons, open orders | Dates, order type, category, group. Cost basis is settled (PKQ-185); one source; add-ons follow Item sale |
| Item without a priced recipe: unknown | "Recipe nahi", apart from the groups and the averages |

Our figures (proposal): sold and sale as Item sale (8.3: business days, net of cancellations, before order discount, delivery and tax); recipe cost each at today's average rate as the Food cost report (6.5, PKQ-185), read through a contract of Inventory; profit each = average sale price less recipe cost. An item is compared with its own category: "sells" = at least 70 % of the category's average quantity per item, "earns" = at least the category's average profit each (weighted by quantity). An item and size without a complete recipe has no profit and stands apart. A deal's cost comes from its parts. Readers: who may see sales reports **and** food cost (`pos.report.view` with `item.cost.view`: Owner and Manager, as PKQ-182); no new permission.

Reads another module's data: the Architect is required.

## Owner questions for 8.7 (answered, PKQ-357)

- **Q-1** Compare an item with its own category (recommended; as Mahir: a pizza against pizzas), or with the whole menu?
- **Q-2** Is the design OK to start the code?
