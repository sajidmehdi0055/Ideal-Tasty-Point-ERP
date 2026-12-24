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

Written 2026-12-23. Status: screen list and design (Design artifact "Phase 8.2: Sale report aur bill wise list design", https://claude.ai/artifact/PomgsYUD5bgNpCwpibjbSZ). **Approved by the owner 2026-12-24 (PKQ-180); build contract [mahir-8.2-sale-report-contract.md](../../engineering/mahir-8.2-sale-report-contract.md).** Source: section 9 of the [audit](mahir-screen-audit-2026-12-20.md); Mahir was signed out, so filters and columns are to be checked against its screens before the contract.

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

## Owner questions for 8.2 (both answered yes, PKQ-180)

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
