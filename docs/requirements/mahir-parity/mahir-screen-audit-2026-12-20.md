# Mahir RMS screen audit, 2026-12-20: every menu screen against our ERP

- Status: **Inventory (source evidence), not requirements.** It refreshes the module table in [README.md](README.md) (review of 2026-12-17) at screen level. A screen listed here is built only when its phase and slice in ERP-ROADMAP section 4a say so; the "not in the roadmap" items in section 11 need an owner decision.
- Source: read-only review of the restaurant's own Mahir RMS account (app.mahirrms.com, version 2.134), 2026-12-20. The owner signed in himself in the Claude browser pane and asked for the review (owner instruction recorded in OWNER-QUESTIONS.md, PKQ-153). Every link of the menus was opened (about 250); filters, table columns, tabs and buttons were read. Nothing was saved or changed in Mahir.
- Rule (parity decision 2026-12-17): features only. No Mahir code, name, logo, help text or images; no customer, staff or supplier names or numbers from Mahir in this repository. The descriptions below are our own words.
- "Ours" is main at d89f3f3 (2026-12-20), read from CURRENT-HANDOFF.md, the contracts and the generated reference. The two programs were not run side by side.
- Owner's copy in Roman Urdu: Claude Doc "Mahir RMS: mukammal feature list aur hamara kaam" (https://claude.ai/artifact/TvBUYB4BHhF5jGkcKtCmjV).

Status words: **Done** = on main. **Partial** = works, but some of Mahir's screen is missing. **Open** = not built; phase or slice named. **Not in roadmap** = no place in ERP-ROADMAP yet.

## 1. Summary

| Mahir area | Screens (about) | Ours |
|---|---|---|
| Home / dashboard | 1 (16 cards) | Open (Phase 12, DASH-1) |
| POS and order lists | 1 screen, about 14 tabs | Done (Phases 1, 2) |
| Kitchen (menu setup) and KDS | 2 screens, 9 tabs | Done (Phases 2, 3) except QR menu and AI menu reader |
| Inventory: entry screens | 35 | Mostly done; slices 4.4 to 4.7 open |
| Inventory: reports | 35 | Mostly open (Phase 6) |
| Staff | 1 (3 tabs) | Open (Phase 11) |
| Accounting | 55 | Open (Phase 10) |
| Reports (sales, rider, customer, discount) | 65 | Open (Phases 8, 9); only the day report and the order lists exist |
| Options and user menu | 62 | Little built; most open (Phases 7, 9, 11) |
| AI and add-ons | 6 | Open (Phase 12; AI needs a new decision, ADR-0013) |

## 2. Home and dashboard

One date filter (start / end time; four date kinds: order, payment, register, order-menu date) and 16 summary cards.

| Mahir | Shows | Ours |
|---|---|---|
| Order Type Summary (done) | Per order type: subtotal, discount, tax, count, average, revenue | Partial: day report |
| Order Type Summary (running) | Open orders: count, revenue | Partial: Orders board |
| Register Summary | Cash, credit, recovered, refund, expenses, handover, closing cash | Partial: day and shift report |
| Credit Summary | Recovered and still owed | Partial: Due orders |
| Payment Mode Summary | Count and amount per method | Done (day report) |
| Order Source Summary | POS, tablet, website | Open (Phase 12) |
| Sales Summary | Orders, sales, discount | Done (day report) |
| Waiter Order Summary, Waiter App Summary | Per waiter | Open (Phase 8) |
| Category Wise Sale, Department Wise Sale | Quantity, amount, % | Partial: day report items and departments |
| Cancelled Order Summary | Per order type | Done (day report) |
| Due Order Summary | Credit accounts | Done (Due orders) |
| Lost Business | Lost sales | Open (Phase 8) |
| Wasted / Refused Food | Food, quantity, cost, lost revenue | Partial: Wastage page |
| Due Purchase Summary | Owed per supplier | Open (slice 4.4) |
| Add-ons (4, paid) | Offline mode, owner app and two more | Open (Phase 12) |
| What's new | Release notes | Not in roadmap |

## 3. POS and order lists

