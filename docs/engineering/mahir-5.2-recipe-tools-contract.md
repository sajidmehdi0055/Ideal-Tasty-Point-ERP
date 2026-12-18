# Mahir slice 5.2 — Recipe tools (groups, Scale %, Copy from any recipe, recipe import): contract

Status: CONTRACT for the build. Date 2026-12-18. Branch `feat/mahir-5-recipe-production`. Authority: ERP-ROADMAP 4a Phase 5 ("recipe groups, copy, scale, import"; owner decision 2026-12-17, [Mahir A-to-Z parity](../decisions/2026-12-17-mahir-a-to-z-parity.md)); screen list [5-recipe-production-wastage.md](../requirements/mahir-parity/5-recipe-production-wastage.md) rows "Recipe groups", "Copy recipe", "Scale %", "Recipe import" and slice row 5.2; approved design boards `docs/design/mahir-5/Main.dc.html` and `Batch.dc.html` (editor header "Recipe group" select, buttons "Copy from…" and "Scale %"; list note "Group filter · Import Excel (data import wala) · Copy from kisi bhi recipe · Scale % (120% = har miqdar 1.2 guna)"). Builds on RCP-1 ([rcp-1-prd-0-contract.md](rcp-1-prd-0-contract.md) 5.3, 5.4, 8.3, 12.1, 12.2), 5.1 ([mahir-5.1-packing-order-type-contract.md](mahir-5.1-packing-order-type-contract.md)), 5.3 as built ([mahir-5.3-batch-recipe-contract.md](mahir-5.3-batch-recipe-contract.md): batch recipes share `menu_recipe*`, editor `mode="BATCH"`), and the data-import module ([ADR-0017](../decisions/ADR-0017-data-import-demo-data-backup.md) D-01, [import-contract.md](import-contract.md)). Kept: Owner approval of recipe changes (PKQ-26 / PKQ-89).

**PKQ-75 history.** On 2026-12-13 the owner picked "Screen par, 'copy from size' ke saath" (no recipe import then; RCP-1 1.2 left the hook "request_key nullable for an import"). The Mahir parity decision of 2026-12-17 (ERP-ROADMAP 4a Phase 5 "recipe groups, copy, scale, **import**") supersedes that for this slice: import is approved roadmap work. PKQ-75 stays in the record as answered; screen entry with "Copy from…" remains the main path.

Not money: no bill, payment, price, cash or stock change (cost figures are the existing read-only preview). Review: one combined QA + Security agent (AGENTS.md gate 4).

## 1. What is built

1. **Recipe groups per branch.** A simple named list (Biryani, Pizza, BBQ): create, rename, switch off / on; never deleted. Same rules and code as Item categories (4.1, `item_category`): name 1 … 60, trimmed, no control characters, unique per branch ignoring letter case.
2. **One group per recipe, optional**, for menu (size, add-on) and batch recipes alike. The group belongs to the **recipe head** (`menu_recipe`), not to a version: setting, changing or clearing it writes no version and needs no approval, and works while a change waits. Every change is kept (who, role, when, which group). A switched-off group keeps its recipes (shown "Biryani (off)") but cannot be given to another recipe. Setting a group on a target that has no recipe yet creates its head (no version; still "No recipe").
3. **Group filter** on the recipes list (Sizes, Add-ons, Batch tabs): All · a group · "No group".
4. **Scale %** in the editor: one percentage multiplies every line quantity of the draft; the user checks and saves as a normal new version (change note, approval rule unchanged). Browser only, no endpoint.
5. **Copy from any recipe** in the editor (menu and batch): source tabs Sizes · Add-ons · Batch recipes, with the existing multiplier. Browser only, as RCP-1 5.4.
6. **Recipe import** through the data-import module: two new import kinds `menu_recipes` and `batch_recipes`, template download, preview, commit with the checksum; every imported recipe is saved through the **same** `RecipeService.save` as the screen.

