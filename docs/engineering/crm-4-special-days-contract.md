# CRM-4 — Special days: build contract

Module: POS (customers). Branch `feat/crm-4-special-days`, on CRM-3 ([contract](crm-3-follow-up-calls-contract.md)). Sources: PKQ-345, PKQ-367 (OWNER-QUESTIONS). Design (owner OK 2026-12-31 02:25): [Days](../design/crm/Crm4Days.dc.html), [Customer](../design/crm/Crm4Customer.dc.html), [Phone](../design/crm/Crm4Phone.dc.html).

**OWNER** = decided by the owner. **DEFAULT** = this chat's choice, the owner may change it.

**Review:** one combined QA + Security reviewer is enough: no payment, bill, credit, stock, or right over them changes. Condition, as CRM-2: in `insertCustomer` / `updateCustomer`, whose one statement also writes `credit_allowed` and `credit_limit`, the present parameters keep their numbers and values, and the diff only adds the five columns (after them) and R-3. The lock, the audit's `balance` and the confirm step for credit stay. If the diff changes more there, two reviewers.

## 1. Built / not touched

Built: a birthday without a year, two named days, the screen "Special days", "Khaas din" on the customer's page and in the Customers form, `special_date` on a call.

Not touched: Counter (routes and quick-add screen), kitchen, orders, bills, credit, customer lists, CSV, the calls' own rules. No message, no call by itself, no notification. No new permission code.

## 2. Rules

**The days**
- **R-1 OWNER** A birthday, and up to two own named days. A birthday may be day and month without a year. A named day has no year; its name is 1 to 60, one line (**DEFAULT**).
- **R-2 DEFAULT, one birthday:** with a year it is in `date_of_birth` as today, without one in `birthday` (`MM-DD`). Never both.
- **R-3 DEFAULT, the last one written wins:** a `date_of_birth` with a value clears `birthday`, a `birthday` with a value clears `date_of_birth`. `null` clears only its own field, so a save with `date_of_birth: null` leaves `birthday` alone. Both with a value in one request: 400.
- **R-4 OWNER** Only Owner and Manager write the named days. `customer.credit.manage` alone does not ensure this (an Owner can tick it for anybody). So `special_days` needs `customer.credit.manage` **and** `crm.followup.manage`, which no other role can hold; the database repeats it. The birthday keeps the right of `date_of_birth`.
- **R-5 DEFAULT, reading:** named days are sent only with `crm.followup.manage`. `birthday` goes, as `date_of_birth`, to everybody with `customer.view` on the customer's detail, so a Cashier's page shows "Khaas din" with the birthday only. Lists, CSV and Counter answers carry neither.

**The list**
- **R-6 OWNER** For Owner and Manager (`crm.followup.manage`): the next 7 days, or 30, today first. **DEFAULT** today counts: 7 = today and the 6 days after. Days are calendar days in Asia/Karachi by the database clock.
- **R-7 OWNER** 29 February shows on 28 February in a year without it; in a leap year on the 29th only. The year's end is not special: on 31 Dec the list goes on with January.
- **R-8 OWNER** With a year the age he turns is shown: the year of the shown day minus the year of birth. **DEFAULT** the day of birth itself is not a birthday.
- **R-9 OWNER** Left out: "do not contact" and switched-off customers. A blacklisted one is shown with his mark.
- **R-10 DEFAULT** One row per customer and day: two days are two rows, also on one date. Order: date, name, customer id, then birthday, first, second day.

