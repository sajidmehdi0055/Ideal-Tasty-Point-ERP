# Mahir parity slice 10.2 — Opening balances

Status: **CONTRACT for the build.** Module: Accounts (read functions owned by POS and Inventory). Branch `feat/mahir-10.2-opening-balances`. Owner answers: PKQ-192, 251, 252, 253, 256 ([OWNER-QUESTIONS](OWNER-QUESTIONS.md)). Builds on [10.1](mahir-10.1-ledger-core-contract.md) (called "10.1" below). Design: `docs/design/mahir-10/Year.dc.html`, block "Purane baqaye". **Money: two separate reviewers.**

## 1. What is built, what is not
**Built:** one opening entry per branch with a preview, its correction, the mark cash / bank / wallet on an account, the read functions.
**Not built:** automatic entries and coverage of late records (10.3 / 10.4), link of a payment method to an account (10.3), purchase tax setting (10.4), cash and bank book (10.5). No POS or Inventory table, rule or screen changes. No new permission code, no new dependency.

## 2. The opening entry
- **Kind `OPENING`**, written by an **Owner only** (also in the database), so it counts at once. Routes use the existing Owner-only code `accounts.period.reopen`, as the set-up does.
- **Start day** = first day of the first month that is not locked. If the trial takes longer than planned, the Owner locks the unused months and the books begin later. Earlier months then stay locked (`MONTH_BEFORE_START`). An entry dated before the start day that still counts is refused (`ENTRIES_BEFORE_START`), also while it or its reversal waits for the Owner: reverse it first, on its own day (section 5). Not before the day has come.
- **Cut-off** `acc_entry.cut_off_at` = the server's time of the preview, in whole milliseconds, not the time of saving.
- **Lines:** debit = "Hamare paas", credit = "Dena hai". One line per account typed, one for stock, and **one per customer, supplier and rider** with the name id: the checks S-4 to S-6 of 10.1 need the names. The last line is `OWNER_CAPITAL` with the difference (debit if we owe more than we have, no line if 0). Amounts of 0 get no line.
- **Size:** 5,000 lines for `OPENING` and its reversal, 200 for every other kind as before. The whole entry is checked by its last line only, not by every line (same rules). Measured, whole request, test server: correction (reversal and new entry) of 500 lines 0.2 s, 2,000 0.4 s, 5,000 1.0 to 1.5 s; a first save is faster. Above: `OPENING_TOO_MANY_LINES`.
- **Accounts allowed:** active, groups asset, liability and owner.

## 3. Where each figure comes from

| Row | Source | As of |
|---|---|---|
| Counter cash | Software: last shift's `counted_cash` of each counter, 0 without a shift | Close of the last business day before the start day |
| Customers (minus = his advance) | Software: `pos_customer_ledger` | The same close, plus old balances (`OPENING`) typed up to the cut-off |
| Rider cash, rider debt | Software, as the day report's `R4_riders` | The same close |
| Suppliers (minus = he owes us) | Software: `supplier_ledger_line`; a cheque only when cleared (PKQ-158) | Records dated before the start day and written up to the cut-off; newest opening version written up to the cut-off, whatever its "as of" date |
| Stock | Software: quantity × rate of the Stock value report (6.1: average, else default price), as written by the beginning of the start day; late records: rule below | Beginning of the start day, plus goods on receipts dated before it and differences of counts made for a day before it (4.7), if written up to the cut-off |
| Office cash, petty cash, bank, wallet, machinery, any other asset or liability | Typed by the Owner | He reads them for the beginning of the start day |

