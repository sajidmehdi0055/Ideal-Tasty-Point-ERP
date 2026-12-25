# Mahir slice 4.7 — Closing inventory and stock reconciliation: contract

Status: CONTRACT for the build. Date 2026-12-25. Branch `feat/mahir-4.7-closing` (stacked on `feat/mahir-4.6-adjustment`, not yet on main). Authority: [4.7-closing-reconciliation.md](../requirements/mahir-parity/4.7-closing-reconciliation.md), owner answers PKQ-203 … 207, design PKQ-208 (`docs/design/mahir-4.7/*.dc.html`), PKQ-164 (business day = calendar day, Asia/Karachi). **Extends** the stock count ([stock-count-contract.md](stock-count-contract.md), ADR-0019 D-04, migration `202612090040`); nothing is duplicated. Patterns reused, not restated: 4.6 reasons, Rs at posting and Kitchen scope ([mahir-4.6-adjustment-contract.md](mahir-4.6-adjustment-contract.md) D-2, D-3, D-5), ADR-0018 (never below zero). **Changes stock quantity and value: two reviewers** (QA, Security / Review).

## 1. What is built

1. **Type and business date on a count** (`DAILY` "Roz ki" / `SURPRISE` "Achanak"); scope `LIST` = the location's daily count list.
2. **Daily count list per location** (PKQ-205), kept by Owner / Manager; scope `ALL` stays ("Saare items"), `SELECTED` stays ("Khud chunein").
3. **Count-difference reasons** (PKQ-203): own list per branch, 10 seeded, Settings page "Farq ki wajahein" (Owner only).
4. **Reconciliation**: the finaliser chooses a reason (and note) per line with a difference while the count is SUBMITTED; Post (the existing finalise) needs a reason on every such line (PKQ-204) and stores the difference in Rs.
5. **Kitchen** enters the closing count of its kitchen and that kitchen's freezers, blind (PKQ-206).
6. **Din ka hisaab**: one read query per business date or range ≤ 31 days, per location; reused by 6.6.
7. Lists and screens as designed: Closing Inventory list with the "Aaj ginti nahi hui" strip, New count, Reconciliation, Din ka hisaab, Reasons (CSV + browser print where designed).
8. **PKQ-208 extra:** purchase demand and purchase return notes / reasons refuse hidden characters (section 8).

## 2. Not touched

`stock_movement`, its CHECKs and triggers; the count's ledger text `Stock count CNT-…` (still reserved, so count `ADJUSTMENT` rows stay exempt from 4.6's `stock_movement_adjustment_linked`); the existing count functions and triggers of `0040` / live data (new guards are added beside them, none is replaced); blind-count serializer rules (only extended); finalise order of locks, pending-transfer and below-zero checks (409 `COUNT_ADJUSTMENT_NEGATIVE` as today); Q-046; wastage's count interplay; average cost (an adjustment never changes it, 4.1 D-2); the 4.6 adjustment reasons and documents. No valuation change, no automatic count, no import of counts, no accounting entry, no ideal-vs-actual (6.6).

## 3. Decisions (CONFIRMED = owner; DEFAULT = Architect, the owner may change)