**The call**
- **R-11 OWNER** One tap opens the present dialog, filled in: kind `SPECIAL_DAY`, day = the day itself, subject "Salgirah, 31 Dec" / "Shadi ki salgirah, 1 Jan". Everything can be changed.
- **R-12 OWNER** A customer with an open call gets no second one: "Call pehle se baqi hai", no button, on each of his rows.
- **R-13 DEFAULT, "Baat ho chuki":** the call made here keeps in `special_date` which day it was for, whatever its due day becomes. A row is done when a call with **this customer and this exact date** was closed by an answer other than `WRONG_NUMBER`; the last such answer is shown and there is no button. So a talk about 2 January does not mark 4 January, and last year's talk does not mark this year's. Two days on one date share the mark. After `WRONG_NUMBER` the answer is shown and the button stays; "no answer" leaves the call open (R-12); a cancelled call counts for nothing.
- **R-14 DEFAULT** A call made elsewhere, or whose kind is changed in the dialog, has no `special_date` and marks nothing here once answered. A row may show both "Baat ho chuki" and "Call pehle se baqi hai" (a later call for something else).

## 3. Database

`202612310800_pos_customer_special_days.sql` (additive) with grants in `runtime-grants.sql`. Plain columns, no table: at most two days, and their history is in `pos_money_audit` CUSTOMER.

- `pos_customer`: `birthday`, `special_day_1`, `special_day_1_name`, `special_day_2`, `special_day_2_name`. Days are `MM-DD`, checked against the calendar (`02-29` is valid). `birthday` never beside `date_of_birth`; day and name together; the second only after the first. A trigger refuses a change of the named days by anyone but Owner or Manager.
- `pos_follow_up_call.special_date`, only with `SPECIAL_DAY`; fixed after making by the present guard and by the grant (INSERT only).

Down refuses while any of it is filled (recovery: restore a backup). The live copy publishes the whole schema and the backup is a full dump: nothing to change there; the copy gets the migration like any other. No index: the list reads the branch's customers.

**Proven on throw-away databases (PostgreSQL 16):** fresh run of 94 migrations, second run nothing to do; upgrade from 0760 with 20,000 customers, all present values unchanged; Down gives exactly the schema of 0760 and Up again the same; Down with data refused, nothing changed; grants twice; dump and restore with data; as the runtime role all 366 days, wrong days and names, both birthdays, a Cashier writing or removing a named day (refused) and saving another field beside one (allowed), `special_date` with another kind or changed later (refused).

The list, proven for 31 Dec, 28 / 29 Feb of 2027 and 2028, and a page break between two days of one customer. With 20,000 customers and about 34,000 days, finding the rows of a page takes **35 ms** (levels and calls of the page come on top). Join day and customer by equality; the first try with `= ANY(array)` took 1.4 s:

```sql
WITH n AS (SELECT today + i AS day FROM generate_series(0, $days - 1) i),
w AS (SELECT day, to_char(day, 'MM-DD') AS md FROM n
      UNION ALL SELECT day, '02-29' FROM n WHERE to_char(day, 'MM-DD') = '02-28' AND to_char(day + 1, 'MM-DD') <> '02-29')
-- customer c CROSS JOIN LATERAL (VALUES (0, COALESCE(c.birthday, to_char(c.date_of_birth, 'MM-DD')), NULL), (1, ...), (2, ...)) d(slot, md, name)
-- JOIN w ON w.md = d.md; slot 0 also: date_of_birth IS NULL OR date_of_birth < w.day
```

Read `today` once per request. Open call, answer, level and last order only for the customers of the page.

## 4. API

`GET /api/pos/special-days?days=7|30&limit&cursor` (`crm.followup.manage`; `days` starts at 7; strict query; cursor `[date, lower(name), customer id, slot]`, paged as the other lists). A row:

`{ date, in_days, what: 'BIRTHDAY' | 'NAMED', name: string | null, age: number | null, customer: { id, name, phone, blacklisted, level, last_order_at }, open_call: boolean, answered: { at, answer } | null }`

`in_days` 0 = today. `name` is null for a birthday. `answered` = the last closing answer for this date (R-13), also `WRONG_NUMBER`.

