# RCP-1 + PRD-0 contract: menu recipes, department stock locations, Upper Kitchen batch entry

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend). Nothing here is built yet.
**Revision 2 (2026-12-13, same day):** the owner's answers to PKQ-26 and PKQ-72 … PKQ-76 (question form 2026-12-13; 17) with the Master's decisions — the `MANAGER_DIRECT` setting and the extra-kitchens feature are **removed** — and every finding of the independent Security design review of 7616c98 (**FAIL**, 4 MAJOR, 7 MINOR, 4 nits; all applied, 18); POS-6's interface aligned with POS-5 revision 2 (spares, 9). Every changed SQL block re-tested (2.6).
**Revision 3 (2026-12-13, same day):** the Security re-check of 3faa6fa (**PASS WITH NOTES** — every earlier finding fixed; 6 MINOR, 6 nits) applied with the Master's decisions (19): strict value-list helpers (MINOR-1), audit actor checked against the record and role stamped (MINOR-2), item department moves in POS-6's reports (MINOR-3), `fromSpare` names the source line and the sale-actor check is POS-6's own (MINOR-4), no take-back of a Ready whose food is a spare or came from one — a Master decision enforced in POS-5 revision 3 (MINOR-5), a batch an Owner / Manager recorded or of an approval item is reversed only by an Owner / Manager (MINOR-6, DEFAULT). Main 06be95f (POS-4) merged into `feat/rcp-1`; every changed SQL block re-tested on that base (2.6).
**Revision 3b (2026-12-13):** the re-check of 1a23e6e (**PASS WITH NOTES**, deviations accepted) — one audit row per version action and per batch row, a session named on an audit or a batch must be the actor's own, the value-list helpers refuse NULL or absent values, POS-6's sale-actor check goes by effective permissions (19, revision 3b rows). Re-tested (2.6).
Date: 2026-12-13. Author: Architect / DB agent for the Master. Branch `feat/rcp-1` (from main ab573cf: Inventory S01 … S07, kitchen demands and counts, P1 notifications, L1 / L2 live data, POS-1 … POS-3; main 06be95f with POS-4 merged in revision 3).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (B.8 R-80 … R-89, R-107 … R-111 and the Architect's design point; B.10 PKQ-18 … PKQ-26, PKQ-72 … PKQ-76; C.0; the RCP-1, PRD-0 and POS-6 sections — names and columns may change, rules may not); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) (Inventory owns recipes, the batch entry and the stock-from-sales write contract; POS owns each department's link to its stock location and offers Inventory a menu read contract); [ADR-0007](../decisions/ADR-0007-s02-uom-brand-pack-variant-schema.md) (base unit and packs, never guessed); [ADR-0011](../decisions/ADR-0011-s07-stock-transfer.md) / [ADR-0016](../decisions/ADR-0016-owner-rules-brand-inactive-transfer-receive.md) (transfers); [ADR-0018](../decisions/ADR-0018-negative-stock-transfers.md) (negative stock only on transfers); [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) (kitchen locations, Kitchen login, demands, approval items, counts, Q-046); ADR-0015 (permission matrix); ADR-0021 (speed); [inventory-module.md](../requirements/inventory-module.md) §9 (WIP is stock with cost; per-item and batch recipes; kitchen heads may change recipes, cost-changing changes need the owner's approval; versioning); [notifications-p1a-contract.md](notifications-p1a-contract.md); [live-data-events-contract.md](live-data-events-contract.md); [pos-3-contract.md](pos-3-contract.md) (structure, idempotency and approval patterns copied here); [pos-5-contract.md](pos-5-contract.md) revision 2 (5b1b48a: 1.2 and 5.3 — spares, "Use spare", no reversal for any cancellation; 9 here follows it) and revision 3 (93afc9b: no take-back of a Ready whose food is a spare or came from one, 9 rule 3); [pur-1-contract.md](pur-1-contract.md) revision 2 (2.2 merge order and relative value lists, MINOR-10 plain-text CHECK; copied here; 123d75e's 2.2 used for the merge-order run).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 15. **CONFIRMED** = the owner's exact answer (0, 17). Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL, grants, lock order, what was run) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Recipes (RCP-1) · 6 Department stock locations · 7 Upper Kitchen batch entry (PRD-0) · 8 API · 9 The stock-from-sales write contract for POS-6 (interface only) · 10 Live data and notifications · 11 Audit · 12 Frontend · 13 Acceptance tests and speed · 14 Parallel build split · 15 Open points (owner questions in Roman Urdu) · 16 Documents the Master updates on merge · 17 Owner answers 2026-12-13 · 18 Security design review of 7616c98 — how each finding is applied · 19 Re-check of 3faa6fa — how each note is applied.

---

## 0. Owner answers this contract is built on

All of 2026-12-10, question form; exact texts in the plan B.10.

| Point | Owner's answer | Effect here |
|---|---|---|
| **PKQ-18** where stock goes down | "Har department ki apni jagah" — "Pizza, biryani, juice wagera ki alag alag stock jagah." | Each POS department gets its own Inventory stock location, linked once (6.1, 6.2). R-83 |
| **PKQ-19** which items | "Sab items, recipe abhi banayen" — "Har menu item ke saamaan ki miqdar pehle likhni hogi; trial der se." | Every menu item size gets a recipe; the "no recipe" list drives the data entry (5.6). R-84 |
| **PKQ-20** when "served" | "Department 'Tayyar' dabaye (Recommended)" — "Kitchen screen par Ready dabate hi stock kam." | POS-6 deducts at Ready with the recipe version in force at that moment; this slice keeps every version for that (5.2, 9). R-85 |
| **PKQ-21** count difference | "Haan, theek (Recommended)" — "Ek cheez do dafa nahi katay gi." | Recipes and batches never write a consumption that a count would write again (7.1: no raw-material deduction). R-86 |
| **PKQ-22** Store → department | "Store se seedha department (Recommended)" — "Store → Pizza. Ek hi entry; tel/piyaz jaise saanjhi cheezen har department ko uske hisse ke mutabiq." | Department locations are ordinary kitchen locations: the Store sends to them with the existing transfer and demand flows (6.3). R-107 |
| **PKQ-23** daily count | "Haan, roz din band par (Recommended)" — "Bina system ka stock dekhe ginti; Manager/Owner farq final kare. Yehi farq wastage." | Department locations are counted with the existing blind count (ADR-0019 D-04); who counts is in 6.4. The daily routine itself is POS-6's. R-108 |
| **PKQ-24** first day | "Gin kar departments ko transfer (Recommended)" — "Lower Kitchen ki ginti, phir har cheez us department ko jo use istemal karta hai. Purana record rahega." | Works with this slice's links and the existing count and transfer screens (6.5). R-109 |
| **PKQ-25** Upper Kitchen items | "Tayyar cheez (Recommended)" — "Jaise '1 dough ball'. Upper Kitchen batch banane par saada entry kare ('20 dough ball bane') aur department ko bheje." | A recipe line may name a WIP item (5.1); the Upper Kitchen records batches (7) and sends them with an ordinary transfer (7.4). R-110, R-111 |
| **PKQ-26** recipe changes after the first entry (2026-12-13) | "Haan, Owner ke ilawa har tabdeeli Owner ki manzoori se (Recommended)" — option description: "Manager / kitchen head badle to Owner ko app mein notification; Approve tak purani recipe chalti rahe. Har tabdeeli ka record; purani sale purani recipe par." | **CONFIRMED** (5.3): a recipe's first version by an Owner or Manager takes effect at once; every later change by anyone but an Owner waits for an Owner's approval in the app; the version in force stays in use until then; every change is a new version, recorded; old sales keep their version. Master: **no** "Manager changes apply at once" setting (removed in revision 2; a small migration can add it if the owner ever changes his mind) |
| **PKQ-72** batch of a WIP item marked "needs approval" (2026-12-13) | "Tayyar cheezon par yeh nishaan na lagayen; batch Upper Kitchen ka banda likhe (Recommended)" — "Kachi cheez (chicken) store se manzoori ke saath hi aati hai; tayyar cheez ka batch kitchen hi likhta hai." | **CONFIRMED**: WIP items are not marked; the item form warns when "Needs approval" is ticked on a WIP item (12.7). Master: the database rule stays as the backstop — a batch of a WIP item still marked only by an Owner / Manager (3.19) |
| **PKQ-73** who serves a department location (2026-12-13) | "Har department ka apna login" | **CONFIRMED**: each department's stock location is served by **its own Kitchen login whose main kitchen is that location** (6.3). Master: the "extra kitchens" feature of revision 1 is removed |
| **PKQ-74** tell the proposer the decision (2026-12-13) | "Nahi, woh recipe screen par dekh le (Recommended for now)" | **CONFIRMED**: no notification to the proposer; "My changes" on the recipe screen (12.3) |
| **PKQ-75** how recipes are entered (2026-12-13) | "Screen par, 'copy from size' ke saath (Recommended)" | **CONFIRMED**: screen entry with "Copy from…" (5.4); no spreadsheet import now (no RCP-1b) |
| **PKQ-76** how long a Kitchen user may reverse his batch (2026-12-13) | "Usi din tak; baad mein Manager / Owner (Recommended)" | **CONFIRMED**: the batch's own business day; later only Owner / Manager (7.3) |

Only the quoted texts are CONFIRMED; everything else in this contract is DEFAULT (Master or Architect) and listed in 15.

---

## 1. Scope

### 1.1 In scope

**RCP-1 — menu recipes (Inventory).** A recipe for every menu item size (kind ITEM) and, optionally, for an add-on; a deal has none (its parts use their sizes' recipes, R-87). Lines: an active stock item (raw, WIP, finished or direct-sale), a quantity in the item's base unit or in one of its packs, the base quantity worked out through the pack's factor and stored. Versions: content never changes; each change is a new version with who, when and why; the version in force is the one POS-6 uses at Ready; history readable. Change approval by the Owner (PKQ-26, CONFIRMED) through a P1 in-app notification and an approval queue, with fresh figures. Copy a recipe from another size or add-on into the editor (with an optional multiplier). Cost preview from the last purchase rate, read-only, only for callers who may see purchase rates. The "no recipe" list and counts. Permissions `recipe.view`, `recipe.manage`, `recipe.approve` (Owner only). The database stamps every role from the acting user's row (review M-1).

**Department stock locations (needed by POS-6, built here).** Each POS department linked to one `KITCHEN` location of its branch (R-83; the column is POS's, set on POS setup → Departments); an existing link is not changed while a business day is open (review m-6). Each department location is served by **its own Kitchen login** whose main kitchen is that location (PKQ-73, 6.3): no new user link. The first-day steps (R-109) use the existing count and transfer screens (6.5).

**PRD-0 — Upper Kitchen batch entry (Inventory).** "20 dough ball bane": the Upper Kitchen's Kitchen login (given "Record batches" by the Owner, review m-1) or an Owner / Manager records a batch of a WIP item at a kitchen; ledger type `PRODUCTION_OUTPUT` raises the WIP stock there once (idempotent `Idempotency-Key`); a wrong entry is corrected by a linked reversal (`PRODUCTION_REVERSAL`) with a reason (the batch's own day for a Kitchen user, PKQ-76); no raw-material deduction (until the Production module; the count difference covers it, R-111); audit; the batch goes to the department by an ordinary transfer (7.4). Permissions `production.batch.view`, `production.batch.record`.

**POS-6 interface.** The Inventory-owned stock-from-sales write contract — consume at Ready, consume **from a spare** (POS-5 revision 2: no movement), reverse a take-back of Ready — as a TypeScript interface and its rules (9). No reversal for a cancellation (POS-5 revision 2). Built in POS-6.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| Stock going down at Ready, the take-back reversal, spare consumptions, "sold without recipe" list, the daily department count routine, the link changes in the day-close report (m-6), new ADR for negative sale stock | POS-6 | the interface of 9; versions with `effective_from` / `effective_to` and status ACTIVE (5.2); `pos_department.stock_location_id` (6.2); `stock_movement` CHECKs are widened by POS-6 with `SALE` / `SALE_REVERSAL` the same way 2.2 adds the production types |
| Recipe import from a spreadsheet (ADR-0017 pattern) | not now (PKQ-75: screen entry with "Copy from…") | `menu_recipe_version.request_key` is nullable for writers without a request (an import); the same insert path and guards |
| Batch recipes, raw-material deduction for batches, yields, batch costing | Production module | `production_batch` rows name item, kitchen, quantity and time; a later `production_input` table can link raw movements to a batch |
| Costing and valuation (recipe cost history, food cost %, WIP cost) | later | the preview (5.5) reads purchase records live and stores nothing |
| Future-dated recipe versions ("from tomorrow") | later | `effective_from` is stamped by the database; a later version may allow a future value |
| Recipe approval from the phone's lock screen | later, if the owner asks | no P1b action token for `RECIPE_CHANGE` (`notification_action_token` unchanged) |
| Archiving (switching off) a stock item, or changing its base unit | later (no app path for archiving today: the runtime role has no `UPDATE (active)` on `item_master`; the base unit is editable) | DB backstop here: an item used by a recipe in force or waiting can neither be switched off nor get another base unit (`ITEM_IN_ACTIVE_RECIPE`, review M-2). **Wider gap, for the Master:** a base-unit change of an item that already has stock movements re-reads every balance in the new unit (an existing Inventory rule gap, not RCP-1's; 15 RP-19) |
| A notification to the proposer when his change is decided | not now (PKQ-74) | the proposer sees the outcome on the recipe screen and in "My changes" (12.3) |

**Modules.** Inventory (`backend/src/inventory/`, `frontend/src/features/stock/` and a new `frontend/src/features/recipes/`): recipes, batches, the POS-6 interface file. POS (`backend/src/pos/`, `frontend/src/features/pos/setup/`): the department's `stock_location_id` and the menu read-contract view `pos_menu_recipe_target` (owned by POS, created in this migration). Identity: only the new permission codes (no table). Notifications (`backend/src/notifications/`): the two recipe event types. POS never reads a stock balance; Inventory reads POS only through `pos_menu_recipe_target` (and, from POS-6, receives the department's location in the call).

---
## 2. Database

### 2.1 Tables (summary)

| Table / object | Purpose | Key rules |
|---|---|---|
| `inventory_actor_role(user, branch)` (function) | the acting user's role, read from `app_user` `FOR SHARE` (review M-1) | refuses an unknown or inactive user, a user of another branch, a `STATION` user (`ACTOR_INVALID`); every role column below is **stamped** from it, never taken from the caller |
| `pos_menu_recipe_target` (view, **owned by POS**) | the menu read contract: every ITEM size and every add-on with item / group name, size / add-on name, category, department, `active` (row and parent) | deal sizes are not in it (no recipe of their own) |
| `menu_recipe` | one head per size (ITEM kind only) or add-on; `target_id` = the size or add-on id (generated) | exactly one target; composite FKs with `branch_id` (a deal size is refused by the `size_item_kind = 'ITEM'` FK); unique per target; never changes |
| `menu_recipe_version` | the versions: `version_no` (1, 2, … stamped), `status` PENDING / ACTIVE / REPLACED / REJECTED / WITHDRAWN, `base_version_id`, `line_count`, `change_note`, proposer and his **stamped** role, `needs_approval`, decision (who, **stamped** role, when, note), `effective_from` / `effective_to`, `request_key` / `request_hash` | content fixed; one ACTIVE and one PENDING per recipe (partial unique indexes); a new version is based on the version in force last (`RECIPE_BASE_STALE`); the approval rule of 5.3 in the insert trigger with the stamped role (`RECIPE_APPROVAL_RULE`); no direct change while a change waits (`RECIPE_CHANGE_PENDING`); only an **active Owner of the branch** approves or rejects (`RECIPE_DECIDER_NOT_OWNER`), never his own; only the proposer withdraws (`RECIPE_NOT_YOUR_CHANGE`); ACTIVE → REPLACED only with a successor in force at COMMIT (`RECIPE_NO_SUCCESSOR`); a change of a recipe already in force carries a reason; exactly `line_count` lines at COMMIT; plain text in the notes (m-3); times stamped (`effective_to` of the old = `effective_from` of the new, contiguous); role columns only refuse `STATION` (named `*_not_station`, never `*_actor_role_check`, M-3) |
| `menu_recipe_line` | `line_no`, stock item, optional pack, `quantity`, `conversion_factor`, `quantity_base` and the item's `base_uom_id` (all three stamped, ADR-0007, review M-2) | only in the transaction that created its version; item active, same branch (read `FOR SHARE`); pack of that item and active; one line per item per version; 0 < quantity ≤ 100 000; base ≥ 0.000001; insert-only |
| `menu_recipe_audit` | PROPOSE, ACTIVATE, APPROVE, REJECT, WITHDRAW (per version) | append-only; actor, role, session; the actor must be the version's proposer (PROPOSE, ACTIVATE, WITHDRAW) or decider (APPROVE, REJECT) and the action must fit the version and its recipe / branch (`AUDIT_ACTOR_MISMATCH`, `AUDIT_ACTION_MISMATCH`); `actor_role` **stamped** from the actor's user row (re-check MINOR-2; no grant); one row per (version, action) (`menu_recipe_audit_one_per_action`) and a `session_id`, when given, must be the actor's (`AUDIT_ACTOR_MISMATCH`) (3b N-1, N-2); `actor_role` a plain value list built from `app_user_role_check` without STATION (M-3) |
| `item_master` (new trigger) | | an item used by an ACTIVE or PENDING recipe version can neither be switched off nor get another base unit (`ITEM_IN_ACTIVE_RECIPE`, review M-2) |
| `pos_department` (changed) | + `stock_location_id` | composite FK to `stock_location (id, branch_id)`; a `KITCHEN` location, active when linked or when the department is switched back on; one department per location (unique); an existing link is not changed or cleared while a business day of the branch is OPEN (`DEPARTMENT_LOCATION_DAY_OPEN`, review m-6) |
| `stock_location` (new trigger) | | a location linked to an active department cannot be switched off (`LOCATION_LINKED_TO_DEPARTMENT`) |
| `stock_movement` (changed CHECKs) | + `PRODUCTION_OUTPUT` (> 0, no reason), `PRODUCTION_REVERSAL` (< 0, no reason) | the type list widened relative to its current definition (M-3); the shape CHECK re-written only after checking it is the expected text; the reversal follows "never below zero" (ADR-0018 D-01, unchanged trigger); every production movement belongs to its batch row at COMMIT |
| `production_batch` | BATCH and REVERSAL rows: kitchen, WIP item, pack, quantity, factor, base quantity, `base_uom_id`, note / reason, the movement, retry identity, who / **stamped** role / session, `business_date` (Asia/Karachi), number `PB-000001` | insert-only; a BATCH only of an active WIP item at an active KITCHEN location (not a store, not a freezer); a **Kitchen** login only at its own main kitchen (`BATCH_NOT_YOUR_KITCHEN`, m-1); an item that needs kitchen approval only by an Owner / Manager (Q-046, from the user row, M-1); a REVERSAL takes back exactly one BATCH (same kitchen, item, pack, quantity), **copies its factor, base quantity and base unit** and is never refused for a pack, item or kitchen switched off since (m-2), once (unique `reversal_of`), with a reason, by a Kitchen user only on the batch's day (`BATCH_REVERSAL_DAY_PASSED`, PKQ-76); a batch an Owner / Manager recorded, or of an item that needs kitchen approval, only by an Owner / Manager (`BATCH_REVERSAL_OWNER_MANAGER_ONLY`, re-check MINOR-6, DEFAULT); the movement must match type, item, kitchen and quantity; one row per (branch, user, `Idempotency-Key`); a `session_id`, when given, must be the recorder's (`ACTOR_INVALID`, 3b N-2); plain text (m-3) |
| `production_audit` | RECORD, REVERSE | append-only; the actor must be the batch's `recorded_by` and the action fit its kind (RECORD ↔ BATCH, REVERSE ↔ REVERSAL); `actor_role` **stamped** (MINOR-2, no grant); one row per batch row (`production_audit_one_per_batch`); a `session_id`, when given, the actor's (3b N-1, N-2); its list as `menu_recipe_audit` |
| `outbox_event`, `notification`, `notification_action` (changed CHECKs) | entity type `RECIPE_CHANGE` | widened relative to the current list (M-3, the PUR-1 pattern); Down removes only `RECIPE_CHANGE`; `notification_action_token` unchanged (no lock-screen decision) |
| `role_permission` (seeds) | Manager: `recipe.view`, `recipe.manage`, `production.batch.view`, `production.batch.record`; Kitchen: `production.batch.view` only (m-1) | `recipe.approve` is Owner-only, never stored |

Removed in revision 2 (owner answers, 17): `inventory_recipe_setting` (no `MANAGER_DIRECT`), `app_user_kitchen_location` and the re-created `inventory_block_deactivation_with_kitchen_users` (no extra kitchens), the re-created Q-046 audit triggers (the batch row's own check from the user row replaces them, M-1).

Ids are `uuid` made by the service; quantities `numeric(18,6)` as in the ledger; nothing of RCP-1 / PRD-0 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included).

### 2.2 Migration `backend/migrations/202612160030_inventory_recipes_production.sql` (copy exactly)

**Number and merge order (review M-3, the PUR-1 rule).** POS-4 is `202612150010`, POS-5 `202612160010`, this slice `202612160030`, PUR-1 `202612170010`. node-pg-migrate refuses a not-yet-run migration that is older than one already run; `--check-order false` is **never** used. **Whichever slice lands second renumbers its migration above main's highest at merge time** and re-runs its migration tests. Every shared value list this migration touches (`stock_movement_movement_type_check`, the three notification entity-type lists) is **widened relative to its current definition** (read, append, re-write; Down removes only this migration's values; the helpers find the CHECK by table and name, un-double quoted values and refuse any definition that is not exactly the re-rendered `CHECK ((col = ANY (ARRAY[…])))` of that column — re-check MINOR-1), so it keeps whatever POS-4, POS-5 or PUR-1 added before it and a later relative migration keeps its values. The two new audit `actor_role` lists are built from `app_user_role_check` at run time (minus STATION) and are named `*_actor_role_check` with `CASHIER` in them, so PUR-1's "every actor_role list with CASHIER gets PURCHASER" widens them when it runs after, and they already hold PURCHASER when it ran before (both orders tested, 2.6). The stock-movement **shape** CHECK is not a value list: the migration first checks that it is exactly the expected text and refuses otherwise ("merge the shapes by hand"). RCP-1's values (`RECIPE_CHANGE`, `PRODUCTION_OUTPUT`, `PRODUCTION_REVERSAL`, the two audit lists) go into the shared **values test** (PUR-1 14.1 item 2; 14 here).