| Mahir | What | Ours |
|---|---|---|
| New Order: menu | Item cards, switches for images and categories, item search | Done; item pictures open (PKQ-54) |
| Order type | Dine-In, Take-Away, Delivery, Third Party, Car Service | Done; Market Delivery in place of Third Party (PKQ-98) |
| Customer | Pick, add, address, area, delivery charges; first / last order, order count | Done (1.2, 1.11) |
| Waiter, table, branch | Selects | Waiter and table done (1.4); branch select open |
| Reference / token / car no | One field | Done (1.3) |
| Remarks, food note | Ready notes; kitchen and bill remarks | Done (1.5) |
| Discount | Popup with manager password | Done (1.8) |
| Quick Order, Place & Print, Place Order | Three ways to send | Done (1.7) |
| Draft | Hold an order | Done (1.6) |
| Tabs: Cancelled, Draft, All, type-wise lists | Order lists | Done (Phase 2) |
| Done Orders | Filters, Excel / PDF, edit, refund, KOT again, item history | Done; Mark unpaid not built (PKQ-132) |
| Due Orders | Credit orders | Done (2.5) |
| Dine In List, Delivery List, Dispatcher | Tables, deliveries, rider timings | Done (2.6 to 2.8) |
| Popups: make payment, print bill, order edit, order detail, order history, cancel order, item void reason, bill detail, edit discount | Work on an order | Done (POS-3, POS-5, Phase 2); popups not opened in this review |
| Day / Shift Close | Pre-flight checks, close all registers, manager override, stock consumption booked at close | Done; stock part differs (ours reduces stock on Ready, PKQ-100) |
| Cash Handover | Open registers, authorising person | Done (1.10) |
| Check Voucher | Check a discount voucher | Open (Phase 9) |
| Search the menu | Find a screen or report by name | Not in roadmap |

## 4. Kitchen (menu setup) and KDS

| Mahir | What | Ours |
|---|---|---|
| Overview | Menu summary | Partial: Menu check (3.6a) |
| Food Items | Items, bulk edit of category and not-for-sale, bulk delete | Done (POS-1, 3.6a); we switch off, never delete |
| Food Variant | Sizes | Done (3.1) |
| Food Category | Categories, colour | Done (3.1) |
| Food Department | Departments | Done (POS-1) |
| Food Addons, Add-ons Studio | Add-ons and group rules | Done (POS-1, 3.3) |
| AI Menu Reader | Reads a menu picture | Open (AI removed, ADR-0013) |
| Order Notes | Ready notes | Done (1.5) |
| Deal wizard, food timing, menu changes with undo | — | Done (3.2, 3.4, 3.5) |
| Selling Price Group | Price per order type, import / export, bulk update | Done (3.6b, 3.6c, 3.7) |
| Food language, addon language | Urdu names, translate button | Partial: Urdu names exist; no separate screen, no translate |
| QR food menu | Link, QR download, print | Open (3.8, after the trial) |
| KDS | Order-type tabs, cards, timers, cumulative item totals | Done (2.1) |
| Assign kitchen | User to kitchen | Done (STATION login per department, ADR-0023) |

## 5. Inventory: entry screens

Mahir's Inventory menu has three parts: management / entry points, inventory reports, raw material / direct ingredient sale.

| Mahir | What | Ours |
|---|---|---|
| Ingredients Management | Tabs: overview, ingredients, categories, units; bulk edit | Done (items, categories, units, 4.1) |
| Add Purchase | Supplier, status (received / pending / ordered), discount, tax, payment, document, product import, cost centre | Done (goods receiving + bill, 4.2); no cost centre, no file import of lines |
| Add Purchase Demand | Item, quantity, unit, note | Done (4.3) |
| Add Purchase Order | Supplier, shipping status, discount, tax | Done (S-06, 4.3); no shipping status |
| Add Purchase Return | Supplier, items, quantity, price | Done (4.3) |
| Suppliers, Supplier Category | List, category, opening balance and terms | Suppliers done; category not in roadmap; opening balance 4.4 |
| Supplier Payment | Per invoice; method, account, document | Open (4.4, owner questions Q-1 to Q-7 of the 4.4 screen list) |
| Add Stock Issuance, Issuance Demand | Department to department; pending / in transit / completed | Partial: transfers and kitchen demands do this; Mahir naming and status in 4.5 |
| Add Stock Adjustment, Department Adjustment | Reason list (about 19), document, import | Partial: adjustment with a typed reason; reason list 4.6 |
| Add Closing Inventory, list | Department; type normal / abnormal | Partial: daily blind counts (ADR-0019); closing inventory 4.7 |
| Stock Reconciliation | Per business day and department; draft / posted; blind count; variance reasons | Partial: count and finalise; this screen 4.7 |
| Add Ingredient Wastage, Department Wastage | Wastage of stock | Done (5.5) |
| Expiry Labels | Made date, expiry date, item, quantity | Done (5.6) |
| Add Production, Department Production | Product, quantity, waste units, production cost (fixed / percent / per unit), finalize | Done (5.4); no waste units or production cost type |
| Add Raw Production, Department Raw Production | One raw item into several outputs | Done (5.4 manual mode) |
| Add Food Recipe, Recipe Groups, Food Recipe Detail | Recipe, groups, estimated cost | Done (RCP-1, 5.1, 5.2) |
| Add Ingredient Recipe / detail | Batch recipe | Done (5.3) |
| Add Food Wastage | Made food wasted; reason; amount recovered | Done (5.5); no amount recovered |
| Standing orders | Repeating order on chosen weekdays | Open (4.4 Q-7) |
| Supplier price lists | Agreed price per supplier and item, dated | Open (4.4 Q-6) |
| Catch weight items | Bought by weight, handled in pieces | Not in roadmap |
| How inventory flows | Chart from demand to paid supplier, approval chains | Not in roadmap |
| Raw material / direct ingredient sale, Sell Report | Selling stock items directly | Not in roadmap |

