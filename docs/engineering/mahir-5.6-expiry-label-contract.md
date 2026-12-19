# Mahir slice 5.6 — Expiry labels (behind a setting, default OFF): contract

Status: CONTRACT for the build. Date 2026-12-19. Branch `feat/mahir-5-recipe-production` (at main `b316dbb`, after 5.4 and 1.9). Authority: ERP-ROADMAP 4a Phase 5; screen list and slice table [5-recipe-production-wastage.md](../requirements/mahir-parity/5-recipe-production-wastage.md) (row "Expiry labels", slice 5.6: shelf life on a WIP / finished item in hours or days; label print after production with item, Urdu name, made at, use before, batch no., quantity); owner answer **Q-C / PKQ-112** (CONFIRMED 2026-12-18: "label printer ki hamein zaroorat nahi hai filhaal … Label printer tum setting mein rakh dena, on karna hua kar lenge, off karna hua kar lenge" — the label sits behind an on / off setting, **default OFF**; no label printer now); approved design `docs/design/mahir-5/Production.dc.html` (label preview beside the form: item, Urdu name, "Batch: PB-… · qty", "Bana: date time", "Use before", "By: location", note "Expiry label: Settings mein on/off (abhi off)"). Builds on [5.4](mahir-5.4-production-contract.md) 1.8 (the detail answer already carries item, Urdu name, `PB-` number, `finalized_at`, location and quantity per output). Same format as 5.4 / 5.5.

Money: none (no bill, payment, cash, price or cost is shown or stored). One reviewer may cover QA + Security (combined gate), Master's call.

## 1. What is built

