# Opening stock written after the books began (bug 53), and two notices at the month close

Authority: owner PKQ-267, PKQ-268 (2027-01-01). Modules: Accounts, one read function of Inventory. Branch `fix/late-opening-stock`, migration `202612310960_accounts_late_opening_stock.sql` (written and proven, section 8). Builds on [10.4](mahir-10.4-purchase-stock-entries-contract.md) sections 3 to 5; where they differ, this text holds. Money and stock value: two reviewers. DEFAULT = technical choice, open to change.

**The fault:** bought 1,000, then opening stock 20 x 500 typed on 20 September. It is in the closing stock (11,000) and nowhere in the books: food used −10,000.

## 1. Rule P12
At the month close, in the same entry as P11 (`STOCK_MONTH`, `COUNT_n`): **`STOCK` debit, `OWNER_CAPITAL` credit**, the value of the month's late opening stock. Less than before (a later lock) = reversed.

**Food used = opening + purchases − returns (goods − discount) − wastage + late opening stock − closing.** Repro: 0 + 1,000 + 10,000 − 11,000 = 0.

**Why not an event of its own (`STOCK_OPENING` through `acc_post_event`):** it would fix the amount minutes after typing, when the rate is often not known or not final. Default price corrected from 500 to 600 before the month end: entry 10,000, closing 12,000, food −2,000 again. No rate yet: nothing to post, and the later rate brings the fault back. At the close both sides use one rate. It also needs no new event kind, skip, pending reason, lock rule or `source_ref`: the entry opens its month, as P11 does. Price of it: until the close the Owner's capital does not show the goods; the preview does.

## 2. Which rate
The one the average cost itself takes the goods for, so stock that still lies there adds exactly 0 to the food:

| Case, at the month's end | Rate |
|---|---|
| The item had an average when it was typed (e.g. second place) | that average |
| First receipt came after it | what that receipt mixed it in at: default price of that day, else the receipt's rate. Default changed since: worked back from the stored average |
| No receipt | today's default price, as the closing stock |
| Only a late receipt gives a rate | that rate, as the closing stock |
| No rate at all | 0 and listed ("Stock jis ka rate nahi", as today); taken at the close of the first later month that has one |

The quantity is the whole typed quantity: what was eaten since is food, at that rate. Amount, quantity and rate per movement are **stored with the close** (`late_items`). A reopened month is worked out again like its closing stock, and only the change is posted.

## 3. What counts
- Every `OPENING` movement written from 00:00 of the start day on. The opening entry holds the stock as it stood **before** the start day, so this is its exact complement: also an item typed on the start day before the cut-off. The cut-off does not matter, nothing is taken twice, and a corrected opening (same start day) changes nothing here.
- An opening movement has no date of its own: its day is the day of typing. So it is never late into a locked month, and `L`, `counts_from` and the pending list stay as they are.
- Still being saved at the close: `NOT_SETTLED`, asked again (as 10.4). No financial year for the day: no month to close yet; nothing is lost.
- Zero or minus quantity: the table refuses it. Another branch: never (place and item both of the branch).
- One item in two places: two movements. Goods really carried from the store but typed as opening stock also go to the capital: a transfer is the right form.

**Other ways stock appears**

| Way | Decision |
|---|---|
| Data import, demo data | same movement, same path: covered |
| Count difference, adjustment up (also one that corrects a mistyped opening quantity) | leave: food cost, 10.4 section 4. Section 9 Q-1 |
| Production output | leave: 10.4 section 4; the warning shows it when it matters |
| Transfer | inside one branch only: no value appears |
| Receipt | always has a bill: P1 |
| Stock without a rate inside the opening entry itself, rated later | leave: 10.2, listed there |

## 4. Data and functions (migration)
- `acc_month_close` + `late_opening numeric(18,2)` (default 0, ≥ 0, no NaN), `late_items jsonb` `[{ movement_id, item_id, quantity, rate, value }]`; the sum check and `_no_nan` have the new term. Old closes read 0 and still add up. Insert-only as before.
- New `inventory_accounts_late_opening_read(branch, from, to, known, also)`, invoker, SELECT only. `acc_month_figures` + `late_opening`, `late_unposted`, `late_items` at the end. `acc_close_month` patched in place.
- All pinned to the schema with `pg_temp` last, no `EXECUTE` for PUBLIC. The runtime role still cannot write a rule, a source or a close.
- **Builder, `runtime-grants.sql`, block 10.4b:** add `inventory_accounts_late_opening_read(text, date, date, timestamptz, uuid[])` to the `GRANT EXECUTE` list. Without it preview and close fail. `acc_month_figures` is in the list already, but was created anew: run the script after Up **and** after Down.
- No audit row of a new kind, so Activity (11.1) needs no words. A live copy gets the two columns with the migration, before it receives rows.

## 5. Existing data
The migration writes no entry and changes no stored figure.
- **Open month:** right at its close.
- **Month closed before with a wrong food cost:** stays. The Owner reopens it and closes it again: P12 10,000, food used +10,000, closing and all later months unchanged (proven, also with a later month closed). A later month never takes it by itself: its own food would be wrong by that amount.
- **Finding them:** Checks (section 6).

## 6. API
| Route | Change |
|---|---|
| `GET /months/:id/close-preview`, `GET /years` (`close.figures`) | `figures.late_opening: string`, always there. `FIGURES` in `source-sql.ts`; `food_used` and `other_used` keep their formulas |
| `GET /checks?month=` | `unbooked_opening: { item_name, location_name, date, quantity, unit }[]`: for a **locked** month of the books, rows of the read function (its month, `also` NULL) that are not in `late_items` of the last close; else `[]`. Not empty: `all_equal` false; not counted in `differences`. CSV section "Opening stock not in the books" |