| # | Decision | Status |
|---|---|---|
| D-1 | `stock_count.count_type` (`DAILY` / `SURPRISE`) and `business_date` (date, Asia/Karachi), given at start, never changed (DB). **Old counts** (started before the migration) keep both NULL = "Purani ginti", shown without type; no existing row is changed or guessed. A start without a type (old endpoint body, old tests) = `SURPRISE` for today (the DB fills it), so the old call keeps working and never collides with a daily count | DEFAULT |
| D-2 | One `DAILY` count per location per business date: DB unique index `stock_count_one_daily_per_day (location_id, business_date) WHERE count_type = 'DAILY' AND status <> 'CANCELLED'` (a cancelled one frees the day). `SURPRISE`: any number, but still one open count per location at a time (existing `stock_count_one_open_per_location`, 409 `COUNT_ALREADY_OPEN`) | PKQ-207 |
| D-3 | Date rule, **enforced by the DB insert trigger** (`COUNT_DATE_NOT_ALLOWED`) and repeated by the service with an injectable clock: `SURPRISE` = today; `DAILY` = today, or yesterday while Asia/Karachi time < 12:00; never a future date. Only the **start** is limited; entering, submitting and posting a started count are not. Book at count stays "book when the line was counted" (existing rule), so a late count compares against the book at that moment. Tests: service unit tests at 11:59:59 / 12:00:00 with a fixed clock; DB test asserts tomorrow / day-before-yesterday / surprise-yesterday refused always, and yesterday-daily accepted or refused according to the real Karachi time of the run | PKQ-207 + DEFAULT |
| D-4 | Daily list `stock_count_daily_item` (location, item, active). Managed with the **existing `count.finalise`** (Owner / Manager by seed); DB also refuses an actor whose role is not `OWNER` / `MANAGER`. Taken off = `active false`, put back = `active true`; never deleted; audited. A `LIST` start takes the list's active items that are active and have a stock record at the location; the others are left out and named in the answer (`skipped`); none left → 400 `NO_ITEMS_TO_COUNT`. The DB does not re-check that a LIST count holds exactly the list (service rule) | PKQ-205 + DEFAULT |
| D-5 | Reasons `stock_count_reason`, separate from 4.6, same pattern (per branch, `DOWN` / `UP` / `BOTH`, rename / direction / note rule only before first use, close / open, never deleted, Owner only in DB, SECURITY DEFINER audit). Seed (10; "Ginti ki ghalti" and "Pata nahi chala" are on both owner lists → one `BOTH` row each): COUNT_ERROR Both, WASTAGE_NOT_ENTERED Kam, RECIPE_USED_MORE Kam, RECIPE_USED_LESS Zyada, STAFF_MEAL_NOT_ENTERED Kam, RECEIVING_NOT_ENTERED Kam, RECEIVING_DOUBLE_OR_WRONG Zyada, THEFT_LOST Kam, NOT_KNOWN Both, OTHER "Doosri wajah" Both + note. **OTHER: DB CHECK `stock_count_reason_other_fixed`** — always open, `BOTH`, note required (also for the owner role) | PKQ-203 + DEFAULT |
| D-6 | Reason per line: `stock_count_line_reason` (draft), saved / changed only while the count is SUBMITTED, only on a line with a difference, direction must match (`DOWN` for kam, `UP` for zyada, `BOTH` any), note when the reason needs one, reason must be open when chosen. Frozen in every other status (kept through a send-back; checked again at posting because a recount may change the difference). Never deleted. The API audits each save as `stock_count_audit` action `SET_REASONS` | PKQ-204 + DEFAULT |
| D-7 | **Posting (finalise) needs a reason on every line with a difference, enforced in the DB**: the new result trigger copies reason and note from the draft into `stock_count_result` and refuses (`COUNT_REASON_REQUIRED`, `COUNT_REASON_DIRECTION`, `COUNT_REASON_NOTE_REQUIRED`); a CHECK makes every new result carry a reason exactly when the difference is not zero. A reason closed after it was chosen does not stop posting (4.6 D-3). Applies to every count posted from now on, also one that was already open at upgrade | PKQ-204 |
| D-8 | **Difference Rs stored at posting** on `stock_count_result`: `unit_cost` = average cost (`item_cost.avg_cost`), else the item's default price, else none (`cost_source` `AVERAGE` / `DEFAULT` / `NONE`, as 4.6 D-2 / 4.1 D-13); `difference_value = round(difference_quantity × unit_cost, 2)` — NUMERIC, signed (negative = kam), rounded per line half away from zero to the paisa; every total is the sum of the stored line values (so totals agree to the paisa). Stamped by the DB (no grant), never changes (`stock_count_result_no_update`). Old results keep all five columns NULL ("—"). Read only with `item.cost.view` (allow-list serializer); waiting (SUBMITTED) counts show today's cost × difference, marked `estimated` ("andaza"), never stored | DEFAULT (owner rule "qty × average cost at posting") |
| D-9 | Kitchen: `count.view` and `count.enter` seeded for `KITCHEN`; scope = the existing kitchen set (`allowedLocationIds`: its kitchen + freezers whose parent is it; anything else 404; no kitchen link → nothing). DB backstop (`COUNT_NOT_YOUR_KITCHEN`): a count started by, or a quantity entered by, a login whose `app_user.role = 'KITCHEN'` must be at that login's kitchen or its freezer. Actor ids that are not app users (old test contexts) are not judged by the DB (the service still is). `count.finalise` is **not** given to Kitchen; who may post stays as today (holders of `count.finalise`; seeded Owner / Manager; Q-046 unchanged) — no new role restriction is added | PKQ-206 + DEFAULT |
| D-10 | Kitchen and Store Keeper never see book quantity or Rs (unchanged blind rule); the new draft reasons and stored Rs are finaliser-only fields of the serializer | as today |
| D-11 | Interaction with 4.6: count `ADJUSTMENT` rows keep the reserved text and stay exempt from the 4.6 posting trigger (probed). An adjustment **approved while a count is open** at that location is **not blocked** (4.6 OPEN-2 default stays): it moves the book after `book_at_count`, and finalise still applies counted − book at count, so the finaliser must judge it. To make that visible: the movements-since-count list shows it as `document_type: 'ADJUSTMENT'` with its `ADJ-` number, and the finaliser line gets `adjusted_since_count: true`. Blocking stays the owner's OPEN-2 | DEFAULT → OPEN-2 (4.6) |
| D-12 | Din ka hisaab = **one repository query** (section 5.3), Owner / Manager (`count.finalise`), Rs with `item.cost.view`. Date of an old count = its creation date in Asia/Karachi. "Not counted" = every **currently active** stock location without a SUBMITTED or FINALISED `DAILY` count for that date (a COUNTING one shows "shuru hui, jama nahi") | DEFAULT |

