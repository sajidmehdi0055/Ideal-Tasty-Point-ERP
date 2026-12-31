# Fix: the order number in Bill wise, and the time in the sale reports' CSV files

Module: POS sale reports. Owner's instruction 2026-12-31 12:37: numbers 4 and 8 of the bug list, "Alag chhoti branch par theek karo, main 20735f78 se, ek reviewer." Branch `fix/bill-wise-order-number-and-time`. Display only: no figure, API, migration, permission or dependency changes.

1. **Order number (MAJOR).** Bill wise and Kitchen & delivery time > Der wale orders showed the token as "#5"; everywhere else "#5" is the order number. Now "#6 · T5" (`orderAndToken` in `sales-format.ts`), as the Day report already writes it; the Day report uses the same function. Without a token: "#6".
2. **Time in the CSV (MINOR).** `paid_at` of Bill wise was the UTC instant (five hours back, sometimes the day before). Now "2026-12-31 02:26:05" in Karachi time, as the stock exports (`karachiDateTime`; the new `moment` cell in `csv.ts`). The same mistake stood in the other sale reports of Phase 8 and is fixed with it: Registers (`opened_at`, `closed_at`), Der wale orders (`written_at`), Cancellations (`cancelled_at`, `deleted_at`), Discounts (`given_at`).

3. **Time in the other CSV files** (owner 2026-12-31 13:32: "han kr do"; branch `fix/csv-times-karachi`, on top of the one above). The same mistake, fixed the same way: Day report (sections shifts and actions, also the time in `unpaid_bill_printed`), Done orders (`order_time`, `paid_time`), accounting entries (`Written at`), Wastage (`at`, `decided_at`), Stock adjustments (documents and lines). Only the text of these cells changes.

Complaints, Reviews and Customers (`feedback-csv.ts`, `customer-csv.ts`) are fixed by the CRM chat on its own branch.

4. **Day report on a phone** (bug list 2, number 37; owner 2026-12-31 17:52: "Table side par scroll ho ya lines neeche neeche aayein. Ise fix/csv-times-karachi mein daal do"). Below 768 px a cell of every table of the page is as wide as its text, up to 240 px, headings stay on one line, and the table scrolls sideways inside its card. Laptop, A4 print and the 80 mm summary are unchanged. Number 49 is left for a later design (his word).

**Acceptance.** Both pages show and print "#order · Ttoken", "#order" without a token; the search of Bill wise by order number finds the row that shows that number; CSV times equal the screen, also after midnight; an open register has an empty `closed_at`; amounts and all other columns are unchanged.