Present routes, additions only:
- `POST /api/pos/follow-up-calls`: `special_date?`, only with `SPECIAL_DAY` and exactly one customer (400 `VALIDATION_ERROR`), today to 365 days ahead (400 `FOLLOW_UP_DATE_INVALID`). It is part of the request's hash; a body without it hashes as before.
- `POST` / `PATCH /api/pos/customers`: `birthday?: 'MM-DD' | null`; `special_days?: [{ name, day: 'MM-DD' }]`, 0 to 2, replaces both; the first in the list is day 1. `special_days` without the second right of R-4: 403. The answer is as before, without the days. Not in `profileFields`, so the Counter's route still refuses both.
- `GET /api/pos/customers/:id`: `birthday: 'MM-DD' | null`; with `crm.followup.manage` also `special_days: [{ name, day }]`. Read by a statement of its own, **not** in `CUSTOMER_SELECT` or `PROFILE_COLUMNS` (as CRM-3's mark).

Audit: UPDATE has `birthday`, `date_of_birth` and `special_days` before / after when they change, also when R-3 clears one; CREATE has them when given. Same values: nothing written.

## 5. Screens

**Special days** `/pos/special-days` (`pay/SpecialDaysPage.tsx`; menu Customers, after Follow-up calls, `crm.followup.manage`, hidden as that entry is). "Muddat": "Agle 7 din" · "Agle 30 din". Columns Kab, Customer, Kaun sa din, Level, Aakhri order, and the button. Kab: "Aaj", "Kal" with the date, else weekday with the date. "Salgirah", under it "35 saal". "Blacklist". Name opens the customer's page and "back" returns here. "Call banayein" (today's rows primary), "Call pehle se baqi hai", "Baat ho chuki" with "30 Dec · Baat hui, order karega" (the words of `ANSWER_TEXT`). Empty: "In dinon mein kisi ka khaas din nahi". Under the table: "\"Rabta na karein\" wale aur band customers yahan nahi aate. Customer ko koi message nahi jata." After making, and after a refusal, the list is read again. Below 768px: cards with a `tel:` link as the phone design, with "Customer ko koi message nahi jata."

**Dialog:** `MakeCallsDialog` gets an optional `preset: { kind, day, subject, specialDate }`; without it nothing changes. `special_date` is sent only while the kind is `SPECIAL_DAY`.

**Customer's page,** left card "Khaas din": "Salgirah 14 March 1990" or "14 March", then the named days, with "Aaj" / "Kal"; absent when there is none. Its place is taken from "Date of birth" in the summary below, which stays only in the drawer.

**Customers form** (add and edit): "Salgirah" Din · Mahina · Saal (marzi se), instead of "Date of birth"; "Khaas din 1 ka naam", "Khaas din 2 ka naam" with Din · Mahina, only with `crm.followup.manage`. "Khaas din ke liye sirf din aur mahina. Salgirah mein saal likhna zaroori nahi. Khali chhor dein to woh din hat jata hai." A half-filled day, or a date that does not exist (29 February 2023), is an error at the field. After a save that changed a day the record is read again (the answer does not carry them).

## 6. Files

Backend: `domain/special-days.ts`, `persistence/special-days-sql.ts` (new: the list, the days of one customer); `domain/pay-schemas.ts`, `domain/pay-types.ts`, `domain/follow-up-calls.ts`; `persistence/customer-store.ts` (`insertCustomer`, `updateCustomer`, `customerDetail`); `application/customer-service.ts` (R-4); the follow-up service, repository and routes (list, `special_date`); `backend/README.md` (upgrade note: run the grants again, else no customer can be saved).

Frontend: the new page, `pay/index.ts`, `pay/FollowUpDialogs.tsx`, `pay/CustomerPage.tsx`, `pay/CustomersPage.tsx`, `features/pos/api.ts`, `types.ts`; `App.tsx`, `routes.ts` (line 175, and 294 for the preload), `nav-items.ts`, `breadcrumbs.ts`. `order/CustomerQuickAdd.tsx`: only its shared `ProfileFields` gets an optional prop that hides "Date of birth" for the Customers form; what the Counter shows and sends stays the same.

**Present tests with a list to extend**

