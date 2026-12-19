# Phase 3 — Menu (variants, deals, add-ons, timing, changes / undo, bulk edit, price groups, export / import, QR): Mahir screen list

Source: read-only review of Mahir RMS "Kitchen Management" (2026-12-17; analysis doc section 3 and module inventory rows 5 and 21: tabs Food Items, Food Variant, Food Category, Food Department, Food Addons, Add-ons Studio, AI Menu Reader, Order Notes; tools Menu Health Check, SKU format, Fill missing SKUs, Renumber SKUs, Merge same-name items, Split variants, Clear single variant numbers, Tidy item names; "food timing per branch", "menu changes with undo", "bulk edit", "selling price groups (bulk price update)", "QR menu", "export"). Features only; no Mahir text, images or customer data copied. The review did not record every field of these screens; where a field below is not in the source it is marked **(ours)** and is a proposal for the owner's review.

Status: **requirements** — owner OK of the design 2026-12-18 (PKQ-109, "Theek hai, aage barho"): deal choice extra amount yes (default 0); QR menu after the store trial. Approved scope: ERP-ROADMAP 4a Phase 3 (owner decision 2026-12-17). Design artifact: "Menu setup design (Phase 3)".

## What we already have (main e0c11fa) — reused, not rebuilt

- Tables (migration 202612120010): `menu_category`, `menu_item` (kind ITEM / DEAL, code, Urdu name, department, available), `menu_item_size` (per-item sizes with price), `menu_addon_group`, `menu_addon`, `menu_item_addon_group`, `menu_deal_part` (FIXED / CHOICE, quantity), `menu_deal_part_option`, `menu_price_history` (SCREEN / IMPORT, never changed), `menu_audit`, `pos_menu_version` (every menu write raises it; live update to every Counter).
- Screens (frontend/src/features/pos/setup): Menu list + categories, item / deal form (sizes and prices, add-on groups, parts editor), Add-ons page, Prices page (price list + price history), Preview page, Departments, Ready notes (= Mahir "Order Notes", done in slice 1.5).
- Permissions: `menu.view`, `menu.manage`, `menu.price`, `menu.availability`.
- Data import: today the only menu-related import kind is `menu_recipes` (slice 5.2); there are no menu category, item or add-on group kinds. Slice 3.7 adds `menu_sizes` and `menu_prices` (update existing sizes and prices; corrected 2026-12-19, contract mahir-3.7 I-0).

## Screens and our slices

| Mahir element | What it does | Our slice | Source |
|---|---|---|---|
| Food Variant tab | A list of sizes / variants kept once (e.g. Small, Medium, Large, Half, Full) and used by many items | 3.1: "Variants" list (name, Urdu name, short letter for search e.g. S / M / L (PKQ-60 recommendation), order, on / off, never deleted). Item sizes pick from it; an existing size keeps its own name (old sizes are linked by name where they match, never renamed) | Inventory row 5 |
| Food Category tab | Categories of the menu | Existing; 3.1 adds **(ours)** a colour per category for the Counter buttons and drag-to-reorder | Inventory row 5, PKQ-54 |
| Food Items tab | Item list and form | Existing; Phase 3 adds a variant picker in the sizes section (3.1) and a "Timing" section (3.4) | Inventory row 5 |
| Deal wizard | Step-by-step deal making | 3.2: 4 steps — 1 Details (name, Urdu, category, code) → 2 Parts (reuses PartsEditor: fixed / choice, quantity) → 3 Price (deal price; shows the normal price of the parts and the saving) → 4 Check and save. Same tables as today; editing an existing deal keeps today's form | Inventory row 5 |
| Deal choice with extra charge | A bigger option in a choice costs more (e.g. 1.5 L drink +Rs 100) | 3.2 (PKQ-109 CONFIRMED, money: two reviewers): optional extra amount per choice option, default 0 | Not in source; question in the design |
| Food Addons tab | Add-on groups and add-ons | Existing Add-ons page | Inventory row 5 |
| Add-ons Studio | Rules of an add-on group and linking it to many items | 3.3: per group — choose at least (0–9), at most (1–20), "must choose" when at least ≥ 1; link the group to many items at once (tick list by category); Counter's item window follows the rules. One price per add-on as today | Inventory row 5 |
| Food timing per branch | Item sold only on certain days / hours | 3.4: timing on an item or a whole category: days of week + from / to time (e.g. Nashta 07:00–11:30); outside its time the Counter shows the button greyed "Abhi nahi"; Owner / Manager may still sell it with one tap **(ours)**. Per branch (ADR-0026) | Inventory row 5 |
| Menu changes with undo | List of who changed what; undo a change | 3.5: "Menu changes" list from `menu_audit` + `menu_price_history` (date, who, what, old → new); "Undo" on a price, name, on / off or link change writes the old value back as a NEW change (history is never deleted); undo only if the record has not changed again since | Inventory row 5 |
| Bulk edit | Edit many items in one grid | 3.6: grid of items × sizes (name, Urdu, code, category, department, price per size, on / off), filter by category / department, change many cells, one Save with a summary "12 prices, 3 names"; bulk price change by % or Rs for the filtered rows with rounding to 5 / 10 | Inventory rows 5, 21 |
| Selling price groups | Another price list (e.g. Delivery or a food app) | 3.6: price groups (name, order types it applies to, on / off); a group price per size; an empty group price = normal price. No group is active until the Owner makes one **(DEFAULT (Master))**. Money: two reviewers | Inventory row 21 |
| Menu tools / health check | Fill missing codes, renumber codes, merge same-name items, split variants, tidy names | 3.6: "Menu check" panel — missing code, missing Urdu name, item without recipe (from RCP-1), same name twice, extra spaces; fix buttons for codes and spaces only; merge is **not** built (orders keep their item; history rule) | Inventory row 5 |
| Export | Download the menu | 3.7: CSV download of categories, items, sizes, prices, add-ons, deals (UTF-8 with Urdu); no new library | Inventory row 5 |
| Import | Load / update the menu from a file | 3.7: new data-import kinds `menu_sizes` and `menu_prices` (today the only menu-related kind is `menu_recipes`): update existing sizes and prices by item code + size name; price changes go to `menu_price_history` with source IMPORT (already allowed) | Existing data-import |
| QR menu | Customers scan a code and see the menu | 3.8: after the store trial (PKQ-109) — it needs the menu on the internet (Hostinger) while the ERP runs on the restaurant PC | ERP-ROADMAP 4a (QR menu needs owner OK) |
| AI Menu Reader | Reads a menu photo into items | Not in Phase 3: AI was removed (ADR-0013); Phase 12 decision | ERP-ROADMAP 4a Phase 12 |
| Food Department tab | Departments | Existing (POS-1 / RCP-1) | — |
| Order Notes | Ready remarks | Done in slice 1.5 | mahir-1.5 |
| Stock count on menu buttons | — | Phase 4 (POS-8 mapping) | ERP-ROADMAP 4a |

## Slice order and parallel safety

3.1 → 3.2 → 3.3 → 3.4 → 3.5 → 3.6 → 3.7; 3.8 only after owner OK. Files: `frontend/src/features/pos/setup/*`, backend `pos` menu setup (domain / application / persistence for menu), new migrations above main's highest. Counter and KDS files are touched only where the Counter must follow a new rule (3.3 add-on rules, 3.4 timing, 3.6 price groups), each named in that slice's contract.

## Owner answers

PKQ-109 (2026-12-18): design and slices OK; deal choice extra amount yes, default 0 (3.2); QR menu (3.8) after the store trial.
