# Owner / Manager dashboard: what big restaurant software shows, and in what order

Prepared for: Ideal Tasty Point ERP (one branch in Karachi; 3–5 POS counters; takeaway, dine-in, delivery with riders; department kitchen screens; store and inventory; purchaser app; recipes; customer credit).
Research date: 14 Dec 2026. Web research only (official help centres first, then product pages and app-store pages). Everything is paraphrased; sources are linked under each product.

**Why this report.** On 14 Dec 2026, in the dashboard question form, the owner typed: "oline ja kr bry softwears ko dekho aor report bnao k kayakya hota ha aor kis trteeb say hota ha phir plan kren gay" (look online at the big software, report what they contain and in what order, then we plan). In the same form he picked all four dashboard groups (PKQ-81: today's sales live; cash and riders; approvals and alerts; charts day / week / month) and the timing "after POS-6, before the store trial" (PKQ-82). This report is the input for the planning chat. It decides nothing: Parts 3 to 5 are the Master's **proposals** until the owner answers.

**How to read this**
- **(not confirmed)** means I could not find it in the pages read. It does not mean the product lacks it.
- Source depth varies. Toast, Lightspeed, Foodics, Loyverse, TouchBistro and Oracle publish screen-level detail. Clover, Revel, Petpooja and the Pakistani products publish mostly marketing text, so their rows are thin.
- Square's web Dashboard overview page now redirects elsewhere; only the Square mobile Dashboard app page could be read.

---

## Part 1: Product by product

### 1. Toast (USA)
**Web "Reporting Dashboard" (weekly overview), top to bottom** [T1]
1. Filter bar: this week / last week, plus a comparison picker (prior week, same week last year, two years ago).
2. Key metrics summary.
3. Net sales with % change.
4. Labour cost, in money and as % of sales.
5. Guest count.
6. Top 7 selling items (quantity per day, net sales, % change).
- Not live: weekly cadence, refreshed hourly. Location filter (not confirmed on this page).
- Drill-down: every figure opens its full report (sales, labour breakdown, guest information, menu breakdown).

**Toast Now (owner phone app), top to bottom** [T2]
1. Date bar, defaults to today, one day at a time.
2. Comparison toggle, on by default (same day last week / last year / two years ago).
3. Net sales chart and labour cost chart; tap for detail.
4. Small operational cards: staff clocked in, sales per labour hour, guests, average per guest, orders, average per order, item sales, stock, refunds, voids, discounts, labour cost, checks.
5. Manager log (notes between managers, also sent in a daily summary email).
6. Takeout and delivery card (only if online ordering is used).
- Near-live: net sales updates by itself, pull to refresh, figures rounded to the hour.
- Multi-location: first a list of locations with headline figures, tap one to open it; only locations the user may see.
- Push alerts: announced as "coming soon". No approval workflow in the app; refunds and voids can be grouped by approver (view only).
- Not in the app: custom date ranges, cash drops (use the web).

### 2. Square for Restaurants
**Square Dashboard app (owner phone)** [S1]
- Phone home-screen widgets: gross sales, net sales, transactions, average sale. Three widget styles (one figure; several key figures; upcoming shifts).
- The owner chooses the period, chooses which figures appear and **drags them into his own order**.
- Location pin: one or several locations.
- "Who's working" widget: staff clocked in / out, on break, scheduled, with alerts; date defaults to today.
- What a user sees depends on team permissions set on the web.
- Web dashboard home layout: (not confirmed; the help page now redirects).

### 3. Lightspeed Restaurant (K-Series)
**Back Office dashboard, top to bottom** [L1]
1. Sales figures: gross sales, net sales, orders, average order, covers, average per cover; each compared with the previous period.
2. Best sellers (today): sales and quantity of top items.
3. Top payment methods: sales and share of customers per method.
4. AI custom charts: the user asks for a statistic and period; the chart can be saved to the dashboard and then updates live.
5. Add-on links, help links, release news.
- Date filter only: today, yesterday, this week, this month, this year (today is compared with the same day last week).
- Drill-down: arrows open the sales summary and the products report.
- Location / device filter, mobile app: (not confirmed on this page).

### 4. Clover
- The dashboard brings business data together in one place and is described as real-time; usable on computer, tablet or phone [C1].
- Its "Sales overview" summarises orders, gross and net sales, average ticket and amount collected; splits by payment type; lists top items and categories [C1].
- Period from today to last year; views **by employee, by order type and by device** [C1].
- Other sections: orders with receipts, daily close-out summary by email, **cash log**, tips [C1].
- Home layout order, alerts and comparisons: (not confirmed).

### 5. TouchBistro
- Cloud reporting home = a sales snapshot for one day or seven days: sales before tax, tips, gratuities, tender (payment) types [TB1].
- Second section: **weekly targets** — progress to a sales target and a covers target; the owner sets the targets; it works out the spend per guest needed [TB1].
- Date picker: today, yesterday, last 7 / 30 days, this / last month, custom up to 6 months; the start time of "today" can be set (useful when the day runs past midnight) [TB1].
- Phone app "Reports To Go" has the same date picker and a sales dashboard [TB1].
- Data is uploaded from the restaurant iPad, so it needs internet; live behaviour (not confirmed) [TB1].

### 6. Revel Systems
- Owner phone app "Revel Insights": real-time hourly sales, sales summary and payments; who is clocked in and real-time labour against planned hours; any location; comparison between periods [R1] (App Store description).
- Alerts: only staff shift-change alerts are mentioned, no business alerts [R1].

### 7. Oracle MICROS Simphony (Reporting & Analytics, InMotion app)
- The strongest **exception alerts** found [O1]: discount % too high; labour % too high; too many voids; too many "no sale" drawer openings; too many cancelled checks; return % too high; too many reopened checks; card batch not settled for 30 hours; staff near / in overtime; a site that stopped sending data for 6 hours.
- Rule: most alerts fire when the figure is 50% above the average of the past 6 weeks; an alert repeats every 6 hours until fixed; several send push notifications to all users of the location [O1].
- Drill-down from an alert: discount / return → type or employee → the check; void → employee → the check; labour → labour control [O1].
- Home layout: (not confirmed in the page read).

### 8. Petpooja (India / UAE)
- One dashboard with all business data; daily and monthly sales; item-wise consumption; payment status [P1].
- Head-office view of all outlets, grouped by city or zone; the main owner sets which outlet reports each user may see [P1].
- Exception **reports** (not live alerts): bill changes, discounted or cancelled orders, cash drawer operations; reports emailed automatically; day-end report [P1].
- Owner phone app: exists (Petpooja Merchant app); its screens (not confirmed).

### 9. Foodics (Saudi Arabia / MENA)
**General dashboard, top to bottom** [F1]
1. Orders (count).
2. Net sales.
3. Net payments.
4. Returns amount.
5. Discounts amount.
6. Delivery orders, dine-in orders, pickup orders (counts, one card each).
7. Hourly sales chart.
8. Top products by net sales.
9. Top payment methods.
10. Top branches by net sales.
- Period: day, week or month. Branch filter, comparison, drill-down, live: (not confirmed on this page).
- The help centre also lists separate Branches, Operations and AI "Executive summary" dashboards (titles seen, not read).

### 10. Loyverse
**Back Office landing page = Sales summary** [LV1]
1. Five figures as tabs: gross sales, refunds, discounts, net sales, gross profit (net sales minus cost of goods); each with change against the previous period.
2. Clicking a figure draws its chart (area or bar), grouped by hour, day, week, month, quarter or year.
3. A day-by-day table below the chart (columns can be hidden; export is paid).
- Filters: today, yesterday, this week, this month, custom; one or several stores; one or several employees.

### 11. Odoo Point of Sale (Restaurant)
- The POS home is a set of **cards, one per POS counter**, each showing its session; from a card: its sessions (who opened them), its orders, and reporting [OD1].
- Reporting = "Orders analysis" as a graph or pivot table, filtered and grouped freely; a session report per shift with its orders [OD1].
- No fixed owner KPI home in standard Odoo (not confirmed; add-on dashboards exist in the Odoo app store).

### 12. Pakistani / South-Asian products
- **Oscar POS (Pakistan):** daily sales tracking with analytics and end-of-day reports; customer testimonials mention a dashboard and a mobile app, and multi-location visibility; real-time inventory linked to menu items [PK1]. Alerts, cash control, rider tracking and approvals: (not confirmed).
- Others found by name only (Moneypex, CornPOS, Hulm POS, DineBills): no public screen-level detail; not used.
- Petpooja (section 8) is the closest South-Asian reference.

**Sources**
- [T1] Toast — [How to Use the Toast Reporting Dashboard](https://support.toasttab.com/article/How-to-Use-the-Toast-Reporting-Dashboard)
- [T2] Toast — [Get Started With the Toast Now App](https://support.toasttab.com/en/article/Get-Started-with-the-Toast-Now-App)
- [S1] Square — [Get started with the Square Dashboard app](https://squareup.com/help/us/en/article/5618)
- [L1] Lightspeed K-Series — [Back Office dashboard](https://k-series-support.lightspeedhq.com/hc/articles/4403208456603)
- [C1] Clover — [Manage all aspects of your business with the Clover Dashboard](https://blog.clover.com/ca/manage-all-aspects-of-your-business-with-the-clover-dashboard)
- [TB1] TouchBistro — [Cloud reporting site basics](https://cdn.touchbistro.com/help/articles/cloud-reporting-site-basics)
- [R1] Revel — [Revel Insights (App Store)](https://apps.apple.com/nz/app/revel-insights/id1050942994)
- [O1] Oracle MICROS InMotion — [Alerts](https://docs.oracle.com/en/industries/food-beverage/back-office/20.1/inmqr/c_alerts.htm)
- [P1] Petpooja — [Reports and analytics](https://www.petpooja.com/reports-and-analytics)
- [F1] Foodics — [General Dashboard](https://help.foodics.com/hc/en-us/articles/4407053755154-General-Dashboard)
- [LV1] Loyverse — [Sales summary report in the Back Office](https://help.loyverse.com/help/sales-summary-report-back-office)
- [OD1] Odoo 19 — [Point of Sale reporting](https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/reporting.html)
- [PK1] Oscar POS — [Restaurant POS features](https://oscar.pk/products/restaurants/)

---

## Part 2: Synthesis

### 2.1 Common pattern (feature × product)

Y = found in the pages read · – = not found (not confirmed, not "absent") · P = partly.

| Feature | Toast | Square | Lightspeed | Clover | TouchBistro | Revel | Simphony | Petpooja | Foodics | Loyverse | Odoo |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Today's sales figures at the top (net, orders, average) | Y | Y | Y | Y | Y | Y | – | Y | Y | Y | P |
| Live / near-live (minutes or less) | P (hourly) | – | P | Y | – | Y (claimed) | – | Y (claimed) | – | – | – |
| Compare with same day last week / previous period | Y | – | Y | – | – | Y | Y (6-week average) | – | – | Y | – |
| Split by order type (dine-in / takeaway / delivery) | P (takeout card) | – | – | Y | – | – | – | – | Y | – | – |
| Split by payment method | – | – | Y | Y | Y | Y | – | Y | Y | – | – |
| Per counter / device / employee | P (by approver) | – | – | Y | – | – | Y (drill) | – | – | Y | Y (per POS card) |
| Hourly sales chart | – | – | – | – | – | Y | – | – | Y | Y | – |
| Top selling items | Y | – | Y | Y | – | – | – | Y | Y | – | – |
| Discounts / voids / refunds on the home screen | Y | – | – | – | – | – | Y (alerts) | P (reports) | Y | Y | – |
| Cash in drawer / cash log | – (web only) | – | – | Y (cash log) | – | – | Y (no-sale alert) | P (report) | – | – | Y (sessions) |
| Labour / who is clocked in | Y | Y | – | Y | – | Y | Y | – | – | – | – |
| Stock on the dashboard | P (card) | – | – | – | – | – | – | P (consumption) | – | – | – |
| Gross profit / food cost | – | – | – | – | – | – | – | Y (reports) | – | Y | – |
| Exception alerts with push | P (coming) | P | – | – | – | P | **Y** | P (email) | – | – | – |
| Owner targets (sales goal) | – | – | – | – | **Y** | P | – | – | – | – | – |
| Date range filter | Y | Y | Y | Y | Y | Y | – | Y | Y | Y | Y |
| Location / branch filter | Y | Y | – | – | – | Y | Y | Y | Y | Y | Y |
| Drill-down from a figure to its report | Y | – | Y | – | – | – | Y | – | – | Y | Y |
| Owner phone app | Y | Y | – | Y | Y | Y | Y | Y | – | – | – |
| User can reorder / choose widgets | – | **Y** | P (AI charts) | – | – | – | – | – | – | – | – |

**What almost everyone does:** headline money figures first; a comparison with an earlier period beside each figure; a date picker; top items; payment-method split; drill-down to the full report; a phone app for the owner.
**What only a few do but fits this restaurant well:** Simphony's exception alerts (discount, voids, cancels, drawer openings) with a drill-down to the exact bill; Clover's view by order type and device and its cash log; Odoo's one card per POS counter with its open shift; Foodics' separate cards for delivery / dine-in / pickup; TouchBistro's owner-set targets; Loyverse's gross profit beside sales.
**What nobody shows on the home screen:** riders on the road with their cash, customer credit outstanding, kitchen approvals and minus stock. Those come from this ERP's own scope (POS-3, POS-4, Inventory) and are what the owner asked for in PKQ-81.

### 2.2 Typical order of sections (top to bottom)

Across Toast (web and Toast Now), Lightspeed, Foodics and Loyverse the order is very consistent:

1. **Filter bar:** date (default today) + comparison + location.
2. **Headline figures (cards):** net sales, orders, average order; each with "vs. same day last week".
3. **Breakdowns:** by order type, by payment method (and by counter / employee where offered).
4. **Chart:** sales by hour today (or by day for a week / month).
5. **Top items.**
6. **Operations:** staff, discounts / voids / refunds, stock, cash.
7. **Exceptions / alerts:** a separate list or push (Simphony), or a manager log (Toast).
8. **Links** to full reports.

Alerts are mostly *below* or *outside* the dashboard in these products, because they target chains with a manager on every site. For a single restaurant whose owner must approve discounts, cancels, refunds, recipes and credit, waiting approvals belong at the **top** (see Part 3).

---

## Part 3: Recommended dashboard for Ideal Tasty Point (proposal)

**Status keys.** **Now** = the data is on main today (POS-1 to POS-4, Inventory, RCP-1 / PRD-0). **POS-5 / PUR-1** = in final review, merging before POS-6, so available when DASH-1 starts. **POS-6** = needs POS-6 (stock from sales). **New** = needs data or a rule the ERP does not have; needs an owner decision. All figures are for the **business day** (the day opened and closed by POS-5 day close), not the calendar day.

Proposed screen order (one screen, sections top to bottom; on a phone the same sections stack):

### A. Alert strip (only when something is waiting) — Must
| Item | Source | Status |
|---|---|---|
| Waiting approvals count by type, each opening its existing approve screen: discount, cancellation, refund (POS-5); credit over limit (POS-3); recipe change (RCP-1, Owner only); kitchen demand (Q-033); stock count difference to finalise (Q-035) | existing approval / request records | Now + POS-5 |
| Rider late (the POS-4 rider-late alert) | POS-4 | Now |
| Minus stock: number of items below zero, opens the minus list (ADR-0018) | Inventory | Now |
| Low stock ("kam stock") | needs a minimum level per item and location; INV-15 is still PROPOSED, thresholds OPEN | **New** (owner question D2) |
| Orders waiting too long in the kitchen, high discount % today, many cancels (Simphony style) | needs thresholds | **New** (owner question D6) |

### B. Today's sales, live — Must
| Item | Source | Status |
|---|---|---|
| Net sales so far, orders, average bill; each vs. the same weekday last week | POS-3 bills / payments | Now (net of discounts, cancels and refunds with POS-5) |
| By order type: takeaway / dine-in / delivery (amount and count) | POS-1 orders | Now |
| By POS counter and by cashier (open shifts) | POS-1, POS-3 | Now |
| By payment method: cash, card, online / JazzCash, credit | POS-3 | Now |
| Discounts, cancellations, refunds today (amount, count; tap → list with who and why) | POS-5 | POS-5 |
| Orders in progress: in kitchen / ready not handed over / out with rider | POS-2, POS-4 | Now |

### C. Cash and riders — Must
| Item | Source | Status |
|---|---|---|
| Each open drawer / shift: cashier, opening cash, expected cash now | POS-3 shifts | Now |
| Riders: who is out, how many orders, cash he holds, late flag | POS-4 | Now |
| Rider outstanding / debt total (incl. write-off debt) | POS-4, POS-5 | Now + POS-5 |
| Customer credit (udhaar): total outstanding, given today, recovered today; top debtors (names only with `customer.view`) | POS-3 | Now |
| Closed shifts today with their difference (short / over) | POS-3 | Now |

### D. Charts: day / week / month — Must (basic), Should (extras)
| Item | Source | Status |
|---|---|---|
| Sales by hour today against the same weekday last week (Must) | POS-3 | Now |
| Sales by day for this week / month against the previous period (Must) | POS-3 + day close | Now |
| Top 10 items by quantity and amount, for the chosen period (Must) | POS-1 order lines | Now |
| Sales by order type and by payment method over the period (Should) | POS-1, POS-3 | Now |
| Weekday / hour heat-map of busy times (Later) | POS-3 | Now |

### E. Store and purchases — Should
| Item | Source | Status |
|---|---|---|
| Purchases recorded today (count; amount only with `purchase.view`), bills waiting for store receiving | PUR-1, Inventory receiving | PUR-1 |
| Purchaser cash advance and settlement waiting | PUR-2 | PUR-2 (not before the trial unless PUR-2 lands) |
| Kitchen demands open / partly sent | Inventory | Now |
| Upper Kitchen batches recorded today | PRD-0 | Now |

### F. Food cost and profit — Later (after POS-6 and a costing decision)
| Item | Source | Status |
|---|---|---|
| Stock used today by recipe (quantities) | POS-6 | POS-6 |
| Food cost of today's sales and food cost % (Loyverse-style gross profit) | POS-6 + a costing method; RCP-1 only previews cost from the last purchase rate and stores nothing; "costing and valuation" is marked later | POS-6 + **New** (owner question D5) |
| Theoretical vs. counted stock (variance) | POS-6 + daily counts | POS-6 |

### G. Later (not planned now)
Owner-set sales targets (TouchBistro) — New · staff attendance / labour (no attendance data) — New · user-arranged widgets (Square) — after UX-1 · multi-branch view — when a second branch exists · daily summary to the owner's phone or email — needs the move online (R-72) for a locked phone.

---

## Part 4: Speed and permission notes

**Speed (ADR-0021, plan C.0.6)**
- One request opens the dashboard (all sections for today in one answer, under 200 ms for 95% of requests); charts for a chosen period are a second request only when the owner opens them.
- Live sections (A, B, C) update through the existing stream (`/api/notifications/stream`, plan C.0.4) from events already written for orders, payments, shifts, riders and approvals; the screen changes only the figure that changed; **no polling**; under 1 second on the restaurant network.
- "Today" is summed from indexed tables of the open business day only. Week / month charts read per-day totals; a closed day never changes, so its totals can be kept once at day close and reused (a design choice for the Architect).
- QA measures with a stated volume (for example 1,500 orders a day over 90 days, 5 counters, 10 riders).

**Permissions (proposal; new permissions need the owner, AGENTS.md)**
- New permission codes for the dashboard (e.g. view dashboard; view cash and riders section), set on the Owner-editable matrix (ADR-0015). Owner: everything. Manager: proposed everything except money cost (see below), subject to owner question D1. Cashier, Station, Kitchen, Store Keeper, Purchaser: no dashboard.
- **No cost, purchase rate, purchase amount, food cost or profit** for anyone without `purchase.view` (same rule as the RCP-1 cost preview). The answer simply leaves those fields out.
- Customer names in the credit section only with `customer.view`; never on department screens.
- An approval link opens the existing approval screen, which keeps its own rules (recipe approval Owner only; nobody approves his own request, PKQ-10).
- Live events carry no prices to users who may not see them (plan C.0.4 rule).

---

## Part 5: Questions for the owner (planning chat)

All Roman Urdu, several are single-choice. The Recommended pick is the Master's proposal.

| # | Question | Options | Recommended |
|---|---|---|---|
| D1 | "Manager ko dashboard dikhe?" | "Haan, laagat / munafa ke baghair (Recommended)" — "Bikri, cash, riders, manzooriyan; khareed ki qeemat aur munafa sirf Owner ko." · "Haan, Owner jaisa sab kuch" · "Nahi, sirf Owner" | Haan, laagat / munafa ke baghair |
| D2 | "'Kam stock' alert ke liye har cheez ki kam se kam miqdar (minimum) chahiye. Kab?" | "Trial mein sirf minus stock; minimum baad mein (Recommended)" — "Trial jaldi; har item ki minimum daalna bara kaam hai." · "Trial se pehle Owner / Manager har item ki minimum daalen" | Trial mein sirf minus stock |
| D3 | "Dashboard par sab se upar kya ho?" | "Manzooriyan / alerts ki patti (sirf jab koi ho), phir aaj ki bikri (Recommended)" — "Jo kaam aap ka intezar kar raha hai woh pehle." · "Aaj ki bikri sab se upar, alerts neeche" · "Har user apni tarteeb khud banaye (naye design ke baad)" | Alerts patti, phir bikri |
| D4 | "Aaj ki bikri ka muqabla kis se?" | "Pichle hafte ka yehi din (Recommended)" — "Jumma ka Jumma se; bare softwares yehi karte hain." · "Kal se" · "Dono" | Pichle hafte ka yehi din |
| D5 | "Khane ki laagat (food cost %) aur munafa dashboard par?" | "POS-6 ke baad, aakhri khareed ke rate se, sirf Owner ko (Recommended)" — "Andaza; poori costing baad mein." · "Abhi nahi, poori costing ke saath baad mein" | POS-6 ke baad, aakhri rate se, sirf Owner |
| D6 | "Naye alerts chahiyen? (had aap batayenge)" | "Abhi sirf mojooda: rider late, minus stock, manzooriyan (Recommended)" — "Trial ke tajurbe ke baad had tay karein." · "Order kitchen mein zyada der" · "Discount / cancel aam se zyada" · "Drawer mein cash had se zyada" | Abhi sirf mojooda |

Defaults the Master would use if the owner does not answer: the Recommended picks. The dashboard is one responsive page that also works on a phone on the restaurant WiFi (a locked phone gets push only after the move online, R-72).
