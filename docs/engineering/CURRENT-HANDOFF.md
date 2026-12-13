# Current Handoff — Laptop test copy (deploy/laptop-test) — fast-forwarded to main b4ea2eb

Date: 2026-12-13. Branch `feat/laptop-test` (fac97e7, fff4118 → review fixes ba5e42f → re-check notes b4ea2eb). Authority: owner "ok ham fihal isi laptop pr test kren gay" (2026-12-13). Merge under AGENTS.md by the Master. Main also carries docs 1847397 (POS screen v2 plan); POS-4 is not merged yet.

## What

- `deploy/laptop-test/test-laptop.ps1` + README: runs a separate TEST copy on the owner's laptop — database `itp_test` (roles itp_test_owner / itp_test_app) in his existing Docker PostgreSQL, API on http://127.0.0.1:3100 (127.0.0.1, not localhost, so the sign-in cookie does not clash with the dev copy). Never reads `backend/.env`, never touches `erp_local` (hard guards Assert-TestDatabaseName, Assert-SafeSql, Assert-TestUrl), secrets random and kept in git-ignored `.local/` with user-only ACL, SQL via docker exec stdin. Git: fetch + merge --ff-only on a clean main only. No docker compose call (compose reads backend/.env).
- Switches `-Reset` (typed "DELETE TEST"; drops itp_test and the setup stamp only), `-NoStart`, `-Port`, `-LoadDemo`, `-SkipUpdate`, `-CleanInstall`. Owner login offered while none exists; demo data offered on a new DB or unfinished setup (default No on an existing DB).
- `check-powershell.mjs` rule 9 guards the script statically (no erp_local, no npm run migrate, no destructive Git/Docker, only the stamp may be deleted).

## Verification

Static check OK (10 files). Review PASS WITH NOTES (role/DB SQL on PG16 with CRLF, dotenv isolation with a decoy backend/.env, node-pg-migrate as NOSUPERUSER owner, runtime grants) → fixes → re-check PASS; mutation tests of the static guards. **Not run on real Windows PowerShell 5.1** (ACL code, native argument quoting, Ctrl+C, docker stdin): first run on the owner's laptop is the real test.

## In progress / next

1. POS-4: QA PASS WITH NOTES + Security PASS WITH NOTES; fixes + merge of main running, then combined re-check, merge, push.
2. POS-5 contract 2f8f2c0 + owner answers O-2/O-3/O-6/O-16 (2026-12-13) being applied; Security design review running. PUR-1 contract revision and RCP-1 + PRD-0 contract running.
3. Owner items: plain-HTTP acceptance before installation; PKQ-26, PKQ-15/16; revoke the old API key in backend/.env; domain auto-renew (expires 2027-02-23).

---

## Previous handoff — POS-3 bill, payments, Pay & Send, shifts, customer credit — fast-forwarded to main 30053c6

Date: 2026-12-11 to 2026-12-12. Branch `feat/pos-3` (contract c63c959 → revision 2 cda4850 after the Security design review; ADR-0014 update with the owner's approval of approval phones for credit approvers; backend and frontend built in parallel; integrated d7822f8; review fixes c8ef6b8..30053c6). Authority: owner-approved plan v0.2 and owner answers PKQ-05, 06, 07, 08, 27, 32 to 38. Merge under AGENTS.md by the Master.

## What

- Migrations `202612140005_pos_name_key_spaces` and `202612140010_pos_bills_payments_shifts`. **Upgrade:** close the business day first (the pre-check warns), run the migrations, re-run `runtime-grants.sql`. Owner approval needed for `erp_local`.
- Pay & Send (one button: payment + kitchen), pay later, split payments (cash, card, online such as JazzCash, credit), change due, paid bill never changes, receipts / token slip / collection receipt / shift report at 80 mm.
- Shifts: float, cash in / out with reason, cashier closes own shift seeing the figures, a difference needs a reason (also in the database), Manager review (not the cashier or the closer). Day close lists every blocker.
- Customer credit: credit-allowed customers with a limit (Owner / Manager), opening balance once, over-limit approval by notification (no lock-screen approve for money), stale approval refused, collections at the POS, advance when a customer pays more. Tax setting built and off.

## Verification

Backend 73 files / 1573 tests; frontend 98 files / 1155 tests; db:reference up to date. Speed (1500 orders, 2000 customers): Pay → paid panel p95 134 ms; Pay → ticket on screen 155 ms; approve → paid on cashier 54 ms; Pay & Send API p95 12.8 ms.

## Independent review

- Security design review PASS WITH NOTES (twice). QA PASS WITH NOTES and Security PASS WITH NOTES on d7822f8 → fixes → combined re-check **PASS** on 30053c6.
- Notes for later: focus after paying lands on the page body (accessibility); Billing page length count vs server for emoji at the limit; POS-setup item "Switch off" has no confirm.

## In progress / next

1. POS-4 (rider hand-over, outstanding, payment at any POS): plan and owner questions next.
2. Open owner questions: see OWNER-QUESTIONS.md; owner acceptance of plain HTTP (before installation).
3. Push main to GitHub after each merge (owner allowed, 2026-12-10).