## 2. Database — migration `202612310090_inventory_recipe_tools.sql`

Number provisional: next above main's highest (`202612310070`; `…080` is reserved for 5.4); renumbered above main's highest at merge (`--check-order false` never used; the migration-list test gets the name).

**Schema choice.** `menu_recipe` is immutable (`menu_recipe_no_update`), so the group is **not** a column there (changing that guard would weaken history protection). Instead an insert-only table `menu_recipe_group_assignment`: the newest row per recipe (highest `id`) is the current group, and all rows are the history — no UPDATE grant, no separate history table. The group list copies `item_category` exactly so one generic repository serves both (section 3.1).

### 2.1 Up (copy exactly)

```sql
-- Up Migration
-- 1. Recipe groups: a branch list (the item_category pattern of 4.1), switched off, never deleted.
CREATE TABLE recipe_group (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recipe_group_id_branch_unique UNIQUE (id, branch_id)
);
CREATE UNIQUE INDEX recipe_group_name_unique ON recipe_group (branch_id, lower(name));
CREATE INDEX recipe_group_list_idx ON recipe_group (branch_id, lower(name), id);
CREATE FUNCTION inventory_guard_recipe_group_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Recipe group identity, branch and creation time are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recipe_group_identity_immutable BEFORE UPDATE ON recipe_group
FOR EACH ROW EXECUTE FUNCTION inventory_guard_recipe_group_update();
CREATE TRIGGER recipe_group_no_delete BEFORE DELETE ON recipe_group
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER recipe_group_no_truncate BEFORE TRUNCATE ON recipe_group
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

CREATE TABLE recipe_group_audit (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  actor_id text NOT NULL CHECK (length(btrim(actor_id)) > 0),
  actor_role text NOT NULL CHECK (actor_role IN ('OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'PURCHASER')),
  action text NOT NULL CHECK (action IN ('CREATE', 'UPDATE')),
  before_data jsonb,
  after_data jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT recipe_group_audit_group FOREIGN KEY (group_id, branch_id) REFERENCES recipe_group (id, branch_id) ON DELETE RESTRICT,
  CHECK ((action = 'CREATE' AND before_data IS NULL) OR (action = 'UPDATE' AND before_data IS NOT NULL))
);
CREATE INDEX recipe_group_audit_group_idx ON recipe_group_audit (group_id, occurred_at);
CREATE TRIGGER recipe_group_audit_immutable BEFORE UPDATE OR DELETE ON recipe_group_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER recipe_group_audit_no_truncate BEFORE TRUNCATE ON recipe_group_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 2. A recipe head's group: insert-only; the newest row (highest id) is the current group, NULL = none.
-- Every row is also the history (who, role from the user row, when, which group).
CREATE TABLE menu_recipe_group_assignment (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  branch_id text NOT NULL CHECK (length(btrim(branch_id)) > 0),
  recipe_id uuid NOT NULL,
  group_id uuid,
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT menu_recipe_group_assignment_recipe FOREIGN KEY (recipe_id, branch_id) REFERENCES menu_recipe (id, branch_id) ON DELETE RESTRICT,
  CONSTRAINT menu_recipe_group_assignment_group FOREIGN KEY (group_id, branch_id) REFERENCES recipe_group (id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX menu_recipe_group_assignment_current_idx ON menu_recipe_group_assignment (recipe_id, id DESC);
CREATE INDEX menu_recipe_group_assignment_group_idx ON menu_recipe_group_assignment (group_id) WHERE group_id IS NOT NULL;

-- The actor is an active user of the branch (role stamped from the user row, review M-1); a group
-- is set only while it is on; setting the group the recipe already has is refused (no empty history rows).
CREATE FUNCTION inventory_validate_recipe_group_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_group uuid; found boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('recipe_group_assignment:' || NEW.recipe_id, 0));
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  IF NEW.group_id IS NOT NULL AND NOT (SELECT active FROM recipe_group WHERE id = NEW.group_id FOR SHARE) THEN
    RAISE EXCEPTION 'RECIPE_GROUP_INACTIVE: a switched-off recipe group cannot be given to a recipe';
  END IF;
  SELECT true, group_id INTO found, current_group FROM menu_recipe_group_assignment
   WHERE recipe_id = NEW.recipe_id ORDER BY id DESC LIMIT 1;
  IF NEW.group_id IS NOT DISTINCT FROM current_group AND (found OR NEW.group_id IS NULL) THEN
    RAISE EXCEPTION 'RECIPE_GROUP_UNCHANGED: the recipe already has this group';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER menu_recipe_group_assignment_validate BEFORE INSERT ON menu_recipe_group_assignment
FOR EACH ROW EXECUTE FUNCTION inventory_validate_recipe_group_assignment();
CREATE TRIGGER menu_recipe_group_assignment_immutable BEFORE UPDATE OR DELETE ON menu_recipe_group_assignment
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER menu_recipe_group_assignment_no_truncate BEFORE TRUNCATE ON menu_recipe_group_assignment
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 3. Import log: two new kinds (widened only after checking the current text).
DO $$ BEGIN
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
      WHERE c.conrelid = 'import_batch'::regclass AND c.conname = 'import_batch_kind_check')
     IS DISTINCT FROM 'CHECK ((kind = ANY (ARRAY[''units''::text, ''brands''::text, ''suppliers''::text, ''locations''::text, ''items''::text, ''pack_variants''::text, ''opening_stock''::text])))' THEN
    RAISE EXCEPTION 'import_batch_kind_check is not the expected definition: merge by hand';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check,
  ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants',
    'opening_stock', 'menu_recipes', 'batch_recipes'));
```

