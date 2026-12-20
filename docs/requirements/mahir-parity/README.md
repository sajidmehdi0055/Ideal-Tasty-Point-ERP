# Mahir RMS parity: module and screen inventory

- Status: **Inventory (source evidence), not requirements.** Approved scope is in [2026-12-17-mahir-a-to-z-parity.md](../../decisions/2026-12-17-mahir-a-to-z-parity.md). Field-level rules for each slice are written in this folder in slice step 1 (one file per slice, e.g. `1.2-customer-address-book.md`) and become requirements only after the owner's review (step 3).
- Source: read-only review of the restaurant's own Mahir RMS account (app.mahirrms.com, version 2.134), 2026-12-17. The owner logged in himself; nothing was saved or changed in Mahir. Full notes: Claude Doc "Mahir RMS ka screen-by-screen analysis" (https://claude.ai/artifact/8eCyjD8BbgrMgob1enXbzT).
- Rule: features only. Do not copy Mahir's code, name, logo, help text or images. Do not copy customer names or phone numbers from Mahir into the repository.

## Screen-level audit (2026-12-20)

Every menu screen of Mahir against what is on main: [mahir-screen-audit-2026-12-20.md](mahir-screen-audit-2026-12-20.md). It refreshes the "Ours" and "Work" columns of the table below, which describe main at 46dffdc (2026-12-17), and lists ten Mahir features that have no place in the roadmap yet.

## Facts from the review

- About 110 pages, 575 settings, 453 user rights in 4 groups, 9 voucher types, 24 WhatsApp templates.
- The restaurant's Mahir data: 383 items, 1 food recipe, 21 batch recipes, no prices entered.
- Mahir roles in use: Cashier Role (17 staff, 68 rights), Cashier Role for Delivery Orders (18 rights), Menu Admin, Rider Role.
- Packing works through recipe lines limited to order types / third party ("Allowed Order Types").
- Mahir can reduce stock at day close (setting); we keep reduction on Ready (PKQ-100).

## The 22 modules

"Ours" is what the ERP has on main at 46dffdc. Work: **New** (8), **Extend** (11), **Change to Mahir style** (3).

| # | Module | In Mahir | Ours | Work | Phase |
|---|---|---|---|---|---|
| 1 | POS new order | 5 order types, waiter, branch, table, covers, address book, area, delivery charge, reference / token / car no, customer stats, remarks (ready buttons; kitchen and bill separate), discount authorisation popup, Quick Order, Place & Print, Place Order, Draft | Counter v2 Part 1: 3 order types, table, area, Pay & Send | Extend | 1 |
| 2 | POS top bar | Shift / day close, cash handover, register detail, add expense, expense list, waiter QR, assign rider & area, blacklist customer, customer addresses | Shift, day close, cash out | Extend | 1 |
| 3 | Order lists | Cancelled, Draft, All, type-wise lists, Done Orders (25 filters, Excel / PDF, edit, refund, mark unpaid, KOT, review link), Due Orders (9 tabs), Dine In List, Delivery List, Dispatcher (8 timings, call / WhatsApp) | Orders board, order history | Change | 2 |
| 4 | KDS | Type tabs, Classic / Compact, token search, Prepared / Served, History, Items, Recent | Department screens (POS-2) | Change | 2 |
| 5 | Menu | Food items, variants, categories, departments, add-ons, add-ons studio, deal wizard, order notes, food timing per branch, menu changes with undo, bulk edit, AI menu reader, menu tools, export | Menu items, sizes, add-ons, departments | Extend | 3 |
| 6 | Ingredients | SKU, purchase / sub units, prices (min / max / avg / last), alert / reorder / max qty, categories with account, health-check tools, import | Items, units, brands, packs, locations | Extend | 4 |
| 7 | Purchase | Purchase, demand, PO, return, supplier payment, standing orders, price lists, price comparison, catch weight, supplier categories | PO, goods receiving (Purchaser module removed, PKQ-86) | Extend | 4 |
| 8 | Stock | Transfer (pending / in transit / completed), transfer demand, issuance and issuance demand, department issuance status, adjustment, department adjustment, closing inventory, blind-count reconciliation | Transfers, demands, daily counts, stock ledger | Extend | 4 |
| 9 | Recipe and production | Food recipe with order-type and third-party lines (packing), recipe groups per branch, copy / scale, batch recipe (waste %, output, unit cost), production types, finalize, expiry labels, backflush | Recipe with sizes, add-ons, versions, owner approval, WIP batch, stock from sales | Extend | 5 |
| 10 | Wastage | Ingredient, department and food wastage, reports | Spare wasted (cancel) | New | 5 |
| 11 | Inventory reports | Stock with value, daily movement, daily variance, ingredient usage, average cost history, low stock, demand forecasting, food cost, estimated consumption, stock to be issued | Minus list, sales usage, stock ledger | New | 6 |
| 12 | Sales reports | Z-report, registers, day closing, daily ops pack, date / invoice / order type / monthly / shift / cashier wise, item / variant / category / department, menu engineering, hourly, waiter wise | Day-close report | New | 8 |
| 13 | Rider | Rider hub, assignment, check in / out, KMs, timing, performance, points, rider app, area wise | Riders, hand-over, receipt, late alert, write-off | Extend | 9 |
| 14 | Customers | Large customer form, groups, levels, loyalty, membership cards, third-party customers, complaints, reviews, blacklist, preferences | Credit customers | New | 9 |
| 15 | Discounts and offers | Discounts, offers, discount vouchers, bank discounts, complimentary | Discount with approval | Extend | 1, 9 |
| 16 | Tables | Category, list, assign, split, merge, reservations, status screen | Tables | Extend | 9 |
| 17 | Accounting | COA, vouchers, approvals, PDC, cash custody, cost centres, fiscal years, assets, books, ledger, trial balance, balance sheet, P&L, cash flow, receivables / payables, aging | None | New | 10 |
| 18 | Expenses | Add expense, expense heads, reports | Cash out | New | 1, 10 |
| 19 | Staff / HR | Employees, positions, inactive | Users | New | 11 |
| 20 | User rights | 453 rights, roles, assign role, who can do what, limits | Roles + per-user permissions | Change | 7 |
| 21 | Settings, audit, integrations | Branches, delivery zones, tax, payment methods, banks, invoice scheme, printers, food language, notification templates, price groups, QR menu, imports; FBR, WhatsApp, weighing scale, customer display; audit and day-close logs | Settings, delivery areas, payment methods, audit history, import | Extend | 11 |
| 22 | Dashboard, BI, AI, apps | Live dashboard, BI reports, AI chat, owner / rider / waiter / customer apps | Notifications, owner dashboard research | New | 12 |

## Keep ours (owner answers)

Recipe owner approval (PKQ-89), refund rules (PKQ-90), stock reduced on Ready (PKQ-100), our colours with light / dark themes (PKQ-92).