```sql
-- Up Migration
-- RCP-1 (menu recipes) and PRD-0 (Upper Kitchen batch entry);
-- docs/engineering/rcp-1-prd-0-contract.md revision 3. Plan
-- docs/engineering/pos-kds-purchaser-plan.md R-83 … R-89, R-107 … R-111;
-- owner answers PKQ-18 … PKQ-25 (2026-12-10) and PKQ-26, PKQ-72 … PKQ-76
-- (2026-12-13): every recipe change after a recipe's first version by
-- anyone but an Owner takes effect only after an Owner's approval; each
-- department's location is served by its own Kitchen login. Security
-- design review of 7616c98 applied: roles stamped from app_user (M-1), the
-- base unit frozen while a recipe uses an item (M-2), value lists widened
-- relative to their current definition (M-3), plain-text CHECKs (m-3).
-- Re-check of 3faa6fa applied: strict value-list helpers (MINOR-1), audit
-- actor checked and role stamped (MINOR-2), a batch of an Owner / Manager
-- or of an approval item reversed only by them (MINOR-6). Revision 3b: one
-- audit row per version action / batch, a session named is the actor's own,
-- the helpers refuse NULL or absent values.
-- Additive: new tables, functions, triggers, a POS read-contract view, one
-- new column (pos_department.stock_location_id), two new ledger types
-- (PRODUCTION_OUTPUT, PRODUCTION_REVERSAL), the notification entity type
-- RECIPE_CHANGE, permission seeds. Changed existing objects: the
-- stock-movement type list (widened relative), its shape CHECK (re-written
-- only after checking it is the expected text), the three notification
-- entity-type lists (widened relative). No existing row changes.
-- Order (contract 2.2): POS-4 202612150010, POS-5 202612160010, this
-- 202612160030, PUR-1 202612170010; whichever slice lands second renumbers
-- above main's highest migration; --check-order false is never used.
-- No stock effect of recipes; POS-6 builds the stock-from-sales contract.

-- 0. Helpers, in pg_temp (they exist only in this migration's session).
-- Reads the values of a plain value-list CHECK of one table (re-check
-- MINOR-1): found by table and name; values un-doubled ('O''X' is O'X, ''
-- is the empty value); refused unless the definition is exactly
-- CHECK ((col = ANY (ARRAY[...]))) re-rendered from those values for p_col
-- (for one value PostgreSQL's own CHECK ((col = 'v'::text))).
CREATE OR REPLACE FUNCTION pg_temp.rcp1_list_values(p_table text, p_con text, p_col text) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE def text; vals text[]; rendered text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
  WHERE c.conrelid = p_table::regclass AND c.conname = p_con AND c.contype = 'c';
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % on % not found', p_con, p_table;
  END IF;
  SELECT array_agg(replace(m.v[1], '''''', '''') ORDER BY m.n) INTO vals
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''::text', 'g') WITH ORDINALITY AS m(v, n);
  rendered := format('CHECK ((%I = ANY (ARRAY[%s])))', p_col,
    (SELECT string_agg(quote_literal(u.v) || '::text', ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
  IF cardinality(vals) = 1 THEN
    -- PostgreSQL shows a one-value IN list as CHECK ((col = 'v'::text)).
    rendered := format('CHECK ((%I = %L::text))', p_col, vals[1]);
  END IF;
  IF vals IS NULL OR def IS DISTINCT FROM rendered THEN
    RAISE EXCEPTION 'Constraint % on % is not a plain value list of %: %', p_con, p_table, p_col, def;
  END IF;
  RETURN vals;
END $$;
-- Appends values to a plain value-list CHECK, keeping whatever it holds now.
CREATE OR REPLACE FUNCTION pg_temp.rcp1_widen(p_table text, p_con text, p_col text, p_add text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE vals text[]; v text;
BEGIN
  IF p_add IS NULL OR cardinality(p_add) = 0 OR array_position(p_add, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Values to add to % must be given and not NULL: %', p_con, p_add;
  END IF;
  vals := pg_temp.rcp1_list_values(p_table, p_con, p_col);
  FOREACH v IN ARRAY p_add LOOP
    IF v = ANY (vals) THEN
      RAISE EXCEPTION 'Constraint % already allows %', p_con, v;
    END IF;
    vals := vals || v;
  END LOOP;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table::regclass, p_con, p_con, p_col,
    (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
END $$;

-- 1. POS menu read contract (MODULE-BOUNDARIES: POS offers Inventory the
-- menu item sizes and add-ons: ids, names, active). Owned by POS; Inventory
-- only reads it. Deal sizes are not recipe targets (R-87).
CREATE VIEW pos_menu_recipe_target AS
  SELECT 'SIZE'::text AS target_kind, s.id AS target_id, s.branch_id,
         i.id AS menu_item_id, i.code AS item_code, i.name AS item_name, i.name_ur AS item_name_ur,
         s.name AS size_name, s.name_ur AS size_name_ur, c.name AS category_name,
         i.department_id, d.name AS department_name,
         (i.active AND s.active) AS active, i.sort_order AS item_sort, s.sort_order AS size_sort
  FROM menu_item_size s
  JOIN menu_item i ON i.id = s.menu_item_id
  JOIN menu_category c ON c.id = i.category_id
  JOIN pos_department d ON d.id = i.department_id
  WHERE s.item_kind = 'ITEM'
  UNION ALL
  SELECT 'ADDON'::text, a.id, a.branch_id,
         NULL::uuid, NULL::text, g.name, g.name_ur,
         a.name, a.name_ur, NULL::text,
         NULL::uuid, NULL::text,
         (g.active AND a.active), g.sort_order, a.sort_order
  FROM menu_addon a
  JOIN menu_addon_group g ON g.id = a.addon_group_id;

-- 2. Who acts (review M-1): the database reads the acting user's row
-- instead of trusting a role label. An active user of the branch, never a
-- department screen (STATION). Returns the role to stamp. FOR SHARE: a
-- concurrent role change or deactivation commits first or waits.
CREATE FUNCTION inventory_actor_role(p_user_id uuid, p_branch_id text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE u record;
BEGIN
  SELECT role, branch_id, active INTO u FROM app_user WHERE id = p_user_id FOR SHARE;
  IF u.role IS NULL THEN
    RAISE EXCEPTION 'ACTOR_INVALID: unknown user %', p_user_id;
  END IF;
  IF NOT u.active OR u.branch_id <> p_branch_id THEN
    RAISE EXCEPTION 'ACTOR_INVALID: user % is not an active user of branch %', p_user_id, p_branch_id;
  END IF;
  IF u.role = 'STATION' THEN
    RAISE EXCEPTION 'ACTOR_INVALID: a department screen does not write recipes or batches';
  END IF;
  RETURN u.role;
END $$;

-- 3. Recipes (R-87): one head per menu size (ITEM kind only) or add-on;
-- versions are insert-only in content; lines are insert-only.
CREATE TABLE menu_recipe (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  target_kind text NOT NULL CHECK (target_kind IN ('SIZE', 'ADDON')),
  menu_item_size_id uuid,
  size_item_kind text NOT NULL DEFAULT 'ITEM' CHECK (size_item_kind = 'ITEM'),
  menu_addon_id uuid,
  -- The size or add-on id (ids are unique across both tables): one join key
  -- for the recipe list against pos_menu_recipe_target.target_id.
  target_id uuid GENERATED ALWAYS AS (COALESCE(menu_item_size_id, menu_addon_id)) STORED NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_recipe_target CHECK ((target_kind = 'SIZE') = (menu_item_size_id IS NOT NULL)
                                       AND (target_kind = 'ADDON') = (menu_addon_id IS NOT NULL)),
  CONSTRAINT menu_recipe_size FOREIGN KEY (menu_item_size_id, branch_id, size_item_kind)
    REFERENCES menu_item_size(id, branch_id, item_kind) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_addon FOREIGN KEY (menu_addon_id, branch_id) REFERENCES menu_addon(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX menu_recipe_target_unique ON menu_recipe (target_id);
CREATE TRIGGER menu_recipe_no_update BEFORE UPDATE OR DELETE ON menu_recipe
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_no_truncate BEFORE TRUNCATE ON menu_recipe
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE TABLE menu_recipe_version (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  recipe_id uuid NOT NULL,
  version_no integer NOT NULL CHECK (version_no > 0),
  status text NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REPLACED', 'REJECTED', 'WITHDRAWN')),
  base_version_id uuid REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  line_count smallint NOT NULL CHECK (line_count BETWEEN 0 AND 40),
  change_note text CHECK (change_note IS NULL OR (char_length(change_note) BETWEEN 3 AND 300 AND change_note = btrim(change_note))),
  proposed_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user by the insert trigger (review M-1).
  proposed_role text NOT NULL,
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  needs_approval boolean NOT NULL,
  decided_by uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user by the update guard (review M-1).
  decided_role text,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 300 AND decision_note = btrim(decision_note))),
  effective_from timestamptz,
  effective_to timestamptz,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  -- Idempotency-Key of the save (C.0.5); NULL only for writers without a
  -- request (a later import).
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT menu_recipe_version_proposed_role_not_station CHECK (proposed_role <> 'STATION'),
  CONSTRAINT menu_recipe_version_decided_role_not_station CHECK (decided_role <> 'STATION'),
  -- Review m-3 (the PUR-1 set): no control character, line / paragraph
  -- separator or bidi control in a free text.
  CONSTRAINT menu_recipe_version_plain_text CHECK (
    concat_ws(' ', change_note, decision_note) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT menu_recipe_version_request CHECK ((request_key IS NULL) = (request_hash IS NULL)),
  CONSTRAINT menu_recipe_version_request_unique UNIQUE (branch_id, proposed_by, request_key),
  CONSTRAINT menu_recipe_version_recipe FOREIGN KEY (recipe_id, branch_id) REFERENCES menu_recipe(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_version_no_unique UNIQUE (recipe_id, version_no),
  CONSTRAINT menu_recipe_version_id_branch_unique UNIQUE (id, branch_id),
  -- A change of a recipe that was already in force says why (DEFAULT).
  CONSTRAINT menu_recipe_version_note CHECK (base_version_id IS NULL OR change_note IS NOT NULL),
  CONSTRAINT menu_recipe_version_decided CHECK ((decided_by IS NULL) = (decided_at IS NULL) AND (decided_by IS NULL) = (decided_role IS NULL)),
  CONSTRAINT menu_recipe_version_shape CHECK (CASE status
    WHEN 'PENDING' THEN needs_approval AND decided_by IS NULL AND effective_from IS NULL AND effective_to IS NULL AND decision_note IS NULL
    WHEN 'ACTIVE' THEN effective_from IS NOT NULL AND effective_to IS NULL
      AND (CASE WHEN needs_approval THEN decided_role = 'OWNER' AND decided_by <> proposed_by ELSE decided_by IS NULL END)
    WHEN 'REPLACED' THEN effective_from IS NOT NULL AND effective_to IS NOT NULL AND effective_to >= effective_from
      AND (CASE WHEN needs_approval THEN decided_role = 'OWNER' AND decided_by <> proposed_by ELSE decided_by IS NULL END)
    WHEN 'REJECTED' THEN needs_approval AND decided_role = 'OWNER' AND decided_by <> proposed_by AND effective_from IS NULL AND effective_to IS NULL
    WHEN 'WITHDRAWN' THEN needs_approval AND decided_by = proposed_by AND effective_from IS NULL AND effective_to IS NULL
  END)
);
CREATE UNIQUE INDEX menu_recipe_version_one_active ON menu_recipe_version (recipe_id) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX menu_recipe_version_one_pending ON menu_recipe_version (recipe_id) WHERE status = 'PENDING';
CREATE INDEX menu_recipe_version_pending_idx ON menu_recipe_version (branch_id, proposed_at) WHERE status = 'PENDING';
CREATE INDEX menu_recipe_version_history_idx ON menu_recipe_version (recipe_id, version_no DESC);

-- May this role's version take effect without approval? (PKQ-26, owner
-- 2026-12-13: "Haan, Owner ke ilawa har tabdeeli Owner ki manzoori se".)
-- Owner: always. Manager: only the recipe's first version (no version of it
-- was ever in force). Anyone else: never.
CREATE FUNCTION inventory_recipe_direct_allowed(p_recipe_id uuid, p_role text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_role = 'OWNER'
      OR (p_role = 'MANAGER'
          AND NOT EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = p_recipe_id AND effective_from IS NOT NULL))
$$;

-- The version that was in force last (ACTIVE, or the newest REPLACED); NULL
-- when the recipe was never in force. A new version is always based on it.
CREATE FUNCTION inventory_recipe_last_in_force(p_recipe_id uuid, p_except uuid) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM menu_recipe_version
  WHERE recipe_id = p_recipe_id AND effective_from IS NOT NULL AND id IS DISTINCT FROM p_except
  ORDER BY effective_from DESC, version_no DESC LIMIT 1
$$;

CREATE FUNCTION inventory_validate_recipe_version_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE direct boolean;
BEGIN
  -- Serialise versions of one recipe (the service took the same lock first;
  -- an advisory lock because the runtime role has no UPDATE on menu_recipe).
  PERFORM pg_advisory_xact_lock(hashtextextended('menu_recipe:' || NEW.recipe_id::text, 0));
  -- Review M-1: the role is the proposer's own, read under a share lock.
  NEW.proposed_role := inventory_actor_role(NEW.proposed_by, NEW.branch_id);
  NEW.version_no := COALESCE((SELECT max(version_no) FROM menu_recipe_version WHERE recipe_id = NEW.recipe_id), 0) + 1;
  NEW.created_tx := pg_current_xact_id();
  NEW.proposed_at := clock_timestamp();
  IF NEW.base_version_id IS DISTINCT FROM inventory_recipe_last_in_force(NEW.recipe_id, NULL) THEN
    RAISE EXCEPTION 'RECIPE_BASE_STALE: a new recipe version must be based on the version in force';
  END IF;
  IF NEW.decided_by IS NOT NULL OR NEW.decided_role IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL
     OR NEW.effective_to IS NOT NULL THEN
    RAISE EXCEPTION 'A new recipe version carries no decision and no end';
  END IF;
  direct := inventory_recipe_direct_allowed(NEW.recipe_id, NEW.proposed_role);
  IF NEW.needs_approval = direct THEN
    RAISE EXCEPTION 'RECIPE_APPROVAL_RULE: this version % approval', CASE WHEN direct THEN 'does not need' ELSE 'needs' END;
  END IF;
  IF direct THEN
    IF NEW.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'A version that needs no approval takes effect at once (ACTIVE)';
    END IF;
    IF EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = NEW.recipe_id AND status = 'PENDING') THEN
      RAISE EXCEPTION 'RECIPE_CHANGE_PENDING: a change of this recipe is waiting for approval';
    END IF;
    NEW.effective_from := now();
  ELSE
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'A version that needs approval starts PENDING';
    END IF;
    NEW.effective_from := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_version_validate_insert BEFORE INSERT ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_validate_recipe_version_insert();

CREATE FUNCTION inventory_guard_recipe_version_update() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE decider_role text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.recipe_id IS DISTINCT FROM OLD.recipe_id
     OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.base_version_id IS DISTINCT FROM OLD.base_version_id
     OR NEW.line_count IS DISTINCT FROM OLD.line_count OR NEW.change_note IS DISTINCT FROM OLD.change_note
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by OR NEW.proposed_role IS DISTINCT FROM OLD.proposed_role
     OR NEW.proposed_at IS DISTINCT FROM OLD.proposed_at OR NEW.needs_approval IS DISTINCT FROM OLD.needs_approval
     OR NEW.created_tx IS DISTINCT FROM OLD.created_tx OR NEW.request_key IS DISTINCT FROM OLD.request_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash THEN
    RAISE EXCEPTION 'The content of a recipe version never changes';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('menu_recipe:' || NEW.recipe_id::text, 0));
  IF OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REJECTED', 'WITHDRAWN') THEN
    IF NEW.decided_by IS NULL THEN
      RAISE EXCEPTION 'A decision names who decided';
    END IF;
    -- Review M-1: the decider's role comes from his user row.
    decider_role := inventory_actor_role(NEW.decided_by, NEW.branch_id);
    NEW.decided_role := decider_role;
    IF NEW.status IN ('ACTIVE', 'REJECTED') AND decider_role <> 'OWNER' THEN
      RAISE EXCEPTION 'RECIPE_DECIDER_NOT_OWNER: only an active Owner of the branch approves or rejects a recipe change';
    END IF;
    IF NEW.status = 'WITHDRAWN' AND NEW.decided_by <> OLD.proposed_by THEN
      RAISE EXCEPTION 'RECIPE_NOT_YOUR_CHANGE: only the proposer withdraws a recipe change';
    END IF;
    NEW.decided_at := clock_timestamp();
    IF NEW.status = 'ACTIVE' THEN
      IF NEW.base_version_id IS DISTINCT FROM inventory_recipe_last_in_force(NEW.recipe_id, NEW.id) THEN
        RAISE EXCEPTION 'RECIPE_BASE_STALE: the recipe changed after this version was proposed';
      END IF;
      NEW.effective_from := now();
    ELSIF NEW.effective_from IS NOT NULL OR NEW.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'A rejected or withdrawn version never takes effect';
    END IF;
    IF NEW.effective_to IS NOT NULL THEN
      RAISE EXCEPTION 'A version taking effect has no end';
    END IF;
  ELSIF OLD.status = 'ACTIVE' AND NEW.status = 'REPLACED' THEN
    IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_role IS DISTINCT FROM OLD.decided_role
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.decision_note IS DISTINCT FROM OLD.decision_note
       OR NEW.effective_from IS DISTINCT FROM OLD.effective_from THEN
      RAISE EXCEPTION 'Replacing a version changes only its status and end';
    END IF;
    NEW.effective_to := now();
  ELSE
    RAISE EXCEPTION 'Recipe version % cannot change from % to %', OLD.version_no, OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_version_guard_update BEFORE UPDATE ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_guard_recipe_version_update();
CREATE TRIGGER menu_recipe_version_no_delete BEFORE DELETE ON menu_recipe_version
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_version_no_truncate BEFORE TRUNCATE ON menu_recipe_version
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At COMMIT: a new version has exactly line_count lines; a replaced version
-- has a successor in force (one recipe never ends up with none).
CREATE FUNCTION inventory_check_recipe_version_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND (SELECT count(*) FROM menu_recipe_line WHERE version_id = NEW.id) <> NEW.line_count THEN
    RAISE EXCEPTION 'Recipe version % must have exactly % lines', NEW.version_no, NEW.line_count;
  END IF;
  IF NEW.status = 'REPLACED' AND NOT EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = NEW.recipe_id AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'RECIPE_NO_SUCCESSOR: a replaced recipe version needs a version in force after it';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER menu_recipe_version_state AFTER INSERT OR UPDATE ON menu_recipe_version
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory_check_recipe_version_state();

CREATE TABLE menu_recipe_line (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  version_id uuid NOT NULL,
  line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 40),
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  -- The item's base unit when the line was saved (review M-2), stamped.
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_line_version FOREIGN KEY (version_id, branch_id) REFERENCES menu_recipe_version(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_line_no_unique UNIQUE (version_id, line_no),
  CONSTRAINT menu_recipe_line_item_unique UNIQUE (version_id, item_id)
);
CREATE INDEX menu_recipe_line_item_idx ON menu_recipe_line (item_id);

-- Lines only with their version, in its transaction; the stock item must be
-- active and of the branch; a pack must be the item's and active; the base
-- quantity comes from the pack's factor (ADR-0007: never guessed) and the
-- item's base unit is stamped.
CREATE FUNCTION inventory_validate_recipe_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; it record; pv record;
BEGIN
  SELECT status, created_tx INTO v FROM menu_recipe_version WHERE id = NEW.version_id;
  IF v.created_tx IS DISTINCT FROM pg_current_xact_id() OR v.status NOT IN ('PENDING', 'ACTIVE') THEN
    RAISE EXCEPTION 'Recipe lines are written only together with their new version';
  END IF;
  -- FOR SHARE: the item can neither be switched off nor get another base
  -- unit before this line commits (and such a change that committed first is seen here).
  SELECT branch_id, active, base_uom_id INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A recipe line names a stock item of the same branch';
  END IF;
  IF NOT it.active THEN
    RAISE EXCEPTION 'RECIPE_ITEM_INACTIVE: an inactive stock item cannot be put in a recipe';
  END IF;
  NEW.base_uom_id := it.base_uom_id;
  IF NEW.pack_variant_id IS NULL THEN
    NEW.conversion_factor := 1;
  ELSE
    SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
    IF pv.item_id IS DISTINCT FROM NEW.item_id THEN
      RAISE EXCEPTION 'RECIPE_PACK_NOT_OF_ITEM: the pack is not a pack of this item';
    END IF;
    IF NOT pv.active THEN
      RAISE EXCEPTION 'RECIPE_PACK_INACTIVE: an inactive pack cannot be used';
    END IF;
    NEW.conversion_factor := pv.conversion_factor;
  END IF;
  NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
  IF NEW.quantity_base <= 0 THEN
    RAISE EXCEPTION 'RECIPE_QUANTITY_TOO_SMALL: the quantity is below 0.000001 of the base unit';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_line_validate BEFORE INSERT ON menu_recipe_line
FOR EACH ROW EXECUTE FUNCTION inventory_validate_recipe_line();
CREATE TRIGGER menu_recipe_line_no_update BEFORE UPDATE OR DELETE ON menu_recipe_line
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_line_no_truncate BEFORE TRUNCATE ON menu_recipe_line
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- An item named by a recipe version in force or waiting can neither be
-- switched off (POS-6 would deduct an inactive item) nor get another base
-- unit (review M-2: its stored base quantities would silently mean another
-- unit). Change the recipes first.
CREATE FUNCTION inventory_block_item_change_in_active_recipe() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe_line l JOIN menu_recipe_version v ON v.id = l.version_id
             WHERE l.item_id = NEW.id AND v.status IN ('ACTIVE', 'PENDING')) THEN
    RAISE EXCEPTION 'ITEM_IN_ACTIVE_RECIPE: this item is used by a recipe in force or waiting for approval; its % cannot change',
      CASE WHEN OLD.base_uom_id IS DISTINCT FROM NEW.base_uom_id THEN 'base unit' ELSE 'active status' END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_master_recipe_in_force BEFORE UPDATE ON item_master
FOR EACH ROW WHEN ((OLD.active AND NOT NEW.active) OR OLD.base_uom_id IS DISTINCT FROM NEW.base_uom_id)
EXECUTE FUNCTION inventory_block_item_change_in_active_recipe();

-- actor_role is stamped (trigger below) and gets its value-list CHECK in
-- section 7.
CREATE TABLE menu_recipe_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  version_id uuid NOT NULL REFERENCES menu_recipe_version(id) ON DELETE RESTRICT,
  recipe_id uuid NOT NULL REFERENCES menu_recipe(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('PROPOSE', 'ACTIVATE', 'APPROVE', 'REJECT', 'WITHDRAW')),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX menu_recipe_audit_recipe_idx ON menu_recipe_audit (recipe_id, occurred_at);
-- Re-check 3b N-1: one audit row per action of a version.
CREATE UNIQUE INDEX menu_recipe_audit_one_per_action ON menu_recipe_audit (version_id, action);
-- Re-check MINOR-2: the actor is the version's proposer (PROPOSE, ACTIVATE,
-- WITHDRAW) or decider (APPROVE, REJECT), the action fits the version, and
-- actor_role is stamped from the actor's user row (whatever the caller sent).
CREATE FUNCTION inventory_stamp_recipe_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; fits boolean; expected uuid;
BEGIN
  SELECT recipe_id, branch_id, status, needs_approval, proposed_by, decided_by INTO v FROM menu_recipe_version WHERE id = NEW.version_id;
  fits := CASE NEW.action
    WHEN 'PROPOSE' THEN v.needs_approval
    WHEN 'ACTIVATE' THEN NOT v.needs_approval
    WHEN 'APPROVE' THEN v.needs_approval AND v.status IN ('ACTIVE', 'REPLACED')
    WHEN 'REJECT' THEN v.status = 'REJECTED'
    WHEN 'WITHDRAW' THEN v.status = 'WITHDRAWN' END;
  IF v.recipe_id IS DISTINCT FROM NEW.recipe_id OR v.branch_id IS DISTINCT FROM NEW.branch_id OR NOT COALESCE(fits, false) THEN
    RAISE EXCEPTION 'AUDIT_ACTION_MISMATCH: % does not fit recipe version %', NEW.action, NEW.version_id;
  END IF;
  expected := CASE WHEN NEW.action IN ('APPROVE', 'REJECT') THEN v.decided_by ELSE v.proposed_by END;
  IF NEW.actor_id IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: % of a recipe version is recorded for its %', NEW.action,
      CASE WHEN NEW.action IN ('APPROVE', 'REJECT') THEN 'decider' ELSE 'proposer' END;
  END IF;
  -- Re-check 3b N-2: a session named is the actor's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: the session is not the actor''s';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_audit_stamp BEFORE INSERT ON menu_recipe_audit
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_recipe_audit();
CREATE TRIGGER menu_recipe_audit_immutable BEFORE UPDATE OR DELETE ON menu_recipe_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_audit_no_truncate BEFORE TRUNCATE ON menu_recipe_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Department stock locations (R-83, PKQ-18): each POS department may be
-- linked to one KITCHEN location of its branch; a location serves at most
-- one department. POS owns the column (MODULE-BOUNDARIES); Inventory keeps
-- the location from being switched off while an active department uses it.
-- Each department location is served by its own Kitchen login whose main
-- kitchen is that location (PKQ-73, owner 2026-12-13: "Har department ka
-- apna login"): no new Kitchen-user link.
ALTER TABLE pos_department ADD COLUMN stock_location_id uuid;
ALTER TABLE pos_department ADD CONSTRAINT pos_department_stock_location
  FOREIGN KEY (stock_location_id, branch_id) REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX pos_department_stock_location_unique ON pos_department (stock_location_id) WHERE stock_location_id IS NOT NULL;

-- Linking: a KITCHEN location, active. Review m-6: an existing link is not
-- changed or cleared while a business day of the branch is OPEN (all of a
-- day's sales deduct at one place); a first link may be set any time.
CREATE FUNCTION pos_check_department_stock_location() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.stock_location_id IS NOT NULL AND NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id
     AND EXISTS (SELECT 1 FROM pos_business_day WHERE branch_id = NEW.branch_id AND status = 'OPEN' FOR SHARE) THEN
    RAISE EXCEPTION 'DEPARTMENT_LOCATION_DAY_OPEN: a department''s stock location is changed only while no business day is open';
  END IF;
  -- Build review MINOR-1: the type is checked on every new or changed link,
  -- the department active or not; an active department also needs the
  -- location active (a new link, or switching the department back on).
  IF NEW.stock_location_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id OR (NEW.active AND NOT OLD.active)) THEN
    SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.stock_location_id FOR SHARE;
    IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
      RAISE EXCEPTION 'DEPARTMENT_LOCATION_NOT_KITCHEN: a department is linked to a KITCHEN location';
    END IF;
    IF NEW.active AND NOT loc.active THEN
      RAISE EXCEPTION 'DEPARTMENT_LOCATION_INACTIVE: a department is linked to an active location';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_department_stock_location_check BEFORE INSERT OR UPDATE OF stock_location_id, active ON pos_department
FOR EACH ROW EXECUTE FUNCTION pos_check_department_stock_location();

CREATE FUNCTION inventory_block_deactivation_with_departments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pos_department WHERE stock_location_id = NEW.id AND active) THEN
    RAISE EXCEPTION 'LOCATION_LINKED_TO_DEPARTMENT: a location linked to an active POS department cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_location_departments BEFORE UPDATE ON stock_location
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION inventory_block_deactivation_with_departments();

-- 5. Ledger: PRODUCTION_OUTPUT (+, the batch entry, R-111) and
-- PRODUCTION_REVERSAL (−, its linked correction). Neither carries a reason
-- on the movement (the batch row holds note and reason). The reversal is an
-- ordinary outgoing movement: it may not take a balance below zero
-- (inventory_validate_stock_movement unchanged; ADR-0018 D-01 "everywhere else").
-- The type list is widened relative to its current definition; the shape
-- CHECK is re-written only after checking it is exactly the text this
-- migration expects (any other text refuses the migration).
SELECT pg_temp.rcp1_widen('stock_movement', 'stock_movement_movement_type_check', 'movement_type',
  ARRAY['PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL']);
DO $$
BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conname = 'stock_movement_check' AND c.connamespace = current_schema()::regnamespace)
     IS DISTINCT FROM 'CHECK ((((movement_type = ''OPENING''::text) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ''ADJUSTMENT''::text) AND (reason IS NOT NULL)) OR ((movement_type = ANY (ARRAY[''RECEIPT''::text, ''TRANSFER_IN''::text, ''TRANSFER_RETURN''::text])) AND (quantity_delta > (0)::numeric) AND (reason IS NULL)) OR ((movement_type = ANY (ARRAY[''TRANSFER_OUT''::text, ''TRANSFER_EXCESS_OUT''::text])) AND (quantity_delta < (0)::numeric) AND (reason IS NULL))))' THEN
    RAISE EXCEPTION 'stock_movement_check is not the expected definition; another migration changed it: merge the shapes by hand';
  END IF;
END $$;
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL') AND quantity_delta < 0 AND reason IS NULL));

-- 6. Upper Kitchen batch entry (PRD-0, R-111). Insert-only. A BATCH raises
-- a WIP item at a KITCHEN location by its PRODUCTION_OUTPUT movement; a
-- REVERSAL (with a reason) takes exactly that back by a PRODUCTION_REVERSAL.
-- No raw material is deducted (until the Production module).
CREATE SEQUENCE production_batch_no_seq;
CREATE TABLE production_batch (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_number text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('BATCH', 'REVERSAL')),
  location_id uuid NOT NULL,
  item_id uuid NOT NULL REFERENCES item_master(id) ON DELETE RESTRICT,
  pack_variant_id uuid REFERENCES pack_variant(id) ON DELETE RESTRICT,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
  conversion_factor numeric(18,6) NOT NULL CHECK (conversion_factor > 0),
  quantity_base numeric(18,6) NOT NULL CHECK (quantity_base > 0),
  -- The item's base unit at recording (stamped; a reversal copies its batch's).
  base_uom_id uuid NOT NULL REFERENCES uom_master(id) ON DELETE RESTRICT,
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  reversal_of uuid UNIQUE REFERENCES production_batch(id) ON DELETE RESTRICT,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason))),
  stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  recorded_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  -- Stamped from app_user (review M-1).
  recorded_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  business_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT production_batch_recorded_role_not_station CHECK (recorded_role <> 'STATION'),
  CONSTRAINT production_batch_plain_text CHECK (
    concat_ws(' ', note, reason) !~ '[\x01-\x1f\x7f-\x9f؜  ‪-‮⁦-⁩]'),
  CONSTRAINT production_batch_location FOREIGN KEY (location_id, branch_id) REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT production_batch_request_unique UNIQUE (branch_id, recorded_by, request_key),
  CONSTRAINT production_batch_kind CHECK ((kind = 'REVERSAL') = (reversal_of IS NOT NULL) AND (kind = 'REVERSAL') = (reason IS NOT NULL)
                                         AND (kind = 'BATCH' OR note IS NULL))
);
CREATE INDEX production_batch_list_idx ON production_batch (branch_id, business_date DESC, created_at DESC, id DESC);
CREATE INDEX production_batch_location_idx ON production_batch (location_id, business_date DESC, created_at DESC);
CREATE INDEX production_batch_item_idx ON production_batch (item_id);

CREATE FUNCTION inventory_validate_production_batch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE main_kitchen uuid; loc record; it record; pv record; orig record; mv record; seq text; want_type text; want_delta numeric;
BEGIN
  IF NEW.batch_number IS NOT NULL THEN
    RAISE EXCEPTION 'The batch number is system generated';
  END IF;
  -- Review M-1: the recorder's role from his user row (active, this branch, not a STATION).
  NEW.recorded_role := inventory_actor_role(NEW.recorded_by, NEW.branch_id);
  -- Re-check 3b N-2: a session named is the recorder's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.recorded_by) THEN
    RAISE EXCEPTION 'ACTOR_INVALID: the session is not the recorder''s';
  END IF;
  SELECT kitchen_location_id INTO main_kitchen FROM app_user WHERE id = NEW.recorded_by;
  seq := nextval('production_batch_no_seq')::text;
  NEW.batch_number := 'PB-' || lpad(seq, greatest(6, length(seq)), '0');
  NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  NEW.created_at := clock_timestamp();
  -- FOR SHARE in the service's order (location, item, pack): none can be
  -- switched off before this batch commits.
  SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
    RAISE EXCEPTION 'BATCH_LOCATION_NOT_KITCHEN: batches are recorded at a KITCHEN location';
  END IF;
  -- Review m-1: a Kitchen login records and reverses batches only at its own (main) kitchen.
  IF NEW.recorded_role = 'KITCHEN' AND NEW.location_id IS DISTINCT FROM main_kitchen THEN
    RAISE EXCEPTION 'BATCH_NOT_YOUR_KITCHEN: a Kitchen login records batches only at its own kitchen';
  END IF;
  SELECT branch_id, active, primary_item_type, needs_kitchen_approval, base_uom_id INTO it
    FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A batch names an item of the same branch';
  END IF;
  IF NEW.kind = 'BATCH' THEN
    IF NOT loc.active THEN
      RAISE EXCEPTION 'LOCATION_INACTIVE: batches are recorded at an active location';
    END IF;
    IF NOT it.active THEN
      RAISE EXCEPTION 'ITEM_INACTIVE: batches are recorded for an active item';
    END IF;
    IF it.primary_item_type <> 'WIP_SEMI_FINISHED' THEN
      RAISE EXCEPTION 'BATCH_ITEM_NOT_WIP: only WIP / semi-finished items are recorded as batches';
    END IF;
    -- Q-046 (ADR-0019) for the batch entry, from the user row (review M-1; PKQ-72 keeps it as the backstop).
    IF it.needs_kitchen_approval AND NEW.recorded_role NOT IN ('OWNER', 'MANAGER') THEN
      RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: only an Owner or Manager records a batch of an item that needs kitchen approval';
    END IF;
    NEW.base_uom_id := it.base_uom_id;
    IF NEW.pack_variant_id IS NULL THEN
      NEW.conversion_factor := 1;
    ELSE
      SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
      IF pv.item_id IS DISTINCT FROM NEW.item_id THEN
        RAISE EXCEPTION 'BATCH_PACK_NOT_OF_ITEM: the pack is not a pack of this item';
      END IF;
      IF NOT pv.active THEN
        RAISE EXCEPTION 'BATCH_PACK_INACTIVE: an inactive pack cannot be used';
      END IF;
      NEW.conversion_factor := pv.conversion_factor;
    END IF;
    NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
  ELSE
    -- Review m-2: a reversal takes back exactly what its batch stored (factor,
    -- base quantity, base unit), whatever the pack looks like now; it is never
    -- refused because the item, pack or kitchen was switched off since.
    SELECT * INTO orig FROM production_batch WHERE id = NEW.reversal_of;
    IF orig.kind IS DISTINCT FROM 'BATCH' OR orig.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A reversal takes back a batch of the same branch';
    END IF;
    IF orig.location_id <> NEW.location_id OR orig.item_id <> NEW.item_id
       OR orig.pack_variant_id IS DISTINCT FROM NEW.pack_variant_id OR orig.quantity <> NEW.quantity THEN
      RAISE EXCEPTION 'A reversal takes back exactly its batch (location, item, pack, quantity)';
    END IF;
    IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND orig.business_date <> NEW.business_date THEN
      RAISE EXCEPTION 'BATCH_REVERSAL_DAY_PASSED: only an Owner or Manager reverses a batch of an earlier day';
    END IF;
    -- Re-check MINOR-6 (DEFAULT): a batch an Owner or Manager recorded, or a
    -- batch of an item that needs kitchen approval, only they reverse.
    IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND (orig.recorded_role IN ('OWNER', 'MANAGER') OR it.needs_kitchen_approval) THEN
      RAISE EXCEPTION 'BATCH_REVERSAL_OWNER_MANAGER_ONLY: only an Owner or Manager reverses this batch';
    END IF;
    NEW.conversion_factor := orig.conversion_factor;
    NEW.quantity_base := orig.quantity_base;
    NEW.base_uom_id := orig.base_uom_id;
  END IF;
  SELECT movement_type, item_id, location_id, quantity_delta INTO mv FROM stock_movement WHERE id = NEW.stock_movement_id;
  want_type := 'PRODUCTION_OUTPUT';
  want_delta := NEW.quantity_base;
  IF NEW.kind = 'REVERSAL' THEN
    want_type := 'PRODUCTION_REVERSAL';
    want_delta := -NEW.quantity_base;
  END IF;
  IF mv.movement_type IS DISTINCT FROM want_type OR mv.item_id <> NEW.item_id OR mv.location_id <> NEW.location_id
     OR mv.quantity_delta <> want_delta THEN
    RAISE EXCEPTION 'A batch row names its own production movement (type, item, location, quantity)';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER production_batch_validate BEFORE INSERT ON production_batch
FOR EACH ROW EXECUTE FUNCTION inventory_validate_production_batch();
CREATE TRIGGER production_batch_no_update BEFORE UPDATE OR DELETE ON production_batch
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_batch_no_truncate BEFORE TRUNCATE ON production_batch
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- At COMMIT every production movement belongs to its batch row.
CREATE FUNCTION inventory_check_production_movement_linked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM production_batch WHERE stock_movement_id = NEW.id) THEN
    RAISE EXCEPTION 'PRODUCTION movement % is not linked to a batch', NEW.id;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_movement_production_linked AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'))
EXECUTE FUNCTION inventory_check_production_movement_linked();

-- actor_role is stamped (trigger below) and gets its value-list CHECK in
-- section 7.
CREATE TABLE production_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_id uuid NOT NULL REFERENCES production_batch(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('RECORD', 'REVERSE')),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Re-check 3b N-1: one audit row per batch row (RECORD for a BATCH, REVERSE for
-- a REVERSAL); also the batch_id lookup index.
CREATE UNIQUE INDEX production_audit_one_per_batch ON production_audit (batch_id);
-- Re-check MINOR-2: the actor is the batch's recorder, the action fits the
-- batch's kind, and actor_role is stamped from the actor's user row.
CREATE FUNCTION inventory_stamp_production_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record; expected text;
BEGIN
  SELECT branch_id, kind, recorded_by INTO b FROM production_batch WHERE id = NEW.batch_id;
  expected := CASE b.kind WHEN 'BATCH' THEN 'RECORD' WHEN 'REVERSAL' THEN 'REVERSE' END;
  IF b.branch_id IS DISTINCT FROM NEW.branch_id OR NEW.action IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'AUDIT_ACTION_MISMATCH: % does not fit batch %', NEW.action, NEW.batch_id;
  END IF;
  IF NEW.actor_id IS DISTINCT FROM b.recorded_by THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: a production audit row is recorded for the batch''s recorder';
  END IF;
  -- Re-check 3b N-2: a session named is the actor's own.
  IF NEW.session_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_session WHERE id = NEW.session_id AND user_id = NEW.actor_id) THEN
    RAISE EXCEPTION 'AUDIT_ACTOR_MISMATCH: the session is not the actor''s';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  RETURN NEW;
END $$;
CREATE TRIGGER production_audit_stamp BEFORE INSERT ON production_audit
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_production_audit();
CREATE TRIGGER production_audit_immutable BEFORE UPDATE OR DELETE ON production_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_audit_no_truncate BEFORE TRUNCATE ON production_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 7. The two audits' actor_role lists (review M-3): the roles app_user
-- allows now, without STATION, as plain value lists named
-- *_actor_role_check, so a later migration that adds a role to every
-- actor_role list containing CASHIER (PUR-1's PURCHASER) widens these too;
-- if such a migration ran first, its role is already in app_user's list here.
DO $$
DECLARE roles text[]; t text;
BEGIN
  roles := array_remove(pg_temp.rcp1_list_values('app_user', 'app_user_role_check', 'role'), 'STATION');
  IF NOT roles @> ARRAY['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER'] THEN
    RAISE EXCEPTION 'app_user_role_check lacks a known role: %', roles;
  END IF;
  FOREACH t IN ARRAY ARRAY['menu_recipe_audit', 'production_audit'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (actor_role IN (%s))', t, t || '_actor_role_check',
      (SELECT string_agg(quote_literal(r), ', ') FROM unnest(roles) AS r));
  END LOOP;
END $$;

-- 8. Notifications: entity type RECIPE_CHANGE (recipe.change_approval_needed
-- and its resolve), widened relative to the current lists. No lock-screen
-- token (notification_action_token unchanged).
SELECT pg_temp.rcp1_widen('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_widen('notification', 'notification_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_widen('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);

-- 9. Permissions (contract 4). Manager starts with every new grantable code
-- (ADR-0015); Kitchen with production.batch.view only (review m-1: the
-- Owner gives "Record batches" to the Upper Kitchen login per person).
-- recipe.approve is Owner-only and never stored. ON CONFLICT: an Owner's
-- earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'recipe.view'), ('MANAGER', 'recipe.manage'),
  ('MANAGER', 'production.batch.view'), ('MANAGER', 'production.batch.record'),
  ('KITCHEN', 'production.batch.view')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any RCP-1 / PRD-0 record exists: a
-- recipe, version, line or audit row, a batch or production movement, a
-- department linked to a location, a recipe notification, or a per-user
-- override of a new code. Otherwise removes every object and its values:
-- each widened list loses only this migration's values (whatever else it
-- holds stays); the stock-movement shape CHECK gets its earlier text back.
LOCK TABLE menu_recipe, menu_recipe_version, production_batch, stock_movement, pos_department,
  outbox_event, notification, notification_action, user_permission_override IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe) OR EXISTS (SELECT 1 FROM menu_recipe_version) OR EXISTS (SELECT 1 FROM menu_recipe_audit) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: recipes exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM production_batch) OR EXISTS (SELECT 1 FROM production_audit)
     OR EXISTS (SELECT 1 FROM stock_movement WHERE movement_type IN ('PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL')) THEN
    RAISE EXCEPTION 'Rollback of PRD-0 refused: batches exist and are never deleted';
  END IF;
  IF EXISTS (SELECT 1 FROM pos_department WHERE stock_location_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: departments are linked to stock locations';
  END IF;
  IF EXISTS (SELECT 1 FROM outbox_event WHERE entity_type = 'RECIPE_CHANGE')
     OR EXISTS (SELECT 1 FROM notification WHERE entity_type = 'RECIPE_CHANGE')
     OR EXISTS (SELECT 1 FROM notification_action WHERE entity_type = 'RECIPE_CHANGE') THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: recipe notifications exist';
  END IF;
  IF EXISTS (SELECT 1 FROM user_permission_override WHERE permission_code IN ('recipe.view', 'recipe.manage', 'recipe.approve',
       'production.batch.view', 'production.batch.record')) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: per-user overrides of the new permissions exist; an Owner must remove them first';
  END IF;
END $$;

DELETE FROM role_permission WHERE permission_code IN ('recipe.view', 'recipe.manage', 'recipe.approve',
  'production.batch.view', 'production.batch.record');

-- Reads the values of a plain value-list CHECK of one table (re-check
-- MINOR-1): found by table and name; values un-doubled ('O''X' is O'X, ''
-- is the empty value); refused unless the definition is exactly
-- CHECK ((col = ANY (ARRAY[...]))) re-rendered from those values for p_col
-- (for one value PostgreSQL's own CHECK ((col = 'v'::text))).
CREATE OR REPLACE FUNCTION pg_temp.rcp1_list_values(p_table text, p_con text, p_col text) RETURNS text[] LANGUAGE plpgsql AS $$
DECLARE def text; vals text[]; rendered text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
  WHERE c.conrelid = p_table::regclass AND c.conname = p_con AND c.contype = 'c';
  IF def IS NULL THEN
    RAISE EXCEPTION 'Constraint % on % not found', p_con, p_table;
  END IF;
  SELECT array_agg(replace(m.v[1], '''''', '''') ORDER BY m.n) INTO vals
    FROM regexp_matches(def, '''((?:[^'']|'''')*)''::text', 'g') WITH ORDINALITY AS m(v, n);
  rendered := format('CHECK ((%I = ANY (ARRAY[%s])))', p_col,
    (SELECT string_agg(quote_literal(u.v) || '::text', ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
  IF cardinality(vals) = 1 THEN
    -- PostgreSQL shows a one-value IN list as CHECK ((col = 'v'::text)).
    rendered := format('CHECK ((%I = %L::text))', p_col, vals[1]);
  END IF;
  IF vals IS NULL OR def IS DISTINCT FROM rendered THEN
    RAISE EXCEPTION 'Constraint % on % is not a plain value list of %: %', p_con, p_table, p_col, def;
  END IF;
  RETURN vals;
END $$;
-- Removes values from a plain value-list CHECK, keeping the rest (never all);
-- every value to remove must be in the list now.
CREATE OR REPLACE FUNCTION pg_temp.rcp1_narrow(p_table text, p_con text, p_col text, p_remove text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE cur text[]; vals text[]; v text;
BEGIN
  IF p_remove IS NULL OR cardinality(p_remove) = 0 THEN
    RAISE EXCEPTION 'Values to remove from % must be given', p_con;
  END IF;
  cur := pg_temp.rcp1_list_values(p_table, p_con, p_col);
  FOREACH v IN ARRAY p_remove LOOP
    IF v IS NULL OR NOT (v = ANY (cur)) THEN
      RAISE EXCEPTION 'Constraint % on % does not allow %', p_con, p_table, v;
    END IF;
  END LOOP;
  SELECT array_agg(u.v ORDER BY u.n) INTO vals
    FROM unnest(cur) WITH ORDINALITY AS u(v, n) WHERE u.v <> ALL (p_remove);
  IF vals IS NULL THEN
    RAISE EXCEPTION 'Removing % would leave % on % empty', p_remove, p_con, p_table;
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I CHECK (%I IN (%s))', p_table::regclass, p_con, p_con, p_col,
    (SELECT string_agg(quote_literal(u.v), ', ' ORDER BY u.n) FROM unnest(vals) WITH ORDINALITY AS u(v, n)));
END $$;
SELECT pg_temp.rcp1_narrow('notification_action', 'notification_action_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_narrow('notification', 'notification_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);
SELECT pg_temp.rcp1_narrow('outbox_event', 'outbox_event_entity_type_check', 'entity_type', ARRAY['RECIPE_CHANGE']);

DROP TABLE production_audit;
DROP FUNCTION inventory_stamp_production_audit();
DROP TRIGGER stock_movement_production_linked ON stock_movement;
DROP FUNCTION inventory_check_production_movement_linked();
DROP TABLE production_batch;
DROP FUNCTION inventory_validate_production_batch();
DROP SEQUENCE production_batch_no_seq;

ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT') AND quantity_delta < 0 AND reason IS NULL));
SELECT pg_temp.rcp1_narrow('stock_movement', 'stock_movement_movement_type_check', 'movement_type',
  ARRAY['PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL']);

DROP TRIGGER stock_location_departments ON stock_location;
DROP FUNCTION inventory_block_deactivation_with_departments();
DROP TRIGGER pos_department_stock_location_check ON pos_department;
DROP FUNCTION pos_check_department_stock_location();
DROP INDEX pos_department_stock_location_unique;
ALTER TABLE pos_department DROP CONSTRAINT pos_department_stock_location;
ALTER TABLE pos_department DROP COLUMN stock_location_id;

DROP TRIGGER item_master_recipe_in_force ON item_master;
DROP FUNCTION inventory_block_item_change_in_active_recipe();
DROP TABLE menu_recipe_audit;
DROP FUNCTION inventory_stamp_recipe_audit();
DROP TABLE menu_recipe_line;
DROP FUNCTION inventory_validate_recipe_line();
DROP TABLE menu_recipe_version;
DROP FUNCTION inventory_check_recipe_version_state();
DROP FUNCTION inventory_guard_recipe_version_update();
DROP FUNCTION inventory_validate_recipe_version_insert();
DROP FUNCTION inventory_recipe_last_in_force(uuid, uuid);
DROP FUNCTION inventory_recipe_direct_allowed(uuid, text);
DROP TABLE menu_recipe;
DROP FUNCTION inventory_actor_role(uuid, text);
DROP VIEW pos_menu_recipe_target;
```

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- RCP-1 / PRD-0 (migration 202612160030_inventory_recipes_production,
-- docs/engineering/rcp-1-prd-0-contract.md 2.3). Stamped by triggers (no
-- grant): version_no, proposed_role, proposed_at, created_tx, decided_role,
-- decided_at, effective_from, effective_to, conversion_factor, quantity_base
-- and base_uom_id (lines and batches), batch_number, recorded_role,
-- business_date, created_at. No DELETE or TRUNCATE.
GRANT SELECT ON pos_menu_recipe_target, menu_recipe, menu_recipe_version, menu_recipe_line, production_batch TO :"runtime_role";
GRANT INSERT (id, branch_id, target_kind, menu_item_size_id, menu_addon_id) ON menu_recipe TO :"runtime_role";
GRANT INSERT (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, needs_approval,
  request_key, request_hash),
  UPDATE (status, decided_by, decision_note) ON menu_recipe_version TO :"runtime_role";
