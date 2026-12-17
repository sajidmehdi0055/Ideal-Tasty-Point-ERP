# ADR-0026: Every new table carries the branch (PKQ-93)

Date: 2026-12-17
Status: **Proposed** (Architect, Mahir parity slice 1.2 design). It rests on the owner's answer to PKQ-93 (2026-12-17: "(a) database mein branch ab se, screens baad mein", CONFIRMED in docs/engineering/OWNER-QUESTIONS.md). The Master marks it Accepted when slice 1.2 merges; no further owner question is needed for what is written here.
Source: ERP-ROADMAP section 4a ("Branch (PKQ-93): new tables carry a branch from Phase 1 on; this needs an ADR in slice 1.2 before the first such table"); decision record 2026-12-17-mahir-a-to-z-parity.md. First table under this ADR: `pos_customer_address` (slice 1.2).

## Why

The restaurant runs one branch today, but the owner wants the database ready for more (PKQ-93 a). Adding a branch to a table later means rewriting history rows, which guardrail 7 forbids without owner approval. Every POS table already carries `branch_id` (POS-1 to POS-6); this ADR makes that the rule for all new tables, in every module, and fixes the exact form so that slices do not drift.

## D-01 The column

- Every new business table (masters, documents, lines, ledgers, audits, live rows) has `branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0)`, the same type and check as the existing tables. There is no branch table yet (screens later); the value is the signed-in user's `app_user.branch_id`, taken by the service from the auth context (`auth.branchId`), **never** from the request body.
- Exceptions only for tables that are global by nature (permission catalog, value lists shared by all branches, migration bookkeeping); the slice contract names the exception and why.

## D-02 Keys and links

- A table that other branch tables point to has `CONSTRAINT <table>_id_branch_unique UNIQUE (id, branch_id)`.
- A link to a parent in the same branch is a **composite foreign key** `(parent_id, branch_id) REFERENCES parent (id, branch_id) ON DELETE RESTRICT`. A child can therefore never point to another branch's row, even by a service bug.
- Natural-key uniques include the branch: `UNIQUE (branch_id, <key>)` (as `pos_customer_phone_unique`).
- List and search indexes lead with `branch_id`.

## D-03 Guards and reads

- The update guard of the table refuses a change of `id` and `branch_id` (as `pos_guard_money_master`).
- Every read and write in the service filters by `branch_id = auth.branchId`; a row of another branch answers 404 as if it did not exist.
- Runtime grants (backend/scripts/runtime-grants.sql): `branch_id` is in the INSERT column list and never in the UPDATE list.

## D-04 Not in this ADR

Branch screens, a branch master table, switching branch in the UI, cross-branch reports, and moving a row between branches. They come later by owner decision (ERP-ROADMAP section 5). Existing tables are not changed by this ADR.