S-9a (P1, P3, P10 per day) and S-9b stay. `POST /months/:id/lock` is unchanged. No API field for the two notices: the screen has what it needs. `late_items` is not sent.

## 7. Screens (`MonthClose.tsx`, `YearsPage.tsx`, `ChecksPage.tsx`)
1. **Due line, the first thing in the close window** (above the blocked notice), when the Due section is shown: "3 Due orders ke paise abhi baqi hain. List neeche hai." ("1 Due order ke paise ..."). The section below stays as it is.
2. **Food table,** after purchases: "+ Shuru ka stock jo baad mein likha", only when not 0 (like "Wapsi mein ..."). Preview and saved month. There is no print of the month's figures.
3. **Food cost below zero:** when `food_used` < 0 (the food cost is that plus wastage, so it cannot be below zero alone; `other_used` alone below zero is no warning: adjustments and count differences explain it). One helper, compare the string's sign, no float.
   - Close window, warning notice right above the food table: **"Khane ka kharcha minus mein hai. Aakhri stock, shuru ke stock aur kharid se zyada nikal raha hai."** Then "Aam wajah:" "Kisi supplier ka bill nahi likha gaya", "Ginti mein maal zyada likha gaya", "Stock adjustment se maal barhaya gaya", "Kisi item ka rate badla". Last: "Pehle yeh dekh lein. Mahina phir bhi band ho sakta hai." (second sentence left out when `refusal` is set).
   - Not shown while `EARLIER_MONTH_OPEN` or `MONTH_HAS_UNPOSTED` blocks: the figure is not complete and the reason stands above.
   - Saved month: same notice and reasons, plus "Shuru ka stock hisaab shuru hone ke baad likha gaya tha"; last sentence "Theek karne ke liye Owner mahina dobara khole aur phir band kare." Years page: badge "Kharcha minus mein" on the month.
   - No lock condition, no tick, `can_lock` and `blocked_by` unchanged.
4. **Checks:** block "Shuru ka stock jo hisaab mein nahi laga" (Item, Jagah, Din, Kitna) with "Owner yeh mahina dobara khol kar band kare, phir theek ho jayega."; also in the print.

## 8. Proof (PostgreSQL 16, throwaway schemas, removed; through the API and the real migrate command)
- Up, Down (functions, rights, columns, checks, triggers, views equal to 0950 after the grants script), Up again the same, re-run no-op; table contents unchanged by Up and Down on books with two closed months. Down refused once a close took or listed such stock.
- Repro: food 0, 5010 = 0, capital +10,000, Checks equal. Closed wrong on the old schema (−10,000), upgraded, a late bill of that month written, reopened, closed: food 0, all three months equal.
- Ten items in one month, each case of section 2, 15 of 20 used, all used before the first receipt, typed on the start day before the cut-off, typed the day before the start (opening entry only): food exactly what was used. Without a rate: taken next month; then a price set and the earlier month closed again: that one takes it, the later month is red on Checks until closed again, then right.
- Uncommitted opening at the close: `NOT_SETTLED`. TEMP tables, other branch, runtime role writing P12 or a close, NaN: no effect or refused. Dump and restore: equal, next month locked there. 1,000 opening items: figures in 0.1 s.
- Old tests with the grant added for the run: 27 files (10.1 to 10.4b, 11.1 accounts, four migration lists), 264 tests, 260 pass; the 4 that fail are the lists of migrations below.
- Not done: the mutations and the full suites (builder, QA).

## 9. Acceptance, tests, questions
| # | Criterion | Test |
|---|---|---|
| T-1 | Repro; entry lines, narration, `late_opening`; Checks equal | integration |
| T-2 | Every row of section 2, and part used | integration |
| T-3 | Typed before the start day, on it before the cut-off, after it: once each | integration |
| T-4 | No rate, rated next month; earlier month closed again | integration |
| T-5 | Upgrade with a month closed wrong: `unbooked_opening`, reopened, right; Down exact and refused; second Up | integration |
| T-6 | Reopened without a change: no entry; a Manager with the lock right closes too | integration |
| T-7 | Other branch, TEMP tables, runtime role, NaN, open transaction | integration |
| T-8 | `food_used`, `other_used`, CSV, `all_equal` with and without `unbooked_opening` | unit |
| T-9 | Due line first, 1 and 3, none at 0 or LOCKED; row only when not 0; the warning at −0.01, not at 0.00; both blockers; button enabled; saved month, badge; Checks block | frontend |

Dates come from today (`accountsDays`, as in [the Due contract](month-close-due-orders-contract.md) section 6): must hold on 1 January, on the 1st, and in July (new financial year).

**Mutations that must fail a test:** capital and food swapped; P12 left out of the entry, or out of `food_used`; rate = today's default always; rate = average at the month end; the start of the month taken as the cut-off; the month's end left out; carried items left out, or also carried when they had a value; `late_booked` left out (posted twice at the second lock); branch left out; warning at `<= 0` or on `other_used`; warning in `blocked_by`.

**Old tests that may change:** lists of migrations (`item-postgres`, `uom-brand-pack`, `pos5-migration`, `pos6-db`), exact `figures` objects and frontend fixtures (new field), `docs/reference/*` regenerated, `MODULE-BOUNDARIES` (new read function). No figure of an old test changes.

**Deploy:** backup, migration, `runtime-grants.sql`, API and screens together. **Recovery:** Down while no close took such stock; after that only forward.

**Q-1 for the owner (not blocking):** an opening quantity typed wrong is corrected by a stock adjustment, and that difference stays in the food cost. Should it go to the Owner's capital too? DEFAULT: as today.