GRANT INSERT (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity) ON menu_recipe_line TO :"runtime_role";
GRANT INSERT (id, branch_id, version_id, recipe_id, action, actor_id, session_id, before_data, after_data)
  ON menu_recipe_audit TO :"runtime_role";
-- POS setup: the department's stock location (R-83).
GRANT UPDATE (stock_location_id) ON pos_department TO :"runtime_role";
-- PRD-0: batches and their audit; the movement itself goes through the stock_movement grant.
GRANT INSERT (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason, stock_movement_id,
  request_key, request_hash, recorded_by, session_id) ON production_batch TO :"runtime_role";
GRANT INSERT (id, branch_id, batch_id, action, actor_id, session_id, after_data) ON production_audit TO :"runtime_role";
GRANT USAGE ON SEQUENCE production_batch_no_seq TO :"runtime_role";
```

Notes: the runtime role needs `UPDATE` on at least one column of a table to read its rows `FOR SHARE`; it has it on `item_master`, `pack_variant`, `stock_location`, `app_user` and `pos_business_day` already, so the triggers' `FOR SHARE` reads work as the runtime role. It has **no** `UPDATE` on `menu_recipe`; the recipe is therefore serialised by an advisory lock (2.4). The service may read a version `FOR UPDATE` (it has `UPDATE (status, …)` on `menu_recipe_version`). `production_batch` has no `UPDATE` grant, so a reversal is serialised by the pair lock and the unique `reversal_of` (2.4). **No grant** on the stamped columns (`proposed_role`, `decided_role`, `recorded_role`, the two audits' `actor_role` (re-check MINOR-2), `base_uom_id`, factors and base quantities): a caller that names one is refused (`permission denied`, tested, 2.6), and the trigger sets it from the user row (M-1).

### 2.4 Lock order and write order (one order everywhere; no deadlock)

**Recipes:** retry identity (advisory `recipe-save:<branch>:<user>:<key>`) → recipe (advisory `menu_recipe:<recipe id>`, the same key the version triggers take) → the acting user's row (`app_user` `FOR SHARE`, inside the version triggers, review M-1) → stock items `FOR SHARE` in id order → packs `FOR SHARE` in id order. **Batches:** retry identity (advisory `production-batch:<branch>:<user>:<key>`) → the acting user's row `FOR SHARE` (service and trigger, M-1) → location `FOR SHARE` → item `FOR SHARE` → pack `FOR SHARE` → pair (advisory `item:location`, ADR-0018's key) — the same order as opening stock, adjustments and transfers after the user row. **Department link:** department row `FOR UPDATE` → menu version → the OPEN business day `FOR SHARE` (m-6) → location `FOR SHARE`. A user's role change or deactivation (`UPDATE app_user`) waits for, or is waited on by, every save that read his row (tested, C11).

| Action | Transaction steps (in this order) |
|---|---|
| **Save a recipe** (8.3 PUT) | (1) `pg_advisory_xact_lock(hashtextextended('recipe-save:'‖branch‖':'‖user‖':'‖key, 0))`; read `menu_recipe_version` by (branch, user, key): same hash → replay (the version **as it is now**, `200` + `Idempotent-Replay: true`), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) read the target from `pos_menu_recipe_target` (branch; not found or a deal size → `404 RECIPE_TARGET_NOT_FOUND`); (3) `INSERT INTO menu_recipe … ON CONFLICT (target_id) DO NOTHING`, read its id; (4) `pg_advisory_xact_lock(hashtextextended('menu_recipe:'‖recipe id, 0))`; (5) read the caller's `app_user` row `FOR SHARE` (role, active, branch — the role used below is this one, never the session's label); read the ACTIVE and PENDING versions and the version in force last; a PENDING exists → `409 RECIPE_CHANGE_PENDING` (with it); body `base_version_id` ≠ the version in force last → `409 RECIPE_CHANGED` (with the current state); lines equal to the base's (same items, packs, quantities, in any order) → `409 RECIPE_UNCHANGED`; base not null and no `change_note` → `400 CHANGE_NOTE_REQUIRED`; (6) read the stock items `FOR SHARE` (id order) and their packs `FOR SHARE`: other branch → `404 ITEM_NOT_FOUND` (line index); inactive → `409 RECIPE_ITEM_INACTIVE`; pack not of the item or inactive → `409 RECIPE_PACK_INVALID`; (7) decide (5.3): **direct** → if an ACTIVE exists `UPDATE … SET status = 'REPLACED'`, then `INSERT` the version ACTIVE; **needs approval** → `INSERT` the version PENDING (never naming `proposed_role`: stamped); (8) one multi-row `INSERT` of the lines (`unnest`); (9) `menu_recipe_audit` ACTIVATE or PROPOSE (lines, base, note; cost not stored; `actor_id` = the proposer, `actor_role` stamped by the trigger, MINOR-2); (10) PENDING only: outbox `recipe.change_approval_needed` (entity `RECIPE_CHANGE` = the version id, `entity_seq` drawn here, under the recipe lock); COMMIT. The triggers repeat every rule (2.2) |
| **Decide** (8.4 decision) | (1) read the version (branch; `404 RECIPE_VERSION_NOT_FOUND`); (2) advisory `menu_recipe:<recipe>`; (3) the caller's `app_user` row `FOR SHARE`: not an active Owner of the branch → `403 RECIPE_DECIDER_NOT_OWNER` (backstop of the `recipe.approve` check, M-1); (4) `SELECT … FROM menu_recipe_version WHERE id = $1 FOR UPDATE`; not PENDING → `409 ALREADY_DECIDED` (with status, by, at; P1a "already handled"); (5) APPROVE: the version in force last ≠ its base → `409 RECIPE_CHANGED` (cannot happen while the change blocks direct saves; backstop); read its stock items `FOR SHARE` (id order) and check they are active (backstop: the item trigger blocks switching them off) → `409 RECIPE_ITEM_INACTIVE`; `UPDATE` the ACTIVE → REPLACED (if any); `UPDATE` the version → ACTIVE (`decided_by`, `decision_note`; `decided_role` stamped); REJECT: `UPDATE` → REJECTED; (6) audit APPROVE / REJECT (`actor_id` = `decided_by` = the session user, `actor_role` stamped); (7) outbox `recipe.change_approval_resolved` (APPROVED / REJECTED, `by_name`); COMMIT; after the response the P1a action record (8.4). A deferred `RECIPE_NO_SUCCESSOR` (an ACTIVE replaced without a successor, a programming error) maps to `409 RECIPE_CHANGED` (review n-1) |
| **Withdraw** | (1) – (4) as Decide without the Owner check; the caller is not the proposer → `403 NOT_YOUR_CHANGE`; `UPDATE` → WITHDRAWN (`decided_by` = proposer; role stamped from his row); audit WITHDRAW (`actor_id` = the proposer); outbox resolve (WITHDRAWN); COMMIT |
| **Record a batch** (8.8) | (1) advisory `production-batch:<branch>:<user>:<key>`; read `production_batch` by (branch, user, key): same hash → replay `201` + `Idempotent-Replay: true`, other → `409 IDEMPOTENCY_CONFLICT`; (2) the caller's `app_user` row `FOR SHARE` (role, main kitchen); (3) location `FOR SHARE` (branch, and for a Kitchen login **his main kitchen** only, else `404 LOCATION_NOT_FOUND`; m-1); not KITCHEN → `409 BATCH_LOCATION_NOT_KITCHEN`; inactive → `409 LOCATION_INACTIVE`; (4) item `FOR SHARE` (branch, else `404 ITEM_NOT_FOUND`); inactive → `409 ITEM_INACTIVE`; not WIP → `409 BATCH_ITEM_NOT_WIP`; (5) pack `FOR SHARE`: not of the item / inactive → `409 BATCH_PACK_INVALID`; (6) Q-046: item needs kitchen approval and the caller's role (from (2)) is not Owner / Manager → `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`; (7) pair lock (`lockStockPair`); (8) `stock_movement` PRODUCTION_OUTPUT (+ base quantity) and `stock_movement_audit` (`appendStockMovementAudit`: marks the pair for STOCK_POSITION); (9) `production_batch` BATCH (role, factor, base quantity, base unit stamped); (10) `production_audit` RECORD (`actor_id` = `recorded_by`, role stamped); COMMIT (the live STOCK_POSITION is written by the existing end-of-transaction hook) |
| **Reverse a batch** | (1) retry identity as above (route `REVERSE:<batch id>`); (2) the caller's row `FOR SHARE`; (3) read the batch (branch, and for a Kitchen login his main kitchen, else `404 BATCH_NOT_FOUND`); a REVERSAL → `409 BATCH_IS_REVERSAL`; already reversed → `409 BATCH_ALREADY_REVERSED` (with the reversal); a caller who is not Owner / Manager and the batch's `business_date` is not today (Asia/Karachi) → `403 BATCH_REVERSAL_DAY_PASSED` (PKQ-76); a caller who is not Owner / Manager and the batch was recorded by an Owner / Manager or its item needs kitchen approval now → `403 BATCH_REVERSAL_OWNER_MANAGER_ONLY` (re-check MINOR-6, DEFAULT); (4) location and item `FOR SHARE` (**no** active, pack or factor check: the reversal copies the batch's factor, base quantity and base unit, m-2); (5) pair lock; balance < base quantity → `409 REVERSAL_WOULD_GO_NEGATIVE` (no figures without `stock.view`, 7.3); (6) PRODUCTION_REVERSAL (− the batch's base quantity) + movement audit; `production_batch` REVERSAL (`reversal_of`, `reason`); `production_audit` REVERSE (`actor_id` = the reverser = the REVERSAL's `recorded_by`); COMMIT. A second reversal racing the first waits on the pair lock and then finds the reversal (`BATCH_ALREADY_REVERSED`) or the unique `reversal_of` refuses it |
| **Link a department** (8.6, POS) | lock the department `FOR UPDATE` (branch; `404`); it has a link and the new value differs (change or clear) and the branch has an OPEN business day → `409 DEPARTMENT_LOCATION_DAY_OPEN` (m-6; a first link is allowed any time); location `FOR SHARE`: other branch / unknown → `404 LOCATION_NOT_FOUND`; not KITCHEN → `409 DEPARTMENT_LOCATION_NOT_KITCHEN`; inactive → `409 LOCATION_INACTIVE`; linked to another department → `409 DEPARTMENT_LOCATION_TAKEN` (with its name); raise the menu version (POS-1 rule for department writes); `UPDATE pos_department SET stock_location_id`; `menu_audit` DEPARTMENT / UPDATE (before / after); live MENU reset (existing). The trigger reads the OPEN day `FOR SHARE`, so a day **close** cannot slip between; a day **start** committing at the same moment as a link change is not serialised (narrow window; the link change is still recorded in `menu_audit` and POS-6 lists link changes of the day in the day-close report, 15 RP-20) |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 800 menu sizes and add-ons; recipes for all of them; ≤ 5 versions each in the first year (≤ 4 000 versions, ≤ 40 000 lines); ≤ 30 waiting changes at a time; ≤ 200 batches a day (≤ 75 000 a year); ≤ 40 department / kitchen locations, one Kitchen login each.

Indexes in the migration: `menu_recipe_target_unique (target_id)` (the list joins the view on it), `menu_recipe_version_one_active` / `_one_pending` (partial, also the lookups of the version in force and the waiting change), `menu_recipe_version_pending_idx (branch_id, proposed_at) WHERE PENDING` (approval queue, oldest first), `menu_recipe_version_history_idx (recipe_id, version_no DESC)` (history page and the `max(version_no)` of the insert trigger), `menu_recipe_line_item_idx (item_id)` (the item switch-off / base-unit check; "which recipes use this item"), `production_batch_list_idx (branch_id, business_date DESC, created_at DESC, id DESC)` and `production_batch_location_idx (location_id, business_date DESC, created_at DESC)` (the batch lists), `production_batch_item_idx`, `pos_department_stock_location_unique`. The cost preview uses the existing `purchase_record_item_idx` / `purchase_record_rate_lookup_idx` (5.5).

### 2.6 What was run on PostgreSQL 16 (2026-12-13; revision 2 re-run in full; revision 3 re-run on main 06be95f)

**Revision 3 (re-check of 3faa6fa).** Base: the **31 repo migrations of main 06be95f** (POS-4 `202612150010` now on main) plus 2.2 as written here; runtime role with `runtime-grants.sql` + 2.3; the same fixture. Every statement as the runtime role unless marked "as owner"; no audit insert names `actor_role` any more.

- **Value-list helpers (MINOR-1), 24 checks, all passing**, on the helpers cut from 2.2 (Up: read + widen; Down: read + narrow): values with a quote (`O'X`, `it's, ok`), the empty value `''`, `-`, spaces and commas read back exactly and in order; the same constraint name on two tables reads each table's own list; a quoted column name; a wrong column, the other table's column, a non-list CHECK, a list `AND` more, an integer list, a `varchar` list (`::character varying` casts), a missing constraint and a missing table → raise; widen keeps every old value byte for byte (old rows still valid, a near value still refused) and leaves the other table's same-named CHECK alone; widen with a value already there → raise; narrow removes only the given values; narrow to nothing → raise; narrow of a value still used → refused by PostgreSQL; a one-value list (PostgreSQL shows it as `CHECK ((col = 'v'::text))`) is read, widened and narrowed to (see 19, MINOR-1).
- **Happy paths H1 … H12 and P1 … P5 pass again**, now with an **H5b** that writes the audit rows of H2 … H5 (PROPOSE by the Manager, APPROVE by the Owner, PROPOSE / WITHDRAW by the Kitchen user, PROPOSE by the Manager, REJECT by the other Owner) without naming a role.
- **151 single-transaction checks, all as intended** (128 refusals, 13 allowed, 10 read-backs): revision 2's 128, minus the two "audit row with a STATION / unknown role" cases (the runtime can no longer name the role), plus **MINOR-2** `actor_role` named by the runtime on either audit → permission denied; a forged STATION (recipe audit) or MANAGER (production audit) role written as owner is overwritten (read back OWNER / KITCHEN); APPROVE or REJECT in the proposer's name, PROPOSE in the Owner's name, a production audit in another user's name than the recorder → `AUDIT_ACTOR_MISMATCH`; ACTIVATE of a version that needed approval, REJECT of a version in force, WITHDRAW of a version not withdrawn, a row naming another recipe or branch than its version's, REVERSE on a batch, RECORD on a reversal → `AUDIT_ACTION_MISMATCH`; the actor switched off since → `ACTOR_INVALID`; a WITHDRAW by the proposer stamped MANAGER (read back); every stored audit row's role equals its actor's user role (read back); **MINOR-6** a Kitchen login reversing a Manager's batch, a Store Keeper reversing an Owner's batch, a Kitchen login reversing the Manager's batch of an approval item, a Kitchen login reversing his own batch after its item was marked "needs kitchen approval" → `BATCH_REVERSAL_OWNER_MANAGER_ONLY`; **allowed:** a Manager reversing a Kitchen batch, an Owner reversing the approval-item batch, a Kitchen login reversing his own batch the same day.
- **12 races** pass again (C11 included: the user row read by the audit triggers adds no new lock order — the same row was already read `FOR SHARE` by the version / batch trigger of the same transaction).
- **Down / Up:** Down leaves a schema identical to the 31-migration schema; 97 `role_permission` rows after Down, 102 with the migration; Up again; the same five Down refusals; Down succeeds on the fixture database.
- **Merge order POS-4 → POS-5 → RCP-1 → PUR-1** with POS-5 **revision 3** (`feat/pos-5` 93afc9b, its 2.2 extracted) and PUR-1 123d75e's 2.2: (a) 31 + POS-5 `202612160010` + this `202612160030` + PUR-1 `202612170010`: Up complete; `outbox_event_entity_type_check` = … `POS_REFUND`, `RECIPE_CHANGE`, `PURCHASE_ORDER`, `PURCHASER_PURCHASE`; the two audit lists = OWNER, MANAGER, STORE_KEEPER, KITCHEN, CASHIER, PURCHASER; Down of PUR-1 then RCP-1 removed exactly their values; Up again. (b) this migration renumbered `202612170020` (after PUR-1): audit lists built with PURCHASER; Down of RCP-1 then PUR-1 clean; Up again. On both stacks with every slice's grants: happy paths, **151 / 151** checks and **12 / 12** races pass.
- **Speed** (same volume as revision 2): an Owner's direct change of 10 lines p50 4.2 / p95 7.0 ms; a Manager's proposal 4.5 / 9.5 ms; an approval 2.2 / 3.4 ms; a batch entry 2.6 / 4.1 ms; the lists 1.5 … 3.0 ms p95 — the audit triggers change nothing measurable.
- **Not re-run in revision 3:** the existing backend integration tests (revision 2's result in 18 stands; revision 3 changes only RCP-1's own new tables and triggers and the migration's temporary helpers).

**Revision 3b (re-check of 1a23e6e), same base and fixture (plus one session each for owner1, manager1, upper1):** value-list helpers **31 / 31** (the 24 above plus: widen with a NULL value, a NULL array or an empty array → raise; narrow with a value not in the list, a NULL value or a NULL array → raise; the list unchanged after the refused calls); happy paths pass; **162 single-transaction checks, all as intended** (136 refusals, 16 allowed, 10 read-backs) — revision 3's 151 plus: a second APPROVE audit row for one version → `menu_recipe_audit_one_per_action`; a second RECORD audit row for one batch → `production_audit_one_per_batch`; a recipe audit or production audit with another user's session → `AUDIT_ACTOR_MISMATCH`, with an unknown session → refused; a batch or a reversal with another user's session → `ACTOR_INVALID`, a batch with an unknown session → refused; **allowed:** each of the three with the actor's own session; **12 / 12** races; Down / Up identical (97 / 102 `role_permission` rows), the five Down refusals; merge order with POS-5 **c411950** (its 2.2 is byte-identical to 93afc9b's) and PUR-1 123d75e in both orders: Up, Down, Up clean, lists as in revision 3, and on both stacks with every slice's grants 162 / 162 and 12 / 12.

**Revision 2 (kept for the record):**


Throwaway databases `rcp1arch_*`, built with `node-pg-migrate up` from all 30 repo migrations at ab573cf plus 2.2 **as written in this file** (extracted and compared byte for byte), the runtime role with `runtime-grants.sql` + 2.3, and a fixture (store, Upper / Lower Kitchen, Pizza and Biryani kitchens, a freezer, another branch's kitchen; Owner × 2, an inactive Owner, Manager, another branch's Manager, Upper and Lower Kitchen logins, a **Pizza Kitchen login whose main kitchen is the Pizza location**, Store Keeper, a Pizza department screen (STATION); cheese (raw, kg, block pack of 2 kg), dough ball (WIP, piece, pack of 10), chicken and marinated chicken (needs kitchen approval), an inactive item, another branch's item; Pizza and Biryani departments; Tikka Pizza Medium / Large, a deal with one part, an add-on). All dropped afterwards. Every statement below ran **as the runtime role** unless marked "as owner"; no statement names a role column (they are stamped).

- **Happy paths.** H1 a Manager's first recipe of Medium takes effect at once (v1, 2 lines). H2 his change waits (v2 PENDING, reason, outbox event `RECIPE_CHANGE` accepted). H3 the Owner approves: v1 REPLACED, v2 ACTIVE, `effective_to` of v1 = `effective_from` of v2, `decided_role` stamped OWNER. H4 a Kitchen user's change waits and he withdraws it (role stamped KITCHEN). H5 a Manager's change rejected by the other Owner. H6 an Owner's direct change with pack lines (0.1 block of 10 → 1 piece; 0.08 block of 2 kg → 0.16 kg). H7 a Manager's later change waits (no setting) and is approved (a version with **no** lines, "uses no stock"). H8 a Kitchen user's **first** version of Large waits and is approved (base NULL); a Manager's add-on recipe at once. H9 the "no recipe" list query. H10 the cost query (no purchases → no price). H11 Pizza and Biryani departments linked to their kitchens (menu version raised, `menu_audit`). H12 the Pizza location is the Pizza Kitchen login's main kitchen. P1 "20 dough ball bane" at Upper Kitchen by its Kitchen login (PB-000001). P2 2 packs × 10 = 20 (PB-000002). P3 20 dough balls transferred Upper Kitchen → Pizza with the existing transfer tables (sent and received). P4 PB-000002 reversed with a reason: Upper Kitchen 40 − 20 − 20 = 0, Pizza 20. P5 a Manager records a batch of marinated chicken (an approval item) at Upper Kitchen.
- **128 single-transaction checks, all as intended** (112 refusals, 10 allowed cases, 6 read-backs). Revision 1's checks, minus the removed setting and extra-kitchen cases, plus: **M-1** a forged `proposed_role` OWNER by a Kitchen user applied directly (as owner) → `RECIPE_APPROVAL_RULE`; a forged label read back as KITCHEN; `proposed_role`, `decided_role`, `recorded_role` named by the runtime → permission denied; proposer inactive, of another branch, a STATION screen, unknown → `ACTOR_INVALID`; approval by a Manager, by a Kitchen user, by an inactive Owner, with a forged `decided_role` OWNER for a Manager (as owner) → `RECIPE_DECIDER_NOT_OWNER` / `ACTOR_INVALID`; rejection by a Manager → `RECIPE_DECIDER_NOT_OWNER`; withdrawal by someone else → `RECIPE_NOT_YOUR_CHANGE`; a withdrawal's role read back MANAGER; a forged `recorded_role` MANAGER on a Kitchen batch of an approval item (as owner) → refused; a batch by a STATION and by an inactive user → `ACTOR_INVALID`. **m-1** a Kitchen login's batch at another kitchen → `BATCH_NOT_YOUR_KITCHEN`; **allowed:** the Pizza login at its own kitchen; a Store Keeper at any kitchen. **M-2** the base unit of an item in a recipe in force changed → `ITEM_IN_ACTIVE_RECIPE … base unit`; **allowed:** an item in no recipe; lines carry their item's base unit (read back). **m-2** a reversal after the pack's factor changed to 12 and the pack was switched off → allowed, takes back the stored 20. **m-3** a change note with U+202E or a newline, a decision note with U+2028, a batch note with U+2067, a reason with U+061C → the plain-text CHECKs; **allowed:** an Urdu note with RLM / ZWNJ. **m-6** a link cleared or moved while a day is OPEN (as owner) → `DEPARTMENT_LOCATION_DAY_OPEN`; **allowed:** a first link while a day is OPEN; a change with no day open. **M-3** the two audit `actor_role` lists equal `app_user_role_check` without STATION; no non-audit role CHECK is named `*_actor_role_check` and the three `*_not_station` CHECKs exist. Unchanged from revision 1 and passing again: heads, lines, the approval rule, base, waiting-change and transition checks, item switch-off, department link, batch and reversal checks (2.6 of revision 1).
- **12 races, two real sessions each** (A holds its transaction 1 s; B waited about 1 000 ms every time, then): C1 two Managers save the first version of one size → B `RECIPE_BASE_STALE`; C2 Owner approves while the proposer withdraws → B `ALREADY_DECIDED`; C2b one Owner rejects while another approves without the service lock → B refused by the guard; C4 the same batch key twice → B unique; C5 two reversals of one batch → B refused; C10 a transfer sends all the stock while its batch is reversed → B below zero; C6a / C6b item switch-off against a recipe line, both orders → B `RECIPE_ITEM_INACTIVE` / `ITEM_IN_ACTIVE_RECIPE`; C7 a location switched off while a department is linked to it → B `DEPARTMENT_LOCATION_INACTIVE`; C9 a Kitchen user and a Manager propose at once → B unique one-pending; **new:** C11 the Owner switches a Manager off while he proposes a change → B waits on the user row, then `ACTOR_INVALID` (M-1); C12 a recipe line saved while its item gets another base unit → B `ITEM_IN_ACTIVE_RECIPE` (M-2).
- **Down / Up** (`node-pg-migrate down 1`): on a database with only the seeds, Down leaves a schema **identical** to the 30-migration schema (`pg_dump -s` diff empty apart from the dump's random restrict token) and 86 `role_permission` rows (91 with the migration); Up applies again. Down **refused** with: a recipe head; a batch; a linked department; a `RECIPE_CHANGE` outbox row; a per-user override of a new code. On the fixture database without RCP-1 / PRD-0 rows Down succeeds.
- **Merge order (review M-3), both orders, with the other slices' migrations as written in their contracts:** (a) 30 + POS-4 `202612150010` (from `feat/pos-5`) + POS-5 rev 2 `202612160010` + this `202612160030` + PUR-1 rev 2 `202612170010`: Up complete; `outbox_event_entity_type_check` holds every slice's types (… `POS_RIDER_WRITEOFF`, `RECIPE_CHANGE`, `PURCHASE_ORDER`, `PURCHASER_PURCHASE`); the two RCP-1 audit lists gained PURCHASER from PUR-1; PUR-1's "at least 20 actor_role lists with CASHIER" check passed; Down of PUR-1 then of RCP-1 removed exactly their values; Up again. (b) the same with this migration renumbered `202612170020` (after PUR-1): its audit lists are built with PURCHASER from the start; Down of RCP-1 then PUR-1 clean; Up again. On database (a) with every slice's grants the **happy paths, all 128 checks and all 12 races passed again**.
- **Existing integration tests with 2.2 and 2.3 in place** — result in 18 (row "re-run").
- **Speed (database part, localhost, Node `pg`, runtime role, one session, 400 runs after 20 warm-up runs; 703 targets, 580 recipes, 1 780 versions, 13 920 lines, 40 waiting changes, 300 stock items, 20 000 purchase records):** recipe list first page of 50: p50 3.2 ms / p95 5.2 ms; with search + "missing": 2.2 / 2.8 ms; header counts: 2.6 / 2.8 ms; recipe detail with both versions' lines and the cost of every line: 2.8 / 3.0 ms; an Owner's direct change of 10 lines: 5.4 / 9.9 ms; a Manager's proposal of 10 lines with its outbox event: 5.5 / 11.4 ms; an approval: 1.8 / 3.6 ms; a batch entry: 3.8 / 5.5 ms; the batch list of today at one kitchen: 1.0 / 2.2 ms. (The user-row read of M-1 adds about 1 – 2 ms to a save; every figure stays far under the 200 ms target.)

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | A recipe belongs to a menu size of an ITEM or to an add-on; a deal has none (its parts use their sizes' recipes) | R-87 | `404 RECIPE_TARGET_NOT_FOUND` for a deal size | `menu_recipe_size` FK with `size_item_kind = 'ITEM'`; `menu_recipe_target` CHECK |
| 3.2 | One recipe per size / add-on; at most one version in force and one waiting | R-87 | 8.3 | `menu_recipe_target_unique`; `_one_active`, `_one_pending` |
| 3.3 | A line names an active stock item of the branch, in its base unit or one of its active packs; quantity > 0; the base quantity and the base unit come from the item and pack and are stored; one line per item | R-87, ADR-0007, review M-2 | `409 RECIPE_ITEM_INACTIVE`, `RECIPE_PACK_INVALID`, `400 DUPLICATE_RECIPE_ITEM`, `VALIDATION_ERROR` | line trigger (stamps factor, base quantity, base unit), CHECKs, unique (version, item) |
| 3.4 | Any item type may be a line, including a WIP item ("1 dough ball"); a department recipe lists raw items only for what the department adds itself | PKQ-25 (R-110) | — (guidance on the editor, 12.2) | — |
| 3.5 | A version's content never changes; a change is a new version with who, when and (after the first version in force) why | INV §9, PKQ-26 | `400 CHANGE_NOTE_REQUIRED` | version guard; `menu_recipe_version_note`; lines insert-only and only in the version's own transaction |
| 3.6 | A change is based on the version in force; a stale editor is refused | DEFAULT | `409 RECIPE_CHANGED` (current state) | `RECIPE_BASE_STALE` in the insert and approve triggers |
| 3.7 | **PKQ-26 (CONFIRMED):** an Owner's version takes effect at once; a Manager's version takes effect at once only if it is the recipe's first version in force; every other version waits for an Owner | PKQ-26 | 5.3 (`outcome` ACTIVE / PENDING) | `RECIPE_APPROVAL_RULE` in the insert trigger, with the role **stamped from the proposer's user row** (M-1) |
| 3.8 | Only an active Owner of the branch approves or rejects, never his own proposal; only the proposer withdraws; a decision is final | PKQ-26, ADR-0005, review M-1 | `403` (no `recipe.approve`), `403 RECIPE_DECIDER_NOT_OWNER`, `403 NOT_YOUR_CHANGE`, `409 ALREADY_DECIDED` | guard reads the decider's row (`RECIPE_DECIDER_NOT_OWNER`, `RECIPE_NOT_YOUR_CHANGE`, `ACTOR_INVALID`); `menu_recipe_version_shape`; PENDING → one of three, once |
| 3.9 | While a change waits, nobody saves another change of that recipe (the Owner decides first, the proposer may withdraw) | DEFAULT | `409 RECIPE_CHANGE_PENDING` | `_one_pending`; `RECIPE_CHANGE_PENDING` in the insert trigger for a direct save |
| 3.10 | A change identical to the version in force is refused | DEFAULT | `409 RECIPE_UNCHANGED` | — |
| 3.11 | The old version ends exactly when the new one starts; POS-6 uses the version ACTIVE at Ready and records its id (sales are attributed by version id), so old sales stay on the old recipe | R-87, PKQ-26, review n-1 | 9 | `effective_to` / `effective_from` stamped with the transaction time; deferred `RECIPE_NO_SUCCESSOR` |
| 3.12 | Cost preview only for callers who may see purchase rates; never stored | DEFAULT | 5.5 (`cost` omitted) | — |
| 3.13 | An item used by a recipe in force or waiting can neither be switched off nor get another base unit | DEFAULT, review M-2 | `409 ITEM_IN_ACTIVE_RECIPE` (item edit; archive when it exists) | `item_master_recipe_in_force` trigger |
| 3.14 | Each department is linked to at most one KITCHEN location of its branch and a location to at most one department; a linked location cannot be switched off while the department is active; an existing link is not changed while a business day is open | R-83, PKQ-18, review m-6 | `409 DEPARTMENT_LOCATION_NOT_KITCHEN`, `DEPARTMENT_LOCATION_TAKEN`, `LOCATION_INACTIVE`, `LOCATION_LINKED_TO_DEPARTMENT`, `DEPARTMENT_LOCATION_DAY_OPEN` | FK, unique index, `pos_department_stock_location_check`, `stock_location_departments` |
| 3.15 | Each department location is served by its own Kitchen login whose main kitchen is that location (ADR-0019 D-02 unchanged) | PKQ-73 | existing Kitchen scope (`NOT_YOUR_KITCHEN`, `404`) | existing `app_user_kitchen_link` / `identity_validate_kitchen_link` |
| 3.16 | A batch raises a WIP item at a KITCHEN location, once per `Idempotency-Key`; a Kitchen login only at its own kitchen; it deducts no raw material | R-111, review m-1 | 7, `409 BATCH_ITEM_NOT_WIP`, `BATCH_LOCATION_NOT_KITCHEN`, `404` outside his kitchen, `IDEMPOTENCY_CONFLICT` | batch trigger (`BATCH_NOT_YOUR_KITCHEN` from the user row); `production_batch_request_unique`; movement CHECKs; "movement linked to its batch" at COMMIT |
| 3.17 | A wrong batch is corrected only by a linked reversal of the whole batch with a reason, taking back exactly what the batch stored; never edited or deleted; a Kitchen user only on the batch's day; a batch an Owner / Manager recorded, or of an approval item, only by an Owner / Manager [DEFAULT] | R-111, INV §9, PKQ-76, review m-2, re-check MINOR-6 | `409 BATCH_ALREADY_REVERSED`, `BATCH_IS_REVERSAL`, `403 BATCH_REVERSAL_DAY_PASSED`, `403 BATCH_REVERSAL_OWNER_MANAGER_ONLY`, `400 REASON_REQUIRED` | batch trigger (copies factor / base / unit), unique `reversal_of`, `production_batch_kind`; insert-only |
| 3.18 | A reversal never takes a balance below zero (only transfers may, ADR-0018) | ADR-0018 D-01 | `409 REVERSAL_WOULD_GO_NEGATIVE` | `inventory_validate_stock_movement` (unchanged) |
| 3.19 | WIP items are not marked "needs approval" (warning on the item form); a batch of a WIP item still marked only by an Owner or Manager (Q-046 extended, backstop) | PKQ-72; ADR-0019 Q-046 | `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY` | batch trigger, from the recorder's user row (M-1) |
| 3.20 | WIP reaches a department only by an ordinary transfer (approval items only against an approved demand, ADR-0019 D-01 / OQ-1) | R-111, PKQ-22 | existing transfer and demand errors | existing transfer triggers |
| 3.21 | Every free text (change and decision notes, batch note, reason) is plain text: the POS text rules in the API; no control, line / paragraph separator or bidi control in the database | review m-3, RP-16 | `400 VALIDATION_ERROR` naming the field | `menu_recipe_version_plain_text`, `production_batch_plain_text` |
| 3.22 | Nothing is deleted; corrections are new linked rows | R-06 | no DELETE route | triggers on every new table |
| 3.23 | An audit row is written in the name of the user who acted (proposer, decider, recorder) and carries his role from his user row | re-check MINOR-2 | — (the service always passes the session user, 13.2 item 23) | `menu_recipe_audit_stamp`, `production_audit_stamp` (`AUDIT_ACTOR_MISMATCH`, `AUDIT_ACTION_MISMATCH`, `ACTOR_INVALID`); no grant on `actor_role` |

---
## 4. Roles and permissions

### 4.1 Codes (new; `identity/domain/permissions.ts`, ADR-0015 matrix)

| Code | Group | Label (matrix) | Requires | Starting roles |
|---|---|---|---|---|
| `recipe.view` | Recipes | See menu recipes, their history and waiting changes | `item.view` | Owner, Manager |
| `recipe.manage` | Recipes | Enter and change menu recipes (after a recipe's first version, a change by anyone but an Owner waits for the Owner) | `recipe.view`, `pack_variant.view` | Owner, Manager |
| `recipe.approve` | Recipes | Approve or reject recipe changes | `recipe.view` | **Owner only** (`owner_only: true`, never stored, never grantable; PKQ-26 "Owner ki manzoori"); the database also requires an active Owner of the branch (M-1) |
| `production.batch.view` | Production | See batch entries (a Kitchen login: its own kitchen) | `location.view`, `item.view` | Owner, Manager, Kitchen |
| `production.batch.record` | Production | Record a batch made in a kitchen and reverse a wrong one | `production.batch.view` | Owner, Manager; **not** the Kitchen role — the Owner grants it per person to the Upper Kitchen login (review m-1) |

`KITCHEN_STARTING_CODES` gains `production.batch.view` only (seeded by 2.2 for the KITCHEN role row); the Owner gives "Record batches" (`production.batch.record`, a per-user Allow) to the Upper Kitchen login — setup step in 6.5. The database also refuses a Kitchen login's batch anywhere but at its own main kitchen (m-1). Manager starts with the four grantable codes (ADR-0015). `STATION` never (kds only, ADR-0023). Unchanged and used here: `purchase.view` (the cost preview, 5.5), `pos.setup` (the department link, with `location.view` to pick the location; a `PATCH /api/pos/departments/:id` whose body carries `stock_location_id` — a link, a change or `null` — answers `403` without `location.view`, build review Nit-2, 21), `location.manage` (creating the department locations), `users.manage` (Owner: one Kitchen login per department location, PKQ-73), `transfer.send` / `transfer.receive` / `requisition.*` / `count.*` (the existing flows on department locations). **`transfer.send` is not added to the Kitchen role** [DEFAULT]: the Owner ticks "Send a transfer" per person for the Upper Kitchen user (setup step, 6.5), so the department logins do not start sending stock out.

If the owner ever wants a Manager to approve recipe changes, or Manager changes to apply at once, a small migration (the guard's Owner check and `inventory_recipe_direct_allowed`) and a catalog change are needed; nothing of that is built (PKQ-26 answered, 17).

### 4.2 Who may do what (one table for QA)

| Action | Owner | Manager | Kitchen user | Store Keeper | Purchaser (PUR-1; acts only where granted) | Cashier / Station |
|---|---|---|---|---|---|---|
| See recipes, history, waiting changes | yes | yes | no (Owner may grant `recipe.view`) | no | only if granted `recipe.view` | no |
| Save a recipe's **first** version | at once | at once | if granted `recipe.manage`: waits for the Owner | if granted: waits | if granted: waits | no |
| Save a **change** | at once | waits for the Owner | if granted: waits | if granted: waits | if granted: waits | no |
| Approve / reject a change | yes (not his own; his own never wait) | no | no | no | no | no |
| Withdraw a waiting change | his own | his own | his own | his own | his own | — |
| See recipe cost | with `purchase.view` (Owner always) | with `purchase.view` (Manager starts with it) | only if granted `purchase.view` | only if granted | only if granted `purchase.view` | no |
| Link a department to a location | yes | yes (`pos.setup` + `location.view`) | no | no | no | no |
| Record a batch | any kitchen | any kitchen | if the Owner granted it: only at his own (main) kitchen | if granted, any kitchen | if granted, any kitchen | no |
| Reverse a batch | any day, any batch | any day, any batch | his own kitchen, the batch's day only (PKQ-76); not a batch an Owner / Manager recorded nor one of an approval item (MINOR-6) | if granted: the batch's day only; not an Owner / Manager batch nor an approval item (MINOR-6) | as the Store Keeper, if granted | no |
| Send WIP to a department (transfer) | yes | yes | if the Owner ticked `transfer.send` for him: from his own kitchen | yes (`transfer.send`) | only if granted `transfer.send` | no |

The Purchaser column applies once PUR-1 is merged: the role gets **no** RCP-1 / PRD-0 code by default; the database treats it like any non-Owner, non-Manager user (a change waits, it never approves, its audit role is stamped and PUR-1 adds PURCHASER to the two audit lists, 2.2 part 7) (re-check N-6).

---

## 5. Recipes (RCP-1)

### 5.1 What a recipe is

- **Target.** A recipe belongs to one menu **size** of an ITEM (every item has at least "Regular", POS-1) or to one **add-on**. A **deal** has no recipe: each deal part line sold is a line of its own size and uses that size's recipe (R-87; POS-2 stores deal parts as lines with their size). An add-on's recipe is what the add-on adds (e.g. "Extra cheese" = 0.05 kg cheese); POS-6 deducts it at the line's department (R-87).
- **Lines.** 0 … 40 lines [technical]. Each: an **active stock item** of the branch (any type: raw, WIP, finished, direct-sale — "Coke 500 ml" sells the stock item "Coke 500 ml bottle"), a quantity in the item's **base unit** or in one of its **active packs**, e.g. "0.18 kg cheese" or "0.1 dough tray (10)". The database stores the pack, the quantity as typed, the pack factor of that moment and the **base quantity** (quantity × factor, 6 decimals; ADR-0007, never guessed). A later change of the pack's factor does not change a saved version [technical]. The item's **base unit** is stored with the line too, and an item used by a version in force or waiting cannot get another base unit (review M-2), so "0.18" always means the unit it was saved in. Each item at most once per version [DEFAULT: keeps POS-6 one movement per item].
- **WIP items (PKQ-25, R-110).** For what the Upper Kitchen prepares, the recipe names the **prepared item** ("1 dough ball", "0.2 kg pizza sauce"), a `WIP_SEMI_FINISHED` stock item; a department's recipe lists raw items only for what the department adds itself (toppings, oil, packing) [DEFAULT from the recommendation]. The editor shows the item type and, for a raw item that is also a known WIP ingredient, nothing more — the rule is guidance, not a check (the system cannot know which raw items the department adds itself).
- **"Uses no stock."** A version with zero lines is allowed and means "this size uses no stock" (a service item, a free glass of water). It counts as **having a recipe** (not on the "no recipe" list); POS-6 deducts nothing for it. The editor asks for a tick "This item uses no stock" before saving zero lines [DEFAULT].

### 5.2 Versions and the version in force

- Every save writes a **new version** (`version_no` 1, 2, 3 … per recipe, stamped by the database, also for waiting, rejected and withdrawn versions, so a rejected v4 keeps its number). Content (lines, base, note, proposer, retry key) never changes.
- **In force:** exactly one ACTIVE version from the first time a version takes effect. `effective_from` is the transaction time of the save (direct) or of the approval; the version it replaces gets `effective_to` = the same time. No future dates [DEFAULT]. A recipe never goes back to "no recipe" (a removal is a "uses no stock" version).
- **POS-6** reads the ACTIVE version at Ready and records its id with the deduction (9), so a later change never touches old sales ("purani sale purani recipe pe rahe").
- **History:** every version with status, lines, who proposed (role), who decided, when, the note and the decision note, newest first; any two versions can be compared (12.2).
- **Stale editor:** the body names `base_version_id` (the version the editor started from, `null` for the first). If the version in force changed meanwhile, `409 RECIPE_CHANGED` with the current state; the editor reloads and shows what changed.

### 5.3 Who may change a recipe, and the Owner's approval (PKQ-26, **CONFIRMED** 2026-12-13)

The rule (database function `inventory_recipe_direct_allowed`, checked again in the insert trigger under the recipe lock, with the role **read from the proposer's `app_user` row**, review M-1):

| Who saves | Recipe never in force yet (first entry) | Recipe already in force (a change) |
|---|---|---|
| Owner | takes effect at once | takes effect at once |
| Manager | takes effect at once | **waits for an Owner** |
| anyone else holding `recipe.manage` (Kitchen head, Store Keeper) | **waits for an Owner** | **waits for an Owner** |

- The owner picked "Haan, Owner ke ilawa har tabdeeli Owner ki manzoori se (Recommended)". There is **no** setting for "Manager khud badal sake" (Master, revision 2: fewer paths; a small migration can add it later).
- **"First entry"** is per recipe: the first version that takes effect for that size or add-on. So the initial data entry before the trial (R-84) by Owners and Managers needs no approval, and a new menu item added later gets its first recipe the same way. A first version proposed by someone else (e.g. a Kitchen head) waits like any change.
- **Approval** (8.4): in the app only. The `recipe.change_approval_needed` notification (10) carries no quantities or costs; its Approve / Reject buttons **open the review** (12.4), which reads the change fresh (`GET /api/inventory/recipe-versions/:id`): old and new lines side by side, the differences, and — with `purchase.view` — the cost before and after at today's prices. The decision is sent from the review with the P1a headers, so it is recorded against the notification. No lock-screen decision (no P1b token).
- **While a change waits** nobody saves another change of that recipe (`409 RECIPE_CHANGE_PENDING`, naming who and when); the proposer may withdraw it; the Owner decides it (the editor of an Owner shows the waiting change with Approve / Reject right there). The version in force stays in force until the approval; POS-6 keeps using it.
- **Who decides, checked in the database:** the decider's `app_user` row must be an **active Owner of the branch** (`RECIPE_DECIDER_NOT_OWNER`; an inactive or other-branch user `ACTOR_INVALID`); his role is stamped on the version; only the proposer withdraws (`RECIPE_NOT_YOUR_CHANGE`). No role label sent by the service is trusted (M-1).
- **Every change recorded:** the versions themselves plus `menu_recipe_audit` (PROPOSE / ACTIVATE / APPROVE / REJECT / WITHDRAW with actor, role, session, before / after).

### 5.4 Copy a recipe between sizes

"Copy from…" in the editor (12.2): pick another size or add-on that has a recipe (search), optionally a multiplier (e.g. ×1.5 from Medium to Large; 0.01 … 100, the quantities rounded to 3 decimals for display, 6 stored); the lines fill the editor, which the user checks and saves as an ordinary save (same rules, same approval) [DEFAULT: client-side, no copy endpoint; the source is read with `GET /api/inventory/recipes/:targetId`]. "Apply to sizes…" for several sizes at once is not in RCP-1 (each size is saved on its own, because each may need its own approval).

### 5.5 Cost preview (read-only)

**Replaced by PKQ-313 (2026-12-31): the rate is the average, else the default price; a WIP line costs its batch recipe; no rate date.** [contract](fix-average-cost-and-item-list-contract.md)

- Only for a caller holding `purchase.view` (Owner always; Manager starts with it) [DEFAULT]; otherwise the `cost` fields are omitted (not `null`), so a Kitchen head who may edit recipes does not learn purchase rates.
- **Rate per base unit** of a stock item = the **last purchase record** of that item (any supplier, brand or pack: newest `purchase_date`, then `created_at`, then id) ÷ its pack's `conversion_factor`. Line cost = base quantity × rate, 2 decimals. Shown with the rate's date ("Rs 1 450 / kg, 3 Dec").
- **No price:** a WIP item (made, never bought) or a raw item never purchased has no rate: the line shows "no price"; the total is the **known part** with "n lines without price" [DEFAULT; WIP costing comes with the Production module].
- Never stored, never in a notification, never in an event. The approval review shows the cost of the version in force and of the waiting change at **today's** rates ("fresh figures").

### 5.6 The "no recipe" list

`GET /api/inventory/recipes?state=MISSING` (8.3): every **active** size (ITEM, item and size active) with no version in force, filterable by department and searchable; the header counts (`GET /api/inventory/recipes/summary`) show "212 of 600 sizes have no recipe · 4 changes waiting". Add-ons are listed on their own tab and **not** counted as missing in the header [DEFAULT: an add-on recipe is optional, R-87]. Inactive sizes appear only with `active=false`. This is the work list for R-84 ("recipes for every menu item before the trial").

---

## 6. Department stock locations

### 6.1 Department locations are `KITCHEN` locations (design point B.8, confirmed)

Each department's stock location is an ordinary **`KITCHEN`** stock location ("Pizza", "Biryani", "Juice", "Cold drinks" …), created on Stock → Locations by an Owner or Manager (`location.manage`) or from the department page (12.5). So ADR-0019's kitchen rules apply unchanged: items that need approval reach it only against an approved demand (D-01, OQ-1: Upper Kitchen → Pizza and Lower Kitchen → Pizza are "to a kitchen"), a supplier delivery of an approval item is never received there (OQ-12), stock gains of approval items there only by Owner / Manager (Q-046), freezers under it count as it. No new location type [DEFAULT: the plan's DEFAULT, confirmed; a type DEPARTMENT would have duplicated every kitchen rule].

### 6.2 The link (POS owns it, R-83)

`pos_department.stock_location_id` (2.2), set on POS setup → Departments (`pos.setup`) with a picker of active `KITCHEN` locations of the branch (`location.view`), or cleared. One department per location, one location per department [DEFAULT]. A change of the link is a department write (raises the menu version, POS-1 rule; `menu_audit`). From POS-6 a Ready deducts at the location linked **at that moment**; a department without a link deducts nothing and its sales are listed (POS-6). A linked location cannot be switched off while its department is active (switch the department off or unlink first). **Boundary:** POS validates the location through Inventory's **location read contract**, brought forward from POS-6 (MODULE-BOUNDARIES: "From POS-6: Inventory's read contract of active locations (to link a department)"): `inventory/application/location-read-contract.ts` → `readLocationForDepartmentLink(db, locationId, branchId): Promise<{ id, name, location_type, active } | null>` (one `SELECT … FOR SHARE` in POS's transaction). The department row carries only `stock_location_id`; the screen shows the name from `GET /api/inventory/locations` (`location.view`). POS never reads a balance.

### 6.3 One Kitchen login per department location (PKQ-73, **CONFIRMED** 2026-12-13)

The owner picked "Har department ka apna login". So each department location is served by **its own Kitchen-role login whose main kitchen is that location** (`app_user.kitchen_location_id`, ADR-0019 D-02 unchanged): e.g. the user `pizza` with main kitchen "Pizza". He raises demands for Pizza, receives Store → Pizza and Upper Kitchen → Pizza transfers, sees Pizza's incoming transfers and (if the Owner gives him `count.*` / `stock.view`) counts and sees it — all through the existing Kitchen scope (`kitchen-scope.ts` unchanged: main kitchen + its freezers). The Owner creates these users on Users (`users.manage`) as for any Kitchen login. Nothing is added to Identity; the extra-kitchens design of revision 1 (`app_user_kitchen_location`, the picker, the scope and notification-worker changes) is **removed** (Master, revision 2; review findings m-4 and m-5 fall away with it, 18).

- **`STATION` users get no location link** [DEFAULT, ADR-0023: a department screen sees tickets only; POS-6 passes the department's location in the call]. A department therefore has two logins: its screen (STATION, tickets) and its Kitchen login (stock).

### 6.4 Who works with a department location (existing flows; DEFAULT)

| Work | Who | Flow |
|---|---|---|
| Raise a demand for Pizza (R-107 "demand raised for the department location") | the Pizza Kitchen login, or Owner / Manager | existing demand screen (his own kitchen, as today) |
| Send Store → Pizza (shared items by each department's share, PKQ-22) | Store Keeper | existing transfer or "send from demand"; one transfer per department |
| Receive at Pizza | the Pizza Kitchen login, or Owner / Manager | existing receive |
| Upper Kitchen → Pizza (WIP, R-111) | the Upper Kitchen login with `transfer.send`, or Store Keeper / Manager | 7.4 |
| Daily blind count at day close (PKQ-23) | **Store Keeper** (`count.enter`, sees no book figures) or the department's Kitchen login if the Owner gives it `count.enter`; Owner / Manager finalise (ADR-0019 D-04) | existing counts; the daily routine and its day-close reminder belong to POS-6 |

### 6.5 First day of the department locations (R-109) — with existing screens

1. Owner / Manager create the KITCHEN locations and link each department (12.5, before the day is opened, m-6); the Owner creates one Kitchen login per department location (main kitchen = that location) and gives the Upper Kitchen login "Record batches" and "Send a transfer". Whoever is to enter recipes without the Owner / Manager role (e.g. a kitchen head) gets "Enter and change menu recipes" (`recipe.manage`) **together with** "See pack variants" (`pack_variant.view`), "See brands" (`brand.view`) and "See units" (`uom.view`): the editor's unit choices and pack labels need them (21, QA Nit-3).
2. Count the Lower Kitchen (existing count, finalised by Owner / Manager).
3. Transfer each item from the Lower Kitchen to the department that uses it (existing transfer; approval items through a demand raised and approved by the Manager — ADR-0019 D-01 applies Lower Kitchen → department).
4. The Lower Kitchen location stays open; old records stay. Sales reduce stock from the day POS-6 is switched on.
RCP-1 adds nothing to these steps except the links; POS-6's design may add a "first-day" helper.

---

## 7. Upper Kitchen batch entry (PRD-0)

### 7.1 The entry

"20 dough ball bane": kitchen (the caller's kitchen; a Kitchen user with one kitchen never chooses), WIP item, quantity in the base unit or one of the item's packs ("2 trays of 10"), optional note (≤ 200). One request, one transaction: a `PRODUCTION_OUTPUT` movement of + base quantity at that kitchen, its movement audit (which also writes the live STOCK_POSITION), the `production_batch` row (number `PB-000123`, business date in Asia/Karachi), `production_audit` RECORD. **No raw material is deducted** [DEFAULT, R-111]: the maida, oil and yeast used show in the Upper Kitchen's daily count difference until the Production module brings batch recipes; so a dough ball is never counted twice (once as raw, once as WIP; plan D.5 risk row).

Rules [DEFAULT unless noted]: only `WIP_SEMI_FINISHED` items (R-111 / INV-12); only at an active `KITCHEN` location — for a Kitchen login only its **own main kitchen** (review m-1; the database refuses any other, `BATCH_NOT_YOUR_KITCHEN`) — (not a store; not a freezer — a batch is made in a kitchen and may then be moved to its freezer with a transfer, which is internal, OQ-1); 0 < quantity ≤ 100 000 (typo guard); the item and kitchen active; an **approval item** only by an Owner or Manager (3.19, checked from the recorder's user row; PKQ-72: WIP items are not marked, the item form warns); `Idempotency-Key` required — a retry writes once and answers the first result. A batch may be the first stock entry of that item at that kitchen (like a receipt); opening stock is then no longer possible there (ADR-0008 D-03, unchanged).

### 7.2 What it does not do

No planning, no yields, no expiry, no batch costing, no link from a batch to the dough balls sold (the ledger is per item and location), no notification [DEFAULT: a batch is routine; Owner / Manager see the batch list], no new live type (STOCK_POSITION covers the balance for `stock.view` holders).

### 7.3 Correction: a linked reversal

A wrong batch is **reversed as a whole** with a reason (3 … 200), taking back exactly what the batch stored — its pack factor, base quantity and base unit — and never refused because the pack, item or kitchen was switched off or the pack's factor changed since (review m-2): a `PRODUCTION_REVERSAL` movement of − base quantity, a `production_batch` REVERSAL row naming the batch, `production_audit` REVERSE. Nothing is edited or deleted (INV §9: "the chef must not edit a completed entry"). The correct quantity is then entered as a new batch. Order matters only when the batch's stock already left the kitchen: the reversal may not take the balance below zero (ADR-0018 D-01, only transfers may) → `409 REVERSAL_WOULD_GO_NEGATIVE` "Not enough left at Upper Kitchen to take this batch back. Record the correct batch first, then reverse this one." [DEFAULT]. For a caller without `stock.view` the answer carries no balance (ADR-0018 update 2: blind counters). A Kitchen user may reverse a batch of his kitchen only on its own business day; later only Owner / Manager (PKQ-76, **CONFIRMED**; database backstop `BATCH_REVERSAL_DAY_PASSED` from the user row). A batch that an Owner or Manager recorded, or a batch of an item that needs kitchen approval (now), is reversed only by an Owner or Manager — a Kitchen user or Store Keeper gets `403 BATCH_REVERSAL_OWNER_MANAGER_ONLY` "Only the Owner or Manager can take this batch back." and `can_reverse` is false for him (re-check MINOR-6, **DEFAULT**; database backstop in the batch trigger). One reversal per batch; a reversal cannot be reversed (enter a new batch instead).

### 7.4 Sending the batch to a department

An **ordinary transfer** (ADR-0011 / ADR-0016): from the Upper Kitchen to the department location, sent by the Upper Kitchen user (with `transfer.send`, from his own kitchen — already enforced in `sendTransfer`) or by the Store Keeper / Manager, received by the department's Kitchen login (6.4). Kitchen → kitchen transfers already work (checked in 2.6, P3); approval items need an approved demand (ADR-0019 D-01). The batch screen's "Send to department" opens the existing send dialog filled with the kitchen, the item and the quantity (12.6) [technical]. The transfer moves stock; it is not consumption (INV-22), so the count difference of the department stays wastage only (R-86).

---
## 8. API

### 8.1 Common rules

- Existing Inventory / POS rules apply: JSON, zod `.strict()` bodies, errors `{ error, message, …details }`, login → permission → read, another branch or outside a Kitchen set → `404` (nothing leaked), quantities as decimal strings (`^[0-9]{1,6}(\.[0-9]{1,6})?$`, > 0), paging `limit` (1 … 200, default 50) / `cursor` / `X-Next-Cursor` + `X-Result-Truncated` (keyset; a broken cursor → `400 VALIDATION_ERROR`), `search` trimmed ≤ 100, case-insensitive substring with `%` `_` `\` literal.
- **Role:** every route reads the caller's `app_user` row (role, active, branch, main kitchen) in its transaction and uses that role, never the session's label; the database stamps the same (M-1).
- **`Idempotency-Key` is required** on `PUT /api/inventory/recipes/:targetId`, `POST /api/inventory/batches`, `POST /api/inventory/batches/:id/reverse` (`400 IDEMPOTENCY_KEY_REQUIRED` / `INVALID_IDEMPOTENCY_KEY`, format `^[A-Za-z0-9_-]{1,128}$`, the existing helper). Identity = (branch, user, key). `request_hash` = SHA-256 hex of the canonical JSON (keys sorted) of `{ route, body }` with routes `RECIPE:<target id>`, `BATCH`, `REVERSE:<batch id>`. Same key + same hash → the stored result **as it is now** with `Idempotent-Replay: true` (`200` for the recipe, `201` for batches), no write, no event; other hash → `409 IDEMPOTENCY_CONFLICT`. Nothing is stored when the request fails. The browser makes one key per form when it is opened and keeps it until success or until the form changes.
- Decisions and withdrawals need no key: a repeat answers `409 ALREADY_DECIDED` with the outcome (P1a "already handled").
- Free texts (`change_note`, `decision_note`, batch `note`, `reason`): the POS text rules (`freeText`, POS-3 C-c / PUR-1 MINOR-10): refuse every control character, U+2028 / U+2029, U+2800, and every format / default-ignorable character except U+200C – U+200F (ZWNJ, ZWJ, LRM, RLM, needed for Urdu); strip U+FE0E / U+FE0F; trim; lengths in 2.2 (change note 3 … 300). A refused character → `400 VALIDATION_ERROR` naming the field. The database CHECKs refuse controls, U+2028 / 2029 and the bidi controls (U+061C, U+202A – 202E, U+2066 – 2069) as a backstop (m-3).

### 8.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/recipes/types.ts` and `src/features/stock/batches/types.ts`)

