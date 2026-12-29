# Phase 10 — Accounting: Mahir screen list

Source: read-only review of Mahir RMS on 2026-12-24 (nothing was saved, posted or changed there). Features only, our own words; no Mahir code, text, picture or data. Roadmap: [ERP-ROADMAP](../../engineering/ERP-ROADMAP.md) section 4a, Phase 10 (full accounting, PKQ-95 DEFAULT). The owner started the phase on 2026-12-24 (Master chat; PKQ number given at merge).

Status: screen list, design and owner questions. **Q-1, Q-2, Q-3, Q-7, Q-8 and Q-16 answered 2026-12-24, all (a), and Q-12: design OK (PKQ-192); Q-4, Q-5, Q-6, Q-9, Q-10, Q-13, Q-14 and Q-15 answered 2026-12-25 to 2026-12-30 (PKQ-251 to 258). Open: Q-11, Q-17. 10.1 is on main; 10.2 (opening balances) is built, [contract](../../engineering/mahir-10.2-opening-balances-contract.md).** Design: Design artifact "Phase 10: Accounting design", https://claude.ai/artifact/LB2L7xnFXnGnJFp4cptSVQ, copy in [docs/design/mahir-10](../../design/mahir-10/). All figures in it are invented and agree with each other. Draft contract of the first slice: [mahir-10.1-ledger-core-contract.md](../../engineering/mahir-10.1-ledger-core-contract.md).

Everything here is money: every slice has two reviewers (QA and Security / Review) and the Architect.

## What the review of Mahir showed

1. **The financial year there is January to December** (every year in the list), closed years are locked and take no entry.
2. **The expense heads are the vendor's ready-made list**, not the restaurant's own; many do not fit a restaurant. There are no cost centres, no assets, no cheques, no opening balances and nothing in cash custody.
3. **Its account balances are not fit as our opening figures**; we start from a count (Q-6).
4. Every customer is an account there, so the chart has many thousands of heads; the trial balance did not finish within 50 seconds. Ours keeps customers and suppliers as *names on the entry*, not as accounts.
5. It posts one entry per bill. Ours posts one per business day (Q-3), with the way back to the day report.

## Slices (proposal)

| Slice | Builds | Needs |
|---|---|---|
| 10.1 Ledger core | Chart of accounts, financial year and month lock, hand-written entries with approval and reversal, ledger, trial balance | Q-1, Q-2, Q-7 |
| 10.2 Opening balances | Start day, opening entry, customer / supplier / stock figures taken from their own lists | 10.1; Q-6 |
| 10.3 Entries from the counter | One entry per closed business day: sales, payments, credit, refunds, expenses, handover, shift difference, riders | 10.1; Q-3, Q-5 |
| 10.4 Entries from purchase and stock | Supplier bill, return, payment, cheque; wastage; month-end count | 10.1; Q-3, Q-4, Q-9; slice 4.7 for the count |
| 10.5 Cash and bank | Cash book, bank book, balances, activity, cash ↔ bank, cash custody | 10.3; Q-5, Q-10 |
| 10.6 Statements | Profit and loss, balance sheet, cash flow | 10.3, 10.4; Q-8 |
| 10.7 Expenses and aging | Expense reports, receivables, payables, aging | 10.3, 10.4 |
| 10.8 Cheques | Post-dated cheque register, maturity | 10.5 |
| 10.9 Year end and assets | Year close, assets and depreciation, cost centres | 10.6; asked again then |

## Screens

"Seen" = opened on 2026-12-24. "Menu" = seen in the menu only, not opened; its fields are checked before its slice.

