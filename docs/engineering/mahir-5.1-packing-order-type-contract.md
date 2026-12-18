# Mahir slice 5.1 — Packing by order type (recipe lines limited to order types): contract

Status: CONTRACT for the build. Date 2026-12-18. Branch `feat/mahir-5-recipe-production`. Authority: ERP-ROADMAP 4a Phase 5 ("Order-type recipe lines (packing)"); screen list [5-recipe-production-wastage.md](../requirements/mahir-parity/5-recipe-production-wastage.md); design https://claude.ai/artifact/3ADmbiDJZ6ZJo3GAvhK3i6 (board "5.1 + 5.2 Food recipe", copy `docs/design/mahir-5/Main.dc.html`); owner "ok start" 2026-12-18 17:13 Asia/Karachi. Builds on RCP-1 ([rcp-1-prd-0-contract.md](rcp-1-prd-0-contract.md)) and POS-6 (stock from sales). Kept: Owner approval of recipe changes (PKQ-26 / PKQ-89), stock reduced at Ready (PKQ-100).

Not money: no bill, payment, price or cash change. Review: one combined QA + Security agent (AGENTS.md gate 4).

## 1. What is built

1. **A recipe line may be limited to order types.** `menu_recipe_line.order_types text[] NULL`. NULL = "All order types" (every existing line; nothing changes for old recipes). Otherwise a non-empty set, no duplicates, each value in the POS order-type list `DINE_IN, TAKEAWAY, DELIVERY, MARKET_DELIVERY, CAR_SERVICE` (same list as `backend/src/pos/domain/order-types.ts` `ORDER_TYPES`; a test keeps Inventory's copy equal). Stored sorted (stamped by the line trigger or written sorted by the repository) so equal sets compare equal. A set holding all five values is stored as NULL [technical].
2. **Versions and approval unchanged.** The order types are part of the line content: changing them is a new version and follows the existing approval rule (Owner's first version / Owner change at once; others wait for an Owner). `sameLines` (no-change check) and the version diff include `order_types`; a line whose only change is its order types appears as "changed" in the review and history.
3. **Ready deducts only lines that fit the order type.** POS passes the order's `order_type` in `SaleConsumeInput` (new field `orderType`, required, validated against the list). `pg-stock-from-sales` reads `l.order_types` and keeps a line when `order_types IS NULL OR orderType = ANY(order_types)`, for the size recipe and for every add-on recipe. A recipe whose lines all drop out for that order type gives `DEDUCTED` with 0 movements (not `NO_RECIPE`). Deal parts use the order's type. Take-back reversal is unchanged (it reverses the stored movements). Spares unchanged (no movement).
4. **API.** Recipe read (`RecipeLine`) gains `order_types: OrderType[] | null`. Recipe write (`lines[]`) accepts optional `order_types` (absent or null = all; otherwise 1–5 distinct valid values; `400 VALIDATION_ERROR` otherwise (the project's existing code); `RecipeLineDiff` gains `before_order_types` / `after_order_types`). Copy-from copies `order_types`. No new route, permission or error code beyond validation.
5. **Screen (recipe editor).** New column "Kis order type par kam ho" with a chip ("All" grey, or the chosen types blue). Clicking it opens a small picker: "Sab order types" or "Sirf yeh:" with five checkboxes (Car service shown even when the setting is off, so a recipe is ready if it is switched on). A side card "Ready par kya kam hoga" with tabs per order type lists the lines that would be deducted and their cost total (from the existing cost preview, only for callers who may see rates). Review / approval and history screens show the order types per line. Labels: Dine-in, Takeaway, Delivery, Market delivery, Car service (reuse the frontend order-type labels in `features/pos/order-types.ts` if they exist; no copy).

## 2. Database

Migration `<next number above main's highest at merge>_inventory_recipe_line_order_types.sql`:
- `ALTER TABLE menu_recipe_line ADD COLUMN order_types text[]` with CHECK: NULL, or `cardinality BETWEEN 1 AND 4`, no NULL elements, no duplicates, every element in the five values, sorted. (Five values are normalised to NULL before insert.)
- The insert-only line trigger keeps working; extend it (or a BEFORE INSERT step) to normalise: sort, and full set → NULL.
- No backfill (NULL = all). No grant change expected beyond what the column needs (runtime role already inserts lines; check `runtime-grants.sql`).
- The value list is widened only, later, if POS adds an order type.

## 3. Not touched

POS order flow, KDS, bills, money, permissions, the recipe approval rule, batch recipes / production / wastage (later slices), Phase 4 files (ingredients, costing). Cost preview logic unchanged (last purchase rate).

## 4. Tests

- Backend unit: validation of `order_types` (empty, duplicate, unknown, all five → null); `sameLines` / diff with order types; Inventory list equals POS `ORDER_TYPES`.
- Backend integration (test PostgreSQL only, never `erp_local`): migration applies on main's schema; DB CHECK refuses bad arrays; version with order-type-only change needs Owner approval for a Manager; Ready of a TAKEAWAY order deducts the box line, DINE_IN does not; add-on line limited likewise; all-lines-filtered → DEDUCTED with 0 movements; take-back of a filtered Ready reverses exactly what was written; old recipes (NULL) deduct as before.
- Frontend: picker sets and clears types; chip text; preview tab lists the right lines; save body carries `order_types`; review shows the change.
- Full existing backend and frontend suites once at the end; typecheck and lint.

## 5. Decisions

- DEFAULT (Master): NULL = all order types; Car service selectable even when off; packing items are ordinary stock items (no new item type).