```ts
type Qty = string;            // decimal string, up to 6 decimals
type Money = string;          // 2 decimals
type RecipeTargetKind = 'SIZE' | 'ADDON';
type RecipeVersionStatus = 'PENDING' | 'ACTIVE' | 'REPLACED' | 'REJECTED' | 'WITHDRAWN';
type RecipeState = 'MISSING' | 'DONE' | 'WAITING';          // WAITING = a change waits (may also be DONE)

interface RecipeTarget {
  kind: RecipeTargetKind;
  id: string;                    // size id or add-on id (= menu_recipe.target_id)
  item_id: string | null;        // SIZE: the menu item; ADDON: null
  item_name: string;             // SIZE: item name; ADDON: add-on group name
  item_name_ur: string | null;
  name: string;                  // size name ("Large") or add-on name ("Extra cheese")
  name_ur: string | null;
  category_name: string | null;  // SIZE only
  department_id: string | null;  // SIZE only
  department_name: string | null;
  active: boolean;               // row and parent active
}

interface RecipeListRow {
  target: RecipeTarget;
  recipe_id: string | null;
  active_version: { id: string; version_no: number; line_count: number; effective_from: string; uses_no_stock: boolean } | null;
  waiting_change: { id: string; version_no: number; proposed_by_name: string; proposed_at: string } | null;
  has_inactive_item: false;      // always false today (items cannot be switched off while in a recipe, 3.13); kept for the archive feature
}

interface RecipeSummary {
  sizes: { total_active: number; missing: number; waiting: number };
  addons: { total_active: number; with_recipe: number; waiting: number };
}

interface RecipeLine {
  line_no: number;
  item_id: string; item_code: string; item_name: string;
  item_type: 'RAW_MATERIAL' | 'WIP_SEMI_FINISHED' | 'FINISHED_SELLING_PRODUCT' | 'DIRECT_PURCHASE_SALE';
  base_uom: string;                         // "kg", "PCS"
  pack_variant_id: string | null;
  pack_label: string | null;                // "BOX of 10 PCS" (POS-1 / stock label rules)
  quantity: Qty;                            // as entered (in the pack or the base unit)
  conversion_factor: Qty;                   // stored with the version
  quantity_base: Qty;
  // only with purchase.view (omitted otherwise):
  cost?: { rate_per_base: Money | null; rate_date: string | null; line_cost: Money | null };
}

interface RecipeVersion {
  id: string; recipe_id: string; version_no: number; status: RecipeVersionStatus;
  base_version_id: string | null; base_version_no: number | null;
  change_note: string | null;
  proposed_by: { id: string; name: string; role: string }; proposed_at: string;
  needs_approval: boolean;
  decided_by: { id: string; name: string; role: string } | null; decided_at: string | null; decision_note: string | null;
  effective_from: string | null; effective_to: string | null;
  uses_no_stock: boolean;                   // line_count = 0
  lines: RecipeLine[];
  cost_total?: { known: Money; lines_without_price: number };   // purchase.view only
}

interface RecipeDetail {
  target: RecipeTarget;
  recipe_id: string | null;
  active: RecipeVersion | null;
  waiting: RecipeVersion | null;
  /** What a save by THIS caller would do now (5.3); null when he may not save. */
  save_mode: 'DIRECT' | 'NEEDS_APPROVAL' | null;
  /** The caller may approve / reject the waiting change (Owner, not his own). */
  can_decide: boolean;
  /** The caller proposed the waiting change. */
  can_withdraw: boolean;
  server_time: string;
}

interface RecipeVersionSummary {
  id: string; version_no: number; status: RecipeVersionStatus; line_count: number; change_note: string | null;
  proposed_by_name: string; proposed_role: string; proposed_at: string;
  decided_by_name: string | null; decided_at: string | null; effective_from: string | null; effective_to: string | null;
}

interface RecipeLineDiff {
  item_id: string; item_name: string; base_uom: string;
  before_base: Qty | null;     // null = added
  after_base: Qty | null;      // null = removed
  before_label: string | null; // "0.15 kg" / "1 BOX of 10 PCS"
  after_label: string | null;
}

interface RecipeReview {          // GET /api/inventory/recipe-versions/:id
  target: RecipeTarget;
  version: RecipeVersion;
  base: RecipeVersion | null;     // the version it was based on (null for a first version)
  in_force: RecipeVersion | null; // the version in force now (normally = base)
  diff: RecipeLineDiff[];         // version vs base, items in name order
  can_decide: boolean; can_withdraw: boolean;
  server_time: string;
}

interface RecipeChangeRow {       // approval queue
  version_id: string; target: RecipeTarget; version_no: number; base_version_no: number | null;
  change_note: string | null; proposed_by_name: string; proposed_role: string; proposed_at: string;
  lines_added: number; lines_removed: number; lines_changed: number;
  status: RecipeVersionStatus;    // PENDING in the default view
  // Master-agreed addition (2026-12-13, backend / frontend build): the deciding Owner and his note,
  // filled only for an APPROVED (ACTIVE / REPLACED) or REJECTED change; null for PENDING and WITHDRAWN.
  // The note is plain text under the same rules as decision_note (8.1).
  decided_by_name: string | null;
  decision_note: string | null;
}

interface RecipeSaveBody {
  base_version_id: string | null;   // the version the editor started from
  lines: { item_id: string; pack_variant_id: string | null; quantity: Qty }[];   // 0..40, distinct item_id
  uses_no_stock?: boolean;          // required true when lines is empty
  change_note?: string;             // required when base_version_id is not null (3 … 300)
}
interface RecipeSaveResult { outcome: 'ACTIVE' | 'PENDING'; version: RecipeVersion; recipe: RecipeDetail }

interface DecisionBody { decision: 'APPROVE' | 'REJECT'; note?: string }   // note 1 … 300

// Batches (PRD-0)
interface BatchRow {
  id: string; batch_number: string; kind: 'BATCH' | 'REVERSAL';
  location: { id: string; name: string };
  item: { id: string; code: string; name: string; base_uom: string };
  pack_variant_id: string | null; pack_label: string | null;
  quantity: Qty; quantity_base: Qty;
  note: string | null; reason: string | null;
  reversal_of: { id: string; batch_number: string } | null;
  reversed_by: { id: string; batch_number: string; at: string; by_name: string } | null;   // BATCH rows
  recorded_by: { id: string; name: string; role: string }; created_at: string; business_date: string;
  can_reverse: boolean;            // for this caller now (7.3)
}
interface BatchBody { location_id?: string; item_id: string; pack_variant_id?: string | null; quantity: Qty; note?: string }
interface ReverseBody { reason: string }

// POS setup (department row, POS-1 DepartmentRow extended)
interface DepartmentRow { /* POS-1 fields … */ stock_location_id: string | null }

```