| Mahir | What it has | Ours | Slice |
|---|---|---|---|
| Accounts entry (seen) | Tabs: journal, expense, income, debit (cash paid), credit (cash received), vendor payment, contra, approval, chart; tool to merge two accounts | One entry screen: expense, money in, cash ↔ bank, owner took, journal. Supplier payment stays in slice 4.4 (one way only). No merge: it rewrites history (guardrail 7) | 10.1 |
| New entry screen (seen) | Number given on save, date and time, cost centre, attachment, approved tick; lines with account, remarks, debit, credit; shows the difference; keyboard driven | Same, without the time, cost centre and "approved" tick (approval: Q-7) | 10.1 |
| Add account, hierarchy, table, report (table seen, others menu) | Code, name, parent, type, level, whether it takes entries, private, active; filters; Excel, CSV, PDF, print | Two levels: six groups and accounts. Active / off. CSV | 10.1 |
| Approved, pending vouchers, approvals (seen) | Filters: number, type, branch, cost centre, dates, status, party; "waiting for me" | One list with state filter; approval as in 4.4 | 10.1 |
| Fiscal years (seen) | Name, window, open / closed / locked, year-end close per branch, check of closed years | Year open / closed, month lock | 10.1, close 10.9 |
| Opening balances (seen) | Steps: chart, year, accounts, suppliers, customers, stock, check; difference on one opening account | Same order; suppliers, customers and stock come from their own lists | 10.2 |
| General ledger, new ledger, transaction list (seen; general ledger menu) | Account, party, dates, running balance; all entries of a period | One ledger with account and name filter; entries list | 10.1 |
| Trial balance: four layouts (one seen, filters only) | Year, dates, level, grouped, party, with closing entries | One layout: opening, movement, closing; from any day to any day | 10.1 |
| Cash book, cash / bank balance (seen), bank book (menu) | Date, number, type, account, narration, debit, credit, balance | Cash book (counter, office), bank and wallet books, balances | 10.5 |
| Daily, cash, bank, general activity (daily seen, filters only) | Movements of the days | Covered by the books and the entries list | 10.5 |
| Cash custody (seen) | Who holds cash, since when, how long; move cash | Counter handover already names the receiver (1.10); office cash balance; who holds it later | 10.5 |
| Automatic balance transfer, organizations and reports (menu) | Branch to head office | Not now: one branch (PKQ-93, branch screens later) | — |
| Expense reports: date, head, search (head seen, filters only) | Expenses by period | One report, grouped by day or head | 10.7 |
| Profit and loss (seen) | Five layouts; newest reads only posted entries; share of revenue, biggest expenses, check that debits equal credits | One layout, from the ledger only, with share of sales | 10.6 |
| Balance sheet, cash flow (seen, filters only) | As of a period; tree, hide zero; cash flow direct / indirect | As of a day; cash flow, one method | 10.6 |
| Receivables, payables, aging (aging seen) | 0–30, 31–60, 61–90, 91–180, over 180 days; payments applied to the oldest bill first; advances | Same buckets; oldest first, because payments are not tied to bills (PKQ-157) | 10.7 |
| Supplier statement, supplier payments | — | Built in 4.4 | done |
| Post-dated cheques, maturity (first seen) | Number, direction, party, amount, date, bank, state, entries | Same; a cheque counts only when cleared (PKQ-158) | 10.8 |
| Cost centres, assets (seen) | Centre per branch; asset with depreciation method, accounts, book value | Later, asked then | 10.9 |
| Third-party settlements (menu) | Delivery companies | Not in the roadmap (PKQ-98, PKQ-153) | — |
| How accounts flow (seen) | Entry → approval → books → year close | Our "Khud banne wali entries" page shows ours | 10.3 |

## What exists and is reused (no duplicate)

- Supplier balance, payments, approval, cheques, opening balance: slice 4.4 (`supplier_ledger_line`). Accounting posts from it; it never keeps a second supplier balance.
- Customer credit and its opening balances, collections: POS (PKQ-34).
- Counter expenses and expense heads, handover with the receiver's password, shift difference, day close: POS, slices 1.10 and POS-5. Each expense head is linked to one account.
- Banks and wallets: the payment methods list (slice 1.9).
- Purchase bill, return, average cost, wastage, batch production, counts: Inventory.
- Accountant role (PKQ-162), custom roles (7.1).

## Points the contracts must settle

1. **Supplier paid in cash from the counter** is written twice today by the owner's decision (PKQ-156): the payment, and the cashier's Cash out. Accounting must count it once. A plain Cash out does not say it was for a supplier.
2. A plain Cash in or Cash out has a typed reason but no account. It must land somewhere visible until someone sorts it, never be dropped.
3. Rider cash not yet received, rider write-off and rider debt need their own steps.
4. A late event (a refund next day, a cheque cleared in a closed month) is posted on the day it happens; a locked month takes no entry unless the Owner reopens it, with a reason.
5. A return leaves stock at the incoming cost with its freight share (PKQ-144), but the supplier credits it without freight (PKQ-143); the difference goes to food cost.
6. Wastage or a count without a known rate must be listed, not posted as zero silently.
7. Sales by business day, other events by calendar day (PKQ-164 for stock, PKQ-179 for sales).
8. The ledger figures must equal the day report, supplier balance and customer credit; a check page shows any difference.
9. New discounts, vouchers and wallet of Phase 9 bring their own posting rules with that phase.

