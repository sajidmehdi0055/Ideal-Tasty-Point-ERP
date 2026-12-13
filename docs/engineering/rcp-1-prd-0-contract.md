# RCP-1 + PRD-0 contract: menu recipes, department stock locations, Upper Kitchen batch entry

Status: **DESIGN + CONTRACT for the parallel build** (Backend, Frontend). Nothing here is built yet.
Date: 2026-12-13. Author: Architect / DB agent for the Master. Branch `feat/rcp-1` (from main ab573cf: Inventory S01 … S07, kitchen demands and counts, P1 notifications, L1 / L2 live data, POS-1 … POS-3).
Binding sources: [pos-kds-purchaser-plan.md](pos-kds-purchaser-plan.md) (B.8 R-80 … R-89, R-107 … R-111 and the Architect's design point; B.10 PKQ-18 … PKQ-26; C.0; the RCP-1, PRD-0 and POS-6 sections — names and columns may change, rules may not); [MODULE-BOUNDARIES.md](../architecture/MODULE-BOUNDARIES.md) (Inventory owns recipes, the batch entry and the stock-from-sales write contract; POS owns each department's link to its stock location and offers Inventory a menu read contract); [ADR-0007](../decisions/ADR-0007-s02-uom-brand-pack-variant-schema.md) (base unit and packs, never guessed); [ADR-0011](../decisions/ADR-0011-s07-stock-transfer.md) / [ADR-0016](../decisions/ADR-0016-owner-rules-brand-inactive-transfer-receive.md) (transfers); [ADR-0018](../decisions/ADR-0018-negative-stock-transfers.md) (negative stock only on transfers); [ADR-0019](../decisions/ADR-0019-kitchen-demand-and-stock-count.md) (kitchen locations, Kitchen login, demands, approval items, counts, Q-046); ADR-0015 (permission matrix); ADR-0021 (speed); [inventory-module.md](../requirements/inventory-module.md) §9 (WIP is stock with cost; per-item and batch recipes; kitchen heads may change recipes, cost-changing changes need the owner's approval; versioning); [notifications-p1a-contract.md](notifications-p1a-contract.md); [live-data-events-contract.md](live-data-events-contract.md); [pos-3-contract.md](pos-3-contract.md) (structure, idempotency and approval patterns copied here).

Marks: **[technical]** = a routine technical choice made here; **[DEFAULT]** = a business-facing default chosen by the Architect as the safest reading, which the Master (and the owner) may change; every DEFAULT is listed in section 15. **[DEFAULT pending the owner]** = PKQ-26, still open: built with the recommended answer and switchable without a rebuild (5.3). Rule ids (R-nn, PKQ-nn) are the plan's.

Contents: 0 Owner answers · 1 Scope · 2 Database (exact SQL, grants, lock order, what was run) · 3 Rules and where each is enforced · 4 Roles and permissions · 5 Recipes (RCP-1) · 6 Department stock locations and Kitchen users · 7 Upper Kitchen batch entry (PRD-0) · 8 API · 9 The stock-from-sales write contract for POS-6 (interface only) · 10 Live data and notifications · 11 Audit · 12 Frontend · 13 Acceptance tests and speed · 14 Parallel build split · 15 Open points (owner questions in Roman Urdu) · 16 Documents the Master updates on merge.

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
| **PKQ-26** recipe changes after the first entry | **OPEN.** Plan recommendation: "Trial se pehle ki pehli entry Owner / Manager bina manzoori. Us ke baad Owner ke ilawa kisi ki bhi tabdeeli Owner ki manzoori (notification, Approve / Reject) ke baad lagu ho. Har tabdeeli ka record; purani sale purani recipe pe rahe." | **[DEFAULT pending the owner]** built exactly so (5.3): a recipe's first version by an Owner or Manager takes effect at once; every later change by anyone but an Owner waits for an Owner's approval in the app; every change is a new version, recorded; old sales keep their version. A branch setting **"Manager changes apply at once"** (`MANAGER_DIRECT`) gives the other answer ("Manager khud badal sake") without a rebuild (5.3). Question in 15 (RQ-1) |

Everything else in this contract is DEFAULT (Master or Architect) and listed in 15.

---

## 1. Scope

### 1.1 In scope

**RCP-1 — menu recipes (Inventory).** A recipe for every menu item size (kind ITEM) and, optionally, for an add-on; a deal has none (its parts use their sizes' recipes, R-87). Lines: an active stock item (raw, WIP, finished or direct-sale), a quantity in the item's base unit or in one of its packs, the base quantity worked out through the pack's factor and stored. Versions: content never changes; each change is a new version with who, when and why; the version in force is the one POS-6 uses at Ready; history readable. Change approval by the Owner (PKQ-26 DEFAULT) through a P1 in-app notification and an approval queue, with fresh figures; the branch setting. Copy a recipe from another size or add-on into the editor (with an optional multiplier). Cost preview from the last purchase rate, read-only, only for callers who may see purchase rates. The "no recipe" list and counts. Permissions `recipe.view`, `recipe.manage`, `recipe.approve` (Owner only).

**Department stock locations (needed by POS-6, built here).** Each POS department linked to one `KITCHEN` location of its branch (R-83; the column is POS's, set on POS setup → Departments). A Kitchen user may **cover more kitchens** than his main one (the Architect's design point in plan B.8, DEFAULT 6.3): he raises demands for, receives into and (if allowed) counts each of them. The first-day steps (R-109) use the existing count and transfer screens (6.5).

**PRD-0 — Upper Kitchen batch entry (Inventory).** "20 dough ball bane": a Kitchen user (or Owner / Manager) records a batch of a WIP item at a kitchen; ledger type `PRODUCTION_OUTPUT` raises the WIP stock there once (idempotent `Idempotency-Key`); a wrong entry is corrected by a linked reversal (`PRODUCTION_REVERSAL`) with a reason; no raw-material deduction (until the Production module; the count difference covers it, R-111); audit; the batch goes to the department by an ordinary transfer (7.4). Permissions `production.batch.view`, `production.batch.record`.

**POS-6 interface.** The Inventory-owned stock-from-sales write contract (consume on Ready, reverse on take-back / cancel after Ready) as a TypeScript interface and its rules (9). Built in POS-6.

### 1.2 Out of scope (and the hook left for each)

| Out | Slice | Hook |
|---|---|---|
| Stock going down at Ready, reversals, "sold without recipe" list, the daily department count routine, new ADR for negative sale stock | POS-6 | the interface of 9; versions with `effective_from` / `effective_to` and status ACTIVE (5.2); `pos_department.stock_location_id` (6.2); `stock_movement` CHECKs are rebuilt by POS-6 with `SALE` / `SALE_REVERSAL` the same way 2.2 adds the production types |
| Recipe import from a spreadsheet (ADR-0017 pattern) | RCP-1b if the owner wants it (RQ-5) | `menu_recipe_version.request_key` is nullable for writers without a request (an import); the same insert path and guards |
| Batch recipes, raw-material deduction for batches, yields, batch costing | Production module | `production_batch` rows name item, kitchen, quantity and time; a later `production_input` table can link raw movements to a batch |
| Costing and valuation (recipe cost history, food cost %, WIP cost) | later | the preview (5.5) reads purchase records live and stores nothing |
| Future-dated recipe versions ("from tomorrow") | later | `effective_from` is stamped by the database; a later version may allow a future value |
| Recipe approval from the phone's lock screen | later, if the owner asks | no P1b action token for `RECIPE_CHANGE` (`notification_action_token` unchanged) |
| Archiving (switching off) a stock item | later (no app path today: the runtime role has no `UPDATE (active)` on `item_master`) | DB backstop already here: an item used by a recipe in force or waiting cannot be switched off (`ITEM_IN_ACTIVE_RECIPE`) |
| A notification to the proposer when his change is decided | later (needs the "one named user" recipient of PUR-1) | the proposer sees the outcome on the recipe screen and in "My changes" (12.3); RQ-4 |

**Modules.** Inventory (`backend/src/inventory/`, `frontend/src/features/stock/` and a new `frontend/src/features/recipes/`): recipes, the setting, batches, the POS-6 interface file. POS (`backend/src/pos/`, `frontend/src/features/pos/setup/`): the department's `stock_location_id` and the menu read-contract view `pos_menu_recipe_target` (owned by POS, created in this migration). Identity (`backend/src/identity/`, `frontend/src/features/users/`): a Kitchen user's extra kitchens. Notifications (`backend/src/notifications/`): the two recipe event types. POS never reads a stock balance; Inventory reads POS only through `pos_menu_recipe_target` (and, from POS-6, receives the department's location in the call).

---
## 2. Database

### 2.1 Tables (summary)

| Table / object | Purpose | Key rules |
|---|---|---|
| `inventory_recipe_setting` | per branch: `change_approval` `OWNER_APPROVAL` (default) or `MANAGER_DIRECT` (PKQ-26) | seeded for the branches that have users; a missing row reads as `OWNER_APPROVAL`; a change names the Owner (`updated_by`); never deleted |
| `pos_menu_recipe_target` (view, **owned by POS**) | the menu read contract: every ITEM size and every add-on with item / group name, size / add-on name, category, department, `active` (row and parent) | deal sizes are not in it (no recipe of their own) |
| `menu_recipe` | one head per size (ITEM kind only) or add-on; `target_id` = the size or add-on id (generated) | exactly one target; composite FKs with `branch_id` (a deal size is refused by the `size_item_kind = 'ITEM'` FK); unique per target; never changes |
| `menu_recipe_version` | the versions: `version_no` (1, 2, … stamped), `status` PENDING / ACTIVE / REPLACED / REJECTED / WITHDRAWN, `base_version_id`, `line_count`, `change_note`, proposer and role, `needs_approval`, decision (who, role, when, note), `effective_from` / `effective_to`, `request_key` / `request_hash` | content fixed; one ACTIVE and one PENDING per recipe (partial unique indexes); a new version is based on the version in force last (`RECIPE_BASE_STALE`); the approval rule of 5.3 in the insert trigger (`RECIPE_APPROVAL_RULE`); no direct change while a change waits (`RECIPE_CHANGE_PENDING`); only an Owner approves or rejects, never his own; the proposer withdraws; ACTIVE → REPLACED only with a successor in force at COMMIT; a change of a recipe already in force carries a reason; exactly `line_count` lines at COMMIT; times stamped (`effective_to` of the old = `effective_from` of the new, contiguous) |
| `menu_recipe_line` | `line_no`, stock item, optional pack, `quantity`, `conversion_factor` and `quantity_base` (stamped from the pack, ADR-0007) | only in the transaction that created its version; item active, same branch (read `FOR SHARE`); pack of that item and active; one line per item per version; 0 < quantity ≤ 100 000; base ≥ 0.000001; insert-only |
| `menu_recipe_audit` | PROPOSE, ACTIVATE, APPROVE, REJECT, WITHDRAW, SETTING_UPDATE | append-only; actor, role, session |
| `item_master` (new trigger) | | an item used by an ACTIVE or PENDING recipe version cannot be switched off (`ITEM_IN_ACTIVE_RECIPE`; backstop, no app path today) |
| `pos_department` (changed) | + `stock_location_id` | composite FK to `stock_location (id, branch_id)`; a `KITCHEN` location, active when linked or when the department is switched back on; one department per location (unique) |
| `stock_location` (new trigger) | | a location linked to an active department cannot be switched off (`LOCATION_LINKED_TO_DEPARTMENT`) |
| `app_user_kitchen_location` (Identity) | a Kitchen user's extra kitchens (6.3) | only for a KITCHEN user of the same branch; a `KITCHEN` location, active, not his main kitchen; switched off, never deleted; a role change away from Kitchen, a branch change or making an extra kitchen the main one is refused while the link is on (`EXTRA_KITCHENS_FIRST`) |
| `inventory_block_deactivation_with_kitchen_users` (re-created) | | also counts active extra links of active users |
| `stock_movement` (changed CHECKs) | + `PRODUCTION_OUTPUT` (> 0, no reason), `PRODUCTION_REVERSAL` (< 0, no reason) | the reversal follows "never below zero" (ADR-0018 D-01, unchanged trigger); every production movement belongs to its batch row at COMMIT |
| Q-046 checks (re-created) | | `PRODUCTION_OUTPUT` of an item that needs kitchen approval, at a kitchen or kitchen freezer, only with an Owner / Manager audit row (audit-row trigger and commit-time ledger trigger) |
| `production_batch` | BATCH and REVERSAL rows: kitchen, WIP item, pack, quantity, base quantity, note / reason, the movement, retry identity, who / role / session, `business_date` (Asia/Karachi), number `PB-000001` | insert-only; a BATCH only of a WIP item at an active KITCHEN location (not a store, not a freezer); a REVERSAL takes back exactly one BATCH (same kitchen, item, pack, quantity), once (unique `reversal_of`), with a reason, by a Kitchen user only on the batch's day (`BATCH_REVERSAL_DAY_PASSED`); the movement row must match type, item, kitchen and quantity; one row per (branch, user, `Idempotency-Key`) |
| `production_audit` | RECORD, REVERSE | append-only |
| `outbox_event`, `notification`, `notification_action` (changed CHECKs) | entity type `RECIPE_CHANGE` | added to whatever list the CHECK holds when the migration runs (order-proof against POS-4 / POS-5 / PUR-1 migrations of the same days); `notification_action_token` unchanged (no lock-screen decision) |
| `role_permission` (seeds) | Manager: `recipe.view`, `recipe.manage`, `production.batch.view`, `production.batch.record`; Kitchen: the two `production.batch.*` codes | `recipe.approve` is Owner-only, never stored |

Ids are `uuid` made by the service; quantities `numeric(18,6)` as in the ledger; nothing of RCP-1 / PRD-0 is ever deleted (triggers refuse DELETE / TRUNCATE for every role, the schema owner included).

### 2.2 Migration `backend/migrations/202612160030_inventory_recipes_production.sql` (copy exactly)

Numbered after the two migrations other agents use (202612160010, 202612160020). The `RECIPE_CHANGE` entity type is appended to the CHECK lists as they stand at run time, so the three migrations may be merged in any order; the stock-movement CHECKs are written out because no other open slice changes them (POS-6 rebuilds them again with `SALE` / `SALE_REVERSAL`).

```sql
-- Up Migration
-- RCP-1 (menu recipes) and PRD-0 (Upper Kitchen batch entry);
-- docs/engineering/rcp-1-prd-0-contract.md. Plan
-- docs/engineering/pos-kds-purchaser-plan.md R-83 … R-89, R-107 … R-111;
-- owner answers PKQ-18 … PKQ-25 (2026-12-10); PKQ-26 still open: built
-- with the recommended DEFAULT (first entry by Owner / Manager without
-- approval, later changes by anyone but the Owner only after the Owner's
-- approval; a branch setting switches Manager changes to direct).
-- Additive: new tables, functions, triggers, a POS read-contract view, one
-- new column (pos_department.stock_location_id), two new ledger types
-- (PRODUCTION_OUTPUT, PRODUCTION_REVERSAL), the notification entity type
-- RECIPE_CHANGE, permission seeds. Two existing functions are re-created
-- (bodies extended, old rules unchanged): the Q-046 audit-row check and the
-- kitchen-user deactivation block; the Q-046 commit-time trigger is
-- re-created with PRODUCTION_OUTPUT in its WHEN; the stock-movement CHECKs
-- are rebuilt with the two new types. No existing row changes.
-- No stock effect of recipes; POS-6 builds the stock-from-sales contract.

-- 1. Recipe change setting (PKQ-26 DEFAULT). OWNER_APPROVAL: after a
-- recipe's first version, a change by anyone but an Owner waits for the
-- Owner's approval. MANAGER_DIRECT ("Manager khud badal sake"): a Manager's
-- change also applies at once; everyone else still needs the Owner. One row
-- per branch; seeded for the branches that have users; a missing row reads
-- as OWNER_APPROVAL.
CREATE TABLE inventory_recipe_setting (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  change_approval text NOT NULL DEFAULT 'OWNER_APPROVAL' CHECK (change_approval IN ('OWNER_APPROVAL', 'MANAGER_DIRECT')),
  updated_by uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO inventory_recipe_setting (branch_id) SELECT DISTINCT branch_id FROM app_user ON CONFLICT DO NOTHING;

CREATE FUNCTION inventory_guard_recipe_setting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'The recipe setting is never deleted';
  END IF;
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'branch_id of inventory_recipe_setting is fixed';
  END IF;
  IF NEW.updated_by IS NULL THEN
    RAISE EXCEPTION 'A change of the recipe setting names the Owner who made it';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_recipe_setting_guard BEFORE UPDATE OR DELETE ON inventory_recipe_setting
FOR EACH ROW EXECUTE FUNCTION inventory_guard_recipe_setting();
CREATE TRIGGER inventory_recipe_setting_no_truncate BEFORE TRUNCATE ON inventory_recipe_setting
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 2. POS menu read contract (MODULE-BOUNDARIES: POS offers Inventory the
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
  proposed_role text NOT NULL CHECK (proposed_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  needs_approval boolean NOT NULL,
  decided_by uuid REFERENCES app_user(id) ON DELETE RESTRICT,
  decided_role text CHECK (decided_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR (char_length(decision_note) BETWEEN 1 AND 300 AND decision_note = btrim(decision_note))),
  effective_from timestamptz,
  effective_to timestamptz,
  created_tx xid8 NOT NULL DEFAULT pg_current_xact_id(),
  -- Idempotency-Key of the save (C.0.5); NULL only for writers without a
  -- request (a later import).
  request_key text CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text CHECK (request_hash ~ '^[0-9a-f]{64}$'),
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

-- May this role's version take effect without approval? (PKQ-26 DEFAULT.)
-- Owner: always. Manager: the recipe's first version (no version of it was
-- ever in force), or always with MANAGER_DIRECT. Anyone else: never.
CREATE FUNCTION inventory_recipe_direct_allowed(p_recipe_id uuid, p_branch_id text, p_role text) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
DECLARE mode text;
BEGIN
  IF p_role = 'OWNER' THEN
    RETURN true;
  END IF;
  IF p_role <> 'MANAGER' THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM menu_recipe_version WHERE recipe_id = p_recipe_id AND effective_from IS NOT NULL) THEN
    RETURN true;
  END IF;
  -- FOR SHARE: a concurrent change of the setting commits first or waits.
  SELECT change_approval INTO mode FROM inventory_recipe_setting WHERE branch_id = p_branch_id FOR SHARE;
  RETURN COALESCE(mode, 'OWNER_APPROVAL') = 'MANAGER_DIRECT';
END $$;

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
  direct := inventory_recipe_direct_allowed(NEW.recipe_id, NEW.branch_id, NEW.proposed_role);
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
    IF NEW.decided_by IS NULL OR NEW.decided_role IS NULL THEN
      RAISE EXCEPTION 'A decision names who decided';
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
    RAISE EXCEPTION 'A replaced recipe version needs a version in force after it';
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
  CONSTRAINT menu_recipe_line_version FOREIGN KEY (version_id, branch_id) REFERENCES menu_recipe_version(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_line_no_unique UNIQUE (version_id, line_no),
  CONSTRAINT menu_recipe_line_item_unique UNIQUE (version_id, item_id)
);
CREATE INDEX menu_recipe_line_item_idx ON menu_recipe_line (item_id);

-- Lines only with their version, in its transaction; the stock item must be
-- active and of the branch; a pack must be the item's and active; the base
-- quantity comes from the pack's factor (ADR-0007: never guessed).
CREATE FUNCTION inventory_validate_recipe_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; it record; pv record;
BEGIN
  SELECT status, created_tx INTO v FROM menu_recipe_version WHERE id = NEW.version_id;
  IF v.created_tx IS DISTINCT FROM pg_current_xact_id() OR v.status NOT IN ('PENDING', 'ACTIVE') THEN
    RAISE EXCEPTION 'Recipe lines are written only together with their new version';
  END IF;
  -- FOR SHARE: the item cannot be switched off before this line commits (and a
  -- deactivation that committed first is seen here).
  SELECT branch_id, active INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A recipe line names a stock item of the same branch';
  END IF;
  IF NOT it.active THEN
    RAISE EXCEPTION 'RECIPE_ITEM_INACTIVE: an inactive stock item cannot be put in a recipe';
  END IF;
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

-- An item named by a recipe version in force cannot be switched off
-- (POS-6 would deduct an inactive item); change the recipes first.
CREATE FUNCTION inventory_block_item_off_in_active_recipe() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM menu_recipe_line l JOIN menu_recipe_version v ON v.id = l.version_id
             WHERE l.item_id = NEW.id AND v.status IN ('ACTIVE', 'PENDING')) THEN
    RAISE EXCEPTION 'ITEM_IN_ACTIVE_RECIPE: this item is used by a recipe in force or waiting for approval';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER item_master_recipe_in_force BEFORE UPDATE ON item_master
FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION inventory_block_item_off_in_active_recipe();

CREATE TABLE menu_recipe_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  entity_type text NOT NULL CHECK (entity_type IN ('RECIPE_VERSION', 'SETTING')),
  entity_id uuid,
  recipe_id uuid REFERENCES menu_recipe(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('PROPOSE', 'ACTIVATE', 'APPROVE', 'REJECT', 'WITHDRAW', 'SETTING_UPDATE')),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  before_data jsonb,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_recipe_audit_entity CHECK ((entity_type = 'SETTING') = (action = 'SETTING_UPDATE')
                                             AND (entity_type = 'SETTING') = (entity_id IS NULL)
                                             AND (entity_type = 'SETTING') = (recipe_id IS NULL))
);
CREATE INDEX menu_recipe_audit_recipe_idx ON menu_recipe_audit (recipe_id, occurred_at) WHERE recipe_id IS NOT NULL;
CREATE TRIGGER menu_recipe_audit_immutable BEFORE UPDATE OR DELETE ON menu_recipe_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_audit_no_truncate BEFORE TRUNCATE ON menu_recipe_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 4. Department stock locations (R-83, PKQ-18): each POS department may be
-- linked to one KITCHEN location of its branch; a location serves at most
-- one department. POS owns the column (MODULE-BOUNDARIES); Inventory keeps
-- the location from being switched off while an active department uses it.
ALTER TABLE pos_department ADD COLUMN stock_location_id uuid;
ALTER TABLE pos_department ADD CONSTRAINT pos_department_stock_location
  FOREIGN KEY (stock_location_id, branch_id) REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX pos_department_stock_location_unique ON pos_department (stock_location_id) WHERE stock_location_id IS NOT NULL;

CREATE FUNCTION pos_check_department_stock_location() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record;
BEGIN
  IF NEW.stock_location_id IS NOT NULL AND NEW.active
     AND (TG_OP = 'INSERT' OR NEW.stock_location_id IS DISTINCT FROM OLD.stock_location_id OR NOT OLD.active) THEN
    SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.stock_location_id FOR SHARE;
    IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
      RAISE EXCEPTION 'DEPARTMENT_LOCATION_NOT_KITCHEN: a department is linked to a KITCHEN location';
    END IF;
    IF NOT loc.active THEN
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

-- 5. Kitchen users covering more kitchens (design point B.8, DEFAULT): a
-- Kitchen user keeps one main kitchen (app_user.kitchen_location_id,
-- ADR-0019 D-02) and may cover more KITCHEN locations (department
-- locations). Rows are switched off, never deleted.
CREATE TABLE app_user_kitchen_location (
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  location_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  active boolean NOT NULL DEFAULT true,
  set_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, location_id),
  CONSTRAINT app_user_kitchen_location_location FOREIGN KEY (location_id, branch_id)
    REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX app_user_kitchen_location_location_idx ON app_user_kitchen_location (location_id) WHERE active;

CREATE FUNCTION identity_validate_extra_kitchen() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE u record; loc record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.location_id IS DISTINCT FROM OLD.location_id
       OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'user, location, branch and creation time of an extra kitchen link are fixed';
    END IF;
    NEW.updated_at := clock_timestamp();
  END IF;
  IF NEW.active THEN
    SELECT role, branch_id, kitchen_location_id INTO u FROM app_user WHERE id = NEW.user_id FOR SHARE;
    IF u.role IS DISTINCT FROM 'KITCHEN' OR u.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'EXTRA_KITCHEN_NOT_KITCHEN_USER: only a Kitchen user of the same branch covers more kitchens';
    END IF;
    IF u.kitchen_location_id = NEW.location_id THEN
      RAISE EXCEPTION 'EXTRA_KITCHEN_IS_MAIN: this is already the user''s main kitchen';
    END IF;
    SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
    IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
      RAISE EXCEPTION 'KITCHEN_LOCATION_INVALID: an extra kitchen is a KITCHEN location';
    END IF;
    IF NOT loc.active THEN
      RAISE EXCEPTION 'LOCATION_INACTIVE: an extra kitchen must be active';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_kitchen_location_validate BEFORE INSERT OR UPDATE ON app_user_kitchen_location
FOR EACH ROW EXECUTE FUNCTION identity_validate_extra_kitchen();
CREATE TRIGGER app_user_kitchen_location_no_delete BEFORE DELETE ON app_user_kitchen_location
FOR EACH ROW EXECUTE FUNCTION identity_reject_mutation();
CREATE TRIGGER app_user_kitchen_location_no_truncate BEFORE TRUNCATE ON app_user_kitchen_location
FOR EACH STATEMENT EXECUTE FUNCTION identity_reject_mutation();

-- A user leaving the Kitchen role, or whose main kitchen becomes one of his
-- extra kitchens, must have those links switched off first (same transaction).
CREATE FUNCTION identity_check_extra_kitchens_on_user_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user_kitchen_location k
             WHERE k.user_id = NEW.id AND k.active
               AND (NEW.role <> 'KITCHEN' OR k.location_id = NEW.kitchen_location_id OR k.branch_id <> NEW.branch_id)) THEN
    RAISE EXCEPTION 'EXTRA_KITCHENS_FIRST: switch off the user''s extra kitchens before this change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_extra_kitchens BEFORE UPDATE OF role, kitchen_location_id, branch_id ON app_user
FOR EACH ROW EXECUTE FUNCTION identity_check_extra_kitchens_on_user_change();

-- Re-created (ADR-0019 rule kept): a kitchen location with active Kitchen
-- users (main kitchen or, now, an active extra link) cannot be deactivated.
CREATE OR REPLACE FUNCTION inventory_block_deactivation_with_kitchen_users() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE kitchen_location_id = NEW.id AND active)
     OR EXISTS (SELECT 1 FROM app_user_kitchen_location k JOIN app_user u ON u.id = k.user_id
                WHERE k.location_id = NEW.id AND k.active AND u.active) THEN
    RAISE EXCEPTION 'A kitchen location with active Kitchen users cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;

-- 6. Ledger: PRODUCTION_OUTPUT (+, the batch entry, R-111) and
-- PRODUCTION_REVERSAL (−, its linked correction). Neither carries a reason
-- on the movement (the batch row holds note and reason). The reversal is an
-- ordinary outgoing movement: it may not take a balance below zero
-- (inventory_validate_stock_movement unchanged; ADR-0018 D-01 "everywhere else").
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_movement_type_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_movement_type_check
  CHECK (movement_type IN ('OPENING', 'ADJUSTMENT', 'RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT',
                           'PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'));
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL') AND quantity_delta < 0 AND reason IS NULL));

-- Q-046 (ADR-0019 update 3) extended to the batch entry (DEFAULT, contract
-- 3.18): a batch of an item that needs kitchen approval, at a kitchen, only
-- by an Owner or Manager. Audit-row check and commit-time ledger check.
CREATE OR REPLACE FUNCTION inventory_refuse_approval_item_kitchen_stock_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mv record;
BEGIN
  IF NEW.actor_role IN ('OWNER', 'MANAGER') THEN
    RETURN NEW;
  END IF;
  SELECT m.movement_type, m.location_id, m.quantity_delta, m.reason, im.needs_kitchen_approval INTO mv
    FROM stock_movement m JOIN item_master im ON im.id = m.item_id WHERE m.id = NEW.stock_movement_id;
  IF mv.needs_kitchen_approval AND mv.quantity_delta > 0
    AND mv.movement_type IN ('OPENING', 'ADJUSTMENT', 'PRODUCTION_OUTPUT')
    AND inventory_kitchen_of(mv.location_id) IS NOT NULL THEN
    RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER stock_movement_approval_kitchen_stock_up_audited ON stock_movement;
CREATE CONSTRAINT TRIGGER stock_movement_approval_kitchen_stock_up_audited AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type IN ('OPENING', 'PRODUCTION_OUTPUT') OR (NEW.movement_type = 'ADJUSTMENT' AND NEW.quantity_delta > 0))
EXECUTE FUNCTION inventory_check_approval_item_kitchen_stock_up_audited();

-- 7. Upper Kitchen batch entry (PRD-0, R-111). Insert-only. A BATCH raises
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
  note text CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))),
  reversal_of uuid UNIQUE REFERENCES production_batch(id) ON DELETE RESTRICT,
  reason text CHECK (reason IS NULL OR (char_length(reason) BETWEEN 3 AND 200 AND reason = btrim(reason))),
  stock_movement_id uuid NOT NULL UNIQUE REFERENCES stock_movement(id) ON DELETE RESTRICT,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{1,128}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  recorded_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  recorded_role text NOT NULL CHECK (recorded_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  business_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT production_batch_location FOREIGN KEY (location_id, branch_id) REFERENCES stock_location(id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT production_batch_request_unique UNIQUE (branch_id, recorded_by, request_key),
  CONSTRAINT production_batch_kind CHECK ((kind = 'REVERSAL') = (reversal_of IS NOT NULL) AND (kind = 'REVERSAL') = (reason IS NOT NULL)
                                         AND (kind = 'BATCH' OR note IS NULL))
);
CREATE INDEX production_batch_list_idx ON production_batch (branch_id, business_date DESC, created_at DESC, id DESC);
CREATE INDEX production_batch_location_idx ON production_batch (location_id, business_date DESC, created_at DESC);
CREATE INDEX production_batch_item_idx ON production_batch (item_id);

CREATE FUNCTION inventory_validate_production_batch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loc record; it record; pv record; orig record; mv record; seq text; want_type text; want_delta numeric;
BEGIN
  IF NEW.batch_number IS NOT NULL THEN
    RAISE EXCEPTION 'The batch number is system generated';
  END IF;
  seq := nextval('production_batch_no_seq')::text;
  NEW.batch_number := 'PB-' || lpad(seq, greatest(6, length(seq)), '0');
  NEW.business_date := (now() AT TIME ZONE 'Asia/Karachi')::date;
  NEW.created_at := clock_timestamp();
  -- FOR SHARE in the service's order (location, item, pack): neither can be
  -- switched off before this batch commits.
  SELECT location_type, active INTO loc FROM stock_location WHERE id = NEW.location_id FOR SHARE;
  IF loc.location_type IS DISTINCT FROM 'KITCHEN' THEN
    RAISE EXCEPTION 'BATCH_LOCATION_NOT_KITCHEN: batches are recorded at a KITCHEN location';
  END IF;
  IF NOT loc.active THEN
    RAISE EXCEPTION 'LOCATION_INACTIVE: batches are recorded at an active location';
  END IF;
  SELECT branch_id, active, primary_item_type INTO it FROM item_master WHERE id = NEW.item_id FOR SHARE;
  IF it.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'A batch names an item of the same branch';
  END IF;
  IF NOT it.active THEN
    RAISE EXCEPTION 'ITEM_INACTIVE: batches are recorded for an active item';
  END IF;
  IF NEW.pack_variant_id IS NULL THEN
    NEW.conversion_factor := 1;
  ELSE
    SELECT item_id, active, conversion_factor INTO pv FROM pack_variant WHERE id = NEW.pack_variant_id FOR SHARE;
    IF pv.item_id IS DISTINCT FROM NEW.item_id THEN
      RAISE EXCEPTION 'BATCH_PACK_NOT_OF_ITEM: the pack is not a pack of this item';
    END IF;
    IF NOT pv.active AND NEW.kind = 'BATCH' THEN
      RAISE EXCEPTION 'BATCH_PACK_INACTIVE: an inactive pack cannot be used';
    END IF;
    NEW.conversion_factor := pv.conversion_factor;
  END IF;
  NEW.quantity_base := round(NEW.quantity * NEW.conversion_factor, 6);
  IF NEW.kind = 'BATCH' THEN
    IF it.primary_item_type <> 'WIP_SEMI_FINISHED' THEN
      RAISE EXCEPTION 'BATCH_ITEM_NOT_WIP: only WIP / semi-finished items are recorded as batches';
    END IF;
  ELSE
    SELECT * INTO orig FROM production_batch WHERE id = NEW.reversal_of;
    IF orig.kind IS DISTINCT FROM 'BATCH' OR orig.branch_id IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'A reversal takes back a batch of the same branch';
    END IF;
    IF orig.location_id <> NEW.location_id OR orig.item_id <> NEW.item_id
       OR orig.pack_variant_id IS DISTINCT FROM NEW.pack_variant_id OR orig.quantity <> NEW.quantity
       OR orig.quantity_base <> NEW.quantity_base THEN
      RAISE EXCEPTION 'A reversal takes back exactly its batch (location, item, pack, quantity)';
    END IF;
    IF NEW.recorded_role NOT IN ('OWNER', 'MANAGER') AND orig.business_date <> NEW.business_date THEN
      RAISE EXCEPTION 'BATCH_REVERSAL_DAY_PASSED: only an Owner or Manager reverses a batch of an earlier day';
    END IF;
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

CREATE TABLE production_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  batch_id uuid NOT NULL REFERENCES production_batch(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('RECORD', 'REVERSE')),
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER')),
  session_id uuid REFERENCES user_session(id) ON DELETE RESTRICT,
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX production_audit_batch_idx ON production_audit (batch_id);
CREATE TRIGGER production_audit_immutable BEFORE UPDATE OR DELETE ON production_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER production_audit_no_truncate BEFORE TRUNCATE ON production_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 8. Notifications: entity type RECIPE_CHANGE (recipe.change_approval_needed
-- and its resolve). Added to whatever list the CHECK holds at this point, so
-- the order against other migrations of the same days does not matter. No
-- lock-screen token (notification_action_token unchanged).
DO $$
DECLARE t record; def text;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('outbox_event', 'outbox_event_entity_type_check'), ('notification', 'notification_entity_type_check'),
                                  ('notification_action', 'notification_action_entity_type_check')) AS v(tbl, con) LOOP
    SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = t.tbl::regclass AND c.conname = t.con;
    IF def IS NULL OR def !~ '^CHECK \(\(entity_type = ANY \(ARRAY\[.*\]\)\)\)$' THEN
      RAISE EXCEPTION 'Unexpected shape of %: %', t.con, def;
    END IF;
    IF position('''RECIPE_CHANGE''::text' IN def) = 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t.tbl, t.con);
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', t.tbl, t.con,
                     regexp_replace(def, '\]\)\)\)$', ', ''RECIPE_CHANGE''::text])))'));
    END IF;
  END LOOP;
END $$;

-- 9. Permissions (contract 4). Manager starts with every new grantable code
-- (ADR-0015); Kitchen with the batch codes (own kitchens only).
-- recipe.approve is Owner-only and never stored. ON CONFLICT: an Owner's
-- earlier choice stays.
INSERT INTO role_permission (role, permission_code) VALUES
  ('MANAGER', 'recipe.view'), ('MANAGER', 'recipe.manage'),
  ('MANAGER', 'production.batch.view'), ('MANAGER', 'production.batch.record'),
  ('KITCHEN', 'production.batch.view'), ('KITCHEN', 'production.batch.record')
ON CONFLICT (role, permission_code) DO NOTHING;

-- Down Migration
-- Refuses (and changes nothing) once any RCP-1 / PRD-0 record exists: a
-- recipe, version, line or audit row, a batch or production movement, a
-- department linked to a location, an extra kitchen link, a recipe
-- notification, a recipe setting changed by an Owner, or a per-user override
-- of a new code. Otherwise removes every object and restores the two
-- re-created functions, the re-created trigger and the CHECKs exactly.
LOCK TABLE menu_recipe, menu_recipe_version, production_batch, stock_movement, pos_department, app_user_kitchen_location,
  inventory_recipe_setting, outbox_event, notification, notification_action, user_permission_override IN SHARE MODE;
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
  IF EXISTS (SELECT 1 FROM app_user_kitchen_location) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: Kitchen users cover extra kitchens';
  END IF;
  IF EXISTS (SELECT 1 FROM inventory_recipe_setting WHERE updated_by IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of RCP-1 refused: an Owner changed the recipe setting';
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

DO $$
DECLARE t record; def text;
BEGIN
  FOR t IN SELECT * FROM (VALUES ('outbox_event', 'outbox_event_entity_type_check'), ('notification', 'notification_entity_type_check'),
                                  ('notification_action', 'notification_action_entity_type_check')) AS v(tbl, con) LOOP
    SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c WHERE c.conrelid = t.tbl::regclass AND c.conname = t.con;
    IF position(', ''RECIPE_CHANGE''::text' IN def) > 0 THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', t.tbl, t.con);
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', t.tbl, t.con, replace(def, ', ''RECIPE_CHANGE''::text', ''));
    END IF;
  END LOOP;
END $$;

DROP TABLE production_audit;
DROP TRIGGER stock_movement_production_linked ON stock_movement;
DROP FUNCTION inventory_check_production_movement_linked();
DROP TABLE production_batch;
DROP FUNCTION inventory_validate_production_batch();
DROP SEQUENCE production_batch_no_seq;

DROP TRIGGER stock_movement_approval_kitchen_stock_up_audited ON stock_movement;
CREATE CONSTRAINT TRIGGER stock_movement_approval_kitchen_stock_up_audited AFTER INSERT ON stock_movement
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.movement_type = 'OPENING' OR (NEW.movement_type = 'ADJUSTMENT' AND NEW.quantity_delta > 0))
EXECUTE FUNCTION inventory_check_approval_item_kitchen_stock_up_audited();
CREATE OR REPLACE FUNCTION inventory_refuse_approval_item_kitchen_stock_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mv record;
BEGIN
  IF NEW.actor_role IN ('OWNER', 'MANAGER') THEN
    RETURN NEW;
  END IF;
  SELECT m.movement_type, m.location_id, m.quantity_delta, m.reason, im.needs_kitchen_approval INTO mv
    FROM stock_movement m JOIN item_master im ON im.id = m.item_id WHERE m.id = NEW.stock_movement_id;
  IF mv.needs_kitchen_approval AND mv.quantity_delta > 0
    AND mv.movement_type IN ('OPENING', 'ADJUSTMENT')
    AND inventory_kitchen_of(mv.location_id) IS NOT NULL THEN
    RAISE EXCEPTION 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY: only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_check CHECK (
  (movement_type = 'OPENING' AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type = 'ADJUSTMENT' AND reason IS NOT NULL)
  OR (movement_type IN ('RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN') AND quantity_delta > 0 AND reason IS NULL)
  OR (movement_type IN ('TRANSFER_OUT', 'TRANSFER_EXCESS_OUT') AND quantity_delta < 0 AND reason IS NULL));
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_movement_type_check;
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_movement_type_check
  CHECK (movement_type IN ('OPENING', 'ADJUSTMENT', 'RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT'));

CREATE OR REPLACE FUNCTION inventory_block_deactivation_with_kitchen_users() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_user WHERE kitchen_location_id = NEW.id AND active) THEN
    RAISE EXCEPTION 'A kitchen location with active Kitchen users cannot be deactivated';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER app_user_extra_kitchens ON app_user;
DROP FUNCTION identity_check_extra_kitchens_on_user_change();
DROP TABLE app_user_kitchen_location;
DROP FUNCTION identity_validate_extra_kitchen();

DROP TRIGGER stock_location_departments ON stock_location;
DROP FUNCTION inventory_block_deactivation_with_departments();
DROP TRIGGER pos_department_stock_location_check ON pos_department;
DROP FUNCTION pos_check_department_stock_location();
DROP INDEX pos_department_stock_location_unique;
ALTER TABLE pos_department DROP CONSTRAINT pos_department_stock_location;
ALTER TABLE pos_department DROP COLUMN stock_location_id;

DROP TRIGGER item_master_recipe_in_force ON item_master;
DROP FUNCTION inventory_block_item_off_in_active_recipe();
DROP TABLE menu_recipe_audit;
DROP TABLE menu_recipe_line;
DROP FUNCTION inventory_validate_recipe_line();
DROP TABLE menu_recipe_version;
DROP FUNCTION inventory_check_recipe_version_state();
DROP FUNCTION inventory_guard_recipe_version_update();
DROP FUNCTION inventory_validate_recipe_version_insert();
DROP FUNCTION inventory_recipe_last_in_force(uuid, uuid);
DROP FUNCTION inventory_recipe_direct_allowed(uuid, text, text);
DROP TABLE menu_recipe;
DROP VIEW pos_menu_recipe_target;
DROP TABLE inventory_recipe_setting;
DROP FUNCTION inventory_guard_recipe_setting();
```

### 2.3 Runtime grants — append to `backend/scripts/runtime-grants.sql`

```sql
-- RCP-1 / PRD-0 (migration 202612160030_inventory_recipes_production,
-- docs/engineering/rcp-1-prd-0-contract.md 2.3). Stamped by triggers (no
-- grant): version_no, proposed_at, created_tx, decided_at, effective_from,
-- effective_to, conversion_factor and quantity_base (lines and batches),
-- batch_number, business_date, created_at, updated_at. No DELETE or TRUNCATE.
GRANT SELECT ON inventory_recipe_setting, pos_menu_recipe_target, menu_recipe, menu_recipe_version, menu_recipe_line,
  app_user_kitchen_location, production_batch TO :"runtime_role";
GRANT INSERT (branch_id, change_approval, updated_by), UPDATE (change_approval, updated_by) ON inventory_recipe_setting TO :"runtime_role";
GRANT INSERT (id, branch_id, target_kind, menu_item_size_id, menu_addon_id) ON menu_recipe TO :"runtime_role";
GRANT INSERT (id, branch_id, recipe_id, status, base_version_id, line_count, change_note, proposed_by, proposed_role, needs_approval,
  request_key, request_hash),
  UPDATE (status, decided_by, decided_role, decision_note) ON menu_recipe_version TO :"runtime_role";
GRANT INSERT (id, branch_id, version_id, line_no, item_id, pack_variant_id, quantity) ON menu_recipe_line TO :"runtime_role";
GRANT INSERT (id, branch_id, entity_type, entity_id, recipe_id, action, actor_id, actor_role, session_id, before_data, after_data)
  ON menu_recipe_audit TO :"runtime_role";
-- POS setup: the department's stock location (R-83).
GRANT UPDATE (stock_location_id) ON pos_department TO :"runtime_role";
-- Identity: a Kitchen user's extra kitchens (design point B.8).
GRANT INSERT (user_id, location_id, branch_id, active, set_by), UPDATE (active, set_by) ON app_user_kitchen_location TO :"runtime_role";
-- PRD-0: batches and their audit; the movement itself goes through the stock_movement grant.
GRANT INSERT (id, branch_id, kind, location_id, item_id, pack_variant_id, quantity, note, reversal_of, reason, stock_movement_id,
  request_key, request_hash, recorded_by, recorded_role, session_id) ON production_batch TO :"runtime_role";
GRANT INSERT (id, branch_id, batch_id, action, actor_id, actor_role, session_id, after_data) ON production_audit TO :"runtime_role";
GRANT USAGE ON SEQUENCE production_batch_no_seq TO :"runtime_role";
```

Notes: the runtime role needs `UPDATE` on at least one column of a table to read its rows `FOR SHARE`; it has it on `item_master`, `pack_variant`, `stock_location`, `app_user` and `inventory_recipe_setting` already, so the triggers' `FOR SHARE` reads work as the runtime role. It has **no** `UPDATE` on `menu_recipe`; the recipe is therefore serialised by an advisory lock (2.4). The service may read a version `FOR UPDATE` (it has `UPDATE (status, …)` on `menu_recipe_version`). `production_batch` has no `UPDATE` grant, so a reversal is serialised by the pair lock and the unique `reversal_of` (2.4).

### 2.4 Lock order and write order (one order everywhere; no deadlock)

**Recipes:** retry identity (advisory `recipe-save:<branch>:<user>:<key>`) → recipe (advisory `menu_recipe:<recipe id>`, the same key the version triggers take) → the setting row (`FOR SHARE`, inside the insert trigger) → stock items `FOR SHARE` in id order → packs `FOR SHARE` in id order. **Batches:** retry identity (advisory `production-batch:<branch>:<user>:<key>`) → location `FOR SHARE` → item `FOR SHARE` → pack `FOR SHARE` → pair (advisory `item:location`, ADR-0018's key) — the same order as opening stock, adjustments and transfers. **Department link:** department row `FOR UPDATE` → menu version → location `FOR SHARE`. **Extra kitchens:** owners (existing) → user row `FOR UPDATE` (existing `lockUser`) → locations `FOR SHARE` in id order → links.

| Action | Transaction steps (in this order) |
|---|---|
| **Save a recipe** (8.3 PUT) | (1) `pg_advisory_xact_lock(hashtextextended('recipe-save:'‖branch‖':'‖user‖':'‖key, 0))`; read `menu_recipe_version` by (branch, user, key): same hash → replay (the version **as it is now**, `200` + `Idempotent-Replay: true`), other hash → `409 IDEMPOTENCY_CONFLICT`; (2) read the target from `pos_menu_recipe_target` (branch; not found or a deal size → `404 RECIPE_TARGET_NOT_FOUND`); (3) `INSERT INTO menu_recipe … ON CONFLICT (target_id) DO NOTHING`, read its id; (4) `pg_advisory_xact_lock(hashtextextended('menu_recipe:'‖recipe id, 0))`; (5) read the ACTIVE and PENDING versions and the version in force last; a PENDING exists → `409 RECIPE_CHANGE_PENDING` (with it); body `base_version_id` ≠ the version in force last → `409 RECIPE_CHANGED` (with the current state); lines equal to the base's (same items, packs, quantities, in any order) → `409 RECIPE_UNCHANGED`; base not null and no `change_note` → `400 CHANGE_NOTE_REQUIRED`; (6) read the stock items `FOR SHARE` (id order) and their packs `FOR SHARE`: other branch → `404 ITEM_NOT_FOUND` (line index); inactive → `409 RECIPE_ITEM_INACTIVE`; pack not of the item or inactive → `409 RECIPE_PACK_INVALID`; (7) decide (5.3): **direct** → if an ACTIVE exists `UPDATE … SET status = 'REPLACED'`, then `INSERT` the version ACTIVE; **needs approval** → `INSERT` the version PENDING; (8) one multi-row `INSERT` of the lines (`unnest`); (9) `menu_recipe_audit` ACTIVATE or PROPOSE (lines, base, note, cost not stored); (10) PENDING only: outbox `recipe.change_approval_needed` (entity `RECIPE_CHANGE` = the version id, `entity_seq` drawn here, under the recipe lock); COMMIT. The triggers repeat every rule (2.2) |
| **Decide** (8.4 decision) | (1) read the version (branch; `404 RECIPE_VERSION_NOT_FOUND`); (2) advisory `menu_recipe:<recipe>`; (3) `SELECT … FROM menu_recipe_version WHERE id = $1 FOR UPDATE`; not PENDING → `409 ALREADY_DECIDED` (with status, by, at; P1a "already handled"); (4) APPROVE: the version in force last ≠ its base → `409 RECIPE_CHANGED` (cannot happen while the change blocks direct saves; backstop); read its stock items `FOR SHARE` (id order) and check they are active (backstop: the item trigger blocks switching them off) → `409 RECIPE_ITEM_INACTIVE`; `UPDATE` the ACTIVE → REPLACED (if any); `UPDATE` the version → ACTIVE (`decided_by`, `decided_role` = OWNER, `decision_note`); REJECT: `UPDATE` → REJECTED; (5) audit APPROVE / REJECT; (6) outbox `recipe.change_approval_resolved` (APPROVED / REJECTED, `by_name`); COMMIT; after the response the P1a action record (8.4) |
| **Withdraw** | (1) – (3) as Decide; the caller is not the proposer → `403 NOT_YOUR_CHANGE`; `UPDATE` → WITHDRAWN (`decided_by` = proposer); audit WITHDRAW; outbox resolve (WITHDRAWN); COMMIT |
| **Setting** (8.5) | `INSERT … ON CONFLICT (branch_id) DO UPDATE SET change_approval = …, updated_by = …` (the row lock serialises against a version insert reading it `FOR SHARE`); audit SETTING_UPDATE (before / after). A waiting change stays waiting (it was proposed under the old setting) [DEFAULT] |
| **Record a batch** (8.8) | (1) advisory `production-batch:<branch>:<user>:<key>`; read `production_batch` by (branch, user, key): same hash → replay `201` + `Idempotent-Replay: true`, other → `409 IDEMPOTENCY_CONFLICT`; (2) location `FOR SHARE` (branch and the caller's kitchen set, else `404 LOCATION_NOT_FOUND`); not KITCHEN → `409 BATCH_LOCATION_NOT_KITCHEN`; inactive → `409 LOCATION_INACTIVE`; (3) item `FOR SHARE` (branch, else `404 ITEM_NOT_FOUND`); inactive → `409 ITEM_INACTIVE`; not WIP → `409 BATCH_ITEM_NOT_WIP`; (4) pack `FOR SHARE`: not of the item / inactive → `409 BATCH_PACK_INVALID`; (5) Q-046: item needs kitchen approval and the caller is not Owner / Manager → `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`; (6) pair lock (`lockStockPair`); (7) `stock_movement` PRODUCTION_OUTPUT (+ base quantity) and `stock_movement_audit` (`appendStockMovementAudit`: marks the pair for STOCK_POSITION); (8) `production_batch` BATCH; (9) `production_audit` RECORD; COMMIT (the live STOCK_POSITION is written by the existing end-of-transaction hook) |
| **Reverse a batch** | (1) retry identity as above (route `REVERSE:<batch id>`); (2) read the batch (branch and kitchen set, else `404 BATCH_NOT_FOUND`); a REVERSAL → `409 BATCH_IS_REVERSAL`; already reversed → `409 BATCH_ALREADY_REVERSED` (with the reversal); a Kitchen caller and the batch's `business_date` is not today (Asia/Karachi) → `403 BATCH_REVERSAL_DAY_PASSED`; (3) location, item, pack `FOR SHARE`; (4) pair lock; balance < base quantity → `409 REVERSAL_WOULD_GO_NEGATIVE` (no figures without `stock.view`, 7.3); (5) PRODUCTION_REVERSAL (− base quantity) + movement audit; `production_batch` REVERSAL (`reversal_of`, `reason`); `production_audit` REVERSE; COMMIT. A second reversal racing the first waits on the pair lock and then finds the reversal (`BATCH_ALREADY_REVERSED`) or the unique `reversal_of` refuses it |
| **Link a department** (8.6, POS) | lock the department `FOR UPDATE` (branch; `404`); location `FOR SHARE`: other branch / unknown → `404 LOCATION_NOT_FOUND`; not KITCHEN → `409 DEPARTMENT_LOCATION_NOT_KITCHEN`; inactive → `409 LOCATION_INACTIVE`; linked to another department → `409 DEPARTMENT_LOCATION_TAKEN` (with its name); raise the menu version (POS-1 rule for department writes); `UPDATE pos_department SET stock_location_id`; `menu_audit` DEPARTMENT / UPDATE (before / after); live MENU reset (existing) |
| **Extra kitchens** (8.7, Identity) | inside the existing user update: after `lockUser`, the requested locations `FOR SHARE` in id order (KITCHEN, active, branch; `409 KITCHEN_LOCATION_INVALID` / `LOCATION_INACTIVE`; the main kitchen → `409 EXTRA_KITCHEN_IS_MAIN`); switch off removed links first (`UPDATE … SET active = false, set_by`); if the role leaves KITCHEN, or the main kitchen becomes one of the extras, switch those off **before** the `app_user` update; then `INSERT … ON CONFLICT (user_id, location_id) DO UPDATE SET active = true, set_by = …` for the new ones; identity audit USER_UPDATED with `extra_kitchen_location_ids` before / after; `NOTIFY identity_changed 'user:<id>'` (open streams re-read the Kitchen set at once) |

### 2.5 Indexes and expected sizes

Expected [technical estimate]: ≤ 800 menu sizes and add-ons; recipes for all of them; ≤ 5 versions each in the first year (≤ 4 000 versions, ≤ 40 000 lines); ≤ 30 waiting changes at a time; ≤ 200 batches a day (≤ 75 000 a year); ≤ 40 department / kitchen locations; ≤ 20 Kitchen users with ≤ 10 extra kitchens each.

Indexes in the migration: `menu_recipe_target_unique (target_id)` (the list joins the view on it), `menu_recipe_version_one_active` / `_one_pending` (partial, also the lookups of the version in force and the waiting change), `menu_recipe_version_pending_idx (branch_id, proposed_at) WHERE PENDING` (approval queue, oldest first), `menu_recipe_version_history_idx (recipe_id, version_no DESC)` (history page and the `max(version_no)` of the insert trigger), `menu_recipe_line_item_idx (item_id)` (the item switch-off check; "which recipes use this item"), `production_batch_list_idx (branch_id, business_date DESC, created_at DESC, id DESC)` and `production_batch_location_idx (location_id, business_date DESC, created_at DESC)` (the batch lists), `production_batch_item_idx`, `app_user_kitchen_location_location_idx (location_id) WHERE active`, `pos_department_stock_location_unique`. The cost preview uses the existing `purchase_record_item_idx` / `purchase_record_rate_lookup_idx` (5.5).

### 2.6 What was run on PostgreSQL 16 (2026-12-13)

Throwaway databases `rcp1arch_*`, built with `node-pg-migrate up` from all 30 repo migrations at ab573cf plus 2.2 as written in this file, the runtime role with `runtime-grants.sql` + 2.3, and a fixture (store, Upper / Lower Kitchen, Pizza and Biryani kitchens, a freezer, another branch's kitchen; Owner × 2, Manager, two Kitchen users, Store Keeper; cheese (raw, kg, block pack of 2 kg), dough ball (WIP, piece, pack of 10), chicken and marinated chicken (needs kitchen approval), an inactive item, another branch's item; Pizza and Biryani departments; Tikka Pizza Medium / Large, a deal with one part, an add-on). All dropped afterwards. Every statement below ran **as the runtime role** unless marked "as owner".

- **Happy paths.** H1 a Manager's first recipe of Medium takes effect at once (v1, 2 lines). H2 his change waits (v2 PENDING, reason, outbox event `RECIPE_CHANGE` accepted). H3 the Owner approves: v1 REPLACED, v2 ACTIVE, `effective_to` of v1 = `effective_from` of v2. H4 a Kitchen user's change waits and he withdraws it. H5 a Manager's change rejected by the other Owner. H6 an Owner's direct change with pack lines (0.1 block of 10 → 1 piece; 0.08 block of 2 kg → 0.16 kg). H7 setting `MANAGER_DIRECT`: the Manager's change takes effect at once (a version with **no** lines, "uses no stock"); setting back. H8 a Kitchen user's **first** version of Large waits and is approved (base NULL); a Manager's add-on recipe at once. H9 the "no recipe" list query. H10 the cost query (no purchases → no price). H11 Pizza and Biryani departments linked to their kitchens (menu version raised, `menu_audit`). H12 the Lower Kitchen user covers Pizza and Biryani; his Kitchen set = Lower Kitchen, Pizza, Biryani. P1 "20 dough ball bane" at Upper Kitchen as the first entry of that pair (PB-000001). P2 2 packs × 10 = 20 (PB-000002). P3 20 dough balls transferred Upper Kitchen → Pizza with the existing transfer tables (sent and received). P4 PB-000002 reversed with a reason: Upper Kitchen 40 − 20 − 20 = 0, Pizza 20. P5 a Manager records a batch of marinated chicken (an approval item) at Upper Kitchen.
- **106 single-transaction checks, all as intended** (101 refusals, 5 allowed cases). Heads: a deal size, a second head, size and add-on together, no target, another branch, update (no grant), delete as owner. Lines: quantity 0, negative, below 0.000001 base, inactive item, other branch's item, a pack of another item, an inactive pack, the same item twice, fewer / more lines than `line_count` at COMMIT, a line added to an existing version later, a line of another branch, update as owner, delete (no grant), `line_count` 41. Approval rule (5.3): a Manager's change applied directly after the first version, a Kitchen change applied directly, a Kitchen change claiming "no approval", an Owner's change sent as PENDING, a Manager ACTIVE flagged "needs approval", a Kitchen **first** version applied directly; **allowed:** a Manager's first version of a new size; no reason on a change; base = an older version; base NULL while a version is in force; a new version carrying a decision; a second waiting change; an Owner's direct change while a change waits; approval by a Manager, approval naming the proposer, approval without replacing the version in force, approval without naming who; rejection by a Manager; withdrawal by someone else; the version in force replaced with no successor (COMMIT); REPLACED → ACTIVE, REJECTED → ACTIVE, ACTIVE → REJECTED; content changed as owner; `effective_from` set (no grant); delete and truncate as owner; the same save key twice; a key without its hash; a key changed as owner. Setting: no Owner named, an unknown value, delete (no grant). Audit: STATION role, a SETTING row naming a recipe, update as owner. Item switch-off (as owner, no app path): used by the version in force, used only by a waiting change; **allowed:** used only by replaced versions. Notifications: `RECIPE_CHANGE` accepted (**allowed**), an unknown entity type still refused. Department link: STORE, FREEZER, two departments on one location, another branch's location, an inactive location, no menu-version raise, the linked location switched off, a department switched back on onto an inactive location. Extra kitchens: a Store Keeper, the main kitchen, a STORE, another branch, delete as owner, a Kitchen user with extras made Manager, the main kitchen moved onto an extra; **allowed:** extras switched off then the role change; refused again: a location covered as an extra kitchen switched off. Batches: a RAW item, at a STORE, at a FREEZER, quantity 0, movement quantity ≠ batch, a pack of another item, a production movement without its batch (COMMIT), PRODUCTION_OUTPUT negative, PRODUCTION_REVERSAL positive, a batch without a movement, an approval item by a Kitchen user (audit-row trigger), an approval item with no audit row (commit trigger), the same key twice, a caller-supplied number, a reversal that would go below zero, a second reversal, a reversal without a reason, of another quantity, of a reversal, a note on a reversal, a Kitchen user reversing an earlier day's batch; **allowed:** a Manager reversing it; update as owner, delete (no grant), audit update as owner, an inactive item.
- **12 races, two real sessions each** (A holds its transaction 1 s; B waited about 1 000 ms every time, then): C1 two Managers save the first version of one size → B `RECIPE_BASE_STALE`; C2 Owner approves while the proposer withdraws (both with the service lock) → B `ALREADY_DECIDED`; C2b one Owner rejects while another approves **without** the service lock → B waits on the row and is refused by the guard (REJECTED → ACTIVE); C3 the Owner switches the setting back to `OWNER_APPROVAL` while a Manager saves a direct change → B `RECIPE_APPROVAL_RULE`; C4 the same batch key twice → B unique; C5 two reversals of one batch → B refused (pair lock, then below zero / unique); C10 a transfer sends all the stock while its batch is reversed → B below zero; C6a an item switched off while a recipe line naming it is saved → B `RECIPE_ITEM_INACTIVE`; C6b the reverse order → B `ITEM_IN_ACTIVE_RECIPE`; C7 a location switched off while a department is linked to it → B `DEPARTMENT_LOCATION_INACTIVE`; C8 an extra kitchen given while the user is made Manager → B `EXTRA_KITCHEN_NOT_KITCHEN_USER`; C9 a Kitchen user and a Manager propose at once → B unique one-pending.
- **Down / Up** (with `node-pg-migrate down 1`): on a database with only the seeds, Down leaves a schema **identical** to the 30-migration schema (`pg_dump -s` diff empty apart from the dump's random restrict token) and 86 `role_permission` rows (92 with the migration); Up applies again. Down **refused** with: a recipe head; a batch; a linked department; an extra kitchen link; the setting changed by an Owner; a `RECIPE_CHANGE` outbox row; a per-user override of a new code. On the fixture database without RCP-1 / PRD-0 rows Down succeeds.
- **Merge order:** the 30 migrations + POS-4's `202612150010_pos_riders_delivery.sql` (from `feat/pos-4`, which writes the CHECK lists out) + 2.2: the three entity-type CHECKs hold `… 'POS_RIDER_HANDOVER', 'RECIPE_CHANGE'`; Down of 2.2 removes only `RECIPE_CHANGE`; Down of POS-4 then restores its own list.
- **Existing integration tests with 2.2 and 2.3 in place** (`stock`, `negative-stock`, `kitchen-s1`, `kitchen-s2`, `stock-count`, `stock-transfer`, `identity`, `permissions`, `pos-menu`, `pos-menu-db`, `notifications-p1a`, `live-data-l1`): 240 passed; **5 failed, all expected seed lists** (`kitchen-s1` lines 136 and 406, two in `kitchen-s2`'s migration block, `permissions` line 94: they list the Kitchen and Manager codes and the `role_permission` count). The backend agent updates those expectations with the catalog (14, item B-2). The file and the grants were removed from the worktree afterwards (only this contract is committed).
- **Speed (database part, localhost, Node `pg`, runtime role, one session, 400 runs after 20 warm-up runs; 703 targets, 580 recipes, 1 780 versions, 13 920 lines, 40 waiting changes, 300 stock items, 20 000 purchase records):** recipe list first page of 50: p50 2.5 ms / p95 5.7 ms; with search + "missing": 2.2 / 4.3 ms; header counts: 1.7 / 3.4 ms; recipe detail with both versions' lines and the cost of every line: 1.6 / 2.0 ms; an Owner's direct change of 10 lines (replace, version, 10 line inserts, audit): 3.4 / 5.7 ms; a Manager's proposal of 10 lines with its outbox event: 3.8 / 7.9 ms; an approval (lock, replace, activate, audit, outbox): 1.8 / 3.4 ms; a batch entry (locks, movement, two audits, batch row, balance): 2.0 / 5.2 ms; the batch list of today at one kitchen: 0.8 / 1.2 ms. A single recipe grew to 420 versions during the runs without a change in these numbers.

---

## 3. Rules and where each is enforced

| # | Rule | Source | API (clean error) | Database backstop |
|---|---|---|---|---|
| 3.1 | A recipe belongs to a menu size of an ITEM or to an add-on; a deal has none (its parts use their sizes' recipes) | R-87 | `404 RECIPE_TARGET_NOT_FOUND` for a deal size | `menu_recipe_size` FK with `size_item_kind = 'ITEM'`; `menu_recipe_target` CHECK |
| 3.2 | One recipe per size / add-on; at most one version in force and one waiting | R-87 | 8.3 | `menu_recipe_target_unique`; `_one_active`, `_one_pending` |
| 3.3 | A line names an active stock item of the branch, in its base unit or one of its active packs; quantity > 0; the base quantity comes from the pack's factor and is stored; one line per item | R-87, ADR-0007 | `409 RECIPE_ITEM_INACTIVE`, `RECIPE_PACK_INVALID`, `400 DUPLICATE_RECIPE_ITEM`, `VALIDATION_ERROR` | line trigger (stamps factor and base), CHECKs, unique (version, item) |
| 3.4 | Any item type may be a line, including a WIP item ("1 dough ball"); a department recipe lists raw items only for what the department adds itself | PKQ-25 (R-110) | — (guidance on the editor, 12.2) | — |
| 3.5 | A version's content never changes; a change is a new version with who, when and (after the first version in force) why | INV §9, PKQ-26 rec. | `400 CHANGE_NOTE_REQUIRED` | version guard; `menu_recipe_version_note`; lines insert-only and only in the version's own transaction |
| 3.6 | A change is based on the version in force; a stale editor is refused | DEFAULT | `409 RECIPE_CHANGED` (current state) | `RECIPE_BASE_STALE` in the insert and approve triggers |
| 3.7 | **PKQ-26 DEFAULT:** an Owner's version takes effect at once; a Manager's version takes effect at once if it is the recipe's first version in force or the setting is `MANAGER_DIRECT`; every other version waits for an Owner | PKQ-26 (rec.) | 5.3 (`outcome` ACTIVE / PENDING) | `RECIPE_APPROVAL_RULE` in the insert trigger (role and setting read under lock) |
| 3.8 | Only an Owner approves or rejects, never his own proposal; only the proposer withdraws; a decision is final | PKQ-26 (rec.), ADR-0005 | `403` (no `recipe.approve`), `403 NOT_YOUR_CHANGE`, `409 ALREADY_DECIDED` | `menu_recipe_version_shape` (decided role OWNER, decider ≠ proposer; withdraw = proposer); guard (PENDING → one of three, once) |
| 3.9 | While a change waits, nobody saves another change of that recipe (the Owner decides first, the proposer may withdraw) | DEFAULT | `409 RECIPE_CHANGE_PENDING` | `_one_pending`; `RECIPE_CHANGE_PENDING` in the insert trigger for a direct save |
| 3.10 | A change identical to the version in force is refused | DEFAULT | `409 RECIPE_UNCHANGED` | — |
| 3.11 | The old version ends exactly when the new one starts; POS-6 uses the version ACTIVE at Ready and records its id, so old sales stay on the old recipe | R-87, PKQ-26 rec. | 9 | `effective_to` / `effective_from` stamped with the transaction time; deferred "a replaced version has a successor" |
| 3.12 | Cost preview only for callers who may see purchase rates; never stored | DEFAULT | 5.5 (`cost` omitted) | — |
| 3.13 | An item used by a recipe in force or waiting cannot be switched off | DEFAULT | `409 ITEM_IN_ACTIVE_RECIPE` (when an archive action exists) | `item_master_recipe_in_force` trigger |
| 3.14 | Each department is linked to at most one KITCHEN location of its branch and a location to at most one department; a linked location cannot be switched off while the department is active | R-83, PKQ-18 | `409 DEPARTMENT_LOCATION_NOT_KITCHEN`, `DEPARTMENT_LOCATION_TAKEN`, `LOCATION_INACTIVE`, `LOCATION_LINKED_TO_DEPARTMENT` | FK, unique index, `pos_department_stock_location_check`, `stock_location_departments` |
| 3.15 | A Kitchen user has one main kitchen and may cover more KITCHEN locations; his demands, receipts, counts, batches, stock views and live data are limited to that set | design point B.8 (DEFAULT) | `403 NOT_YOUR_KITCHEN`, `404` outside the set | `app_user_kitchen_location` triggers; `EXTRA_KITCHENS_FIRST` |
| 3.16 | A batch raises a WIP item at a KITCHEN location of the caller's set, once per `Idempotency-Key`; it deducts no raw material | R-111 | 7, `409 BATCH_ITEM_NOT_WIP`, `BATCH_LOCATION_NOT_KITCHEN`, `IDEMPOTENCY_CONFLICT` | batch trigger; `production_batch_request_unique`; movement CHECKs; "movement linked to its batch" at COMMIT |
| 3.17 | A wrong batch is corrected only by a linked reversal of the whole batch with a reason; never edited or deleted; a Kitchen user only on the batch's day | R-111, INV §9 ("must not edit a completed entry") | `409 BATCH_ALREADY_REVERSED`, `BATCH_IS_REVERSAL`, `403 BATCH_REVERSAL_DAY_PASSED`, `400 REASON_REQUIRED` | batch trigger, unique `reversal_of`, `production_batch_kind`; insert-only |
| 3.18 | A reversal never takes a balance below zero (only transfers may, ADR-0018) | ADR-0018 D-01 | `409 REVERSAL_WOULD_GO_NEGATIVE` | `inventory_validate_stock_movement` (unchanged) |
| 3.19 | A batch of an item that needs kitchen approval only by an Owner or Manager (Q-046 extended to the batch entry) | ADR-0019 Q-046 (DEFAULT extension; RQ-2) | `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY` | audit-row trigger and commit-time ledger trigger now include PRODUCTION_OUTPUT |
| 3.20 | WIP reaches a department only by an ordinary transfer (approval items only against an approved demand, ADR-0019 D-01 / OQ-1) | R-111, PKQ-22 | existing transfer and demand errors | existing transfer triggers |
| 3.21 | Nothing is deleted; corrections are new linked rows | R-06 | no DELETE route | triggers on every new table |

---
## 4. Roles and permissions

### 4.1 Codes (new; `identity/domain/permissions.ts`, ADR-0015 matrix)

| Code | Group | Label (matrix) | Requires | Starting roles |
|---|---|---|---|---|
| `recipe.view` | Recipes | See menu recipes, their history and waiting changes | `item.view` | Owner, Manager |
| `recipe.manage` | Recipes | Enter and change menu recipes (after a recipe's first version, a change waits for the Owner unless the setting says otherwise) | `recipe.view`, `pack_variant.view` | Owner, Manager |
| `recipe.approve` | Recipes | Approve or reject recipe changes; the recipe change setting | `recipe.view` | **Owner only** (`owner_only: true`, never stored, never grantable) [DEFAULT, PKQ-26 "Owner ki manzoori"] |
| `production.batch.view` | Production | See batch entries (a Kitchen login: its own kitchens) | `location.view`, `item.view` | Owner, Manager, Kitchen |
| `production.batch.record` | Production | Record a batch made in a kitchen and reverse a wrong one | `production.batch.view` | Owner, Manager, Kitchen [DEFAULT] |

`KITCHEN_STARTING_CODES` gains the two `production.batch.*` codes (seeded by 2.2 for the KITCHEN role row; an Owner blocks them per person — e.g. the Lower Kitchen head — on Users → permissions). Manager starts with the four grantable codes (ADR-0015). `STATION` never (kds only, ADR-0023). Unchanged and used here: `purchase.view` (the cost preview, 5.5), `pos.setup` (the department link, with `location.view` to pick the location), `location.manage` (creating the department locations), `users.manage` (Owner: extra kitchens), `transfer.send` / `transfer.receive` / `requisition.*` / `count.*` (the existing flows on department locations). **`transfer.send` is not added to the Kitchen role** [DEFAULT]: the Owner ticks "Send a transfer" per person for the Upper Kitchen user (setup step, 6.5), so the Lower Kitchen head does not start sending stock out.

If the owner later wants a Manager to approve recipe changes, `recipe.approve` becomes grantable (catalog change `owner_only: false`, Manager seed) and the shape CHECK `decided_role = 'OWNER'` is widened by a small migration — RQ-1 option (c).

### 4.2 Who may do what (one table for QA)

| Action | Owner | Manager | Kitchen user | Store Keeper | Cashier / Station |
|---|---|---|---|---|---|
| See recipes, history, waiting changes | yes | yes | no (Owner may grant `recipe.view`) | no | no |
| Save a recipe's **first** version | at once | at once | if granted `recipe.manage`: waits for the Owner | if granted: waits | no |
| Save a **change** | at once | waits for the Owner (`OWNER_APPROVAL`) · at once (`MANAGER_DIRECT`) | if granted: waits | if granted: waits | no |
| Approve / reject a change | yes (not his own; his own never wait) | no | no | no | no |
| Withdraw a waiting change | his own | his own | his own | his own | — |
| Change the recipe setting | yes | no | no | no | no |
| See recipe cost | with `purchase.view` (Owner always) | with `purchase.view` (Manager starts with it) | only if granted `purchase.view` | only if granted | no |
| Link a department to a location | yes | yes (`pos.setup` + `location.view`) | no | no | no |
| Give a Kitchen user extra kitchens | yes (`users.manage`) | no | no | no | no |
| Record a batch | any kitchen | any kitchen | only at his kitchens | if granted, any kitchen | no |
| Reverse a batch | any day | any day | his kitchens, the batch's day only | if granted: the batch's day only | no |
| Send WIP to a department (transfer) | yes | yes | if the Owner ticked `transfer.send` for him: from his kitchens | yes (`transfer.send`) | no |

---

## 5. Recipes (RCP-1)

### 5.1 What a recipe is

- **Target.** A recipe belongs to one menu **size** of an ITEM (every item has at least "Regular", POS-1) or to one **add-on**. A **deal** has no recipe: each deal part line sold is a line of its own size and uses that size's recipe (R-87; POS-2 stores deal parts as lines with their size). An add-on's recipe is what the add-on adds (e.g. "Extra cheese" = 0.05 kg cheese); POS-6 deducts it at the line's department (R-87).
- **Lines.** 0 … 40 lines [technical]. Each: an **active stock item** of the branch (any type: raw, WIP, finished, direct-sale — "Coke 500 ml" sells the stock item "Coke 500 ml bottle"), a quantity in the item's **base unit** or in one of its **active packs**, e.g. "0.18 kg cheese" or "0.1 dough tray (10)". The database stores the pack, the quantity as typed, the pack factor of that moment and the **base quantity** (quantity × factor, 6 decimals; ADR-0007, never guessed). A later change of the pack's factor does not change a saved version [technical]. Each item at most once per version [DEFAULT: keeps POS-6 one movement per item].
- **WIP items (PKQ-25, R-110).** For what the Upper Kitchen prepares, the recipe names the **prepared item** ("1 dough ball", "0.2 kg pizza sauce"), a `WIP_SEMI_FINISHED` stock item; a department's recipe lists raw items only for what the department adds itself (toppings, oil, packing) [DEFAULT from the recommendation]. The editor shows the item type and, for a raw item that is also a known WIP ingredient, nothing more — the rule is guidance, not a check (the system cannot know which raw items the department adds itself).
- **"Uses no stock."** A version with zero lines is allowed and means "this size uses no stock" (a service item, a free glass of water). It counts as **having a recipe** (not on the "no recipe" list); POS-6 deducts nothing for it. The editor asks for a tick "This item uses no stock" before saving zero lines [DEFAULT].

### 5.2 Versions and the version in force

- Every save writes a **new version** (`version_no` 1, 2, 3 … per recipe, stamped by the database, also for waiting, rejected and withdrawn versions, so a rejected v4 keeps its number). Content (lines, base, note, proposer, retry key) never changes.
- **In force:** exactly one ACTIVE version from the first time a version takes effect. `effective_from` is the transaction time of the save (direct) or of the approval; the version it replaces gets `effective_to` = the same time. No future dates [DEFAULT]. A recipe never goes back to "no recipe" (a removal is a "uses no stock" version).
- **POS-6** reads the ACTIVE version at Ready and records its id with the deduction (9), so a later change never touches old sales ("purani sale purani recipe pe rahe").
- **History:** every version with status, lines, who proposed (role), who decided, when, the note and the decision note, newest first; any two versions can be compared (12.2).
- **Stale editor:** the body names `base_version_id` (the version the editor started from, `null` for the first). If the version in force changed meanwhile, `409 RECIPE_CHANGED` with the current state; the editor reloads and shows what changed.

### 5.3 Who may change a recipe, and the Owner's approval (PKQ-26) **[DEFAULT pending the owner]**

The rule (database function `inventory_recipe_direct_allowed`, checked again in the insert trigger under the recipe lock and with the setting read `FOR SHARE`):

| Who saves | Recipe never in force yet (first entry) | Recipe already in force (a change) |
|---|---|---|
| Owner | takes effect at once | takes effect at once |
| Manager | takes effect at once | setting `OWNER_APPROVAL` (default): **waits for an Owner** · setting `MANAGER_DIRECT`: at once |
| anyone else holding `recipe.manage` (Kitchen head, Store Keeper) | **waits for an Owner** | **waits for an Owner** |

- **Setting** (Owner only, Recipes → Approvals → "Manager changes apply at once", 12.4): `OWNER_APPROVAL` = the plan's recommendation ("Owner ke ilawa kisi ki bhi tabdeeli Owner ki manzoori ke baad lagu ho"); `MANAGER_DIRECT` = the alternative answer "Manager khud badal sake". Changing it affects later saves only; a change already waiting stays waiting [DEFAULT]. If the owner picks a third answer ("cost-changing changes only", INV §9 wording), a later rule compares the cost before and after — not built (RQ-1 option (d)).
- **"First entry"** is per recipe: the first version that takes effect for that size or add-on. So the initial data entry before the trial (R-84) by Owners and Managers needs no approval, and a new menu item added later gets its first recipe the same way. A first version proposed by someone else (e.g. a Kitchen head) waits like any change.
- **Approval** (8.4): in the app only. The `recipe.change_approval_needed` notification (10) carries no quantities or costs; its Approve / Reject buttons **open the review** (12.4), which reads the change fresh (`GET /api/inventory/recipe-versions/:id`): old and new lines side by side, the differences, and — with `purchase.view` — the cost before and after at today's prices. The decision is sent from the review with the P1a headers, so it is recorded against the notification. No lock-screen decision (no P1b token).
- **While a change waits** nobody saves another change of that recipe (`409 RECIPE_CHANGE_PENDING`, naming who and when); the proposer may withdraw it; the Owner decides it (the editor of an Owner shows the waiting change with Approve / Reject right there). The version in force stays in force until the approval; POS-6 keeps using it.
- **Every change recorded:** the versions themselves plus `menu_recipe_audit` (PROPOSE / ACTIVATE / APPROVE / REJECT / WITHDRAW / SETTING_UPDATE with actor, role, session, before / after).

### 5.4 Copy a recipe between sizes

"Copy from…" in the editor (12.2): pick another size or add-on that has a recipe (search), optionally a multiplier (e.g. ×1.5 from Medium to Large; 0.01 … 100, the quantities rounded to 3 decimals for display, 6 stored); the lines fill the editor, which the user checks and saves as an ordinary save (same rules, same approval) [DEFAULT: client-side, no copy endpoint; the source is read with `GET /api/inventory/recipes/:targetId`]. "Apply to sizes…" for several sizes at once is not in RCP-1 (each size is saved on its own, because each may need its own approval).

### 5.5 Cost preview (read-only)

- Only for a caller holding `purchase.view` (Owner always; Manager starts with it) [DEFAULT]; otherwise the `cost` fields are omitted (not `null`), so a Kitchen head who may edit recipes does not learn purchase rates.
- **Rate per base unit** of a stock item = the **last purchase record** of that item (any supplier, brand or pack: newest `purchase_date`, then `created_at`, then id) ÷ its pack's `conversion_factor`. Line cost = base quantity × rate, 2 decimals. Shown with the rate's date ("Rs 1 450 / kg, 3 Dec").
- **No price:** a WIP item (made, never bought) or a raw item never purchased has no rate: the line shows "no price"; the total is the **known part** with "n lines without price" [DEFAULT; WIP costing comes with the Production module].
- Never stored, never in a notification, never in an event. The approval review shows the cost of the version in force and of the waiting change at **today's** rates ("fresh figures").

### 5.6 The "no recipe" list

`GET /api/inventory/recipes?state=MISSING` (8.3): every **active** size (ITEM, item and size active) with no version in force, filterable by department and searchable; the header counts (`GET /api/inventory/recipes/summary`) show "212 of 600 sizes have no recipe · 4 changes waiting". Add-ons are listed on their own tab and **not** counted as missing in the header [DEFAULT: an add-on recipe is optional, R-87]. Inactive sizes appear only with `active=false`. This is the work list for R-84 ("recipes for every menu item before the trial").

---

## 6. Department stock locations and Kitchen users

### 6.1 Department locations are `KITCHEN` locations (design point B.8, confirmed)

Each department's stock location is an ordinary **`KITCHEN`** stock location ("Pizza", "Biryani", "Juice", "Cold drinks" …), created on Stock → Locations by an Owner or Manager (`location.manage`) or from the department page (12.5). So ADR-0019's kitchen rules apply unchanged: items that need approval reach it only against an approved demand (D-01, OQ-1: Upper Kitchen → Pizza and Lower Kitchen → Pizza are "to a kitchen"), a supplier delivery of an approval item is never received there (OQ-12), stock gains of approval items there only by Owner / Manager (Q-046), freezers under it count as it. No new location type [DEFAULT: the plan's DEFAULT, confirmed; a type DEPARTMENT would have duplicated every kitchen rule].

### 6.2 The link (POS owns it, R-83)

`pos_department.stock_location_id` (2.2), set on POS setup → Departments (`pos.setup`) with a picker of active `KITCHEN` locations of the branch (`location.view`), or cleared. One department per location, one location per department [DEFAULT]. A change of the link is a department write (raises the menu version, POS-1 rule; `menu_audit`). From POS-6 a Ready deducts at the location linked **at that moment**; a department without a link deducts nothing and its sales are listed (POS-6). A linked location cannot be switched off while its department is active (switch the department off or unlink first). **Boundary:** POS validates the location through Inventory's **location read contract**, brought forward from POS-6 (MODULE-BOUNDARIES: "From POS-6: Inventory's read contract of active locations (to link a department)"): `inventory/application/location-read-contract.ts` → `readLocationForDepartmentLink(db, locationId, branchId): Promise<{ id, name, location_type, active } | null>` (one `SELECT … FOR SHARE` in POS's transaction). The department row carries only `stock_location_id`; the screen shows the name from `GET /api/inventory/locations` (`location.view`). POS never reads a balance.

### 6.3 Kitchen users covering several kitchens **[DEFAULT, design point B.8]**

Problem: ADR-0019 D-02 links each Kitchen user to exactly one kitchen, and only Kitchen users (and Owner / Manager) raise demands for a kitchen and receive into it. With one location per department, one login per department would be needed — impractical when one Lower Kitchen head runs Pizza, Biryani and Juice. Decision:

- A Kitchen user keeps his **main kitchen** (`app_user.kitchen_location_id`, unchanged) and may be given **extra kitchens** (`app_user_kitchen_location`): only `KITCHEN` locations of his branch, active, not his main one; set by an Owner on Users (`users.manage`), recorded in the identity log (USER_UPDATED, before / after).
- His **Kitchen set** (`allowedLocationIds`, `kitchen-scope.ts`) = main kitchen + active extra kitchens + the freezers under any of them. Everything already scoped by that set follows: demands (create for any kitchen of his set — the body's `kitchen_location_id`, default the main one; others `403 NOT_YOUR_KITCHEN`), lists, transfer receive, counts (if he holds `count.*`), stock views (if he holds `stock.view`), live data (`canSeeChange`), the "transfer arrived" notification (`notification-worker.ts` `recipients`: a Kitchen recipient if the event's kitchen is in his set), and batches (7).
- A change of his extra kitchens takes effect on his next request and re-scopes his open streams at once (`NOTIFY identity_changed 'user:<id>'`, as a permission change). It does **not** end his sessions [DEFAULT: the main-kitchen change does not either today].
- **`STATION` users get no location link** [DEFAULT, ADR-0023: a department screen sees tickets only; POS-6 passes the department's location in the call].
- Alternative kept possible without schema change: one Kitchen login per department (just don't give extras).

### 6.4 Who works with a department location (existing flows; DEFAULT)

| Work | Who | Flow |
|---|---|---|
| Raise a demand for Pizza (R-107 "demand raised for the department location") | the Kitchen user covering Pizza, or Owner / Manager | existing demand screen; kitchen picker shows his kitchens |
| Send Store → Pizza (shared items by each department's share, PKQ-22) | Store Keeper | existing transfer or "send from demand"; one transfer per department |
| Receive at Pizza | the Kitchen user covering Pizza, or Owner / Manager | existing receive |
| Upper Kitchen → Pizza (WIP, R-111) | the Upper Kitchen user with `transfer.send`, or Store Keeper / Manager | 7.4 |
| Daily blind count at day close (PKQ-23) | **Store Keeper** (`count.enter`, sees no book figures) or the covering Kitchen user if the Owner gives him `count.enter`; Owner / Manager finalise (ADR-0019 D-04) | existing counts; the daily routine and its day-close reminder belong to POS-6 |

### 6.5 First day of the department locations (R-109) — with existing screens

1. Owner / Manager create the KITCHEN locations and link each department (12.5); give the Lower Kitchen head the department kitchens as extra kitchens; tick "Send a transfer" for the Upper Kitchen user.
2. Count the Lower Kitchen (existing count, finalised by Owner / Manager).
3. Transfer each item from the Lower Kitchen to the department that uses it (existing transfer; approval items through a demand raised and approved by the Manager — ADR-0019 D-01 applies Lower Kitchen → department).
4. The Lower Kitchen location stays open; old records stay. Sales reduce stock from the day POS-6 is switched on.
RCP-1 adds nothing to these steps except the links; POS-6's design may add a "first-day" helper.

---

## 7. Upper Kitchen batch entry (PRD-0)

### 7.1 The entry

"20 dough ball bane": kitchen (the caller's kitchen; a Kitchen user with one kitchen never chooses), WIP item, quantity in the base unit or one of the item's packs ("2 trays of 10"), optional note (≤ 200). One request, one transaction: a `PRODUCTION_OUTPUT` movement of + base quantity at that kitchen, its movement audit (which also writes the live STOCK_POSITION), the `production_batch` row (number `PB-000123`, business date in Asia/Karachi), `production_audit` RECORD. **No raw material is deducted** [DEFAULT, R-111]: the maida, oil and yeast used show in the Upper Kitchen's daily count difference until the Production module brings batch recipes; so a dough ball is never counted twice (once as raw, once as WIP; plan D.5 risk row).

Rules [DEFAULT unless noted]: only `WIP_SEMI_FINISHED` items (R-111 / INV-12); only at an active `KITCHEN` location (not a store; not a freezer — a batch is made in a kitchen and may then be moved to its freezer with a transfer, which is internal, OQ-1); a Kitchen user only at a kitchen of his set; 0 < quantity ≤ 100 000 (typo guard); the item and kitchen active; an **approval item** only by an Owner or Manager (3.19; RQ-2 recommends keeping the "needs approval" flag off WIP items); `Idempotency-Key` required — a retry writes once and answers the first result. A batch may be the first stock entry of that item at that kitchen (like a receipt); opening stock is then no longer possible there (ADR-0008 D-03, unchanged).

### 7.2 What it does not do

No planning, no yields, no expiry, no batch costing, no link from a batch to the dough balls sold (the ledger is per item and location), no notification [DEFAULT: a batch is routine; Owner / Manager see the batch list], no new live type (STOCK_POSITION covers the balance for `stock.view` holders).

### 7.3 Correction: a linked reversal

A wrong batch is **reversed as a whole** with a reason (3 … 200): a `PRODUCTION_REVERSAL` movement of − base quantity, a `production_batch` REVERSAL row naming the batch, `production_audit` REVERSE. Nothing is edited or deleted (INV §9: "the chef must not edit a completed entry"). The correct quantity is then entered as a new batch. Order matters only when the batch's stock already left the kitchen: the reversal may not take the balance below zero (ADR-0018 D-01, only transfers may) → `409 REVERSAL_WOULD_GO_NEGATIVE` "Not enough left at Upper Kitchen to take this batch back. Record the correct batch first, then reverse this one." [DEFAULT]. For a caller without `stock.view` the answer carries no balance (ADR-0018 update 2: blind counters). A Kitchen user may reverse a batch of his kitchens only on its own business day; Owner / Manager any day [DEFAULT]. One reversal per batch; a reversal cannot be reversed (enter a new batch instead).

### 7.4 Sending the batch to a department

An **ordinary transfer** (ADR-0011 / ADR-0016): from the Upper Kitchen to the department location, sent by the Upper Kitchen user (with `transfer.send`, from his own kitchen — already enforced in `sendTransfer`) or by the Store Keeper / Manager, received by the user covering the department (6.4). Kitchen → kitchen transfers already work (checked in 2.6, P3); approval items need an approved demand (ADR-0019 D-01). The batch screen's "Send to department" opens the existing send dialog filled with the kitchen, the item and the quantity (12.6) [technical]. The transfer moves stock; it is not consumption (INV-22), so the count difference of the department stays wastage only (R-86).

---
## 8. API

### 8.1 Common rules

- Existing Inventory / POS rules apply: JSON, zod `.strict()` bodies, errors `{ error, message, …details }`, login → permission → read, another branch or outside a Kitchen set → `404` (nothing leaked), quantities as decimal strings (`^[0-9]{1,6}(\.[0-9]{1,6})?$`, > 0), paging `limit` (1 … 200, default 50) / `cursor` / `X-Next-Cursor` + `X-Result-Truncated` (keyset; a broken cursor → `400 VALIDATION_ERROR`), `search` trimmed ≤ 100, case-insensitive substring with `%` `_` `\` literal.
- **`Idempotency-Key` is required** on `PUT /api/inventory/recipes/:targetId`, `POST /api/inventory/batches`, `POST /api/inventory/batches/:id/reverse` (`400 IDEMPOTENCY_KEY_REQUIRED` / `INVALID_IDEMPOTENCY_KEY`, format `^[A-Za-z0-9_-]{1,128}$`, the existing helper). Identity = (branch, user, key). `request_hash` = SHA-256 hex of the canonical JSON (keys sorted) of `{ route, body }` with routes `RECIPE:<target id>`, `BATCH`, `REVERSE:<batch id>`. Same key + same hash → the stored result **as it is now** with `Idempotent-Replay: true` (`200` for the recipe, `201` for batches), no write, no event; other hash → `409 IDEMPOTENCY_CONFLICT`. Nothing is stored when the request fails. The browser makes one key per form when it is opened and keeps it until success or until the form changes.
- Decisions and withdrawals need no key: a repeat answers `409 ALREADY_DECIDED` with the outcome (P1a "already handled").
- Free texts (`change_note`, `decision_note`, batch `note`, `reason`): trimmed, the POS-2 text rules (no control or invisible characters, U+FE0E / U+FE0F stripped); lengths in 2.2.

### 8.2 Shapes (TypeScript = the contract; the frontend copies them into `src/features/recipes/types.ts` and `src/features/stock/batches/types.ts`)

```ts
type Qty = string;            // decimal string, up to 6 decimals
type Money = string;          // 2 decimals
type RecipeTargetKind = 'SIZE' | 'ADDON';
type RecipeVersionStatus = 'PENDING' | 'ACTIVE' | 'REPLACED' | 'REJECTED' | 'WITHDRAWN';
type RecipeState = 'MISSING' | 'DONE' | 'WAITING';          // WAITING = a change waits (may also be DONE)
type ChangeApproval = 'OWNER_APPROVAL' | 'MANAGER_DIRECT';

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
  change_approval: ChangeApproval;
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

// Users (UserSummary extended)
interface UserSummary { /* existing fields … */ extra_kitchen_location_ids: string[] }   // [] unless KITCHEN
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

Mapping of database refusals that slip past the service checks (races): `RECIPE_BASE_STALE` → `409 RECIPE_CHANGED`; `RECIPE_CHANGE_PENDING` / unique `_one_pending` → `409 RECIPE_CHANGE_PENDING`; `RECIPE_APPROVAL_RULE` → `409 RECIPE_CHANGED` (the setting changed between the check and the insert; the screen reloads `save_mode`); `RECIPE_ITEM_INACTIVE` → `409 RECIPE_ITEM_INACTIVE`; unique `menu_recipe_version_request_unique` → replay path.

### 8.4 Recipe changes (approval)

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/inventory/recipe-changes` | `recipe.approve` (all); `recipe.manage` (only own) | `?status=PENDING\|DECIDED&mine=true&limit&cursor`; PENDING oldest first, others newest decided first | `200 RecipeChangeRow[]` | `400` |
| `POST /api/inventory/recipe-versions/:id/decision` | `recipe.approve` | `DecisionBody`; P1a headers `X-Notification-Id`, `X-Notification-Channel` | `200 RecipeReview` | `404 RECIPE_VERSION_NOT_FOUND`; `409 ALREADY_DECIDED` (`version: RecipeVersionSummary`); `409 RECIPE_CHANGED` (backstop); `409 RECIPE_ITEM_INACTIVE` (backstop) |
| `POST /api/inventory/recipe-versions/:id/withdraw` | `recipe.manage`, the proposer | `{}` | `200 RecipeReview` | `403 NOT_YOUR_CHANGE`; `409 ALREADY_DECIDED`; `404` |

The decision route is registered in `NOTIFICATION_ACTION_ROUTES` (`notifications/api/action-audit.ts`): entity type `RECIPE_CHANGE`, `actionOf` = the POS-3 `decisionActionOf` (`{ decision }`), `alreadyDone` = `ALREADY_DECIDED`. After the response one `notification_action` row (APPLIED / ALREADY_DONE / REFUSED), only when the notification is the caller's and names this version.

### 8.5 Recipe setting

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `GET /api/inventory/recipe-settings` | `recipe.view` | — | `200 { change_approval, updated_by_name, updated_at }` | — |
| `PUT /api/inventory/recipe-settings` | `recipe.approve` (Owner) | `{ change_approval: 'OWNER_APPROVAL' \| 'MANAGER_DIRECT' }` | `200` as GET | `400` |

### 8.6 Department link (POS; POS-1 5.4 extended)

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `GET /api/pos/departments` | unchanged | unchanged | rows gain `stock_location_id` | — |
| `PATCH /api/pos/departments/:id` | `pos.setup` | POS-1 body + `stock_location_id?: string \| null` | `200 DepartmentRow` | `404 LOCATION_NOT_FOUND`; `409 DEPARTMENT_LOCATION_NOT_KITCHEN`, `409 LOCATION_INACTIVE`, `409 DEPARTMENT_LOCATION_TAKEN` (`department_name`) |
| `PATCH /api/pos/departments/:id` with `active: true` | `pos.setup` | — | — | `409 LOCATION_INACTIVE` when its linked location was switched off meanwhile (unlink or pick another) |
| `PATCH /api/inventory/locations/:id` with `active: false` (existing, Owner) | unchanged | — | — | new `409 LOCATION_LINKED_TO_DEPARTMENT` (`department_name`) |

### 8.7 Users (Identity; extra kitchens)

| Method and path | Permission | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/users`, `PATCH /api/users/:id` | `users.manage` (Owner) | existing body + `extra_kitchen_location_ids?: string[]` (≤ 10, distinct; only with role KITCHEN; sending it for another role → `400 VALIDATION_ERROR`; omitted = unchanged; `[]` = none) | `UserSummary` with `extra_kitchen_location_ids` | `409 KITCHEN_LOCATION_INVALID` (not a KITCHEN of the branch), `409 LOCATION_INACTIVE`, `409 EXTRA_KITCHEN_IS_MAIN` |
| `GET /api/auth/me` | — | — | the Kitchen user's context gains `kitchen_location_ids: string[]` (main first) so the screens can offer the kitchen picker | — |
| `POST /api/inventory/requisitions` (existing) | unchanged | `kitchen_location_id` for a Kitchen user: any kitchen of his set (default main) | unchanged | `403 NOT_YOUR_KITCHEN` (outside his set) |

### 8.8 Batches (PRD-0)

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `POST /api/inventory/batches` | `production.batch.record` | `BatchBody`; `Idempotency-Key`; `location_id` optional for a Kitchen user with one kitchen (his main), required otherwise (`400 LOCATION_REQUIRED`) | `201 BatchRow` (no balance) | `400 VALIDATION_ERROR`; `404 LOCATION_NOT_FOUND` (outside branch / Kitchen set), `404 ITEM_NOT_FOUND`; `409 BATCH_LOCATION_NOT_KITCHEN`, `409 LOCATION_INACTIVE`, `409 ITEM_INACTIVE`, `409 BATCH_ITEM_NOT_WIP`, `409 BATCH_PACK_INVALID`; `403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`; `409 IDEMPOTENCY_CONFLICT` |
| `POST /api/inventory/batches/:id/reverse` | `production.batch.record` | `ReverseBody`; `Idempotency-Key` | `201 BatchRow` (the REVERSAL) | `400 REASON_REQUIRED`; `404 BATCH_NOT_FOUND`; `409 BATCH_IS_REVERSAL`, `409 BATCH_ALREADY_REVERSED` (`reversal: BatchRow`), `403 BATCH_REVERSAL_DAY_PASSED`, `409 REVERSAL_WOULD_GO_NEGATIVE` (`balance` and `quantity_base` only with `stock.view`), `409 LOCATION_INACTIVE`, `409 ITEM_INACTIVE` |
| `GET /api/inventory/batches` | `production.batch.view` | `?location_id&item_id&date_from&date_to&kind&limit&cursor` (dates = business dates; default today); a Kitchen user only his kitchens | `200 BatchRow[]` newest first | `400` |
| `GET /api/inventory/batches/:id` | `production.batch.view` | — | `200 BatchRow` | `404` |
| `GET /api/inventory/batch-items` | `production.batch.record` | `?location_id` | `200 { item_id, code, name, base_uom, packs: { id, label, conversion_factor }[], last_used_at: string \| null }[]` — active WIP items, the ones recorded at that kitchen in the last 14 days first (the phone's big buttons, 12.6) | — |

The stock ledger (`GET /api/inventory/stock/movements`) shows the two new types; `movement_type` filters accept them; the row's document reference is the batch number (`PB-…`) through a join on `production_batch.stock_movement_id` [technical].

### 8.9 Errors (new codes; `docs/reference/ERROR-CODES.md` is regenerated)

| Status | Code | When |
|---|---|---|
| 400 | `CHANGE_NOTE_REQUIRED`, `DUPLICATE_RECIPE_ITEM`, `REASON_REQUIRED`, `LOCATION_REQUIRED` | 8.3, 8.8 |
| 403 | `NOT_YOUR_CHANGE`, `BATCH_REVERSAL_DAY_PASSED` | 8.4, 8.8 (existing: `NOT_YOUR_KITCHEN`, `APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY`) |
| 404 | `RECIPE_TARGET_NOT_FOUND`, `RECIPE_VERSION_NOT_FOUND`, `BATCH_NOT_FOUND` | unknown, other branch, outside the Kitchen set |
| 409 | `RECIPE_CHANGED`, `RECIPE_CHANGE_PENDING`, `RECIPE_UNCHANGED`, `RECIPE_ITEM_INACTIVE`, `RECIPE_PACK_INVALID`, `ITEM_IN_ACTIVE_RECIPE` | 8.3, 3.13 |
| 409 | `ALREADY_DECIDED` (existing code, new route) | 8.4 |
| 409 | `DEPARTMENT_LOCATION_NOT_KITCHEN`, `DEPARTMENT_LOCATION_TAKEN`, `LOCATION_LINKED_TO_DEPARTMENT`, `EXTRA_KITCHEN_IS_MAIN` | 8.6, 8.7 |
| 409 | `BATCH_LOCATION_NOT_KITCHEN`, `BATCH_ITEM_NOT_WIP`, `BATCH_PACK_INVALID`, `BATCH_IS_REVERSAL`, `BATCH_ALREADY_REVERSED`, `REVERSAL_WOULD_GO_NEGATIVE` | 8.8 |

---

## 9. The stock-from-sales write contract for POS-6 (interface only; built in POS-6)

Owner: Inventory. Consumer: POS (R-85, R-88, R-89; C.0.1). POS never writes an Inventory table; this is the only way a sale changes stock. File (created in POS-6): `backend/src/inventory/application/stock-from-sales.ts`.

```ts
import type { PoolClient } from 'pg';

/** Who caused the movement: the department screen, or the cashier confirming a handover before Ready (R-39, PKQ-31). */
export interface SaleActor { userId: string; role: 'STATION' | 'CASHIER' | 'MANAGER' | 'OWNER'; sessionId: string | null }

export interface SaleConsumeInput {
  branchId: string;
  orderLineId: string;          // pos_order_line.id (a deal PART line; a deal parent line is never passed)
  readySeq: number;             // 1 for the line's first Ready; POS adds 1 after each take-back (idempotency with orderLineId)
  locationId: string | null;    // the department's stock location at this moment (pos_department.stock_location_id)
  menuItemSizeId: string;       // the line's size
  addons: { addonId: string; quantity: number }[];   // per one unit of the line (POS-2 stores add-ons per line)
  quantity: number;             // the line's quantity (integer ≥ 1)
  actor: SaleActor;
}

export type SaleConsumeResult =
  | { status: 'DEDUCTED'; consumptionId: string; recipeVersionIds: string[]; movementCount: number }
  | { status: 'NO_RECIPE'; consumptionId: string; missing: { kind: 'SIZE' | 'ADDON'; id: string }[] }  // recorded for the "sold without recipe" list
  | { status: 'NO_LOCATION'; consumptionId: string }                                                     // department not linked: recorded, nothing deducted
  | { status: 'ALREADY_DONE'; consumptionId: string };                                                   // same (orderLineId, readySeq) again

export interface SaleReverseInput {
  branchId: string;
  orderLineId: string;
  reason: 'TAKE_BACK' | 'CANCEL_AFTER_READY';
  actor: SaleActor;
}
export type SaleReverseResult =
  | { status: 'REVERSED'; consumptionId: string }
  | { status: 'ALREADY_REVERSED' | 'NOTHING_TO_REVERSE'; consumptionId: string | null };

export interface StockFromSales {
  /** Inside POS's own transaction (`tx`), after POS locked its order / ticket / line rows. Never refuses for missing stock. */
  consumeOnReady(tx: PoolClient, input: SaleConsumeInput): Promise<SaleConsumeResult>;
  /** Reverses the line's last un-reversed consumption with linked SALE_REVERSAL movements; cancel before Ready calls nothing. */
  reverseOnTakeBack(tx: PoolClient, input: SaleReverseInput): Promise<SaleReverseResult>;
}
```

Rules POS-6 builds behind it (fixed here so RCP-1 stores what they need):

1. **Recipe version:** the size's and each add-on's **ACTIVE** version at the moment of the call (`menu_recipe_version` `status = 'ACTIVE'`, by `menu_recipe.target_id`); its id is stored with the consumption, so later changes never touch it (5.2). A "uses no stock" version (0 lines) is DEDUCTED with 0 movements. A size or add-on without any version in force → NO_RECIPE, recorded, nothing deducted (R-89).
2. **Quantities:** per stock item, Σ (line `quantity_base` × line quantity) over the size's recipe plus Σ (add-on line `quantity_base` × add-on quantity × line quantity); one `SALE` movement per item at `locationId` (negative), linked to the consumption; same item from size and add-on summed [DEFAULT]. No figure goes back to POS (a department screen never sees stock, C.0.4).
3. **Never refused for missing stock** (R-89): `SALE` may take a balance below zero; a new ADR extends ADR-0018 (POS-6), and the `stock_movement` CHECKs and `inventory_validate_stock_movement` are rebuilt with `SALE` / `SALE_REVERSAL` (the same pattern as 2.2). Inactive items cannot occur (3.13).
4. **Idempotent** per (orderLineId, readySeq) (unique row in `sale_consumption`); the reverse is linked and once per consumption.
5. **Locks:** pair locks (`lockStockPair`) taken in (item id, location id) order inside `consumeOnReady`, after POS's own locks (POS lock order: day → order → tickets → lines; then Inventory pairs). Two departments' Ready on different items never wait on each other; the same item at the same location serialises for a few ms.
6. **Audit:** `stock_movement_audit` with `actor_role` = the actor's role — POS-6 widens `stock_movement_audit_actor_role_check` with `STATION` (today: OWNER, MANAGER, STORE_KEEPER, KITCHEN, CASHIER).
7. **In POS's transaction or through the outbox:** POS-6 decides. Recommendation from this slice's measurements: in the transaction — one PRODUCTION movement with its audits and locks costs about 2 ms (2.6), so a 10-line ticket with ~3 items per line stays well under the 200 ms Ready target, and the stock is never out of step with Ready.

---
## 10. Live data and notifications

- **No new live type** [DEFAULT]. Recipe screens read on open and after their own saves (one request); the approval queue and an open editor re-read when a `notification` event of `recipe.change_*` arrives on the existing stream (the Owner's queue) or after their own action. Batch entry writes STOCK_POSITION through the existing movement audit (only `stock.view` holders and the Kitchen set receive it, unchanged); the batch list re-reads after its own save. Department link: the existing MENU reset (a department write). Extra kitchens: `identity_changed 'user:<id>'` re-scopes the user's open streams.
- **Notifications** (P1a, transactional outbox, `notifications/domain/templates.ts`, facts schema in `inventory/domain/recipe-events.ts` — the Notifications module never reads recipe tables):

| Event | Kind | Recipients | Title / body (no quantity, no cost) | Payload (allow-list) | Link | Resolved by |
|---|---|---|---|---|---|---|
| `recipe.change_approval_needed` (NEED) | ACTION, buttons Approve / Reject (both **open the review**, 12.4) | holders of `recipe.approve` = active Owners of the branch, **not the proposer** (P1a rule; an Owner's changes never wait anyway) | "Recipe change: Tikka Pizza · Large" / "v3 by Kashif (Manager) · 2 added, 1 changed" | `version_id`, `target_kind`, `item_name`, `size_name`, `version_no`, `proposed_by_name`, `proposed_role`, `lines_added`, `lines_removed`, `lines_changed`, `change_note` | `/stock/recipe-approvals?open=<version id>` | `recipe.change_approval_resolved` |
| `recipe.change_approval_resolved` (RESOLVE) | — | — | every recipient's notification turns "Approved by Imran · 10:42" / "Rejected …" / "Withdrawn …" | facts: `version_id`, `outcome` (APPROVED / REJECTED / WITHDRAWN), `by_name`, `at` | — | — |

  Entity type `RECIPE_CHANGE` (2.2), entity id = the version id; collapse one per version; `entity_seq` drawn under the recipe lock (P1a resolve order). `change_note` is the proposer's own words (≤ 300) — in-app payload only, never on a lock screen [DEFAULT; Security checks it like POS-3's note]. Lock screen (P1b `lockScreenText`, if the Owner has an approval phone): title "Recipe change waiting", body "Tikka Pizza · Large" (no names, no quantities); **no P1b action token** (`push-sender.ts` unchanged): tapping opens `/notifications/<id>?via=push&do=approve`, which opens the review read fresh. Phone push needs HTTPS hosting (P1b), so on the LAN the Owner uses the in-app notification.
- **No notifications for batches, department links or extra kitchens** [DEFAULT]. `stock.went_negative` cannot come from this slice (no movement here may go below zero).

---

## 11. Audit (same transaction as the change)

| Change | Row | Content |
|---|---|---|
| recipe saved (direct) | `menu_recipe_audit` RECIPE_VERSION / ACTIVATE | version no, base, lines (item, pack, quantity, base quantity), note, the version replaced |
| recipe proposed | RECIPE_VERSION / PROPOSE | as above + `needs_approval`, the setting of that moment |
| approved / rejected | RECIPE_VERSION / APPROVE, REJECT | decision note; for APPROVE the version replaced; channel (from the P1a action record) |
| withdrawn | RECIPE_VERSION / WITHDRAW | — |
| setting | SETTING / SETTING_UPDATE | before / after |
| batch / reversal | `production_audit` RECORD / REVERSE (+ `stock_movement_audit` CREATE of the movement) | batch number, kitchen, item, pack, quantity, base quantity, note or reason, reversal link |
| department link | `menu_audit` DEPARTMENT / UPDATE (POS-1) | `stock_location_id` before / after |
| extra kitchens | `identity_audit` USER_UPDATED | `extra_kitchen_location_ids` before / after |
| decision from a notification | `notification_action` (P1a) | channel, device, outcome |

Common: actor, role at that time, session (where the table has it), database time. No API reads these audits in this slice except through the versions themselves (history) and the batch rows.

---

## 12. Frontend

Lazy routes as the existing features. New folder `src/features/recipes/` (recipes, approvals); batches in `src/features/stock/batches/`; changes in `src/features/pos/setup/` (departments), `src/features/users/` (extra kitchens), `src/features/stock/demands/` (kitchen picker), `src/features/stock/ledger/` (labels), `src/features/stock/transfers/` (prefill), `src/features/notifications/` (rendering). Navigation (Stock group): "Recipes" (`recipe.view`), "Recipe approvals" (Owner; badge = waiting count from the summary), "Batches" (`production.batch.view`). All screens work at 1366 × 768; batch entry is built phone-first (360 × 640) and tablet.

### 12.1 Recipes list `/stock/recipes`

Tabs **Sizes** · **Add-ons**. Header: "212 of 600 sizes have no recipe · 4 changes waiting" (summary; Owner sees "Review" next to waiting). Filter chips: All · **No recipe** (default on first visit while any are missing) · Waiting · Done; department select; search box (server search, debounce 250 ms); "Show switched-off items". Rows: item name (Urdu name small), size, department, state badge ("No recipe" red / "v3 · 4 items" / "Uses no stock" / "Waiting approval" amber), last change date; click → editor. Paged (50, "Load more"). Keyboard: ↑ ↓ Enter.

### 12.2 Recipe editor `/stock/recipes/:targetId`

- Header: item · size · department; badge of the version in force ("v3 since 4 Dec, by Owner") or "No recipe yet".
- **Waiting change banner** when one waits: "Change v4 by Kashif (Manager), 2 h ago — waiting for the Owner." Buttons: Owner → **Review** (12.4 dialog); proposer → **Withdraw**; others → View. While it waits the form is read-only (3.9).
- **Lines table** (editable when `save_mode` is not null): stock item picker (search the existing `GET /api/inventory/items?search=&active=true`, shows code, name, type badge — **WIP** highlighted —, base unit); unit select (base unit + the item's active packs from `GET /api/inventory/pack-variants?item_id=`); quantity (decimal input, numeric keyboard); "= 0.18 kg" base preview; remove; **Add line** (Enter adds a row). Duplicate items are flagged at once. Hint under the table: "For dough, gravy, marinated chicken choose the prepared item (WIP) — the Upper Kitchen records those batches." (R-110).
- **Copy from…** (5.4): dialog with a search of sizes / add-ons that have a recipe and a multiplier field (default 1); "Replace lines" fills the table.
- **Uses no stock** tick (only with zero lines).
- **Reason for the change** (required when a version is in force; 3 … 300).
- **Cost panel** (only with `purchase.view`): per line "Rs 1 450 / kg (3 Dec) → Rs 261.00", WIP lines "no price", total "Rs 312.40 known · 1 line without price", recalculated in the browser as quantities change. Saved lines carry their rate in the detail answer; for an item added in the editor the screen asks `GET /api/inventory/recipe-rates?item_ids=…` (8.3) once per added item [technical].
- **Save button** text from `save_mode`: DIRECT → "Save" ("Takes effect at once"); NEEDS_APPROVAL → "Send for approval" ("The Owner will approve it; the current recipe stays in use until then"). Result toast; on PENDING the banner appears.
- **History** tab: versions newest first (status chip, who / role, when, note, decided by); open one read-only; "Compare with previous" shows the diff (same component as 12.4).
- Errors: `RECIPE_CHANGED` → "Someone changed this recipe meanwhile" with Reload (keeps the user's lines aside to re-apply); `RECIPE_CHANGE_PENDING` → banner; `RECIPE_UNCHANGED` → "Nothing changed".

### 12.3 My changes

On the Recipes list, a "My changes" chip (for `recipe.manage` holders who are not Owners): `GET /api/inventory/recipe-changes?mine=true&status=…` with outcome badges (Waiting / Approved by … / Rejected by …: note / Withdrawn) — the proposer learns the decision here (RQ-4).

### 12.4 Recipe approvals `/stock/recipe-approvals` (Owner)

List of waiting changes, oldest first (item · size, v4 ← v3, proposer and role, age, note, +2 −0 ~1). **Review dialog** (also opened by `?open=<id>` and by the notification buttons): reads `GET /api/inventory/recipe-versions/:id` **fresh**; two columns "In force (v3)" / "Proposed (v4)", rows per item with added (green), removed (red, struck), changed (amber, "0.15 → 0.18 kg"); the cost of both at today's rates with the difference ("+Rs 43.50 per pizza"); the proposer's note; buttons **Approve** · **Reject** (note, optional) with the P1a headers; `ALREADY_DECIDED` shows "Already approved by Owner Two at 10:42". Below the list: the setting switch "Manager changes apply at once (without my approval)" with a one-line explanation in Urdu and English, confirm dialog.

### 12.5 Departments `/pos-setup/departments` (POS-1 page extended)

New column **Stock location**: the linked KITCHEN location's name, or "Not linked" (amber: "Sales will not reduce stock until linked" — text shown only once POS-6 is live; before that "Needed for stock from sales"). Edit: a select of active KITCHEN locations (`GET /api/inventory/locations`, client-side filter `location_type = KITCHEN`, already-linked ones disabled with the department's name), and "**Create kitchen location**" (needs `location.manage`): name prefilled with the department's name → `POST /api/inventory/locations { name, location_type: 'KITCHEN' }` → then `PATCH` the department; if the second call fails the location exists and is offered in the select. Without `location.view` the column is hidden.

### 12.6 Batches `/stock/batches` (phone-first)

- **Kitchen** chip at the top (only when the user has several kitchens or is Owner / Manager; remembered on the device).
- **Item buttons:** big tiles of the WIP items (`GET /api/inventory/batch-items`), recently used first, a search field for the rest.
- **Quantity:** large numeric keypad with the unit toggle (base unit / each pack, e.g. "PCS · TRAY of 10"), "= 20 PCS" preview; optional note.
- **Save** (one `Idempotency-Key` per open form; the button disables while saving; a network error keeps the key and offers Retry). Success: "PB-000123 · 20 Dough ball · Upper Kitchen" with **Send to department** (opens the existing `SendTransferDialog` prefilled: from = this kitchen, line = item + base quantity; only with `transfer.send`) and **New batch**.
- **Today** list below (BatchRow, newest first): reversal chip on reversed rows; **Reverse** (when `can_reverse`) → reason dialog → `POST …/reverse`; `REVERSAL_WOULD_GO_NEGATIVE` shows "Not enough left here to take this batch back. Record the correct batch first, then reverse this one."
- Owner / Manager: date range, kitchen and item filters, paged.
- Urdu labels next to English for the kitchen staff (the existing bilingual pattern of the kitchen screens).

### 12.7 Other changes

- **Users** (`/admin/users`, Owner): for a Kitchen user, "Main kitchen" (existing) + "**Also covers**" multi-select of active KITCHEN locations (not the main one); the list shows "Lower Kitchen + 3".
- **Demands:** a Kitchen user with several kitchens picks the kitchen (main preselected) on the new-demand form; lists show the kitchen column.
- **Stock ledger:** labels "Batch made" / "Batch reversed" with the PB number; the type filter gains them.
- **Notifications:** rendering of `recipe.change_approval_needed` (title, body, the two buttons opening the review), entity link label "Open recipe approvals".
- **Permissions matrix:** the new groups Recipes and Production with their labels (4.1); `recipe.approve` shown as Owner-only.

---

## 13. Acceptance tests and speed

### 13.1 Database (done here, 2.6; to become `recipes-db-postgres.test.ts` and `production-db-postgres.test.ts`)

Every case of 2.6 (happy paths, 106 checks, 12 races, Down / Up and its 7 refusals, merge order) as integration tests in a per-run schema, run as the runtime role.

### 13.2 Backend (vitest; integration against `TEST_DATABASE_URL`)

1. Given Tikka Pizza Large without a recipe, when a Manager saves 1 dough ball + 0.15 kg cheese, then it is v1, ACTIVE at once, the list no longer shows it as missing, the audit has ACTIVATE.
2. Given v1, when the Manager saves 0.18 kg with a reason, then v2 is PENDING, v1 stays in force, the Owners (not the Manager) get `recipe.change_approval_needed` without quantities in title or body; when an Owner approves from the notification, then v2 is ACTIVE, `effective_to(v1) = effective_from(v2)`, the notification resolves "Approved by …" for every recipient and one `notification_action` APPLIED is recorded.
3. Given setting `MANAGER_DIRECT`, a Manager's change is ACTIVE at once; a Kitchen user with `recipe.manage` still gets PENDING; switching back affects only later saves.
4. Given a waiting change, a second save by anyone → `409 RECIPE_CHANGE_PENDING` (with who / when); the proposer withdraws → WITHDRAWN, resolved WITHDRAWN; a Manager cannot decide (403); an Owner rejects with a note → REJECTED, v-in-force unchanged.
5. Given an editor opened on v2 while v3 took effect, saving with `base_version_id = v2` → `409 RECIPE_CHANGED` with the current detail.
6. Refusals: a deal size (404), quantity 0 / negative / 7 decimals (400), an inactive item (409, line index), a pack of another item (409), the same item twice (400), 41 lines (400), zero lines without `uses_no_stock` (400), a change without a reason (400), an identical change (409 RECIPE_UNCHANGED), no `recipe.manage` (403), another branch's size (404).
7. Idempotency: the same PUT with the same key twice → one version, the second answer `Idempotent-Replay: true` showing the version's current state; same key with another body → 409.
8. Cost: with `purchase.view` the detail shows the last purchase rate per base unit (pack factor applied), line costs and "1 line without price" for a WIP line; without it the `cost` fields are absent (contract test over every recipe route).
9. "No recipe" list: every active ITEM size without a version in force appears; deal sizes never; inactive sizes only with `active=false`; add-ons on their own tab and not in the header count.
10. History: v1 … v5 with statuses, who and when; any version opens read-only; compare shows added / removed / changed.
11. Department link: Pizza department → Pizza KITCHEN location (menu version raised, `menu_audit`); a STORE location → 409; a location already linked → 409 with the department's name; switching the location off while linked → 409 `LOCATION_LINKED_TO_DEPARTMENT`; without `pos.setup` → 403.
12. Extra kitchens: the Owner gives the Lower Kitchen user Pizza and Biryani; he creates a demand for Pizza (201), for Upper Kitchen (403 NOT_YOUR_KITCHEN), lists demands and transfers of all three, receives a Store → Pizza transfer, gets the "transfer arrived" notification for Pizza, receives STOCK_POSITION of Pizza on his stream (with `stock.view`); after the Owner removes Pizza his open stream stops getting Pizza rows at once; making him a Manager switches the extras off in the same transaction.
13. Batch: the Upper Kitchen user records 20 dough balls → `201`, Upper Kitchen +20 once; the same key again → replay, still +20; the same key with 25 → 409; at the Lower Kitchen (not his) → 404; a raw item → 409 BATCH_ITEM_NOT_WIP; at a STORE or FREEZER → 409; quantity 0 → 400; marinated chicken (approval item) by him → 403, by the Manager → 201.
14. Reversal: reverse with a reason → linked REVERSAL, balance back, the original row unchanged and shown "reversed by PB-…"; twice → 409 BATCH_ALREADY_REVERSED; after 20 were sent to Pizza → 409 REVERSAL_WOULD_GO_NEGATIVE (no figures for a caller without `stock.view`); yesterday's batch by the Kitchen user → 403, by the Manager → 201.
15. Transfer of WIP: 20 dough balls Upper Kitchen → Pizza by the Upper Kitchen user with `transfer.send` (and refused without it, 403); Pizza +20, Upper −20, no raw item moves; an approval WIP item to Pizza without a demand → 409 APPROVAL_REQUIRED (unchanged rule).
16. Permissions: Kitchen starts with `production.batch.*`; Manager with the four grantable codes; `recipe.approve` never appears on the matrix for any role; STATION can hold none; the requires closure (e.g. `recipe.manage` without `pack_variant.view` is dropped).
17. Ledger: `GET /api/inventory/stock/movements?type=PRODUCTION_OUTPUT` lists the batch with its PB number.
18. Upgrade: Down refusals of 2.6 as tests; the seed-list expectations of `kitchen-s1`, `kitchen-s2`, `permissions` updated for the new codes (2.6).

### 13.3 Frontend (vitest + Testing Library, `fetch` stubbed)

Recipes list filters, chips and paging; the editor: picker, units, base preview, duplicate flag, copy with multiplier, "uses no stock", reason required, Save vs "Send for approval" from `save_mode`, waiting banner (Owner / proposer / others), 409 handling (changed, pending, unchanged), cost panel present / absent by permission; history and compare; approvals queue and review dialog (fresh read on open, decision with the P1a headers, already-decided message), the setting switch with confirm; departments column, select, create-and-link (second call failing); users "Also covers"; demand kitchen picker; batch screen on a 360 px viewport: tiles, keypad, unit toggle, one key per form and retry with the same key, success with "Send to department" prefilling the transfer dialog, reverse dialog and its errors; ledger labels; the notification row rendering.

### 13.4 Speed (ADR-0021 D-03; QA states the data volume)

| What | Target | Measured here (database part, 2.6) |
|---|---|---|
| Recipe list page / search / header counts | API < 200 ms (95 %) | p95 5.7 / 4.3 / 3.4 ms with 703 targets, 580 recipes |
| Recipe detail with cost | < 200 ms | p95 2.0 ms with 20 000 purchase records |
| Save a recipe change (10 lines) / propose / approve | save on screen < 300 ms | p95 5.7 / 7.9 / 3.4 ms |
| Batch entry | < 200 ms (plan PRD-0 acceptance 6) | p95 5.2 ms |
| Batch list (today, one kitchen) | < 200 ms | p95 1.2 ms |
| Approval notification reaching the Owner's open screen | < 1 s | P1a path unchanged (measured P1a: ≈ 20 ms commit → stream) |
| First screen of the batch page on a phone, warm cache | < 2 s | one request (`batch-items`) + the list |

QA repeats them through the API with the same volume (2.6: 300 stock items with packs, 20 000 purchase records, 200 menu items × 3 sizes, 100 add-ons, 580 recipes × 3 versions × 8 lines, 40 waiting changes; the backend agent adds the generator as `backend/scripts/perf/rcp1-volume.sql`) and on the restaurant PC.

---

## 14. Parallel build split

All agents work from this file only; a shape change needs the Master. Migration number fixed: `202612160030`.

**Backend (`feat/rcp-1-be`)**
- B-1. Migration = 2.2 verbatim; grants 2.3 appended to `scripts/runtime-grants.sql`; `npm run db:reference` regenerated.
- B-2. Identity: catalog codes, groups, labels, `requires`, `owner_only` for `recipe.approve` (4.1); `KITCHEN_STARTING_CODES` + the two batch codes; update the seed expectations in `tests/integration/kitchen-s1-postgres.test.ts`, `kitchen-s2-postgres.test.ts`, `permissions-postgres.test.ts` (2.6). Extra kitchens: `user-rules.ts` (only KITCHEN; switch off on role change / main-kitchen change), `user-service.ts` (2.4 order, audit, `NOTIFY identity_changed`), repository methods, `UserSummary.extra_kitchen_location_ids`, `/api/auth/me` `kitchen_location_ids`.
- B-3. Inventory scope: `kitchen-scope.ts` `allowedLocationIds` = main + active extras + their freezers (one query joined on `app_user_kitchen_location` by `auth.userId`); `pg-requisition-repository.ts` create (kitchen in the set); `notification-worker.ts` `recipients` and the directory (`listUsersWithPermission` returns the Kitchen set or the extras). Every other scoped path follows automatically — tests 13.2-12.
- B-4. Recipes: `inventory/domain/recipe.ts` (zod bodies, shapes 8.2, diff), `recipe-events.ts` (facts schemas), `application/recipe-service.ts`, `recipe-repository.ts`, `persistence/pg-recipe-repository.ts` (2.4 order; list / summary / detail / history / review / queue SQL; cost lateral join of 5.5), `recipe-audit.ts`, `location-read-contract.ts`; routes `api/recipe-routes.ts` (8.3 – 8.5, `GET /api/inventory/recipe-rates`); the action route in `notifications/api/action-audit.ts`; templates, allow-list and `lockScreenText` in `notifications/`; no token minting.
- B-5. Batches: `domain/production.ts`, `application/production-service.ts`, `persistence/pg-production-repository.ts` (2.4 order, `lockStockPair`, `appendStockMovementAudit`), `production-audit.ts`, `api/production-routes.ts` (8.8); ledger list: the two types and the PB join.
- B-6. POS: `DepartmentRow.stock_location_id`, the PATCH field and checks through `location-read-contract.ts` (8.6), `menu_audit`; `stock-location-service` deactivation maps `LOCATION_LINKED_TO_DEPARTMENT`.
- B-7. The POS-6 interface file is **not** created (9 is the spec); `MODULE-BOUNDARIES.md` is updated by the Master (16).
- B-8. Tests of 13.1 / 13.2; speed run with the volume script; `typecheck`, `lint`, `test`.

**Frontend (`feat/rcp-1-fe`)** — owns `src/features/recipes/**`, `src/features/stock/batches/**` and the listed changes in `pos/setup`, `users`, `stock/demands`, `stock/ledger`, `stock/transfers` (prefill prop only), `notifications`, nav / routes, `src/test/permissions.ts`.
- F-1. Types 8.2, `api.ts`, messages (English + Urdu labels for the batch screen).
- F-2. Screens 12.1 – 12.7.
- F-3. Tests 13.3; `typecheck`, `lint`, `test`, `build`; screenshots at 1366 × 768 (recipes, approvals, departments) and 360 × 640 (batches) for the Master.

**Stubs until the backend is merged:** `fetch-routes.ts` typed fixtures for every route of 8; notifications with the existing test helpers.

**Merge order:** backend → frontend. QA and Security / Review per AGENTS.md. **Security / Review design check before build** (new: an approval flow with an Owner-only code, a privacy exception for `change_note` in the in-app payload, Kitchen scope widened by extra kitchens, a new ledger type). Running the migration on `erp_local` or the restaurant server needs the owner's approval.

---
## 15. Open points (each with the default used in this contract)

**Owner questions** (RQ-n; the Master numbers them PKQ-nn when asking; Roman Urdu text and the recommended answer, which is the DEFAULT built here):

| # | Question (Roman Urdu) | Options | Recommended (= built) | Who |
|---|---|---|---|---|
| **RQ-1** = **PKQ-26** | "Shuru ki saari recipes Owner / Manager daalenge, un par manzoori nahi chahiye. Us ke baad agar koi recipe badle (miqdar ya cheez), to kya woh Owner ki manzoori ke baad hi lagu ho?" | (a) "Haan, Owner ke ilawa har tabdeeli Owner ki manzoori se (Recommended)" — "Manager / kitchen head badle to Owner ko app mein notification; Approve tak purani recipe chalti rahe. Har tabdeeli ka record; purani sale purani recipe par." (b) "Manager khud badal sake" — "Sirf kitchen head wagera ki tabdeeli par Owner ki manzoori." (c) "Manager bhi manzoori de sake" (d) "Sirf jis tabdeeli se cost barhe us par manzoori" | (a). (b) is the setting switch (no rebuild, 5.3); (c) is a small catalog + CHECK change (4.1); (d) is not built (needs cost rules) | **Owner** |
| **RQ-2** | "Jo tayyar cheez (jaise marinated chicken) 'kitchen ko bhejne ke liye manzoori chahiye' wali hai, us ka batch kaun likh sake?" | (a) "Tayyar cheezon par yeh nishaan na lagayen; batch Upper Kitchen ka banda likhe (Recommended)" — "Kachi cheez (chicken) store se manzoori ke saath hi aati hai; tayyar cheez ka batch kitchen hi likhta hai." (b) "Nishaan wali tayyar cheez ka batch sirf Owner / Manager likhen" (c) "Nishaan ho phir bhi kitchen ka banda likh sake" | (a): the item form warns when "Needs approval" is ticked on a WIP item ("Upper Kitchen will not be able to record its batches"); the rule built is (b) for any WIP item that still has the flag (Q-046 extended, 3.19) — safest until he answers; (c) would mean an exception to his Q-046 answer | **Owner** |
| **RQ-3** | "Pizza, Biryani wagera ki stock jagah par maal ki demand aur receive kaun kare?" | (a) "Lower Kitchen ka head — ek login, sab department jagahen (Recommended)" — "Ek hi banda sab departments ki demand aur receiving kare." (b) "Har department ka apna login" | (a), built as "extra kitchens" (6.3); (b) works too without any change (no extras given) | Owner confirms (Architect's design point) |
| **RQ-4** | "Recipe ki tabdeeli manzoor / na-manzoor hone par badalne wale ko notification jaye?" | (a) "Nahi, woh recipe screen par dekh le (Recommended for now)" (b) "Haan, notification" | (a): "My changes" (12.3); (b) needs the one-named-user recipient (PUR-1) | Owner |
| **RQ-5** | "Saare menu ki recipes ek ek kar ke screen par likhni hain, ya Excel file se ek saath daalne ka tareeqa bhi chahiye?" | (a) "Screen par, 'copy from size' ke saath (Recommended)" (b) "Excel import bhi" | (a); (b) = slice RCP-1b (ADR-0017 preview → check → import) | Owner |
| **RQ-6** | "Upper Kitchen ka banda galat batch kitni der tak khud wapas le sake?" | (a) "Usi din tak; baad mein Manager / Owner (Recommended)" (b) "Kabhi bhi" (c) "Sirf Manager / Owner" | (a) (7.3) | Owner |

**Technical / Master points:**

| # | Point | Default used | Who |
|---|---|---|---|
| RP-1 | Department locations are `KITCHEN` locations, one per department, unique both ways | 6.1, 6.2 (plan DEFAULT confirmed) | Master |
| RP-2 | Kitchen users with extra kitchens; extras change does not end sessions; STATION no location link | 6.3 | Master / Security |
| RP-3 | The department link (POS column) and Inventory's location read contract are brought forward from POS-6 into RCP-1 | 6.2; MODULE-BOUNDARIES note (16) | Master |
| RP-4 | Recipe lines: any item type, base unit or pack, one line per item, 0 … 40 lines, "uses no stock" = zero lines counted as having a recipe | 5.1 | Master |
| RP-5 | Versions take effect at the save / approval moment; no future dates; a reason for every change after the first | 5.2, 3.5 | Master |
| RP-6 | While a change waits, nobody saves another change of that recipe; the Owner decides first | 3.9 | Master |
| RP-7 | Identical changes refused | 3.10 | Master |
| RP-8 | Copy between sizes in the browser (no endpoint); multiplier | 5.4 | Master |
| RP-9 | Cost preview only with `purchase.view`; last purchase rate (any supplier / brand / pack) ÷ pack factor; WIP "no price"; never stored | 5.5 | Master (Owner may want "average of last 3") |
| RP-10 | Add-ons are not counted as "missing" in the header | 5.6 | Master |
| RP-11 | Item switch-off blocked while used by a recipe in force or waiting (backstop; no app path today) | 3.13 | Master |
| RP-12 | Batch only for WIP items, only at a KITCHEN location (not a store or freezer), 0 < quantity ≤ 100 000 | 7.1 | Master |
| RP-13 | Kitchen role starts with `production.batch.*`; `transfer.send` per person by the Owner | 4.1 | Master |
| RP-14 | A reversal never goes below zero: record the correct batch first | 7.3 | Master |
| RP-15 | No new live type; no batch notifications | 10 | Master |
| RP-16 | `change_note` (proposer's free text) in the in-app payload of the approval notification, never on the lock screen | 10 | **Security** |
| RP-17 | POS-6: in Ready's transaction (recommended) or outbox; same item from size and add-on summed; `STATION` added to the movement audit roles | 9 | POS-6 Architect |
| RP-18 | The existing seed-list tests change with the new codes | 2.6, B-2 | Backend |

---

## 16. Documents the Master updates on merge

- **Plan** `pos-kds-purchaser-plan.md`: R-87 (approval DEFAULT built with the setting; PKQ-26 still open), R-111 (PRD-0 details), B.8 design point (answered: KITCHEN locations, extra kitchens, no STATION link), RCP-1 "out of scope: the approval flow" superseded, C.0.4 tables (two recipe notifications, no new live type).
- **MODULE-BOUNDARIES.md**: Inventory — recipes built (tables), batch entry built, the location read contract offered to POS from RCP-1 (not POS-6); POS — owns `pos_department.stock_location_id` and the view `pos_menu_recipe_target` (the menu read contract); Identity — owns `app_user_kitchen_location`.
- **ADR-0019** update: D-02 "one kitchen per Kitchen user" → main kitchen + extra kitchens (6.3); Q-046 extended to `PRODUCTION_OUTPUT` (3.19).
- **ADR-0018** note: `PRODUCTION_REVERSAL` follows "everywhere else" (never below zero).
- **live-data-events-contract.md**: no change of types; the Kitchen set now includes extra kitchens.
- **notifications-p1a-contract.md**: the two recipe event types, the entity type `RECIPE_CHANGE`, the payload allow-list (RP-16).
- **OWNER-QUESTIONS.md**: RQ-1 … RQ-6.
- **docs/reference/** regenerated by the backend (`npm run db:reference`, error codes, permissions).