### 8.3 Recipes

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/inventory/recipes` | `recipe.view` | `?kind=SIZE\|ADDON` (default SIZE) `&state=MISSING\|DONE\|WAITING&department_id&active=true\|false` (default true) `&search&limit&cursor`; search on item / group name, size / add-on name, item code; order item name (case-insensitive), size sort, id | `200 RecipeListRow[]` | `400` |
| `GET /api/inventory/recipes/summary` | `recipe.view` | — | `200 RecipeSummary` | — |
| `GET /api/inventory/recipes/:targetId` | `recipe.view` | `targetId` = size or add-on id | `200 RecipeDetail` (`recipe_id` null, `active` null when none) | `404 RECIPE_TARGET_NOT_FOUND` (unknown, other branch, a deal size) |
| `PUT /api/inventory/recipes/:targetId` | `recipe.manage` | `RecipeSaveBody`; `Idempotency-Key` | `200 RecipeSaveResult` (`outcome` ACTIVE = in force now; PENDING = waits for the Owner) | `400 VALIDATION_ERROR` (lines > 40, quantity, empty without `uses_no_stock`), `400 DUPLICATE_RECIPE_ITEM` (`lines: [i, j]`), `400 CHANGE_NOTE_REQUIRED`, `404 RECIPE_TARGET_NOT_FOUND`, `404 ITEM_NOT_FOUND` (`line`), `409 RECIPE_ITEM_INACTIVE` (`line`), `409 RECIPE_PACK_INVALID` (`line`), `409 RECIPE_CHANGED` (`current: RecipeDetail`), `409 RECIPE_CHANGE_PENDING` (`waiting: RecipeVersionSummary`), `409 RECIPE_UNCHANGED`, `409 IDEMPOTENCY_CONFLICT` |
| `GET /api/inventory/recipes/:targetId/versions` | `recipe.view` | `?limit&cursor`; newest first | `200 RecipeVersionSummary[]` | `404` |
| `GET /api/inventory/recipe-versions/:id` | `recipe.view` | — | `200 RecipeReview` (fresh: costs at today's rates) | `404 RECIPE_VERSION_NOT_FOUND` |
| `GET /api/inventory/recipe-rates` | `recipe.view` + `purchase.view` | `?item_ids=a,b,…` (≤ 40, same branch) | `200 { item_id, rate_per_base: Money \| null, rate_date: string \| null }[]` (5.5) | `400`; `403` without `purchase.view` |

Mapping of database refusals that slip past the service checks (races): `RECIPE_BASE_STALE` → `409 RECIPE_CHANGED`; `RECIPE_CHANGE_PENDING` / unique `_one_pending` → `409 RECIPE_CHANGE_PENDING`; `RECIPE_APPROVAL_RULE` → `409 RECIPE_CHANGED` (the caller's role changed between the check and the insert; the screen reloads `save_mode`); `ACTOR_INVALID` → `403 FORBIDDEN` (the session's user was switched off or moved meanwhile); `RECIPE_DECIDER_NOT_OWNER` → `403 RECIPE_DECIDER_NOT_OWNER`; `RECIPE_NO_SUCCESSOR` → `409 RECIPE_CHANGED` (review n-1); `RECIPE_ITEM_INACTIVE` → `409 RECIPE_ITEM_INACTIVE`; unique `menu_recipe_version_request_unique` → replay path.

### 8.4 Recipe changes (approval)

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/inventory/recipe-changes` | `recipe.approve` (all); `recipe.manage` (only own) | `?status=PENDING\|DECIDED&mine=true&limit&cursor`; PENDING oldest first, others newest decided first | `200 RecipeChangeRow[]` | `400` |
| `POST /api/inventory/recipe-versions/:id/decision` | `recipe.approve` | `DecisionBody`; P1a headers `X-Notification-Id`, `X-Notification-Channel` | `200 RecipeReview` | `404 RECIPE_VERSION_NOT_FOUND`; `409 ALREADY_DECIDED` (`version: RecipeVersionSummary`); `409 RECIPE_CHANGED` (backstop); `409 RECIPE_ITEM_INACTIVE` (backstop) |
| `POST /api/inventory/recipe-versions/:id/withdraw` | `recipe.manage`, the proposer | `{}` | `200 RecipeReview` | `403 NOT_YOUR_CHANGE`; `409 ALREADY_DECIDED`; `404` |