1. **Setting "Expiry label print"** (`expiry_label_enabled`, per branch, **default OFF**, PKQ-112). While OFF nothing of this slice shows on the Production screen; switching it ON shows the "Label print" button. Every change is audited (before / after, actor and role stamped).
2. **Shelf life on an item** (nullable): a whole number + unit **Ghante (HOURS) 1 … 720** or **Din (DAYS) 1 … 365**; both set or both empty. Set in the existing item form beside the stock levels, with the same permission (`item.edit`), audited in `inventory_audit` like every item edit.
3. **Label print on a finalized production** (setting ON): "Label print" opens a small dialog with one row per output (item, quantity) and **copies** (0 … 20 each, default 1; at least one label in total); "Print" draws the labels in the browser and prints once on the **existing receipt printer** (80 mm, or 58 mm by the device switch) through the POS print helper — no new printer, no server write. Shown for a FINALIZED production that is not reversed (a REVERSAL row or a reversed production gets no button; its stock was taken back). Old PRD-0 rows ("Batch (old)") may print too.
4. **One label** = **item name** (bold, upper case), **Urdu name** (when set), **"Batch: PB-000142 · 39.5 kg"** (the output's quantity and unit / pack as stored), **"Bana: 18-12-2026 10:30"** (made at = `finalized_at`, else `created_at` for PRD-0 rows; Asia/Karachi), **"Use before: 18-12-2026 18:30"** (made at + the item's shelf life; **"—"** when the item has none), **"By: Upper Kitchen"** (the production's location). Black only, no price, no cost.
5. **Use before is computed by the server at read** from the item's shelf life **now** (not stamped at Finalize): one SQL expression, so the screen and every label agree. A later change of an item's shelf life changes a reprint of an older production — DEFAULT D-4.

## 2. Where it lives and who may do what (MODULE-BOUNDARIES, ADR-0015 / ADR-0019)

- **Owner module: Inventory.** Production, items and stock are Inventory's (MODULE-BOUNDARIES "Inventory — the parts POS and Purchaser use": batch entry owned by Inventory until a Production module exists). `pos_setting` / `pos.setup` are **POS-owned** and POS "never writes an Inventory table"; the reverse holds too, so the switch does not go into `pos_setting`. No Inventory settings store exists, so this slice adds the smallest one: **`inventory_setting`**, one row per branch, the same shape and rules as `pos_setting` (row made on the first change, no row = defaults, no delete), with its own append-only audit `inventory_setting_audit` (`inventory_audit` cannot hold it: its `item_id` is NOT NULL). Later Inventory switches add a column here.
- **See the setting:** any caller with `production.batch.view` **or** `item.edit` (GET 4). **Change it:** `item.edit` (Owner implicit, Manager by ADR-0015; the existing code that guards item settings and the Catalog Settings "Categories" tab) — DEFAULT D-1. No new permission code.
- **Shelf life:** read with the item (`item.view`); set with `item.edit` (create and edit, as the levels; 403 FORBIDDEN otherwise).
- **Print a label:** `production.batch.view` (the detail answer it prints from; a Kitchen login only its own kitchen, as 5.4 2). The server does not see or record the print.

## 3. Database — migration `202612310200_inventory_expiry_label.sql`

Number: main's highest is `202612310150`; renumber above main's highest at merge if main moves. Additive only. Uses the existing `inventory_actor_role` (active user of the branch, never STATION) and `inventory_reject_history_mutation`.

### 3.1 Up

```sql
-- Up Migration
-- Mahir parity slice 5.6, expiry labels (docs/engineering/mahir-5.6-expiry-label-contract.md 3; PKQ-112).
-- Additive only; no row is written or rewritten.
-- 1. Shelf life of an item (nullable; value and unit together). Ranges DEFAULT (Master): 1 … 720 hours, 1 … 365 days.
ALTER TABLE item_master
  ADD COLUMN shelf_life_value smallint,
  ADD COLUMN shelf_life_unit text,
  ADD CONSTRAINT item_master_shelf_life CHECK ((shelf_life_value IS NULL) = (shelf_life_unit IS NULL) AND (shelf_life_unit IS NULL
    OR (shelf_life_unit = 'HOURS' AND shelf_life_value BETWEEN 1 AND 720)
    OR (shelf_life_unit = 'DAYS' AND shelf_life_value BETWEEN 1 AND 365)));

-- 2. Inventory settings: one row per branch, made on the first change; no row = every default (label OFF).
CREATE TABLE inventory_setting (
  branch_id text PRIMARY KEY CHECK (length(btrim(branch_id)) > 0),
  expiry_label_enabled boolean NOT NULL DEFAULT false,
  updated_by uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION inventory_stamp_setting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'An inventory setting row belongs to one branch';
  END IF;
  PERFORM inventory_actor_role(NEW.updated_by, NEW.branch_id);
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_setting_stamp BEFORE INSERT OR UPDATE ON inventory_setting
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_setting();
CREATE TRIGGER inventory_setting_no_delete BEFORE DELETE ON inventory_setting
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER inventory_setting_no_truncate BEFORE TRUNCATE ON inventory_setting
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();

-- 3. Audit (append-only): one row per change, the changed keys only; actor role stamped.
CREATE TABLE inventory_setting_audit (
  id uuid PRIMARY KEY,
  branch_id text NOT NULL REFERENCES inventory_setting(branch_id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT,
  actor_role text NOT NULL,
  session_id uuid,
  before_data jsonb NOT NULL CHECK (jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL CHECK (jsonb_typeof(after_data) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX inventory_setting_audit_branch_idx ON inventory_setting_audit (branch_id, occurred_at DESC);
CREATE FUNCTION inventory_stamp_setting_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.actor_id IS DISTINCT FROM (SELECT updated_by FROM inventory_setting WHERE branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'An inventory setting audit row names the user of the change';
  END IF;
  NEW.actor_role := inventory_actor_role(NEW.actor_id, NEW.branch_id);
  NEW.occurred_at := clock_timestamp();
  RETURN NEW;
END $$;
CREATE TRIGGER inventory_setting_audit_stamp BEFORE INSERT ON inventory_setting_audit
FOR EACH ROW EXECUTE FUNCTION inventory_stamp_setting_audit();
CREATE TRIGGER inventory_setting_audit_immutable BEFORE UPDATE OR DELETE ON inventory_setting_audit
FOR EACH ROW EXECUTE FUNCTION inventory_reject_history_mutation();
CREATE TRIGGER inventory_setting_audit_no_truncate BEFORE TRUNCATE ON inventory_setting_audit
FOR EACH STATEMENT EXECUTE FUNCTION inventory_reject_history_mutation();
```

### 3.2 Down, grants

```sql
-- Down Migration
-- Refuses (and changes nothing) once a setting was changed or any item has a shelf life: both are owner data
-- with an audit trail. Otherwise everything added above is empty and is removed.
LOCK TABLE item_master, inventory_setting IN SHARE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM inventory_setting) OR EXISTS (SELECT 1 FROM item_master WHERE shelf_life_value IS NOT NULL) THEN
    RAISE EXCEPTION 'Rollback of slice 5.6 refused: inventory settings or item shelf life values exist';
  END IF;
END $$;
DROP TABLE inventory_setting_audit;
DROP FUNCTION inventory_stamp_setting_audit();
DROP TABLE inventory_setting;
DROP FUNCTION inventory_stamp_setting();
ALTER TABLE item_master DROP CONSTRAINT item_master_shelf_life, DROP COLUMN shelf_life_unit, DROP COLUMN shelf_life_value;
```

Down refuses (changes nothing) once any setting row or any shelf life exists — the owner's data and its audit are never dropped by a rollback (repo pattern, as PUR-1 `name_ur` and 1.9). Recovery if a rollback is ever needed with data: owner-approved ADR first (guardrail 7).

`backend/scripts/runtime-grants.sql`, appended (stamped columns `updated_at`, `actor_role`, `occurred_at` get no grant; no DELETE / TRUNCATE; the audit gets no UPDATE):

```sql
GRANT SELECT ON inventory_setting, inventory_setting_audit TO :"runtime_role";
GRANT INSERT (branch_id, expiry_label_enabled, updated_by), UPDATE (expiry_label_enabled, updated_by) ON inventory_setting TO :"runtime_role";
GRANT INSERT (id, branch_id, actor_id, session_id, before_data, after_data) ON inventory_setting_audit TO :"runtime_role";
GRANT INSERT (shelf_life_value, shelf_life_unit), UPDATE (shelf_life_value, shelf_life_unit) ON item_master TO :"runtime_role";
```

### 3.3 Run while writing this contract (PG 16, own cluster on a temp socket, superuser role `lbl56su`, databases `lbl56_tmp` / `lbl56_fresh`, runtime role `lbl56rt`; all dropped and the cluster removed afterwards; never `erp_local`, `backend/.env` not read)

- `lbl56_tmp` migrated with the repo's node-pg-migrate to main's head (`202612310150`) → `pg_dump -s` → Up (3.1) in one transaction: OK → Down (3.2) in one transaction: OK, dump **identical** to before Up (`\restrict` lines dropped) → Up again: OK, dump identical to the first Up. `runtime-grants.sql` + the 3.2 block applied **twice**: OK.
- `lbl56_fresh`: node-pg-migrate on a temporary copy of `migrations/` with this file added: up OK (incl. `202612310200`), second up "No migrations to run!", down (only `202612310200`) OK, up OK.
- As the runtime role: shelf life 8 HOURS, 720 HOURS, 365 DAYS, 2 DAYS, both NULL accepted; 721 HOURS, 366 DAYS, 0, unit `WEEKS`, unit NULL with a value, value NULL with a unit → `item_master_shelf_life`. (First draft of the CHECK let "value with NULL unit" through — three-valued logic — fixed by the leading `(value IS NULL) = (unit IS NULL)`, re-run.) Setting by a user of another branch → `ACTOR_INVALID`; setting `updated_at` → permission denied; upsert ON then OFF (the 6.3 statement shape): OK, `updated_at` stamped; branch change / DELETE → permission denied; as superuser branch change → "belongs to one branch", DELETE → immutable. Audit: right actor OK with `actor_role` stamped OWNER; wrong actor → "names the user of the change"; array `before_data` → CHECK; setting `actor_role` → permission denied; as superuser UPDATE / DELETE / TRUNCATE → immutable. Down with a setting row and a shelf life present → "Rollback of slice 5.6 refused", nothing changed.
- Use-before expression (4): `2026-12-18 10:30+05` + 8 hours → `18-12-2026 18:30`; + 2 days → `20-12-2026 10:30` (Asia/Karachi has no daylight saving, so day = 24 h; the expression uses `make_interval(days => …)` anyway).

## 4. API (inventory; PRD-0 8.1 common rules; zod `.strict()`)

| Method and path | Permission | Body / query → answer | Errors (besides 400 VALIDATION_ERROR, 403 FORBIDDEN) |
|---|---|---|---|
| `GET /api/inventory/settings` | `production.batch.view` or `item.edit` | → `InventorySettings` (no row → defaults, `updated_*` null) | — |
| `PATCH /api/inventory/settings` | `item.edit` | `{ expiry_label_enabled: boolean }` (at least one key) → `200 InventorySettings`; equal to the stored value → 200, no write, no audit | — |
| `POST /api/inventory/items`, `PATCH /api/inventory/items/:id` | as today; shelf life needs `item.edit` | + `shelf_life_value?: number \| null` (integer), `shelf_life_unit?: 'HOURS' \| 'DAYS' \| null` — sent together (both or neither in one body); null + null removes it; range by unit (3.1) | 400 VALIDATION_ERROR (one without the other, out of range); 403 FORBIDDEN (without `item.edit`) |
| `GET /api/inventory/items[/:id]` | as today | `Item` gains `shelf_life_value: number \| null`, `shelf_life_unit: 'HOURS' \| 'DAYS' \| null` | — |
| `GET /api/inventory/productions/:id` | as today | `ProductionDetail.outputs[]` gains `shelf_life: { value: number; unit: 'HOURS' \| 'DAYS' } \| null` and `use_before: string \| null` (ISO timestamp; null unless the row is a FINALIZED `BATCH` and the item has a shelf life) and `ProductionDetail` gains `made_at: string` (= `finalized_at` ?? `created_at`) | — |

```ts
InventorySettings = { expiry_label_enabled: boolean; updated_at: string | null; updated_by: { id: string; name: string } | null }
```

- Code (reuse, no copy): `backend/src/inventory/domain/inventory-settings.ts` (schema, type), `application/inventory-settings-service.ts`, `persistence/pg-inventory-settings-repository.ts`, `api/inventory-settings-routes.ts` (registered in `server.ts` beside the other inventory routes). Update = the `pos` `updateSettings` shape (6.3 of the 1.3 contract): `SELECT … FOR UPDATE`; no change → return; no row → `INSERT … ON CONFLICT (branch_id) DO NOTHING RETURNING`, and if a concurrent first insert won, re-read `FOR UPDATE` and compare again; else `UPDATE`; then one `inventory_setting_audit` row with the changed keys (`session_id` by `sessionIdOf(auth)`, as wastage). Inside `withRetriedTransaction`.
- Shelf life: `backend/src/inventory/domain/shelf-life.ts` holds the one zod pair (`shelfLifeFields`, used by `itemInputSchema`) and the one SQL expression `useBeforeSql(madeAt, value, unit)` = `madeAt + CASE unit WHEN 'HOURS' THEN make_interval(hours => value) WHEN 'DAYS' THEN make_interval(days => value) END`. `item-service.ts` adds the two keys to its item.edit guard (`SETTING_KEYS`) and the patch; `pg-item-repository.ts` reads / writes them (its audit before / after already covers changed keys). `pg-production-repository.ts` adds `im.shelf_life_value, im.shelf_life_unit` and the expression to the header and `readOutputs` selects (detail only; the list row is unchanged).
- No new error code, no notification, no live type, no outbox event. `DATABASE.md` regenerated.

## 5. Frontend

- **Setting:** Catalog Settings (`features/catalog-settings/CatalogSettingsPage.tsx`) gains a tab **"Labels"** (view `item.edit`, as "Categories"): one switch "Expiry label print (production ke baad) / ایکسپائری لیبل", help "Label receipt printer (80 mm) par chhapta hai. Off = Production par button nahi." Saves with PATCH; error shown inline (no silent failure).
- **Item form** (`features/items/components/ItemForm.tsx`, beside the levels, only for `item.edit`): "Shelf life" number + unit select Ghante / Din; empty = none; client check mirrors 3.1 ranges; sends both keys only when changed. Item detail shows "Shelf life: 8 ghante" / "—".
- **Production** (`features/stock/production/`): `api.ts` + `useInventorySettings()` (GET once per page load). In the detail panel of `ProductionPage.tsx`, when the setting is ON and the row is a FINALIZED BATCH not reversed: button **"Label print"** beside Reverse / "Send to department"; also right after a successful Finalize. Dialog `LabelPrintDialog.tsx`: rows per output with copies 0 … 20 (default 1), Print disabled when the total is 0. Labels by new `ExpiryLabel.tsx` (layout as the design preview; `formatDateTime` from `lib/format.ts` for Asia/Karachi; "—" when `use_before` is null), each copy in its own block with `break-after: page`, rendered inside **`PrintPortal`** from `features/pos/pay/receipt/print.tsx` (`usePrintOnce`, 80 / 58 mm stylesheet) — imported as is (other features already import from `features/pos`; not moved, no copy).
- Setting OFF: no button, no dialog, no label code path visible; the existing screen is unchanged.

## 6. Not touched; coordination

POS code, `pos_setting`, POS print helper (only imported); production write paths, triggers and costs (5.4); wastage (5.5); permission catalog and role defaults; ledger; notifications. Coordination: `item-service.ts` / `ItemForm.tsx` are also touched by Phase 4 slices — no other open branch edits them at the time of writing (Master to check before parallel work).

## 7. Tests

- **Backend unit:** shelf-life schema (both or neither, integers only, 1 … 720 HOURS, 1 … 365 DAYS, null + null removes, strict); settings body schema (boolean, strict, empty body refused); `useBeforeSql` text.
- **Integration (throwaway test PostgreSQL via `TEST_DATABASE_URL` only, never `erp_local`)** — new `inventory-settings-postgres.test.ts`: migration fresh, re-run no-op, upgrade from `202612310150`, Down refused with a setting row / with a shelf life and clean without; grants (stamped columns, no DELETE, audit no UPDATE); GET defaults with no row (OFF); PATCH ON / OFF by Owner and Manager (audit rows with before / after and role), unchanged PATCH writes nothing; PATCH by Kitchen / Store Keeper / Cashier → 403; GET by Kitchen (`production.batch.view`) OK, by Cashier → 403; concurrent first PATCH (two requests) → one row, consistent audit. `item-postgres.test.ts`: shelf life create / edit / remove, one-key body 400, range 400, without `item.edit` 403, audit before / after. `production-postgres.test.ts`: detail `use_before` = `finalized_at` + 8 h for an HOURS item and + 2 days for a DAYS item, null without shelf life, null on a DRAFT, null on the REVERSAL row; `made_at` for a PRD-0 row = `created_at`; Kitchen login cannot read another kitchen's detail (unchanged 404).
- **Left from the 5.4 review (this slice adds them):**
  (a) `production-postgres.test.ts`: a MANUAL 70 / 30 production finalized, read by the `Plain` user (`purchase.view` DENY): `outputs[1]` (and `outputs[0]`) **have no `cost` and no `unit_cost` keys** (the spread at `pg-production-repository.ts` ~227 for outputs 2+), and no `costs`.
  (b) `production-db-postgres.test.ts`: direct DB test, below the API (which refuses 70 + 29 at save) — a MANUAL draft written in SQL with header share 70 and output 2 share 29, its movements linked, then the `UPDATE … SET status = 'FINALIZED'` of the finalize trigger (3.1, `PRODUCTION_SHARES_NOT_100: the cost shares of the outputs total exactly 100 %`) is refused and nothing changes (stock, status); the same draft with 30 finalizes.
- **Frontend:** Catalog Settings "Labels" tab only for `item.edit`, switch saves and shows errors; item form shelf life (both-or-neither, ranges, body keys only when changed); Production detail: no button when the setting is OFF, button only on a FINALIZED not reversed BATCH when ON, after Finalize; dialog copies (default 1, 0 … 20, total 0 disables Print); `ExpiryLabel` content (item, Urdu name, `PB-` number and quantity, Karachi times, "—" without shelf life, location) and `PrintPortal` print called once with the right number of labels.
- Full backend and frontend suites, typecheck, lint; `DATABASE.md` regenerated; migration-list test updated.

## 8. Decisions and questions

**DEFAULT (Master)**, told to the owner with the build report:
1. The switch lives in a new Inventory settings row (not `pos_setting`, 2); changed with `item.edit` (Owner, Manager by default); seen with `production.batch.view` or `item.edit`. No new permission code.
2. Shelf life ranges 1 … 720 hours, 1 … 365 days; whole numbers; allowed on every item type (a MANUAL output may be a raw item, e.g. boneless chicken; 5.4 8.4), shown in the form for all types.
3. Printing on the existing receipt printer (80 / 58 mm) through the POS print helper (PKQ-112: no label printer now); copies 0 … 20 per output, default 1; prints are not recorded.
4. Use before computed at read from the item's current shelf life (not stamped at Finalize); "—" without shelf life.
5. Button only on a FINALIZED, not reversed production (detail and right after Finalize), not on the list rows; old PRD-0 rows print with made at = created at.
6. Label text as the design (no price or cost).

**Open owner questions:** none. (PKQ-112 settles printer and on / off; the rest are technical or DEFAULT above.)

Documents on merge (Master): ERP-ROADMAP / README slice status; MODULE-BOUNDARIES Inventory record gains `inventory_setting` (Inventory-owned settings store).
