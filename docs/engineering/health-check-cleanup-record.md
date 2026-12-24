# Cleanup after the health check of 2026-12-24: contract and record

Owner approval: Master chat 2026-12-24 21:12 ("ha kro"), repeated to the chat "Safai" at 21:14; the Master records it as PKQ-195 at the merge (this branch does not edit OWNER-QUESTIONS.md). Branch `fix/health-check-cleanup` from main 2535c3d; main 601117a (4.4 Part C) merged in before the review, main 1793aa5 (6.7) after it. Findings: Project doc `claude/HEALTH-CHECK-2026-12-24.md`; brief `claude/CLEANUP-HEALTH-CHECK-BRIEF.md`. Fixes and one place for duplicated helpers only: **no feature, no migration, no new dependency, no new permission, no API shape change.**

## 1. What changed

| Row | Change | Where |
|---|---|---|
| 1 | Purchase bills list and receipt detail: when the cheque given at receiving bounced, the badge "Us waqt poora / kuch diya" is no longer green (neutral); the red chip "Cheque bounce" was already there (4.4 contract 5). No API change: `payment_status` keeps meaning "what was given at receiving"; the supplier ledger stays the one source of the balance | `frontend/.../receiving/ReceiptDetailDialog.tsx` (`PaymentStatusBadge`) |
| 2 | Supplier payment `note` follows the `plainText` rule (hidden and text-reversing characters refused, 1 … 500 characters as the database counts them). The same hole was in the other free texts of the supplier ledger and the price list, which shared one rule (`sentence`): reversal / decision / cheque / correction `reason`, opening-balance `note`, price `note`. All use `sentenceOf(field)` now, and so do the two reasons of the repeating order (4.4 Part C, merged in from main 601117a). `sentence` stays exported | `backend/src/inventory/domain/supplier-ledger.ts`, `supplier-price.ts`, `repeat-order.ts` |
| 3 | Recipe cost: line costs, known total, batch total and batch unit cost are computed in exact cents (bigint), no floating point; new `batchCostCents` (unit = total ÷ output, half away from zero) | `backend/src/inventory/persistence/recipe-sql.ts`, `domain/recipe.ts` |
| 4 | `centsText` is the shared money helper: a negative value prints "-1.50" (was "-1.-50") | `backend/src/inventory/domain/wastage.ts` |
| 3, 4, 6 | One money-text helper `backend/src/platform/text/money.ts` (`paisa`, `signedPaisa`, `money`). `pos/domain/schemas.ts` (`paisa`), `pos/domain/bill-math.ts` (`money`, `signedPaisa`) re-export it; `pos/domain/sales-report.ts` and `inventory/application/stock-report-service.ts` lost their private copies | as named |
| 6 | One `sendCsv` in `backend/src/http/send-csv.ts`; five route files use it (`supplier-ledger-routes.ts` still re-exports it) | `inventory/api/{stock-report,supplier-ledger,wastage}-routes.ts`, `pos/api/register-pos-{approvals,orders}.ts` |
| 6 | One "today in Karachi": `backend/src/platform/text/karachi-date.ts` (`karachiToday`); used by `calendar-date.ts`, `purchase-record.ts`, `pos/domain/pay-schemas.ts` | as named |
| 6 | One `useCsvDownload` in `frontend/src/lib/use-csv-download.ts`; `stock/reports/shared.tsx` re-exports it, `purchasing/supplier-ledger/hooks.ts` keeps its one-argument form (same toast texts as before) | as named |
| 5 | Main 1793aa5 (6.7 purchase reports) already put the range rule and the period hook of the stock report, ingredient usage and where-used screens in one place (`rangeErrorOf`, `usePeriod` in `periods.ts`); this branch takes that and moves the fourth screen, average cost history, onto it with `limited = false` (its looser rule: no future / 366-day check, as before) | `frontend/src/features/stock/reports/periods.ts`, `CostHistoryPage.tsx` |
| 7 | Removed: `frontend/src/features/stock/index.ts` (imported nowhere) and 18 exports with no use at all (each checked by a word search over `src`, `tests`, `scripts`): frontend `SearchIcon`, `RulerIcon`, `LoaderCircleIcon`, `GENERIC_BRAND_NAME`, `RIDER_OVERDUE_EVENT`, `DISCOUNT_AMOUNT_MAX`, `RECEIPT_HANDOVERS_MAX`, `RECEIPT_SLIPS_MAX`, `listPriceGroups`, `PRICE_LIST_PATH`, `PURCHASE_DEMAND_REASON_MAX`; backend `NEED_EVENT_TYPES`, `OUTCOMES` (notifications templates), `purchaseRecordIdSchema`, `itemCategoryIdSchema`, `itemCategoryListQuerySchema`, `jpegSegment` (with its private `segment`), test helper `dri` | as named |
| 9 | The two whole-schema Down / Up tests have a 60 s limit (was the 15 s default) | `backend/tests/integration/stock-count-postgres.test.ts`, `kitchen-s2-postgres.test.ts` |