## 6. Inventory: reports

These are the facts for Phase 6. They replace the proposal columns of `6-inventory-reports.md` on branch `feat/mahir-6-inventory-reports`, which was written before this review.

| Mahir | Shows | Ours |
|---|---|---|
| Stock Report | One table with column groups opening, in, out, closing, used, ideal, variance; more than 15 filters (department, category, made-in-production, unit type, zero stock, report type default / department wise / current stock only / with amount only, counting and variance methods, price method); Excel, print | Open (Phase 6) |
| Stock Report (default purchase price) | The same at the default price | Open (Phase 6) |
| Stock Report For Value | Quantity, unit cost, value per item and location; as of a day end; option to add all-time sold / transferred / adjusted | Partial: value on the items list (4.1) |
| Daily Stock Movement | Per day, in money: opening + purchases − sales − adjustments − transfers − returns = expected, against the closing value, with the unexplained rest; second "working sheet" view; Excel, PDF | Open (Phase 6) |
| Daily Variance | Per item: used by count against ideal by recipes; one day or up to 31; report types default / department wise / ideal vs actual cost; options for opening, several days, items not counted | Open (Phase 6 / 4.7) |
| Ingredient Usage | Per ingredient: recipe need, booked at day close, difference, counted, count variance, cost | Partial: Sales usage (quantities only) |
| Average Cost History | Previous and new average, quantities, unit cost, location, user | Partial: per item (4.1); no list across items |
| Purchase Demand Sheet | What to buy, per supplier, chosen columns | Done (Reorder list, 4.1 / 4.3) |
| Low Stock | Alert, reorder, max, stock in hand; product level or location level | Done (Reorder list); levels per location not built (4.1 Q-4) |
| Demand Forecasting | Need for a number of days from consumption or issuance | Open (6.6, after the trial) |
| Total Estimated Consumption, Daily Inventory Report | Consumption by recipe per food item or ingredient; thermal print | Open (Phase 6) |
| Stock Need To Be Issued | What still has to be issued | Open (4.5) |
| Department Issuance Status | Issued, consumed or not | Open (4.5) |
| Food Cost | Per menu item, size and deal: recipe cost at today's ingredient prices (now, average, min, max within a costing window), menu price, food cost %, margin, target % | Open (Phase 6); it is a price list, not a sales report |
| Ingredient Wise Food Recipe Detail | Which recipes use an ingredient | Open (Phase 6) |
| Food Wastage Report, Item Wise Food Wastage | Lists of wasted food | Partial: wastage list and CSV (5.5) |
| Purchase: invoice wise, item wise, supplier wise items, date wise | Four purchase reports | Partial: Purchase bills list (4.2) |
| Purchase demand, return and order reports | Lists | Done (4.3) |
| Supplier price comparison | Rates of an item per supplier, cheapest first | Partial: rate comparison (S-03); extension in 4.4 |
| Stock transfer, transfer demand, issuance, adjustment lists | Invoice wise / product wise / summary, group by | Partial: lists exist; no product-wise summary |
| Production reports (4) | Invoice wise, product wise, summary | Partial: production list (5.4) |

## 7. Staff

| Mahir | What | Ours |
|---|---|---|
| Employee list, user groups, employee positions | Staff records | Open (Phase 11); the screen's content did not load in this review |
| Users (under Options) | Login, status, can print, last login, IP, locks, devices and sessions | Partial: users and login done (ADR-0014); devices and sessions screen Phase 7 |

## 8. Accounting

