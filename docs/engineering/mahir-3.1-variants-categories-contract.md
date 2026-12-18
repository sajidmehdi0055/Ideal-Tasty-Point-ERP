# Mahir slice 3.1 — Variants list and category colour / order: contract (DRAFT)

Status: **DRAFT — waits for the owner's OK of the Phase 3 design** ("Menu setup design (Phase 3)", https://claude.ai/artifact/8rrYQWkmxmL3CUhu3FSx8G). No code before that OK (project instructions; ERP-ROADMAP 4a step 3).
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) rows "Food Variant tab", "Food Category tab", "Food Items tab".
Branch: `feat/mahir-3-menu` (docs) → `feat/mahir-3.1-variants` (build). Module: POS menu setup. Reviewer: one combined QA + Security agent (no money rule changes: prices are not touched; if the reviewer finds otherwise, two reviewers).

## 1. What is built

D-1 **Variants list** (setup kind `VARIANT`, table `menu_variant`): name (1–40), optional Urdu name (1–40), optional letter (1–3 letters/digits, unique per branch when set; kept for the later "code + letter" search of PKQ-60, not used by the Counter in 3.1), order, on / off. Never deleted. Unique name per branch (`pos_name_key`). Branch column (ADR-0026).
D-2 Reuse the generic POS setup list (backend `setup-store.ts` / `schemas.ts` / `register-pos.ts` route `variants`; frontend `PlacesPages.tsx` config `variants` with Urdu and letter). Permissions: view `menu.view`, change `menu.manage` (not `pos.setup`: variants are menu). Audit: `menu_audit` entity `VARIANT`; it raises the menu version (the selling menu does not change, but the menu screens refresh live).
D-3 **Size ← variant link**: `menu_item_size.variant_id uuid NULL` (same branch FK; must be an active variant when set or changed). In the item form, "Add size from variants" adds a size whose name / Urdu name are COPIED from the variant; the size keeps its own name afterwards (renaming a variant never renames sizes). Typing a free size name stays allowed (variant_id NULL).
D-4 **Old sizes**: the migration links an existing size to a variant only if a variant with the same `pos_name_key` exists — there are none at migration time, so no row changes. A one-time "Link sizes by name" button on the Variants page (menu.manage) links unlinked sizes whose name matches a variant, with a count first and an audit row; no names change.
D-5 **"Items using"** count on the Variants page = active items with an active size linked to the variant.
D-6 **Category colour**: `menu_category.color text NULL`, one of 10 fixed keys (red, orange, amber, green, teal, blue, indigo, purple, pink, grey) mapped to theme colours in the frontend (light and dark). Shown on the category list in setup and as a small colour mark on the Counter's category tab. NULL = today's look.
D-7 **Category order by drag** on the Categories list (menu.manage): writes `sort_order` for the moved rows in one request (one menu version raise, one audit row). Buttons "Up / Down" for keyboard users.

## 2. Not touched

Prices, price history, deals, add-ons, orders, payments, KDS, recipes, stock. No change to how the Counter picks a size. Counter files: only the category tab colour mark (one component, named in the build brief). PKQ-60 search stays open.

## 3. Migration

`2026122x0010_menu_variants.sql` (number above main's highest at merge time): create `menu_variant` (+ guards: no delete / truncate, fixed id / branch / created_at), add `menu_item_size.variant_id` (+ FK, active-reference check in `pos_check_active_references`), add `menu_category.color` (+ CHECK on the 10 keys), widen `menu_audit.entity_type` with `VARIANT` (menu version required). Runtime grants. Down refuses once a variant, a linked size, a category colour or a VARIANT audit row exists.

## 4. Tests

New: backend variants setup (create / rename / letter unique / off / no delete / audit / version), size from variant (copy, link, inactive variant refused, rename variant keeps size name), link-by-name, category colour CHECK and drag order; frontend Variants page, item form "Add size from variants", category colour and drag. Old: full backend and frontend suites, typecheck, lint, build; migration up → down → up on a fresh schema.

## 5. Open

None for 3.1 beyond the design OK. DEFAULT (Master): colour list of 10 keys; letter up to 3 characters; variants under `menu.manage`.