- **Counter cash is not typed** (Architect's DEFAULT; the design says only "Ginti karke"). It is the cashier's own count. Rule C14 of 10.1 begins from that count; another typed amount would leave a lasting difference in check S-2.
- **The day before must be closed:** while a business day dated before the start day is open, saving is refused (`OPENING_DAY_NOT_CLOSED`).
- **Late stock records — DEFAULT of this chat, told to the owner (PKQ-259)** (dated before the start day, written after its beginning, up to the cut-off): a receipt comes in at its **own landed cost**; a return to the supplier goes out at the cost it came in at; a count difference (4.7) counts at the average in force at the beginning of the start day. An average written later is never used: it holds purchases and usage of the first month. Examples: 10 at 100, a bill of the start day 10 at 900, a late bill 1 at 100 = 1,100; 10 at 100, 9 used on the start day, a late bill 10 at 200 = 3,000. Wastage and production always carry the day they were written, so they are never late.
  - No average and no default price by then: the unit cost of the item's late receipts, as the receipt costing does (4.1 D-2).
  - Below zero at the beginning of the start day: the missing goods came out of the late receipt, so what is left is valued at that receipt's cost. If count differences would take away all the stock is worth, or more, although some is left, one mixed rate of what was there and what came late is used: 2 at 100, late 10 at 10, late count 9 = 9 × 25 = 225. Never a value below zero, nor a zero for goods that cost something.
  - Nothing late: exactly the Stock value report of the day before.
- **Stock without a rate** (also batch items, 6.1 D-8) and minus stock are listed by name and left out of the total. Saving then needs `accept_unvalued_stock: true`; the stock line's remark says how many items were left out. Never a silent zero.
- **Bank:** the statement balance, without taking off uncleared cheques; the supplier's balance still holds them, and both fall when the cheque clears (P6).
- **Every active account marked cash, bank or wallet, and office cash, needs an answer**, 0 allowed (`OPENING_MONEY_MISSING`), so none is forgotten.
- **Not typed:** accounts with a name list, `STOCK`, `COUNTER_CASH`, `OWNER_CAPITAL`, `OWNER_DRAWINGS`, `PAST_PROFIT`, the two suspense accounts (`OPENING_ACCOUNT_NOT_TYPED`). `CARD_CLEARING` (card money not yet in the bank) and `SALES_TAX` (collected, not yet paid) may be typed.

## 4. Preview and saved entry are the same
The figures are "as of", computed from records that are only added, so they do not move while the Owner types.
1. The preview answers `cut_off_at` and `figures_hash` (SHA-256 of the software rows in a fixed order).
2. Saving, in one READ COMMITTED transaction: lock `acc_opening:<branch>`; `acc_writers_settled()` (no older write transaction still open; retry for up to 3 seconds, then `OPENING_TRY_AGAIN`); **in later statements** read the figures again with the same `cut_off_at`; compare the hash.
3. Different (a default price was edited, or a record begun before the cut-off was committed after the preview): 409 `OPENING_FIGURES_CHANGED` with the new figures; nothing is saved; the page shows them, keeps what he typed, and he saves again.

A record written after the cut-off is not lost: 10.3 / 10.4 post it (section 6). The guard repeats the settle check at the insert.

## 5. Correction
- `POST` with `replaces_entry_id` and `reason`: reversal and new entry in **one transaction**, so there is never none and never two. The reversal stands on the **start day**, not today (exception to 10.1 rule 6). The start month must be open: else `MONTH_LOCKED`, and the Owner reopens it with a reason.
- The ordinary reversal route refuses an opening entry (`ENTRY_IS_OPENING`), and `allowed` of the entry shows no reversal.
- **Date of every other reversal:** while the branch has no live opening entry, the day of the entry it reverses, not today; that month must be open, else `MONTH_LOCKED`, and the Owner reopens it. So a practice entry leaves nothing behind after the start day. Once an opening entry is live: today (10.1 rule 6). The database sets the date; a reversal and the save of the opening take the same lock `acc_opening:<branch>`.
- **Old and new side by side:** a correction reads the software figures again, so a figure can change without a new record (a default price edited since). The preview therefore also answers the saved entry with its figure per account and the Owner's capital, and the page shows both before he saves.
- No automatic entry in the branch yet: the corrected opening takes a new cut-off. Once one exists it keeps the first day and cut-off, otherwise a record could be in the opening and in an automatic entry (`OPENING_CUT_OFF_FIXED`). The preview then uses the old cut-off.
- A wrong customer or supplier balance is corrected in its own list, never here.

## 6. Handed to 10.3 / 10.4 (stated here, built there)
- Nothing is posted for a branch without a live opening entry. The worker takes `acc_opening:<branch>` before it decides what is covered.
- **Covered, never posted:** business days dated before the start day; customer `OPENING` rows written up to the cut-off; supplier opening versions written up to the cut-off; purchase and stock records dated before the start day and written up to the cut-off.
- **C12 / P9:** customer opening rows and supplier versions written later are posted against `OWNER_CAPITAL`; P9 posts new minus previous version, the first one measured from the covered version. This narrows 10.1 section 5.5: for typed old balances only the time of writing counts, not their "as of" date.
- Other records dated before the start day but written later are posted on the start day, or today if that month is locked (10.1, 5.4 and 5.5).
- S-5 holds for days closed after the cut-off. The read functions take any day, so 10.3 can use them for S-2, S-4 and S-5.
- **Purchase tax (PKQ-256): nothing in 10.2.** 10.4 adds a second system account "Kharid ka tax, wapas lena hai" (asset) beside `PURCHASE_TAX` (expense), and the Owner's setting chooses the account for new bills. No group ever has to change, and "no" later leaves old bills as they were. `PURCHASE_TAX` takes no hand-written line, so waiting costs nothing.

## 7. Money accounts
`acc_account.money_kind`: `CASH`, `BANK`, `WALLET` or empty; only on an ordinary asset account. The API answers `CASH` for `COUNTER_CASH` and `OFFICE_CASH` from their system key (no stored mark, no change of existing rows). One column is enough: it tells this page what must be typed and which source text to show, 10.3 which accounts a payment method may be linked to, 10.5 which book an account belongs to. The method link itself is a table of 10.3.
- Extra accounts: `POST /accounts` of 10.1 with `money_kind`; `PATCH` changes it. New set-ups mark 1110 `BANK` and 1120 `WALLET`; where the set-up already ran, the Owner marks them. Petty cash is `CASH` (PKQ-252). The real names are typed at set-up and **never** written in the repository, tests or screenshots.

## 8. Data: `202612310710_accounts_opening_balances.sql`
- Additive: `acc_entry.cut_off_at` (set exactly for `OPENING`), `acc_account.money_kind`, line number up to 5,000, function `acc_writers_settled()`. The guards of entry, month and line are re-created with the rules above; audit, numbering and insert-only are those of 10.1. The cut-off is in the entry's audit row.
- Read functions instead of views, because they take a day and a cut-off: `pos_accounts_last_close_read`, `pos_accounts_opening_read` (POS); `inventory_accounts_supplier_read`, `inventory_accounts_stock_read` (Inventory). SELECT only, caller's rights, fixed `search_path`, first parameter the branch; Accounts always passes the session's branch.
- Down refuses once an opening entry or a money mark exists; otherwise it restores the 10.1 schema exactly. Recovery with data: go forward with a new migration.

## 9. API (`/api/accounts`, conventions of 10.1 section 7)

| Route | Permission | Errors besides 400 / 403 / 404 |
|---|---|---|
| `GET /opening-balances` | `ledger.view` or `period.reopen` | Saved entry per account (totals, no names), or `null`; `start_date` |
| `GET /opening-balances/preview` | `period.reopen` | 409 `NOT_SET_UP`. Answers `start_date`, `cut_off_at`, `figures_hash`, software rows (per account: debit, credit, named parts), `unvalued_stock[]`, accounts to type (each with its `saved` amounts), `replaces_entry_id`, `saved_entry`, `blocked_by[]` (codes that would refuse the save) |
| `POST /opening-balances` `{ cut_off_at, figures_hash, lines: [{ account_id, debit or credit }], accept_unvalued_stock, replaces_entry_id?, reason? }` | `period.reopen`, `Idempotency-Key` | 409 `OPENING_EXISTS`, `OPENING_FIGURES_CHANGED`, `OPENING_TRY_AGAIN`, `OPENING_DAY_NOT_CLOSED`, `OPENING_UNVALUED_STOCK`, `OPENING_CUT_OFF_FIXED`, `OPENING_TOO_EARLY`, `ENTRIES_BEFORE_START`, `MONTH_LOCKED`, `REVERSAL_EXISTS`; 400 `OPENING_MONEY_MISSING`, `OPENING_ACCOUNT_NOT_TYPED`, `OPENING_EMPTY`, `OPENING_TOO_MANY_LINES`, `OPENING_CUT_OFF_INVALID` |
| `POST /accounts`, `PATCH /accounts/:id` | as 10.1 | new field `money_kind`; 400 `MONEY_KIND_NOT_ALLOWED` |
| `POST /entries/:id/reversal` | as 10.1 | 409 `ENTRY_IS_OPENING` |
| `POST /months/:id/reopen` | as 10.1 | 409 `MONTH_BEFORE_START` |

- Every new guard prefix is mapped, `OPENING_WRITERS_RUNNING` to `OPENING_TRY_AGAIN`. The same key gives the same entry; the reversal of a correction uses the key `opr_` + SHA-256 of the caller's key.
- **Boundary:** Accounts calls the four functions only; it reads no POS or Inventory table for a figure.

## 10. Screen: block on "Saal aur mahine", below the months
- Title "Purane baqaye, <date> ko". Columns "Khata", "Raqam kahan se", "Hamare paas", "Dena hai / Owner ka"; footer "Kul". Last row "Owner ka lagaya hua paisa", "Baqi raqam (khud)", recomputed while he types.
- Source texts: "Cashier ki aakhri ginti se (khud)", "Ginti karke" (cash), "Bank statement se", "App ka balance" (wallet), "Customers ki list se (khud)", "Riders ke hisab se (khud)", "Suppliers ki list se (khud)", "Stock ki ginti se (khud)", "Andaza, aap batayein" (other assets).
- Software rows are read only and open to their names. A list with both signs shows both columns. Rider rows appear only if not 0.
- Additions to the design: "Khata shamil karein" (another asset or liability), the list of items without a rate with a tick "In ke baghair save karein", the button "Purane baqaye save karein" with a confirmation, and, after saving, "Durust karein" (asks the reason).
- Before saving, the page reminds: count every stock place on the last evening, close the last business day, enter old supplier and customer balances first. A person with `ledger.view` sees only the saved block. Typed amounts are not stored before saving; the page warns when he leaves it.

## 11. Acceptance and tests
1. The design's example gives 3,370,000 on both sides and capital 2,900,000. Negative capital, supplier who owes us, customer advance: right side, right name.
2. Every row of section 3 alone, with records before, on and after each border (a close at 02:00 on the start day; a bill dated before and written after; a cheque not cleared). POS figures equal the last closed day's report; stock equals the 6.1 report of the day before when nothing was written late.
3. Items without a rate and minus stock are listed; saving without the tick is refused.
4. Records written after the preview change nothing; a changed default price gives `OPENING_FIGURES_CHANGED`; a write transaction open since before the cut-off gives `OPENING_TRY_AGAIN`, and after its commit its record is in the figures.
5. Parallel saves: one entry. Parallel corrections: one new entry. Correction restores all balances on every day from the start day; kept cut-off once an automatic entry exists.
6. Accountant and Manager: 403, and refused by the database. Other branch: no figure, 404. No update or delete by any role. Same key, one entry.
7. Unused first months locked: the start day moves; reopening them is refused.
8. 600 customers with credit: saved, shown, reversed.
9. Migration: fresh, re-run, upgrade from 202612310700 with data, grants, down refused with data and exact without. The test must not assume that this migration is the newest.
10. Screenshot against the design, on invented names.

**Old tests that must pass:** all of 10.1, 4.4, 4.7, 6.1, POS customers, riders and day report. **Legitimately changed:** in the 10.1 ledger test `OPENING` leaves the list of kinds not built; in the 10.1 migration test the exact grants gain `cut_off_at` and `money_kind`; generated `docs/reference/*` (`npm run db:reference`).

## 12. Known limits
- Sales between midnight and the close of the last day leave stock after the beginning of the start day; their food cost falls in the first month.
- Records of the store trial that were only practice count in the figures. They must be cleaned up in their own lists before the start; a rule for it belongs to the trial plan.

## 13. As built (backend)
- **Shapes:** `backend/src/accounts/domain/opening.ts` (`openingInputSchema`, `OpeningPreview`, `OpeningBalances`); `Account.money_kind` in `domain/ledger.ts`. `POST` answers 201 with the same `OpeningBalances` as `GET /opening-balances`. Before the set-up that `GET` answers both fields `null`.
- **Preview:** `software_rows[]` (account, debit, credit, `parts[]`: `id`, `name`, `debit`, `credit`, `counted_at`; for counter cash one part per counter, also one counted at 0, with the time of its count; `counted_at` is null for names; none for stock), `unvalued_stock[]` (one row per item and place, `reason` `NO_RATE` or `MINUS`), `typed_accounts[]` with `required` and `saved`, `blocked_by[]` (`OPENING_TOO_EARLY`, `MONTH_LOCKED`, `ENTRIES_BEFORE_START`, `OPENING_DAY_NOT_CLOSED`) and `open_day_date`.
- **Preview of a correction:** `saved_entry` = the saved opening, same shape as `entry` of `GET /opening-balances` (its rows hold the Owner's capital); null for the first one. `typed_accounts[].saved` = `{ debit, credit }` of the saved entry; a money account without a line was answered 0 and has `0.00` on both sides. It is null for an account that was not in the saved entry, and for a money account made or changed since: when a mark was set is not known, so he is asked again instead of a silent 0. No new column.
- **Guards against a TEMP table of the caller:** every function this migration creates or re-creates, and every function of 10.1, has a fixed `search_path` (the audit writer and the month maker had it already). The down migration takes it off again.
- **Extra fields of an error:** `OPENING_FIGURES_CHANGED` `figures` (as in the preview); `OPENING_UNVALUED_STOCK` `unvalued_stock`; `OPENING_MONEY_MISSING` `accounts`; `OPENING_ACCOUNT_NOT_TYPED` `account`; `OPENING_DAY_NOT_CLOSED` `open_day_date`; `OPENING_CUT_OFF_FIXED` `cut_off_at`; `OPENING_TOO_MANY_LINES` `lines`, `max_lines`.
- **Further answers:** 409 `NO_YEAR` when every month is locked; 409 `NOT_SET_UP` also on `POST`; 404 `ACCOUNT_NOT_FOUND`, `ENTRY_NOT_FOUND`. A correction of an entry already corrected is `REVERSAL_EXISTS`. `OPENING_DATE_INVALID` of the guard (a month changed during the save) is answered `OPENING_TRY_AGAIN`.
- **Hash** covers the start day and ids, not names: a renamed customer changes no figure.
- **Lock order of a save:** the caller's key, then `acc_opening:<branch>`, then the user's row. The user's row gives the transaction its id; taken first, two saves would wait for each other in the settle check.
- **Items left out** are counted in the stock line's remark and in the narration (a stock of 0 has no line).
- `allowed.reopen` of a month before the books begin is false. `money_kind` in a `PATCH` of any system account is refused, also `null`.
- **Reversal before the books begin** (section 5): the guard and the service both take `acc_opening:<branch>` before any month row; the service also before the user's row. A reversal written before this migration keeps its date (nothing is changed): one of a practice entry that is dated on or after the start day still moves the balances between the two days.
- **Known, accepted:** the settle check covers the whole PostgreSQL server. A write transaction of another database on it that stays open for more than 3 seconds also gives `OPENING_TRY_AGAIN`; saving again is enough.

**Screen** (`frontend/src/features/accounts`: `OpeningBalances.tsx`, `opening.ts`):
- Shown to type from the start: every `required` account and the ordinary assets (no system key); any other account comes with "Khata shamil karein". A typed amount stands on the account's own side (asset: "Hamare paas", else "Dena hai"); a minus puts it on the other side (bank below zero).
- Extra to section 10: "Raqam dobara layein" reads the figures again and keeps what was typed; a correction names the saved accounts that are switched off now and would be left out; the correction's reason is a field of the block, so a changed figure does not lose it.
- **Correction:** every account whose figure differs from `saved_entry` has "Pehle ..." under the new figure, also a software row that is gone (0 now) and the capital; the confirmation lists them as "Pehle / Ab", stock and the other software rows first, or says that nothing changed. Inputs start with `typed_accounts[].saved`; null stays empty.
- Counter cash opens to its counters, each with its amount and the time of its count.
- The tick counts for one list of left out stock only; another list needs a new tick. `replaces_entry_id` is the entry the page showed, so a correction by someone else meanwhile is refused (`REVERSAL_EXISTS`).
- Moved to a shared place, old imports still work: `lib/money.ts`, `lib/use-request-keys.ts`, `ErrorBox` in the design system.