All of it is Phase 10 (PKQ-95 DEFAULT), except where noted.

| Mahir | What | Ours |
|---|---|---|
| Accounts entry | Seven voucher kinds (journal, expense, income, debit, credit, vendor payment, contra), voucher approval, chart of accounts | Open |
| New journal entry screen | Account, remarks, debit, credit, cost centre, attachment; keyboard driven | Open |
| Chart of accounts | Add, hierarchy, table, report; head type and level | Open |
| Cost centres; organizations and their reports | Per branch; head office tree | Open |
| Opening balances | Accounts, suppliers, customers; cut-over day | Partial: customer opening balance (PKQ-34); suppliers 4.4 |
| Fiscal years, assets | Open / close / lock; assets | Open |
| Expense reports | Date wise, head wise, search wise | Partial: counter Expense List (1.10) |
| Vouchers | Approved, pending, approvals | Open |
| Post-dated cheques, maturity report | Received / issued, status | Open |
| Cash custody, auto balance transfer | Moving cash; branch to head office rule | Open |
| Third-party settlements | Payouts of delivery companies | Not in roadmap (no third party, PKQ-98) |
| Activity reports | Daily, cash, bank, general; cash / bank balance | Open |
| Books | Cash book, bank book, general ledger, ledger, transaction list | Open |
| Trial balance (four layouts), balance sheet, profit and loss, cash flow | Statements | Open |
| Supplier statement, supplier payments, purchase payment report | Supplier account | Open (4.4) |
| Receivables, payables, payable aging, trade creditors / debtors | — | Partial: customer credit (Due orders); suppliers 4.4; aging Phase 10 |
| How accounts flow | Chart from voucher to books | Not in roadmap |

## 9. Reports

About 65 reports. Nearly every one has the four date kinds of the dashboard and Excel / PDF / print.

| Group | Mahir reports | Ours |
|---|---|---|
| Register and day | Register summary / Z-report (two layouts, FBR sync filters), registers, day closing report, daily ops pack (daily, month to date, vs last year) | Partial: day report and shift report (POS-5); the rest Phase 8 |
| Sales | Date wise, date wise summary, invoice wise, all orders, order type wise, monthly summary, shift wise order type, cashier wise, order type changed | Partial: Done orders list with filters and CSV; the rest Phase 8 |
| Item and product | Item wise, day wise item, variant wise (+ summary), order type wise variant, product wise, day wise product, order type wise product, waiter wise product | Partial: item sales in the day report; the rest Phase 8 |
| Category and department | Category wise, department wise, department summary | Open (Phase 8) |
| Menu engineering | Popularity against profit, with graphs | Open (Phase 8) |
| Hourly | Hourly sales, trends, tracking, by category, by item | Open (Phase 8) |
| Waiter | Waiter wise | Open (Phase 8) |
| Kitchen and rider | Performance, timing, check-in / out history, status dashboard, KMs (+ monthly), rider wise grouping, assign rider and areas (+ report), area wise grouping | Partial: Dispatcher timings (2.8); reports Phases 8, 9 |
| Customer | Customer wise (+ summary), order history, top customers, levels, reviews | Partial: last orders of a customer (1.2); the rest Phase 9 |
| Due | Care-of wise, customer wise, staff wise, order type wise, customer summary, due order paid | Partial: Due orders (2.5) |
| Cancelled | Made food, un-made food, cancelled items, deleted drafts | Partial: Cancelled list and day report; reports Phase 8 |
| Discounts and offers | Banking discount, offers, discount report, voucher redemptions, discounted orders, complimentary orders | Partial: discounts in the day report; the rest Phases 8, 9 |

## 10. Options, settings and the user menu

