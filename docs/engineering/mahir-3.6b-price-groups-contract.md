# Mahir slice 3.6b — Selling price groups: contract

Status: **Approved for build** — owner OK of the Phase 3 design 2026-12-18 (PKQ-109, "Theek hai, aage barho"). Design: "Menu setup design (Phase 3)" artboard "Bulk" (column "Delivery Rs" next to "Normal Rs"; panel "Price groups": "Delivery — Delivery, Market Delivery · On", "Food app — koi order type nahi · Off"; note "Delivery khali = normal qeemat. Price group sirf Owner banayega; jab tak na banaye sab jagah normal qeemat").
Screen list: [docs/requirements/mahir-parity/3-menu.md](../requirements/mahir-parity/3-menu.md) row "Selling price groups" (line 28).
Branch: `feat/mahir-3-menu`. Module: POS menu setup + the Counter's pricing (one shared cart rule on each side). **Money: two separate reviewers** (QA, Security / Review).

Labels: **CONFIRMED** = owner (PKQ-109 / screen list); **DEFAULT (Master)** = a technical or safe choice the owner may change; **OPEN** = listed in section 9, not built as a rule.

## 1. Rules

- G-1 (CONFIRMED) A price group has a name, the order types it applies to, and on / off. Each group has a price per size (items and deals). An **empty** group price means the size's normal price is used.
- G-2 (CONFIRMED + DEFAULT) No group exists after this migration, so every order keeps the normal price until a group is made (screen list: "No group is active until the Owner makes one", DEFAULT (Master)). Nothing is back-filled.
- G-3 (DEFAULT (Master)) An order type belongs to **at most one active group** (else the price would be ambiguous). A group may have no order type (the design's "Food app · Off"). A switched-off group keeps its types and prices; switching it on again checks G-3.
- G-4 (DEFAULT (Master)) Any of the five order types (`order-types.ts` `ORDER_TYPES`; DB check list `pos_order_order_type_check`) may be in a group, Dine-in included (OPEN Q-2).
- G-5 (DEFAULT (Master)) Groups and their prices are per branch (ADR-0026), never deleted (switched off; a price is emptied, not deleted). Group names unique per branch (`pos_name_key`).
- G-6 (CONFIRMED PKQ-135, 2026-12-20, "Haan, add-ons bhi alag"; slice 3.6c, section 10) **Size prices** (items and deals) and **add-on prices** have a group price; an empty add-on group price = the add-on's normal price, used for the group's order types exactly as size prices. Deal choice extras (3.2) keep their normal price for every order type (DEFAULT (Master): not in the PKQ-135 question). *(Until 2026-12-20: DEFAULT (Master) "sizes only", superseded.)*
- G-7 (DEFAULT (Master), OPEN Q-3) A group price is typed exactly (0 … 9 999 999.99, two decimals, as a size price). No rounding, no "% of normal" rule in this slice.

## 2. Data model (migration `202612310320_menu_price_groups`)

- `menu_price_group` (id, branch_id, name 1–40, name_ur ≤ 40, `order_types text[]` 0 … 5 distinct values of the order-type list sorted in "C" order (check function `pos_price_group_types_ok`), sort_order, active default true, created_at, updated_at). Unique `(branch_id, pos_name_key(name))`, `UNIQUE (id, branch_id)`. Guard update (id, branch, created_at fixed), no DELETE / TRUNCATE, raises the menu version (deferred backstop `pos_check_menu_version_raised`).
- `menu_price_group_price` (id, branch_id, price_group_id, menu_item_size_id, `price numeric(14,2) NULL` (NULL = empty), created_at, updated_at). `UNIQUE (price_group_id, menu_item_size_id)`; same-branch foreign keys to the group and the size; group and size fixed after insert; no DELETE / TRUNCATE; raises the menu version. A row is made the first time a price is typed for that group and size.
- G-3 backstop: deferred constraint trigger `pos_check_price_group_types` on `menu_price_group` (an order type in two active groups of a branch refuses the commit). Every group write raises the branch's menu version first (the row lock that orders every menu write), so the check cannot race.
- The one rule in SQL: `pos_group_prices(size_id) → jsonb` ({ order type → price } of the **active** groups' non-empty prices of the size) and `pos_group_price(size_id, order_type) → numeric` (that type's price, or NULL). Used by the order-line backstop and both menu reads; `GRANT EXECUTE` to the runtime role.
- **Price history** (3.2 DEAL_OPTION precedent): `menu_price_history.menu_price_group_price_id` (fourth target, same branch), `one_target` = exactly one of four. `new_price` may be NULL **only** for a group price (emptied); `old_price` NULL = was empty (or first). Backstop: deferred triggers on `menu_price_group_price` (insert with a price, update of price) need the history row of the same transaction (`pos_check_group_price_history`).
- **Audit**: `menu_audit` takes entity type `PRICE_GROUP` (create / update of a group, entity id = group, before / after = name, name_ur, order_types, sort_order, active). A save of group prices writes the existing hidden `PRICES` / `PRICE_CHANGE` row (entries `{ target: 'GROUP_PRICE', id, group_id, size_id, price }`).
- **DB backstop on selling price**: today `pos_guard_order_line()` (202612200010) refuses an ITEM / DEAL line whose `unit_price` is not its size's price. It is re-created with one change: the expected price is `COALESCE(pos_group_price(size, the order's order_type), size price)`. Message unchanged ("A line is sold at its size's menu price"), so a race still answers `409 MENU_CHANGED` (`mapMenuRace`). DEAL_PART lines keep the 3.2 extra check (unchanged). No other DB check compares a unit price with a size price (searched: only this function and `pos_check_deal_part_price`).
- **Down** refuses (changes nothing) once any `menu_price_group` row or `PRICE_GROUP` audit row exists (groups, prices and their history are never deleted). Otherwise it restores `pos_guard_order_line()` exactly as 202612200010, the history column / checks / NOT NULL, the audit check exactly as 202612310250, and drops the 3.6b objects.
- Grants (`scripts/runtime-grants.sql`): SELECT, INSERT, UPDATE (named columns) on the two tables; INSERT (menu_price_group_price_id) on history; EXECUTE on the two functions.

## 3. API

Every route takes the branch from the session (ADR-0026); another branch's id is 404. Answers carry `X-Menu-Version`.

- P-1 `GET /api/pos/menu/price-groups` (`menu.view`): `{ rows: PriceGroup[] }`, by sort order then name. `PriceGroup = { id, name, name_ur, order_types: OrderType[], active, sort_order, price_count, created_at, updated_at }` (`price_count` = non-empty prices).
- P-2 `POST /api/pos/menu/price-groups` (**Owner only**, CONFIRMED by the PKQ-109 design, Q-4) body strict `{ name, name_ur?, order_types: OrderType[] (0 … 5, unique), active? (default true), sort_order? }` → 201 PriceGroup.
- P-3 `PATCH /api/pos/menu/price-groups/:id` (Owner only) any of the same fields (at least one) → 200 PriceGroup; nothing different → no write, version not raised.
- P-4 `GET /api/pos/menu/price-groups/grid` (`menu.view`) query = the 3.6a bulk grid filters (`category_id`, `department_id`, `kind`): `{ groups: PriceGroup[], rows: PriceGroupGridItem[], truncated }` — the 3.6a grid rows (same read, same 1000 cap), each size with `group_prices: { [group_id]: price }` (non-empty only).
- P-5 `PUT /api/pos/menu/price-groups/prices` (Owner only) body strict `{ changes: [{ group_id, size_id, price: string | null, expected_price: string | null }] }` (1 … 500, each group + size once; null = empty). One menu write: groups and existing rows locked in id order; unknown group / size → `404 PRICE_GROUP_TARGET_NOT_FOUND { targets }`; any `expected_price` not the stored one → `409 PRICE_CHANGED { targets: [{ group_id, size_id, current_price }] }`, nothing saved; unchanged entries left out (none left → no write). One history row per changed price, one PRICES audit row. Answer `{ menu_version, changed: [{ group_id, size_id, old_price, new_price }], unchanged: [{ group_id, size_id }] }`.
- Owner only (P-2, P-3 including on / off and order types, P-5): the caller needs `menu.price` (403 before the body is read) **and** the role `OWNER`, read from the database on every request (`AuthContext.role`); anyone else gets `403 FORBIDDEN` and nothing is written. The same role check as the Owner-only health details (`platform/health/health-routes.ts`); no new permission code. Reads (P-1, P-4) stay `menu.view`.
- Errors: `PRICE_GROUP_NOT_FOUND` (404), `DUPLICATE_PRICE_GROUP_NAME` (409), `PRICE_GROUP_TYPE_TAKEN` (409 `{ order_types, group: { id, name } }`, G-3), `PRICE_GROUP_TARGET_NOT_FOUND` (404), `PRICE_CHANGED` (409), `VALIDATION_ERROR` (400), `FORBIDDEN` (403).
- Live updates: every write above is a `menuWrite` → the menu version rises and the MENU live change makes every Counter read `GET /api/pos/menu` again (unchanged mechanism).

## 4. Selling (Counter and server)

- S-1 The selling menu (`GET /api/pos/menu`) adds, **only when the branch has an active group**: `price_groups: [{ id, name, name_ur, order_types }]` (active groups) and, on each item / deal size that has one, `group_prices: { [order_type]: price }`. With no active group the payload is byte-for-byte as before (G-2). The menu format number stays 1 (additive, as 3.2 – 3.4).
- S-2 **One pricing rule per side.** Backend `domain/cart.ts` `sellingPrice(size)` = the size's group price for the cart's order type (read by `readCartMenu` with `pos_group_price`), else its price; used for ITEM and DEAL lines. Frontend `features/pos/order/cart.ts` `sizePrice(size, orderType)` = `group_prices[orderType] ?? price`; `priceMenu(menu, orderType)` gives the menu the Counter shows (item tiles, item sheet, deal sheet, cart) with that price. The DB backstop (section 2) checks the same rule.
- S-3 The order type that prices a cart: a new order's chosen type; **Add items** = the order's own type (fixed after send). Changing the type in a new cart re-prices every line at once; when any line total changes, the cart shows a notice ("Qeemat badli: … lines ab <group> ki qeemat par") until dismissed. Lines already sent keep their price (order lines never change; the type of a sent order never changes).
- S-4 A line priced by a group shows a small mark with the group's name ("Delivery price") in the cart and on the item sheet's size buttons.
- S-5 `expected_total` / `expected_line_total` and `409 MENU_CHANGED` are unchanged: the server computes each line with S-2 and compares. A group price change between the Counter's read and Send answers `MENU_CHANGED` (the Counter reads the menu again via the live change).
- S-6 Unchanged, because they use the line values (`unit_price`, `line_total`) stored at send: repeat order (re-priced by the cart as any new cart), held drafts (resumed into a cart, re-priced), Pay & Send (same order create), Add items, discount and cancellation bases, refunds, receipts, the day report (R1 sums line / order values; no change needed), stock from sales.
- S-7 Not in this slice (DEFAULT (Master)): group prices in the 3.7 CSV export / import; undo of a group price or group change on the 3.5 list (they are **listed**: price rows with `price_target = 'GROUP_PRICE'`, group rows as `PRICE_GROUP`, both "not undoable"); a "% change" tool for a group column.

## 5. Menu changes list (3.5)

Group price history rows are listed with the price rows (type `PRICE`, `menu.price` holders only), including first set (old empty) and emptied (new empty); `parent_name` = group name, `name` = "item size". `PRICE_GROUP` audit rows are listed (type filter `PRICE_GROUP`). Both `undo_state = NOT_UNDOABLE`; the undo route answers `409 MENU_CHANGE_NOT_UNDOABLE { reason: 'PRICE_GROUP' }`.

## 6. Frontend

- "Price groups" setup tab (`/pos-setup/price-groups`, shown with `menu.view`, editable only by an Owner (`menu.price` and role `OWNER`); for anyone else the groups list and grid are read only, with no Add, Edit or Save sab): groups list (name, order types, on / off, price count) with add / edit dialog (name, Urdu name, order-type ticks, on / off); a grid item × size: Normal Rs (read only) and one column per group (empty = normal), changed cells yellow, one "Save sab" (P-5, `expected_price` = the shown value), 409 → re-read and mark, as the 3.6a grid.
- Counter: S-2 – S-4.

## 7. Tests

Unit (Fastify inject + pure): schemas, permissions order (403 before 400), cart rule per order type and empty fallback, frontend cart rule and re-pricing. Integration (real PostgreSQL, real login, shipped grants): pricing per order type (create, add items, Pay & Send), empty group price falls back, overlap refused (API and DB backstop), permissions, branch isolation, MENU_CHANGED when a group price changes, DB backstop refuses a wrong unit price, history and audit rows, menu changes list, Down (refused with data; exact shape back without).

## 8. DEFAULTs (Master) in one place

G-2, G-3, G-4, G-5, G-7; G-6's deal-extras part; new group active by default; S-7 exclusions; the 3.6c DEFAULTs of section 10.6.

Not a DEFAULT any more: P-2 / P-3 / P-5 are **Owner only** (CONFIRMED, PKQ-109 design note "Price group sirf Owner banayega"; review finding 2026-12-19). Section 3 describes the check.

## 9. Owner questions (business rules, not decided here)

- Q-1 = **PKQ-135** — **CONFIRMED 2026-12-20**: the owner tapped "Haan, add-ons bhi alag" on the card "Delivery jaisi alag qeemat list mein add-ons ki qeemat bhi alag ho?". Add-ons get a group price (built in slice 3.6c, section 10). Deal choice extras were not in the question and keep their normal price (DEFAULT (Master)). *(Asked 2026-12-19 with options "Nahi, add-ons wohi rahen" (Recommended) / "Haan, add-ons bhi alag"; the 3.6b build followed "no" until the answer.)*
- Q-2 (DEFAULT (Master), recorded here only) **May a group cover Dine-in?** Options: (a) yes, any order type (built, DEFAULT); (b) only Takeaway / Delivery / Market Delivery / Car Service. Recommended: (a) — the Owner simply does not tick Dine-in.
- Q-3 (DEFAULT (Master), recorded here only) **Rounding / "% of normal"?** Options: (a) each group price typed exactly, no rounding (built, DEFAULT); (b) a group rule like "normal + 10 %, rounded to 10". Recommended: (a) now; (b) can reuse the 3.6a +/- % tool later.
- Q-4 **Who may make and switch price groups?** — **Answered by the approved design (PKQ-109)**: "Price group sirf Owner banayega", so only the Owner creates, changes (name, order types, on / off) and prices groups. Built that way (section 3); no new permission code. The earlier DEFAULT (`menu.price`, Owner and Manager) is withdrawn.

## 10. Slice 3.6c — add-on prices in price groups (PKQ-135)

Status: **Approved for build** — owner PKQ-135, 2026-12-20, "Haan, add-ons bhi alag" (docs/engineering/OWNER-QUESTIONS.md). Same branch, same rules and permissions as 3.6b; only what differs is listed. **Money: two separate reviewers.**

### 10.1 Rule

- A-1 (CONFIRMED) A price group has a price per add-on; empty = the add-on's normal price. It applies for the group's order types exactly as a size's group price (active groups only, G-3 unchanged).
- A-2 (DEFAULT (Master)) Deal choice extras (3.2 `extra_price`) have no group price: normal for every order type.
- A-3 (DEFAULT (Master)) One price per add-on and order type wherever it is sold: on an ITEM line and on a deal part (DEAL_PART line) alike (the add-on is the same record; two prices for it in one order would be ambiguous).

### 10.2 Data model (migration `202612310360_menu_price_group_addons`)

- `menu_price_group_price` is extended (no second table): new `menu_addon_id uuid NULL` (same-branch foreign key to `menu_addon`), `menu_item_size_id` becomes nullable, check `menu_price_group_price_one_target` = exactly one of size / add-on, `UNIQUE (price_group_id, menu_addon_id)`, partial index on the add-on. The update guard keeps group, size **and add-on** fixed. All other 3.6b rules of the table hold unchanged: per branch, no DELETE / TRUNCATE, raises the menu version, history required (`pos_check_group_price_history`), and the **price history target is the same** `menu_price_history.menu_price_group_price_id` (no new column; `price_target = 'GROUP_PRICE'`).
- The one rule in SQL for add-ons: `pos_group_addon_prices(addon_id) → jsonb` and `pos_group_addon_price(addon_id, order_type) → numeric` (same shape as the size functions; `GRANT EXECUTE` to the runtime role).
- **DB backstop**: the add-on guard `pos_guard_order_line_addon()` (202612130010; add-ons are checked there, not in `pos_guard_order_line`) is re-created with one change: the add-on's price must equal `COALESCE(pos_group_addon_price(addon, the order's order_type), add-on price)`. Message unchanged ("An add-on is one the item offers now, at its menu price").
- **Down** refuses (changes nothing) once any group add-on price row exists; otherwise it restores the add-on guard exactly as 202612130010 and `menu_price_group_price` exactly as 202612310320.
- Grants: `INSERT (menu_addon_id)` on `menu_price_group_price`; EXECUTE on the two functions. UPDATE stays `(price)` only.

### 10.3 API (extends P-4 and P-5; no new route)

- P-4 adds `addon_groups: [{ id, name, name_ur, active, addons: [{ id, name, name_ur, price, active, group_prices: { [group_id]: price } }] }]` — every add-on group of the branch with all its add-ons (DEFAULT (Master): not narrowed by the item filters, add-ons belong to no category). `price_count` of a group counts its non-empty size **and** add-on prices.
- P-5: each change names **exactly one** of `size_id` / `addon_id` (`{ group_id, size_id | addon_id, price, expected_price }`; each group + size / group + add-on once). `PRICE_GROUP_TARGET_NOT_FOUND`, `PRICE_CHANGED` targets and `changed` / `unchanged` entries name the same key. The PRICES audit entries carry `addon_id` instead of `size_id`. Owner only (unchanged check), reads `menu.view`.
- Selling menu (S-1): an add-on with an active group price carries `group_prices: { [order_type]: price }`; without any, the payload is as before.

### 10.4 Selling

- Backend `domain/cart.ts` `sellingPrice` is used for add-ons too (`readCartMenu` reads `pos_group_addon_price` for the cart's order type; Add items = the order's own type). `MENU_CHANGED` unchanged.
- Frontend `cart.ts` `priceMenu` prices add-ons with `sizePrice` as sizes; an add-on priced by a group carries `priced_by` and shows the "<group> price" mark (item / deal sheet add-on buttons; the cart line's mark when its size or one of its add-ons is group-priced) only when the price differs.

### 10.5 Frontend

- Price groups page: an "Add-ons" section below the items grid (add-on group × add-on, Normal Rs read only, one column per group, same cells, same yellow changes, same one "Save sab", same 409 handling). Read only for anyone but an Owner.
- "Menu changes" lists an add-on group price as a price row with `name` = the add-on's name, not undoable (as 3.6b).

### 10.6 DEFAULTs (Master) of 3.6c

A-2, A-3; the add-on list of P-4 not filtered; `price_count` counts add-on prices.