### 2.2 Down, grants, locks

```sql
-- Down Migration
LOCK TABLE recipe_group, recipe_group_audit, menu_recipe_group_assignment, import_batch IN SHARE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM recipe_group) OR EXISTS (SELECT 1 FROM menu_recipe_group_assignment)
     OR EXISTS (SELECT 1 FROM import_batch WHERE kind IN ('menu_recipes', 'batch_recipes')) THEN
    RAISE EXCEPTION 'Rollback of slice 5.2 refused: recipe groups or recipe imports exist and are never deleted';
  END IF;
END $$;
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check,
  ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units', 'brands', 'suppliers', 'locations', 'items', 'pack_variants', 'opening_stock'));
DROP TABLE menu_recipe_group_assignment;
DROP FUNCTION inventory_validate_recipe_group_assignment();
DROP TABLE recipe_group_audit;
DROP TABLE recipe_group;
DROP FUNCTION inventory_guard_recipe_group_update();
```

Down drops only empty tables (guarded); recipe heads a group call created stay (they are ordinary heads with no version). No backfill; no existing row changes on Up. Expected size: groups ≤ 100 per branch; assignments ≈ recipes × changes (thousands).

**Grants** — append to `backend/scripts/runtime-grants.sql` (identity column needs no sequence grant; tested):

```sql
-- Mahir parity slice 5.2 (migration 202612310090_inventory_recipe_tools,
-- docs/engineering/mahir-5.2-recipe-tools-contract.md 2). Stamped (no grant): menu_recipe_group_assignment.id, actor_role, assigned_at.
GRANT SELECT ON recipe_group, recipe_group_audit, menu_recipe_group_assignment TO :"runtime_role";
GRANT INSERT (id, branch_id, name), UPDATE (name, active, updated_at) ON recipe_group TO :"runtime_role";
GRANT INSERT ON recipe_group_audit TO :"runtime_role";
GRANT INSERT (branch_id, recipe_id, group_id, actor_id) ON menu_recipe_group_assignment TO :"runtime_role";
```