10. Opening balances (10.2) also need cash that riders hold and riders' debts on the start day.
11. To check by the Master, outside this phase (found by the Architect in the code, not reproduced): a rider order cancelled after its business day closed seems to be taken off no day report.

## Owner questions

PKQ numbers are given when he answers, from the highest number on main at that time. The recommended option is (a).

- **Q-1 Chart of accounts.** (a) The restaurant list in design 1, he adds or changes names; (b) the list in Mahir; (c) his accountant's own list. **ANSWERED (a), PKQ-192.**
- **Q-2 Financial year.** (a) July to June, the normal tax year in Pakistan (Income Tax Ordinance 2001, section 74); first year short, from the start day to 30 June; (b) January to December, as in Mahir now. Reports can be taken for any dates either way. To confirm with his tax adviser. **ANSWERED (a), PKQ-192.**
- **Q-3 Which entries are made automatically.** (a) Everything already written in the software (design 2): counter once a day at day close; supplier bill, return, payment, cheque and wastage as they happen. By hand only salaries, rent, utility bills, cash ↔ bank, owner's withdrawals, purchases of equipment; (b) only sales and suppliers, expenses and stock by hand; (c) everything by hand. **ANSWERED (a), PKQ-192.**
- **Q-4 Food cost.** (a) From the month-end count: opening stock + purchases − closing stock; (b) from the recipe at every sale. (b) needs a recipe for every menu item, which do not exist yet; it can follow later. **ANSWERED (a), PKQ-255.**
- **Q-5 Cash handed over from the counter.** (a) It goes to "Office cash" and stays the business's; what he takes home is written separately; (b) it counts as taken by the owner at once. **ANSWERED (a), PKQ-253.**
- **Q-6 Start.** (a) The first day of a month after the store trial, with counted cash, bank statement, counted stock and the supplier / customer lists; nothing taken from Mahir's accounts; (b) balances from Mahir. **ANSWERED (a), PKQ-251.**
- **Q-7 Hand-written entries.** (a) Accountant and Manager write, the Owner approves; the Owner's own entry counts at once (as supplier payments, PKQ-155); (b) the Accountant's entry counts at once and the Owner only sees it. **ANSWERED (a), PKQ-192.**
- **Q-8 Who sees profit and loss and balance sheet.** (a) Owner and Accountant; (b) Owner only. The Accountant does not see stock value today (PKQ-165); (a) would show him its total. **ANSWERED (a), PKQ-192.**
- **Q-9 Tax paid on purchases.** (a) An expense, because he does not claim it back; (b) kept apart to be claimed back, if the business is registered for sales tax. Follows PKQ-118 (tax is not in the item cost). **ANSWERED (b), as a setting, PKQ-256** (not the recommended option).
- **Q-10 Banks and wallets.** Which bank accounts, JazzCash / Easypaisa accounts and tills are in use now? Open question. **ANSWERED, PKQ-252:** one account each for the eight in use.
- **Q-11 Outside accountant.** (a) He gets print and CSV, no login; (b) a login that only looks. OPEN.
- **Q-12 Design.** Is the design OK? **ANSWERED: "design theek hai", PKQ-192.**
- **Q-13 Counted cash after a shift closes** (contract N-1). Today only a handover during the shift is written. (a) The cashier hands the cash over before closing and leaves only the next float; (b) somebody takes it later: who, and where is it written? Needed for 10.3. **ANSWERED (a), PKQ-254.**
- **Q-14 Supplier paid in cash** (N-2). (a) The payment and receiving forms ask "Counter or Office cash?"; (b) no question, sorted by hand later. Needed for 10.4. **ANSWERED (a), PKQ-257.**
- **Q-15 Which bank** (N-3). Receiving by bank, card or cheque stores no bank today. (a) Ask it on the form; (b) sort by hand. Needed for 10.4. **ANSWERED (a), and one payment may be part bank, part cash, PKQ-258.**
- **Q-16 Manager** (N-4). (a) Writes entries and sees only his own; (b) also sees ledger and trial balance, and with them the profit. Needed for 10.1. **ANSWERED (a), PKQ-192.**
- **Q-17 Month of a bill.** December's electricity bill paid in January: (a) it counts in the month it belongs to, December, and stands as "to be paid" until then; (b) it counts in the month it is paid. The design shows (b) in its example. Needed for 10.6. OPEN.

Q-8 (b) has a consequence: ledger and trial balance show the profit too, so the Accountant could then only write entries. Q-7 (b) needs no second look at the schema.