| File | Line | What |
|---|---|---|
| `backend/tests/integration/item-postgres.test.ts` | 160 | migration 0800, last |
| `backend/tests/integration/uom-brand-pack-postgres.test.ts` | 602 | the same |
| `backend/tests/integration/pos5-migration-postgres.test.ts` | 51, 52 | migration at the front, `LIMIT` 58 → 59 |
| `backend/tests/integration/pos6-db-postgres.test.ts` | 328, 329 | the same |
| `backend/tests/integration/mahir-9.4-groups-levels-postgres.test.ts` | 656 | `person()` also without the five columns |
| `backend/tests/integration/crm-3-follow-up-calls-postgres.test.ts` | 402 | `shape()` without `special_date` (it steps below 0800) |
| `backend/tests/integration/helpers/customer-label-schema.ts` | 10, 15, 23 | the five columns: add, grant INSERT, drop |
| `frontend/src/features/pos/__tests__/PosReceipts.test.tsx` | 180 | menu Customers, Owner and Manager: "Special days" after "Follow-up calls"; the Cashier's (185) unchanged |

No permission list changes. `docs/reference/DATABASE.md` is regenerated. **When main brings other migrations**, extend the four migration lists in number order and generate DATABASE.md again from a fresh database.

## 7. Acceptance

- AC-1 Birthday with and without a year, both ways and removed; `date_of_birth: null` beside a `birthday` leaves it; both 400; 29 February, 30 February, 31 April; audit before / after.
- AC-2 Named days: none, one, two, three (400); the first removed: the second moves up; names at 60 and 61, two lines; same values write nothing.
- AC-3 Saving days changes no credit field, blacklist, mark or text, and saving those changes no day.
- AC-4 Rights by API: list 403 for a Cashier, also with `customer.credit.manage` ticked; he then saves a phone and a birthday, but `special_days` is 403; he reads no named days; STATION nothing.
- AC-5 List: today and the 7th day in, yesterday and the 8th out; 30 likewise; over the year's end; 28 and 29 February in leap and other years; ages; born today not shown.
- AC-6 "Do not contact" and switched-off out, blacklisted in; another branch sees nothing.
- AC-7 Pages without gap or double, with many on one date and a customer's two days on both sides of the break.
- AC-8 A call made from a row, its due day changed: after the answer only that date is done, the customer's other day is not; each of the six answers and a cancelled call as R-13; open: no button on any of his rows.
- AC-9 `special_date` with another kind or two customers 400; a repeated key gives the same call; requests without it are as in CRM-3.
- AC-10 Migration: fresh, no-op, Down / Up, refused with a birthday, a named day, a call.
- AC-11 Screens against the three designs (screenshots, desktop and phone); the dialog filled in; the Counter's quick add, its requests and the CSV unchanged.

Old tests that must pass: integration 1.2, 1.11 (both), 9.4, crm-1, crm-2, crm-3, permissions, pos-payments, db-reference and the four with migration lists; unit 1.2, 9.4, permissions, reference-docs; frontend PosCustomers, PosCustomerBook, PosReceipts, Crm1*, Crm2*, Crm3*, Mahir94*, Mahir111*, nav-items, AppShell, Sidebar. The full suites once at the end.

## 8. Review record

Independent combined QA + Security review (same provider as the builder) of `1ec0c5b1`, 2026-12-31: **PASS WITH NOTES**, no BLOCKER or MAJOR; the condition of the head holds, so one reviewer is enough. Run there: typecheck, lint and builds; backend unit 1856, chosen integration 21 files / 291, frontend (POS, app, permissions, lib) 93 files / 1427; rights, leak and input probes through the API; the screens in a browser against the three designs; the merge of main 20735f78 (`6fd261e3`) redone and compared. Fixed after it in `b058ee69`: a frontend test that failed on 13 and 14 March, a backend test date that does not exist on 2028-02-27, half a Unicode character in a day's name (500), an import's form. The fixes are re-checked before the push.

Left as is: on the phone one card with dividers, "Muddat" not full width and the answer also under "Baat ho chuki"; the month names stand in three places of the frontend. **Not run: the full backend and frontend suites (the Master, at the merge); Node 24 (checked on 22).**