**Lock order (group set):** head insert `ON CONFLICT DO NOTHING` (5.3 head trigger reads the WIP item `FOR SHARE`) → advisory `recipe_group_assignment:<recipe_id>` (service takes it, the trigger again, a no-op) → group row `FOR SHARE` → caller's `app_user` `FOR SHARE` (trigger). The recipe-version lock is not taken: group and versions are independent. Group PATCH locks only its `recipe_group` row (`FOR UPDATE`).

**Run while writing this contract** (PostgreSQL 16.15, throwaway superuser role and databases, migrations of main 404c82f, all dropped afterwards): upgrade main → 5.2 via node-pg-migrate OK; re-run "No migrations to run"; fresh run of all migrations OK; `down 1` on empty OK and `up` again OK; `runtime-grants.sql` + section 2.2 grants applied with `ON_ERROR_STOP`. Behaviour: duplicate name (any case) → unique violation; untrimmed name → check; clear when none → `RECIPE_GROUP_UNCHANGED`; set (role sent `KITCHEN`) → stamped `OWNER`; same group again → `RECIPE_GROUP_UNCHANGED`; other-branch group → FK; other-branch or inactive actor → `ACTOR_INVALID`; switched-off group → `RECIPE_GROUP_INACTIVE`; clearing an off group allowed; UPDATE / DELETE / TRUNCATE of assignments and groups, branch change → refused; import kind `menu_recipes` accepted, unknown kind refused; `down 1` with data → refused, nothing dropped. Runtime role: inserts group, audit, assignment; rename allowed; setting `actor_role` / `assigned_at`, UPDATE of assignments, branch change → permission denied; `batch_recipes` import row accepted. Two concurrent "clear" inserts → second waits, then `RECIPE_GROUP_UNCHANGED`.

**DB refusals → API** (in the group repository): `RECIPE_GROUP_INACTIVE` → `409 RECIPE_GROUP_INACTIVE`; `RECIPE_GROUP_UNCHANGED` → the current answer, 200 (race of two equal sets); FK `menu_recipe_group_assignment_group` → `404 RECIPE_GROUP_NOT_FOUND`; `ACTOR_INVALID` → `403 FORBIDDEN`.

## 3. API (inventory; permissions unchanged: `recipe.view`, `recipe.manage`; import `data.import`)

### 3.1 Recipe groups — shared code with Item categories

Extract the body of `pg-item-category-repository.ts` / `item-category-service.ts` / `domain/item-category.ts` into one generic **branch named list** (`inventory/persistence/pg-branch-named-list.ts`, `application/branch-named-list-service.ts`, `domain/branch-named-list.ts`) configured by table, audit table and its key column, count SQL, permissions (view / manage), and error codes; Item categories become one configuration with **no behaviour change** (their existing tests pass unchanged), recipe groups the second. No copied SQL or schema.

| Method and path | Permission | Body / query | Success | Errors |
|---|---|---|---|---|
| `GET /api/inventory/recipe-groups` | `recipe.view` | `?active=true\|false&search` | `200 RecipeGroup[]` ordered lower(name), id | `400` |
| `POST /api/inventory/recipe-groups` | `recipe.manage` | `{ name }` | `201 RecipeGroup` | `400 VALIDATION_ERROR`, `409 DUPLICATE_RECIPE_GROUP_NAME` (`existing_id`) |
| `PATCH /api/inventory/recipe-groups/:id` | `recipe.manage` | `{ name?, active? }` (one at least) | `200 RecipeGroup` (same values: nothing written) | `400`, `404 RECIPE_GROUP_NOT_FOUND`, `409 DUPLICATE_RECIPE_GROUP_NAME` |
| `PUT /api/inventory/recipes/:targetId/group` | `recipe.manage` | `{ group_id: uuid \| null }` | `200 { group: RecipeGroupRef \| null }` | `404 RECIPE_TARGET_NOT_FOUND`, `404 RECIPE_GROUP_NOT_FOUND` (unknown, other branch), `409 RECIPE_GROUP_INACTIVE` |
| `PUT /api/inventory/batch-recipes/:itemId/group` | `recipe.manage` | same | same | same + `409 BATCH_ITEM_NOT_WIP` |