The decision route is registered in `NOTIFICATION_ACTION_ROUTES` (`notifications/api/action-audit.ts`): entity type `RECIPE_CHANGE`, `actionOf` = the POS-3 `decisionActionOf` (`{ decision }`), `alreadyDone` = `ALREADY_DECIDED`. After the response one `notification_action` row (APPLIED / ALREADY_DONE / REFUSED), only when the notification is the caller's and names this version.

### 8.5 (removed in revision 2)

The recipe setting (`GET / PUT /api/inventory/recipe-settings`) is removed with `MANAGER_DIRECT` (PKQ-26, 17).

### 8.6 Department link (POS; POS-1 5.4 extended)

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/departments` | unchanged | unchanged | rows gain `stock_location_id` | — |
| `PATCH /api/pos/departments/:id` | `pos.setup`; with `stock_location_id` in the body also `location.view` (403; 21) | POS-1 body + `stock_location_id?: string \| null` | `200 DepartmentRow` | `404 LOCATION_NOT_FOUND`; `409 DEPARTMENT_LOCATION_NOT_KITCHEN`, `409 LOCATION_INACTIVE`, `409 DEPARTMENT_LOCATION_TAKEN` (`department_name`); `409 DEPARTMENT_LOCATION_DAY_OPEN` (changing or clearing an existing link while a business day is open; close the day first — review m-6) |
| `PATCH /api/pos/departments/:id` with `active: true` | `pos.setup` | — | — | `409 LOCATION_INACTIVE` when its linked location was switched off meanwhile (unlink or pick another) |
| `PATCH /api/inventory/locations/:id` with `active: false` (existing, Owner) | unchanged | — | — | new `409 LOCATION_LINKED_TO_DEPARTMENT` (`department_name`) |

### 8.7 (removed in revision 2)

No Identity change: each department location has its own Kitchen login (PKQ-73); users are created as today; demands keep `NOT_YOUR_KITCHEN` for any kitchen but the user's main one.

### 8.8 Batches (PRD-0)

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `POST /api/inventory/batches` | `production.batch.record` | `BatchBody`; `Idempotency-Key`; `location_id` optional for a Kitchen login (his main kitchen; any other → `404 LOCATION_NOT_FOUND`, m-1), required otherwise (`400 LOCATION_REQUIRED`) | `201 BatchRow` (no balance) | `400 VALIDATION_ERROR`; `404 LOCATION_NOT_FOUND` (outside the branch, or not the Kitchen login's own kitchen), `404 ITEM_NOT_FOUND`; `409 BATCH_LOCATION_NOT_KITCHEN`, `409 LOCATION_INACTIVE`, `409 ITEM_INACTIVE`, `409 BATCH_ITEM_NOT_WIP`, `409 BATCH_PACK_INVALID`; `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`; `409 IDEMPOTENCY_CONFLICT` |
| `POST /api/inventory/batches/:id/reverse` | `production.batch.record` | `ReverseBody`; `Idempotency-Key` | `201 BatchRow` (the REVERSAL) | `400 REASON_REQUIRED`; `404 BATCH_NOT_FOUND`; `409 BATCH_IS_REVERSAL`, `409 BATCH_ALREADY_REVERSED` (`reversal: BatchRow`), `403 BATCH_REVERSAL_DAY_PASSED`, `403 BATCH_REVERSAL_OWNER_MANAGER_ONLY` (MINOR-6), `409 REVERSAL_WOULD_GO_NEGATIVE` (`balance` and `quantity_base` only with `stock.view`) — never refused because the item, pack or kitchen was switched off since (m-2) |
| `GET /api/inventory/batches` | `production.batch.view` | `?location_id&item_id&date_from&date_to&kind&limit&cursor` (dates = business dates; default today); a Kitchen login only his own kitchen | `200 BatchRow[]` newest first | `400` |
| `GET /api/inventory/batches/:id` | `production.batch.view` | — | `200 BatchRow` | `404` |
| `GET /api/inventory/batch-items` | `production.batch.record` | `?location_id` | `200 { item_id, code, name, base_uom, packs: { id, label, conversion_factor }[], last_used_at: string \| null }[]` — active WIP items, the ones recorded at that kitchen in the last 14 days first (the phone's big buttons, 12.6) | — |

The stock ledger (`GET /api/inventory/stock/movements`) shows the two new types; `movement_type` filters accept them; the row's document reference is the batch number (`PB-…`) through a join on `production_batch.stock_movement_id` [technical].

**Master-agreed addition (2026-12-13, backend / frontend build):** every ledger row carries `batch_number?: string | null` — the batch number (`PB-…`) of a `PRODUCTION_OUTPUT` / `PRODUCTION_REVERSAL` row (the join above), `null` for every other row (the backend always sends the field). Together with the two `RecipeChangeRow` fields of 8.2 these are the only shape changes after revision 3b.

### 8.9 Errors (new codes; `docs/reference/ERROR-CODES.md` is regenerated)

| Status | Code | When |
|---|---|---|
| 400 | `CHANGE_NOTE_REQUIRED`, `DUPLICATE_RECIPE_ITEM`, `REASON_REQUIRED`, `LOCATION_REQUIRED` | 8.3, 8.8 |
| 403 | `NOT_YOUR_CHANGE`, `BATCH_REVERSAL_DAY_PASSED`, `BATCH_REVERSAL_OWNER_MANAGER_ONLY`, `RECIPE_DECIDER_NOT_OWNER` | 8.4, 8.8 (existing: `NOT_YOUR_KITCHEN`, `APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`) |
| 404 | `RECIPE_TARGET_NOT_FOUND`, `RECIPE_VERSION_NOT_FOUND`, `BATCH_NOT_FOUND` | unknown, other branch, outside the Kitchen set |
| 409 | `RECIPE_CHANGED`, `RECIPE_CHANGE_PENDING`, `RECIPE_UNCHANGED`, `RECIPE_ITEM_INACTIVE`, `RECIPE_PACK_INVALID`, `ITEM_IN_ACTIVE_RECIPE` | 8.3, 3.13 |
| 409 | `ALREADY_DECIDED` (existing code, new route) | 8.4 |
| 409 | `DEPARTMENT_LOCATION_NOT_KITCHEN`, `DEPARTMENT_LOCATION_TAKEN`, `LOCATION_LINKED_TO_DEPARTMENT`, `DEPARTMENT_LOCATION_DAY_OPEN` | 8.6 |
| 409 | `BATCH_LOCATION_NOT_KITCHEN`, `BATCH_ITEM_NOT_WIP`, `BATCH_PACK_INVALID`, `BATCH_IS_REVERSAL`, `BATCH_ALREADY_REVERSED`, `REVERSAL_WOULD_GO_NEGATIVE` | 8.8 |

---

## 9. The stock-from-sales write contract for POS-6 (interface only; built in POS-6)

Owner: Inventory. Consumer: POS (R-85, R-89; C.0.1). POS never writes an Inventory table; this is the only way a sale changes stock. File (created in POS-6): `backend/src/inventory/application/stock-from-sales.ts`. **Aligned with POS-5 revision 2** (5b1b48a, its 1.2 row "Stock effect" and 5.3 "POS-6 hook"; review M-4) **and revision 3** (93afc9b: the take-back guard of rule 3): a deduction belongs to (order line, `ready_seq`); food cancelled after Ready is **not** reversed — it becomes a **spare** (`pos_spare`) for another customer; a line marked Ready **from a spare** (`pos_spare_use` naming that line and `ready_seq`) deducts nothing; **no cancellation is ever reversed** (BEFORE_READY was never deducted; AFTER_READY / AFTER_DONE food stays made as the spare); a spare marked Wasted (by a Manager, or by the day close when unused) needs **no** stock movement — its first consumption stands and the report shows it as "Unused spare (counted as wastage)", which explains the department's count difference (R-86). The plan's R-88 "cancel after Ready reverses" is replaced by POS-5 revision 2; the **take-back** of a Ready (POS-2 recall, `ready_seq` kept, the next Ready raises it) still reverses — except that POS-5 refuses the take-back once the line's food is a spare or came from one (rule 3).

```ts
import type { PoolClient } from 'pg';

/** Who caused the movement: the department screen, or the cashier confirming a handover before Ready (R-39, PKQ-31). */
export interface SaleActor { userId: string; sessionId: string | null }   // the role is read from app_user by POS-6's sale-actor check (rule 8)

export interface SaleConsumeInput {
  branchId: string;
  orderLineId: string;          // pos_order_line.id (an ITEM line or a deal PART line; a deal parent line is never passed)
  readySeq: number;             // the line's ready_seq after this Ready (POS-2 / POS-5: +1 per Ready, kept on take-back)
  locationId: string | null;    // the department's stock location now (pos_department.stock_location_id)
  menuItemSizeId: string;       // the line's size
  addons: { addonId: string; quantity: number }[];   // per one unit of the line
  quantity: number;             // the line's quantity left at this Ready (POS-5: quantity − cancelled), integer ≥ 1
  /** Set when the line is marked Ready from a spare (POS-5 "Use spare", pos_spare_use with this readySeq). */
  fromSpare?: { spareId: string; sourceOrderLineId: string };   // the cancelled line the spare came from (pos_spare → pos_cancellation_line.line_id); Inventory finds its consumption (rule 3)
  actor: SaleActor;
}

export type SaleConsumeResult =
  | { status: 'DEDUCTED'; consumptionId: string; recipeVersionIds: string[]; movementCount: number }
  | { status: 'FROM_SPARE'; consumptionId: string; sourceConsumptionId: string }             // recorded, linked to the resolved source, no movement
  | { status: 'NO_RECIPE'; consumptionId: string; missing: { kind: 'SIZE' | 'ADDON'; id: string }[] }  // the "sold without recipe" list
  | { status: 'NO_LOCATION'; consumptionId: string }                                         // department not linked: recorded, nothing deducted
  | { status: 'ALREADY_DONE'; consumptionId: string };                                       // the same (orderLineId, readySeq) again

export interface SaleTakeBackInput {
  branchId: string;
  orderLineId: string;
  readySeq: number;             // the Ready being taken back (POS-2 recall keeps ready_seq)
  actor: SaleActor;
}
export type SaleTakeBackResult =
  | { status: 'REVERSED'; consumptionId: string; movementCount: number }
  | { status: 'ALREADY_REVERSED' | 'NOTHING_TO_REVERSE'; consumptionId: string | null };