## 2. Figures: what changes and what does not

- Proof in `backend/tests/unit/health-check-cleanup.test.ts`: on a grid of 36 000 recipes (line costs, extra cost, outputs with up to 6 decimals) the exact computation gives the same known total, batch total and unit cost as the old floating-point one.
- Figures that can change: (a) **the unit cost of a batch recipe, by one paisa**, when total ÷ output is exactly half a paisa and the float division used to fall just below it (examples in the test: Rs 2.55 ÷ 0.272 was 9.37, is 9.38; Rs 185,791.06 ÷ 1.12 was 165,884.87, is 165,884.88). The new figure is the right one (it is how PostgreSQL rounds); the reviewer found it in about 1 of 3 million random cases. Totals do not change. (b) A recipe total above about Rs 90 billion, where a float no longer holds every paisa (never reached in practice). (c) A negative value through `centsText` (no caller produces one today). No stored figure changes: nothing here writes.
- Left as it is, on purpose: the cost of a line whose rate is the unit cost of a nested batch recipe (`recipe-sql.ts`, `batchUnitCosts`) is still computed with floats, because that rate is unrounded by contract 5.3 (5.5); making it exact needs a rounding decision.
- `formatRs`: the three functions take different inputs and print different texts ("Rs 1,250.5" with full value on hover; "Rs 52,760.50" from millionths; POS "Rs 1,250"). Unifying would change what screens show, so they stay (brief).
- Row 2 behaviour change: a note or reason with a hidden or control character is refused (400, naming the field). Line breaks and tabs are turned into a space (the reason dialogs of the supplier ledger and the repeating order have a box of several lines), so such a text is saved on one line instead of with its line breaks. Variation selectors of phone keyboards are removed.
- Same hole, outside this task (named screens only): `purchase-demand.ts` (two notes, the reason) and `purchase-return.ts` (reason) still use `requiredTextMax`, which accepts U+202E. For the Master to place.

## 3. For the other open branches

Old names still work: `paisa` (pos schemas), `money`, `signedPaisa` (bill-math), `centsText` (wastage), `sendCsv` (supplier-ledger-routes), `sentence` (supplier-ledger), both `useCsvDownload`. A branch that uses one of the 18 removed exports or `features/stock/index.ts` must define it again or import from the real file. New code should import from `platform/text/money.js`, `platform/text/karachi-date.js`, `http/send-csv.js`, `lib/use-csv-download`.

## 4. Not in this task

Row 8 (chat 8, with 8.2); row 10 (chat 7, as 7.4); the five owner decisions of the health check.

## 5. Acceptance

Typecheck, lint, build, full backend unit and integration suites, full frontend suite, `migrate:check` and `db:reference --check` green on the final commit after the latest main is merged in. Two separate reviewers (QA, Security): money helpers and a 4.4 screen are touched.

## 6. Review record

Reviewers are Claude agents (same provider as the builder), separate from it and from each other.

- **Round 1, commit 2d8ab638 (main 601117a merged in), 2026-12-24.**
  - QA: PASS WITH NOTES. Backend typecheck, lint, build; unit 1616 / 1616; integration 1361 / 1361 (111 files, 27 min, no rerun); `migrate:check` and `db:reference --check` on fresh `_test` databases clean; frontend typecheck, lint, build; 2252 / 2252. Screenshot of the built Purchase bills list (rows injected into the list answer) against design board 5 of the 4.4 design: matches; the receipt detail was not screenshotted (same badge component). Node 22 and PostgreSQL 16 in the container (project: Node 24, PostgreSQL 17).
  - Security: PASS WITH NOTES, no BLOCKER or MAJOR.
  - Findings, both MINOR, both fixed in the next commit: (1) section 2 did not name the one-paisa change of a batch unit cost at an exact half paisa: record corrected, cases added to the test; (2) the reason dialogs have a box of several lines, so a line break was refused: `sentenceOf` now turns line breaks and tabs into a space. Tests added for every field on the rule. The row "PKQ-194" a first commit added to OWNER-QUESTIONS.md was taken out (the Master records the approval as PKQ-195).
  - Notes left open: nested-batch line cost still float (section 2); `purchase-demand.ts` / `purchase-return.ts` texts (section 2); design board 5 draws the "Us waqt …" badges grey while the built screen has shown green / blue since 4.4 (older, not from this change).
- **After round 1:** main 1793aa5 (6.7 purchase reports) merged in. Conflicts: `periods.ts` and three report pages (main's version taken, see row 5), `stock-report-service.ts` (main's new CSV layouts kept, the money helper kept).
- **Round 2 (re-check of the fixes with the full suites on the final head):** result in the Project brief `claude/CLEANUP-HEALTH-CHECK-BRIEF.md` (State) and in the Master's handoff at the merge, so that this file does not change after the checked commit.