| Mahir | What | Ours |
|---|---|---|
| Branches | Branch list | Partial: branch in the database (ADR-0026), no screen |
| Delivery zones | Zone drawn on a map | Open (Phases 9 / 12) |
| App settings | Customer app and website; free delivery | Open (Phase 12) |
| Approval settings | Who signs what, chains, stand-in while away | Partial: our approvals are fixed to Owner / Manager; chains not in roadmap |
| Table category, table list, assign table | Floors, capacity, split, merge | Partial: table list (POS-1); the rest Phase 9 |
| Reservations, reservation status | Types (à la carte, hi-tea, buffet, event), advance | Open (Phase 9) |
| Customer complaints | Status, priority | Open (Phase 9) |
| Banking discounts | Bank card discounts | Open (Phase 9) |
| Rider points, rider tracking | Points; live position | Open (Phases 9 / 12) |
| Audit: activity, customer order audit, activity log, day close log | Who did what | Partial: audit tables exist; only Menu changes has a screen; Phase 11 |
| My profile | Default order type, default page, receipt printer, default waiter | Partial: change password, theme |
| Settings | 30 tabs, over 1,100 fields: business, branch, rider, accounts, vouchers, payment options, printer, tax, product, contact, sale, POS, enter press, tablet, register, cashier, purchaser, purchases, dashboard, system, prefixes, email, SMS, POS style, custom labels, show / hide columns, POS input fields, modules, optional setting, reward points | Partial: a few settings (tax, receipt text, car service, expiry label); Phase 11. Only the tab names were read |
| Printers | Printer list | Open (Phase 11) |
| My wallet | Wallet | Open (Phase 9) |
| Customers | Filters by status, segment, level, orders, spend | Partial: customers, address book, blacklist, credit |
| Customer groups, loyalty program, customer levels, membership cards | Group price, points, levels, cards | Open (Phase 9) |
| Third-party customers, integrations, mapping ids | Delivery companies, webhooks | Not in roadmap (PKQ-98) |
| Supplier category, transfer vendor settings | Categories; between branches | Not in roadmap |
| Tax rates, payment method, banks, delivery charges | Lists | Done (one tax rate; POS-3, 1.9, POS-4) |
| Shift, active shift | Shift lists | Done (POS-3) |
| Mobile id | Mobile devices | Open (Phase 12) |
| Rider hub | 11 tabs: board, assignment, live map, runs, returned, hand-ins, issues, performance, points, check-ins, settings | Partial: riders, hand-over, receipt, Dispatcher (POS-4, 2.8); the rest Phase 9 |
| Areas, sub areas | Distance, delivery and rider charges, time; bulk change | Partial: areas with charge and return time (POS-4); sub areas not in roadmap |
| Discounts, offers, discount vouchers | Automatic rules, offers, vouchers | Open (Phase 9) |
| Users, roles, assign role | Rights in 37 groups; roles; role per user | Partial: 7 roles and 92 permission codes (ADR-0015); Phase 7 |
| Invoice scheme | Bill numbering | Open (Phase 11) |
| Notification templates | WhatsApp / SMS / email | Open (Phase 11; PKQ-97 open) |
| Import samples | Menu, units, ingredients, opening stock, recipes, customers, areas, vouchers | Partial: the first five (ADR-0017, 3.7, 5.2) |
| AI chat, AI menu reader | — | Open (Phase 12; new decision needed, ADR-0013) |
| Help assistant, "how this works" on each report | Answers from the guide | Not in roadmap |
| Offline mode (paid add-on) | POS without internet | Different by design: local server first (ADR-0022) |
| Owner, rider, waiter, customer apps; tablet | Seen in the rights list | Open (Phase 12, PKQ-94) |

## 11. In Mahir, not in our roadmap (owner decision needed)

1. Raw material / direct ingredient sale and its sell report.
2. Catch weight items.
3. Supplier category.
4. Sub areas with their own charges.
5. Approval settings: chains and a stand-in approver.
6. Third-party settlements and integrations (only if third-party orders come, PKQ-98).
7. Search the menu (find a screen by name).
8. Help assistant and "how this works" on each report.
9. "How inventory flows" and "how accounts flow" charts.
10. What's new list.

## 12. Where we differ on purpose (owner decisions)

| Topic | Mahir | Ours | Decision |
|---|---|---|---|
| When stock goes down | At day close | When the order is Ready | PKQ-100 |
| Recipe change | Direct | After Owner approval | PKQ-89 |
| Refund | Direct | 7-day limit, per payment part, with approval | PKQ-90 |
| Third-party orders | Delivery companies | Market Delivery for credit customers | PKQ-98 |
| Wastage | Stock down at entry | Stock down at approval | PKQ-111 |
| Delete | Bulk and permanent delete | Nothing deleted, only switched off | AGENTS.md guardrail 7 |
| Without internet | Paid add-on | Runs on the restaurant's own PC | ADR-0022 |

## 13. Not seen in this review

- POS popups (payment, order edit, cancel): they need an order; none was created.
- Settings: only the 30 tab names, not the fields.
- Roles: only the 37 group names, not each right.
- Staff: the screen's content did not load.
- Reports whose data loads after "Show": filters read; columns only where the page listed them.
- AI chat: not opened (opening may start a chat).
- "Add" forms behind buttons (new item, new offer, new customer): not all opened.
- The second software the owner mentioned: not seen yet.