export interface StockFromSales {
  /** Inside POS's own Ready transaction (`tx`), after POS locked its order / ticket / line rows. Never refuses for missing stock. */
  consumeOnReady(tx: PoolClient, input: SaleConsumeInput): Promise<SaleConsumeResult>;
  /** A Ready taken back (POS-5 allows it only when no spare is involved, rule 3): a DEDUCTED consumption gets linked SALE_REVERSAL movements; a FROM_SPARE / NO_RECIPE / NO_LOCATION consumption is marked reversed with 0 movements (REVERSED, movementCount 0). */
  reverseOnTakeBack(tx: PoolClient, input: SaleTakeBackInput): Promise<SaleTakeBackResult>;
}
```

**No `reverseCancelled`.** Under POS-5 revision 2 no cancellation reverses stock, so POS-6 builds no such call. If the owner ever wants a cancellation after Ready to return stock (instead of a spare), the reserved shape is `reverseCancelled(tx, { branchId, orderLineId, cancellationLineId, quantity, actor })`, idempotent per `cancellationLineId`, Σ reversed per consumption ≤ consumed; not built.

Rules POS-6 builds behind it (fixed here so RCP-1 stores what they need):

1. **Recipe version:** the size's and each add-on's **ACTIVE** version at the moment of the call (by `menu_recipe.target_id`); its id is stored with the consumption, so later changes never touch it and **sales are attributed by version id** (review n-1). A "uses no stock" version (0 lines) is DEDUCTED with 0 movements. A size or add-on without any version in force → NO_RECIPE, recorded, nothing deducted (R-89).
2. **Quantities:** per stock item, Σ (line `quantity_base` × `quantity`) over the size's recipe plus Σ (add-on line `quantity_base` × add-on quantity × `quantity`); one `SALE` movement per item at `locationId` (negative), linked to the consumption; same item from size and add-on summed [DEFAULT]. Each line's stored `base_uom_id` is the unit (M-2). No figure goes back to POS (a department screen never sees stock, C.0.4).
3. **Spares (POS-5 revision 2, re-check MINOR-4 / MINOR-5).** `fromSpare = { spareId, sourceOrderLineId }` → Inventory resolves the source itself: the **single un-reversed consumption** of `sourceOrderLineId` (rule 5's partial unique index makes it one), which must be of the same branch and menu size; its kind may be **any**: DEDUCTED, FROM_SPARE (the cancelled line had itself been served from a spare), NO_RECIPE or NO_LOCATION; none found → `SPARE_SOURCE_NOT_FOUND` (a programming error: POS-5 creates a spare only for a line cancelled after Ready, whose Ready was consumed). The new row is FROM_SPARE, linked to that source, and **FROM_SPARE never moves stock**, whatever the source's kind (the food was deducted at the source's Ready, or — NO_RECIPE / NO_LOCATION — was never deducted and stays so; the "sold without recipe" list shows the source). A source consumption whose food went to a spare is **never reversed** by the cancellation. **Take-back (Master decision 2026-12-13, RP-17 decided):** a Ready is **not** taken back (READY → NEW refused) when a `pos_spare` exists for a cancellation line of this line, or a `pos_spare_use` exists for (this line, its current `ready_seq`). The rule belongs to POS-5's order-line guard (POS-5 revision 3, 93afc9b, "A Ready is not taken back once its food became a spare or came from one"); **Inventory relies on it** and adds no check of its own: `reverseOnTakeBack` is therefore never called for a Ready whose consumption is a spare's source or is FROM_SPARE (if a later POS rule allowed it, a FROM_SPARE consumption would be marked reversed with 0 movements, the same as NO_RECIPE / NO_LOCATION). A spare wasted at day close writes nothing; the original consumption stands.
4. **Never refused for missing stock** (R-89): `SALE` may take a balance below zero; a new ADR extends ADR-0018 (POS-6); the `stock_movement` type list is widened relative (as 2.2) and the shape CHECK re-written after its expected-text check.
5. **Idempotent and single:** one consumption per (orderLineId, readySeq) (unique); **at most one un-reversed consumption per order line** (partial unique index on `sale_consumption (order_line_id) WHERE reversed_at IS NULL`, review M-4 (c)); a take-back reverses the consumption of that (line, readySeq) once (linked `SALE_REVERSAL` rows, unique per consumption).
6. **Reversal uses what was stored** (M-4 (d)): the consumption's own location and movements (quantities, items) — never the department's current link, the current recipe or the current pack factors; and it is **never refused because the item or location is inactive now** (M-4 (f)).
7. **Locks** (M-4 (e)): after POS's own locks (day → order → tickets → lines), Inventory reads the location `FOR SHARE`, then the stock items `FOR SHARE` in id order, then takes the pair locks (`lockStockPair`) in (item id, location id) order. Two departments' Ready on different items never wait on each other; the same item at the same location serialises for a few ms.
8. **Audit and the sale actor (re-check MINOR-4, 3b N-3):** POS-6 defines its **own sale-actor check** (e.g. `inventory_sale_actor_role(user, branch)`, built in POS-6): the user row read `FOR SHARE`, active, of the branch, and his **effective permissions** (role defaults + per-user overrides, ADR-0015) **allow the action** that causes the consumption (marking Ready / Done on a department screen, a handover confirmed before Ready) — no fixed role list; else `SALE_ACTOR_INVALID`; it **stamps his role** from the row. `inventory_actor_role` (2.2 part 2, refuses STATION) stays for recipes and batches only. `stock_movement_audit` carries that stamped role, so `stock_movement_audit_actor_role_check` must hold **every role that can be given those permissions** — POS-6 widens it **relative to its current list** (M-3) with each such role missing from it (at least `STATION`) [POS-6 note]; `sale_consumption` names the actor and his stamped role.
9. **In POS's transaction or through the outbox:** POS-6 decides. Recommendation from this slice's measurements: in the transaction — one PRODUCTION movement with its audits, user-row read and locks costs about 4 ms (2.6), so a 10-line ticket with ~3 items per line stays well under the 200 ms Ready target, and the stock is never out of step with Ready.
10. **Locations through the day (re-check MINOR-3):** a department's consumptions use **one location per day** (an existing link is not changed while a day is open, m-6); an **item's** consumptions follow the item's department **at Ready time** and each consumption **stores the location used** (a menu item may move to another department during the day — a POS menu edit — so its later Readies deduct at the new department's location). POS-6's **day-close report** lists, beside the day's link changes (the narrow day-start window of 2.4, RP-20), the day's **first links** and **item department moves** (both from `menu_audit`); the **department-location report** groups consumptions by the **location stored on each consumption**, never by an item's current department or a department's current link [POS-6 note; no database block].

---
## 10. Live data and notifications

- **No new live type** [DEFAULT]. Recipe screens read on open and after their own saves (one request); the approval queue and an open editor re-read when a `notification` event of `recipe.change_*` arrives on the existing stream (the Owner's queue) or after their own action. Batch entry writes STOCK_POSITION through the existing movement audit (only `stock.view` holders and the Kitchen set receive it, unchanged); the batch list re-reads after its own save. Department link: the existing MENU reset (a department write).
- **Notifications** (P1a, transactional outbox, `notifications/domain/templates.ts`, facts schema in `inventory/domain/recipe-events.ts` — the Notifications module never reads recipe tables):

| Event | Kind | Recipients | Title / body (no quantity, no cost) | Payload (allow-list) | Link | Resolved by |
|---|---|---|---|---|---|---|
| `recipe.change_approval_needed` (NEED) | ACTION, buttons Approve / Reject (both **open the review**, 12.4) | **only the branch's active Owners** (holders of the Owner-only `recipe.approve`; the worker resolves them from `app_user` role OWNER, active, branch), **not the proposer** (P1a rule; an Owner's changes never wait anyway) | "Recipe change: Tikka Pizza · Large" / "v3 by Kashif (Manager) · 2 added, 1 changed" | `version_id`, `target_kind`, `item_name`, `size_name`, `version_no`, `proposed_by_name`, `proposed_role`, `lines_added`, `lines_removed`, `lines_changed`, `change_note` | `/stock/recipe-approvals?open=<version id>` | `recipe.change_approval_resolved` |
| `recipe.change_approval_resolved` (RESOLVE) | — | — | every recipient's notification turns "Approved by Imran · 10:42" / "Rejected …" / "Withdrawn …" | facts: `version_id`, `outcome` (APPROVED / REJECTED / WITHDRAWN), `by_name`, `at` — **no note** | — | — |

  Entity type `RECIPE_CHANGE` (2.2), entity id = the version id; collapse one per version; `entity_seq` drawn under the recipe lock (P1a resolve order). Lock screen (P1b `lockScreenText`, if the Owner has an approval phone): title "Recipe change waiting", body "Tikka Pizza · Large" (no names, no quantities, no note); **no P1b action token** (`push-sender.ts` unchanged): tapping opens `/notifications/<id>?via=push&do=approve`, which opens the review read fresh. Phone push needs HTTPS hosting (P1b), so on the LAN the Owner uses the in-app notification.

  **The proposer's note in the payload (RP-16) — accepted by the Security design review under these conditions, all binding:** (1) **input:** the POS text rules (8.1): refuse control characters, U+2028 / U+2029, U+2800, and format / default-ignorable characters except U+200C – U+200F; strip U+FE0E / U+FE0F; trim; 3 … 300 characters; (2) the **facts schema** (`inventory/domain/recipe-events.ts`, strict zod) **re-applies the same rules** to `change_note` before the outbox row is written (a note stored before a rule change cannot slip through); (3) the **database CHECK** `menu_recipe_version_plain_text` (m-3) refuses controls, separators and bidi controls; (4) the note is **only** in the NEED event's payload allow-list (`PAYLOAD_ALLOW_LIST['recipe.change_approval_needed']`) — never in the title, the body, `lockScreenText`, a push message, the resolve facts or any live row; a unit test checks each of these; (5) the screen renders it as a **plain text node** with `dir="auto"` (never HTML, never Markdown); (6) recipients are **only the branch's active Owners** (above).
- **No notifications for batches or department links** [DEFAULT]; none to the proposer when his change is decided (PKQ-74). `stock.went_negative` cannot come from this slice (no movement here may go below zero).

---

## 11. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| recipe saved (direct) | `menu_recipe_audit` RECIPE_VERSION / ACTIVATE | version no, base, lines (item, pack, quantity, base quantity), note, the version replaced |
| recipe proposed | RECIPE_VERSION / PROPOSE | as above + `needs_approval` and the stamped role |
| approved / rejected | RECIPE_VERSION / APPROVE, REJECT | decision note; for APPROVE the version replaced; channel (from the P1a action record) |
| withdrawn | RECIPE_VERSION / WITHDRAW | — |
| (every audit row) | | `actor_id` = the proposer (PROPOSE, ACTIVATE, WITHDRAW), the decider (APPROVE, REJECT) or the batch's `recorded_by` (RECORD, REVERSE) — checked by the database, which also stamps `actor_role` from the user row (re-check MINOR-2) |
| batch / reversal | `production_audit` RECORD / REVERSE (+ `stock_movement_audit` CREATE of the movement) | batch number, kitchen, item, pack, quantity, base quantity, note or reason, reversal link |
| department link | `menu_audit` DEPARTMENT / UPDATE (POS-1) | `stock_location_id` before / after |
| decision from a notification | `notification_action` (P1a) | channel, device, outcome |

Common: actor, role at that time, session (where the table has it), database time. No API reads these audits in this slice except through the versions themselves (history) and the batch rows.

---

## 12. Frontend

Lazy routes as the existing features. New folder `src/features/recipes/` (recipes, approvals); batches in `src/features/stock/batches/`; changes in `src/features/pos/setup/` (departments), `src/features/items/` (the PKQ-72 warning), `src/features/stock/ledger/` (labels), `src/features/stock/transfers/` (prefill), `src/features/notifications/` (rendering). Navigation (Stock group): "Recipes" (`recipe.view`), "Recipe approvals" (Owner; badge = waiting count from the summary), "Batches" (`production.batch.view`). All screens work at 1366 × 768; batch entry is built phone-first (360 × 640) and tablet.

### 12.1 Recipes list `/stock/recipes`

Tabs **Sizes** · **Add-ons**. Header: "212 of 600 sizes have no recipe · 4 changes waiting" (summary; Owner sees "Review" next to waiting). Filter chips: All · **No recipe** (default on first visit while any are missing) · Waiting · Done; department select; search box (server search, debounce 250 ms); "Show switched-off items". Rows: item name (Urdu name small), size, department, state badge ("No recipe" red / "v3 · 4 items" / "Uses no stock" / "Waiting approval" amber), last change date; click → editor. Paged (50, "Load more"). Keyboard: ↑ ↓ Enter.

### 12.2 Recipe editor `/stock/recipes/:targetId`

- Header: item · size · department; badge of the version in force ("v3 since 4 Dec, by Owner") or "No recipe yet".
- **Waiting change banner** when one waits: "Change v4 by Kashif (Manager), 2 h ago — waiting for the Owner." Buttons: Owner → **Review** (12.4 dialog); proposer → **Withdraw**; others → View. While it waits the form is read-only (3.9).
- **Lines table** (editable when `save_mode` is not null): stock item picker (search the existing `GET /api/inventory/items?search=&active=true`, shows code, name, type badge — **WIP** highlighted —, base unit); unit select (base unit + the item's active packs from `GET /api/inventory/pack-variants?item_id=`); quantity (decimal input, numeric keyboard); "= 0.18 kg" base preview; remove; **Add line** (Enter on the last quantity adds a row and puts the cursor in its item picker, 21). Duplicate items are flagged at once. A pack line of the version being edited whose pack's factor changed since shows its stored base quantity and "Pack changed since this version (was X, now Y) — quantity kept as Z base"; saved untouched it is sent in the item's base unit with that base quantity, so it does not change unless the user edits it (21, QA M1). Hint under the table: "For dough, gravy, marinated chicken choose the prepared item (WIP) — the Upper Kitchen records those batches." (R-110).
- **Copy from…** (5.4): dialog with a search of sizes / add-ons that have a recipe and a multiplier field (default 1); "Replace lines" fills the table.
- **Uses no stock** tick (only with zero lines).
- **Reason for the change** (required when a version is in force; 3 … 300).
- **Cost panel** (only with `purchase.view`): per line "Rs 1 450 / kg (3 Dec) → Rs 261.00", WIP lines "no price", total "Rs 312.40 known · 1 line without price", recalculated in the browser as quantities change. Saved lines carry their rate in the detail answer; for an item added in the editor the screen asks `GET /api/inventory/recipe-rates?item_ids=…` (8.3) once per added item [technical].
- **Save button** text from `save_mode`: DIRECT → "Save" ("Takes effect at once"); NEEDS_APPROVAL → "Send for approval" ("The Owner will approve it; the current recipe stays in use until then"). Result toast; on PENDING the banner appears.
- **History** tab: versions newest first (status chip, who / role, when, note, decided by); open one read-only; "Compare with previous" shows the diff (same component as 12.4).
- Errors: `RECIPE_CHANGED` → "Someone changed this recipe meanwhile" with Reload (keeps the user's lines aside to re-apply); `RECIPE_CHANGE_PENDING` → banner; `RECIPE_UNCHANGED` → "Nothing changed".

### 12.3 My changes

On the Recipes list, a "My changes" chip (for `recipe.manage` holders who are not Owners): `GET /api/inventory/recipe-changes?mine=true&status=…` with outcome badges (Waiting / Approved by … / Rejected by …: note / Withdrawn) — the proposer learns the decision here (PKQ-74).

### 12.4 Recipe approvals `/stock/recipe-approvals` (Owner)

List of waiting changes, oldest first (item · size, v4 ← v3, proposer and role, age, note, +2 −0 ~1). **Review dialog** (also opened by `?open=<id>` and by the notification buttons): reads `GET /api/inventory/recipe-versions/:id` **fresh**; two columns "In force (v3)" / "Proposed (v4)", rows per item with added (green), removed (red, struck), changed (amber, "0.15 → 0.18 kg"); each line's base quantity is the **stored** `quantity_base` of the version's line (with its stored `base_uom_id`), never recomputed from the pack's current factor — a pack changed since shows "1 block (10 pcs when proposed; the pack is now 12)" (re-check N-4); the cost of both at today's rates with the difference ("+Rs 43.50 per pizza"); the proposer's note (a plain text node, `dir="auto"`, RP-16); buttons **Approve** · **Reject** (note, optional) with the P1a headers; `ALREADY_DECIDED` shows "Already approved by Owner Two at 10:42". 

### 12.5 Departments `/pos-setup/departments` (POS-1 page extended)

New column **Stock location**: the linked KITCHEN location's name, or "Not linked" (amber: "Sales will not reduce stock until linked" — text shown only once POS-6 is live; before that "Needed for stock from sales"). Edit: a select of active KITCHEN locations (`GET /api/inventory/locations`, client-side filter `location_type = KITCHEN`, already-linked ones disabled with the department's name), and "**Create kitchen location**" (needs `location.manage`): name prefilled with the department's name → `POST /api/inventory/locations { name, location_type: 'KITCHEN' }` → then `PATCH` the department; if the second call fails the location exists and is offered in the select. Without `location.view` the column is hidden.

### 12.6 Batches `/stock/batches` (phone-first)

- **Kitchen** chip at the top (only for Owner / Manager / Store Keeper; a Kitchen login always records at his own kitchen; remembered on the device).
- **Item buttons:** big tiles of the WIP items (`GET /api/inventory/batch-items`), recently used first, a search field for the rest.
- **Quantity:** large numeric keypad with the unit toggle (base unit / each pack, e.g. "PCS · TRAY of 10"), "= 20 PCS" preview; optional note.
- **Save** (one `Idempotency-Key` per open form; the button disables while saving; a network error keeps the key and offers Retry). Success: "PB-000123 · 20 Dough ball · Upper Kitchen" with **Send to department** (opens the existing `SendTransferDialog` prefilled: from = this kitchen, line = item + base quantity; only with `transfer.send`) and **New batch**.
- **Today** list below (BatchRow, newest first): reversal chip on reversed rows; **Reverse** (when `can_reverse`: false for a Kitchen user or Store Keeper on another day's batch, an Owner / Manager batch or an approval item's batch, MINOR-6) → reason dialog → `POST …/reverse`; `REVERSAL_WOULD_GO_NEGATIVE` shows "Not enough left here to take this batch back. Record the correct batch first, then reverse this one."
- Owner / Manager: date range, kitchen and item filters, paged.
- Urdu labels next to English for the kitchen staff (the existing bilingual pattern of the kitchen screens).

### 12.7 Other changes

- **Item form** (PKQ-72): ticking "Needs approval before sending to a kitchen" on a WIP / semi-finished item shows a warning: "Tayyar cheez par yeh nishaan na lagayen — Upper Kitchen is ka batch nahi likh sake ga (sirf Owner / Manager)." (English: "Do not mark prepared items — the Upper Kitchen could no longer record their batches; only an Owner / Manager could.") The tick is still allowed.
- **Users:** nothing new; the setup guide (6.5) reminds the Owner to create one Kitchen login per department location and to give the Upper Kitchen login "Record batches" and "Send a transfer".
- **Stock ledger:** labels "Batch made" / "Batch reversed" with the PB number; the type filter gains them.
- **Notifications:** rendering of `recipe.change_approval_needed` (title, body, the two buttons opening the review), entity link label "Open recipe approvals".
- **Permissions matrix:** the new groups Recipes and Production with their labels (4.1); `recipe.approve` shown as Owner-only.

---

## 13. Acceptance tests and speed

### 13.1 Database (done here, 2.6; to become `recipes-db-postgres.test.ts` and `production-db-postgres.test.ts`)

Every case of 2.6 (happy paths, 128 checks, 12 races, Down / Up and its 5 refusals, both merge orders) as integration tests in a per-run schema, run as the runtime role.

### 13.2 Backend (vitest; integration against `TEST_DATABASE_URL`)

1. Given Tikka Pizza Large without a recipe, when a Manager saves 1 dough ball + 0.15 kg cheese, then it is v1, ACTIVE at once, the list no longer shows it as missing, the audit has ACTIVATE.
2. Given v1, when the Manager saves 0.18 kg with a reason, then v2 is PENDING, v1 stays in force, the Owners (not the Manager) get `recipe.change_approval_needed` without quantities in title or body; when an Owner approves from the notification, then v2 is ACTIVE, `effective_to(v1) = effective_from(v2)`, the notification resolves "Approved by …" for every recipient and one `notification_action` APPLIED is recorded.
3. Given a Manager's later change, it is PENDING (there is no setting to apply it at once); a Kitchen user with `recipe.manage` gets PENDING for his first version too; a role label sent by a forged context is ignored: the database stamps the role from `app_user` (M-1).
4. Given a waiting change, a second save by anyone → `409 RECIPE_CHANGE_PENDING` (with who / when); the proposer withdraws → WITHDRAWN, resolved WITHDRAWN; a Manager cannot decide (403 without `recipe.approve`; the database refuses `RECIPE_DECIDER_NOT_OWNER` even if the API check were missing); an inactive Owner cannot decide; an Owner rejects with a note → REJECTED, v-in-force unchanged.
5. Given an editor opened on v2 while v3 took effect, saving with `base_version_id = v2` → `409 RECIPE_CHANGED` with the current detail.
6. Refusals: a deal size (404), quantity 0 / negative / 7 decimals (400), an inactive item (409, line index), a pack of another item (409), the same item twice (400), 41 lines (400), zero lines without `uses_no_stock` (400), a change without a reason (400), an identical change (409 RECIPE_UNCHANGED), no `recipe.manage` (403), another branch's size (404).
7. Idempotency: the same PUT with the same key twice → one version, the second answer `Idempotent-Replay: true` showing the version's current state; same key with another body → 409.
8. Cost: with `purchase.view` the detail shows the last purchase rate per base unit (pack factor applied), line costs and "1 line without price" for a WIP line; without it the `cost` fields are absent (contract test over every recipe route).
9. "No recipe" list: every active ITEM size without a version in force appears; deal sizes never; inactive sizes only with `active=false`; add-ons on their own tab and not in the header count.
10. History: v1 … v5 with statuses, who and when; any version opens read-only; compare shows added / removed / changed.
11. Department link: Pizza department → Pizza KITCHEN location (menu version raised, `menu_audit`); a STORE location → 409; a location already linked → 409 with the department's name; switching the location off while linked → 409 `LOCATION_LINKED_TO_DEPARTMENT`; without `pos.setup` → 403.
12. One Kitchen login per department location (PKQ-73): the `pizza` Kitchen login (main kitchen Pizza) creates a demand for Pizza (201), for Upper Kitchen (403 NOT_YOUR_KITCHEN), receives a Store → Pizza transfer, gets the "transfer arrived" notification for Pizza; unchanged Kitchen scope code.
13. Batch: the Upper Kitchen login **with "Record batches" granted** records 20 dough balls (without the grant: 403) → `201`, Upper Kitchen +20 once; the same key again → replay, still +20; the same key with 25 → 409; at the Lower Kitchen (not his) → 404 (database `BATCH_NOT_YOUR_KITCHEN` as backstop); a raw item → 409 BATCH_ITEM_NOT_WIP; at a STORE or FREEZER → 409; quantity 0 → 400; marinated chicken (approval item) by him → 403, by the Manager → 201.
14. Reversal: reverse with a reason → linked REVERSAL, balance back, the original row unchanged and shown "reversed by PB-…"; twice → 409 BATCH_ALREADY_REVERSED; after 20 were sent to Pizza → 409 REVERSAL_WOULD_GO_NEGATIVE (no figures for a caller without `stock.view`); yesterday's batch by the Kitchen user → 403 (PKQ-76), by the Manager → 201; a Manager's batch, or a batch of an item marked "needs kitchen approval" after it was recorded, reversed by the Kitchen user → 403 BATCH_REVERSAL_OWNER_MANAGER_ONLY, by the Manager / Owner → 201 (MINOR-6); after the pack's factor changed and the pack was switched off the reversal still takes back the stored base quantity (m-2).
15. Transfer of WIP: 20 dough balls Upper Kitchen → Pizza by the Upper Kitchen user with `transfer.send` (and refused without it, 403); Pizza +20, Upper −20, no raw item moves; an approval WIP item to Pizza without a demand → 409 APPROVAL_REQUIRED (unchanged rule).
16. Permissions: Kitchen starts with `production.batch.view` only; Manager with the four grantable codes; `recipe.approve` never appears on the matrix for any role; STATION can hold none; the requires closure (e.g. `recipe.manage` without `pack_variant.view` is dropped).
17. Ledger: `GET /api/inventory/stock/movements?type=PRODUCTION_OUTPUT` lists the batch with its PB number.
18. Upgrade: Down refusals of 2.6 as tests; the seed-list expectations of `kitchen-s1` (lines 136, 406), `kitchen-s2` (its migration block), `permissions` (line 94) and the applied-migration name lists of `item-postgres` (line 67) and `uom-brand-pack-postgres` (line 513) updated (2.6); `notifications-p1a` "migration proof" gets a larger timeout (it rolls every later migration back one CLI process at a time).
19. M-2: an item edit changing the base unit of an item used by a recipe in force → 409 ITEM_IN_ACTIVE_RECIPE.
20. m-3 / RP-16: a change note with U+202E, U+2028, U+2800 or a control character → 400 naming the field; an Urdu note with RLM / ZWNJ saved; the note never appears in the title, body, lock-screen text, push or resolve facts (unit tests).
21. m-6: changing or clearing a department's location while a day is open → 409 DEPARTMENT_LOCATION_DAY_OPEN; a first link → 200.
22. The shared values test (PUR-1 14.1 item 2) includes `RECIPE_CHANGE`, `PRODUCTION_OUTPUT`, `PRODUCTION_REVERSAL` and checks the two audit `actor_role` lists = `ROLES` without STATION.
23. Re-check N-3 / MINOR-2: the decide and withdraw services always pass the **session user** as `decided_by` and as the audit `actor_id` (a body or header naming another user is ignored; a test spies on the SQL parameters and checks both equal the session user for APPROVE, REJECT and WITHDRAW); the save and batch services pass the session user as `proposed_by` / `recorded_by` and audit actor; the stored audit `actor_role` equals the user's role (read back); the `session_id` passed on audits and batches is always the session user's own (3b N-2; the database refuses another user's session).

### 13.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Recipes list filters, chips and paging; the item form's WIP warning (PKQ-72); the editor: picker, units, base preview, duplicate flag, copy with multiplier, "uses no stock", reason required, Save vs "Send for approval" from `save_mode`, waiting banner (Owner / proposer / others), 409 handling (changed, pending, unchanged), cost panel present / absent by permission; history and compare; approvals queue and review dialog (fresh read on open, decision with the P1a headers, already-decided message), departments column, select, create-and-link (second call failing); batch screen on a 360 px viewport: tiles, keypad, unit toggle, one key per form and retry with the same key, success with "Send to department" prefilling the transfer dialog, reverse dialog and its errors; ledger labels; the notification row rendering.

### 13.4 Speed (ADR-0021 D-03; QA states the data volume)

| What | Target | Measured here (database part, 2.6) |
|---|---|---|
| Recipe list page / search / header counts | API < 200 ms (95 %) | p95 5.2 / 2.8 / 2.8 ms with 703 targets, 580 recipes |
| Recipe detail with cost | < 200 ms | p95 3.0 ms with 20 000 purchase records |
| Save a recipe change (10 lines) / propose / approve | save on screen < 300 ms | p95 9.9 / 11.4 / 3.6 ms |
| Batch entry | < 200 ms (plan PRD-0 acceptance 6) | p95 5.5 ms |
| Batch list (today, one kitchen) | < 200 ms | p95 2.2 ms |
| Approval notification reaching the Owner's open screen | < 1 s | P1a path unchanged (measured P1a: ≈ 20 ms commit → stream) |
| First screen of the batch page on a phone, warm cache | < 2 s | one request (`batch-items`) + the list |

QA repeats them through the API with the same volume (2.6: 300 stock items with packs, 20 000 purchase records, 200 menu items × 3 sizes, 100 add-ons, 580 recipes × 3 versions × 8 lines, 40 waiting changes; the backend agent adds the generator as `backend/scripts/perf/rcp1-volume.sql`) and on the restaurant PC.

---

## 14. Parallel build split

All agents work from this file only; a shape change needs the Master. Migration number `202612160030`; **merge order and renumbering (M-3):** POS-4 `202612150010`, POS-5 `202612160010`, RCP-1 `202612160030`, PUR-1 `202612170010`; whichever slice lands second renumbers its migration above main's highest at merge time and re-runs its migration tests; `--check-order false` is never used (2.2).

**Backend (`feat/rcp-1-be`)**
- B-1. Migration = 2.2 verbatim; grants 2.3 appended to `scripts/runtime-grants.sql`; `npm run db:reference` regenerated.
- B-2. Identity: catalog codes, groups, labels, `requires`, `owner_only` for `recipe.approve` (4.1); `KITCHEN_STARTING_CODES` + `production.batch.view` only (m-1); update the expectations listed in 13.2 item 18. No user, scope or notification-worker change (PKQ-73).
- B-3. Actor rows (M-1): one helper `readActor(client, auth)` (role, active, branch, main kitchen, `FOR SHARE`) used by every recipe and batch write; the services decide with it and never with the session's role label; the database stamps the same. The free-text rules (8.1) in `inventory/domain/recipe.ts` / `production.ts`, re-applied in the facts schema (RP-16).
- B-4. Recipes: `inventory/domain/recipe.ts` (zod bodies, shapes 8.2, diff), `recipe-events.ts` (facts schemas), `application/recipe-service.ts`, `recipe-repository.ts`, `persistence/pg-recipe-repository.ts` (2.4 order; list / summary / detail / history / review / queue SQL; cost lateral join of 5.5), `recipe-audit.ts`, `location-read-contract.ts`; routes `api/recipe-routes.ts` (8.3, 8.4, `GET /api/inventory/recipe-rates`); the action route in `notifications/api/action-audit.ts`; templates (recipients: the branch's active Owners), allow-list and `lockScreenText` in `notifications/`; no token minting.
- B-5. Batches: `domain/production.ts`, `application/production-service.ts`, `persistence/pg-production-repository.ts` (2.4 order, `lockStockPair`, `appendStockMovementAudit`), `production-audit.ts`, `api/production-routes.ts` (8.8); ledger list: the two types and the PB join.
- B-6. POS: `DepartmentRow.stock_location_id`, the PATCH field and checks through `location-read-contract.ts` (8.6, incl. `DEPARTMENT_LOCATION_DAY_OPEN`), `menu_audit`; the item edit maps `ITEM_IN_ACTIVE_RECIPE` (M-2); `stock-location-service` deactivation maps `LOCATION_LINKED_TO_DEPARTMENT`.
- B-7. The POS-6 interface file is **not** created (9 is the spec); `MODULE-BOUNDARIES.md` is updated by the Master (16).
- B-8. Tests of 13.1 / 13.2; RCP-1's values in the shared values test (PUR-1 14.1 item 2, whichever of the two lands second adds the other's); speed run with the volume script; `typecheck`, `lint`, `test`.

**Frontend (`feat/rcp-1-fe`)** — owns `src/features/recipes/**`, `src/features/stock/batches/**` and the listed changes in `pos/setup`, `items` (warning), `stock/ledger`, `stock/transfers` (prefill prop only), `notifications`, nav / routes, `src/test/permissions.ts`.
- F-1. Types 8.2, `api.ts`, messages (English + Urdu labels for the batch screen).
- F-2. Screens 12.1 – 12.7.
- F-3. Tests 13.3; `typecheck`, `lint`, `test`, `build`; screenshots at 1366 × 768 (recipes, approvals, departments) and 360 × 640 (batches) for the Master.

**Stubs until the backend is merged:** `fetch-routes.ts` typed fixtures for every route of 8; notifications with the existing test helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md. **Security / Review design check before build:** done on 7616c98 (**FAIL**, 4 MAJOR); every finding applied in this revision (18); Security re-checks this revision before build. Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---
## 15. Open points (each with the default used in this contract)

**Owner questions:** none open. RQ-1 … RQ-6 of revision 1 were asked in the question form of 2026-12-13 and answered (RQ-1 = PKQ-26, RQ-2 = PKQ-72, RQ-3 = PKQ-73, RQ-4 = PKQ-74, RQ-5 = PKQ-75, RQ-6 = PKQ-76; 17).

**Technical / Master points:**

| # | Point | Default used | Who |
|---|---|---|---|
| RP-1 | Department locations are `KITCHEN` locations, one per department, unique both ways | 6.1, 6.2 (plan DEFAULT confirmed) | Master |
| RP-2 | STATION screens get no location link; each department has a screen login and a Kitchen login | 6.3 | Master / Security |
| RP-3 | The department link (POS column) and Inventory's location read contract are brought forward from POS-6 into RCP-1 | 6.2; MODULE-BOUNDARIES note (16) | Master |
| RP-4 | Recipe lines: any item type, base unit or pack, one line per item, 0 … 40 lines, "uses no stock" = zero lines counted as having a recipe | 5.1 | Master |
| RP-5 | Versions take effect at the save / approval moment; no future dates; a reason for every change after the first | 5.2, 3.5 | Master |
| RP-6 | While a change waits, nobody saves another change of that recipe; the Owner decides first | 3.9 | Master |
| RP-7 | Identical changes refused | 3.10 | Master |
| RP-8 | Copy between sizes in the browser (no endpoint); multiplier | 5.4 | Master |
| RP-9 | Cost preview only with `purchase.view`; last purchase rate (any supplier / brand / pack) ÷ pack factor; WIP "no price"; never stored | 5.5 | Master (the owner may want "average of last 3" later) |
| RP-10 | Add-ons are not counted as "missing" in the header | 5.6 | Master |
| RP-11 | Item switch-off and base-unit change blocked while the item is used by a recipe in force or waiting (M-2) | 3.13 | Master |
| RP-12 | Batch only for WIP items, only at a KITCHEN location (not a store or freezer), a Kitchen login only at its main kitchen, 0 < quantity ≤ 100 000 | 7.1 | Master |
| RP-13 | Kitchen role starts with `production.batch.view` only; "Record batches" and `transfer.send` per person by the Owner (m-1) | 4.1 | Master |
| RP-14 | A reversal never goes below zero: record the correct batch first | 7.3 | Master |
| RP-15 | No new live type; no batch notifications | 10 | Master |
| ~~RP-16~~ | The proposer's note in the in-app approval payload | **Resolved:** accepted by the Security design review under the conditions written in 10 | Security (done) |
| RP-17 | POS-6: in Ready's transaction (recommended) or outbox; same item from size and add-on summed; `STATION` added (relative) to the movement audit roles; the sale-actor check (9 rule 8). **Decided (Master, 2026-12-13, re-check MINOR-5):** a take-back of Ready is refused when a spare exists for a cancellation line of the line or a spare use exists for (line, current `ready_seq`) — in POS-5's order-line guard (revision 3, 93afc9b); Inventory relies on it | 9 rules 3, 8 | POS-6 Architect (the take-back part: done in POS-5) |
| RP-18 | The existing seed-list and applied-migration tests change with this migration; the P1a migration-proof test needs a larger timeout | 2.6, 13.2 item 18 | Backend |
| RP-19 | **Wider gap (out of scope):** changing an item's base unit when the item already has stock movements re-reads every balance, count and transfer quantity in the new unit (existing Inventory behaviour; RCP-1 only blocks it for items in recipes, M-2) | not changed here | **Master** (a later Inventory fix: refuse a base-unit change once the item has a ledger entry, or convert with a factor). **Also for the backlog (re-check N-2):** renaming a `uom_master` row or changing its `unit_type` re-labels every stored quantity in that unit (recipes, batches, ledger) — the same kind of gap; out of scope here |
| RP-20 | A department-link change committing in the same instant as a business-day start is not serialised (2.4); POS-6's day-close report lists the day's link changes, first links and item department moves (m-6, MINOR-3). **Accepted as is** by the re-check (N-1) | 2.4, 9 rule 10 | POS-6 |

---

## 16. Documents the Master updates on merge

- **Plan** `pos-kds-purchaser-plan.md`: B.10 rows PKQ-26 and PKQ-72 … PKQ-76 (recorded in this commit, exact form text); R-87 (approval as CONFIRMED by PKQ-26; no setting), R-111 (PRD-0 details), B.8 design point (answered: KITCHEN locations, one Kitchen login per department location, no STATION link); **the RCP-1 section's "Out of scope: … the approval flow for changes, until PKQ-26 is answered" is superseded** — PKQ-26 is answered and the flow is in RCP-1 (review n-4); C.0.4 tables (two recipe notifications, no new live type); R-88 as changed by POS-5 revision 2 (no reversal for a cancellation; spares).
- **MODULE-BOUNDARIES.md**: Inventory — recipes built (tables), batch entry built, the location read contract offered to POS from RCP-1 (not POS-6); POS — owns `pos_department.stock_location_id` and the view `pos_menu_recipe_target` (the menu read contract); no Identity change.
- **ADR-0019** update: D-02 unchanged and confirmed for department locations (PKQ-73); Q-046 extended to the batch entry, checked from the user row (3.19).
- **ADR-0018** note: `PRODUCTION_REVERSAL` follows "everywhere else" (never below zero).
- **notifications-p1a-contract.md**: the two recipe event types, the entity type `RECIPE_CHANGE`, the payload allow-list and the RP-16 conditions (10).
- **OWNER-QUESTIONS.md** and the requirements (`inventory-module.md` §9, D-11): PKQ-26, PKQ-72 … PKQ-76 answered (recorded in this commit).
- **The shared values test** (PUR-1 14.1 item 2): RCP-1's values (14 B-8).
- **docs/reference/** regenerated by the backend (`npm run db:reference`, error codes, permissions).

---

## 17. Owner answers 2026-12-13

Question form of 2026-12-13; the questions and options were exactly those of revision 1's section 15 (RQ-1 … RQ-6). Recorded as the question, the option he picked and that option's description line (where it had one); only these texts are CONFIRMED. Numbers given by the Master (main already uses PKQ up to 65; POS-5 used colliding labels).

| Number | Question (Roman Urdu, as shown) | Picked option — its description | Effect here (CONFIRMED part; the rest is the Master's DEFAULT) |
|---|---|---|---|
| **PKQ-26** (was RQ-1) | "Shuru ki saari recipes Owner / Manager daalenge, un par manzoori nahi chahiye. Us ke baad agar koi recipe badle (miqdar ya cheez), to kya woh Owner ki manzoori ke baad hi lagu ho?" | "Haan, Owner ke ilawa har tabdeeli Owner ki manzoori se (Recommended)" — "Manager / kitchen head badle to Owner ko app mein notification; Approve tak purani recipe chalti rahe. Har tabdeeli ka record; purani sale purani recipe par." | 5.3, 3.7, 3.8. Master: the `MANAGER_DIRECT` setting and its table are **dropped** (the owner chose; fewer attack paths; a small migration can add it later if he changes his mind) |
| **PKQ-72** (was RQ-2) | "Jo tayyar cheez (jaise marinated chicken) 'kitchen ko bhejne ke liye manzoori chahiye' wali hai, us ka batch kaun likh sake?" | "Tayyar cheezon par yeh nishaan na lagayen; batch Upper Kitchen ka banda likhe (Recommended)" — "Kachi cheez (chicken) store se manzoori ke saath hi aati hai; tayyar cheez ka batch kitchen hi likhta hai." | The item-form warning (12.7). Master: the database rule — a batch of a WIP item still marked only by Owner / Manager — stays as the safe backstop (3.19) |
| **PKQ-73** (was RQ-3) | "Pizza, Biryani wagera ki stock jagah par maal ki demand aur receive kaun kare?" | "Har department ka apna login" (not the recommendation) | 6.3: each department's location is served by its own Kitchen-role login whose main kitchen is that location. Master: the extra-kitchens feature (`app_user_kitchen_location`, the scope and notification changes, the picker UI) is **dropped** from RCP-1 |
| **PKQ-74** (was RQ-4) | "Recipe ki tabdeeli manzoor / na-manzoor hone par badalne wale ko notification jaye?" | "Nahi, woh recipe screen par dekh le (Recommended for now)" | No notification to the proposer; "My changes" (12.3) |
| **PKQ-75** (was RQ-5) | "Saare menu ki recipes ek ek kar ke screen par likhni hain, ya Excel file se ek saath daalne ka tareeqa bhi chahiye?" | "Screen par, 'copy from size' ke saath (Recommended)" | Screen entry with "Copy from…" (5.4); no RCP-1b import now |
| **PKQ-76** (was RQ-6) | "Upper Kitchen ka banda galat batch kitni der tak khud wapas le sake?" | "Usi din tak; baad mein Manager / Owner (Recommended)" | 7.3; database `BATCH_REVERSAL_DAY_PASSED` from the user row |

---

## 18. Security design review of 7616c98 — how each finding is applied

The review (**FAIL**, 4 MAJOR) of revision 1 (commit 7616c98). Each finding, what changed, and where it is tested (2.6 revision 2: `rcp1arch_*`; case names as in the check list).

| Finding | Applied in this revision | Where | Tested |
|---|---|---|---|
| **M-1** the database never checked role labels against `app_user` | `inventory_actor_role(user, branch)` reads the user row `FOR SHARE` and refuses unknown, inactive, other-branch and STATION users (`ACTOR_INVALID`); the version insert trigger **stamps** `proposed_role`; PENDING → ACTIVE / REJECTED only by an **active Owner of the branch** (`RECIPE_DECIDER_NOT_OWNER`), `decided_role` stamped; WITHDRAWN only by the proposer, role stamped from his row; batches stamp `recorded_role` and refuse an item that needs kitchen approval unless the recorder is Owner / Manager; no grant on the role columns; the services read the same row (8.1, B-3); lock order adds the user row `FOR SHARE` (2.4). The setting part disappears with `MANAGER_DIRECT` | 2.2 parts 2, 3, 6; 2.3; 2.4; 3.7, 3.8, 3.19; 5.3 | M-1 cases (forged labels as owner, labels named by the runtime, inactive / other-branch / STATION / unknown users, Manager / Kitchen / inactive-Owner deciders, read-backs); race C11 (a Manager switched off while proposing) |
| **M-2** a base-unit change silently rescaled recipes | `item_master_recipe_in_force` also fires `WHEN OLD.base_uom_id IS DISTINCT FROM NEW.base_uom_id` → `ITEM_IN_ACTIVE_RECIPE` (409 on the item edit); `menu_recipe_line.base_uom_id` (and `production_batch.base_uom_id`) stamped; the line trigger reads the item `FOR SHARE`. The wider gap (a base-unit change of an item with stock movements) is recorded for the Master as out of scope (RP-19) | 2.2 part 3; 3.3, 3.13; 1.2; 15 RP-19 | M-2 cases (refused, allowed for an item in no recipe, read-back); race C12 |
| **M-3** fixed role CHECK lists collide with PUR-1 `202612170010` | the non-audit role CHECKs are replaced by stamping (M-1) + `role <> 'STATION'` (named `*_not_station`); the two audit `actor_role` lists are built from `app_user_role_check` at run time (minus STATION) and named `*_actor_role_check`; the stock-movement type list and the three notification entity lists are widened **relative** to their current definition (Down removes only RCP-1's values); the shape CHECK is re-written only after an expected-text check; 2.2's intro and 14 state the order POS-4 `202612150010`, POS-5 `202612160010`, RCP-1 `202612160030`, PUR-1 `202612170010`, "whichever lands second renumbers above main's highest", never `--check-order false`; RCP-1's values go into the shared values test | 2.2 parts 0, 5, 7, 8, Down; 2.2 intro; 14; 13.2 item 22 | both merge orders with the real POS-4, POS-5 rev 2 and PUR-1 rev 2 SQL (2.6): lists, Down of each slice, Up again; happy paths, 128 checks and 12 races on the full stack; M-3 list and name cases |
| **M-4** the POS-6 interface did not match POS-5 revision 2 | 9 rewritten: `fromSpare` input and FROM_SPARE result (a linked consumption with no movement); no reversal for any cancellation (`reverseCancelled` only as a reserved shape, not built, because POS-5 revision 2 never reverses a cancel); a consumption handed to a spare is never reversed; a wasted spare writes nothing (its consumption stands, flagged as wastage in the report); (c) at most one un-reversed consumption per order line (partial unique index); (d) the take-back reversal uses the consumption's stored location and movements; (e) location and items `FOR SHARE` before the pair locks; (f) a reversal is never refused because the item or location is inactive now | 9; 1.1, 1.2 | — (interface; POS-6 builds and tests it) |
| **m-1** Kitchen seeded with `production.batch.record` | Kitchen seeded with `production.batch.view` only; the Owner grants "Record batches" to the Upper Kitchen login; database backstop: a KITCHEN-role batch only at the user's main kitchen (`BATCH_NOT_YOUR_KITCHEN`) | 2.2 parts 6, 9; 4.1, 4.2; 7.1 | m-1 cases |
| **m-2** a reversal re-read the pack | the reversal copies the batch's `conversion_factor`, `quantity_base` and `base_uom_id` and skips the pack's active / factor checks (and the item / kitchen active checks) | 2.2 part 6; 7.3; 3.17 | m-2 case (factor changed to 12 and pack switched off: the stored 20 taken back) |
| **m-3** free text without a database CHECK | `menu_recipe_version_plain_text` and `production_batch_plain_text` refuse controls, U+2028 / 2029, U+061C, U+202A – 202E, U+2066 – 2069 (the PUR-1 set); the API applies the full POS text rules (8.1) | 2.2 parts 3, 6; 8.1; 3.21 | m-3 cases (refused characters, Urdu with RLM / ZWNJ allowed) |
| **m-4**, **m-5** (both about the extra-kitchens feature) | **removed with the feature** (PKQ-73: one Kitchen login per department location; Master decision) — nothing left to fix | 6.3, 17 | — |
| **m-6** a department's location could change mid-day | an existing link is not changed or cleared while a business day of the branch is OPEN (`DEPARTMENT_LOCATION_DAY_OPEN`; a first link any time); the day-close report of POS-6 lists the day's link changes (POS-6 note; the narrow day-start window is stated) | 2.2 part 4; 2.4; 3.14; 8.6; 9 rule 10; 15 RP-20 | m-6 cases (clear and move refused with an open day; first link and no-day change allowed) |
| **m-7** shared lists in POS-5 and the values test | POS-5 revision 2 now widens relative (done there); `RECIPE_CHANGE` and the production types go into the shared values test | 2.2 intro; 14 B-8; 13.2 item 22 | merge-order run (2.6) |
| **n-1** REPLACED without a successor surfaced as a 500; sales attribution | `RECIPE_NO_SUCCESSOR` (deferred) maps to `409 RECIPE_CHANGED`; POS-6 attributes sales by recipe version id | 2.4 Decide; 8.3 mapping; 3.11; 9 rule 1 | "replace the version in force with no successor" case |
| **n-2** (about `MANAGER_DIRECT`) | skipped: the setting is dropped (PKQ-26) | — | — |
| **n-3** | disappears with the dropped features | — | — |
| **n-4** the plan still said "approval flow out of scope until PKQ-26" | recorded in 16 as superseded (PKQ-26 answered) | 16 | — (documents) |
| **RP-16** the proposer's note in the approval payload | accepted by Security under conditions, all written into 10: POS text rules on input (controls, U+2028 / 2029, U+2800, format / default-ignorable except U+200C – U+200F refused; U+FE0E / FE0F stripped; trimmed; 3 … 300), the facts schema re-applies them, the database CHECK (m-3), the note only in the NEED payload allow-list (never title, body, `lockScreenText`, push, resolve facts or live), rendered as a plain text node with `dir="auto"`, recipients only the branch's active Owners | 10, 8.1, 3.21 | m-3 cases (database part); unit tests listed in 13.2 item 20 |
| re-run | the existing integration tests with revision 2's migration and grants in place (14 files incl. `item`, `uom-brand-pack`): 282 passed, 8 failed — 5 seed lists (as revision 1), 2 applied-migration name lists (`item-postgres` line 67, `uom-brand-pack-postgres` line 513), 1 timeout of `notifications-p1a` "migration proof" under the parallel run (passes when the file runs alone: 34 / 34). All expected; the backend updates them (13.2 item 18) | 2.6, 13.2 | — |

---

## 19. Re-check of 3faa6fa — how each note is applied

The Security re-check of revision 2 (commit 3faa6fa): **PASS WITH NOTES — all old findings fixed.** Each note, the Master's decision and how this revision applies it (2.6 revision 3: `rcp1arch_*`, case names as in the check list).

| Note | Master's decision → applied in revision 3 | Where | Tested |
|---|---|---|---|
| **MINOR-1** the value-list helpers could drop or corrupt values (`O'X` read as `X`, `''` dropped, the column not compared, the CHECK found by schema and not by table) | `pg_temp.rcp1_list_values(p_table, p_con, p_col)` replaced by the reviewer's version: found by `conrelid = p_table::regclass` and name; values read with `'((?:[^']\|'')*)'::text` and un-doubled; refused unless the definition equals the re-rendered `CHECK ((col = ANY (ARRAY[…])))` of `p_col`. `rcp1_widen` calls it with (table, con, col); `rcp1_narrow` (Down) reuses the same function (defined again in Down, byte-identical), filters `p_remove` and raises if nothing would remain; part 7 calls `rcp1_list_values('app_user', 'app_user_role_check', 'role')`. **One addition:** PostgreSQL prints a one-value IN list as `CHECK ((col = 'v'::text))`, which the strict comparison would refuse, so the re-rendering uses that form when exactly one value is read (still an exact comparison; a narrow down to one value can be read again later) | 2.2 parts 0, 7, Down | 24 helper checks (2.6 revision 3): quotes, `''`, `-`, spaces, commas, duplicate constraint names on two tables, wrong column → raise, non-lists, integer / varchar lists, widen / narrow round trips, one-value list |
| **MINOR-2** the audits' `actor_role` / `actor_id` came from the caller | BEFORE INSERT triggers `menu_recipe_audit_stamp` and `production_audit_stamp`: `NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id)`; `production_audit.actor_id` must be the batch's `recorded_by`; `menu_recipe_audit.actor_id` must be the version's `proposed_by` (PROPOSE, ACTIVATE, WITHDRAW) or `decided_by` (APPROVE, REJECT) → else `AUDIT_ACTOR_MISMATCH`; the action must fit the version (PROPOSE / APPROVE only for a version that needs approval, ACTIVATE only for one that did not, APPROVE only once ACTIVE / REPLACED, REJECT only REJECTED, WITHDRAW only WITHDRAWN) or the batch's kind, and recipe / branch must be the version's → else `AUDIT_ACTION_MISMATCH`; `actor_role` dropped from both INSERT grants | 2.2 parts 3, 6, Down; 2.3; 2.1; 2.4; 3.23; 11 | MINOR-2 cases (16) and H5b |
| **MINOR-3** an item moved to another department mid-day | no database block. 9 rule 10: a department's consumptions use one location per day; an item's consumptions follow the item's department at Ready time and store the location used; POS-6's day-close report lists first links and item department moves (`menu_audit`) beside link changes; the department-location report groups by the location stored on each consumption | 9 rule 10; 15 RP-20 | — (POS-6 builds it) |
| **MINOR-4** `fromSpare` and the sale actor | `fromSpare = { spareId, sourceOrderLineId }`; Inventory resolves the single un-reversed consumption of that line through the partial unique index; the source may be any consumption kind of the same branch and size (DEDUCTED, FROM_SPARE, NO_RECIPE, NO_LOCATION); FROM_SPARE never moves stock; a take-back marks FROM_SPARE / NO_RECIPE / NO_LOCATION consumptions reversed with 0 movements; a **separate sale-actor check** for POS-6 allows STATION, CASHIER, MANAGER and OWNER (the roles that act in POS); `inventory_actor_role` stays for recipes and batches | 9 interface, rules 3, 8 | — (interface; POS-6 builds and tests it) |
| **MINOR-5** RP-17 | **Decided (Master):** a take-back of Ready (READY → NEW) is refused when a `pos_spare` exists for a cancellation line of this line or a `pos_spare_use` exists for (line, current `ready_seq`). It belongs to POS-5's order-line guard — done there in POS-5 revision 3 (93afc9b, migration `202612160010`, its guard "A Ready is not taken back once its food became a spare or came from one"); 9 states the rule and that Inventory relies on it | 9 rule 3; 15 RP-17 | the POS-5 migration with the guard is the one used in the merge-order run (2.6) |
| **MINOR-6** who reverses an Owner / Manager batch | adopted as **DEFAULT**: in the REVERSAL branch of the batch trigger, a reverser who is not Owner / Manager is refused `BATCH_REVERSAL_OWNER_MANAGER_ONLY` (API 403) when the original was recorded by an Owner / Manager or the item needs kitchen approval (now); `can_reverse` false for him | 2.2 part 6; 2.1; 2.4; 3.17; 4.2; 7.3; 8.8; 8.9; 12.6; 13.2 item 14 | MINOR-6 cases (4 refused, 3 allowed) |
| **N-1** RP-20 | accepted as is (note only) | 15 RP-20 | — |
| **N-2** `uom_master` | the rename / `unit_type` change of a unit added to the RP-19 out-of-scope note for the Master's backlog | 15 RP-19 | — |
| **N-3** `decided_by` from the session | 13.2 item 23: the decide / withdraw services always pass the session user as `decided_by` and audit actor (SQL parameters spied); save and batch the same for `proposed_by` / `recorded_by` | 13.2 item 23; 2.4 | backend test (to be built) |
| **N-4** approval screen quantities | the review dialog shows each line's **stored** `quantity_base` (and stored base unit), never recomputed from the pack's current factor | 12.4 | frontend test (to be built) |
| **N-5** C11a / C11b and C1 | the re-check confirmed that these races behave as stated (note only, nothing to change) | 2.6 | — |
| **N-6** PURCHASER in 4.2 | added — as a **column** (4.2's roles are its columns, actions its rows): acts only where granted, no code by default, a change always waits, never approves, MINOR-6 applies | 4.2 | — |
| merge | main 06be95f (POS-4 on main) merged into `feat/rcp-1` (normal merge; documents: main's text first, RCP-1's PKQ-26 / PKQ-72 … 76 rows added; the handoff files keep main's) | — | every SQL check re-run on that base (2.6) |

**Revision 3b — re-check of 1a23e6e** (**PASS WITH NOTES**; the deviations of revision 3 accepted: (a) the one-value list form of MINOR-1, (b) the extra `AUDIT_ACTION_MISMATCH` checks of MINOR-2, (c) the sale-actor reading of MINOR-4, now replaced by 3b N-3).

| Note | Applied in revision 3b | Where | Tested |
|---|---|---|---|
| **3b N-1** duplicate audit rows | `CREATE UNIQUE INDEX menu_recipe_audit_one_per_action ON menu_recipe_audit (version_id, action)`; `CREATE UNIQUE INDEX production_audit_one_per_batch ON production_audit (batch_id)` — the latter **replaces** the plain `production_audit_batch_idx` (same column; the unique index serves the lookups) | 2.2 parts 3, 6; 2.1 | 3b N-1 cases |
| **3b N-2** a session of another user | both audit stamp triggers: a `session_id` given must be a `user_session` of `actor_id` → else `AUDIT_ACTOR_MISMATCH`; the `production_batch` insert trigger: of `recorded_by` → else `ACTOR_INVALID`. `menu_recipe_version` has **no** `session_id` column (its session is on its audit row, which is checked), so its insert trigger needs no change | 2.2 parts 3, 6; 2.1; 13.2 item 23 | 3b N-2 cases (another user's session and an unknown session refused on audits, batches and a reversal; the own session allowed) |
| **3b N-3** the sale actor | 9 rule 8: POS-6's sale-actor check accepts any active user of the branch whose effective permissions allow the action (Ready / Done, handover), stamps his role; `stock_movement_audit_actor_role_check` must hold every role that can act (POS-6 note) | 9 rule 8 | — (POS-6) |
| **3b N-4** helper inputs | `rcp1_widen` raises on a NULL / empty array or a NULL value; `rcp1_narrow` raises on a NULL / empty array, a NULL value or a value the list does not hold | 2.2 parts 0, Down | helper checks 25 … 31 |
| **3b N-5** the missing row | the first re-check's N-5 (C11a / C11b and C1 behave as stated) added above as a note | 19 | — |

## 20. Integration notes (feat/rcp-1, 2026-12-13)

**Merges.** `feat/rcp-1` already held main 06be95f (merge eef0b08). `feat/rcp-1-be` (d5943d1) and then `feat/rcp-1-fe` (3655135) were merged with normal merges; neither merge had a conflict (the frontend branch started at 1a23e6e and changed no file that revision 3b or the backend changed).

**Master-agreed shape additions, now used by the frontend** (8.2, 8.8):

| Addition | Frontend type | Where it shows |
|---|---|---|
| ledger row `batch_number: string \| null` (always sent) | `StockMovementRow.batch_number: string \| null` (was optional) | Stock ledger: a `PRODUCTION_OUTPUT` / `PRODUCTION_REVERSAL` row names its batch as a link `/stock/batches?kitchen=<location_id>&date=<Karachi date of the movement>&batch=<PB-…>`. The Batches page opens that kitchen (Owner / Manager / Store Keeper chip; not remembered on the device; a Kitchen login always sees his own), that day (Owner / Manager; others see today, 12.6) and marks the row (`aria-current`). A batch's `business_date` is the Karachi date of its insert (migration 202612160030), so the movement's Karachi date is the batch's day. |
| `RecipeChangeRow.decided_by_name`, `decision_note` | added to `RecipeChangeRow` in `src/features/recipes/types.ts` (contract text copied) | My changes (12.3) and the Decided view of Recipe approvals: "Approved by …" / "Rejected by …: note" under the change (plain text node, `dir="auto"`); nothing for Waiting / Withdrawn rows. |

**Every frontend call checked against the real routes** (zod schemas and services of the merged backend):

| Route | Frontend | Result |
|---|---|---|
| `GET /api/inventory/recipes` | `listRecipes` — `kind`, `state`, `department_id`, `active=false` only when "Show switched-off items" is ticked, `search`, `limit`, `cursor` | matches (`active=false` lists only switched-off rows, as the backend defines) |
| `GET …/recipes/summary`, `GET …/recipes/:targetId`, `GET …/recipes/:targetId/versions` | `getRecipeSummary`, `getRecipe`, `listRecipeVersions` (`limit`, `cursor`) | match |
| `PUT …/recipes/:targetId` | `saveRecipe` with `Idempotency-Key`; body `base_version_id`, `lines[]{item_id, pack_variant_id, quantity}`, `uses_no_stock`, `change_note` | matches; error `line` / `lines` read **from 0** (backend decision kept) |
| `GET …/recipe-versions/:id`, `POST …/decision`, `POST …/withdraw` | `getRecipeReview`, `decideRecipeChange` (`decision`, `note`; P1a headers from a notification), `withdrawRecipeChange` (`{}`) | match |
| `GET …/recipe-changes` | `listRecipeChanges` — `status`, `mine=true` (never `mine=false`), `limit`, `cursor` | matches the scoping (recipe.approve all; recipe.manage only own) |
| `GET …/recipe-rates` | `getRecipeRates` only when the caller holds `purchase.view` (route needs recipe.view + purchase.view; 403 otherwise — kept) | matches |
| `GET …/pack-variants?item_id&active=true` | `listItemPacks` | matches |
| `POST …/batches`, `POST …/batches/:id/reverse`, `GET …/batches`, `GET …/batch-items` | `recordBatch` (no `location_id` for a Kitchen login), `reverseBatch`, `listBatches` (`location_id` only for non-Kitchen, `date_from` / `date_to` default today, `item_id`, `limit`, `cursor`), `listBatchItems` | match (batch list defaults kept) |
| `GET /api/inventory/stock/movements` | the type filter sends `movement_type` (backend name kept) | matches |
| `PATCH /api/pos/departments/:id` | `updatePlace('departments', …, { stock_location_id })` | matches; `DEPARTMENT_LOCATION_DAY_OPEN` and the other 8.6 codes have plain texts |

Backend decisions kept as built: ledger filter `movement_type`; `save_mode` null while a change waits (the editor shows the waiting banner, no form); line index from 0; an Owner deciding his own change → 403 (unreachable from the screens: an Owner's save is DIRECT); recipe-rates needs recipe.view + purchase.view; recipe-changes scoping; a WIP line shows "no price" (no purchase rate for WIP); batch list defaults (today; a Kitchen login his own kitchen). Every error code the recipe, batch and department screens map exists in the backend.

**Mismatches fixed on integration (frontend side):** (1) `batch_number` typed optional and the ledger link opened the batch list without kitchen or day → typed as always sent and the link carries kitchen, day and batch; (2) `RecipeChangeRow` lacked the two decision fields and My changes said "who decided comes with the review" → typed and shown on the row; (3) found in the end-to-end run, not a contract point: on a 390 px phone the batch error line with its code suffix ("403 · APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY") is one long word and widened the page to 413 px → the text now wraps (`overflow-wrap: anywhere`, also in the reversal dialog). No backend change.

**End to end on the built app** (fresh `_test` database, migrations, `runtime-grants.sql` for a separate runtime login, Owner from `npm run user:create-owner`, `npm run demo:load`, built frontend served by the backend; Playwright, Chromium): Owner adds a Manager, an Upper Kitchen login and a Pizza Kitchen login and grants the Upper Kitchen login "Record batches" (and "Send a transfer", 7.4); links Pizza → Pizza Kitchen and Karahi → Lower Kitchen; with a business day open a link change is refused (`DEPARTMENT_LOCATION_DAY_OPEN`); Owner enters Tikka Pizza · Large (DIRECT, v1, cost Rs 213 + 1 line without price) and copies it to Medium × 0.75; Manager (purchase.view blocked by the Owner: no cost column, recipe-rates 403) changes Large → waits (`save_mode` null); after a new cheese price the Owner's review shows today's figures and he approves; a Medium change is rejected with a note; the Manager's My changes shows "Approved by Imran Owner" and "Rejected by Imran Owner: Too much cheese for Medium"; changing the base unit of an item in a recipe is refused (`ITEM_IN_ACTIVE_RECIPE`); at 390 × 844 the Upper Kitchen login records 2 trays of 10 dough balls, sends them to Pizza Kitchen from the prefilled transfer dialog (received by the Pizza Kitchen login), reverses a wrong batch the same day; an approval item is refused for him (`APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`); a batch moved to the day before (test harness, `session_replication_role = replica`, as the backend tests do) is refused for him (`BATCH_REVERSAL_DAY_PASSED`, `can_reverse` false) and reversed by the Owner from the ledger link; reversing a batch whose stock already left answers `REVERSAL_WOULD_GO_NEGATIVE` without a balance (no stock.view).

## 21. Build review fixes (feat/rcp-1, 2026-12-13)

Independent Security review: PASS WITH NOTES; independent QA: PASS WITH NOTES (both on 05d1813). Every note is fixed on `feat/rcp-1` as below (Master decisions included); no shape of 8.2 changed, no new dependency.

| Finding | Fix | Files | Tests |
|---|---|---|---|
| **Security MINOR-1** — the department link checks were skipped when the department is or becomes inactive (an inactive department could be linked to a STORE / FREEZER location, an unknown id gave a 500) | API: a new or changed link (`stock_location_id` not null) is always read through `readLocationForDepartmentLink` (`404 LOCATION_NOT_FOUND`), checked KITCHEN (`409 DEPARTMENT_LOCATION_NOT_KITCHEN`) and free (`409 DEPARTMENT_LOCATION_TAKEN`); the location must be active only when the department is (or is being switched) active (`409 LOCATION_INACTIVE`); switching a linked department on re-checks its location. Trigger `pos_check_department_stock_location` (2.2 and the migration changed **identically**): the type is checked on every insert or changed link whatever `NEW.active`; the active check stays for an active department (a new link or switching it on). A foreign-key refusal on (location, branch) (`23503`, `pos_department_stock_location`) maps to `404 LOCATION_NOT_FOUND`. | `backend/src/pos/persistence/setup-store.ts`, `backend/migrations/202612160030_inventory_recipes_production.sql`, 2.2 here | `production-postgres.test.ts` "build review MINOR-1": an inactive department with STORE / FREEZER (409), unknown / other-branch (404), taken (409) — with and without `active: true` in the same PATCH, never 500; an inactive department may hold a switched-off KITCHEN location but cannot be switched on (`LOCATION_INACTIVE`); the trigger refuses a FREEZER for an inactive department as owner; the 23503 maps to 404. `rcp1-db-postgres.test.ts` (with Down / Up) re-run |
| **Security Nit-1** — recipe reads did not read the caller's user row | list, summary, versions, changes and rates call `readActor` like detail, review and the writes | `backend/src/inventory/persistence/pg-recipe-repository.ts` | `rcp1-domain.test.ts`: each of the seven reads stops at the user row (403) before its own query |
| **Security Nit-2** — the link needed only `pos.setup` | a department PATCH whose body carries `stock_location_id` (a link, a change or `null`) also needs `location.view` (`403 FORBIDDEN`); 4.1 and 8.6 updated | `backend/src/pos/application/setup-service.ts` | `production-postgres.test.ts` "build review Nit-2" |
| **QA M1** — the editor showed a pack line at the pack's current factor and a save silently re-based it | the version's pack lines keep their stored factor and base quantity; while the line is untouched and the pack's factor differs, the base column shows the stored base and the line says "Pack changed since this version (was X, now Y) — quantity kept as Z base"; the save sends it in the base unit with the stored `quantity_base`. An edited line takes the pack at its current factor (12.2) | `frontend/src/features/recipes/editor-model.ts`, `RecipeEditorPage.tsx` | `RecipeEditor.test.tsx` "QA M1": factor 2 → 2.5, only the dough edited → cheese sent `{pack_variant_id: null, quantity: "0.2"}` (base unchanged); editing the cheese sends the pack again |
| **QA M2** — few of 2.6's races were repeatable tests | new `rcp1-races-postgres.test.ts`: a schema-owner session holds the lock both requests need, the two API requests start in a known order and the test waits until `pg_blocking_pids` shows both queued before releasing — real contention every run. C1 two first versions (second `409 RECIPE_CHANGED`, one version); C9 Kitchen head and Manager propose at once (`409 RECIPE_CHANGE_PENDING`); C2 approve vs withdraw, both orders (`409 ALREADY_DECIDED`, the winner's status); C12 recipe line vs base-unit change, both orders (`409 ITEM_IN_ACTIVE_RECIPE`, or the line stamped with the new unit); C5 two reversals (one REVERSAL, stock taken back once). **Link change vs day start** is not added: 2.4 records it as not serialised (narrow window, recorded in `menu_audit`), so there is no single outcome to assert | `backend/tests/integration/rcp1-races-postgres.test.ts` | itself (run four times, all passing) |
| **QA M3** — Enter added a row but left the cursor in the quantity | Enter on the last quantity adds a row and focuses its item picker | `RecipeEditorPage.tsx`, `RecipeItemPicker.tsx` (`autoFocus`) | `RecipeEditor.test.tsx` (first test) |
| **QA M4** — `generateVapidKeys` returned a 31-byte private key about once in 256 (the push-crypto "key pair" flake) | the private scalar is left-padded to 32 bytes; the 65-byte public point is unchanged (own commit) | `backend/src/notifications/push/vapid.ts` | `push-crypto.test.ts`: an injected ECDH whose real key starts with one and two zero bytes signs and verifies; 1 500 real pairs all 32 / 65 bytes |
| **QA Nit-1** — the Recipe approvals count was not on the collapsed rail | the rail shows the same sidebar count (`lib/nav-badges`) on the icon and in the link name ("Recipe approvals, 3 waiting"); the Riders count gets it too (shared component) | `frontend/src/app/shell/Sidebar.tsx` | `Sidebar.test.tsx` |
| **QA Nit-3** — setup guide | 6.5 step 1: `recipe.manage` for a non-Owner / Manager goes with `pack_variant.view`, `brand.view`, `uom.view` | this file | — |