`RecipeGroup = { id, name, active, recipe_count /* recipes whose current group it is */, created_at, updated_at }`; `RecipeGroupRef = { id, name, active }`. The group PUT is idempotent by value (same value → 200, nothing written; no Idempotency-Key). It is `RecipeService.setGroup(kind, targetId, body, ctx)` → repository `setGroup(ref, groupId, auth)`; the head insert of `saveIn` step (3) moves into one helper `ensureHead(client, branch, ref, target)` used by both (no copy).

### 3.2 Recipe reads (additive)

- `GET /api/inventory/recipes` gains `group_id=<uuid>|none` (any kind); `RecipeListRow += { group: RecipeGroupRef | null }`. Current group = `LEFT JOIN LATERAL (… ORDER BY id DESC LIMIT 1)` on the head.
- `RecipeDetail += { group: RecipeGroupRef | null }` for `/recipes/:id` and `/batch-recipes/:itemId`.
- New error codes: `RECIPE_GROUP_NOT_FOUND` (404), `DUPLICATE_RECIPE_GROUP_NAME` (409), `RECIPE_GROUP_INACTIVE` (409); `ERROR-CODES.md` and `DATABASE.md` regenerated.

### 3.3 Recipe import (data-import module, ADR-0017 D-01 flow unchanged)

**Format: CSV UTF-8 only.** The module parses CSV with its own parser (`data-import/domain/csv.ts`); `.xlsx` needs a new dependency, which ADR-0017 refused and this slice does not add. The Owner saves the Excel sheet as "CSV UTF-8" (as for every other import). The screen label says "Import (Excel → CSV)".

Kinds appended to `IMPORT_KINDS` after `opening_stock`: `menu_recipes`, `batch_recipes`. One CSV row = one recipe line; rows of one recipe are grouped by their target (need not be adjacent). Templates `backend/import-templates/menu_recipes.csv` / `batch_recipes.csv` (header only, byte copies in `frontend/public/import-templates/`, README section added).