## 4. Data — migration `202612310620_inventory_closing_reconciliation.sql` (written and proven, section 10)

- `stock_count` + `count_type`, `business_date` (NULL on old rows; CHECK both-or-neither), unique index D-2, index `(business_date, location_id)`; scope list + `LIST`; `stock_count_audit.action` + `SET_REASONS` (lists widened relative).
- `stock_count_result` + `reason_id`, `reason_note`, `unit_cost`, `cost_source`, `difference_value` (NULL on old rows; CHECK `stock_count_result_closing`).
- New: `stock_count_reason`, `stock_count_line_reason`, `stock_count_daily_item`, `stock_count_setup_audit` (reasons + daily list, written by a SECURITY DEFINER trigger, no runtime grant). `inventory_seed_count_reasons(branch)` (idempotent, SECURITY DEFINER; seeded in the migration for every branch with users; the service calls it before a branch's first reason read).
- New triggers beside the old ones (fire after them by name): `stock_count_zz_closing_insert` (defaults, D-3, D-9), `stock_count_zz_closing_update` (type / date immutable), `stock_count_line_zz_closing_entry` (D-9), `stock_count_result_zz_closing` (D-7, D-8); guards on the three new tables; no DELETE / TRUNCATE anywhere.
- Seeds: `KITCHEN` `count.view`, `count.enter` (`ON CONFLICT DO NOTHING`).
- Down refuses once any 4.7 history exists (typed count, chosen reason, valued result, `SET_REASONS` audit, owner-made / changed reason, daily list row, any grant of `count.reason.manage`); otherwise removes everything 4.7 added except the two KITCHEN rows (an Owner could already grant them before 4.7; 0040 precedent).
- Grants: the 4.7 block of `backend/scripts/runtime-grants.sql` (additive): INSERT `count_type, business_date` on `stock_count`; SELECT on the three new tables; reasons INSERT / UPDATE as 4.6; line reason INSERT `(line_id, reason_id, note, chosen_by)` / UPDATE `(reason_id, note, chosen_by)`; daily list INSERT `(id, branch_id, location_id, item_id, created_by, updated_by)` / UPDATE `(active, updated_by)`; EXECUTE the seed function.

**Write order of Post** (existing finalise, unchanged locks): the reasons are already saved (or the finalise body carries them: they are saved first in the same transaction, header lock first) → existing steps → per line ADJUSTMENT + result (the DB stamps reason and Rs) → FINALISED. A DB refusal answers 409 with the code in the message mapped (`COUNT_REASON_REQUIRED` → 409 with `details.line_ids` from a pre-check the service runs first).

## 5. API (under `/api/inventory/counts`; errors `AppError`; numbers as strings; old endpoints keep body and answer, only new optional fields)

### 5.1 Count changes

| Call | Change |
|---|---|
| `POST /` | body + `count_type?: 'DAILY'\|'SURPRISE'` (default `SURPRISE`), `business_date?: 'YYYY-MM-DD'` (default today), `use_daily_list?: true` (scope `LIST`; not with `item_ids`). New errors: 409 `DAILY_COUNT_EXISTS` `{ count_id, count_number }` (unique index), 400 `COUNT_DATE_NOT_ALLOWED`, 400 `DAILY_LIST_EMPTY`. Answer + `skipped: [{ item_id, item_name }]` for `LIST` |
| `GET /` | + filters `count_type`, `business_date`, `date_from`, `date_to`; summary rows + `count_type`, `business_date`, `difference_line_count?`, `short_value?`, `over_value?`, `value_estimated?` (the last four only with `count.finalise` + `item.cost.view`) |
| `StockCount` | + `count_type`, `business_date`; finaliser lines + `reason: { id, name, note } \| null` (draft or stored), `unit_cost?`, `difference_value?`, `value_estimated?` (`item.cost.view`), `adjusted_since_count` (D-11). Counter lines unchanged (pinned key lists updated) |
| `PUT /:id/reasons` | `count.finalise`. `{ lines: [{ line_id, reason_id, note?: string \| null }] }` (≤ 100). SUBMITTED only. 409 `COUNT_STATUS_CONFLICT`, `COUNT_REASON_CLOSED`, `COUNT_REASON_DIRECTION`, `COUNT_REASON_NO_DIFFERENCE`; 400 `COUNT_REASON_NOTE_REQUIRED`, `UNKNOWN_COUNT_LINE`. Audit `SET_REASONS`. → `StockCount` |
| `POST /:id/finalise` | body + optional `reasons` (same shape as above, saved first). New 409 `COUNT_REASON_REQUIRED` `{ line_ids }` before any write |
| `GET /:id/lines/:lineId/movements` | `document_type` + `'ADJUSTMENT'` (4.6 posting) with its number |

### 5.2 Setup

| Call | Who | |
|---|---|---|
| `GET /reasons?include_closed=` | `count.view` | `[{ id, name, direction, note_required, active, sort_order, seeded, can_close, used_count }]` (seeds the branch first; `used_count` = posted lines) |
| `POST /reasons`, `PATCH /reasons/:id` | `count.reason.manage` | as 4.6: 409 `COUNT_REASON_NAME_TAKEN`, `COUNT_REASON_IN_USE`, `COUNT_REASON_OTHER_FIXED` |
| `GET /daily-list?location_id=` | `count.view` (Kitchen: own set) | `[{ item_id, item_code, item_name, base_uom, active }]` |
| `PUT /daily-list` | `count.finalise` + Owner / Manager login | `{ location_id, add?: uuid[], remove?: uuid[] }` (≤ 100) → list. 409 `ITEM_INACTIVE`, `LOCATION_INACTIVE`; 403 `COUNT_LIST_OWNER_MANAGER_ONLY` |

### 5.3 Din ka hisaab

`GET /day?date_from=&date_to=&location_id=&count_type=` (`count.finalise`; range ≤ 31 days else 400 `RANGE_TOO_LONG`; default today) and `GET /day/export.csv` (same). One repository method `readClosingDay(db, { branchId, from, to, locationIds, types, allowedLocations })` in `pg-stock-count-repository.ts` (or its own `closing-day-read.ts` in persistence, exported for 6.6), **one SQL statement**:

- `days` = `generate_series(from, to)`; `locs` = active stock locations of the branch (Kitchen set if limited);
- `counts` = non-cancelled counts with `day = COALESCE(business_date, (created_at AT TIME ZONE 'Asia/Karachi')::date)` in range;
- `lines` per counted line: FINALISED → `r.difference_quantity`, `r.difference_value`, `r.reason_id`; SUBMITTED → `counted − book_at_count`, `round(diff × current cost, 2)`, draft reason, `estimated = true`; COUNTING → not summed;
- per (day, location, count): status, type, number, lines with difference, kam Rs (sum of negatives), zyada Rs, net, top item (largest |value|, ties by line_no); plus a row `NOT_COUNTED` (or `STARTED` when only a COUNTING daily exists) for every day × active location without a SUBMITTED / FINALISED daily count;
- `by_reason` (reason or "Wajah baqi" for unreasoned SUBMITTED lines): lines, kam Rs, zyada Rs, and `last_7_days_value` = posted value over `[to − 6, to]`;
- totals = sums of the row values (stored values only for posted lines; `estimated_included: true` when a SUBMITTED count is in them).

Answer `{ from, to, rows: [...], by_reason: [...], totals: { short_value, over_value, net_value, difference_lines, not_counted_locations } }`; Rs fields omitted without `item.cost.view`. The list strip "Aaj ginti nahi hui" calls the same method for today.

## 6. Permissions

| Code | Meaning | Owner | Manager | Store Keeper | Kitchen |
|---|---|---|---|---|---|
| `count.view`, `count.enter` (existing) | list / open; start, enter, submit | yes | yes | yes | **seeded now** (own kitchen + freezers) |
| `count.finalise` (existing) | reconcile, reasons per line, Post, send back, cancel, daily list, Din ka hisaab | yes | yes | – | – |
| `count.reason.manage` (**new**, owner-only, requires `count.view`) | Settings "Farq ki wajahein" | yes | never | never | never |

The one new code is needed because the reasons page is Owner-only (PKQ-203 "Owner Settings"), no existing owner-only code covers counts, and reusing `stock.adjust.reason.manage` would tie two separate lists together. Builder: add it to `PERMISSION_CATALOG` (group "Stock count", owner_only), `REQUIRES`; add `count.view`, `count.enter` to `KITCHEN_STARTING_CODES`. Custom roles get nothing (7.1 section 6).

## 7. Acceptance

1. Counter (Store Keeper, Kitchen) never sees book, difference or Rs, on any endpoint (existing hidden-key test extended to the new fields and endpoints).
2. One DAILY per location per business date (API 409 and DB), surprise any number; yesterday's DAILY only before 12:00 Asia/Karachi; old start call works and makes a SURPRISE count for today.
3. Post writes exactly one ADJUSTMENT per line with a difference, `Stock count CNT-…`, never below zero; every such line carries its reason (DB); OTHER needs a note.
4. Difference Rs stored at posting = round(qty × unit cost, 2), never changes; shown only with `item.cost.view`; waiting counts marked as estimate.
5. Din ka hisaab equals the sum of the stored values of posted counts of that day and location, to the paisa; "not counted" locations are listed.
6. Kitchen only at its kitchen and freezers (API 404, DB for start and entry); posting not seeded for Kitchen.
7. Reasons: Owner only; rename only before use; closed reason not chosen, old lines keep it; OTHER never closes (DB). Daily list: Owner / Manager only (DB).
8. No UPDATE / DELETE of results, posted reasons, daily list rows or audit (runtime and owner role); branch isolation on every new read and write.
9. Purchase demand / return free text refuses hidden characters (section 8).
10. Screens match `docs/design/mahir-4.7/` (QA screenshot).

## 8. PKQ-208 item: hidden characters in purchase demand / return text (backend builder)

Replace `requiredTextMax(n)` with the shared `plainText(field, 1, n)` of `backend/src/platform/text/plain-text.ts` (the rule 4.6 uses; no new validator): `purchase-demand.ts` header `note` (500) and line `note` (200), `demandReasonSchema.reason` (500); `purchase-return.ts` line `reason` (500). Optional notes keep "absent = none" (`.optional()`); a given text without a visible character → 400 as today's empty string. Answer 400 `VALIDATION_ERROR` naming the field. **No DB change:** the existing CHECKs are length-only and the rows are insert-only history; a new CHECK on existing rows could halt the migration on real data. Tests: one refused hidden character (e.g. U+200B, U+202E) per field, one Urdu text with ZWNJ accepted.

## 9. Old tests that legitimately change (everything else must pass untouched)

- **Finalise with a difference now needs reasons** (PKQ-204): `stock-count-postgres.test.ts` (finalise cases), `wastage-postgres.test.ts`, `wastage-db-postgres.test.ts`, `pos6-postgres.test.ts`, `mahir-6.4-ingredient-usage-postgres.test.ts` fixtures — pass `reasons` in the finalise body (or call `PUT /reasons`). The raw `stock_count_result` insert at `stock-count-postgres.test.ts` ~489 is still refused (now possibly by `COUNT_REASON_REQUIRED` first; assert the refusal, not the text). Never weaken the trigger.
- `stock-count-api.test.ts` and the serializer key-list unit test: new keys (`count_type`, `business_date`, finaliser `reason`, `difference_value`, `unit_cost`, `value_estimated`, `adjusted_since_count`; summary keys).
- `permissions.test.ts` (catalog count + 1 owner-only code; Kitchen starting codes + 2), `tests/helpers/role-defaults.ts`, reference docs (`npm run db:reference`, permission and error-code references), any "latest migration" / migration-list / grants assertion (`0620` is now last).
- Frontend: count list / start / review tests under `frontend/src/features/stock/counts/` (type, date, reasons column).

## 10. Migration evidence (PG 16.15, `itp_arch47_test` only, runtime role `itp_arch47_rt` via `SET ROLE`; DB and role dropped after)

- Fresh: 72 migrations then 0620 Up OK; re-run "No migrations to run!"; `pg_dump -s` after 0450 = after 0620 Down; Up → Down → Up dumps identical. Grants file applies; runtime holds no grant on the stamped result columns or the setup audit.
- Upgrade with an old FINALISED and an old SUBMITTED count: Up OK, old rows untouched (type / date / valued columns NULL), 10 reasons for the branch; the old open count cannot be posted without a reason, posts with one, valued −50.00 (DEFAULT); with only an old finalised count, Up → Down restores the identical schema (the two KITCHEN rows stay, as designed); with 4.7 history Down refuses and changes nothing.
- Probes as runtime (and owner role where marked), all as expected: start without type → SURPRISE / today; DAILY tomorrow, day-before-yesterday, SURPRISE yesterday refused; DAILY yesterday accepted (run at 00:07 PKT); Kitchen start at store / other kitchen refused, at own freezer accepted; Kitchen entry on a store count refused; type change refused (grant) and date change refused (owner role); second DAILY same day refused by `stock_count_one_daily_per_day`, SURPRISE same day allowed; reason while COUNTING, on a zero line, wrong direction, OTHER without note, hidden control character, other branch's reason, closed reason, stamping `chosen_at` — refused; draft changed while SUBMITTED allowed, frozen after posting; posting without reason refused (`COUNT_REASON_REQUIRED`); posted result −2 × 50 = −100.00 `DEFAULT`, zero line `NONE` / NULL; forging `difference_value` (no grant) and changing it (runtime and owner role) refused; deletes refused; OTHER close / direction / note change refused by CHECK (also owner role); Manager add / change of a reason refused; rename of a used reason refused; Kitchen / Store Keeper daily list refused, Manager add / take off allowed and audited; free ADJUSTMENT still `ADJUSTMENT_NOT_LINKED`, fake count text still refused by 0040's trigger; count ADJUSTMENTs commit without a 4.6 posting.
- Not probed: noon boundary itself (clock not injectable in the DB; service tests cover it, D-3), concurrent DAILY starts (unique index), Din ka hisaab (not in the migration).

## 11. File ownership

- **Architect (done):** this contract, the migration, the 4.7 grants block.
- **Backend:** `backend/src/inventory/{api,application,domain,persistence}/stock-count*`, `kitchen-scope.ts` (read only), closing-day read, purchase-demand / purchase-return domain schemas (section 8), `identity/domain/permissions.ts`, reference docs, backend tests.
- **Frontend:** `frontend/src/features/stock/counts/**` (list, new, reconcile, day, reasons settings), navigation, permission labels, tests. Not the backend.
- Nobody edits `CURRENT-HANDOFF.md` on this branch. A migration change after this commit goes back to the Architect.

## Build and review record (2026-12-25, chat 4)

- Commits: 14781ead (contract, migration, grants; migration renamed by the owner to 202612310620), 4c6308c7 / 678a9a0a (screens), 8a785a42 (backend), bf598e7e (migration fixes), 82718c4c (backend fixes), ef578523 (screen fixes). Stacked on feat/mahir-4.6-adjustment (merge 28fe9deb): merge 4.6 first.
- Security review on 8a785a42: FAIL, MAJOR (TEMP tables could shadow tables read by 4.7 trigger functions) → search_path pinned on all 9 functions, visible-character CHECKs, seed refuses an unknown branch (bf598e7e).
- QA review on 678a9a0a: FAIL, MAJOR (a reason closed after it was chosen blocked posting) plus four MINOR → fixed in 82718c4c / ef578523. Arithmetic, blind count, Kitchen scope, date rules, Din ka hisaab sums and purchase demand / return hidden-character refusal verified in the real app.
- Combined re-check on ef578523: PASS WITH NOTES (0 BLOCKER / MAJOR / MINOR). Backend unit 1640, 4.7 integration 18, stock-count 25, stock report 12; frontend stock + permissions 589; typecheck, lint, build clean. Full suites not run here: by the owner's word the Master runs them at merge.
- Open notes: the "Kul" footer of Reconcile and the Din ka hisaab rows show "0" for a side without cost (tiles say "— (cost nahi)"); no committed regression test for the TEMP-shadow fix; older count functions and the store installer's TEMPORARY grant are PKQ-209 (OPEN, owner); 4.6 OPEN-2 (adjustment approval during an open count is not blocked) stays the default.
- Reviewers are Claude agents (same provider as the builders).