| Column | menu_recipes | batch_recipes | Rule |
|---|---|---|---|
| `menu_item`, `size` | required for a size | — | menu item code or name (branch); size name of that item; deal sizes unknown |
| `addon_group`, `addon` | for an add-on | — | group name + add-on name; exactly one of (menu_item+size) / (addon_group+addon) per row |
| `wip_item` | — | required | stock item code or name; must be `WIP_SEMI_FINISHED` and active |
| `output_quantity`, `extra_cost`, `instructions` | — | output required, others optional | 5.3 schemas; given on the recipe's first row, later rows empty or equal |
| `group` | optional | optional | recipe group name (exists, on); first row, later rows empty or equal |
| `stock_item` | required | required | item code or name, the existing `itemLookup` (active; the batch's own item → error) |
| `quantity` | required | required | `quantitySchema` (0 < q ≤ 100 000, ≤ 6 decimals) |
| `unit` | optional | optional | empty or the item's base unit name = base unit; else a pack unit name matching exactly **one** active pack of the item (several → "use the base unit"); stored like a screen pack line |
| `order_types` | optional | — (column refused) | empty = all; else `;`-separated codes `DINE_IN;TAKEAWAY` (any case), 5.1 rules |
| `waste_pct` | — | optional | 5.3 `wastePctSchema`, default 0 |

Statuses (per row; the existing summary, filter and commit gates are reused):
1. `ERROR` — a bad value or reference (above), header values that differ from the recipe's first row, the same stock item twice in one recipe (`Same stock item as row N`), more than 40 lines in one recipe. Every row of a recipe with any ERROR row is also marked `ERROR` ("Recipe has errors in row N") so the file cannot be half-read.
2. `ALREADY_EXISTS` — the target already has a version in force **or** waiting: all its rows are skipped, **never overwritten** (ADR-0017); message "Recipe already exists (vN); change it on the recipe screen". A target with only rejected / withdrawn versions is `NEW`.
3. `NEW` — otherwise. `DUPLICATE_IN_FILE` and `POSSIBLE_DUPLICATE` are not used by these kinds.

Commit (existing `ImportService.commit`, unchanged gates: checksum, `IMPORT_HAS_ERRORS`, lock, one transaction): for each NEW recipe, in file order of its first row, `RecipeService.save(kind, targetId, body, key, auth)` with `base_version_id: null`, the lines in file order, `Idempotency-Key` = `import-<uuid>`; then, if `group` was given, `RecipeService.setGroup`. The command sits on the recipe's first row only; the commit loop skips rows without a command and still counts all NEW rows in `rows_new`. **All or nothing** for the whole file (ADR-0017): a refused save (e.g. `RECIPE_CYCLE` between two batch recipes of the file, caught by the service pre-check under the graph lock) → `422 IMPORT_ROW_FAILED` with `row` = the recipe's first row and `reason` = the code; nothing written.

Snapshot parts (checksum) added, existing parts untouched so other kinds' checksums do not move: `recipeTargets` (menu targets of `pos_menu_recipe_target` with codes and names), `recipeItems` (id, code, name, type, base unit, active), `recipePacks` (id, item, pack unit, factor, active), `recipeHeads` (target, in-force / waiting version id), `recipeGroups` (id, name, active).

Permission and approval: the import routes keep `data.import` (Owner only, ADR-0017); `RecipeService.save` also checks `recipe.manage` and applies `inventory_recipe_direct_allowed` as on the screen, so an Owner's imported first versions take effect at once. If `data.import` is ever made grantable, the same path makes others' imports PENDING — no import-specific approval code. `ImportTargets` gains `recipes: Pick<RecipeService, 'save' | 'setGroup'>`, built on the **same pool** as the import repository (`app.ts`, `data-import/persistence/compose.ts`), so the recipe repository's `withTransaction` joins the import transaction.

## 4. Frontend (`frontend/src/features/recipes`, `features/data-import`, `features/catalog-settings/categories`; no new feature folder)

- **Groups list:** generalise `CategoriesPanel` / `CategoryFormDialog` (props: api, labels, permission) and reuse them in a "Recipe groups" dialog opened from the recipes list ("Groups" button, `recipe.manage` to edit, `recipe.view` to see). Item categories unchanged (their tests pass).
- **Recipes list (`RecipesListPage`, all modes):** group select next to the department filter (All · groups · "No group"), sent as `group_id`; a Group column; switched-off groups listed under "Switched off".
- **Editor header (`RecipeEditorPage`, both modes):** "Recipe group" select (active groups + the current one if off + "No group"); a change calls the group PUT at once (toast "Group saved — no approval needed"), independent of Save and of a waiting change; read-only without `recipe.manage`.
- **Scale %** button (both modes, only while editable): dialog "Har miqdar ko % se badlein" with a percent field 1 … 10 000, ≤ 2 decimals (100 = unchanged, refused as "nothing to change"). New quantity = quantity × p / 100, **rounded half-up to 6 decimals** (the existing `multiplyQuantities` / `multiplyText`, as "Copy from…"); pack lines keep their pack. A result that rounds to 0 or exceeds 100 000 is shown as that line's usual error. BATCH mode also scales **output per batch** by the same % (unit cost stays the same); extra cost and waste % unchanged. Then the normal Save / "Send for approval".
- **Copy from… (`CopyFromDialog`, both modes):** tabs Sizes · Add-ons · Batch recipes (`RecipeTargetSearch kind="BATCH"`, excluding the current target); source read with `getRecipe` / `getBatchRecipe`; multiplier as today. Copied per line: item, pack, quantity × multiplier; **waste %** only when source and editor are both batch (else 0); **order types** only when both are menu (else all). Both batch: output × multiplier, extra cost and instructions also copied. In BATCH mode a copied line naming the output item is flagged "This is the item being made" before save. Title "Copy from another recipe"; button "Replace recipe".
- **Data import page:** two steps after Opening stock ("Menu recipes", "Batch recipes") with hints and template links; preview table shows the line columns; nouns "recipe line / recipe lines". `types.ts` `ImportKind` += the two kinds.
- `types.ts` / `api.ts` mirror section 3.

## 5. Not touched

Version / line / approval triggers and `inventory_recipe_direct_allowed`; `menu_recipe` guard; POS-6 and Ready deduction; 5.1 order-type logic; 5.3 batch rules, cycle trigger, cost preview; 5.4 production and 5.5 wastage; notification templates; permission catalog (no new code); ADR-0017 commit rules, CSV parser, existing import kinds and their checksums; Phase 4 behaviour (Item categories only refactored onto the shared code).

## 6. Tests

- **Backend unit:** generic named list (both configurations); group body schema; import evaluation per column rule (unknown / ambiguous menu item, size of another item, deal size, add-on group mismatch, both target forms on one row, base vs pack unit incl. ambiguous pack, order-type parsing, header mismatch, duplicate stock item, > 40 lines, batch self line, recipe-level ERROR spread, ALREADY_EXISTS for ACTIVE and PENDING, NEW after rejected-only); checksum covers the new parts and leaves other kinds' checksums unchanged.
- **Integration, throwaway test PostgreSQL only (never `erp_local`)** — `recipe-tools-postgres.test.ts`: migration fresh, re-run, upgrade from main's highest with RCP-1 / 5.1 / 5.3 data, Down refuses with data and succeeds empty; grants as in 2.2; group CRUD + audit rows; set / change / clear group on size, add-on and batch recipe, on a target without head (head created, still MISSING, POS-6 still `NO_RECIPE`), while a change waits (no version written); off group refused, existing kept; other-branch group 404; list filter `group_id` and `none`; import: Owner imports menu + batch file → versions ACTIVE through the save path with normal `menu_recipe_audit` rows and one `import_batch` row; re-import same file → all ALREADY_EXISTS, `rows_new` 0; file with one ERROR → 422, nothing written; two batch recipes forming a cycle → 422 `IMPORT_ROW_FAILED` reason `RECIPE_CYCLE`, nothing written; stale preview after a screen save → 409; non-Owner → 403 before body.
- **Frontend:** groups dialog (create, rename, off); list group filter and column; editor group select saves at once; Scale % (120 % of 0.18 → 0.216; 33.33 % of 1 → 0.3333; 6-decimal rounding; batch output scaled; 100 refused); Copy from batch → menu drops waste, menu → menu keeps order types, batch → batch copies header; import steps and template links (template copy test).
- Full existing backend and frontend suites, typecheck, lint.

## 7. Decisions

DEFAULT (Master), told to the owner with the build report:
1. **Group is a head attribute, no new version, no approval** — PKQ-26 asks approval when a recipe changes "miqdar ya cheez" (quantity or item); a group is only a list label and changes no stock, cost or sale. Every change is still recorded.
2. One optional group per recipe, per branch list; groups never deleted, switched off instead; off groups keep their recipes.
3. Groups managed with `recipe.manage` (who edits recipes), seen with `recipe.view`; no new permission.
4. Scale %: 1 … 10 000 %, half-up to 6 decimals; batch output scales too, extra cost and waste % do not.
5. Copy from: waste % only batch→batch, order types only menu→menu; batch→batch copies the header × multiplier.
6. Import: CSV only (no new dependency); creates **first** recipes only — existing recipes (in force or waiting) are skipped, never overwritten (ADR-0017); whole file all-or-nothing (ADR-0017), not per recipe; group must already exist; "uses no stock" recipes are not importable (screen only).
7. Import stays Owner-only (`data.import`), so imported recipes take effect at once by the existing rule.

Open questions for the owner: none found. Note for the Master: letting a Manager import recipes would be a permission change (owner decision), not part of this slice.
